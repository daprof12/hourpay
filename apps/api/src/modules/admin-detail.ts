import type { FastifyInstance } from "fastify";
import type { Db, Q } from "../db.js";
import { COUNTRIES, HOME } from "../lib/countries.js";
import { notFound } from "../lib/util.js";
import { feesOf, JOB_FEES } from "../lib/fees.js";
import { requireAdmin } from "./auth.js";
import { balance } from "./ledger.js";
import { shiftAmounts } from "./work.js";

/**
 * Detail pages for the admin console: one job, one visit (shift), one payout, one ledger entry, one safety event.
 * Every list in the console links to these, and each page links on to the people, money and records around it.
 * Read-only: actions stay on the list pages (take down, decide a dispute, settle a payout, handle an alert).
 */
const n = (v: unknown) => Number(v ?? 0);
const uuid = (id: string, what: string) => { if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound(what); return id; };

/** Journal entries about any of these records, newest first, with the total moved. */
async function entriesFor(q: Q, refs: { type: string; ids: string[] }[]) {
  const conds: string[] = [];
  const params: unknown[] = [];
  for (const r of refs) {
    if (!r.ids.length) continue;
    params.push(r.type, r.ids);
    conds.push(`(je.ref_type=$${params.length - 1} AND je.ref_id = ANY($${params.length}::text[]))`);
  }
  if (!conds.length) return [];
  const rows = await q.query(
    `SELECT je.id, je.kind, je.memo, je.ref_type, je.ref_id, je.created_at,
            (SELECT COALESCE(SUM(p.amount_kobo),0)::bigint FROM postings p WHERE p.entry_id=je.id AND p.amount_kobo > 0) AS amount
       FROM journal_entries je WHERE ${conds.join(" OR ")} ORDER BY je.created_at DESC LIMIT 100`,
    params,
  );
  return rows.map((e) => ({ id: e.id, kind: e.kind, memo: e.memo, refType: e.ref_type, refId: e.ref_id, at: e.created_at, amountKobo: n(e.amount) }));
}

/** Staff actions recorded against these records. */
async function historyFor(q: Q, targets: string[]) {
  if (!targets.length) return [];
  const rows = await q.query(
    `SELECT l.id, l.action, l.target, l.detail, l.at, a.name AS actor, l.actor_id FROM audit_log l LEFT JOIN users a ON a.id=l.actor_id
      WHERE l.target = ANY($1::text[]) ORDER BY l.id DESC LIMIT 50`, [targets]);
  return rows.map((h) => ({ id: Number(h.id), action: h.action, target: h.target, detail: h.detail, at: h.at, actor: h.actor, actorId: h.actor_id }));
}

const person = (id: string | null, name: string | null, phone?: string | null) => (id ? { id, name, phone: phone ?? null } : null);

export function adminDetailRoutes(app: FastifyInstance, db: Db) {
  // ---------------------------------------------------------------- One job
  app.get("/v1/admin/jobs/:id", { preHandler: requireAdmin }, async (req) => {
    const id = uuid((req.params as any).id, "Job");
    const j = await db.one(
      `SELECT j.*, CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS category_name, h.name AS hirer_name, h.phone AS hirer_phone, h.status AS hirer_status,
              iw.name AS invited_name
         FROM jobs j JOIN categories c ON c.slug=j.category JOIN users h ON h.id=j.hirer_id LEFT JOIN users iw ON iw.id=j.invited_worker_id
        WHERE j.id=$1`, [id]);
    if (!j) throw notFound("Job");
    const [offers, engagements, shifts, reviews] = await Promise.all([
      db.query(`SELECT o.*, w.name, w.phone FROM offers o JOIN users w ON w.id=o.worker_id WHERE o.job_id=$1 ORDER BY o.created_at DESC`, [id]),
      db.query(`SELECT e.*, w.name, w.phone FROM engagements e JOIN users w ON w.id=e.worker_id WHERE e.job_id=$1 ORDER BY e.created_at`, [id]),
      db.query(
        `SELECT sh.id, sh.engagement_id, sh.day_index, sh.status, sh.scheduled_start, sh.billable_minutes, e.rate_kobo, e.pay_type, e.days, ${JOB_FEES}
           FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id JOIN jobs j ON j.id=e.job_id WHERE e.job_id=$1 ORDER BY sh.scheduled_start, sh.day_index`, [id]),
      db.query(
        `SELECT r.id, r.rating, r.comment, r.direction, r.hidden, r.created_at, a.id AS reviewer_id, a.name AS reviewer_name, b.id AS reviewee_id, b.name AS reviewee_name
           FROM reviews r JOIN engagements e ON e.id=r.engagement_id JOIN users a ON a.id=r.reviewer_id JOIN users b ON b.id=r.reviewee_id
          WHERE e.job_id=$1 ORDER BY r.created_at DESC`, [id]),
    ]);
    const engIds = engagements.map((e) => e.id as string);
    const fees = feesOf(j);
    return {
      id: j.id, country: j.country, title: j.title, description: j.description, status: j.status, categoryName: j.category_name, custom: j.category === "custom",
      area: j.area, address: j.address, city: j.city, state: j.state, workMode: j.work_mode ?? "onsite",
      rateKobo: n(j.rate_kobo), payType: j.pay_type ?? "hourly", hoursPerDay: n(j.hours_per_day), days: j.days, headcount: j.headcount, filled: j.filled,
      paymentMethod: j.payment_method ?? "wallet", paymentRule: j.payment_rule, startsAt: j.starts_at, createdAt: j.created_at,
      removedReason: j.removed_reason ?? null, vettedOnly: !!j.vetted_only, aiDrafted: !!j.ai_drafted,
      fees: { employerPct: fees.employerBps / 100, workerPct: fees.workerBps / 100 },
      escrowKobo: await balance(db, "job", id, "escrow"),
      hirer: { id: j.hirer_id, name: j.hirer_name, phone: j.hirer_phone, status: j.hirer_status },
      directHire: j.invited_worker_id ? { id: j.invited_worker_id, name: j.invited_name } : null,
      offers: offers.map((o) => ({ id: o.id, worker: person(o.worker_id, o.name, o.phone), rateKobo: n(o.rate_kobo), round: o.round, status: o.status, lastActor: o.last_actor, createdAt: o.created_at, expiresAt: o.expires_at })),
      engagements: await Promise.all(engagements.map(async (e) => ({
        id: e.id, worker: person(e.worker_id, e.name, e.phone), rateKobo: n(e.rate_kobo), days: e.days, status: e.status, createdAt: e.created_at,
        escrowKobo: await balance(db, "engagement", e.id, "escrow"),
        shifts: shifts.filter((s) => s.engagement_id === e.id).map((s) => ({
          id: s.id, day: s.day_index + 1, status: s.status, scheduledStart: s.scheduled_start, minutes: s.billable_minutes,
          workerNetKobo: s.billable_minutes != null ? shiftAmounts(n(s.rate_kobo), s.billable_minutes, s.pay_type, s.days, feesOf(s)).workerNet : null,
        })),
      }))),
      reviews: reviews.map((r) => ({ id: r.id, rating: r.rating, comment: r.comment, direction: r.direction, hidden: r.hidden, createdAt: r.created_at,
        reviewer: person(r.reviewer_id, r.reviewer_name), reviewee: person(r.reviewee_id, r.reviewee_name) })),
      ledger: await entriesFor(db, [{ type: "job", ids: [id] }, { type: "engagement", ids: engIds }]),
      history: await historyFor(db, [id, ...engIds]),
    };
  });

  // ---------------------------------------------------------------- One visit (shift)
  app.get("/v1/admin/shifts/:id", { preHandler: requireAdmin }, async (req) => {
    const id = uuid((req.params as any).id, "Visit");
    const s = await db.one(
      `SELECT sh.*, e.id AS eng_id, e.rate_kobo, e.pay_type, e.days AS eng_days, e.hours_per_day, e.status AS eng_status, e.worker_id, e.hirer_id,
              j.id AS job_id, j.title, j.country, j.area, j.city, j.payment_method, j.work_mode, ${JOB_FEES},
              w.name AS worker_name, w.phone AS worker_phone, h.name AS hirer_name, h.phone AS hirer_phone
         FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id JOIN jobs j ON j.id=e.job_id
         JOIN users w ON w.id=e.worker_id JOIN users h ON h.id=e.hirer_id WHERE sh.id=$1`, [id]);
    if (!s) throw notFound("Visit");
    const [days, safety, handshakes, decision] = await Promise.all([
      db.query(`SELECT id, day_index, status, scheduled_start FROM shifts WHERE engagement_id=$1 ORDER BY day_index`, [s.eng_id]),
      db.query(`SELECT s.id, s.kind, s.status, s.note, s.created_at, u.name FROM safety_events s LEFT JOIN users u ON u.id=s.user_id WHERE s.shift_id=$1 ORDER BY s.created_at DESC`, [id]),
      db.query(`SELECT status, created_at, closed_at FROM handshakes WHERE shift_id=$1 ORDER BY created_at DESC`, [id]),
      db.one(`SELECT d.*, a.name AS admin_name FROM dispute_decisions d LEFT JOIN users a ON a.id=d.admin_id WHERE d.shift_id=$1 ORDER BY d.created_at DESC LIMIT 1`, [id]),
    ]);
    const minutes = s.billable_minutes ?? null;
    const a = minutes != null ? shiftAmounts(n(s.rate_kobo), minutes, s.pay_type, s.eng_days, feesOf(s)) : null;
    return {
      id: s.id, country: s.country, day: s.day_index + 1, days: days.length, status: s.status, scheduledStart: s.scheduled_start,
      clockInAt: s.clock_in_at, clockOutAt: s.clock_out_at, clockInProof: s.clock_in_proof, billableMinutes: minutes, maxMinutes: Math.round(n(s.hours_per_day) * 60),
      autoApproveAt: s.auto_approve_at, approvedAt: s.approved_at, approvedBy: s.approved_by,
      cancelledAt: s.cancelled_at ?? null, cancelledBy: s.cancelled_by ?? null, cancelReason: s.cancel_reason ?? null,
      lastSeen: s.last_lat != null ? { lat: s.last_lat, lng: s.last_lng, at: s.last_seen_at } : null,
      safetyCheckAt: s.safety_check_at ?? null, safetyOkAt: s.safety_ok_at ?? null,
      workLog: s.work_log ?? null, workLinks: s.work_links ?? [],
      payment: { method: s.payment_method ?? "wallet", hirerPaidAt: s.hirer_paid_at ?? null, workerReceivedAt: s.worker_received_at ?? null, problemAt: s.pay_problem_at ?? null, problemNote: s.pay_problem_note ?? null, problemUpheld: s.pay_problem_upheld ?? null },
      rateKobo: n(s.rate_kobo), payType: s.pay_type ?? "hourly", amounts: a,
      job: { id: s.job_id, title: s.title, area: s.area, city: s.city, workMode: s.work_mode ?? "onsite" },
      engagement: { id: s.eng_id, status: s.eng_status },
      worker: person(s.worker_id, s.worker_name, s.worker_phone), hirer: person(s.hirer_id, s.hirer_name, s.hirer_phone),
      otherDays: days.map((d) => ({ id: d.id, day: d.day_index + 1, status: d.status, scheduledStart: d.scheduled_start, current: d.id === id })),
      safety: safety.map((e) => ({ id: e.id, kind: e.kind, status: e.status, note: e.note, createdAt: e.created_at, by: e.name })),
      handshakes: handshakes.map((h) => ({ status: h.status, at: h.created_at, closedAt: h.closed_at })),
      decision: decision ? { outcome: decision.outcome, minutes: decision.billable_minutes, note: decision.note, at: decision.created_at, by: decision.admin_name } : null,
      ledger: await entriesFor(db, [{ type: "shift", ids: [id] }]),
      history: await historyFor(db, [id]),
    };
  });

  // ---------------------------------------------------------------- One payout
  app.get("/v1/admin/withdrawals/:id", { preHandler: requireAdmin }, async (req) => {
    const id = uuid((req.params as any).id, "Payout");
    const w = await db.one(`SELECT w.*, u.name, u.phone, u.kyc_level FROM withdrawals w JOIN users u ON u.id=w.user_id WHERE w.id=$1`, [id]);
    if (!w) throw notFound("Payout");
    const recent = await db.query(
      `SELECT id, amount_kobo, status, created_at FROM withdrawals WHERE user_id=$1 AND id <> $2 ORDER BY created_at DESC LIMIT 5`, [w.user_id, id]);
    return {
      id: w.id, amountKobo: n(w.amount_kobo), status: w.status, failureReason: w.failure_reason, createdAt: w.created_at, updatedAt: w.updated_at,
      country: w.country, bank: { method: w.method, name: w.bank_name, code: w.bank_code ?? null, accountNo: w.account_no, accountName: w.account_name },
      provider: w.provider ?? null, reference: w.reference ?? null, providerRef: w.provider_ref ?? null,
      user: { id: w.user_id, name: w.name, phone: w.phone, kycLevel: w.kyc_level },
      walletKobo: await balance(db, "user", w.user_id, "available"),
      recent: recent.map((r) => ({ id: r.id, amountKobo: n(r.amount_kobo), status: r.status, createdAt: r.created_at })),
      ledger: await entriesFor(db, [{ type: "withdrawal", ids: [id] }]),
      history: await historyFor(db, [id]),
    };
  });

  // ---------------------------------------------------------------- One ledger entry
  app.get("/v1/admin/ledger/:id", { preHandler: requireAdmin }, async (req) => {
    const id = uuid((req.params as any).id, "Ledger entry");
    const je = await db.one(`SELECT * FROM journal_entries WHERE id=$1`, [id]);
    if (!je) throw notFound("Ledger entry");
    const postings = await db.query(
      `SELECT p.id, p.amount_kobo, a.owner_type, a.owner_id, a.kind, a.currency, u.name AS user_name
         FROM postings p JOIN ledger_accounts a ON a.id=p.account_id
         LEFT JOIN users u ON a.owner_type='user' AND u.id::text=a.owner_id
        WHERE p.entry_id=$1 ORDER BY p.amount_kobo, p.id`, [id]);
    // A booking (engagement) has no page of its own: open the job it belongs to.
    const engIds = [...new Set([je.ref_type === "engagement" ? je.ref_id : null, ...postings.filter((p) => p.owner_type === "engagement").map((p) => p.owner_id)].filter(Boolean))];
    const engJob = new Map<string, string>(engIds.length
      ? (await db.query(`SELECT id::text AS id, job_id FROM engagements WHERE id::text = ANY($1::text[])`, [engIds])).map((r) => [r.id, r.job_id])
      : []);
    return {
      refJobId: je.ref_type === "engagement" ? engJob.get(je.ref_id) ?? null : null,
      id: je.id, kind: je.kind, memo: je.memo, refType: je.ref_type, refId: je.ref_id, at: je.created_at, key: je.idempotency_key,
      currency: postings[0]?.currency ?? "NGN", country: COUNTRIES.find((c) => c.currency === postings[0]?.currency)?.code ?? HOME,
      totalKobo: postings.filter((p) => n(p.amount_kobo) > 0).reduce((t, p) => t + n(p.amount_kobo), 0),
      balanced: postings.reduce((t, p) => t + n(p.amount_kobo), 0) === 0,
      postings: postings.map((p) => ({ id: Number(p.id), amountKobo: n(p.amount_kobo), ownerType: p.owner_type, ownerId: p.owner_id, kind: p.kind, ownerName: p.user_name ?? null, jobId: p.owner_type === "engagement" ? engJob.get(p.owner_id) ?? null : null })),
    };
  });

  // ---------------------------------------------------------------- A user's ledger (their wallet entries)
  app.get("/v1/admin/users/:id/ledger", { preHandler: requireAdmin }, async (req) => {
    const id = uuid((req.params as any).id, "User");
    const rows = await db.query(
      `SELECT je.id, je.kind, je.memo, je.ref_type, je.ref_id, je.created_at, sum(p.amount_kobo)::bigint AS mine
         FROM journal_entries je JOIN postings p ON p.entry_id=je.id JOIN ledger_accounts a ON a.id=p.account_id
        WHERE a.owner_type='user' AND a.owner_id=$1
        GROUP BY je.id ORDER BY je.created_at DESC LIMIT 30`, [id]);
    return rows.map((e) => ({ id: e.id, kind: e.kind, memo: e.memo, refType: e.ref_type, refId: e.ref_id, at: e.created_at, amountKobo: n(e.mine) }));
  });

  // ---------------------------------------------------------------- One safety event
  app.get("/v1/admin/safety-events/:id", { preHandler: requireAdmin }, async (req) => {
    const id = uuid((req.params as any).id, "Safety event");
    const s = await db.one(
      `SELECT s.*, u.name, u.phone, a.name AS handler,
              sh.id AS shift_id2, sh.day_index, sh.status AS shift_status, sh.last_lat, sh.last_lng, sh.last_seen_at,
              j.id AS job_id, j.title, j.area, j.city, e.worker_id, e.hirer_id, w.name AS worker_name, w.phone AS worker_phone, h.name AS hirer_name, h.phone AS hirer_phone
         FROM safety_events s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN users a ON a.id=s.handled_by
         LEFT JOIN shifts sh ON sh.id=s.shift_id LEFT JOIN engagements e ON e.id=sh.engagement_id LEFT JOIN jobs j ON j.id=e.job_id
         LEFT JOIN users w ON w.id=e.worker_id LEFT JOIN users h ON h.id=e.hirer_id
        WHERE s.id=$1`, [id]);
    if (!s) throw notFound("Safety event");
    const earlier = s.user_id ? await db.query(
      `SELECT id, kind, status, created_at FROM safety_events WHERE user_id=$1 AND id <> $2 ORDER BY created_at DESC LIMIT 5`, [s.user_id, id]) : [];
    return {
      id: s.id, kind: s.kind, status: s.status, note: s.note, createdAt: s.created_at, lat: s.lat, lng: s.lng,
      handledBy: s.handler, handledAt: s.handled_at, resolution: s.resolution,
      user: person(s.user_id, s.name, s.phone),
      visit: s.shift_id2 ? {
        id: s.shift_id2, day: s.day_index + 1, status: s.shift_status, job: { id: s.job_id, title: s.title, area: s.area, city: s.city },
        worker: person(s.worker_id, s.worker_name, s.worker_phone), hirer: person(s.hirer_id, s.hirer_name, s.hirer_phone),
        lastSeen: s.last_lat != null ? { lat: s.last_lat, lng: s.last_lng, at: s.last_seen_at } : null,
      } : null,
      earlier: earlier.map((e) => ({ id: e.id, kind: e.kind, status: e.status, createdAt: e.created_at })),
      history: await historyFor(db, [id]),
    };
  });
}
