import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { ApiError, bad, conflict, forbidden, notFound, randomDigits } from "../lib/util.js";
import { requireAdmin, requireUser } from "./auth.js";
import { assure } from "./liveness/policy.js";
import { assessmentEscrow, platform, post, userAvail, type Line } from "./ledger.js";
import { findCity, nearestPlace } from "../lib/ngLocations.js";
import { haversineM } from "../lib/util.js";
import { canGenerateTests, cleanQuestions, generateTest } from "./ai.js";
import { issueCertificate, revokeCertificate } from "./certificates.js";
import { notify } from "./notify.js";

/**
 * Skill vetting. A worker pays a fee per trade, proves it's them with a face check, then passes an online
 * theory test and/or a practical at an approved assessment centre. Passing gives a "Vetted" badge on that
 * trade for 24 months. Revenue: online-only fees go to Hourpay; physical fees split 70/30 with the centre.
 *
 * Online tests are written per candidate and per attempt by AI from the trade and real jobs posted for it
 * (falling back to the reviewed question bank). Practicals are guarded against centre fraud: named assessors,
 * a face check on the candidate's own phone at check-in and again at the end, no assessing people you're linked
 * to, the centre's share paid the same for a pass or a fail and held for 14 days, random audits, and pass-rate
 * monitoring (see docs/14 §2a).
 */

type Mode = "online" | "physical" | "both";
const OPEN = ["paid", "online_in_progress", "online_passed", "booked", "checked_in"];

async function bankSize(q: Q, category: string) {
  return (await q.one(`SELECT count(*)::int AS n FROM assessment_questions WHERE category=$1 AND active`, [category])).n as number;
}
/** The configured mode, minus the online stage when there's no way to set a meaningful test (no AI, thin bank). */
async function effectiveMode(q: Q, cat: { slug: string; assessment_mode: Mode }): Promise<Mode> {
  if (cat.assessment_mode === "physical") return "physical";
  if (canGenerateTests()) return cat.assessment_mode;
  const enough = (await bankSize(q, cat.slug)) >= config.vetting.minBankSize;
  if (enough) return cat.assessment_mode;
  return "physical"; // no usable test yet: the centre assesses theory and practice in person
}

/** Calendar day in Lagos (UTC+1, no daylight saving), e.g. "2026-12-08". */
export const lagosDay = (d: Date | string | number) => new Date(new Date(d).getTime() + 3_600_000).toISOString().slice(0, 10);
const missedSlot = (a: any) => a.status === "booked" && !!a.slot_at && lagosDay(Date.now()) > lagosDay(a.slot_at);
/** What the candidate can still do with a booked practical. */
function bookingRules(a: any) {
  if (a.status !== "booked" || !a.slot_at) return null;
  const msLeft = new Date(a.slot_at).getTime() - Date.now();
  const missed = missedSlot(a);
  const reschedulesLeft = Math.max(0, config.vetting.rescheduleLimit - (a.reschedules ?? 0));
  return {
    missed,
    reschedulesLeft,
    canReschedule: reschedulesLeft > 0 && (missed || msLeft > config.vetting.rescheduleCutoffMin * 60_000),
    canCancel: msLeft >= config.vetting.cancelBookingHours * 3_600_000,
    // Cancelling a practical-only assessment refunds the fee; with an online part already passed, it just frees the slot.
    cancelRefunds: a.mode === "physical",
    canCheckIn: !missed && (lagosDay(Date.now()) === lagosDay(a.slot_at) || msLeft <= config.vetting.checkinEarlyMin * 60_000),
  };
}

const view = (a: any) => ({
  id: a.id, category: a.category, categoryName: a.category_name, mode: a.mode, feeKobo: Number(a.fee_kobo), status: a.status,
  onlineScore: a.online_score, practicalScore: a.practical_score, assessorNotes: a.assessor_notes,
  centre: a.center_id ? { id: a.center_id, name: a.centre_name, address: a.centre_address, city: a.centre_city, state: a.centre_state } : null,
  slotAt: a.slot_at, checkedInAt: a.checked_in_at, decidedAt: a.decided_at, createdAt: a.created_at,
  passMark: a.pass_mark,
  finished: !!a.finish_check_id, // candidate's face check at the end of the practical
  questionsSource: a.questions_source ?? null,
  certificate: a.certificate_no ?? null, // set once passed; /v/<number> is the public proof
  booking: bookingRules(a),
  next: nextStep(a),
});
function nextStep(a: any): string | null {
  switch (a.status) {
    case "paid": return a.mode === "physical" ? "book" : "start_online";
    case "online_in_progress": return "continue_online";
    case "online_passed": return "book";
    case "booked": return "check_in";
    case "checked_in": return "finish";
    default: return null;
  }
}
const SELECT = `SELECT a.*, c.name AS category_name, c.pass_mark, b.name AS centre_name, b.address AS centre_address, b.city AS centre_city, b.state AS centre_state,
       (SELECT ct.number FROM certificates ct WHERE ct.assessment_id=a.id AND ct.revoked_at IS NULL) AS certificate_no
  FROM assessments a JOIN categories c ON c.slug=a.category LEFT JOIN businesses b ON b.id=a.center_id`;

/** Close an assessment: move the fee out of escrow and, on a pass, put the Vetted badge on the skill. */
async function settle(q: Q, a: any, passed: boolean, centreOwnerId: string | null) {
  if (centreOwnerId) {
    // Practical: the badge is given now, but the money stays in escrow until the hold ends (and any audit clears).
    if (passed) await grantBadge(q, a);
    return;
  }
  await payFee(q, a, null);
  if (passed) await grantBadge(q, a);
}

async function grantBadge(q: Q, a: any) {
  const s = await q.one(
    `UPDATE worker_skills SET vetted_at=now(), vetted_until=now() + make_interval(months => $3::int), vetted_assessment_id=$4
      WHERE user_id=$1 AND category=$2 RETURNING vetted_until`,
    [a.user_id, a.category, config.vetting.validityMonths, a.id],
  );
  const fresh = await q.one(`SELECT * FROM assessments WHERE id=$1`, [a.id]); // scores just written
  await issueCertificate(q, a.user_id, a.category, s?.vetted_until ?? new Date(Date.now() + config.vetting.validityMonths * 30.44 * 86_400_000), { assessment: fresh ?? a });
}

/** Fee out of escrow: Hourpay's share, and the centre's (the same for a pass or a fail, so passing earns them nothing extra). */
async function payFee(q: Q, a: any, centreOwnerId: string | null) {
  const fee = Number(a.fee_kobo);
  if (fee > 0) {
    const centreShare = centreOwnerId ? Math.round((fee * config.vetting.centreShareBps) / 10_000) : 0;
    const lines: Line[] = [{ account: assessmentEscrow(a.id), amountKobo: -fee }, { account: platform("assessment_revenue"), amountKobo: fee - centreShare }];
    if (centreShare) lines.push({ account: userAvail(centreOwnerId!), amountKobo: centreShare });
    await post(q, { kind: "assessment_settled", idempotencyKey: `assess-settle:${a.id}`, refType: "assessment", refId: a.id, memo: "Skill assessment", lines });
  }
}

/** Sweep: pay centres whose hold has ended and whose result isn't under audit. */
export async function releaseCentreShares(db: Db) {
  const due = await db.query(
    `SELECT a.*, b.owner_id AS centre_owner FROM assessments a JOIN businesses b ON b.id=a.center_id
      WHERE a.centre_release_at <= now() AND a.centre_paid_at IS NULL AND a.status IN ('passed','failed')
        AND (a.audit_status IS NULL OR a.audit_status='cleared') LIMIT 100`,
  );
  for (const a of due) {
    await db.tx(async (q) => {
      await payFee(q, a, a.centre_owner);
      await q.query(`UPDATE assessments SET centre_paid_at=now() WHERE id=$1`, [a.id]);
    });
  }
  return due.length;
}

/** Owner (for any trade the centre lists) or a named assessor for that trade. */
async function qualifiedFor(q: Q, userId: string, centreId: string, category: string): Promise<boolean> {
  const r = await q.one(
    `SELECT 1 FROM businesses b WHERE b.id=$1 AND $3 = ANY(b.assessment_categories)
        AND (b.owner_id=$2 OR EXISTS (SELECT 1 FROM centre_assessors ca WHERE ca.business_id=b.id AND ca.user_id=$2 AND ca.status='active' AND $3 = ANY(ca.categories)))`,
    [centreId, userId, category]);
  return !!r;
}

/** Is the assessor linked to the candidate? Worked together, shared a phone, or works at the same centre. */
export async function linked(q: Q, assessorId: string, candidateId: string): Promise<string | null> {
  const worked = await q.one(
    `SELECT 1 FROM engagements WHERE (worker_id=$1 AND hirer_id=$2) OR (worker_id=$2 AND hirer_id=$1) LIMIT 1`, [assessorId, candidateId]);
  if (worked) return "You've worked with this candidate on Hourpay";
  const device = await q.one(`SELECT 1 FROM devices a JOIN devices b ON a.id=b.id WHERE a.user_id=$1 AND b.user_id=$2 LIMIT 1`, [assessorId, candidateId]);
  if (device) return "You and this candidate have used the same phone";
  const staff = await q.one(
    `SELECT 1 FROM businesses b WHERE b.owner_id=$2 AND (b.owner_id=$1 OR EXISTS (SELECT 1 FROM centre_assessors ca WHERE ca.business_id=b.id AND ca.user_id=$1 AND ca.status='active'))
     UNION SELECT 1 FROM centre_assessors x JOIN centre_assessors y ON x.business_id=y.business_id
      WHERE x.user_id=$1 AND y.user_id=$2 AND x.status='active' AND y.status='active' LIMIT 1`, [assessorId, candidateId]);
  if (staff) return "This candidate works at your centre";
  // A centre doesn't mark its own learners: training and testing stay independent (and partners hire their graduates).
  const trained = await q.one(
    `SELECT 1 FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN businesses b ON b.id=p.business_id
      WHERE e.learner_id=$2 AND e.status IN ('enrolled','completed')
        AND (b.owner_id=$1 OR EXISTS (SELECT 1 FROM centre_assessors ca WHERE ca.business_id=b.id AND ca.user_id=$1 AND ca.status='active')) LIMIT 1`,
    [assessorId, candidateId]);
  if (trained) return "This candidate trained with your business";
  return null;
}

export function assessmentRoutes(app: FastifyInstance, db: Db) {
  // What it takes to get vetted in each trade (shown before paying).
  app.get("/v1/vetting/catalog", async () => {
    const cats = await db.query(`SELECT slug, name, group_name, assessment_mode, assessment_fee_kobo, pass_mark FROM categories WHERE active ORDER BY group_name, name`);
    const out = [];
    for (const c of cats) {
      out.push({ category: c.slug, name: c.name, group: c.group_name, mode: await effectiveMode(db, c), feeKobo: Number(c.assessment_fee_kobo), passMark: c.pass_mark, validityMonths: config.vetting.validityMonths,
      onlineQuestions: config.vetting.onlineQuestions, onlineMinutes: config.vetting.onlineMinutes, aiWritten: canGenerateTests() });
    }
    return out;
  });

  app.get("/v1/assessments", { preHandler: requireUser }, async (req) =>
    (await db.query(`${SELECT} WHERE a.user_id=$1 ORDER BY a.created_at DESC`, [req.user!.id])).map(view),
  );

  // Pay for an attempt. Money waits in escrow until the result.
  app.post("/v1/assessments", { preHandler: requireUser }, async (req) => {
    const idem = req.headers["idempotency-key"];
    if (typeof idem !== "string" || idem.length < 8) throw bad("Idempotency-Key header is required");
    const { category } = z.object({ category: z.string() }).parse(req.body);
    const u = req.user!;
    const user = await db.one(`SELECT kyc_level, shield_kobo FROM users WHERE id=$1`, [u.id]);
    if (user.kyc_level < 1) throw new ApiError(403, "kyc_required", "Verify your identity before getting vetted");
    const replay = await db.one(`SELECT ref_id FROM journal_entries WHERE idempotency_key=$1`, [`assess:${u.id}:${idem}`]);
    if (replay) return view(await db.one(`${SELECT} WHERE a.id=$1`, [replay.ref_id]));

    const cat = await db.one(`SELECT * FROM categories WHERE slug=$1`, [category]);
    if (!cat) throw bad("Unknown trade");
    const skill = await db.one(`SELECT vetted_until FROM worker_skills WHERE user_id=$1 AND category=$2`, [u.id, category]);
    if (!skill) throw bad("Add this trade to your skills first, with your hourly rate");
    if (skill.vetted_until && new Date(skill.vetted_until).getTime() - Date.now() > 60 * 86_400_000) {
      throw conflict("already_vetted", "You're already vetted in this trade. You can renew in the last 60 days before it expires");
    }
    const open = await db.one(`SELECT id FROM assessments WHERE user_id=$1 AND category=$2 AND status = ANY($3)`, [u.id, category, OPEN]);
    if (open) throw conflict("assessment_open", "You already have an assessment in progress for this trade", { assessmentId: open.id });
    const lastFail = await db.one(
      `SELECT decided_at FROM assessments WHERE user_id=$1 AND category=$2 AND status IN ('failed','online_failed') ORDER BY decided_at DESC LIMIT 1`,
      [u.id, category],
    );
    if (lastFail) {
      const until = new Date(lastFail.decided_at).getTime() + config.vetting.retakeCooldownDays * 86_400_000;
      if (until > Date.now()) throw conflict("retake_cooldown", `You can retake this assessment from ${new Date(until).toDateString()}`, { retakeAt: new Date(until).toISOString() });
    }
    const fee = Number(cat.assessment_fee_kobo);
    await assure(db, u, "payment", { amountKobo: fee, shieldKobo: Number(user.shield_kobo) });
    const mode = await effectiveMode(db, cat);
    const a = await db.tx(async (q) => {
      const row = await q.one(`INSERT INTO assessments (user_id, category, mode, fee_kobo) VALUES ($1,$2,$3,$4) RETURNING id`, [u.id, category, mode, fee]);
      try {
        await post(q, {
          kind: "assessment_fee", idempotencyKey: `assess:${u.id}:${idem}`, refType: "assessment", refId: row.id, memo: `Assessment: ${cat.name}`,
          lines: [{ account: userAvail(u.id), amountKobo: -fee }, { account: assessmentEscrow(row.id), amountKobo: fee }],
        });
      } catch (e) {
        if (e instanceof ApiError && e.code === "insufficient_funds") throw conflict("insufficient_funds", `Add ₦${(fee / 100).toLocaleString()} to your wallet to pay for this assessment`, e.extra);
        throw e;
      }
      return row;
    });
    return view(await db.one(`${SELECT} WHERE a.id=$1`, [a.id]));
  });

  const mine = async (id: string, userId: string) => {
    const a = await db.one(`${SELECT} WHERE a.id=$1`, [id]);
    if (!a) throw notFound("Assessment");
    if (a.user_id !== userId) throw forbidden();
    return a;
  };

  // Refund if nothing has started yet.
  app.post("/v1/assessments/:id/cancel", { preHandler: requireUser }, async (req) => {
    const a = await mine((req.params as any).id, req.user!.id);
    if (a.status === "booked") {
      const rules = bookingRules(a)!;
      if (!rules.canCancel) {
        throw conflict("too_late_to_cancel", rules.missed
          ? "You missed this practical, so it can't be cancelled. Reschedule it instead"
          : `Bookings can be cancelled up to ${config.vetting.cancelBookingHours} hours before. You can still reschedule`);
      }
      if (a.mode === "both") {
        // The online part is done, so there's nothing to refund: free the slot and let them book again later.
        await db.query(`UPDATE assessments SET status='online_passed', center_id=NULL, slot_at=NULL, checkin_code=NULL WHERE id=$1 AND status='booked'`, [a.id]);
        return { status: "online_passed", refundedKobo: 0 };
      }
    } else if (a.status !== "paid") throw conflict("bad_state", "This assessment has already started and can't be refunded");
    await db.tx(async (q) => {
      await q.query(`UPDATE assessments SET status='cancelled', decided_at=now(), checkin_code=NULL WHERE id=$1 AND status IN ('paid','booked')`, [a.id]);
      if (Number(a.fee_kobo) > 0) {
        await post(q, {
          kind: "assessment_refund", idempotencyKey: `assess-refund:${a.id}`, refType: "assessment", refId: a.id, memo: "Assessment refunded",
          lines: [{ account: assessmentEscrow(a.id), amountKobo: -Number(a.fee_kobo) }, { account: userAvail(a.user_id), amountKobo: Number(a.fee_kobo) }],
        });
      }
    });
    return { status: "cancelled", refundedKobo: Number(a.fee_kobo) };
  });

  // ---- Online theory test ----
  app.post("/v1/assessments/:id/online/start", { preHandler: requireUser }, async (req) => {
    const a = await mine((req.params as any).id, req.user!.id);
    if (a.mode === "physical") throw conflict("bad_state", "This trade is assessed in person only");
    if (a.status === "online_in_progress") {
      // Resume on the same attempt (same questions, same clock). No second face check needed within the window.
      return questionsFor(a);
    }
    if (a.status !== "paid") throw conflict("bad_state", `This assessment is ${a.status.replace(/_/g, " ")}`);
    await assure(db, req.user!, "assessment_start");
    const { ids: qIds, source } = await buildTest(a);
    if (qIds.length < Math.min(config.vetting.minBankSize, config.vetting.onlineQuestions)) {
      throw new ApiError(503, "test_unavailable", "We couldn't prepare your test just now. Please try again in a few minutes");
    }
    const qs = qIds.map((id) => ({ id }));
    const check = await db.one(`SELECT id FROM liveness_checks WHERE user_id=$1 AND result='pass' ORDER BY decided_at DESC LIMIT 1`, [a.user_id]);
    await db.query(
      `UPDATE assessments SET status='online_in_progress', online_question_ids=$2::uuid[], online_started_at=now(), candidate_check_id=$3, questions_source=$4 WHERE id=$1`,
      [a.id, qs.map((x) => x.id), check?.id ?? null, source],
    );
    return questionsFor(await db.one(`SELECT * FROM assessments WHERE id=$1`, [a.id]));
  });

  /**
   * A test written by Claude for this candidate and this attempt, from the trade and real jobs posted for it. No two
   * candidates get the same question: it avoids what this candidate has seen and other candidates' recent questions,
   * and any exact repeat of a question already asked in this trade is dropped. One retry if a reply comes back short.
   * With AI on, a test is never filled from the shared bank (that would make it shared): the candidate is asked to try
   * again shortly. The reviewed bank is used only when AI is off for this server (no ANTHROPIC_API_KEY).
   */
  async function buildTest(a: any): Promise<{ ids: string[]; source: "ai" | "bank" }> {
    const n = config.vetting.onlineQuestions;
    if (canGenerateTests()) {
      const cat = await db.one(`SELECT name, group_name FROM categories WHERE slug=$1`, [a.category]);
      const jobs = await db.query(
        `SELECT title, description FROM jobs WHERE category=$1 AND status <> 'draft' ORDER BY created_at DESC LIMIT 12`, [a.category]);
      const mineSeen = await db.query(
        `SELECT q.question FROM assessment_questions q JOIN assessments x ON x.id=q.assessment_id WHERE x.user_id=$1 AND x.category=$2`,
        [a.user_id, a.category]);
      const others = await db.query(
        `SELECT q.question FROM assessment_questions q JOIN assessments x ON x.id=q.assessment_id
          WHERE x.category=$1 AND x.user_id <> $2 ORDER BY x.online_started_at DESC NULLS LAST LIMIT 40`, [a.category, a.user_id]);
      const avoid = [...mineSeen, ...others].map((r) => r.question as string);
      const want = Math.min(config.vetting.minBankSize, n);
      let good: ReturnType<typeof cleanQuestions> = [];
      for (let attempt = 0; attempt < 2 && good.length < n; attempt++) {
        const raw = await generateTest({ trade: cat.name, group: cat.group_name, count: n, recentJobs: jobs.map((j) => `${j.title}: ${j.description}`), avoid: [...avoid, ...good.map((g) => g.question)] });
        if (!raw) continue;
        const fresh = cleanQuestions(raw, [...avoid, ...good.map((g) => g.question)]);
        // Drop any question already asked in this trade, to anyone (the prompt only shows the recent ones).
        const asked = fresh.length ? await db.query(
          `SELECT lower(question) AS q FROM assessment_questions WHERE category=$1 AND lower(question) = ANY($2::text[])`,
          [a.category, fresh.map((g) => g.question.toLowerCase())]) : [];
        const dup = new Set(asked.map((r) => r.q as string));
        good = [...good, ...fresh.filter((g) => !dup.has(g.question.toLowerCase()))].slice(0, n);
      }
      if (good.length < want) return { ids: [], source: "ai" }; // caller: "couldn't prepare your test, try again"
      {
        const ids: string[] = [];
        for (const g of good) {
          const r = await db.one(
            `INSERT INTO assessment_questions (category, question, options, answer_index, active, source, assessment_id, topic, explanation)
             VALUES ($1,$2,$3::jsonb,$4,false,'ai',$5,$6,$7) RETURNING id`,
            [a.category, g.question, JSON.stringify(g.options), g.answerIndex, a.id, g.topic.slice(0, 80), g.explanation.slice(0, 500)]);
          ids.push(r.id);
        }
        return { ids, source: "ai" };
      }
    }
    // AI off: the reviewed bank, preferring questions this candidate hasn't had before.
    const bank = await db.query(
      `SELECT q.id FROM assessment_questions q WHERE q.category=$1 AND q.active
        ORDER BY EXISTS (SELECT 1 FROM assessments x WHERE x.user_id=$3 AND x.category=$1 AND q.id = ANY(x.online_question_ids)), random() LIMIT $2`,
      [a.category, n, a.user_id]);
    return { ids: bank.map((x) => x.id as string), source: "bank" };
  }

  async function questionsFor(a: any) {
    const rows = await db.query(`SELECT id, question, options FROM assessment_questions WHERE id = ANY($1::uuid[])`, [a.online_question_ids]);
    const order = new Map<string, number>((a.online_question_ids as string[]).map((id, i) => [id, i]));
    rows.sort((x, y) => order.get(x.id)! - order.get(y.id)!);
    const deadline = new Date(new Date(a.online_started_at).getTime() + config.vetting.onlineMinutes * 60_000);
    return { assessmentId: a.id, deadline: deadline.toISOString(), questions: rows.map((r) => ({ id: r.id, question: r.question, options: r.options })) };
  }

  app.post("/v1/assessments/:id/online/submit", { preHandler: requireUser }, async (req) => {
    const { answers } = z.object({ answers: z.record(z.string(), z.number().int().min(0).max(9)) }).parse(req.body);
    const a = await mine((req.params as any).id, req.user!.id);
    if (a.status !== "online_in_progress") throw conflict("bad_state", `This test is ${a.status.replace(/_/g, " ")}`);
    const late = Date.now() > new Date(a.online_started_at).getTime() + (config.vetting.onlineMinutes + 1) * 60_000; // 1 min grace for slow networks
    const key = await db.query(`SELECT id, answer_index FROM assessment_questions WHERE id = ANY($1::uuid[])`, [a.online_question_ids]);
    const correct = late ? 0 : key.filter((k) => answers[k.id] === k.answer_index).length;
    const score = Math.round((correct / Math.max(1, key.length)) * 100);
    const passed = score >= a.pass_mark;
    await db.tx(async (q) => {
      if (!passed) {
        await q.query(`UPDATE assessments SET status='online_failed', online_score=$2, decided_at=now() WHERE id=$1`, [a.id, score]);
        await settle(q, a, false, null);
      } else if (a.mode === "online") {
        await q.query(`UPDATE assessments SET status='passed', online_score=$2, decided_at=now() WHERE id=$1`, [a.id, score]);
        await settle(q, a, true, null);
      } else {
        await q.query(`UPDATE assessments SET status='online_passed', online_score=$2 WHERE id=$1`, [a.id, score]);
      }
    });
    return { score, passed, passMark: a.pass_mark, late, correct, total: key.length, next: passed && a.mode === "both" ? "book" : null };
  });

  // ---- Physical practical at an approved centre ----
  app.get("/v1/assessment-centres", { preHandler: requireUser }, async (req) => {
    const { category } = z.object({ category: z.string() }).parse(req.query);
    const rows = await db.query(
      `SELECT id, name, address, city, state, about FROM businesses
        WHERE status='approved' AND offers_assessment AND $1 = ANY(assessment_categories) AND owner_id <> $2`,
      [category, req.user!.id],
    );
    const u = await db.one(`SELECT base_lat, base_lng FROM users WHERE id=$1`, [req.user!.id]);
    const home = u?.base_lat != null ? nearestPlace(u.base_lat, u.base_lng) : null;
    // Nearest first (by the centre's city), else same city, then same state, then everything else.
    const km = (r: any) => {
      const c = findCity(r.state, r.city);
      return u?.base_lat != null && c ? Math.round(haversineM(u.base_lat, u.base_lng, c.lat, c.lng) / 1000) : null;
    };
    const rank = (r: any) => (home && r.city === home.city ? 0 : home && r.state === home.state ? 1 : 2);
    // Other practicals this candidate still has to book: a centre that assesses them too can do all of them in one visit.
    const waiting = await db.query(
      `SELECT a.id, a.category, c.name FROM assessments a JOIN categories c ON c.slug=a.category
        WHERE a.user_id=$1 AND a.category <> $2 AND ((a.mode='physical' AND a.status='paid') OR (a.mode='both' AND a.status='online_passed'))`,
      [req.user!.id, category]);
    const cats = await db.query(`SELECT id, assessment_categories FROM businesses WHERE id = ANY($1::uuid[])`, [rows.map((r) => r.id)]);
    const catsOf = new Map(cats.map((c) => [c.id, c.assessment_categories as string[]]));
    return rows.map((r) => ({
      ...r, distanceKm: km(r),
      alsoAssesses: waiting.filter((w) => catsOf.get(r.id)?.includes(w.category)).map((w) => ({ assessmentId: w.id, category: w.category, name: w.name })),
    }))
      .sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9) || rank(a) - rank(b) || a.name.localeCompare(b.name));
  });

  app.post("/v1/assessments/:id/book", { preHandler: requireUser }, async (req) => {
    const b = z.object({ centreId: z.string().uuid(), slotAt: z.string().datetime({ offset: true }) }).parse(req.body);
    const a = await mine((req.params as any).id, req.user!.id);
    const ready = (a.mode === "physical" && a.status === "paid") || (a.mode === "both" && a.status === "online_passed") || a.status === "booked";
    if (!ready) throw conflict("bad_state", a.mode === "both" && a.status === "paid" ? "Pass the online test first" : `This assessment is ${a.status.replace(/_/g, " ")}`);
    if (new Date(b.slotAt).getTime() < Date.now() + 30 * 60_000) throw bad("Pick a time at least 30 minutes from now");
    const moving = a.status === "booked";
    if (moving) {
      const rules = bookingRules(a)!;
      if (rules.reschedulesLeft === 0) throw conflict("reschedule_limit", `You've already moved this practical ${config.vetting.rescheduleLimit} times${a.mode === "physical" && rules.canCancel ? ". You can cancel it for a refund" : ""}`);
      if (!rules.canReschedule) throw conflict("too_late_to_reschedule", `Practicals can be moved up to ${config.vetting.rescheduleCutoffMin / 60} hours before. Go to the centre at your booked time`);
    }
    const c = await db.one(`SELECT id, owner_id FROM businesses WHERE id=$1 AND status='approved' AND offers_assessment AND $2 = ANY(assessment_categories)`, [b.centreId, a.category]);
    if (!c) throw bad("That centre doesn't assess this trade");
    // Conflict of interest: nobody is assessed at a centre they own.
    if (c.owner_id === req.user!.id) throw forbidden("You can't be assessed at your own centre. Choose another centre");
    // Several practicals at the same centre at the same time is one visit; at different centres they must be 3 h apart.
    const clash = await db.one(
      `SELECT c.name FROM assessments x JOIN categories c ON c.slug=x.category
        WHERE x.user_id=$1 AND x.id <> $2 AND x.status='booked' AND x.center_id <> $3 AND abs(extract(epoch FROM (x.slot_at - $4::timestamptz))) < 3 * 3600 LIMIT 1`,
      [req.user!.id, a.id, b.centreId, b.slotAt]);
    if (clash) throw conflict("slot_clash", `That's too close to your ${clash.name} practical at another centre. Pick a time at least 3 hours apart, or book the same centre`);
    await db.query(
      `UPDATE assessments SET status='booked', center_id=$2, slot_at=$3, checkin_code=NULL, reschedules = reschedules + $4 WHERE id=$1`,
      [a.id, b.centreId, b.slotAt, moving ? 1 : 0]);
    return view(await db.one(`${SELECT} WHERE a.id=$1`, [a.id]));
  });

  // Candidate at the centre: live face check on their own phone, then a short code for the assessor.
  app.post("/v1/assessments/:id/checkin", { preHandler: requireUser }, async (req) => {
    const a = await mine((req.params as any).id, req.user!.id);
    if (a.status !== "booked") throw conflict("bad_state", "Book a centre first");
    const rules = bookingRules(a)!;
    if (!rules.canCheckIn) {
      const day = new Date(a.slot_at).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone: "Africa/Lagos" });
      throw conflict(rules.missed ? "slot_missed" : "not_today", rules.missed
        ? `You missed this practical on ${day}. Reschedule it to check in`
        : `Your practical is on ${day}. You can check in on that day`);
    }
    await assure(db, req.user!, "assessment_checkin");
    const check = await db.one(`SELECT id FROM liveness_checks WHERE user_id=$1 AND result='pass' ORDER BY decided_at DESC LIMIT 1`, [a.user_id]);
    const code = randomDigits(6);
    // One visit: the same code checks the candidate in for every practical they've booked at this centre on the
    // same day (Lagos time, UTC+1). A practical booked for another day keeps its own visit.
    const rows = await db.query(
      `UPDATE assessments SET checkin_code=$3, checkin_expires_at=now() + make_interval(mins => $4::int), candidate_check_id=$5
        WHERE user_id=$1 AND center_id=$2 AND status='booked'
          AND (id=$6 OR ((slot_at AT TIME ZONE 'UTC') + interval '1 hour')::date = (($7::timestamptz AT TIME ZONE 'UTC') + interval '1 hour')::date)
       RETURNING id, category, checkin_expires_at`,
      [a.user_id, a.center_id, code, config.vetting.checkinMinutes, check?.id ?? null, a.id, a.slot_at],
    );
    const names = await db.query(`SELECT slug, name FROM categories WHERE slug = ANY($1)`, [rows.map((r) => r.category)]);
    return {
      code, expiresAt: rows[0].checkin_expires_at, centre: a.centre_name,
      trades: rows.map((r) => ({ assessmentId: r.id, category: r.category, name: names.find((n) => n.slug === r.category)?.name ?? r.category })),
    };
  });

  // Candidate, at the end of the practical: a second face check on their own phone, so nobody else can sit it for them.
  app.post("/v1/assessments/:id/finish", { preHandler: requireUser }, async (req) => {
    const a = await mine((req.params as any).id, req.user!.id);
    if (a.status !== "checked_in") throw conflict("bad_state", "You can finish once the assessor has checked you in");
    await assure(db, req.user!, "assessment_finish");
    const check = await db.one(
      `SELECT id FROM liveness_checks WHERE user_id=$1 AND result='pass' AND mode='active' AND decided_at > $2 ORDER BY decided_at DESC LIMIT 1`,
      [a.user_id, a.checked_in_at]);
    if (!check) throw new ApiError(428, "liveness_required", "Do a quick face check to finish", { action: "assessment_finish", tier: "NOW_ACTIVE" });
    await db.query(`UPDATE assessments SET finish_check_id=$2 WHERE id=$1`, [a.id, check.id]);
    return { finished: true };
  });

  // ---- Assessor console (centre owner and the assessors they've named) ----
  const myCentreIds = async (userId: string) =>
    (await db.query(
      `SELECT b.id FROM businesses b WHERE b.status='approved' AND b.offers_assessment
          AND (b.owner_id=$1 OR EXISTS (SELECT 1 FROM centre_assessors ca WHERE ca.business_id=b.id AND ca.user_id=$1 AND ca.status='active'))`,
      [userId])).map((r) => r.id as string);

  // Centres where this user is a named assessor (not the owner): they get the centre console too.
  app.get("/v1/centre/memberships", { preHandler: requireUser }, async (req) =>
    db.query(
      `SELECT b.id, b.name, b.city, b.state FROM centre_assessors ca JOIN businesses b ON b.id=ca.business_id
        WHERE ca.user_id=$1 AND ca.status='active' AND b.status='approved' AND b.offers_assessment AND b.owner_id <> $1 ORDER BY b.name`,
      [req.user!.id]));

  // Owner names the people who run practicals. Each must be identity-verified; results are signed in their name.
  const ownCentre = async (id: string, userId: string) => {
    const b = await db.one(`SELECT * FROM businesses WHERE id=$1`, [id]);
    if (!b) throw notFound("Business");
    if (b.owner_id !== userId) throw forbidden();
    return b;
  };
  app.get("/v1/businesses/:id/assessors", { preHandler: requireUser }, async (req) => {
    const b = await ownCentre((req.params as any).id, req.user!.id);
    const rows = await db.query(
      `SELECT ca.user_id, ca.created_at, ca.categories, u.name, u.phone, u.kyc_level,
              (SELECT count(*)::int FROM assessments x WHERE x.center_id=$1 AND x.assessor_id=u.id AND x.status IN ('passed','failed')) AS results,
              (SELECT count(*)::int FROM assessments x WHERE x.center_id=$1 AND x.assessor_id=u.id AND x.status='passed') AS passes
         FROM centre_assessors ca JOIN users u ON u.id=ca.user_id WHERE ca.business_id=$1 AND ca.status='active' ORDER BY ca.created_at`, [b.id]);
    return rows.map((r) => ({ userId: r.user_id, name: r.name, phone: r.phone, kycLevel: r.kyc_level, addedAt: r.created_at, results: r.results, passes: r.passes, categories: r.categories }));
  });
  /** Trades must be ones the centre assesses. */
  const centreTrades = (b: any, cats: string[] | undefined) => {
    const list = cats ?? b.assessment_categories;
    const bad_ = list.filter((c: string) => !b.assessment_categories.includes(c));
    if (bad_.length) throw bad(`Your centre doesn't assess: ${bad_.join(", ")}. Add the trade to the centre first`);
    if (!list.length) throw bad("Pick at least one trade they're qualified to assess");
    return list as string[];
  };
  // Change which trades an assessor is qualified for.
  app.put("/v1/businesses/:id/assessors/:userId", { preHandler: requireUser }, async (req) => {
    const { categories } = z.object({ categories: z.array(z.string()).max(40) }).parse(req.body);
    const p = req.params as any;
    const b = await ownCentre(p.id, req.user!.id);
    const list = centreTrades(b, categories);
    const r = await db.one(`UPDATE centre_assessors SET categories=$3 WHERE business_id=$1 AND user_id=$2 AND status='active' RETURNING user_id`, [b.id, p.userId, list]);
    if (!r) throw notFound("Assessor");
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'centre.assessor_trades',$2,$3::jsonb)`, [req.user!.id, `${b.id}:${p.userId}`, JSON.stringify({ categories: list })]);
    return { categories: list };
  });
  // The trades the centre assesses. A trade can't be dropped while candidates are booked for it.
  app.put("/v1/businesses/:id/assessment-trades", { preHandler: requireUser }, async (req) => {
    const { categories } = z.object({ categories: z.array(z.string()).min(1).max(40) }).parse(req.body);
    const b = await ownCentre((req.params as any).id, req.user!.id);
    if (!b.offers_assessment) throw bad("Turn on assessment centre for this business first");
    const known = await db.query(`SELECT slug FROM categories WHERE slug = ANY($1) AND active`, [categories]);
    if (known.length !== new Set(categories).size) throw bad("Unknown or retired skill in the list");
    const dropped = (b.assessment_categories as string[]).filter((c) => !categories.includes(c));
    if (dropped.length) {
      const busy = await db.one(`SELECT c.name FROM assessments a JOIN categories c ON c.slug=a.category WHERE a.center_id=$1 AND a.category = ANY($2) AND a.status IN ('booked','checked_in') LIMIT 1`, [b.id, dropped]);
      if (busy) throw conflict("trade_in_use", `Candidates are booked for ${busy.name}. Finish or move those first`);
    }
    await db.tx(async (q) => {
      await q.query(`UPDATE businesses SET assessment_categories=$2 WHERE id=$1`, [b.id, [...new Set(categories)]]);
      // Assessors lose trades the centre no longer assesses.
      await q.query(`UPDATE centre_assessors SET categories = ARRAY(SELECT unnest(categories) INTERSECT SELECT unnest($2::text[])) WHERE business_id=$1`, [b.id, categories]);
      await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'centre.trades',$2,$3::jsonb)`, [req.user!.id, b.id, JSON.stringify({ categories, dropped })]);
    });
    return { assessmentCategories: [...new Set(categories)] };
  });
  app.post("/v1/businesses/:id/assessors", { preHandler: requireUser }, async (req) => {
    const { phone, categories } = z.object({ phone: z.string().min(10).max(20), categories: z.array(z.string()).max(40).optional() }).parse(req.body);
    const b = await ownCentre((req.params as any).id, req.user!.id);
    if (!b.offers_assessment) throw bad("Turn on assessment centre for this business first");
    const trades = centreTrades(b, categories);
    const digits = phone.replace(/\D/g, "");
    const intl = digits.startsWith("234") ? `+${digits}` : `+234${digits.replace(/^0/, "")}`;
    const u = await db.one(`SELECT id, name, kyc_level FROM users WHERE phone=$1`, [intl]);
    if (!u) throw bad("Nobody on Hourpay has that number yet. Ask them to sign up and verify their identity first");
    if (u.id === b.owner_id) throw bad("You're already an assessor as the owner");
    if (u.kyc_level < 1) throw bad(`${u.name ?? "They"} need to verify their identity (NIN and face) before they can assess`);
    await db.query(
      `INSERT INTO centre_assessors (business_id, user_id, added_by, categories) VALUES ($1,$2,$3,$4)
       ON CONFLICT (business_id, user_id) DO UPDATE SET status='active', added_by=$3, created_at=now(), categories=$4`, [b.id, u.id, req.user!.id, trades]);
    await db.query(`INSERT INTO audit_log (actor_id, action, target) VALUES ($1,'centre.assessor_add',$2)`, [req.user!.id, `${b.id}:${u.id}`]);
    return { userId: u.id, name: u.name, categories: trades };
  });
  app.delete("/v1/businesses/:id/assessors/:userId", { preHandler: requireUser }, async (req) => {
    const p = req.params as any;
    const b = await ownCentre(p.id, req.user!.id);
    await db.query(`UPDATE centre_assessors SET status='removed' WHERE business_id=$1 AND user_id=$2`, [b.id, p.userId]);
    await db.query(`INSERT INTO audit_log (actor_id, action, target) VALUES ($1,'centre.assessor_remove',$2)`, [req.user!.id, `${b.id}:${p.userId}`]);
    return { removed: true };
  });

  app.get("/v1/centre/assessments", { preHandler: requireUser }, async (req) => {
    const ids = await myCentreIds(req.user!.id);
    if (!ids.length) return [];
    const rows = await db.query(
      `${SELECT.replace("SELECT a.*", "SELECT a.*, u.name AS candidate_name, u.kyc_level AS candidate_kyc")} JOIN users u ON u.id=a.user_id
        WHERE a.center_id = ANY($1::uuid[]) AND a.status IN ('booked','checked_in','passed','failed') ORDER BY a.slot_at`,
      [ids],
    );
    const out = [];
    for (const r of rows) {
      out.push({
        ...view(r), candidate: { name: r.candidate_name, kycLevel: r.candidate_kyc }, centrePaidAt: r.centre_paid_at, centreReleaseAt: r.centre_release_at, auditStatus: r.audit_status,
        canAssess: await qualifiedFor(db, req.user!.id, r.center_id, r.category), // qualified in this trade at this centre
      });
    }
    return out;
  });

  app.post("/v1/centre/checkin", { preHandler: requireUser }, async (req) => {
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    const ids = await myCentreIds(req.user!.id);
    if (!ids.length) throw forbidden("Only approved assessment centres can check candidates in");
    const all = await db.query(
      `SELECT a.*, u.name AS candidate_name, u.kyc_level, lc.decided_at AS face_at, lc.match_score, c.name AS category_name
         FROM assessments a JOIN users u ON u.id=a.user_id JOIN categories c ON c.slug=a.category LEFT JOIN liveness_checks lc ON lc.id=a.candidate_check_id
        WHERE a.center_id = ANY($1::uuid[]) AND a.status='booked' AND a.checkin_code=$2 AND a.checkin_expires_at > now()`,
      [ids, code],
    );
    const a = all[0];
    if (!a) throw bad("Code not valid. Ask the candidate to check in again on their phone");
    if (a.user_id === req.user!.id) throw forbidden("You can't assess yourself");
    const face = await db.one(`SELECT device_id FROM liveness_checks WHERE id=$1`, [a.candidate_check_id]);
    if (face?.device_id === req.user!.deviceId) throw forbidden("The candidate must check in on their own phone, not the assessor's");
    const tie = await linked(db, req.user!.id, a.user_id);
    if (tie) throw forbidden(`${tie}, so another assessor must take this one`);
    // Checks the candidate in for every trade on this visit. Each trade is then assessed by someone qualified in it.
    await db.query(`UPDATE assessments SET status='checked_in', checked_in_at=now(), checkin_code=NULL, checked_in_by=$2 WHERE id = ANY($1::uuid[])`, [all.map((x) => x.id), req.user!.id]);
    const trades = [];
    for (const x of all) trades.push({ assessmentId: x.id, category: x.category, name: x.category_name, youCanAssess: await qualifiedFor(db, req.user!.id, x.center_id, x.category) });
    return {
      assessmentId: a.id, category: a.category, trades,
      candidate: { name: a.candidate_name, kycLevel: a.kyc_level, faceCheckedAt: a.face_at, matchScore: a.match_score ? Number(a.match_score) : null },
    };
  });

  app.post("/v1/centre/assessments/:id/result", { preHandler: requireUser }, async (req) => {
    const b = z.object({ passed: z.boolean(), score: z.number().int().min(0).max(100), notes: z.string().trim().min(10).max(1000) }).parse(req.body);
    const ids = await myCentreIds(req.user!.id);
    const a = await db.one(`SELECT a.*, b.owner_id AS centre_owner FROM assessments a JOIN businesses b ON b.id=a.center_id WHERE a.id=$1`, [(req.params as any).id]);
    if (!a || !ids.includes(a.center_id)) throw notFound("Assessment");
    if (a.status !== "checked_in") throw conflict("bad_state", "Check the candidate in first");
    if (a.user_id === req.user!.id) throw forbidden("You can't assess yourself");
    if (!(await qualifiedFor(db, req.user!.id, a.center_id, a.category))) {
      throw forbidden("You're not named as qualified for this trade at this centre. The owner can add it to your trades, or another assessor can take it");
    }
    const tie = await linked(db, req.user!.id, a.user_id);
    if (tie) throw forbidden(`${tie}, so another assessor must take this one`);
    const inFace = await db.one(`SELECT device_id FROM liveness_checks WHERE id=$1`, [a.candidate_check_id]);
    if (inFace?.device_id === req.user!.deviceId) throw forbidden("The candidate must check in on their own phone, not the assessor's");
    if (b.passed) {
      // A pass needs the candidate's own face check at the end too, after check-in, on their own phone.
      const fin = a.finish_check_id ? await db.one(`SELECT decided_at, device_id FROM liveness_checks WHERE id=$1`, [a.finish_check_id]) : null;
      if (!fin || new Date(fin.decided_at) <= new Date(a.checked_in_at)) {
        throw conflict("finish_check_needed", "Ask the candidate to tap Finish on their phone and do a face check, then record the pass");
      }
      if (fin.device_id === req.user!.deviceId) throw forbidden("The candidate's finish check must be on their own phone");
    }
    await assure(db, req.user!, "assessor_result");
    // Random audit for some passes; every centre share is held for a while either way.
    const audit = b.passed && Math.random() * 10_000 < config.vetting.auditSampleBps ? "pending" : null;
    await db.tx(async (q) => {
      await q.query(
        `UPDATE assessments SET status=$2, practical_score=$3, assessor_notes=$4, assessor_id=$5, decided_at=now(),
                centre_release_at = now() + make_interval(days => $6::int), audit_status=$7 WHERE id=$1`,
        [a.id, b.passed ? "passed" : "failed", b.score, b.notes, req.user!.id, config.vetting.centreHoldDays, audit],
      );
      await settle(q, a, b.passed, a.centre_owner);
      await q.query(`INSERT INTO audit_log (actor_id, action, target) VALUES ($1,'assessment.result',$2)`, [req.user!.id, a.id]);
    });
    return { status: b.passed ? "passed" : "failed" };
  });

  // ---- Admin: centre quality and audits ----
  /**
   * Each centre's record: pass rate against the network, how its vetted workers do afterwards (disputes, ratings),
   * results waiting for audit, and money held. Centres far above the network pass rate are flagged.
   */
  app.get("/v1/admin/centres/quality", { preHandler: requireAdmin }, async () => {
    const rows = await db.query(
      `SELECT b.id, b.name, b.city, b.state, b.status,
              count(a.id) FILTER (WHERE a.status IN ('passed','failed'))::int AS results,
              count(a.id) FILTER (WHERE a.status='passed')::int AS passes,
              count(a.id) FILTER (WHERE a.audit_status='pending')::int AS audits_pending,
              count(a.id) FILTER (WHERE a.audit_status='voided')::int AS voided,
              COALESCE(sum(a.fee_kobo) FILTER (WHERE a.status IN ('passed','failed') AND a.centre_paid_at IS NULL AND a.audit_status IS DISTINCT FROM 'voided'),0)::bigint AS held_kobo,
              count(DISTINCT a.assessor_id)::int AS assessors,
              (SELECT avg(r.rating)::float FROM reviews r JOIN engagements e ON e.id=r.engagement_id JOIN jobs j ON j.id=e.job_id
                 JOIN assessments p ON p.user_id=e.worker_id AND p.category=j.category AND p.center_id=b.id AND p.status='passed'
                WHERE r.direction='hirer_to_worker' AND r.created_at > p.decided_at) AS later_rating,
              (SELECT count(DISTINCT s.id)::int FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id
                 JOIN assessments p ON p.user_id=e.worker_id AND p.category=j.category AND p.center_id=b.id AND p.status='passed'
                WHERE s.status IN ('disputed','no_show') AND s.scheduled_start > p.decided_at) AS later_problems
         FROM businesses b LEFT JOIN assessments a ON a.center_id=b.id
        WHERE b.offers_assessment GROUP BY b.id ORDER BY b.name`);
    const net = await db.one(`SELECT count(*) FILTER (WHERE status='passed')::float / greatest(count(*),1) AS r FROM assessments WHERE center_id IS NOT NULL AND status IN ('passed','failed')`);
    const networkPct = Math.round(Number(net.r) * 100);
    return {
      networkPassPct: networkPct,
      centres: rows.map((r) => {
        const passPct = r.results ? Math.round((r.passes / r.results) * 100) : null;
        const flags: string[] = [];
        if (passPct != null && r.results >= config.vetting.flagMinResults && passPct - networkPct >= config.vetting.flagPassRateGapPts) flags.push("pass_rate_high");
        if (r.later_problems >= 3) flags.push("vetted_workers_disputed");
        if (r.later_rating != null && r.later_rating < 3.5) flags.push("vetted_workers_low_rated");
        if (r.voided > 0) flags.push("results_voided");
        return {
          id: r.id, name: r.name, city: r.city, state: r.state, status: r.status, results: r.results, passes: r.passes, passPct,
          assessors: r.assessors, auditsPending: r.audits_pending, voided: r.voided, heldKobo: Number(r.held_kobo),
          laterRating: r.later_rating != null ? Math.round(r.later_rating * 10) / 10 : null, laterProblems: r.later_problems, flags,
        };
      }),
    };
  });

  app.get("/v1/admin/assessments/audits", { preHandler: requireAdmin }, async () => {
    const rows = await db.query(
      `${SELECT.replace("SELECT a.*", "SELECT a.*, u.name AS candidate_name, u.phone AS candidate_phone, s.name AS assessor_name")}
         JOIN users u ON u.id=a.user_id LEFT JOIN users s ON s.id=a.assessor_id
        WHERE a.audit_status='pending' ORDER BY a.decided_at`);
    return rows.map((r) => ({ ...view(r), candidate: { name: r.candidate_name, phone: r.candidate_phone }, assessor: r.assessor_name, releaseAt: r.centre_release_at }));
  });

  /**
   * Audit decision. Clear: the centre is paid when the hold ends. Void (the practical wasn't genuine): the badge
   * comes off, the centre's share is kept by Hourpay, and the candidate isn't refunded.
   */
  app.post("/v1/admin/assessments/:id/audit", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ decision: z.enum(["clear", "void"]), note: z.string().trim().min(5).max(500) }).parse(req.body);
    const a = await db.one(`SELECT * FROM assessments WHERE id=$1`, [(req.params as any).id]);
    if (!a || !a.center_id) throw notFound("Assessment");
    if (!["passed", "failed"].includes(a.status)) throw conflict("bad_state", "Only decided practicals can be audited");
    if (a.audit_status === "voided") throw conflict("bad_state", "Already voided");
    await db.tx(async (q) => {
      if (b.decision === "clear") {
        await q.query(`UPDATE assessments SET audit_status='cleared', audit_note=$2 WHERE id=$1`, [a.id, b.note]);
      } else {
        await q.query(`UPDATE assessments SET audit_status='voided', audit_note=$2 WHERE id=$1`, [a.id, b.note]);
        await q.query(`UPDATE worker_skills SET vetted_at=NULL, vetted_until=NULL WHERE vetted_assessment_id=$1`, [a.id]);
        await revokeCertificate(q, { assessmentId: a.id });
        if (!a.centre_paid_at) {
          await payFee(q, a, null); // whole fee to Hourpay: the centre forfeits its share
          await q.query(`UPDATE assessments SET centre_paid_at=now() WHERE id=$1`, [a.id]);
        }
      }
      await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4::jsonb)`,
        [req.user!.id, `assessment.audit_${b.decision}`, a.id, JSON.stringify({ note: b.note, centrePaidAlready: !!a.centre_paid_at })]);
    });
    if (b.decision === "void") {
      const info = await db.one(`SELECT c.name AS category, bz.owner_id, bz.name AS centre FROM categories c, businesses bz WHERE c.slug=$1 AND bz.id=$2`, [a.category, a.center_id]);
      await notify(db, a.user_id, {
        kind: "safety", title: `Your ${info?.category ?? a.category} practical result was cancelled`, chat: true, outside: "always", link: "/grow?tab=vetted",
        body: `Hourpay audited it and couldn't accept it: ${b.note}${a.status === "passed" ? " Your vetting for this skill has been removed." : ""} You can book the assessment again.`, ref: `audit-void:${a.id}`,
      });
      if (info?.owner_id) await notify(db, info.owner_id, {
        kind: "payment", title: `A practical at ${info.centre} was voided in audit`, chat: true, outside: "always", link: "/business",
        body: `${b.note}${a.centre_paid_at ? "" : " The centre's share of the fee is forfeited."} Repeated voided results can lead to suspension.`, ref: `audit-void-centre:${a.id}`,
      });
    }
    return { auditStatus: b.decision === "clear" ? "cleared" : "voided", centrePaidAlready: !!a.centre_paid_at };
  });

  // Hourpay staff can pick any practical for audit (e.g. after a complaint) while the centre's share is still held.
  app.post("/v1/admin/assessments/:id/flag", { preHandler: requireAdmin }, async (req) => {
    const { note } = z.object({ note: z.string().trim().min(5).max(500) }).parse(req.body);
    const r = await db.one(
      `UPDATE assessments SET audit_status='pending', audit_note=$2 WHERE id=$1 AND center_id IS NOT NULL AND audit_status IS DISTINCT FROM 'voided' RETURNING id, centre_paid_at`,
      [(req.params as any).id, note]);
    if (!r) throw notFound("Assessment");
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4::jsonb)`, [req.user!.id, "assessment.audit_flag", r.id, JSON.stringify({ note })]);
    return { auditStatus: "pending", centrePaidAlready: !!r.centre_paid_at };
  });

  // ---- Admin: question banks ----
  app.post("/v1/admin/questions", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ category: z.string(), question: z.string().min(10).max(400), options: z.array(z.string().min(1).max(200)).min(2).max(6), answerIndex: z.number().int().min(0) }).parse(req.body);
    if (b.answerIndex >= b.options.length) throw bad("answerIndex must point at one of the options");
    const r = await db.one(`INSERT INTO assessment_questions (category, question, options, answer_index) VALUES ($1,$2,$3::jsonb,$4) RETURNING id`, [b.category, b.question, JSON.stringify(b.options), b.answerIndex]);
    return { id: r.id, bankSize: await bankSize(db, b.category) };
  });
}
