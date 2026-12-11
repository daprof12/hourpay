import type { FastifyInstance } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { ApiError, forbidden, notFound } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { startMaskedCall } from "./messaging.js";

/**
 * Masked calls after booking (PRD 5.5): a booked worker and hirer can call each other without seeing each other's
 * number. Hourpay's voice provider rings the caller, then connects the other person. Open from booking until 24 hours
 * after the last day ends; not between people who blocked each other. Every call is logged for disputes and safety.
 */

export const CALLS_PER_DAY = 10;
const AFTER_LAST_DAY_H = 24;

/** Whether the person can call the other side of this booking now, and who that is. Throws a clear reason if not. */
export async function callableFor(q: Q, engagementId: string, me: string) {
  const e = await q.one(
    `SELECT e.id, e.worker_id, e.hirer_id, e.status, j.title,
            (SELECT max(COALESCE(s.clock_out_at, s.scheduled_start + make_interval(mins => (e.hours_per_day * 60)::int)))
               FROM shifts s WHERE s.engagement_id=e.id) AS last_end
       FROM engagements e JOIN jobs j ON j.id=e.job_id WHERE e.id=$1`, [engagementId]);
  if (!e) throw notFound("Booking");
  if (e.worker_id !== me && e.hirer_id !== me) throw forbidden();
  const other = e.worker_id === me ? e.hirer_id : e.worker_id;
  if (e.status === "cancelled") throw new ApiError(409, "call_closed", "This booking was cancelled, so calls are closed. Use chat or support");
  if (e.status === "completed" && e.last_end && Date.now() - new Date(e.last_end).getTime() > AFTER_LAST_DAY_H * 3_600_000) {
    throw new ApiError(409, "call_closed", "Calls close 24 hours after the job ends. Use chat or support");
  }
  const blocked = await q.one(`SELECT 1 FROM user_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)`, [me, other]);
  if (blocked) throw new ApiError(403, "blocked", "You can't call this person");
  return { engagement: e, other: other as string };
}

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function callRoutes(app: FastifyInstance, db: Db) {
  // The voice provider posts form data.
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  app.post("/v1/engagements/:id/call", { preHandler: requireUser }, async (req) => {
    const me = req.user!.id;
    const { engagement, other } = await callableFor(db, (req.params as any).id, me);
    const today = await db.one(
      `SELECT count(*)::int AS n FROM call_sessions WHERE engagement_id=$1 AND caller_id=$2 AND created_at > now() - interval '24 hours'`, [engagement.id, me]);
    if (today.n >= CALLS_PER_DAY) throw new ApiError(429, "too_many_calls", `That's ${CALLS_PER_DAY} calls today for this job. Use chat, or support if something is wrong`);
    const caller = await db.one(`SELECT phone FROM users WHERE id=$1`, [me]);
    const r = await startMaskedCall(caller.phone);
    if (r.status === "failed") {
      await db.query(`INSERT INTO call_sessions (engagement_id, caller_id, callee_id, status, ended_at) VALUES ($1,$2,$3,'failed', now())`, [engagement.id, me, other]);
      throw new ApiError(502, "call_failed", "We couldn't place the call right now. Try again in a minute, or use chat");
    }
    const s = await db.one(
      `INSERT INTO call_sessions (engagement_id, caller_id, callee_id, status, provider_ref) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [engagement.id, me, other, r.status, r.providerRef ?? null]);
    return {
      id: s.id, status: r.status,
      message: r.status === "logged"
        ? "Calls aren't connected in this test setup. In the live app, your phone rings and we connect you."
        : "Your phone will ring now. Answer it and we'll connect you. Neither of you sees the other's number.",
    };
  });

  app.get("/v1/engagements/:id/calls", { preHandler: requireUser }, async (req) => {
    const me = req.user!.id;
    const e = await db.one(`SELECT worker_id, hirer_id FROM engagements WHERE id=$1`, [(req.params as any).id]);
    if (!e) throw notFound("Booking");
    if (e.worker_id !== me && e.hirer_id !== me) throw forbidden();
    const rows = await db.query(`SELECT id, caller_id, status, duration_sec, created_at FROM call_sessions WHERE engagement_id=$1 ORDER BY created_at DESC LIMIT 20`, [(req.params as any).id]);
    return rows.map((c) => ({ id: c.id, byMe: c.caller_id === me, status: c.status, durationSec: c.duration_sec, at: c.created_at }));
  });

  // Africa's Talking voice callback. When the caller answers (isActive=1) we dial the other person;
  // the final callback (isActive=0) records the outcome. Protected by a shared secret in the URL.
  app.post("/v1/voice/callback", async (req, reply) => {
    const secret = process.env.VOICE_CALLBACK_SECRET ?? "";
    const key = String((req.query as any)?.key ?? "");
    if (!secret || key.length !== secret.length || !timingSafeEqual(Buffer.from(key), Buffer.from(secret))) throw forbidden();
    const b = z.object({ sessionId: z.string().min(1), isActive: z.string().optional(), durationInSeconds: z.string().optional(), status: z.string().optional() })
      .passthrough().parse(req.body ?? {});
    reply.header("Content-Type", "application/xml");
    const s = await db.one(
      `SELECT c.id, c.status, c.engagement_id, c.caller_id, u.phone AS callee_phone FROM call_sessions c JOIN users u ON u.id=c.callee_id WHERE c.provider_ref=$1`, [b.sessionId]);
    if (!s) return xml("<Reject/>");
    if (b.isActive === "1") {
      // Re-check: the booking might have been cancelled, or someone blocked, since the call was requested.
      try { await callableFor(db, s.engagement_id, s.caller_id); } catch {
        await db.query(`UPDATE call_sessions SET status='failed', ended_at=now() WHERE id=$1`, [s.id]);
        return xml(`<Say>${esc("Sorry, this call can't be connected. Please use chat in the Hourpay app.")}</Say>`);
      }
      await db.query(`UPDATE call_sessions SET status='connected' WHERE id=$1`, [s.id]);
      return xml(`<Say>${esc("Connecting your Hourpay call.")}</Say><Dial phoneNumbers="${esc(s.callee_phone)}" record="false" sequential="true"/>`);
    }
    const ok = /success|completed/i.test(b.status ?? "") || Number(b.durationInSeconds ?? 0) > 0;
    await db.query(`UPDATE call_sessions SET status=$2, duration_sec=$3, ended_at=now() WHERE id=$1`, [s.id, ok ? "ended" : "failed", Number(b.durationInSeconds ?? 0) || null]);
    return xml("");
  });
}
