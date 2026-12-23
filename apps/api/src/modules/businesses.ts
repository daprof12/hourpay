import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { config } from "../config.js";
import { ApiError, bad, conflict, forbidden, notFound } from "../lib/util.js";
import { assertSameCountry, countryOf, requireWorkOpen } from "../lib/countries.js";
import { money } from "../lib/money.js";
import { adminCountry, inCountry } from "./countries.js";
import { requireAdmin, requireUser } from "./auth.js";
import { assure } from "./liveness/policy.js";
import { balance, clawbackDue, enrollmentEscrow, post, userAvail } from "./ledger.js";
import { enrolmentTiming, payOutEnrolment } from "./training-ops.js";
import { notify } from "./notify.js";
import { findCity, isState, nearestPlace } from "../lib/ngLocations.js";

/**
 * Businesses register once (owner face-verified, CAC number checked by Hourpay staff). Approved businesses can:
 *  - sell training programmes (Hourpay keeps 15%), and/or
 *  - act as assessment centres for chosen trades (they keep 70% of each practical assessment fee).
 */
const CAC = /^(RC|BN|IT|LP|LLP)?\s?-?\s?\d{4,8}$/i;

const bizView = (b: any) => ({
  id: b.id, name: b.name, cacNumber: b.cac_number, state: b.state, city: b.city, address: b.address, about: b.about, website: b.website ?? null,
  offersTraining: b.offers_training, offersAssessment: b.offers_assessment, assessmentCategories: b.assessment_categories,
  status: b.status, reviewNote: b.review_note, createdAt: b.created_at,
  // Suspension: what Hourpay needs before reinstating, and how many results are still audited after it.
  suspendedAt: b.suspended_at ?? null, conditions: condView(b.reinstate_conditions), probationLeft: Number(b.probation_left ?? 0),
});
type Condition = { id: string; text: string; met: boolean; metAt?: string | null; staffNote?: string | null; ownerNote?: string | null; ownerAt?: string | null };
export const condView = (c: unknown): Condition[] => (Array.isArray(c) ? c : typeof c === "string" ? JSON.parse(c) : []) as Condition[];
/** What a centre owner still owes Hourpay from shares taken back after voided results. */
export const owedByOwner = async (q: Pick<Db, "query" | "one">, ownerId: string) => -(await balance(q as any, "user", ownerId, "clawback_due"));
/**
 * Courses for one skill, best for this person first: in their city, then their state (online courses count as near),
 * then courses that pledge paid work to graduates, then the cheapest. Verified providers only.
 */
export async function programsFor(db: Db, userId: string, category: string, limit = 3) {
  const rows = await db.query(
    `SELECT p.*, c.name AS category_name, b.name AS business_name, b.city, b.state, b.status AS biz_status,
            (SELECT count(*)::int FROM training_enrollments e WHERE e.program_id=p.id AND e.status NOT IN ('cancelled','refunded')) AS enrolled
       FROM training_programs p JOIN businesses b ON b.id=p.business_id JOIN categories c ON c.slug=p.category
      WHERE p.active AND NOT p.admin_paused AND b.status='approved' AND p.category=$1
        AND (SELECT country FROM users WHERE id=b.owner_id) = (SELECT country FROM users WHERE id=$2) LIMIT 100`, [category, userId]);
  const u = await db.one(`SELECT base_lat, base_lng FROM users WHERE id=$1`, [userId]);
  const home = u?.base_lat != null ? nearestPlace(u.base_lat, u.base_lng) : null;
  const rank = (r: any) => (r.mode === "online" ? 1 : home && r.city === home.city ? 0 : home && r.state === home.state ? 1 : 2);
  return rows.filter((r: any) => r.seats == null || r.enrolled < r.seats)
    .sort((a: any, b: any) => rank(a) - rank(b) || Number(b.placement_hours > 0) - Number(a.placement_hours > 0) || Number(a.price_kobo) - Number(b.price_kobo))
    .slice(0, limit).map(programView);
}

export const programView = (p: any) => ({
  id: p.id, businessId: p.business_id, business: p.business_name ? { name: p.business_name, city: p.city, state: p.state, verified: p.biz_status === "approved" } : undefined,
  category: p.category, categoryName: p.category_name, title: p.title, description: p.description, mode: p.mode,
  durationWeeks: p.duration_weeks, priceKobo: Number(p.price_kobo), seats: p.seats, enrolled: p.enrolled ?? undefined,
  seatsLeft: p.seats != null && p.enrolled != null ? Math.max(0, p.seats - p.enrolled) : null, active: p.active,
  adminPaused: !!p.admin_paused, adminNote: p.admin_note ?? null,
  // Partner pledge: paid hours this business offers each graduate on Hourpay; its jobs also reach its graduates first.
  placementHours: Number(p.placement_hours ?? 0),
});

/**
 * Tell a learner their course is complete and what comes next: vetting is a separate assessment (training alone
 * doesn't make anyone vetted), and the provider's paid-hours pledge if it has one.
 */
export async function tellGraduate(db: Db, enrolmentId: string) {
  const g = await db.one(
    `SELECT e.learner_id, p.title, p.category, p.placement_hours, c.name AS category_name, b.name AS business_name,
            EXISTS (SELECT 1 FROM worker_skills ws WHERE ws.user_id=e.learner_id AND ws.category=p.category) AS has_skill
       FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN categories c ON c.slug=p.category JOIN businesses b ON b.id=p.business_id
      WHERE e.id=$1`, [enrolmentId]);
  if (!g) return;
  const next = g.has_skill
    ? `Next: get vetted in ${g.category_name} from the Grow tab. Vetted workers rank higher and can take vetted-only jobs.`
    : `Next: add ${g.category_name} to your skills, then get vetted from the Grow tab.`;
  await notify(db, g.learner_id, {
    kind: "payment", ref: `graduated:${enrolmentId}`, outside: "always",
    title: `You finished "${g.title}"`,
    body: `${next}${g.placement_hours > 0 ? ` ${g.business_name} has pledged paid work to its graduates: its jobs reach you first.` : ""}`,
    link: g.has_skill ? "/grow?tab=vetted" : `/me?tab=skills&add=${g.category}`,
  });
}

export function businessRoutes(app: FastifyInstance, db: Db) {
  app.post("/v1/businesses", { preHandler: requireUser }, async (req) => {
    await requireWorkOpen(db, req.user!.id);
    const b = z
      .object({
        name: z.string().trim().min(3).max(120),
        cacNumber: z.string().trim().min(5, "Enter your business registration number").max(30), // CAC in Nigeria, ORC in Ghana
        state: z.string(), city: z.string(),
        address: z.string().trim().min(5).max(200),
        about: z.string().trim().max(1000).optional(),
        offersTraining: z.boolean(),
        offersAssessment: z.boolean(),
        assessmentCategories: z.array(z.string()).max(20).default([]),
      })
      .refine((x) => x.offersTraining || x.offersAssessment, "Choose training, assessment, or both")
      .refine((x) => !x.offersAssessment || x.assessmentCategories.length > 0, "Choose the trades you can assess")
      .parse(req.body);
    const u = req.user!;
    const user = await db.one(`SELECT kyc_level, country FROM users WHERE id=$1`, [u.id]);
    if (user.kyc_level < 1) throw new ApiError(403, "kyc_required", "Verify your identity before registering a business");
    const country = user.country as string;
    if (!isState(b.state, country) || !findCity(b.state, b.city)) throw bad("Choose a valid state and city");
    if (country === "NG" && !CAC.test(b.cacNumber)) throw bad("Enter your CAC number, e.g. RC 1234567 or BN 3456789");
    if (b.assessmentCategories.length) {
      const n = (await db.one(`SELECT count(*)::int AS n FROM categories WHERE slug = ANY($1::text[])`, [b.assessmentCategories])).n;
      if (n !== b.assessmentCategories.length) throw bad("Unknown trade in assessment list");
    }
    await assure(db, u, "register_business");
    try {
      const r = await db.one(
        `INSERT INTO businesses (owner_id, name, cac_number, state, city, address, about, offers_training, offers_assessment, assessment_categories)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::text[]) RETURNING *`,
        [u.id, b.name, b.cacNumber.toUpperCase().replace(/\s|-/g, ""), b.state, b.city, b.address, b.about ?? null, b.offersTraining, b.offersAssessment, b.offersAssessment ? b.assessmentCategories : []],
      );
      return bizView(r);
    } catch (e: any) {
      if (String(e?.message ?? e).includes("businesses_cac_idx")) throw conflict("cac_taken", "A business with this registration number is already registered");
      throw e;
    }
  });

  app.get("/v1/businesses/mine", { preHandler: requireUser }, async (req) => {
    const rows = await db.query(`SELECT * FROM businesses WHERE owner_id=$1 ORDER BY created_at`, [req.user!.id]);
    const out = [];
    for (const b of rows) {
      const programs = await db.query(
        `SELECT p.*, c.name AS category_name, (SELECT count(*)::int FROM training_enrollments e WHERE e.program_id=p.id AND e.status NOT IN ('cancelled','refunded')) AS enrolled
           FROM training_programs p JOIN categories c ON c.slug=p.category WHERE p.business_id=$1 ORDER BY p.created_at`,
        [b.id],
      );
      const enrollments = await db.query(
        `SELECT e.id, e.status, e.price_kobo, e.created_at, e.completed_at, e.issue, p.title, p.duration_weeks, u.name AS learner_name
           FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN users u ON u.id=e.learner_id
          WHERE p.business_id=$1 ORDER BY e.created_at DESC`,
        [b.id],
      );
      // Partner pledge: how many graduates this business then paid for work, and for how many hours.
      const placed = await db.query(
        `SELECT e.program_id, count(DISTINCT e.learner_id)::int AS graduates,
                count(DISTINCT eg.worker_id) FILTER (WHERE s.id IS NOT NULL)::int AS paid_graduates,
                COALESCE(sum(CASE WHEN eg.pay_type='fixed' THEN eg.hours_per_day * 60 ELSE s.billable_minutes END) FILTER (WHERE s.id IS NOT NULL), 0)::float / 60 AS hours
           FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id
           LEFT JOIN engagements eg ON eg.worker_id=e.learner_id AND eg.hirer_id=$2
           LEFT JOIN shifts s ON s.engagement_id=eg.id AND s.status='approved' AND s.approved_at >= e.completed_at
          WHERE p.business_id=$1 AND e.status='completed' GROUP BY e.program_id`, [b.id, b.owner_id]);
      const placement = new Map(placed.map((x) => [x.program_id, x]));
      out.push({
        ...bizView(b),
        programs: programs.map((p) => {
          const x = placement.get(p.id);
          return { ...programView(p), placement: { graduates: x?.graduates ?? 0, paidGraduates: x?.paid_graduates ?? 0, hoursPaid: Math.round(Number(x?.hours ?? 0) * 10) / 10 } };
        }),
        enrollments: enrollments.map((e) => ({
          id: e.id, status: e.status, priceKobo: Number(e.price_kobo), programTitle: e.title, learnerName: e.learner_name ?? "Learner", createdAt: e.created_at, completedAt: e.completed_at,
          issue: e.status === "enrolled" ? e.issue : null, ...(e.status === "enrolled" ? enrolmentTiming(e.created_at, e.duration_weeks) : { endsAt: null, overdue: false }),
        })),
      });
    }
    return out;
  });

  // ---- Admin KYB review ----
  app.get("/v1/admin/businesses", { preHandler: requireAdmin }, async (req) => {
    const status = (req.query as any)?.status ?? "pending";
    const rows = await db.query(
      `SELECT b.*, u.name AS owner_name, u.phone AS owner_phone, u.kyc_level AS owner_kyc FROM businesses b JOIN users u ON u.id=b.owner_id
        WHERE b.status=$1 AND ($2::text IS NULL OR u.country=$2) ORDER BY b.created_at`,
      [status, adminCountry(req.query)],
    );
    return rows.map((b) => ({ ...bizView(b), owner: { id: b.owner_id, name: b.owner_name, phone: b.owner_phone, kycLevel: b.owner_kyc } }));
  });

  // Approve, reject or suspend (with an optional note), or just send the owner a note ("note": the status stays).
  // The owner is told every time: in their inbox and Hourpay chat, and by WhatsApp/SMS for decisions.
  app.post("/v1/admin/businesses/:id/review", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({
      decision: z.enum(["approve", "reject", "suspend", "note"]), note: z.string().trim().max(500).optional(),
      // Suspending: what the business must do to be reinstated (Hourpay ticks each one off).
      conditions: z.array(z.string().trim().min(5).max(200)).max(10).optional(),
    }).parse(req.body);
    const note = b.note || null;
    if (b.decision === "note" && !note) throw bad("Write the note first");
    if ((b.decision === "reject" || b.decision === "suspend") && !note) throw bad(`Tell the owner why: add a note before you ${b.decision}`);
    const cur = await db.one(`SELECT * FROM businesses WHERE id=$1`, [id]);
    if (!cur) throw notFound("Business");
    const status = b.decision === "note" ? cur.status : { approve: "approved", reject: "rejected", suspend: "suspended" }[b.decision];
    const reinstating = b.decision === "approve" && cur.status === "suspended";
    if (reinstating) {
      const open = condView(cur.reinstate_conditions).filter((c) => !c.met);
      const owed = await owedByOwner(db, cur.owner_id);
      if (open.length || owed > 0) {
        throw conflict("conditions_open", [open.length ? `${open.length} condition${open.length === 1 ? " isn't" : "s aren't"} met yet` : "", owed > 0 ? `${money(owed, await countryOf(db, cur.owner_id))} taken back from voided results is still owed` : ""].filter(Boolean).join(", and "), { open: open.map((c) => c.text), owedKobo: owed });
      }
    }
    const r = await db.one(
      b.decision === "note"
        ? `UPDATE businesses SET review_note=$3 WHERE id=$1 AND $2::text IS NOT NULL RETURNING *`
        : `UPDATE businesses SET status=$2, review_note=$3, reviewed_by=$4, reviewed_at=now() WHERE id=$1 RETURNING *`,
      b.decision === "note" ? [id, status, note] : [id, status, note, req.user!.id],
    );
    let moved: any[] = [];
    if (b.decision === "suspend") {
      const conds = b.conditions?.map((text, i) => ({ id: `c${Date.now().toString(36)}${i}`, text, met: false }));
      await db.query(`UPDATE businesses SET suspended_at=COALESCE(suspended_at, now()), probation_left=0${conds ? ", reinstate_conditions=$2::jsonb" : ""} WHERE id=$1`, conds ? [id, JSON.stringify(conds)] : [id]);
      // Candidates booked here can't be seen: free their booking so they can book another centre (or cancel for a refund).
      moved = await db.query(
        `UPDATE assessments SET status = CASE WHEN mode='both' THEN 'online_passed' ELSE 'paid' END, center_id=NULL, slot_at=NULL, checkin_code=NULL
          WHERE center_id=$1 AND status='booked' RETURNING id, user_id, mode`, [id]);
    }
    if (reinstating) {
      await db.query(`UPDATE businesses SET suspended_at=NULL, reinstate_conditions='[]'::jsonb, probation_left=$2 WHERE id=$1`, [id, r.offers_assessment ? config.vetting.probationResults : 0]);
    }
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`,
      [req.user!.id, reinstating ? "business.reinstate" : `business.${b.decision}`, r.id, JSON.stringify({ note, from: cur.status, to: status, conditions: b.conditions ?? condView(cur.reinstate_conditions), bookingsMoved: moved.length })]);
    for (const m of moved) {
      await notify(db, m.user_id, {
        kind: "safety", title: `Your practical at ${r.name} is cancelled`, chat: true, outside: "always", link: `/grow/assessments/${m.id}`, ref: `centre-suspended:${m.id}`,
        body: `Hourpay suspended this centre, so your booking was cancelled. Book another centre at no extra cost${m.mode === "physical" ? ", or cancel for a full refund" : ""}.`,
      });
    }
    const title = {
      approve: `${r.name} is approved`, reject: `${r.name} wasn't approved`, suspend: `${r.name} is suspended`, note: `A note from Hourpay about ${r.name}`,
    }[b.decision];
    const body = reinstating
      ? `You're reinstated.${r.offers_assessment ? ` Your next ${config.vetting.probationResults} results will all be audited by Hourpay before your share is paid.` : ""}${note ? ` Note from Hourpay: ${note}` : ""}`
      : b.decision === "approve"
        ? `You can now list training and assessments.${note ? ` Note from Hourpay: ${note}` : ""}`
        : b.decision === "suspend" && b.conditions?.length
          ? `${note} To be reinstated: ${b.conditions.join("; ")}. Your held shares are frozen until then.`
          : note!;
    await notify(db, r.owner_id, {
      kind: "safety", title, body, link: "/business", chat: true, ref: `biz:${r.id}:${b.decision}:${Date.now()}`,
      outside: b.decision === "note" ? "prefs" : "always",
    });
    return bizView(await db.one(`SELECT * FROM businesses WHERE id=$1`, [id]));
  });

  // The owner's standing: anything owed from shares taken back, and the suspension conditions.
  app.get("/v1/businesses/:id/standing", { preHandler: requireUser }, async (req) => {
    const b = await db.one(`SELECT * FROM businesses WHERE id=$1`, [(req.params as any).id]);
    if (!b || b.owner_id !== req.user!.id) throw notFound("Business");
    const frozen = await db.one(`SELECT COALESCE(sum(fee_kobo + subsidy_kobo),0)::bigint AS k FROM assessments WHERE center_id=$1 AND centre_paid_at IS NULL AND status IN ('passed','failed') AND audit_status IS DISTINCT FROM 'voided'`, [b.id]);
    return {
      status: b.status, suspendedAt: b.suspended_at, conditions: condView(b.reinstate_conditions), probationLeft: Number(b.probation_left),
      owedKobo: await owedByOwner(db, b.owner_id), heldFeesKobo: Number(frozen.k), heldShareKobo: Math.round((Number(frozen.k) * config.vetting.centreShareBps) / 10_000), walletKobo: await balance(db as any, "user", b.owner_id, "available"),
    };
  });

  // The owner says what they did about a condition (staff still decide if it's met).
  app.post("/v1/businesses/:id/conditions/:cid", { preHandler: requireUser }, async (req) => {
    const { note } = z.object({ note: z.string().trim().min(10, "Say what you did, in at least 10 characters").max(600) }).parse(req.body);
    const p = req.params as any;
    const b = await db.one(`SELECT * FROM businesses WHERE id=$1`, [p.id]);
    if (!b || b.owner_id !== req.user!.id) throw notFound("Business");
    const list = condView(b.reinstate_conditions);
    const c = list.find((x) => x.id === p.cid);
    if (!c) throw notFound("Condition");
    c.ownerNote = note; c.ownerAt = new Date().toISOString();
    await db.query(`UPDATE businesses SET reinstate_conditions=$2::jsonb WHERE id=$1`, [b.id, JSON.stringify(list)]);
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'business.condition_response',$2,$3)`, [req.user!.id, b.id, JSON.stringify({ condition: c.text, note })]);
    return { conditions: list };
  });

  // Pay back what's owed from the wallet (as much as it holds).
  app.post("/v1/businesses/:id/repay", { preHandler: requireUser }, async (req) => {
    const b = await db.one(`SELECT * FROM businesses WHERE id=$1`, [(req.params as any).id]);
    if (!b || b.owner_id !== req.user!.id) throw notFound("Business");
    const owed = await owedByOwner(db, b.owner_id);
    if (owed <= 0) return { paidKobo: 0, owedKobo: 0 };
    const pay = await db.tx(async (q) => {
      const avail = await balance(q, "user", b.owner_id, "available");
      const amt = Math.min(owed, Math.max(avail, 0));
      if (amt <= 0) throw conflict("insufficient_funds", "Add money to your wallet first", { shortByKobo: owed });
      await post(q, { kind: "clawback_repay", idempotencyKey: `claw-repay:${b.owner_id}:${owed}:${Date.now()}`, refType: "business", refId: b.id, memo: "Repaid centre shares taken back",
        lines: [{ account: userAvail(b.owner_id), amountKobo: -amt }, { account: clawbackDue(b.owner_id), amountKobo: amt }] });
      return amt;
    });
    return { paidKobo: pay, owedKobo: owed - pay };
  });

  // ---- Training programmes ----
  app.post("/v1/businesses/:id/programs", { preHandler: requireUser }, async (req) => {
    const b = z
      .object({
        category: z.string(), title: z.string().trim().min(5).max(120), description: z.string().trim().min(20).max(3000),
        mode: z.enum(["in_person", "online", "hybrid"]), durationWeeks: z.number().int().min(1).max(104),
        priceKobo: z.number().int().min(0).max(5_000_000_00), seats: z.number().int().min(1).max(10_000).nullable().default(null),
        placementHours: z.number().int().min(0).max(500).default(0),
      })
      .parse(req.body);
    const biz = await db.one(`SELECT * FROM businesses WHERE id=$1`, [(req.params as any).id]);
    if (!biz || biz.owner_id !== req.user!.id) throw notFound("Business");
    if (biz.status !== "approved") throw conflict("not_approved", "Your business must be approved before you can list training");
    if (!biz.offers_training) throw conflict("training_off", "Turn on training for this business first");
    if (!(await db.one(`SELECT 1 FROM categories WHERE slug=$1 AND active`, [b.category]))) throw bad("Unknown trade");
    const p = await db.one(
      `INSERT INTO training_programs (business_id, category, title, description, mode, duration_weeks, price_kobo, seats, placement_hours)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [biz.id, b.category, b.title, b.description, b.mode, b.durationWeeks, b.priceKobo, b.seats, b.placementHours],
    );
    return programView(p);
  });

  app.patch("/v1/programs/:id", { preHandler: requireUser }, async (req) => {
    const { active } = z.object({ active: z.boolean() }).parse(req.body);
    const p = await db.one(`SELECT p.*, b.owner_id FROM training_programs p JOIN businesses b ON b.id=p.business_id WHERE p.id=$1`, [(req.params as any).id]);
    if (!p || p.owner_id !== req.user!.id) throw notFound("Programme");
    if (active && p.admin_paused) throw conflict("admin_paused", `Hourpay paused this course: ${p.admin_note ?? "under review"}. Contact support on WhatsApp to resume it`);
    await db.query(`UPDATE training_programs SET active=$2 WHERE id=$1`, [p.id, active]);
    return { ok: true };
  });

  // Learners browse: verified providers only, nearest state first, online courses visible everywhere.
  // (The same order recommends courses after a failed assessment: see programsFor.)
  app.get("/v1/training", { preHandler: requireUser }, async (req) => {
    const qs = z.object({ category: z.string().optional(), mode: z.enum(["in_person", "online", "hybrid"]).optional() }).parse(req.query ?? {});
    const params: unknown[] = [req.user!.id];
    let where = `p.active AND NOT p.admin_paused AND b.status='approved' AND (SELECT country FROM users WHERE id=b.owner_id) = (SELECT country FROM users WHERE id=$1)`;
    if (qs.category) where += ` AND p.category = $${params.push(qs.category)}`;
    if (qs.mode) where += ` AND p.mode = $${params.push(qs.mode)}`;
    const rows = await db.query(
      `SELECT p.*, c.name AS category_name, b.name AS business_name, b.city, b.state, b.status AS biz_status,
              (SELECT count(*)::int FROM training_enrollments e WHERE e.program_id=p.id AND e.status NOT IN ('cancelled','refunded')) AS enrolled
         FROM training_programs p JOIN businesses b ON b.id=p.business_id JOIN categories c ON c.slug=p.category
        WHERE ${where} LIMIT 200`,
      params,
    );
    const u = await db.one(`SELECT base_lat, base_lng FROM users WHERE id=$1`, [req.user!.id]);
    const home = u?.base_lat != null ? nearestPlace(u.base_lat, u.base_lng) : null;
    const rank = (r: any) => (r.mode === "online" ? 1 : home && r.city === home.city ? 0 : home && r.state === home.state ? 1 : 2);
    // Courses that pledge paid work to graduates come first within each distance band.
    return rows.sort((a, b) => rank(a) - rank(b) || Number(b.placement_hours > 0) - Number(a.placement_hours > 0) || Number(a.price_kobo) - Number(b.price_kobo)).map(programView);
  });

  app.post("/v1/training/:id/enroll", { preHandler: requireUser }, async (req) => {
    const u = req.user!;
    const p = await db.one(
      `SELECT p.*, b.owner_id, b.status AS biz_status, (SELECT country FROM users WHERE id=b.owner_id) AS country, (SELECT count(*)::int FROM training_enrollments e WHERE e.program_id=p.id AND e.status NOT IN ('cancelled','refunded')) AS enrolled
         FROM training_programs p JOIN businesses b ON b.id=p.business_id WHERE p.id=$1`,
      [(req.params as any).id],
    );
    if (!p || !p.active || p.admin_paused || p.biz_status !== "approved") throw notFound("Programme");
    if (p.owner_id === u.id) throw bad("You can't enrol in your own programme");
    const country = await countryOf(db, u.id);
    assertSameCountry(country, p.country, "This course");
    const existing = await db.one(`SELECT id, status FROM training_enrollments WHERE program_id=$1 AND learner_id=$2`, [p.id, u.id]);
    if (existing && !["cancelled", "refunded"].includes(existing.status)) return { id: existing.id, status: existing.status, alreadyEnrolled: true };
    if (p.seats != null && p.enrolled >= p.seats) throw conflict("full", "This programme is full");
    const user = await db.one(`SELECT kyc_level, shield_kobo FROM users WHERE id=$1`, [u.id]);
    if (user.kyc_level < 1) throw new ApiError(403, "kyc_required", "Verify your identity first");
    const price = Number(p.price_kobo);
    await assure(db, u, "payment", { amountKobo: price, shieldKobo: Number(user.shield_kobo) });
    return db.tx(async (q) => {
      const e = existing
        ? await q.one(`UPDATE training_enrollments SET status='enrolled', price_kobo=$2, created_at=now(), completed_at=NULL, issue=NULL, issue_at=NULL, resolution=NULL, resolved_by=NULL WHERE id=$1 RETURNING *`, [existing.id, price])
        : await q.one(`INSERT INTO training_enrollments (program_id, learner_id, price_kobo) VALUES ($1,$2,$3) RETURNING *`, [p.id, u.id, price]);
      if (price > 0) {
        try {
          await post(q, {
            kind: "training_payment", idempotencyKey: `enrol:${e.id}:${new Date(e.created_at).getTime()}`, refType: "enrollment", refId: e.id, memo: `Training: ${p.title}`,
            lines: [{ account: userAvail(u.id), amountKobo: -price }, { account: enrollmentEscrow(e.id), amountKobo: price }],
          });
        } catch (x) {
          if (x instanceof ApiError && x.code === "insufficient_funds") throw conflict("insufficient_funds", `Add ${money(price, country)} to your wallet to enrol`, x.extra);
          throw x;
        }
      }
      return { id: e.id, status: e.status };
    });
  });

  app.get("/v1/enrollments", { preHandler: requireUser }, async (req) => {
    const rows = await db.query(
      `SELECT e.*, p.title, p.category, p.mode, p.duration_weeks, c.name AS category_name, b.name AS business_name, b.city, b.state, b.id AS business_id
         FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN categories c ON c.slug=p.category
         JOIN businesses b ON b.id=p.business_id WHERE e.learner_id=$1 ORDER BY e.created_at DESC`,
      [req.user!.id],
    );
    return rows.map((e) => ({
      id: e.id, status: e.status, priceKobo: Number(e.price_kobo), programTitle: e.title, category: e.category, categoryName: e.category_name,
      mode: e.mode, durationWeeks: e.duration_weeks, business: { id: e.business_id, name: e.business_name, city: e.city, state: e.state },
      createdAt: e.created_at, completedAt: e.completed_at, issue: e.issue, issueAt: e.issue_at, resolution: e.status === "refunded" ? e.resolution : null,
      ...(e.status === "enrolled" ? enrolmentTiming(e.created_at, e.duration_weeks) : { endsAt: null, overdue: false }),
      canCancel: e.status === "enrolled" && Date.now() - new Date(e.created_at).getTime() < config.training.cancelWindowHours * 3_600_000,
    }));
  });

  // Learner changes their mind within 48 h: full refund.
  app.post("/v1/enrollments/:id/cancel", { preHandler: requireUser }, async (req) => {
    const e = await db.one(`SELECT * FROM training_enrollments WHERE id=$1`, [(req.params as any).id]);
    if (!e || e.learner_id !== req.user!.id) throw notFound("Enrolment");
    if (e.status !== "enrolled") throw conflict("bad_state", `This enrolment is ${e.status}`);
    if (Date.now() - new Date(e.created_at).getTime() > config.training.cancelWindowHours * 3_600_000) {
      throw conflict("window_closed", "The 48-hour cancellation window has passed. Contact support on WhatsApp if there's a problem");
    }
    await db.tx(async (q) => {
      await q.query(`UPDATE training_enrollments SET status='cancelled' WHERE id=$1`, [e.id]);
      const price = Number(e.price_kobo);
      if (price > 0) {
        await post(q, {
          kind: "training_refund", idempotencyKey: `enrol-refund:${e.id}:${new Date(e.created_at).getTime()}`, refType: "enrollment", refId: e.id, memo: "Training refunded",
          lines: [{ account: enrollmentEscrow(e.id), amountKobo: -price }, { account: userAvail(e.learner_id), amountKobo: price }],
        });
      }
    });
    return { status: "cancelled" };
  });

  // Provider marks a learner as completed: they get paid (minus Hourpay's commission).
  app.post("/v1/enrollments/:id/complete", { preHandler: requireUser }, async (req) => {
    const e = await db.one(
      `SELECT e.*, b.owner_id, p.title FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN businesses b ON b.id=p.business_id WHERE e.id=$1`,
      [(req.params as any).id],
    );
    if (!e || e.owner_id !== req.user!.id) throw notFound("Enrolment");
    if (e.status !== "enrolled") throw conflict("bad_state", `This enrolment is ${e.status}`);
    if (e.learner_id === req.user!.id) throw forbidden();
    const r = await db.tx((q) => payOutEnrolment(q, e));
    await tellGraduate(db, e.id);
    return { status: "completed", ...r };
  });
}
