import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { adminCountry } from "./countries.js";
import { COUNTRIES, countryName, currencyOf, HOME, idKindOf } from "../lib/countries.js";
import { money } from "../lib/money.js";
import type { Db } from "../db.js";
import { config } from "../config.js";
import { bad, conflict, forbidden, notFound } from "../lib/util.js";
import { mediaFor } from "./media.js";
import { requireAdmin } from "./auth.js";
import { balance, jobEscrow, platform, post, userAvail, verifyBalances } from "./ledger.js";
import { maybeCompleteEngagement, releaseShift, shiftAmounts } from "./work.js";
import { textUser } from "./outreach.js";
import { avatarUrl } from "./avatars.js";
import { cashRecordFor, debtOf } from "./cash.js";
import { feesOf, JOB_FEES } from "../lib/fees.js";
import { settingsEditView } from "./settings.js";
import { refreshUserPlaces } from "../lib/userPlace.js";

/**
 * Admin operations: users (suspend, reinstate, role), jobs (take down + refund), disputed shifts (pay, part-pay, refund),
 * safety events (acknowledge, resolve), payouts (settle, fail + reverse), finance health, the audit log and settings.
 * Every change is written to audit_log with the admin as actor.
 */
const Reason = z.string().trim().min(10, "Give a reason of at least 10 characters").max(500);
const audit = (q: { query: Db["query"] }, actor: string, action: string, target: string, detail?: object) =>
  q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`, [actor, action, target, detail ? JSON.stringify(detail) : null]);
const n = (v: unknown) => Number(v ?? 0);

export function adminOpsRoutes(app: FastifyInstance, db: Db) {
  // ---------------------------------------------------------------- Users
  app.get("/v1/admin/users", { preHandler: requireAdmin }, async (req) => {
    const q = z.object({ q: z.string().trim().max(60).optional(), status: z.enum(["active", "suspended"]).optional(), role: z.enum(["user", "admin"]).optional(), kyc: z.enum(["0", "1"]).optional(),
      state: z.string().trim().max(40).optional(), city: z.string().trim().max(60).optional(), unplaced: z.enum(["1"]).optional() }).parse(req.query ?? {});
    if (q.state || q.unplaced) await refreshUserPlaces(db, { limit: 2000 });
    const term = q.q && q.q.length >= 2 ? q.q : null;
    const rows = await db.query(
      `SELECT u.id, u.name, u.phone, u.role, u.kyc_level, u.status, u.handle, u.created_at, u.state, u.city, u.place_source, u.country,
              (SELECT count(*)::int FROM worker_skills s WHERE s.user_id=u.id) AS skills,
              (SELECT count(*)::int FROM jobs j WHERE j.hirer_id=u.id) AS jobs_posted,
              (SELECT count(*)::int FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id WHERE e.worker_id=u.id AND sh.status='approved') AS shifts_paid,
              (SELECT balance_kobo FROM ledger_accounts a WHERE a.owner_type='user' AND a.owner_id=u.id::text AND a.kind='available') AS available
         FROM users u
        WHERE ($1::text IS NULL OR u.name ILIKE '%'||$1||'%' OR u.phone LIKE '%'||$2||'%' OR u.handle ILIKE $1||'%')
          AND ($3::text IS NULL OR u.status=$3) AND ($4::text IS NULL OR u.role=$4) AND ($5::int IS NULL OR u.kyc_level >= $5)
          AND ($6::text IS NULL OR u.state=$6) AND ($7::text IS NULL OR u.city=$7) AND ($8::boolean IS NOT TRUE OR u.state IS NULL) AND ($9::text IS NULL OR u.country=$9)
        ORDER BY u.created_at DESC LIMIT 100`,
      [term, term?.replace(/\D/g, "") || "x", q.status ?? null, q.role ?? null, q.kyc ? Number(q.kyc) : null, q.state || null, q.state && q.city ? q.city : null, q.unplaced === "1", adminCountry(req.query)],
    );
    return rows.map((r) => ({
      id: r.id, name: r.name, phone: r.phone, role: r.role, kycLevel: r.kyc_level, status: r.status, handle: r.handle, createdAt: r.created_at,
      skills: r.skills, jobsPosted: r.jobs_posted, shiftsPaid: r.shifts_paid, availableKobo: n(r.available),
      place: r.state ? { state: r.state, city: r.city, source: r.place_source } : null,
      country: { code: r.country, name: countryName(r.country) },
    }));
  });

  app.get("/v1/admin/users/:id", { preHandler: requireAdmin }, async (req) => {
    const id = (req.params as any).id;
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw notFound("User");
    await refreshUserPlaces(db, { ids: [id] });
    const u = await db.one(`SELECT * FROM users WHERE id=$1`, [id]);
    if (!u) throw notFound("User");
    const [skills, jobs, work, withdrawals, safety, tickets, businesses, history, overrides] = await Promise.all([
      db.query(`SELECT s.category, c.name, s.rate_kobo, s.vetted_until FROM worker_skills s JOIN categories c ON c.slug=s.category WHERE s.user_id=$1 ORDER BY c.name`, [id]),
      db.query(`SELECT id, title, status, rate_kobo, headcount, filled, area, created_at FROM jobs WHERE hirer_id=$1 ORDER BY created_at DESC LIMIT 20`, [id]),
      db.query(
        `SELECT sh.id, sh.status, sh.day_index, sh.billable_minutes, sh.scheduled_start, j.title, e.rate_kobo
           FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id JOIN jobs j ON j.id=e.job_id
          WHERE e.worker_id=$1 ORDER BY sh.scheduled_start DESC LIMIT 20`, [id]),
      db.query(`SELECT id, amount_kobo, bank_name, account_no, status, created_at FROM withdrawals WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10`, [id]),
      db.query(`SELECT id, kind, status, note, created_at FROM safety_events WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10`, [id]),
      db.query(`SELECT id, ref, status, priority, updated_at FROM support_tickets WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 10`, [id]),
      db.query(`SELECT id, name, status FROM businesses WHERE owner_id=$1`, [id]),
      db.query(
        `SELECT l.id, l.action, l.target, l.detail, l.at, a.name AS actor FROM audit_log l LEFT JOIN users a ON a.id=l.actor_id
          WHERE l.target=$1 OR l.actor_id=$2 ORDER BY l.id DESC LIMIT 30`, [id, id]),
      db.query(`SELECT category, action, reason, created_at FROM vetting_overrides WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10`, [id]),
    ]);
    return {
      id: u.id, name: u.name, phone: u.phone, role: u.role, kycLevel: u.kyc_level, ninLast4: u.nin_last4, status: u.status,
      country: { code: u.country, name: countryName(u.country) }, idName: idKindOf(u.country).name,
      place: u.state ? { state: u.state, city: u.city, source: u.place_source, at: u.place_at } : null,
      suspendedAt: u.suspended_at, suspendedReason: u.suspended_reason, handle: u.handle, profilePublic: u.profile_public, createdAt: u.created_at,
      protectedAdmin: config.adminPhones.includes(u.phone),
      avatarUrl: avatarUrl(u.id, u.avatar_at),
      availableKobo: await balance(db, "user", id, "available"),
      // Cash/transfer jobs: what they owe Hourpay as a worker, and how reliably they pay workers as a hirer.
      commission: await (async () => { const d = await debtOf(db, id); return { owedKobo: d.owedKobo, dueBy: d.dueBy, blocked: d.blocked, reason: d.reason, acceptsCash: d.acceptsCash }; })(),
      cashRecord: (await cashRecordFor(db, [id])).get(id) ?? { paid: 0, of: 0, unpaid: 0, blocked: false },
      skills: skills.map((s) => ({ category: s.category, name: s.name, rateKobo: n(s.rate_kobo), vettedUntil: s.vetted_until && new Date(s.vetted_until) > new Date() ? s.vetted_until : null })),
      jobs: jobs.map((j) => ({ id: j.id, title: j.title, status: j.status, rateKobo: n(j.rate_kobo), headcount: j.headcount, filled: j.filled, area: j.area, createdAt: j.created_at })),
      shifts: work.map((s) => ({ id: s.id, title: s.title, day: s.day_index + 1, status: s.status, minutes: s.billable_minutes, scheduledStart: s.scheduled_start, rateKobo: n(s.rate_kobo) })),
      withdrawals: withdrawals.map((w) => ({ id: w.id, amountKobo: n(w.amount_kobo), bank: `${w.bank_name} ••${String(w.account_no).slice(-4)}`, status: w.status, createdAt: w.created_at })),
      safety: safety.map((s) => ({ id: s.id, kind: s.kind, status: s.status, note: s.note, createdAt: s.created_at })),
      tickets, businesses, overrides,
      history: history.map((h) => ({ id: h.id, action: h.action, target: h.target, detail: h.detail, at: h.at, actor: h.actor })),
    };
  });

  app.post("/v1/admin/users/:id/status", { preHandler: requireAdmin }, async (req) => {
    const id = (req.params as any).id;
    const b = z.object({ action: z.enum(["suspend", "reinstate"]), reason: Reason }).parse(req.body);
    if (id === req.user!.id) throw forbidden("You can't suspend your own account");
    const u = await db.one(`SELECT phone, status FROM users WHERE id=$1`, [id]);
    if (!u) throw notFound("User");
    if (b.action === "suspend" && config.adminPhones.includes(u.phone)) throw forbidden("Founding admin accounts (ADMIN_PHONES) can't be suspended here");
    await db.tx(async (q) => {
      if (b.action === "suspend") {
        await q.query(`UPDATE users SET status='suspended', suspended_at=now(), suspended_reason=$2 WHERE id=$1`, [id, b.reason]);
        await q.query(`UPDATE refresh_tokens SET revoked=true WHERE user_id=$1`, [id]); // signs them out everywhere
      } else {
        await q.query(`UPDATE users SET status='active', suspended_at=NULL, suspended_reason=NULL WHERE id=$1`, [id]);
      }
      await audit(q, req.user!.id, `user.${b.action}`, id, { reason: b.reason });
    });
    await textUser(db, u.phone, b.action === "suspend"
      ? `Your Hourpay account has been suspended. To appeal, message Hourpay support on WhatsApp: +${config.whatsapp.supportNumber}`
      : "Your Hourpay account is active again. Welcome back.");
    return { ok: true, status: b.action === "suspend" ? "suspended" : "active" };
  });

  // Take down a profile photo that's offensive, not of the person, or shows contact details. They can upload another.
  app.post("/v1/admin/users/:id/avatar/remove", { preHandler: requireAdmin }, async (req) => {
    const id = (req.params as any).id;
    const b = z.object({ reason: Reason }).parse(req.body);
    const u = await db.one(`SELECT phone, avatar_at FROM users WHERE id=$1`, [id]);
    if (!u) throw notFound("User");
    if (!u.avatar_at) throw conflict("no_photo", "This user has no profile photo");
    await db.tx(async (q) => {
      await q.query(`DELETE FROM avatars WHERE user_id=$1`, [id]);
      await q.query(`UPDATE users SET avatar_at=NULL WHERE id=$1`, [id]);
      await audit(q, req.user!.id, "user.avatar_remove", id, { reason: b.reason });
    });
    await textUser(db, u.phone, "Hourpay removed your profile photo because it didn't meet our rules. You can add a clear photo of yourself in My Profile.");
    return { ok: true };
  });

  app.post("/v1/admin/users/:id/role", { preHandler: requireAdmin }, async (req) => {
    const id = (req.params as any).id;
    const b = z.object({ role: z.enum(["user", "admin"]), reason: Reason }).parse(req.body);
    if (id === req.user!.id) throw forbidden("You can't change your own role");
    const u = await db.one(`SELECT phone, kyc_level FROM users WHERE id=$1`, [id]);
    if (!u) throw notFound("User");
    if (b.role === "user" && config.adminPhones.includes(u.phone)) throw forbidden("Founding admin accounts are set in ADMIN_PHONES and can't be demoted here");
    if (b.role === "admin" && u.kyc_level < 1) throw conflict("kyc_required", "Only ID-verified accounts can be made admins");
    await db.tx(async (q) => {
      await q.query(`UPDATE users SET role=$2 WHERE id=$1`, [id, b.role]);
      await audit(q, req.user!.id, `user.role:${b.role}`, id, { reason: b.reason });
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Jobs
  app.get("/v1/admin/jobs", { preHandler: requireAdmin }, async (req) => {
    const q = z.object({ q: z.string().trim().max(60).optional(), status: z.string().optional(), state: z.string().trim().max(40).optional(), city: z.string().trim().max(60).optional(),
      mode: z.enum(["onsite", "remote"]).optional(), category: z.string().trim().max(60).optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT j.id, j.title, j.status, j.rate_kobo, j.pay_type, j.hours_per_day, j.days, j.headcount, j.filled, j.area, j.city, j.state, j.country, j.created_at, j.starts_at, j.removed_reason, j.payment_method, j.invited_worker_id IS NOT NULL AS direct_hire, j.work_mode,
              CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS category_name, j.category = 'custom' AS custom, u.id AS hirer_id, u.name AS hirer, u.phone AS hirer_phone, u.status AS hirer_status,
              (SELECT count(*)::int FROM offers o WHERE o.job_id=j.id AND o.status='pending') AS pending_offers,
              (SELECT balance_kobo FROM ledger_accounts a WHERE a.owner_type='job' AND a.owner_id=j.id::text AND a.kind='escrow') AS escrow
         FROM jobs j JOIN categories c ON c.slug=j.category JOIN users u ON u.id=j.hirer_id
        WHERE ($1::text IS NULL OR j.status=$1) AND ($2::text IS NULL OR j.title ILIKE '%'||$2||'%' OR u.name ILIKE '%'||$2||'%' OR j.area ILIKE '%'||$2||'%')
          AND ($3::text IS NULL OR (j.state=$3 AND j.work_mode='onsite')) AND ($4::text IS NULL OR j.city=$4) AND ($5::text IS NULL OR j.work_mode=$5) AND ($6::text IS NULL OR j.category=$6) AND ($7::text IS NULL OR j.country=$7)
        ORDER BY j.created_at DESC LIMIT 100`,
      [q.status || null, q.q && q.q.length >= 2 ? q.q : null, q.state || null, q.state && q.city ? q.city : null, q.mode ?? null, q.category || null, adminCountry(req.query)],
    );
    return rows.map((r) => ({
      id: r.id, title: r.title, status: r.status, country: { code: r.country, name: countryName(r.country) }, categoryName: r.category_name, custom: r.custom, rateKobo: n(r.rate_kobo), payType: r.pay_type, hoursPerDay: Number(r.hours_per_day), days: r.days,
      headcount: r.headcount, filled: r.filled, place: r.work_mode === "remote" ? "Remote (online)" : [...new Set([r.area, r.city, r.state].filter(Boolean))].join(", "), remote: r.work_mode === "remote", createdAt: r.created_at, startsAt: r.starts_at,
      removedReason: r.removed_reason, pendingOffers: r.pending_offers, escrowKobo: n(r.escrow), paymentMethod: r.payment_method, directHire: r.direct_hire,
      hirer: { id: r.hirer_id, name: r.hirer, phone: r.hirer_phone, status: r.hirer_status },
    }));
  });

  // Take a job down (scam, unsafe, against the rules). Unfilled escrow goes back to the hirer's wallet; pending offers expire.
  // Workers already confirmed keep their shifts: sort those out through Disputes.
  app.post("/v1/admin/jobs/:id/remove", { preHandler: requireAdmin }, async (req) => {
    const id = (req.params as any).id;
    const { reason } = z.object({ reason: Reason }).parse(req.body);
    const r = await db.tx(async (q) => {
      const j = await q.one(`SELECT j.*, u.phone FROM jobs j JOIN users u ON u.id=j.hirer_id WHERE j.id=$1 FOR UPDATE OF j`, [id]);
      if (!j) throw notFound("Job");
      if (!["draft", "live"].includes(j.status)) throw conflict("bad_state", `This job is ${j.status}. Only draft or live jobs can be taken down`);
      const left = await balance(q, "job", id, "escrow");
      if (left > 0) {
        await post(q, {
          kind: "escrow_refund", idempotencyKey: `admin-remove:${id}`, refType: "job", refId: id, memo: "Job removed by Hourpay: unused escrow returned",
          lines: [{ account: jobEscrow(id), amountKobo: -left }, { account: userAvail(j.hirer_id), amountKobo: left }],
        });
      }
      await q.query(`UPDATE jobs SET status='cancelled', removed_reason=$2 WHERE id=$1`, [id, reason]);
      await q.query(`UPDATE offers SET status='expired' WHERE job_id=$1 AND status='pending'`, [id]);
      await audit(q, req.user!.id, "job.remove", id, { reason, refundedKobo: left });
      return { phone: j.phone as string, title: j.title as string, country: j.country as string, refundedKobo: left };
    });
    await textUser(db, r.phone, `Hourpay removed your job "${r.title}" because it broke our rules.${r.refundedKobo > 0 ? ` ${money(r.refundedKobo, r.country)} is back in your wallet.` : ""} Questions? WhatsApp +${config.whatsapp.supportNumber}`);
    return { ok: true, refundedKobo: r.refundedKobo };
  });

  // ---------------------------------------------------------------- Disputes
  app.get("/v1/admin/disputes", { preHandler: requireAdmin }, async (req) => {
    const { status } = z.object({ status: z.enum(["open", "decided"]).default("open") }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT sh.id, sh.status, sh.day_index, sh.clock_in_at, sh.clock_out_at, sh.billable_minutes, sh.clock_in_proof,
              e.id AS engagement_id, e.rate_kobo, e.hours_per_day, e.pay_type, e.days AS eng_days, j.id AS job_id, j.title, j.country, j.description, j.area, j.payment_method, j.proof_required, j.work_mode,
              sh.pay_problem_at, sh.work_log, sh.work_links, ${JOB_FEES},
              w.id AS worker_id, w.name AS worker, w.phone AS worker_phone, h.id AS hirer_id, h.name AS hirer, h.phone AS hirer_phone,
              (SELECT l.detail->>'reason' FROM audit_log l WHERE l.target=sh.id::text AND l.action='shift.dispute' ORDER BY l.id DESC LIMIT 1) AS reason,
              (SELECT l.actor_id FROM audit_log l WHERE l.target=sh.id::text AND l.action='shift.dispute' ORDER BY l.id DESC LIMIT 1) AS raised_by,
              (SELECT l.at FROM audit_log l WHERE l.target=sh.id::text AND l.action='shift.dispute' ORDER BY l.id DESC LIMIT 1) AS raised_at,
              d.outcome, d.billable_minutes AS decided_minutes, d.note AS decision_note, d.created_at AS decided_at, a.name AS decided_by
         FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id JOIN jobs j ON j.id=e.job_id
         JOIN users w ON w.id=e.worker_id JOIN users h ON h.id=e.hirer_id
         LEFT JOIN dispute_decisions d ON d.shift_id=sh.id LEFT JOIN users a ON a.id=d.admin_id
        WHERE ${status === "open" ? "sh.status='disputed'" : "d.id IS NOT NULL"} AND ($1::text IS NULL OR j.country=$1)
        ORDER BY ${status === "open" ? "raised_at ASC NULLS LAST" : "d.created_at DESC"} LIMIT 100`, [adminCountry(req.query)],
    );
    const roles: Record<string, string> = {};
    for (const r of rows) Object.assign(roles, { [r.worker_id]: "worker", [r.hirer_id]: "hirer" });
    const [jobMedia, dayMedia] = await Promise.all([mediaFor(db, "job", rows.map((r) => r.job_id), roles), mediaFor(db, "shift", rows.map((r) => r.id), roles)]);
    return rows.map((r) => ({
      evidence: {
        job: jobMedia.get(r.job_id) ?? [], description: r.description, proofRequired: !!r.proof_required && r.work_mode !== "remote",
        before: (dayMedia.get(r.id) ?? []).filter((m) => m.stage === "before"),
        after: (dayMedia.get(r.id) ?? []).filter((m) => m.stage === "after"),
        issue: (dayMedia.get(r.id) ?? []).filter((m) => m.stage === "issue"),
        workLog: r.work_log ?? null, workLinks: r.work_links ?? [],
      },
      shiftId: r.id, country: r.country, status: r.status, day: r.day_index + 1, title: r.title, area: r.area, clockInAt: r.clock_in_at, clockOutAt: r.clock_out_at,
      billableMinutes: r.billable_minutes ?? 0, maxMinutes: Math.round(Number(r.hours_per_day) * 60), clockInProof: r.clock_in_proof,
      rateKobo: n(r.rate_kobo), payType: r.pay_type, paymentMethod: r.payment_method, notPaid: !!r.pay_problem_at, amounts: shiftAmounts(n(r.rate_kobo), r.billable_minutes ?? 0, r.pay_type, r.eng_days, feesOf(r)), workerFeeBps: feesOf(r).workerBps,
      worker: { id: r.worker_id, name: r.worker, phone: r.worker_phone }, hirer: { id: r.hirer_id, name: r.hirer, phone: r.hirer_phone },
      reason: r.reason, raisedBy: r.raised_by === r.worker_id ? "worker" : r.raised_by === r.hirer_id ? "hirer" : null, raisedAt: r.raised_at,
      decision: r.outcome ? { outcome: r.outcome, minutes: r.decided_minutes, note: r.decision_note, at: r.decided_at, by: r.decided_by } : null,
    }));
  });

  /**
   * Decide a disputed shift. pay_full: release as clocked. pay_partial: release for fewer minutes; the difference stays in
   * escrow and returns to the hirer when the engagement ends. refund: the worker isn't paid for this shift.
   */
  app.post("/v1/admin/disputes/:id/resolve", { preHandler: requireAdmin }, async (req) => {
    const id = (req.params as any).id;
    const b = z.object({ outcome: z.enum(["pay_full", "pay_partial", "refund", "cash_paid", "cash_unpaid"]), minutes: z.number().int().min(1).optional(), note: Reason }).parse(req.body);
    const out = await db.tx(async (q) => {
      const s = await q.one(
        `SELECT sh.*, e.hours_per_day, e.rate_kobo, e.pay_type, e.days AS eng_days, e.worker_id, e.hirer_id, j.title, j.country, w.phone AS worker_phone, h.phone AS hirer_phone, ${JOB_FEES}
           FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id JOIN jobs j ON j.id=e.job_id JOIN users w ON w.id=e.worker_id JOIN users h ON h.id=e.hirer_id
          WHERE sh.id=$1 FOR UPDATE OF sh`, [id]);
      if (!s) throw notFound("Shift");
      if (s.status !== "disputed") throw conflict("bad_state", "This shift isn't in dispute");
      // Cash/transfer "I wasn't paid": cash_paid = the hirer did pay (commission is booked as usual);
      // cash_unpaid = they didn't, which counts against the hirer and voids the day (no commission for the worker).
      const cashOutcome = b.outcome === "cash_paid" || b.outcome === "cash_unpaid";
      if (cashOutcome !== !!s.pay_problem_at) throw bad(cashOutcome ? "Use this only for a cash/transfer \"not paid\" report" : "Decide a \"not paid\" report with paid or not paid");
      const max = Math.round(Number(s.hours_per_day) * 60);
      let minutes = s.billable_minutes ?? 0;
      if (b.outcome === "pay_partial") {
        if (!b.minutes) throw bad("Say how many minutes to pay");
        if (b.minutes > max) throw bad(`At most ${max} minutes (the agreed hours for a day)`);
        minutes = b.minutes;
      }
      if (b.outcome === "pay_full" && minutes <= 0) throw bad("No billable time was clocked. Use part-pay with the minutes worked, or refund");
      if (cashOutcome) {
        await q.query(`UPDATE shifts SET pay_problem_upheld=$2 WHERE id=$1`, [id, b.outcome === "cash_unpaid"]);
        if (b.outcome === "cash_unpaid") {
          await q.query(`UPDATE shifts SET status='voided', approved_at=now(), approved_by=$2 WHERE id=$1`, [id, `admin:${req.user!.id}`]);
          await maybeCompleteEngagement(q, s.engagement_id);
        } else {
          await q.query(`UPDATE shifts SET status='awaiting_approval' WHERE id=$1`, [id]);
          await releaseShift(q, id, `admin:${req.user!.id}`);
        }
      } else if (b.outcome === "refund") {
        minutes = 0;
        await q.query(`UPDATE shifts SET status='voided', billable_minutes=0, approved_at=now(), approved_by=$2 WHERE id=$1`, [id, `admin:${req.user!.id}`]);
        await maybeCompleteEngagement(q, s.engagement_id);
      } else {
        await q.query(`UPDATE shifts SET status='awaiting_approval', billable_minutes=$2 WHERE id=$1`, [id, minutes]);
        await releaseShift(q, id, `admin:${req.user!.id}`);
      }
      await q.query(`INSERT INTO dispute_decisions (shift_id, outcome, billable_minutes, note, admin_id) VALUES ($1,$2,$3,$4,$5)`, [id, b.outcome, minutes, b.note, req.user!.id]);
      await audit(q, req.user!.id, `dispute.${b.outcome}`, id, { minutes, note: b.note });
      return { s, minutes, amounts: shiftAmounts(n(s.rate_kobo), minutes, s.pay_type, s.eng_days, feesOf(s)) };
    });
    const what = b.outcome === "cash_paid" ? "we found the worker was paid, so the day is closed"
      : b.outcome === "cash_unpaid" ? "we found the worker wasn't paid. This counts against the hirer, who can no longer use cash or transfer after repeated reports"
      : b.outcome === "refund" ? "the shift won't be paid and the money returns to the hirer" : `${money(out.amounts.workerNet, out.s.country)} has been paid to the worker for ${(out.minutes / 60).toFixed(2)} h`;
    const msg = `Hourpay decision on "${out.s.title}" day ${out.s.day_index + 1}: ${what}. Reply to support on WhatsApp +${config.whatsapp.supportNumber} with any questions.`;
    await Promise.all([textUser(db, out.s.worker_phone, msg), textUser(db, out.s.hirer_phone, msg)]);
    return { ok: true, outcome: b.outcome, minutes: out.minutes, amounts: out.amounts };
  });

  // ---------------------------------------------------------------- Safety
  app.get("/v1/admin/safety-events", { preHandler: requireAdmin }, async (req) => {
    const { status } = z.object({ status: z.enum(["open", "acknowledged", "resolved", "active"]).default("active") }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT s.*, u.name, u.phone, j.title, j.area, a.name AS handler, sh.last_lat, sh.last_lng, sh.last_seen_at, sh.status AS shift_status,
              CASE WHEN e.worker_id = s.user_id THEN h.name ELSE w.name END AS other_party,
              CASE WHEN e.worker_id = s.user_id THEN h.phone ELSE w.phone END AS other_phone
         FROM safety_events s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN users a ON a.id=s.handled_by
         LEFT JOIN shifts sh ON sh.id=s.shift_id LEFT JOIN engagements e ON e.id=sh.engagement_id LEFT JOIN jobs j ON j.id=e.job_id
         LEFT JOIN users w ON w.id=e.worker_id LEFT JOIN users h ON h.id=e.hirer_id
        WHERE ${status === "active" ? "s.status <> 'resolved'" : "s.status=$2"} AND ($1::text IS NULL OR COALESCE(j.country, u.country)=$1)
        ORDER BY (s.kind IN ('sos','whatsapp_sos','handshake_mismatch')) DESC, s.created_at DESC LIMIT 100`,
      status === "active" ? [adminCountry(req.query)] : [adminCountry(req.query), status],
    );
    return rows.map((r) => ({
      id: r.id, kind: r.kind, status: r.status, note: r.note, createdAt: r.created_at, lat: r.lat, lng: r.lng,
      user: r.user_id ? { id: r.user_id, name: r.name, phone: r.phone } : null,
      job: r.title ? { title: r.title, area: r.area, otherParty: r.other_party, otherPhone: r.other_phone } : null,
      handledBy: r.handler, handledAt: r.handled_at, resolution: r.resolution,
      // Where the worker's phone last reported from during that shift (pings about once a minute while it runs).
      lastSeen: r.last_lat != null ? { lat: r.last_lat, lng: r.last_lng, at: r.last_seen_at, shiftStatus: r.shift_status } : null,
    }));
  });

  app.post("/v1/admin/safety-events/:id", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ status: z.enum(["acknowledged", "resolved"]), note: z.string().trim().max(1000).optional() }).parse(req.body);
    if (b.status === "resolved" && (b.note?.length ?? 0) < 10) throw bad("Write what happened and what was done (10+ characters)");
    const r = await db.one(
      `UPDATE safety_events SET status=$2, handled_by=$3, handled_at=now(), resolution=COALESCE($4, resolution) WHERE id=$1 RETURNING id`,
      [(req.params as any).id, b.status, req.user!.id, b.note ?? null],
    );
    if (!r) throw notFound("Safety event");
    await audit(db, req.user!.id, `safety.${b.status}`, r.id, b.note ? { note: b.note } : undefined);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Payouts & finance
  app.get("/v1/admin/withdrawals", { preHandler: requireAdmin }, async (req) => {
    const { status } = z.object({ status: z.enum(["processing", "settled", "failed"]).optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT w.*, u.name, u.phone FROM withdrawals w JOIN users u ON u.id=w.user_id WHERE ($1::text IS NULL OR w.status=$1) AND ($2::text IS NULL OR u.country=$2) ORDER BY w.created_at DESC LIMIT 100`,
      [status ?? null, adminCountry(req.query)],
    );
    return rows.map((w) => ({
      id: w.id, amountKobo: n(w.amount_kobo), bankName: w.bank_name, accountNo: w.account_no, accountName: w.account_name, method: w.method, country: w.country, status: w.status,
      failureReason: w.failure_reason, createdAt: w.created_at, updatedAt: w.updated_at, user: { id: w.user_id, name: w.name, phone: w.phone },
    }));
  });

  // For payouts stuck at the bank: mark settled (bank confirmed) or failed (money goes back to the user's wallet).
  app.post("/v1/admin/withdrawals/:id", { preHandler: requireAdmin }, async (req) => {
    const id = (req.params as any).id;
    const b = z.object({ action: z.enum(["settle", "fail"]), reason: Reason }).parse(req.body);
    const w = await db.tx(async (q) => {
      const w = await q.one(`SELECT w.*, u.phone FROM withdrawals w JOIN users u ON u.id=w.user_id WHERE w.id=$1 FOR UPDATE OF w`, [id]);
      if (!w) throw notFound("Withdrawal");
      if (w.status !== "processing") throw conflict("bad_state", `This payout is already ${w.status}`);
      const amt = n(w.amount_kobo);
      if (b.action === "settle") {
        await post(q, {
          country: w.country, kind: "payout_settled", idempotencyKey: `wd-settle:${id}`, refType: "withdrawal", refId: id,
          lines: [{ account: platform("payout_in_transit"), amountKobo: -amt }, { account: platform("psp_clearing"), amountKobo: amt }],
        });
        await q.query(`UPDATE withdrawals SET status='settled', updated_at=now() WHERE id=$1`, [id]);
      } else {
        await post(q, {
          kind: "payout_reversed", idempotencyKey: `wd-fail:${id}`, refType: "withdrawal", refId: id, memo: "Payout failed: money returned",
          lines: [{ account: platform("payout_in_transit"), amountKobo: -amt }, { account: userAvail(w.user_id), amountKobo: amt }],
        });
        await q.query(`UPDATE withdrawals SET status='failed', failure_reason=$2, updated_at=now() WHERE id=$1`, [id, b.reason]);
      }
      await audit(q, req.user!.id, `payout.${b.action}`, id, { reason: b.reason, amountKobo: amt });
      return w;
    });
    if (b.action === "fail") await textUser(db, w.phone, `Your Hourpay withdrawal of ${money(n(w.amount_kobo), w.country)} didn't go through. The money is back in your Hourpay wallet.`);
    return { ok: true };
  });

  // One currency at a time (the chosen country's, else naira): amounts in different money are never added together.
  app.get("/v1/admin/finance", { preHandler: requireAdmin }, async (req) => {
    const moneyCountry = adminCountry(req.query) ?? HOME, currency = currencyOf(moneyCountry);
    const totals = await db.query(`SELECT owner_type, kind, COALESCE(SUM(balance_kobo),0)::bigint AS kobo FROM ledger_accounts WHERE currency=$1 GROUP BY owner_type, kind`, [currency]);
    const others = await db.query(`SELECT currency, COALESCE(SUM(balance_kobo) FILTER (WHERE owner_type='user' AND kind='available'),0)::bigint AS wallets, COALESCE(SUM(balance_kobo) FILTER (WHERE kind='escrow'),0)::bigint AS escrow
         FROM ledger_accounts WHERE currency <> $1 GROUP BY currency ORDER BY currency`, [currency]);
    const t = (ot: string, k: string) => n(totals.find((r) => r.owner_type === ot && r.kind === k)?.kobo);
    const mismatches = await verifyBalances(db);
    const entries = await db.query(
      `SELECT je.id, je.kind, je.memo, je.ref_type, je.ref_id, je.created_at,
              (SELECT COALESCE(SUM(p.amount_kobo),0)::bigint FROM postings p WHERE p.entry_id=je.id AND p.amount_kobo > 0) AS amount
         FROM journal_entries je WHERE EXISTS (SELECT 1 FROM postings p JOIN ledger_accounts a ON a.id=p.account_id WHERE p.entry_id=je.id AND a.currency=$1)
        ORDER BY je.created_at DESC LIMIT 50`, [currency],
    );
    const processing = await db.one(`SELECT count(*)::int AS n, COALESCE(SUM(amount_kobo),0)::bigint AS kobo FROM withdrawals WHERE status='processing' AND country=$1`, [moneyCountry]);
    return {
      moneyCountry, currency, others: others.map((o) => ({ currency: o.currency, country: COUNTRIES.find((c) => c.currency === o.currency)?.code ?? null, userWalletsKobo: n(o.wallets), escrowKobo: n(o.escrow) })),
      balances: {
        userWallets: t("user", "available"),
        jobEscrow: t("job", "escrow"),
        engagementEscrow: t("engagement", "escrow"),
        assessmentEscrow: t("assessment", "escrow"),
        trainingEscrow: t("enrollment", "escrow"),
        payoutsInTransit: t("platform", "payout_in_transit"),
        feeRevenue: t("platform", "fee_revenue"),
        assessmentRevenue: t("platform", "assessment_revenue"),
        trainingRevenue: t("platform", "training_revenue"),
        pspClearing: t("platform", "psp_clearing"),
      },
      payoutsProcessing: { count: processing.n, kobo: n(processing.kobo) },
      ledgerHealthy: mismatches.length === 0,
      mismatches: mismatches.map((m) => ({ id: m.id, kind: m.kind, ownerType: m.owner_type, ownerId: m.owner_id, cached: n(m.balance_kobo), computed: n(m.computed) })),
      entries: entries.map((e) => ({ id: e.id, kind: e.kind, memo: e.memo, refType: e.ref_type, refId: e.ref_id, at: e.created_at, amountKobo: n(e.amount) })),
    };
  });

  // ---------------------------------------------------------------- Audit log & settings
  app.get("/v1/admin/audit", { preHandler: requireAdmin }, async (req) => {
    const q = z.object({ q: z.string().trim().max(80).optional(), before: z.coerce.number().int().optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT l.id, l.action, l.target, l.detail, l.at, l.actor_id, a.name AS actor, a.role AS actor_role
         FROM audit_log l LEFT JOIN users a ON a.id=l.actor_id
        WHERE ($1::text IS NULL OR l.action ILIKE '%'||$1||'%' OR l.target ILIKE '%'||$1||'%' OR a.name ILIKE '%'||$1||'%')
          AND ($2::bigint IS NULL OR l.id < $2)
        ORDER BY l.id DESC LIMIT 100`,
      [q.q || null, q.before ?? null],
    );
    return rows.map((r) => ({ id: Number(r.id), action: r.action, target: r.target, detail: r.detail, at: r.at, actor: r.actor, actorId: r.actor_id, byStaff: r.actor_role === "admin" }));
  });

  // ---------------------------------------------------------------- Custom requests
  // Skills hirers asked for that aren't on the list. Grouped by wording so staff can spot demand and add the skill.
  app.get("/v1/admin/custom-requests", { preHandler: requireAdmin }, async (req) => {
    const rows = await db.query(
      `SELECT lower(j.custom_skill) AS key, (array_agg(j.custom_skill ORDER BY j.created_at DESC))[1] AS skill,
              count(*)::int AS jobs, count(*) FILTER (WHERE j.status='live')::int AS live, count(DISTINCT j.hirer_id)::int AS hirers,
              round(avg(j.rate_kobo) FILTER (WHERE j.country=$2))::bigint AS avg_rate, max(j.rate_kobo) FILTER (WHERE j.country=$2) AS top_rate, max(j.created_at) AS latest,
              (array_agg(DISTINCT coalesce(j.city, j.area)))[1:4] AS places,
              (SELECT count(*)::int FROM offers o JOIN jobs jj ON jj.id=o.job_id WHERE jj.category='custom' AND lower(jj.custom_skill)=lower(min(j.custom_skill))) AS offers
         FROM jobs j WHERE j.category='custom' AND j.status <> 'draft' AND ($1::text IS NULL OR j.country=$1)
        GROUP BY lower(j.custom_skill) ORDER BY count(*) DESC, max(j.created_at) DESC LIMIT 200`, [adminCountry(req.query), adminCountry(req.query) ?? HOME],
    );
    return rows.map((r) => ({
      key: r.key, skill: r.skill, jobs: r.jobs, live: r.live, hirers: r.hirers, offers: r.offers,
      avgRateKobo: r.avg_rate === null ? null : n(r.avg_rate), topRateKobo: r.top_rate === null ? null : n(r.top_rate), latest: r.latest, places: (r.places ?? []).filter(Boolean),
    }));
  });

  // Move every job asking for this wording into a listed skill, so workers with that skill see them and they count in Market pulse.
  app.post("/v1/admin/custom-requests/map", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ skill: z.string().trim().min(1).max(200), category: z.string() }).parse(req.body);
    const cat = await db.one(`SELECT slug, name FROM categories WHERE slug=$1 AND active AND slug <> 'custom'`, [b.category]);
    if (!cat) throw bad("Choose an active skill");
    const moved = await db.query(
      `UPDATE jobs SET category=$2 WHERE category='custom' AND lower(custom_skill)=lower($1) RETURNING id`, [b.skill, cat.slug],
    );
    if (!moved.length) throw notFound("Custom request");
    await audit(db, req.user!.id, "custom.map", cat.slug, { skill: b.skill, jobs: moved.length });
    return { moved: moved.length, category: cat.slug, name: cat.name };
  });

  app.get("/v1/admin/settings", { preHandler: requireAdmin }, async (req) => ({
    support: { whatsappNumber: `+${config.whatsapp.supportNumber}`, whatsappConnected: Boolean(config.whatsapp.token && config.whatsapp.phoneNumberId) },
    fees: { employerPct: config.fees.employerBps / 100, workerPct: config.fees.workerBps / 100, trainingCommissionPct: config.training.commissionBps / 100, centreSharePct: config.vetting.centreShareBps / 100 },
    vetting: { validityMonths: config.vetting.validityMonths, retakeCooldownDays: config.vetting.retakeCooldownDays, onlineQuestions: config.vetting.onlineQuestions, onlineMinutes: config.vetting.onlineMinutes, minBankSize: config.vetting.minBankSize },
    safety: { geofenceM: config.geofenceM, defaultShieldKobo: config.liveness.defaultShieldKobo, maxShieldKobo: config.liveness.maxShieldKobo, livenessProvider: config.liveness.provider, matchThreshold: config.liveness.matchThreshold },
    marketplace: { offerTtlHours: config.offerTtlMin / 60, maxCounterRounds: config.maxCounterRounds },
    admins: (await db.query(`SELECT id, name, phone FROM users WHERE role='admin' ORDER BY name`)).map((a) => ({ ...a, founding: config.adminPhones.includes(a.phone) })),
    ai: { enabled: config.ai.enabled, model: config.ai.model },
    edit: await settingsEditView(db, adminCountry(req.query)),
  }));
}
