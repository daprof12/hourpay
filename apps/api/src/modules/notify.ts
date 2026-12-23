import { rulesFor, type Weights } from "../lib/rules.js";
import { money } from "../lib/money.js";
import { countryOf, HOME, localHour } from "../lib/countries.js";
import { graduatesOf, pickForAlerts } from "./ranking.js";
import { whoIsFree } from "./availability.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { ApiError, haversineM } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { textUser } from "./outreach.js";
import { trustFor } from "./trust.js";
import { sendPush, vapidKeys } from "./push.js";
import { makeOffer } from "./marketplace.js";

/**
 * Notifications (SRS NOTIF-01..03, MATCH-01, MATCH-04): every notice lands in the in-app inbox, then goes out by push,
 * the "Hourpay" chat thread and SMS as the person chose. Quiet hours hold back push and SMS (critical ones still go),
 * and job alerts are capped at 10 an hour. New funded jobs alert matching workers and, for those who turned it on,
 * apply for them automatically under their rules.
 */


export interface Prefs {
  push: boolean; chat: boolean; sms: boolean; whatsapp: boolean; quietStart: number; quietEnd: number;
  autoApply: boolean; autoMinRateKobo: number | null; autoMaxKm: number; autoEscrowOnly: boolean; autoDailyCap: number;
}
/** WhatsApp is off until the person says yes (Meta needs opt-in); the app asks once after sign-up. */
const DEFAULTS: Prefs = { push: true, chat: true, sms: false, whatsapp: false, quietStart: 22, quietEnd: 6, autoApply: false, autoMinRateKobo: null, autoMaxKm: 10, autoEscrowOnly: true, autoDailyCap: 5 };

export async function getPrefs(q: Q, userId: string): Promise<Prefs> {
  const r = await q.one(`SELECT * FROM notification_prefs WHERE user_id=$1`, [userId]);
  if (!r) return { ...DEFAULTS };
  return {
    push: r.push, chat: r.chat, sms: r.sms, whatsapp: r.whatsapp, quietStart: r.quiet_start, quietEnd: r.quiet_end,
    autoApply: r.auto_apply, autoMinRateKobo: r.auto_min_rate_kobo == null ? null : Number(r.auto_min_rate_kobo),
    autoMaxKm: r.auto_max_km, autoEscrowOnly: r.auto_escrow_only, autoDailyCap: r.auto_daily_cap,
  };
}

/** Quiet hours by the clock in the person's country. quietStart === quietEnd means no quiet hours. */
export function inQuietHours(p: Pick<Prefs, "quietStart" | "quietEnd">, now = new Date(), country = HOME) {
  const h = localHour(country, now);
  if (p.quietStart === p.quietEnd) return false;
  return p.quietStart < p.quietEnd ? h >= p.quietStart && h < p.quietEnd : h >= p.quietStart || h < p.quietEnd;
}

/** The worker's "Hourpay" thread in Messages, where alerts are posted when they chose alerts by chat. */
export async function alertsThread(q: Q, userId: string): Promise<string> {
  const found = await q.one(`SELECT id FROM conversations WHERE kind='alerts' AND worker_id=$1`, [userId]);
  if (found) return found.id;
  await q.query(`INSERT INTO conversations (kind, worker_id) VALUES ('alerts', $1) ON CONFLICT DO NOTHING`, [userId]);
  return (await q.one(`SELECT id FROM conversations WHERE kind='alerts' AND worker_id=$1`, [userId])).id;
}

export async function postHourpayMessage(q: Q, userId: string, body: string, link?: string | null) {
  const c = await alertsThread(q, userId);
  await q.query(`INSERT INTO messages (conversation_id, sender_id, body, link) VALUES ($1, NULL, $2, $3)`, [c, body, link ?? null]);
  await q.query(`UPDATE conversations SET last_message_at=now() WHERE id=$1`, [c]);
}

export interface Notice {
  kind: "job_alert" | "auto_applied" | "offer" | "booked" | "message" | "payment" | "safety" | "marketing";
  title: string;
  body: string;
  link?: string | null;
  /** Dedupe key: a second notice with the same ref is dropped. */
  ref?: string;
  /** Post into the Hourpay chat thread too (if they chose chat). */
  chat?: boolean;
  /**
   * Outside the app, by WhatsApp (SMS if WhatsApp is off or fails). "prefs": only if they have WhatsApp or SMS on, and not in
   * quiet hours; "always": regardless (direct-hire requests, bookings, money, safety).
   */
  outside?: "prefs" | "always";
  /** Ignores quiet hours (payouts, security, safety). */
  critical?: boolean;
  /** No push (e.g. chat messages while the thread is open is decided by the caller). */
  push?: boolean;
  /** A specific approved WhatsApp template and its body values, in order. Default: the general update template. */
  template?: { name: string; params: string[] };
}

/** Records the notice in the inbox and delivers it. Returns null if it was a duplicate. Never throws. */
export async function notify(q: Q, userId: string, n: Notice): Promise<{ id: string; channels: string[] } | null> {
  try {
    const row = await q.one(
      `INSERT INTO notifications (user_id, kind, title, body, link, ref) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, ref) WHERE ref IS NOT NULL DO NOTHING RETURNING id`,
      [userId, n.kind, n.title, n.body, n.link ?? null, n.ref ?? null],
    );
    if (!row) return null;
    const p = await getPrefs(q, userId);
    const country = await countryOf(q, userId);
    const quiet = !n.critical && inQuietHours(p, new Date(), country);
    let capped = false;
    if (n.kind === "job_alert") {
      const c = await q.one(`SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND kind='job_alert' AND created_at > now() - interval '1 hour' AND channels <> '{}'`, [userId]);
      capped = c.n >= rulesFor(country).matching.alertsPerHour;
    }
    const channels: string[] = [];
    if (!capped) {
      if (n.chat && p.chat) { await postHourpayMessage(q, userId, `${n.title}\n${n.body}`, n.link); channels.push("chat"); }
      if (n.push !== false && p.push && !quiet && (await sendPush(q, userId, { title: n.title, body: n.body, link: n.link, tag: n.ref })) > 0) channels.push("push");
      if (n.outside === "always" || (n.outside === "prefs" && (p.whatsapp || p.sms) && !quiet)) {
        const u = await q.one(`SELECT phone FROM users WHERE id=$1`, [userId]);
        if (u?.phone) channels.push(await textUser(q, u.phone, `Hourpay: ${n.title}. ${n.body}`, { template: n.template, urgent: n.kind === "safety" && n.critical }));
      }
    }
    if (channels.length) await q.query(`UPDATE notifications SET channels=$2 WHERE id=$1`, [row.id, channels]);
    return { id: row.id, channels };
  } catch (e) {
    console.error("[notify] failed", e);
    return null;
  }
}

/** Per-hour value of a job's pay, to compare with a worker's own rate (a fixed price spread over the expected hours). */
export const hourlyEquivalent = (j: { rate_kobo: number | string; pay_type: string; hours_per_day: number | string; days: number }) =>
  j.pay_type === "fixed" ? Number(j.rate_kobo) / Math.max(1, Number(j.hours_per_day) * j.days) : Number(j.rate_kobo);

/**
 * How well a worker fits a new job, 0–100, for who gets alerted (and auto-applied) first:
 * closeness within their own radius (up to 40), Trust Score (up to 45), vetted in this skill (10),
 * and whether the job pays at least their own rate (5). Price alone never decides the order.
 */
export function matchScore(m: { distanceM: number; radiusKm: number; trust: number; vetted: boolean; rateFits: boolean; weights?: Weights }) {
  const w = m.weights ?? config.matching;
  const closeness = Math.max(0, 1 - m.distanceM / Math.max(1000, m.radiusKm * 1000));
  return Math.round((closeness * 40 * w.distancePct + Math.min(100, Math.max(0, m.trust)) * 0.45 * w.trustPct + (m.vetted ? 10 : 0) * w.vettedPct + (m.rateFits ? 5 : 0) * w.payPct) / 100);
}

/** Why auto-apply skipped a job, or null if it should apply. */
export function autoApplyBlock(p: Prefs, j: any, skillRateKobo: number, distanceM: number, appliedToday: number): string | null {
  if (!p.autoApply) return "off";
  if (j.high_safety) return "Home and family jobs always need your own yes";
  if (j.category === "custom") return "Custom requests need your own yes";
  if (p.autoEscrowOnly && j.payment_method !== "wallet") return "Paid in cash or transfer, and you auto-apply to escrow jobs only";
  if (distanceM > p.autoMaxKm * 1000) return `Further than your ${p.autoMaxKm} km auto-apply limit`;
  if (hourlyEquivalent(j) < (p.autoMinRateKobo ?? skillRateKobo)) return `Pays less than your ${money(p.autoMinRateKobo ?? skillRateKobo, j.country)}/h auto-apply minimum`;
  if (appliedToday >= p.autoDailyCap) return `You reached today's limit of ${p.autoDailyCap} automatic applications`;
  return null;
}

/**
 * A job just went live: alert the nearest matching workers (same skill, inside the radius set on that skill) and apply
 * for those who turned auto-apply on. Never throws: funding must not fail because an alert did.
 */
export async function matchJob(db: Db, jobId: string): Promise<{ alerted: number; autoApplied: number }> {
  let alerted = 0, autoApplied = 0;
  try {
    const j = await db.one(
      `SELECT j.*, c.name AS category_name, c.high_safety FROM jobs j JOIN categories c ON c.slug=j.category WHERE j.id=$1`, [jobId]);
    if (!j || j.status !== "live" || j.invited_worker_id || j.category === "custom") return { alerted, autoApplied };
    const remote = j.work_mode === "remote";
    const rows = await db.query(
      `SELECT ws.user_id, ws.rate_kobo, ws.radius_km, ws.lat, ws.lng, (ws.vetted_until > now()) AS vetted FROM worker_skills ws JOIN users u ON u.id=ws.user_id
        WHERE ws.category=$1 AND u.status='active' AND u.id <> $2 AND u.country=$4
          AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id=u.id AND b.blocked_id=$2) OR (b.blocker_id=$2 AND b.blocked_id=u.id))
          AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.job_id=$3 AND o.worker_id=u.id)`,
      [j.category, j.hirer_id, j.id, j.country]);
    const rules = rulesFor(j.country).matching;
    const inRange = rows
      // Remote jobs reach everyone with the skill, wherever they live (distance 0: closeness is equal for all).
      .map((w) => ({ ...w, d: remote ? 0 : haversineM(Number(w.lat), Number(w.lng), Number(j.lat), Number(j.lng)) }))
      .filter((w) => remote || w.d <= Number(w.radius_km) * 1000);
    // Only people who could take it: not booked then, and not paused or off by their own availability (availability.ts).
    // Leaving them out also gives their alert places to someone free.
    const free = await whoIsFree(db, inRange.map((w) => w.user_id), j);
    const ready = inRange.filter((w) => !free.get(w.user_id));
    const ids = ready.map((w) => w.user_id);
    // MATCH-02: rank by fit and trust together, never by who is cheapest.
    const trust = await trustFor(db, ids, "worker");
    // Partner training: people who finished this hirer's own course hear about its jobs first.
    const grads = await graduatesOf(db, j.hirer_id, ids);
    // Fair share (ranking.ts pickForAlerts): paid jobs so far, and how many alerts each heard this week.
    const [paid, recent] = ids.length ? await Promise.all([
      db.query(`SELECT e.worker_id, count(DISTINCT e.id)::int AS n FROM engagements e JOIN shifts s ON s.engagement_id=e.id WHERE s.status='approved' AND e.worker_id = ANY($1::uuid[]) GROUP BY e.worker_id`, [ids]),
      db.query(`SELECT user_id, count(*)::int AS n FROM notifications WHERE kind IN ('job_alert','auto_applied') AND user_id = ANY($1::uuid[]) AND created_at > now() - interval '7 days' GROUP BY user_id`, [ids]),
    ]) : [[], []];
    const paidBy = new Map(paid.map((r) => [r.worker_id as string, Number(r.n)])), recentBy = new Map(recent.map((r) => [r.user_id as string, Number(r.n)]));
    const near = pickForAlerts(ready.map((w) => ({
      ...w, paidJobs: paidBy.get(w.user_id) ?? 0, recentAlerts: recentBy.get(w.user_id) ?? 0,
      score: (grads.has(w.user_id) ? 25 : 0) + matchScore({ distanceM: w.d, radiusKm: Number(w.radius_km), trust: trust.get(w.user_id)?.score ?? 0, vetted: !!w.vetted, rateFits: Number(w.rate_kobo) <= hourlyEquivalent(j), weights: rules }),
    })), rules.alertsPerJob, rules.newcomerAlertSlots);
    const km = (m: number) => (m < 1000 ? "under 1 km" : `${(m / 1000).toFixed(1)} km`);
    const where = (m: number) => (remote ? "Remote (online)" : `${j.area}, ${km(m)} away`);
    const pay = j.pay_type === "fixed" ? `${money(Number(j.rate_kobo), j.country)} fixed` : `${money(Number(j.rate_kobo), j.country)}/h, ${Number(j.hours_per_day)} h × ${j.days} day${j.days > 1 ? "s" : ""}`;
    for (const w of near) {
      const p = await getPrefs(db, w.user_id);
      const today = await db.one(`SELECT count(*)::int AS n FROM offers WHERE worker_id=$1 AND auto AND created_at > now() - interval '24 hours'`, [w.user_id]);
      let block = autoApplyBlock(p, j, Number(w.rate_kobo), w.d, today.n);
      if (!block) {
        try {
          const last = await db.one(`SELECT device_id FROM liveness_checks WHERE user_id=$1 AND result='pass' ORDER BY decided_at DESC LIMIT 1`, [w.user_id]);
          await makeOffer(db, { id: w.user_id, deviceId: last?.device_id ?? "auto-apply" }, j.id, undefined, { auto: true });
          autoApplied++;
          await notify(db, w.user_id, {
            kind: "auto_applied", ref: `job_alert:${j.id}`, chat: true, outside: "prefs",
            template: { name: config.whatsapp.templates.autoApplied, params: [j.title, where(w.d), pay] },
            title: `We applied for you: ${j.category_name}`,
            body: `"${j.title}" ${remote ? "is remote (online)" : `in ${where(w.d)}`}. ${pay}. Sent at the posted rate. You can withdraw from the job page.`,
            link: `/jobs/${j.id}`,
          });
          continue;
        } catch (e) {
          block = e instanceof ApiError
            ? (e.code === "liveness_required" ? "Do a quick face check to keep auto-apply working" : e.message)
            : "Couldn't apply automatically";
        }
      }
      const r = await notify(db, w.user_id, {
        kind: "job_alert", ref: `job_alert:${j.id}`, chat: true, outside: "prefs",
        template: { name: config.whatsapp.templates.jobAlert, params: [j.category_name, j.title, where(w.d), pay] },
        title: remote ? `New remote ${j.category_name} job` : `New ${j.category_name} job near you`,
        body: `"${j.title}" ${remote ? "is remote (online)" : `in ${where(w.d)}`}. ${pay}.${block && block !== "off" ? ` Not auto-applied: ${block}.` : ""}`,
        link: `/jobs/${j.id}`,
      });
      if (r) alerted++;
    }
  } catch (e) {
    console.error("[match] failed", e);
  }
  return { alerted, autoApplied };
}

const prefsBody = z.object({
  push: z.boolean(), chat: z.boolean(), sms: z.boolean(),
  /** Opt-in to WhatsApp job alerts. Omitted: unchanged. */
  whatsapp: z.boolean().optional(),
  quietStart: z.number().int().min(0).max(23), quietEnd: z.number().int().min(0).max(23),
  autoApply: z.boolean(),
  autoMinRateKobo: z.number().int().positive().nullable(),
  autoMaxKm: z.number().int().min(1).max(100),
  autoEscrowOnly: z.boolean(),
  autoDailyCap: z.number().int().min(1).max(20),
});

export function notifyRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/notifications", { preHandler: requireUser }, async (req) => {
    const items = await db.query(
      `SELECT id, kind, title, body, link, channels, created_at, read_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 60`, [req.user!.id]);
    return items.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link, channels: n.channels, createdAt: n.created_at, read: !!n.read_at }));
  });

  app.post("/v1/notifications/read", { preHandler: requireUser }, async (req) => {
    const { ids } = z.object({ ids: z.array(z.string().uuid()).max(100).optional() }).parse(req.body ?? {});
    if (ids?.length) await db.query(`UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL AND id = ANY($2::uuid[])`, [req.user!.id, ids]);
    else await db.query(`UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL`, [req.user!.id]);
    return { ok: true };
  });

  // Badge counts for the top bar, plus the newest unread notices (shown as system notifications while the app is open).
  app.get("/v1/inbox/summary", { preHandler: requireUser }, async (req) => {
    const u = req.user!.id;
    const n = await db.one(`SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND read_at IS NULL`, [u]);
    const m = await db.one(
      `SELECT count(*)::int AS n FROM messages m JOIN conversations c ON c.id=m.conversation_id
         LEFT JOIN conversation_reads r ON r.conversation_id=c.id AND r.user_id=$1
        WHERE (c.worker_id=$1 OR c.hirer_id=$1) AND m.sender_id IS DISTINCT FROM $1
          AND m.created_at > COALESCE(r.last_read_at, '-infinity'::timestamptz)`, [u]);
    const latest = await db.query(
      `SELECT id, title, body, link, created_at FROM notifications WHERE user_id=$1 AND read_at IS NULL ORDER BY created_at DESC LIMIT 5`, [u]);
    return { notifications: n.n, messages: m.n, latest: latest.map((x) => ({ id: x.id, title: x.title, body: x.body, link: x.link, createdAt: x.created_at })) };
  });

  app.get("/v1/me/alert-prefs", { preHandler: requireUser }, async (req) => {
    const p = await getPrefs(db, req.user!.id);
    const devices = await db.one(`SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id=$1`, [req.user!.id]);
    const skills = await db.query(`SELECT ws.category, c.name, ws.rate_kobo, ws.radius_km FROM worker_skills ws JOIN categories c ON c.slug=ws.category WHERE ws.user_id=$1 ORDER BY c.name`, [req.user!.id]);
    // A saved row means they have answered: the WhatsApp question, or the settings page, which has the same switch.
    const asked = !!(await db.one(`SELECT 1 AS x FROM notification_prefs WHERE user_id=$1`, [req.user!.id]));
    return { ...p, whatsappAsked: asked, pushDevices: devices.n, jobAlertsPerHour: rulesFor(await countryOf(db, req.user!.id)).matching.alertsPerHour, skills: skills.map((s) => ({ category: s.category, name: s.name, rateKobo: Number(s.rate_kobo), radiusKm: s.radius_km })) };
  });

  app.put("/v1/me/alert-prefs", { preHandler: requireUser }, async (req) => {
    const b = prefsBody.parse(req.body);
    await db.query(
      // whatsapp_opted_in_at is the consent record: set when they turn WhatsApp on, cleared when they turn it off.
      `INSERT INTO notification_prefs (user_id, push, chat, sms, quiet_start, quiet_end, auto_apply, auto_min_rate_kobo, auto_max_km, auto_escrow_only, auto_daily_cap, whatsapp, whatsapp_opted_in_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, COALESCE($12::boolean, false), CASE WHEN $12::boolean THEN now() END, now())
       ON CONFLICT (user_id) DO UPDATE SET push=$2, chat=$3, sms=$4, quiet_start=$5, quiet_end=$6, auto_apply=$7, auto_min_rate_kobo=$8,
         auto_max_km=$9, auto_escrow_only=$10, auto_daily_cap=$11,
         whatsapp = COALESCE($12::boolean, notification_prefs.whatsapp),
         whatsapp_opted_in_at = CASE WHEN $12::boolean IS NULL THEN notification_prefs.whatsapp_opted_in_at
                                     WHEN $12::boolean AND NOT notification_prefs.whatsapp THEN now()
                                     WHEN $12::boolean THEN notification_prefs.whatsapp_opted_in_at ELSE NULL END,
         updated_at=now()`,
      [req.user!.id, b.push, b.chat, b.sms, b.quietStart, b.quietEnd, b.autoApply, b.autoMinRateKobo, b.autoMaxKm, b.autoEscrowOnly, b.autoDailyCap, b.whatsapp ?? null]);
    return getPrefs(db, req.user!.id);
  });

  /** The answer to "Get job alerts and updates on WhatsApp?". Leaves every other alert setting alone. */
  app.put("/v1/me/whatsapp-alerts", { preHandler: requireUser }, async (req) => {
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    await db.query(
      `INSERT INTO notification_prefs (user_id, whatsapp, whatsapp_opted_in_at) VALUES ($1, $2::boolean, CASE WHEN $2::boolean THEN now() END)
       ON CONFLICT (user_id) DO UPDATE SET whatsapp=$2::boolean, updated_at=now(),
         whatsapp_opted_in_at = CASE WHEN $2::boolean THEN COALESCE(notification_prefs.whatsapp_opted_in_at, now()) END`,
      [req.user!.id, on]);
    return getPrefs(db, req.user!.id);
  });

  app.get("/v1/push/key", async () => ({ publicKey: (await vapidKeys(db)).publicKey }));

  app.post("/v1/push/subscriptions", { preHandler: requireUser }, async (req) => {
    const b = z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }) }).parse(req.body);
    if (!b.endpoint.startsWith("https://")) throw new ApiError(400, "bad_endpoint", "Push endpoint must be https");
    await db.query(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth) VALUES ($1,$2,$3,$4)
       ON CONFLICT (endpoint) DO UPDATE SET user_id=$2, p256dh=$3, auth=$4`, [b.endpoint, req.user!.id, b.keys.p256dh, b.keys.auth]);
    return { ok: true };
  });

  app.delete("/v1/push/subscriptions", { preHandler: requireUser }, async (req) => {
    const b = z.object({ endpoint: z.string().max(1000) }).parse(req.body ?? {});
    await db.query(`DELETE FROM push_subscriptions WHERE endpoint=$1 AND user_id=$2`, [b.endpoint, req.user!.id]);
    return { ok: true };
  });

  app.post("/v1/push/test", { preHandler: requireUser }, async (req) => {
    const sent = await sendPush(db, req.user!.id, { title: "Hourpay alerts are on", body: "This is how new jobs will reach you.", link: "/jobs", tag: "test" });
    return { sent };
  });
}
