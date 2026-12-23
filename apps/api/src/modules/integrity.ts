import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { adminCountry } from "./countries.js";
import { countryOf } from "../lib/countries.js";
import { money } from "../lib/money.js";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { bad, conflict, notFound } from "../lib/util.js";
import { requireAdmin } from "./auth.js";
import { notify } from "./notify.js";
import { notifyRevoked, notifyVoid, revokeVetting, voidResult } from "./assessments.js";
import { condView, owedByOwner } from "./businesses.js";

/**
 * Keeping vetting honest after the fact:
 * - hirer complaints about a vetted worker (in that skill) put the badge up for staff review;
 * - a centre found to accredit falsely can have its results re-checked in bulk (reviewed one by one, or voided, with
 *   the share taken back and a free retake elsewhere for each worker);
 * - Hourpay can bar an assessor from every centre;
 * - a suspended centre comes back when staff mark its conditions met, then works on probation.
 */

/** Problems with a vetted worker's jobs in one skill since a date: upheld disputes, no-shows, open disputes, 1-2 star ratings. */
async function complaintsFor(q: Q, userId: string, category: string, since: Date | string) {
  const problems = await q.query(
    `SELECT s.id, s.status, s.scheduled_start, j.title, h.name AS hirer, d.outcome, d.note AS decision_note
       FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id JOIN users h ON h.id=j.hirer_id
       LEFT JOIN dispute_decisions d ON d.shift_id=s.id
      WHERE e.worker_id=$1 AND j.category=$2 AND s.scheduled_start > $3
        AND (s.status='no_show' OR d.outcome IN ('refund','pay_partial') OR (s.status='disputed' AND d.id IS NULL))
      ORDER BY s.scheduled_start DESC LIMIT 20`, [userId, category, since]);
  const ratings = await q.query(
    `SELECT r.id, r.rating, r.comment, r.created_at, h.name AS hirer, j.title
       FROM reviews r JOIN engagements e ON e.id=r.engagement_id JOIN jobs j ON j.id=e.job_id JOIN users h ON h.id=r.reviewer_id
      WHERE r.reviewee_id=$1 AND r.direction='hirer_to_worker' AND NOT r.hidden AND r.rating <= 2 AND j.category=$2 AND r.created_at > $3
      ORDER BY r.created_at DESC LIMIT 20`, [userId, category, since]);
  return {
    problems: problems.map((p: any) => ({
      shiftId: p.id, job: p.title, hirer: p.hirer, at: p.scheduled_start,
      what: p.status === "no_show" ? "No-show" : p.outcome === "refund" ? "Dispute upheld: hirer refunded" : p.outcome === "pay_partial" ? "Dispute upheld: part paid" : "Dispute open",
      note: p.decision_note,
    })),
    ratings: ratings.map((r: any) => ({ id: r.id, rating: r.rating, comment: r.comment, hirer: r.hirer, job: r.title, at: r.created_at })),
  };
}

/** Sweep: open a review for each vetted worker with enough complaints in their vetted skill since vetting (or the last review). */
export async function openComplaintReviews(db: Db) {
  const rows = await db.query(
    `SELECT * FROM (
       SELECT ws.user_id, ws.category, ws.vetted_assessment_id, a.center_id, c.name AS category_name,
              GREATEST(ws.vetted_at, COALESCE((SELECT max(v.decided_at) FROM vetting_reviews v WHERE v.user_id=ws.user_id AND v.category=ws.category), ws.vetted_at)) AS since
         FROM worker_skills ws JOIN categories c ON c.slug=ws.category LEFT JOIN assessments a ON a.id=ws.vetted_assessment_id
        WHERE ws.vetted_until > now()
          AND NOT EXISTS (SELECT 1 FROM vetting_reviews v WHERE v.user_id=ws.user_id AND v.category=ws.category AND v.status='open')
     ) w,
     LATERAL (SELECT
       (SELECT count(*)::int FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id LEFT JOIN dispute_decisions d ON d.shift_id=s.id
         WHERE e.worker_id=w.user_id AND j.category=w.category AND s.scheduled_start > w.since
           AND (s.status='no_show' OR d.outcome IN ('refund','pay_partial') OR (s.status='disputed' AND d.id IS NULL))) AS problems,
       (SELECT count(*)::int FROM reviews r JOIN engagements e ON e.id=r.engagement_id JOIN jobs j ON j.id=e.job_id
         WHERE r.reviewee_id=w.user_id AND r.direction='hirer_to_worker' AND NOT r.hidden AND r.rating <= 2 AND j.category=w.category AND r.created_at > w.since) AS ratings
     ) n
     WHERE n.problems + n.ratings >= $1 LIMIT 200`, [config.vetting.complaintsForReview]);
  let opened = 0;
  for (const r of rows) {
    const parts = [r.problems ? `${r.problems} job problem${r.problems === 1 ? "" : "s"} (upheld disputes or no-shows)` : "", r.ratings ? `${r.ratings} rating${r.ratings === 1 ? "" : "s"} of 1-2 stars` : ""].filter(Boolean);
    const ins = await db.one(
      `INSERT INTO vetting_reviews (user_id, category, assessment_id, centre_id, source, reason) VALUES ($1,$2,$3,$4,'complaints',$5)
       ON CONFLICT (user_id, category) WHERE status='open' DO NOTHING RETURNING id`,
      [r.user_id, r.category, r.vetted_assessment_id, r.center_id, `Hirers reported ${parts.join(" and ")} in ${r.category_name} since this worker was vetted.`]);
    if (ins) opened++;
  }
  return opened;
}

const fullName = (r: any) => r.name ?? "Unnamed";

export async function integrityRoutes(app: FastifyInstance, db: Db) {
  // ---- Vetting reviews (complaints, centre re-checks) ----
  app.get("/v1/admin/vetting/reviews", { preHandler: requireAdmin }, async (req) => {
    const { status } = z.object({ status: z.enum(["open", "kept", "revoked"]).default("open") }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT v.*, u.name, u.phone, c.name AS category_name, b.name AS centre_name, a.practical_score, a.online_score, a.decided_at AS assessed_at,
              ws.vetted_at, ws.vetted_until, s.name AS assessor_name, d.name AS decided_by_name
         FROM vetting_reviews v JOIN users u ON u.id=v.user_id JOIN categories c ON c.slug=v.category
         LEFT JOIN businesses b ON b.id=v.centre_id LEFT JOIN assessments a ON a.id=v.assessment_id LEFT JOIN users s ON s.id=a.assessor_id
         LEFT JOIN worker_skills ws ON ws.user_id=v.user_id AND ws.category=v.category LEFT JOIN users d ON d.id=v.decided_by
        WHERE v.status=$1 AND ($2::text IS NULL OR u.country=$2) ORDER BY v.created_at ${status === "open" ? "ASC" : "DESC"} LIMIT 100`, [status, adminCountry(req.query)]);
    return Promise.all(rows.map(async (r: any) => ({
      id: r.id, status: r.status, source: r.source, reason: r.reason, createdAt: r.created_at, paused: !!r.paused_at && r.status === "open",
      worker: { id: r.user_id, name: fullName(r), phone: r.phone }, category: r.category, categoryName: r.category_name,
      stillVetted: (!!r.vetted_until && new Date(r.vetted_until) > new Date()) || (!!r.paused_until && new Date(r.paused_until) > new Date()),
      vettedVia: r.assessment_id ? { assessmentId: r.assessment_id, centreId: r.centre_id, centre: r.centre_name, assessor: r.assessor_name, practicalScore: r.practical_score, onlineScore: r.online_score, at: r.assessed_at } : null,
      evidence: await complaintsFor(db, r.user_id, r.category, r.vetted_at ?? r.created_at),
      decision: r.decided_at ? { by: r.decided_by_name, at: r.decided_at, note: r.decision_note } : null,
    })));
  });

  /** While staff look into it: hirers stop seeing the badge and the certificate shows "under review". Keep restores it. */
  app.post("/v1/admin/vetting/reviews/:id/pause", { preHandler: requireAdmin }, async (req) => {
    const { note } = z.object({ note: z.string().trim().min(10, "Say why, in at least 10 characters (the worker sees it)").max(400) }).parse(req.body);
    const v = await db.one(`SELECT v.*, c.name AS category_name FROM vetting_reviews v JOIN categories c ON c.slug=v.category WHERE v.id=$1`, [(req.params as any).id]);
    if (!v) throw notFound("Review");
    if (v.status !== "open") throw conflict("bad_state", "This review is already decided");
    if (v.paused_at) return { paused: true };
    await db.tx(async (q) => {
      const ws = await q.one(`SELECT vetted_until FROM worker_skills WHERE user_id=$1 AND category=$2 AND vetted_until > now() FOR UPDATE`, [v.user_id, v.category]);
      if (!ws) throw conflict("not_vetted", "This worker isn't vetted in this skill any more");
      await q.query(`UPDATE vetting_reviews SET paused_at=now(), paused_until=$2 WHERE id=$1`, [v.id, ws.vetted_until]);
      await q.query(`UPDATE worker_skills SET vetted_until=NULL WHERE user_id=$1 AND category=$2`, [v.user_id, v.category]);
      await q.query(`UPDATE certificates SET paused_at=now() WHERE user_id=$1 AND category=$2 AND revoked_at IS NULL`, [v.user_id, v.category]);
      await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'vetting.review_pause',$2,$3)`, [req.user!.id, v.id, JSON.stringify({ note })]);
    });
    await notify(db, v.user_id, {
      kind: "safety", title: `Your ${v.category_name} badge is paused for review`, chat: true, outside: "always", link: "/me?tab=skills", ref: `vetting-pause:${v.id}`,
      body: `${note} Hirers won't see the Vetted badge until Hourpay decides. If you have something to tell us, reply on WhatsApp support.`,
    });
    return { paused: true };
  });

  app.post("/v1/admin/vetting/reviews/:id", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({
      decision: z.enum(["keep", "revoke"]), note: z.string().trim().min(10, "Give a reason of at least 10 characters").max(500),
      waitDays: z.number().int().min(0).max(365).default(config.vetting.causeRetakeWaitDays),
      excludeCentre: z.boolean().default(false), freeRetake: z.boolean().default(false),
      // The centre got it wrong (false accreditation): void its result too, so it loses or repays its share.
      blameCentre: z.boolean().default(false),
    }).parse(req.body);
    const v = await db.one(`SELECT * FROM vetting_reviews WHERE id=$1`, [(req.params as any).id]);
    if (!v) throw notFound("Review");
    if (v.status !== "open") throw conflict("bad_state", "This review is already decided");
    if (b.decision === "keep") {
      await db.query(`UPDATE vetting_reviews SET status='kept', decided_by=$2, decided_at=now(), decision_note=$3 WHERE id=$1`, [v.id, req.user!.id, b.note]);
      if (v.paused_at) {
        await db.query(`UPDATE worker_skills SET vetted_until=$3 WHERE user_id=$1 AND category=$2 AND vetted_until IS NULL AND $3::timestamptz > now()`, [v.user_id, v.category, v.paused_until]);
        await db.query(`UPDATE certificates SET paused_at=NULL WHERE user_id=$1 AND category=$2`, [v.user_id, v.category]);
        const cat = (await db.one(`SELECT name FROM categories WHERE slug=$1`, [v.category]))?.name ?? v.category;
        await notify(db, v.user_id, { kind: "payment", title: `Your ${cat} badge is back`, body: "Hourpay reviewed the complaints and kept your Vetted badge.", chat: true, outside: "always", link: "/me?tab=skills", ref: `vetting-unpause:${v.id}` });
      }
      await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'vetting.review_keep',$2,$3)`, [req.user!.id, v.id, JSON.stringify({ note: b.note })]);
      return { status: "kept" };
    }
    const a = v.assessment_id ? await db.one(`SELECT * FROM assessments WHERE id=$1`, [v.assessment_id]) : null;
    if (b.blameCentre && !(a?.center_id)) throw bad("This badge didn't come from a centre's practical");
    let voided: { forfeitedKobo: number; clawedKobo: number } | null = null;
    await db.tx(async (q) => {
      if (b.blameCentre && a && a.audit_status !== "voided") {
        voided = await voidResult(q, a, { note: b.note, actorId: req.user!.id, freeRetake: b.freeRetake, excludeCentre: true, waitDays: b.waitDays });
      } else {
        await revokeVetting(q, { userId: v.user_id, category: v.category, reason: b.note, actorId: req.user!.id, waitDays: b.waitDays, excludeCentre: b.excludeCentre, freeRetake: b.freeRetake });
      }
      await q.query(`UPDATE vetting_reviews SET status='revoked', decided_by=$2, decided_at=now(), decision_note=$3 WHERE id=$1`, [v.id, req.user!.id, b.note]);
    });
    if (voided && a) await notifyVoid(db, a, b.note, voided, { freeRetake: b.freeRetake });
    else await notifyRevoked(db, { userId: v.user_id, category: v.category, reason: b.note, waitDays: b.waitDays, excludeCentre: b.excludeCentre, freeRetake: b.freeRetake, fromCentre: !!a?.center_id });
    return { status: "revoked", centreResultVoided: !!voided, clawedBackKobo: (voided as any)?.clawedKobo ?? 0 };
  });

  // ---- One centre: standing, conditions and its people ----
  app.get("/v1/admin/centres/:id", { preHandler: requireAdmin }, async (req) => {
    const b = await db.one(`SELECT b.*, u.name AS owner_name, u.phone AS owner_phone FROM businesses b JOIN users u ON u.id=b.owner_id WHERE b.id=$1`, [(req.params as any).id]);
    if (!b) throw notFound("Centre");
    const people = await db.query(
      `SELECT p.user_id, p.role, p.status, u.name, u.phone, x.reason AS ban_reason, x.banned_at,
              count(a.id) FILTER (WHERE a.status IN ('passed','failed'))::int AS results,
              count(a.id) FILTER (WHERE a.status='passed')::int AS passes,
              count(a.id) FILTER (WHERE a.audit_status='voided')::int AS voided
         FROM (SELECT $1::uuid AS business_id, b.owner_id AS user_id, 'owner' AS role, 'active' AS status FROM businesses b WHERE b.id=$1
               UNION ALL SELECT ca.business_id, ca.user_id, 'assessor', ca.status FROM centre_assessors ca WHERE ca.business_id=$1) p
         JOIN users u ON u.id=p.user_id
         LEFT JOIN assessor_bans x ON x.user_id=p.user_id AND x.lifted_at IS NULL
         LEFT JOIN assessments a ON a.center_id=p.business_id AND a.assessor_id=p.user_id
        GROUP BY p.user_id, p.role, p.status, u.name, u.phone, x.reason, x.banned_at ORDER BY p.role DESC, u.name`, [b.id]);
    const held = await db.one(`SELECT COALESCE(sum(fee_kobo + subsidy_kobo),0)::bigint AS k FROM assessments WHERE center_id=$1 AND centre_paid_at IS NULL AND status IN ('passed','failed') AND audit_status IS DISTINCT FROM 'voided'`, [b.id]);
    return {
      id: b.id, name: b.name, city: b.city, state: b.state, status: b.status, reviewNote: b.review_note, suspendedAt: b.suspended_at,
      owner: { id: b.owner_id, name: b.owner_name, phone: b.owner_phone }, conditions: condView(b.reinstate_conditions), probationLeft: Number(b.probation_left),
      country: await countryOf(db, b.owner_id), owedKobo: await owedByOwner(db, b.owner_id), heldFeesKobo: Number(held.k), heldShareKobo: Math.round((Number(held.k) * config.vetting.centreShareBps) / 10_000),
      people: people.map((p: any) => ({ userId: p.user_id, name: fullName(p), phone: p.phone, role: p.role, status: p.status, results: p.results, passes: p.passes, voided: p.voided, banned: p.banned_at ? { reason: p.ban_reason, at: p.banned_at } : null })),
    };
  });

  const recheckQ = z.object({ from: z.string().date(), to: z.string().date(), assessorId: z.string().uuid().optional() });
  async function recheckRows(centreId: string, f: z.infer<typeof recheckQ>) {
    return db.query(
      `SELECT a.*, u.name AS candidate, c.name AS category_name, s.name AS assessor_name,
              EXISTS (SELECT 1 FROM worker_skills ws WHERE ws.vetted_assessment_id=a.id AND ws.vetted_until > now()) AS still_vetted
         FROM assessments a JOIN users u ON u.id=a.user_id JOIN categories c ON c.slug=a.category LEFT JOIN users s ON s.id=a.assessor_id
        WHERE a.center_id=$1 AND a.status='passed' AND a.audit_status IS DISTINCT FROM 'voided' AND a.revoked_at IS NULL
          AND a.decided_at >= $2::date AND a.decided_at < $3::date + 1 AND ($4::uuid IS NULL OR a.assessor_id=$4)
        ORDER BY a.decided_at`, [centreId, f.from, f.to, f.assessorId ?? null]);
  }
  // Which passes a re-check would cover.
  app.get("/v1/admin/centres/:id/recheck", { preHandler: requireAdmin }, async (req) => {
    const f = recheckQ.parse(req.query ?? {});
    const rows = await recheckRows((req.params as any).id, f);
    return {
      count: rows.length, paidOutKobo: rows.filter((r: any) => r.centre_paid_at).reduce((s: number, r: any) => s + Math.round((Number(r.fee_kobo) + Number(r.subsidy_kobo)) * config.vetting.centreShareBps / 10_000), 0),
      items: rows.map((r: any) => ({ id: r.id, candidate: r.candidate, category: r.category_name, assessor: r.assessor_name, decidedAt: r.decided_at, stillVetted: r.still_vetted, centrePaid: !!r.centre_paid_at })),
    };
  });
  // False accreditation: review each worker the centre passed in a window, or void them all.
  app.post("/v1/admin/centres/:id/recheck", { preHandler: requireAdmin }, async (req) => {
    const b = recheckQ.extend({
      action: z.enum(["review", "void"]), note: z.string().trim().min(10, "Say why, in at least 10 characters (workers and the centre see it)").max(500),
      freeRetake: z.boolean().default(true),
    }).parse(req.body);
    const centre = await db.one(`SELECT * FROM businesses WHERE id=$1 AND offers_assessment`, [(req.params as any).id]);
    if (!centre) throw notFound("Centre");
    const rows = await recheckRows(centre.id, b);
    if (!rows.length) throw bad("No passes from this centre in that window");
    let done = 0, clawed = 0, forfeited = 0;
    for (const a of rows) {
      if (b.action === "review") {
        if (!a.still_vetted) continue;
        const r = await db.one(
          `INSERT INTO vetting_reviews (user_id, category, assessment_id, centre_id, source, reason) VALUES ($1,$2,$3,$4,'centre_recheck',$5)
           ON CONFLICT (user_id, category) WHERE status='open' DO NOTHING RETURNING id`, [a.user_id, a.category, a.id, centre.id, `Centre re-check: ${b.note}`]);
        if (r) done++;
      } else {
        const res = await db.tx((q) => voidResult(q, a, { note: b.note, actorId: req.user!.id, freeRetake: b.freeRetake, excludeCentre: true }));
        await notifyVoid(db, a, b.note, res, { freeRetake: b.freeRetake, owner: false });
        clawed += res.clawedKobo; forfeited += res.forfeitedKobo; done++;
      }
    }
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`,
      [req.user!.id, `centre.recheck_${b.action}`, centre.id, JSON.stringify({ ...b, count: done, clawedKobo: clawed, forfeitedKobo: forfeited })]);
    if (b.action === "void" && done) {
      const owed = await owedByOwner(db, centre.owner_id), country = await countryOf(db, centre.owner_id);
      await notify(db, centre.owner_id, {
        kind: "safety", title: `${done} result${done === 1 ? "" : "s"} at ${centre.name} voided`, chat: true, outside: "always", link: "/business", ref: `recheck:${centre.id}:${Date.now()}`,
        body: `${b.note} Shares held for these are forfeited${clawed ? ` and ${money(clawed, country)} already paid was taken back` : ""}.${owed > 0 ? ` You owe ${money(owed, country)}: repay it from Business.` : ""}`,
      });
    }
    return { action: b.action, count: done, clawedKobo: clawed, forfeitedKobo: forfeited };
  });

  // ---- Reinstatement conditions (set when suspending, or added later) ----
  app.post("/v1/admin/centres/:id/conditions", { preHandler: requireAdmin }, async (req) => {
    const { text } = z.object({ text: z.string().trim().min(5).max(200) }).parse(req.body);
    const b = await db.one(`SELECT * FROM businesses WHERE id=$1`, [(req.params as any).id]);
    if (!b) throw notFound("Centre");
    if (b.status !== "suspended") throw conflict("bad_state", "Conditions are for a suspended business");
    const list = [...condView(b.reinstate_conditions), { id: `c${Date.now().toString(36)}`, text, met: false }];
    await db.query(`UPDATE businesses SET reinstate_conditions=$2::jsonb WHERE id=$1`, [b.id, JSON.stringify(list)]);
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'business.condition_add',$2,$3)`, [req.user!.id, b.id, JSON.stringify({ text })]);
    await notify(db, b.owner_id, { kind: "safety", title: `A new condition for reinstating ${b.name}`, body: text, link: "/business", chat: true, outside: "always", ref: `cond:${b.id}:${Date.now()}` });
    return { conditions: list };
  });
  app.post("/v1/admin/centres/:id/conditions/:cid", { preHandler: requireAdmin }, async (req) => {
    const p = req.params as any;
    const { met, note } = z.object({ met: z.boolean(), note: z.string().trim().min(5, "Say how it was checked").max(400) }).parse(req.body);
    const b = await db.one(`SELECT * FROM businesses WHERE id=$1`, [p.id]);
    if (!b) throw notFound("Centre");
    const list = condView(b.reinstate_conditions);
    const c = list.find((x) => x.id === p.cid);
    if (!c) throw notFound("Condition");
    Object.assign(c, { met, staffNote: note, metAt: met ? new Date().toISOString() : null, staffAt: new Date().toISOString() });
    await db.query(`UPDATE businesses SET reinstate_conditions=$2::jsonb WHERE id=$1`, [b.id, JSON.stringify(list)]);
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'business.condition_check',$2,$3)`, [req.user!.id, b.id, JSON.stringify({ condition: c.text, met, note })]);
    return { conditions: list };
  });

  // ---- Assessor bans: Hourpay bars a person from assessing at any centre ----
  app.post("/v1/admin/assessors/:userId/ban", { preHandler: requireAdmin }, async (req) => {
    const userId = z.string().uuid().parse((req.params as any).userId);
    const { reason } = z.object({ reason: z.string().trim().min(10, "Give a reason of at least 10 characters").max(500) }).parse(req.body);
    const u = await db.one(`SELECT id, name FROM users WHERE id=$1`, [userId]);
    if (!u) throw notFound("User");
    await db.query(
      `INSERT INTO assessor_bans (user_id, reason, banned_by) VALUES ($1,$2,$3)
       ON CONFLICT (user_id) DO UPDATE SET reason=EXCLUDED.reason, banned_by=EXCLUDED.banned_by, banned_at=now(), lifted_at=NULL, lifted_by=NULL, lift_note=NULL`,
      [userId, reason, req.user!.id]);
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'assessor.ban',$2,$3)`, [req.user!.id, userId, JSON.stringify({ reason })]);
    await notify(db, userId, { kind: "safety", title: "You can no longer assess on Hourpay", body: `${reason} This applies at every centre.`, chat: true, outside: "always", ref: `assessor-ban:${userId}:${Date.now()}` });
    const centres = await db.query(
      `SELECT DISTINCT b.id, b.name, b.owner_id FROM businesses b LEFT JOIN centre_assessors ca ON ca.business_id=b.id AND ca.user_id=$1 AND ca.status='active'
        WHERE b.offers_assessment AND (ca.user_id IS NOT NULL OR b.owner_id=$1)`, [userId]);
    for (const c of centres) {
      if (c.owner_id === userId) continue;
      await notify(db, c.owner_id, { kind: "safety", title: `${u.name ?? "An assessor"} can't assess at ${c.name} any more`, body: `Hourpay has barred them from assessing at any centre: ${reason}`, link: "/business", chat: true, outside: "always", ref: `assessor-ban:${userId}:${c.id}:${Date.now()}` });
    }
    return { banned: true, centres: centres.length };
  });
  app.post("/v1/admin/assessors/:userId/unban", { preHandler: requireAdmin }, async (req) => {
    const userId = z.string().uuid().parse((req.params as any).userId);
    const { note } = z.object({ note: z.string().trim().min(10, "Say what changed, in at least 10 characters").max(500) }).parse(req.body);
    const r = await db.one(`UPDATE assessor_bans SET lifted_at=now(), lifted_by=$2, lift_note=$3 WHERE user_id=$1 AND lifted_at IS NULL RETURNING user_id`, [userId, req.user!.id, note]);
    if (!r) throw notFound("Ban");
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'assessor.unban',$2,$3)`, [req.user!.id, userId, JSON.stringify({ note })]);
    await notify(db, userId, { kind: "safety", title: "You can assess on Hourpay again", body: note, chat: true, outside: "always", ref: `assessor-unban:${userId}:${Date.now()}` });
    return { banned: false };
  });
}
