import type { FastifyInstance } from "fastify";
import { rulesFor } from "../lib/rules.js";
import { notifyRetakesOpen, releaseCentreShares } from "./assessments.js";
import { openComplaintReviews } from "./integrity.js";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { feesOf, JOB_FEES, type Fees } from "../lib/fees.js";
import { money } from "../lib/money.js";
import { timeZoneOf } from "../lib/countries.js";
import { ApiError, bad, bps, conflict, forbidden, haversineM, notFound, randomDigits, rotatingCode, verifyRotatingCode } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { hasAfterProof } from "./media.js";
import { assure } from "./liveness/policy.js";
import { engEscrow, platform, post, userAvail, balance, userDebt } from "./ledger.js";
import { textUser } from "./outreach.js";
import { closeReschedule, expireReschedules } from "./reschedule.js";
import { collectDebt, directSplit, isDirect, markDebt } from "./cash.js";
import { CHECKIN_AFTER_MIN, CHECKIN_ESCALATE_MIN, NO_SHOW_AUTO_HOURS, NO_SHOW_REPORT_MIN, notifyContacts } from "./safety.js";
import { avatarUrl } from "./avatars.js";
import { requirePin } from "./pin.js";
import { notify } from "./notify.js";
import { kickSafetyPager, URGENT_SAFETY } from "./safety-oncall.js";

/** Tells the worker a day's pay reached their wallet (not for cash/transfer days: they were paid in hand). */
async function paidNotice(db: Db, r: any) {
  if (!r?.amounts || r.direct || !r.worker_id) return;
  await notify(db, r.worker_id, {
    kind: "payment", ref: `paid:${r.id}`, critical: true, outside: "prefs",
    title: `${money(r.country === "NG" ? Math.round(r.amounts.workerNet / 100) * 100 : r.amounts.workerNet, r.country)} is in your wallet`,
    body: `For day ${r.day_index + 1} of "${r.title}". Withdraw it any time.`, link: "/wallet",
  });
}

export async function loadShift(q: Q, shiftId: string, lock = false) {
  const s = await q.one(
    `SELECT s.*, e.worker_id, e.hirer_id, e.rate_kobo, e.hours_per_day, e.pay_type, e.days AS eng_days, e.qr_secret, e.job_id, e.status AS eng_status,
            j.lat, j.lng, j.payment_rule, j.auto_hours, j.title, j.payment_method, j.work_mode, j.proof_required, j.country, c.high_safety, ${JOB_FEES}
       FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id JOIN categories c ON c.slug=j.category
      WHERE s.id=$1 ${lock ? "FOR UPDATE OF s" : ""}`,
    [shiftId],
  );
  if (!s) throw notFound("Shift");
  return s;
}

/** Billable minutes: worked time capped at agreed hours/day, rounded to the nearest 15 minutes. */
export function billableMinutes(clockIn: Date, clockOut: Date, hoursPerDay: number, roundTo = 15): number {
  const worked = Math.max(0, (clockOut.getTime() - clockIn.getTime()) / 60_000);
  const capped = Math.min(worked, hoursPerDay * 60);
  return Math.round(capped / roundTo) * roundTo;
}

/** A fixed-price job pays the same share each day: the price split over the days (per worker). */
export const perShiftKobo = (priceKobo: number, days: number) => Math.round(priceKobo / Math.max(1, days));

/**
 * What one shift pays. Hourly: rate × billable minutes. Fixed price: the day's share of the price, whatever the hours
 * (the hirer can still dispute a shift). Pass payType/days from the engagement.
 */
export function shiftAmounts(rateKobo: number, minutes: number, payType: string = "hourly", days = 1, fees: Fees = feesOf()) {
  const gross = payType === "fixed" ? perShiftKobo(rateKobo, Number(days)) : Math.round((rateKobo * minutes) / 60);
  const employerFee = bps(gross, fees.employerBps);
  const workerFee = bps(gross, fees.workerBps);
  return { gross, employerFee, workerFee, workerNet: gross - workerFee, releaseTotal: gross + employerFee };
}

/** Release a shift's pay from engagement escrow. Idempotent. Completes the engagement and refunds leftovers when done. */
export async function releaseShift(q: Q, shiftId: string, approvedBy: string) {
  const s = await loadShift(q, shiftId, true);
  if (s.status === "approved") return s;
  if (s.status !== "awaiting_approval") throw conflict("not_awaiting_approval", "This shift is not waiting for approval");
  const a = shiftAmounts(Number(s.rate_kobo), s.billable_minutes ?? 0, s.pay_type, s.eng_days, feesOf(s));
  if (isDirect(s.payment_method)) {
    // Cash/transfer: the money changed hands outside Hourpay. Book the commission: the hirer's prepaid 10% leaves
    // escrow, and the worker owes their 5% (settled by transfer to their Hourpay account).
    const d = directSplit(a);
    await post(q, {
      kind: "direct_settlement", idempotencyKey: `direct:${s.id}`, refType: "shift", refId: s.id,
      memo: `${s.title} · day ${s.day_index + 1} · paid by ${s.payment_method}`,
      lines: [
        { account: engEscrow(s.engagement_id), amountKobo: -d.prepaidFeeKobo },
        { account: userDebt(s.worker_id), amountKobo: -d.workerOwesKobo },
        { account: platform("fee_revenue"), amountKobo: d.prepaidFeeKobo + d.workerOwesKobo },
      ],
    });
    if (d.workerOwesKobo > 0) await markDebt(q, s.worker_id);
    await collectDebt(q, s.worker_id, `collect:shift:${s.id}`); // from any wallet money they already have
    await q.query(`UPDATE shifts SET status='approved', approved_at=now(), approved_by=$2, worker_received_at = COALESCE(worker_received_at, now()) WHERE id=$1`, [s.id, approvedBy]);
    await maybeCompleteEngagement(q, s.engagement_id);
    return { ...s, status: "approved", amounts: a, direct: d };
  }
  await post(q, {
    kind: "shift_release", idempotencyKey: `release:${s.id}`, refType: "shift", refId: s.id,
    memo: `${s.title} · day ${s.day_index + 1}`,
    lines: [
      { account: engEscrow(s.engagement_id), amountKobo: -a.releaseTotal },
      { account: userAvail(s.worker_id), amountKobo: a.workerNet },
      { account: platform("fee_revenue"), amountKobo: a.employerFee + a.workerFee },
    ],
  });
  await collectDebt(q, s.worker_id, `collect:shift:${s.id}`); // commission still owed from cash/transfer jobs
  await q.query(`UPDATE shifts SET status='approved', approved_at=now(), approved_by=$2 WHERE id=$1`, [s.id, approvedBy]);
  await maybeCompleteEngagement(q, s.engagement_id);
  return { ...s, status: "approved", amounts: a };
}

export async function maybeCompleteEngagement(q: Q, engagementId: string) {
  const open = await q.one(
    `SELECT count(*)::int AS n FROM shifts WHERE engagement_id=$1 AND status IN ('scheduled','arrived','in_progress','awaiting_approval','disputed')`,
    [engagementId],
  );
  if (open.n > 0) return;
  const e = await q.one(`SELECT * FROM engagements WHERE id=$1 FOR UPDATE`, [engagementId]);
  if (e.status === "completed") return;
  const left = await balance(q, "engagement", engagementId, "escrow");
  if (left > 0) {
    await post(q, {
      kind: "escrow_refund", idempotencyKey: `refund:eng:${engagementId}`, refType: "engagement", refId: engagementId,
      memo: "Unused escrow returned",
      lines: [{ account: engEscrow(engagementId), amountKobo: -left }, { account: userAvail(e.hirer_id), amountKobo: left }],
    });
  }
  await q.query(`UPDATE engagements SET status='completed' WHERE id=$1`, [engagementId]);
}

async function safetyEvent(q: Q, e: { userId?: string; kind: string; shiftId?: string; lat?: number; lng?: number; note?: string }) {
  await q.query(`INSERT INTO safety_events (user_id, kind, shift_id, lat, lng, note) VALUES ($1,$2,$3,$4,$5,$6)`, [
    e.userId ?? null, e.kind, e.shiftId ?? null, e.lat ?? null, e.lng ?? null, e.note ?? null,
  ]);
  // Urgent kinds page the 24/7 Safety on-call (modules/safety-oncall.ts). Safety contacts are texted by notifyContacts().
  console.warn(`[safety] ${e.kind} user=${e.userId ?? "-"} shift=${e.shiftId ?? "-"} ${e.note ?? ""}`);
  if (URGENT_SAFETY.includes(e.kind)) kickSafetyPager();
}

export function workRoutes(app: FastifyInstance, db: Db) {
  // Dev/demo only (used by scripts/seed-active.ts): move a shift's start (and clock-in) earlier, so a seeded shift can
  // already be a couple of hours in, or late enough to report a no-show.
  app.post("/v1/dev/shifts/:id/shift-time", { preHandler: requireUser }, async (req) => {
    if (config.isProd) throw forbidden("Not available");
    const { minutesEarlier } = z.object({ minutesEarlier: z.number().int().min(1).max(24 * 60) }).parse(req.body);
    const s = await loadShift(db, (req.params as any).id);
    if (s.worker_id !== req.user!.id && s.hirer_id !== req.user!.id) throw forbidden();
    await db.query(
      `UPDATE shifts SET scheduled_start = scheduled_start - make_interval(mins => $2),
              clock_in_at = clock_in_at - make_interval(mins => $2) WHERE id=$1`,
      [s.id, minutesEarlier],
    );
    return { ok: true };
  });

  // Worker arrives: geofence + (liveness or hirer QR) → either straight to work or a Door Handshake.
  app.post("/v1/shifts/:id/arrive", { preHandler: requireUser }, async (req) => {
    const b = z.object({ lat: z.number().optional(), lng: z.number().optional(), accuracyM: z.number().min(0).max(5000).default(30), qrCode: z.string().regex(/^\d{6}$/).optional() }).parse(req.body ?? {});
    const u = req.user!;
    const s = await loadShift(db, (req.params as any).id);
    if (s.worker_id !== u.id) throw forbidden();
    if (s.status !== "scheduled") throw conflict("bad_state", `Shift is ${s.status}`);
    const opensAt = new Date(new Date(s.scheduled_start).getTime() - config.clockInEarlyMin * 60_000);
    if (Date.now() < opensAt.getTime()) {
      const t = opensAt.toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: timeZoneOf(s.country) });
      throw conflict("too_early", `This day hasn't started yet. You can clock in from ${t}`, { opensAt: opensAt.toISOString() });
    }
    if (s.work_mode === "remote") {
      // Online work: no place to be, so no geofence, door handshake, face check or safety contacts. The hirer is told
      // the worker has started; the work log at clock-out is what they approve.
      await closeReschedule(db, s.id);
      await db.query(`UPDATE shifts SET status='in_progress', clock_in_at=now(), clock_in_proof='remote' WHERE id=$1`, [s.id]);
      await notify(db, s.hirer_id, { kind: "booked", ref: `remote_start:${s.id}`, title: `Work has started on "${s.title}"`, body: "Your worker clocked in online. You'll see their work log when they clock out.", link: "/work" });
      return { status: "in_progress", proof: "remote", contactsNotified: 0 };
    }
    if (b.lat === undefined || b.lng === undefined) throw bad("Turn on location to clock in at the job");
    const { lat, lng } = b as { lat: number; lng: number };
    const dist = haversineM(lat, lng, s.lat, s.lng);
    if (dist > rulesFor(s.country).geofenceM + Math.min(b.accuracyM, 50)) {
      throw new ApiError(422, "outside_geofence", `You're about ${Math.round(dist)} m from the job. Move closer to clock in`, { distanceM: Math.round(dist) });
    }
    const prior = await db.one(
      `SELECT count(*)::int AS n FROM shifts s JOIN engagements e ON e.id=s.engagement_id
        WHERE e.worker_id=$1 AND e.hirer_id=$2 AND s.clock_in_at IS NOT NULL`,
      [u.id, s.hirer_id],
    );
    const firstWithHirer = prior.n === 0;
    const highSafety = !!s.high_safety;
    const qrOk = b.qrCode ? verifyRotatingCode(s.qr_secret, b.qrCode) : false;
    if (b.qrCode && !qrOk) throw bad("That code has expired. Ask the hirer to show the current code");

    // High-safety categories and first shifts with a new hirer always need a face check; otherwise face OR QR.
    if (highSafety || firstWithHirer || !qrOk) {
      try {
        await assure(db, u, "clock_in", { highSafety: true, firstWithHirer });
      } catch (e) {
        if (e instanceof ApiError && e.status === 428 && !highSafety && !firstWithHirer) e.extra.alternatives = ["hirer_qr"];
        throw e;
      }
    }
    const proof = highSafety || firstWithHirer || !qrOk ? "liveness" : "qr";
    const worker = await db.one(`SELECT extra_safety FROM users WHERE id=$1`, [u.id]);
    const needsHandshake = highSafety || firstWithHirer || worker.extra_safety;

    await closeReschedule(db, s.id); // they've turned up: an open request to move the day no longer applies
    return db.tx(async (q) => {
      if (!needsHandshake) {
        await q.query(`UPDATE shifts SET status='in_progress', clock_in_at=now(), clock_in_proof=$2, last_lat=$3, last_lng=$4, last_seen_at=now() WHERE id=$1`, [s.id, proof, lat, lng]);
        const n = await notifyContacts(q, u.id, "started", { shiftId: s.id });
        return { status: "in_progress", proof, contactsNotified: n.notified };
      }
      const check = await q.one(
        `SELECT id FROM liveness_checks WHERE user_id=$1 AND result='pass' ORDER BY decided_at DESC LIMIT 1`, [u.id],
      );
      const hs = await q.one(
        `INSERT INTO handshakes (shift_id, worker_check_id, code, expires_at) VALUES ($1,$2,$3, now() + interval '10 minutes') RETURNING *`,
        [s.id, check?.id ?? null, randomDigits(4)],
      );
      await q.query(`UPDATE shifts SET status='arrived', clock_in_proof=$2, last_lat=$3, last_lng=$4, last_seen_at=now() WHERE id=$1`, [s.id, proof, lat, lng]);
      const hirer = await q.one(`SELECT phone FROM users WHERE id=$1`, [s.hirer_id]);
      await textUser(q, hirer.phone, `Hourpay: your worker for "${s.title}" has arrived. Open the app to confirm it's them before letting them in.`);
      return { status: "arrived", handshake: { id: hs.id, expiresAt: hs.expires_at } };
    });
  });

  app.get("/v1/handshakes/:id", { preHandler: requireUser }, async (req) => {
    const h = await db.one(
      `SELECT h.*, e.worker_id, e.hirer_id, j.title, j.area, w.name AS worker_name, w.kyc_level AS worker_kyc, w.avatar_at AS worker_avatar_at, hi.name AS hirer_name, hi.avatar_at AS hirer_avatar_at,
              wc.decided_at AS worker_checked_at, wc.match_score AS worker_match, hc.decided_at AS hirer_checked_at
         FROM handshakes h JOIN shifts s ON s.id=h.shift_id JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id
         JOIN users w ON w.id=e.worker_id JOIN users hi ON hi.id=e.hirer_id
         LEFT JOIN liveness_checks wc ON wc.id=h.worker_check_id LEFT JOIN liveness_checks hc ON hc.id=h.hirer_check_id
        WHERE h.id=$1`,
      [(req.params as any).id],
    );
    if (!h) throw notFound("Handshake");
    const role = h.worker_id === req.user!.id ? "worker" : h.hirer_id === req.user!.id ? "hirer" : null;
    if (!role) throw forbidden();
    const contacts = role === "worker" ? await db.query(`SELECT name, relation FROM safety_contacts WHERE user_id=$1 ORDER BY created_at`, [req.user!.id]) : [];
    return {
      id: h.id, shiftId: h.shift_id, role, status: h.status, expiresAt: h.expires_at,
      // The worker says this code at the door; the hirer checks it against their screen. Hidden once it's no longer useful.
      code: ["waiting_hirer", "verified"].includes(h.status) ? h.code : null,
      job: { title: h.title, area: h.area },
      contacts: contacts.map((c: any) => ({ name: c.name, relation: c.relation })),
      worker: { name: h.worker_name ?? "Worker", avatarUrl: avatarUrl(h.worker_id, h.worker_avatar_at), kycLevel: h.worker_kyc, faceCheckedAt: h.worker_checked_at, matchScore: h.worker_match ? Number(h.worker_match) : null },
      hirer: { name: h.hirer_name ?? "Hirer", avatarUrl: avatarUrl(h.hirer_id, h.hirer_avatar_at), faceCheckedAt: h.hirer_checked_at },
    };
  });

  // Hirer confirms the person at the door is the worker shown, after their own fresh face check.
  app.post("/v1/handshakes/:id/confirm", { preHandler: requireUser }, async (req) => {
    const u = req.user!;
    const h = await db.one(`SELECT h.*, e.hirer_id, e.worker_id FROM handshakes h JOIN shifts s ON s.id=h.shift_id JOIN engagements e ON e.id=s.engagement_id WHERE h.id=$1`, [(req.params as any).id]);
    if (!h) throw notFound("Handshake");
    if (h.hirer_id !== u.id) throw forbidden();
    if (h.status !== "waiting_hirer") throw conflict("bad_state", `Handshake is ${h.status}`);
    if (new Date(h.expires_at) < new Date()) throw conflict("handshake_expired", "This handshake has timed out");
    await assure(db, u, "handshake_hirer");
    const hc = await db.one(`SELECT id FROM liveness_checks WHERE user_id=$1 AND result='pass' ORDER BY decided_at DESC LIMIT 1`, [u.id]);
    await db.tx(async (q) => {
      await q.query(`UPDATE handshakes SET status='verified', hirer_check_id=$2, closed_at=now() WHERE id=$1`, [h.id, hc.id]);
      await q.query(`UPDATE shifts SET status='in_progress', clock_in_at=now() WHERE id=$1`, [h.shift_id]);
      await q.query(`UPDATE engagements SET status='in_progress' WHERE id=(SELECT engagement_id FROM shifts WHERE id=$1)`, [h.shift_id]);
      await notifyContacts(q, h.worker_id, "started", { shiftId: h.shift_id });
    });
    return { status: "verified", code: h.code };
  });

  app.post("/v1/handshakes/:id/reject", { preHandler: requireUser }, async (req) => {
    const u = req.user!;
    const { reason } = z.object({ reason: z.string().max(300).default("Not the person shown") }).parse(req.body ?? {});
    const h = await db.one(`SELECT h.*, e.hirer_id, e.worker_id FROM handshakes h JOIN shifts s ON s.id=h.shift_id JOIN engagements e ON e.id=s.engagement_id WHERE h.id=$1`, [(req.params as any).id]);
    if (!h) throw notFound("Handshake");
    if (h.hirer_id !== u.id) throw forbidden();
    if (h.status !== "waiting_hirer") throw conflict("bad_state", `Handshake is ${h.status}`);
    await db.tx(async (q) => {
      await q.query(`UPDATE handshakes SET status='mismatch', closed_at=now() WHERE id=$1`, [h.id]);
      await q.query(`UPDATE shifts SET status='handshake_failed' WHERE id=$1`, [h.shift_id]);
      await safetyEvent(q, { userId: h.worker_id, kind: "handshake_mismatch", shiftId: h.shift_id, note: reason });
    });
    return { status: "mismatch", guidance: "Do not admit this person. Our Safety team has been alerted." };
  });

  // Always available, never needs a face check or payment approval.
  app.post("/v1/shifts/:id/leave-safely", { preHandler: requireUser }, async (req) => {
    const b = z.object({ lat: z.number().optional(), lng: z.number().optional(), note: z.string().max(300).optional() }).parse(req.body ?? {});
    const s = await loadShift(db, (req.params as any).id);
    if (s.worker_id !== req.user!.id) throw forbidden();
    await db.tx(async (q) => {
      if (["scheduled", "arrived", "in_progress"].includes(s.status)) {
        await q.query(`UPDATE shifts SET status='left_safely', clock_out_at = CASE WHEN clock_in_at IS NOT NULL THEN now() END WHERE id=$1`, [s.id]);
      }
      await q.query(`UPDATE handshakes SET status='left_safely', closed_at=now() WHERE shift_id=$1 AND status='waiting_hirer'`, [s.id]);
      await safetyEvent(q, { userId: req.user!.id, kind: "leave_safely", shiftId: s.id, lat: b.lat, lng: b.lng, note: b.note });
      await maybeCompleteEngagement(q, s.engagement_id);
      await notifyContacts(q, req.user!.id, "left_safely", { shiftId: s.id, lat: b.lat, lng: b.lng });
    });
    return { status: "left_safely", message: "You're out. There's no penalty. Our Safety team will check in with you." };
  });

  app.post("/v1/shifts/:id/clock-out", { preHandler: requireUser }, async (req) => {
    const b = z.object({
      lat: z.number().optional(), lng: z.number().optional(), devWorkedMinutes: z.number().int().min(0).max(1440).optional(),
      // Remote work: what was done today, and links to it (a shared doc, a design file, a pull request).
      workLog: z.string().trim().max(2000).optional(),
      workLinks: z.array(z.string().trim().url().max(500).refine((x) => /^https:\/\//.test(x), "Links must start with https://")).max(10).default([]),
    }).parse(req.body ?? {});
    const s = await loadShift(db, (req.params as any).id);
    if (s.worker_id !== req.user!.id) throw forbidden();
    if (s.status !== "in_progress") throw conflict("bad_state", `Shift is ${s.status}`);
    const remote = s.work_mode === "remote";
    if (remote && (b.workLog ?? "").length < 20) throw bad("Say what you did today in at least 20 characters, so the hirer can approve it");
    if (!remote && (b.lat === undefined || b.lng === undefined)) throw bad("Turn on location to clock out");
    if (s.proof_required && !remote && !(await hasAfterProof(db, s.id, s.worker_id))) {
      throw new ApiError(400, "proof_required", "This hirer asked for proof. Add at least one after photo or video of the finished work, then clock out");
    }
    if (remote) await db.query(`UPDATE shifts SET work_log=$2, work_links=$3 WHERE id=$1`, [s.id, b.workLog, b.workLinks]);
    const now = new Date();
    // Dev/demo only: simulate a worked duration so the payment flow can be tried without waiting hours.
    const clockIn = b.devWorkedMinutes !== undefined && !config.isProd ? new Date(now.getTime() - b.devWorkedMinutes * 60_000) : new Date(s.clock_in_at);
    const minutes = billableMinutes(clockIn, now, Number(s.hours_per_day));
    const autoAt = s.payment_rule === "auto" && !isDirect(s.payment_method) ? new Date(now.getTime() + s.auto_hours * 3_600_000) : null;
    await db.query(
      `UPDATE shifts SET status='awaiting_approval', clock_out_at=now(), billable_minutes=$2, auto_approve_at=$3, safety_ok_at = CASE WHEN safety_check_at IS NOT NULL THEN now() END WHERE id=$1`,
      [s.id, minutes, autoAt],
    );
    if (remote) await notify(db, s.hirer_id, { kind: "booked", ref: `remote_done:${s.id}`, title: `Work to check on "${s.title}"`, body: "Your worker clocked out and sent a work log. Approve it or raise a problem in Work.", link: "/work" });
    else await notifyContacts(db, s.worker_id, "finished", { shiftId: s.id });
    const amounts = shiftAmounts(Number(s.rate_kobo), minutes, s.pay_type, s.eng_days, feesOf(s));
    return { status: "awaiting_approval", billableMinutes: minutes, autoApproveAt: autoAt, amounts, paymentMethod: s.payment_method, due: isDirect(s.payment_method) ? directSplit(amounts) : null };
  });

  // Hirer approval. Large releases are protected by the hirer's Large Transaction Shield.
  app.post("/v1/shifts/:id/approve", { preHandler: requireUser }, async (req) => {
    const u = req.user!;
    const s = await loadShift(db, (req.params as any).id);
    if (s.hirer_id !== u.id) throw forbidden();
    if (isDirect(s.payment_method)) throw conflict("use_paid", `This day is paid by ${s.payment_method}. Pay the worker, then tap "I've paid"`);
    const amount = shiftAmounts(Number(s.rate_kobo), s.billable_minutes ?? 0, s.pay_type, s.eng_days, feesOf(s)).releaseTotal;
    const hirer = await db.one(`SELECT shield_kobo FROM users WHERE id=$1`, [u.id]);
    await assure(db, u, "release", { amountKobo: amount, shieldKobo: Number(hirer.shield_kobo) });
    await requirePin(db, req);
    const r = await db.tx((q) => releaseShift(q, s.id, `hirer:${u.id}`));
    await paidNotice(db, r);
    return { status: r.status, amounts: (r as any).amounts };
  });

  app.post("/v1/shifts/:id/dispute", { preHandler: requireUser }, async (req) => {
    const { reason } = z.object({ reason: z.string().trim().min(5).max(500) }).parse(req.body);
    const s = await loadShift(db, (req.params as any).id);
    if (s.hirer_id !== req.user!.id && s.worker_id !== req.user!.id) throw forbidden();
    if (s.status !== "awaiting_approval") throw conflict("bad_state", "Only shifts awaiting approval can be disputed");
    await db.query(`UPDATE shifts SET status='disputed', auto_approve_at=NULL WHERE id=$1`, [s.id]);
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'shift.dispute',$2,$3)`, [req.user!.id, s.id, JSON.stringify({ reason })]);
    return { status: "disputed", message: "Payment for this shift is on hold. Support will contact both of you within 4 hours." };
  });

  // Hirer's rotating on-site code (shown as QR/number) for face-free clock-in on repeat, non-high-safety jobs.
  app.get("/v1/engagements/:id/qr", { preHandler: requireUser }, async (req) => {
    const e = await db.one(`SELECT hirer_id, qr_secret FROM engagements WHERE id=$1`, [(req.params as any).id]);
    if (!e) throw notFound("Engagement");
    if (e.hirer_id !== req.user!.id) throw forbidden();
    return { code: rotatingCode(e.qr_secret), expiresInSec: 30 - (Math.floor(Date.now() / 1000) % 30) };
  });

  // Either side can call off a shift that hasn't started. Unused money goes back to the hirer when the booking closes.
  app.post("/v1/shifts/:id/cancel", { preHandler: requireUser }, async (req) => {
    const { reason } = z.object({ reason: z.string().trim().min(5, "Say briefly why").max(300) }).parse(req.body);
    const u = req.user!;
    const s = await loadShift(db, (req.params as any).id);
    const by = s.worker_id === u.id ? "worker" : s.hirer_id === u.id ? "hirer" : null;
    if (!by) throw forbidden();
    if (s.status !== "scheduled") throw conflict("bad_state", "Only shifts that haven't started can be cancelled");
    const late = new Date(s.scheduled_start).getTime() - Date.now() < 12 * 3_600_000;
    await db.tx(async (q) => {
      await q.query(`UPDATE shifts SET status='cancelled', cancelled_by=$2, cancel_reason=$3, cancelled_at=now() WHERE id=$1`, [s.id, by, reason]);
      await closeReschedule(q, s.id);
      await maybeCompleteEngagement(q, s.engagement_id);
    });
    const other = await db.one(`SELECT phone FROM users WHERE id=$1`, [by === "worker" ? s.hirer_id : s.worker_id]);
    await textUser(db, other.phone, `Hourpay: day ${s.day_index + 1} of "${s.title}" was cancelled by the ${by}. Reason: ${reason}${by === "worker" ? ". The money for it stays yours." : ""}`);
    return { status: "cancelled", late, message: late && by === "worker" ? "Cancelled. Cancelling less than 12 hours before the start counts against your reliability." : "Cancelled." };
  });

  // Hirer: the worker never came. Allowed from 30 minutes after the start time; the money for the day is not paid.
  app.post("/v1/shifts/:id/no-show", { preHandler: requireUser }, async (req) => {
    const s = await loadShift(db, (req.params as any).id);
    if (s.hirer_id !== req.user!.id) throw forbidden();
    if (s.status !== "scheduled") throw conflict("bad_state", `Shift is ${s.status}`);
    if (Date.now() < new Date(s.scheduled_start).getTime() + NO_SHOW_REPORT_MIN * 60_000) throw conflict("too_early", `You can report a no-show from ${NO_SHOW_REPORT_MIN} minutes after the start time`);
    if (await db.one(`SELECT 1 FROM shift_reschedules WHERE shift_id=$1 AND status='pending'`, [s.id])) throw conflict("reschedule_pending", "There's an open request to move this day. Answer it first");
    await markNoShow(db, s.id, "hirer");
    return { status: "no_show" };
  });

  // Worker answers the "Are you safe?" check.
  app.post("/v1/shifts/:id/safe", { preHandler: requireUser }, async (req) => {
    const s = await loadShift(db, (req.params as any).id);
    if (s.worker_id !== req.user!.id) throw forbidden();
    await db.query(`UPDATE shifts SET safety_ok_at=now() WHERE id=$1`, [s.id]);
    if (s.escalated_at) await safetyEvent(db, { userId: s.worker_id, kind: "checkin_answered", shiftId: s.id, note: "Worker says they're safe" });
    return { ok: true };
  });

  // SOS: the app has ALREADY opened the dialer on 112. This records it and alerts the Safety team. Never gated.
  app.post("/v1/sos", { preHandler: requireUser }, async (req) => {
    const b = z.object({ lat: z.number().optional(), lng: z.number().optional(), shiftId: z.string().uuid().optional(), pressedAt: z.string().datetime().optional() }).parse(req.body ?? {});
    // pressedAt: the phone was offline when SOS was held; it queued the alert and sent it on reconnecting.
    const late = b.pressedAt && Date.now() - new Date(b.pressedAt).getTime() > 60_000 ? `Sent late: pressed at ${new Date(b.pressedAt).toISOString()} while offline` : undefined;
    await safetyEvent(db, { userId: req.user!.id, kind: "sos", shiftId: b.shiftId, lat: b.lat, lng: b.lng, note: late });
    const n = await notifyContacts(db, req.user!.id, "sos", { shiftId: b.shiftId, lat: b.lat, lng: b.lng });
    return { received: true, contactsNotified: n.notified, dial: "112", message: "Safety team alerted. Stay on the line with 112 if you can." };
  });
}

/** Background timers: auto-approve due shifts, time out unanswered handshakes, expire offers. */
async function markNoShow(db: Db, shiftId: string, by: "hirer" | "system") {
  const s = await db.tx(async (q) => {
    const s = await q.one(`UPDATE shifts SET status='no_show' WHERE id=$1 AND status='scheduled' RETURNING engagement_id, day_index`, [shiftId]);
    if (s) await maybeCompleteEngagement(q, s.engagement_id);
    return s;
  });
  if (!s) return;
  const p = await db.one(
    `SELECT j.title, w.phone AS wp, h.phone AS hp FROM engagements e JOIN jobs j ON j.id=e.job_id JOIN users w ON w.id=e.worker_id JOIN users h ON h.id=e.hirer_id WHERE e.id=$1`,
    [s.engagement_id],
  );
  await textUser(db, p.wp, `Hourpay: you didn't clock in for day ${s.day_index + 1} of "${p.title}", so it's marked as a no-show and won't be paid. If this is wrong, contact support.`);
  await textUser(db, p.hp, by === "system" ? `Hourpay: your worker didn't clock in for day ${s.day_index + 1} of "${p.title}". It's closed as a no-show and you won't be charged for it.` : `Hourpay: no-show recorded for day ${s.day_index + 1} of "${p.title}". You won't be charged for it.`);
}

export async function runSweeps(db: Db) {
  const due = await db.query(`SELECT id FROM shifts WHERE status='awaiting_approval' AND auto_approve_at IS NOT NULL AND auto_approve_at <= now() LIMIT 100`);
  for (const s of due) {
    try {
      await paidNotice(db, await db.tx((q) => releaseShift(q, s.id, "system:auto")));
    } catch (e) {
      console.error(`[sweep] auto-approve ${s.id} failed`, e);
    }
  }
  const timedOut = await db.query(
    `UPDATE handshakes SET status='timeout', closed_at=now() WHERE status='waiting_hirer' AND expires_at < now() RETURNING id, shift_id`,
  );
  for (const h of timedOut) {
    await db.query(`UPDATE shifts SET status='handshake_failed' WHERE id=$1 AND status='arrived'`, [h.shift_id]);
    await safetyEvent(db, { kind: "handshake_timeout", shiftId: h.shift_id, note: "Hirer did not confirm within 10 minutes" });
  }
  await db.query(`UPDATE offers SET status='expired' WHERE status='pending' AND expires_at < now()`);

  // No-shows: nobody clocked in hours after the start time.
  const rescheduleExpired = await expireReschedules(db);
  const missed = await db.query(
    `SELECT id FROM shifts s WHERE status='scheduled' AND scheduled_start < now() - make_interval(hours => $1)
        AND NOT EXISTS (SELECT 1 FROM shift_reschedules r WHERE r.shift_id=s.id AND r.status='pending') LIMIT 100`, [NO_SHOW_AUTO_HOURS]);
  for (const m of missed) await markNoShow(db, m.id, "system");

  // "Are you safe?": a shift still running 30 min after its agreed hours (then every hour after an answer).
  const ask = await db.query(
    `SELECT s.id, w.phone FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN users w ON w.id=e.worker_id JOIN jobs j ON j.id=e.job_id
      WHERE s.status='in_progress' AND j.work_mode <> 'remote' -- online work: nobody is in someone's home
        AND (s.safety_check_at IS NULL OR (s.safety_ok_at IS NOT NULL AND s.safety_ok_at >= s.safety_check_at))
        AND COALESCE(s.safety_ok_at + interval '60 minutes', s.clock_in_at + make_interval(mins => (e.hours_per_day * 60)::int + $1)) < now()
      LIMIT 100`,
    [CHECKIN_AFTER_MIN],
  );
  for (const a of ask) {
    await db.query(`UPDATE shifts SET safety_check_at=now() WHERE id=$1`, [a.id]);
    await textUser(db, a.phone, `Hourpay: you're past your agreed hours. Are you safe? Open Hourpay and tap "I'm safe", or clock out. If we don't hear back in ${CHECKIN_ESCALATE_MIN} minutes we'll alert your safety contacts.`, { urgent: true });
  }
  const silent = await db.query(
    `SELECT s.id, e.worker_id FROM shifts s JOIN engagements e ON e.id=s.engagement_id
      WHERE s.safety_check_at IS NOT NULL AND (s.safety_ok_at IS NULL OR s.safety_ok_at < s.safety_check_at)
        AND (s.escalated_at IS NULL OR s.escalated_at < s.safety_check_at)
        AND s.safety_check_at < now() - make_interval(mins => $1) AND s.status IN ('in_progress','awaiting_approval')
      LIMIT 100`,
    [CHECKIN_ESCALATE_MIN],
  );
  for (const x of silent) {
    await db.query(`UPDATE shifts SET escalated_at=now() WHERE id=$1`, [x.id]);
    await safetyEvent(db, { userId: x.worker_id, kind: "checkin_missed", shiftId: x.id, note: "No answer to the safety check" });
    await notifyContacts(db, x.worker_id, "no_response", { shiftId: x.id });
  }
  const centresPaid = await releaseCentreShares(db);
  await notifyRetakesOpen(db);
  await openComplaintReviews(db);
  return { autoApproved: due.length, handshakesTimedOut: timedOut.length, noShows: missed.length, safetyChecks: ask.length, escalated: silent.length, centresPaid, rescheduleExpired };
}


