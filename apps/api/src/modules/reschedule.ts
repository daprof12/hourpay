import type { FastifyInstance } from "fastify";
import { assertNoClash, jobBlocks } from "./availability.js";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { timeZoneOf } from "../lib/countries.js";
import { bad, conflict, forbidden, notFound } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { textUser } from "./outreach.js";

/**
 * Reschedule a day instead of cancelling it. Either side proposes a new start time with a reason; the other side
 * accepts (the day moves) or declines (the original time stands). Only one open request per day. A request that
 * isn't answered expires 30 minutes before the time it asks for, or after 48 hours.
 */
export const RESCHEDULE = {
  minLeadMin: 60,        // the new time must be at least this far ahead
  maxAheadDays: 30,
  maxPerShift: 3,        // after this many moves, cancel and rebook instead
  answerWithinHours: 48,
};

/** A time as the people on that visit read it: their country's clock. */
const local = (d: Date | string, country: string) =>
  new Date(d).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: timeZoneOf(country) });

const SHIFT = `SELECT s.*, e.worker_id, e.hirer_id, e.hours_per_day, j.title, j.country, w.phone AS worker_phone, h.phone AS hirer_phone
                 FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id
                 JOIN users w ON w.id=e.worker_id JOIN users h ON h.id=e.hirer_id`;

/** Pending requests (and the latest answered one) for these shifts, as each user should see them. */
export async function rescheduleView(q: Pick<Q, "query">, shiftIds: string[], role: "worker" | "hirer") {
  if (!shiftIds.length) return new Map<string, any>();
  const rows = await q.query(
    `SELECT DISTINCT ON (shift_id) * FROM shift_reschedules WHERE shift_id = ANY($1::uuid[]) ORDER BY shift_id, created_at DESC`, [shiftIds]);
  const out = new Map<string, any>();
  for (const r of rows) {
    const recent = r.status === "pending" || (r.decided_at && Date.now() - new Date(r.decided_at).getTime() < 7 * 86_400_000);
    if (!recent || r.status === "closed") continue;
    out.set(r.shift_id, {
      id: r.id, status: r.status, byMe: r.proposed_by === role, proposedBy: r.proposed_by,
      oldStart: r.old_start, newStart: r.new_start, reason: r.reason, declineNote: r.decline_note, expiresAt: r.expires_at, decidedAt: r.decided_at,
    });
  }
  return out;
}

/** The day started, was cancelled or closed some other way: an open request no longer applies. */
export const closeReschedule = (q: Pick<Q, "query">, shiftId: string) =>
  q.query(`UPDATE shift_reschedules SET status='closed', decided_at=now() WHERE shift_id=$1 AND status='pending'`, [shiftId]);

export async function expireReschedules(db: Db) {
  const gone = await db.query(
    `UPDATE shift_reschedules r SET status='expired', decided_at=now() WHERE status='pending' AND expires_at < now() RETURNING r.*`);
  for (const r of gone) {
    const s = await db.one(`${SHIFT} WHERE s.id=$1`, [r.shift_id]);
    if (s) await textUser(db, r.proposed_by === "worker" ? s.worker_phone : s.hirer_phone,
      `Hourpay: your request to move day ${s.day_index + 1} of "${s.title}" wasn't answered in time. It stays on ${local(s.scheduled_start, s.country)}.`);
  }
  return gone.length;
}

export function rescheduleRoutes(app: FastifyInstance, db: Db) {
  app.post("/v1/shifts/:id/reschedule", { preHandler: requireUser }, async (req) => {
    const b = z.object({
      startsAt: z.string().datetime({ offset: true }),
      reason: z.string().trim().min(5, "Say briefly why").max(300),
    }).parse(req.body);
    const u = req.user!;
    const s = await db.one(`${SHIFT} WHERE s.id=$1`, [(req.params as any).id]);
    if (!s) throw notFound("Shift");
    const by = s.worker_id === u.id ? "worker" : s.hirer_id === u.id ? "hirer" : null;
    if (!by) throw forbidden();
    if (s.status !== "scheduled") throw conflict("bad_state", "Only a day that hasn't started can be moved");
    if (s.reschedules >= RESCHEDULE.maxPerShift) throw conflict("too_many_moves", `This day has been moved ${RESCHEDULE.maxPerShift} times. Cancel it and agree a new booking instead`);
    const pending = await db.one(`SELECT proposed_by FROM shift_reschedules WHERE shift_id=$1 AND status='pending'`, [s.id]);
    if (pending) throw conflict("reschedule_pending", pending.proposed_by === by ? "You've already asked to move this day. Withdraw that request first" : "They've asked to move this day. Answer their request first");

    const start = new Date(b.startsAt);
    if (start.getTime() < Date.now() + RESCHEDULE.minLeadMin * 60_000) throw bad(`Pick a time at least ${RESCHEDULE.minLeadMin} minutes from now`);
    if (start.getTime() > Date.now() + RESCHEDULE.maxAheadDays * 86_400_000) throw bad(`Pick a time within the next ${RESCHEDULE.maxAheadDays} days`);
    if (Math.abs(start.getTime() - new Date(s.scheduled_start).getTime()) < 15 * 60_000) throw bad("That's the same time. Pick a different one");
    // Don't overlap another day of the same booking.
    const spanMs = Number(s.hours_per_day) * 3_600_000;
    const clash = await db.one(
      `SELECT day_index FROM shifts WHERE engagement_id=$1 AND id<>$2 AND status IN ('scheduled','arrived','in_progress')
          AND scheduled_start < $3::timestamptz + make_interval(secs => $4) AND scheduled_start + make_interval(secs => $4) > $3::timestamptz LIMIT 1`,
      [s.engagement_id, s.id, start.toISOString(), spanMs / 1000],
    );
    if (clash) throw conflict("clash", `That overlaps day ${clash.day_index + 1} of this booking. Pick another time`);

    const expires = new Date(Math.max(Date.now() + 30 * 60_000, Math.min(start.getTime() - 30 * 60_000, Date.now() + RESCHEDULE.answerWithinHours * 3_600_000)));
    const r = await db.one(
      `INSERT INTO shift_reschedules (shift_id, proposed_by, proposer_id, old_start, new_start, reason, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [s.id, by, u.id, s.scheduled_start, start.toISOString(), b.reason, expires.toISOString()],
    );
    await textUser(db, by === "worker" ? s.hirer_phone : s.worker_phone,
      `Hourpay: the ${by} asks to move day ${s.day_index + 1} of "${s.title}" from ${local(s.scheduled_start, s.country)} to ${local(start, s.country)}. Reason: ${b.reason}. Open Hourpay to accept or decline by ${local(expires, s.country)}.`);
    return { id: r.id, status: "pending", expiresAt: r.expires_at };
  });

  app.post("/v1/reschedules/:id/respond", { preHandler: requireUser }, async (req) => {
    const b = z.object({ action: z.enum(["accept", "decline"]), note: z.string().trim().max(300).optional() }).parse(req.body);
    const u = req.user!;
    return db.tx(async (q) => {
      const r = await q.one(`SELECT * FROM shift_reschedules WHERE id=$1 FOR UPDATE`, [(req.params as any).id]);
      if (!r) throw notFound("Request");
      const s = await q.one(`${SHIFT} WHERE s.id=$1`, [r.shift_id]);
      const role = s.worker_id === u.id ? "worker" : s.hirer_id === u.id ? "hirer" : null;
      if (!role) throw forbidden();
      if (role === r.proposed_by) throw forbidden("The other side answers this request");
      if (r.status !== "pending") throw conflict("request_closed", "This request is no longer open");
      if (new Date(r.expires_at) < new Date()) throw conflict("request_expired", "This request has expired. The original time stands");
      if (s.status !== "scheduled") throw conflict("bad_state", "This day has already started or closed");
      if (b.action === "accept") {
        if (new Date(r.new_start).getTime() < Date.now() + 15 * 60_000) throw conflict("too_late", "The new time is too close now. Ask for another time");
        // The new time must not collide with the worker's other bookings.
        const jm = await q.one(`SELECT j.work_mode, e.pay_type FROM engagements e JOIN jobs j ON j.id=e.job_id WHERE e.id=$1`, [s.engagement_id]);
        const moved = jobBlocks({ starts_at: r.new_start, hours_per_day: s.hours_per_day, days: 1, work_mode: jm.work_mode, pay_type: jm.pay_type, country: s.country });
        await assertNoClash(q, s.worker_id, moved, role, { workerName: "The worker", excludeEngagementId: s.engagement_id });
        await q.query(`UPDATE shifts SET scheduled_start=$2, reschedules = reschedules + 1 WHERE id=$1`, [s.id, r.new_start]);
        await q.query(`UPDATE shift_reschedules SET status='accepted', decided_at=now() WHERE id=$1`, [r.id]);
      } else {
        await q.query(`UPDATE shift_reschedules SET status='declined', decline_note=$2, decided_at=now() WHERE id=$1`, [r.id, b.note || null]);
      }
      await textUser(q, r.proposed_by === "worker" ? s.worker_phone : s.hirer_phone, b.action === "accept"
        ? `Hourpay: day ${s.day_index + 1} of "${s.title}" is moved to ${local(r.new_start, s.country)}. Both of you agreed.`
        : `Hourpay: the ${role} kept day ${s.day_index + 1} of "${s.title}" on ${local(s.scheduled_start, s.country)}.${b.note ? ` They said: ${b.note}` : ""} You can still cancel the day if that time doesn't work.`);
      return b.action === "accept" ? { status: "accepted", scheduledStart: r.new_start } : { status: "declined", scheduledStart: s.scheduled_start };
    });
  });

  app.post("/v1/reschedules/:id/withdraw", { preHandler: requireUser }, async (req) => {
    const r = await db.one(`UPDATE shift_reschedules SET status='withdrawn', decided_at=now() WHERE id=$1 AND proposer_id=$2 AND status='pending' RETURNING id`,
      [(req.params as any).id, req.user!.id]);
    if (!r) throw notFound("Open request");
    return { status: "withdrawn" };
  });
}
