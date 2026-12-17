import type { FastifyInstance } from "fastify";
import { feesOf, JOB_FEES } from "../lib/fees.js";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { bad, conflict, forbidden, normalizeNgPhone, notFound, randomToken } from "../lib/util.js";
import { mediaFor } from "./media.js";
import { requireUser } from "./auth.js";
import { shortName } from "./locations.js";
import { sendSms } from "./messaging.js";
import { RESCHEDULE, rescheduleView } from "./reschedule.js";
import { CASH, directSplit, isDirect } from "./cash.js";
import { shiftAmounts } from "./work.js";

/**
 * Safety contacts and live shift tracking.
 * A worker can name up to 3 people. They get an SMS when a shift starts (with a private link that shows where the
 * worker is while the shift runs), when it ends, and straight away on SOS or Leave safely. Contacts don't need the app.
 */

export const MAX_CONTACTS = 3;
const TRACK_HOURS_AFTER = 2;
export const NO_SHOW_REPORT_MIN = 30;      // hirer can report a no-show this long after the start time
export const NO_SHOW_AUTO_HOURS = 3;       // a shift nobody clocked into closes itself this long after the start time
export const CHECKIN_AFTER_MIN = 30;       // "Are you safe?" this long after the agreed hours end (then hourly)
export const CHECKIN_ESCALATE_MIN = 10;    // unanswered for this long → contacts + Safety team // link keeps working this long after the shift ends, then shows "shift over"

const mapsLink = (lat: number, lng: number) => `https://maps.google.com/?q=${lat.toFixed(5)},${lng.toFixed(5)}`;
export const trackLink = (token: string) => `${config.webOrigin}/t/${token}`;
/** "Lekki, Lagos", without repeating a name when the area and city are the same. */
const place = (...parts: (string | null | undefined)[]) => [...new Set(parts.filter(Boolean) as string[])].join(", ");
/** Ends a sentence without doubling the full stop after a short name like "Hauwa B.". */
const stop = (t: string) => (t.endsWith(".") ? t : `${t}.`);

type Event = "started" | "finished" | "sos" | "left_safely" | "no_response";

/** Text the worker's safety contacts. Never throws: a failed SMS must not block clocking in or an SOS. */
export async function notifyContacts(q: Q, userId: string, event: Event, ctx: { shiftId?: string; lat?: number; lng?: number } = {}) {
  try {
    const contacts = await q.query(`SELECT name, phone FROM safety_contacts WHERE user_id=$1 ORDER BY created_at`, [userId]);
    if (!contacts.length) return { notified: 0 };
    const u = await q.one(`SELECT name FROM users WHERE id=$1`, [userId]);
    const who = shortName(u?.name) || "Your contact";
    let shift: any = null;
    if (ctx.shiftId) {
      shift = await q.one(
        `SELECT s.id, s.track_token, j.area, j.city, j.lat, j.lng, s.last_lat, s.last_lng, h.name AS hirer
           FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id JOIN users h ON h.id=e.hirer_id WHERE s.id=$1`,
        [ctx.shiftId],
      );
      if (shift && event === "started" && !shift.track_token) {
        shift.track_token = randomToken(18);
        await q.query(`UPDATE shifts SET track_token=$2 WHERE id=$1`, [shift.id, shift.track_token]);
      }
    }
    const where = shift ? place(shift.area, shift.city) : "";
    const lat = ctx.lat ?? shift?.last_lat ?? shift?.lat;
    const lng = ctx.lng ?? shift?.last_lng ?? shift?.lng;
    const body =
      event === "started"
        ? `Hourpay: ${stop(`${who} has started a shift${where ? ` in ${where}` : ""}${shift ? ` for ${shortName(shift.hirer)}` : ""}`)} Follow it live: ${trackLink(shift?.track_token ?? "")}`
        : event === "finished"
          ? `Hourpay: ${who} has finished their shift${where ? ` in ${where}` : ""} and clocked out.`
          : event === "no_response"
            ? `Hourpay: ${who} hasn't answered our safety check on a job${where ? ` in ${where}` : ""}. Please call them. Last location: ${lat != null ? mapsLink(lat, lng) : "not shared"}`
          : event === "left_safely"
            ? `Hourpay: ${who} used "Leave safely" to leave a job${where ? ` in ${where}` : ""}. Please call them. Last location: ${lat != null ? mapsLink(lat, lng) : "not shared"}`
            : `Hourpay SOS: ${who} pressed SOS and is calling 112. Please call them now. Location: ${lat != null ? mapsLink(lat, lng) : "not shared"}${where ? ` (job in ${where})` : ""}`;
    for (const c of contacts) await sendSms(c.phone, body.replace(/ Follow it live: \S*\/t\/$/, ""));
    return { notified: contacts.length };
  } catch (e) {
    console.error("[safety] notifying contacts failed", e);
    return { notified: 0 };
  }
}

const contactView = (c: any) => ({ id: c.id, name: c.name, phone: c.phone, relation: c.relation, addedAt: c.created_at });

export function safetyRoutes(app: FastifyInstance, db: Db) {
  // ---- Safety contacts ------------------------------------------------------------------------------------------
  app.get("/v1/me/safety-contacts", { preHandler: requireUser }, async (req) => {
    const rows = await db.query(`SELECT * FROM safety_contacts WHERE user_id=$1 ORDER BY created_at`, [req.user!.id]);
    return { contacts: rows.map(contactView), max: MAX_CONTACTS };
  });

  app.post("/v1/me/safety-contacts", { preHandler: requireUser }, async (req, reply) => {
    const b = z.object({
      name: z.string().trim().min(2, "Enter their name").max(60),
      phone: z.string().trim().min(10).max(20),
      relation: z.string().trim().max(30).optional(),
    }).parse(req.body);
    const u = req.user!;
    const phone = normalizeNgPhone(b.phone);
    const me = await db.one(`SELECT name, phone FROM users WHERE id=$1`, [u.id]);
    if (me.phone === phone) throw bad("Add someone else: this is your own number");
    const n = await db.one(`SELECT count(*)::int AS n FROM safety_contacts WHERE user_id=$1`, [u.id]);
    if (n.n >= MAX_CONTACTS) throw conflict("too_many", `You can have up to ${MAX_CONTACTS} safety contacts. Remove one first`);
    const row = await db.one(
      `INSERT INTO safety_contacts (user_id, name, phone, relation) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, phone) DO NOTHING RETURNING *`,
      [u.id, b.name, phone, b.relation || null],
    );
    if (!row) throw conflict("duplicate", "That number is already one of your safety contacts");
    await sendSms(phone, `Hourpay: ${shortName(me.name) || "Someone"} added you as a safety contact. We'll text you when they start and finish a job, and straight away if they need help. Reply STOP to opt out.`);
    reply.code(201);
    return contactView(row);
  });

  app.delete("/v1/me/safety-contacts/:id", { preHandler: requireUser }, async (req) => {
    const r = await db.one(`DELETE FROM safety_contacts WHERE id=$1 AND user_id=$2 RETURNING id`, [(req.params as any).id, req.user!.id]);
    if (!r) throw notFound("Contact");
    return { removed: true };
  });

  // ---- Active shift ---------------------------------------------------------------------------------------------
  // Everything the live shift screen needs: the job, the clock, the day-by-day timeline and who is following along.
  app.get("/v1/shifts/:id", { preHandler: requireUser }, async (req) => {
    const id = (req.params as any).id as string;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Shift");
    const s = await db.one(
      `SELECT s.*, e.worker_id, e.hirer_id, e.rate_kobo, e.hours_per_day, e.pay_type, e.days AS eng_days, e.id AS eng_id, j.title, j.payment_method, j.area, j.city, j.address, ${JOB_FEES},
              CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS skill, c.high_safety, j.id AS job_id, j.proof_required, j.work_mode,
              w.name AS worker_name, h.name AS hirer_name
         FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id JOIN categories c ON c.slug=j.category
         JOIN users w ON w.id=e.worker_id JOIN users h ON h.id=e.hirer_id WHERE s.id=$1`,
      [id],
    );
    if (!s) throw notFound("Shift");
    const uid = req.user!.id;
    const role = s.worker_id === uid ? "worker" : s.hirer_id === uid ? "hirer" : null;
    if (!role) throw forbidden();
    const days = await db.query(
      `SELECT id, day_index, scheduled_start, status, clock_in_at, clock_out_at, billable_minutes FROM shifts WHERE engagement_id=$1 ORDER BY day_index`,
      [s.eng_id],
    );
    const hs = await db.one(`SELECT id, status FROM handshakes WHERE shift_id=$1 ORDER BY expires_at DESC LIMIT 1`, [s.id]);
    const move = (await rescheduleView(db, [s.id], role)).get(s.id) ?? null;
    const contacts = role === "worker" ? await db.query(`SELECT name, relation FROM safety_contacts WHERE user_id=$1 ORDER BY created_at`, [uid]) : [];
    return {
      id: s.id, role, status: s.status, dayIndex: s.day_index, days: days.length,
      scheduledStart: s.scheduled_start, clockInAt: s.clock_in_at, clockOutAt: s.clock_out_at, billableMinutes: s.billable_minutes,
      job: { title: s.title, skill: s.skill, area: s.area, city: s.city, address: role === "worker" ? s.address : null, highSafety: !!s.high_safety },
      other: { role: role === "worker" ? "hirer" : "worker", name: shortName(role === "worker" ? s.hirer_name : s.worker_name) },
      rateKobo: Number(s.rate_kobo), hoursPerDay: Number(s.hours_per_day), payType: s.pay_type,
      fees: { workerBps: feesOf(s).workerBps, employerBps: feesOf(s).employerBps },
      // Cash/transfer days: the hirer pays the worker directly, then both confirm. due: for the clocked time, else a full day.
      payment: isDirect(s.payment_method) ? {
        method: s.payment_method, confirmHours: CASH.confirmHours,
        hirerPaidAt: s.hirer_paid_at, workerReceivedAt: s.worker_received_at, payProblemAt: s.pay_problem_at, payProblemUpheld: s.pay_problem_upheld,
        due: directSplit(shiftAmounts(Number(s.rate_kobo), s.billable_minutes ?? Math.round(Number(s.hours_per_day) * 60), s.pay_type, s.eng_days, feesOf(s))),
      } : { method: "wallet" },
      handshake: hs ? { id: hs.id, status: hs.status } : null,
      cancelled: s.cancelled_at ? { by: s.cancelled_by, reason: s.cancel_reason, at: s.cancelled_at } : null,
      safetyCheck: s.safety_check_at && (!s.safety_ok_at || new Date(s.safety_ok_at) < new Date(s.safety_check_at)) ? { askedAt: s.safety_check_at, escalated: !!s.escalated_at && new Date(s.escalated_at) >= new Date(s.safety_check_at) } : null,
      canCancel: s.status === "scheduled",
      // Move the day instead of cancelling it: both sides must agree the new time.
      reschedule: move,
      canReschedule: s.status === "scheduled" && Number(s.reschedules) < RESCHEDULE.maxPerShift && move?.status !== "pending",
      reschedulesLeft: Math.max(0, RESCHEDULE.maxPerShift - Number(s.reschedules)),
      canReportNoShow: role === "hirer" && s.status === "scheduled" && move?.status !== "pending" && Date.now() > new Date(s.scheduled_start).getTime() + NO_SHOW_REPORT_MIN * 60_000,
      sharing: role === "worker" ? { contacts: contacts.map((c: any) => ({ name: c.name, relation: c.relation })), live: !!s.track_token && s.status === "in_progress", lastSeenAt: s.last_seen_at } : null,
      proofRequired: !!s.proof_required && s.work_mode !== "remote",
      media: await (async () => {
        const roles = { [s.worker_id]: "worker", [s.hirer_id]: "hirer" };
        const [job, day] = await Promise.all([mediaFor(db, "job", [s.job_id], roles), mediaFor(db, "shift", [s.id], roles)]);
        const locked = ["disputed", "approved", "voided"].includes(s.status);
        return {
          job: job.get(s.job_id) ?? [], day: day.get(s.id) ?? [], locked,
          // What this person can add now (the server checks again on upload).
          canAdd: [
            ...(["scheduled", "arrived", "in_progress"].includes(s.status) ? ["before"] : []),
            ...(role === "worker" && ["in_progress", "awaiting_approval"].includes(s.status) ? ["after"] : []),
            ...(["awaiting_approval", "disputed"].includes(s.status) ? ["issue"] : []),
          ],
        };
      })(),
      timeline: days.map((d: any) => ({
        id: d.id, dayIndex: d.day_index, scheduledStart: d.scheduled_start, status: d.status,
        clockInAt: d.clock_in_at, clockOutAt: d.clock_out_at, billableMinutes: d.billable_minutes,
      })),
    };
  });

  // Worker's phone reports where they are about once a minute while the shift runs, for their safety contacts.
  app.post("/v1/shifts/:id/ping", { preHandler: requireUser }, async (req) => {
    const b = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).parse(req.body);
    const s = await db.one(`SELECT s.id, s.status, e.worker_id FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE s.id=$1`, [(req.params as any).id]);
    if (!s) throw notFound("Shift");
    if (s.worker_id !== req.user!.id) throw forbidden();
    if (!["arrived", "in_progress"].includes(s.status)) return { tracking: false };
    await db.query(`UPDATE shifts SET last_lat=$2, last_lng=$3, last_seen_at=now() WHERE id=$1`, [s.id, b.lat, b.lng]);
    return { tracking: true };
  });

  // Public, no sign-in: what a safety contact sees from the SMS link. Shows only this shift, only while it matters.
  app.get("/v1/public/track/:token", async (req) => {
    const token = (req.params as any).token as string;
    if (!/^[\w-]{16,40}$/.test(token)) throw notFound("Link");
    const s = await db.one(
      `SELECT s.status, s.clock_in_at, s.clock_out_at, s.last_lat, s.last_lng, s.last_seen_at, j.area, j.city, j.lat, j.lng,
              CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS skill, w.name AS worker, h.name AS hirer
         FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id JOIN categories c ON c.slug=j.category
         JOIN users w ON w.id=e.worker_id JOIN users h ON h.id=e.hirer_id WHERE s.track_token=$1`,
      [token],
    );
    if (!s) throw notFound("Link");
    const ended = s.clock_out_at ? new Date(s.clock_out_at) : null;
    const live = s.status === "in_progress";
    const expired = !live && (!ended || Date.now() - ended.getTime() > TRACK_HOURS_AFTER * 3_600_000);
    const sos = await db.one(
      `SELECT kind, created_at, lat, lng FROM safety_events WHERE shift_id=(SELECT id FROM shifts WHERE track_token=$1) AND kind IN ('sos','leave_safely') ORDER BY created_at DESC LIMIT 1`,
      [token],
    );
    const lat = s.last_lat ?? s.lat, lng = s.last_lng ?? s.lng;
    return {
      worker: shortName(s.worker), hirer: shortName(s.hirer), skill: s.skill, area: place(s.area, s.city),
      state: live ? "working" : s.status === "left_safely" ? "left_safely" : expired ? "over" : "finished",
      startedAt: s.clock_in_at, endedAt: s.clock_out_at,
      location: expired ? null : { lat, lng, seenAt: s.last_seen_at, approximate: s.last_lat == null, mapUrl: mapsLink(lat, lng) },
      alert: sos && !expired ? { kind: sos.kind, at: sos.created_at } : null,
      emergency: "112",
    };
  });
}
