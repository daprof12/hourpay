import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { adminCountry } from "./countries.js";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { ApiError, bad, forbidden, notFound } from "../lib/util.js";
import { requireAdmin, requireUser } from "./auth.js";
import { avatarUrl } from "./avatars.js";
import { alertsThread, notify } from "./notify.js";

/**
 * In-app chat (PRD 5.5, SRS OFFER-06, SAFE-08). A chat belongs to one job and one worker: it opens once the worker has
 * an offer on the job (or the hirer sent them a direct-hire request). Until the worker is booked, phone numbers and
 * emails are hidden; links are always hidden. Either side can report and block from the chat.
 */

const LINK = /\b(?:https?:\/\/|www\.)\S+|(?<![@\w.-])[a-z0-9][a-z0-9-]*\.(?:com|ng|net|org|io|me|co|link|ly|xyz|info|biz|app)(?:\/\S*)?\b/gi;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?:\+|\b)\d(?:[\s.-]*\d){6,}/g;

export function maskContacts(input: string, booked: boolean) {
  let text = input, masked = false;
  const hide = (re: RegExp, label: string) => { text = text.replace(re, () => { masked = true; return label; }); };
  if (!booked) {
    hide(EMAIL, "[email hidden]");
    hide(PHONE, "[number hidden]");
  }
  hide(LINK, "[link hidden]");
  return { text, masked };
}

const shortName = (n?: string | null) => { if (!n) return "Hourpay user"; const p = n.trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0]; };

async function loadConversation(q: Q, id: string, userId: string) {
  const c = await q.one(
    `SELECT c.*, j.title AS job_title, j.status AS job_status, w.name AS worker_name, w.avatar_at AS worker_avatar_at, h.name AS hirer_name, h.avatar_at AS hirer_avatar_at,
            EXISTS (SELECT 1 FROM engagements e WHERE e.job_id=c.job_id AND e.worker_id=c.worker_id AND e.status <> 'cancelled') AS booked,
            (SELECT e.id FROM engagements e WHERE e.job_id=c.job_id AND e.worker_id=c.worker_id AND e.status <> 'cancelled' ORDER BY e.created_at DESC LIMIT 1) AS engagement_id
       FROM conversations c LEFT JOIN jobs j ON j.id=c.job_id JOIN users w ON w.id=c.worker_id LEFT JOIN users h ON h.id=c.hirer_id
      WHERE c.id=$1`, [id]);
  if (!c) throw notFound("Conversation");
  if (c.worker_id !== userId && c.hirer_id !== userId) throw forbidden();
  return c;
}

const otherOf = (c: any, me: string) => c.kind === "alerts"
  ? { id: null, name: "Hourpay", avatarUrl: null, role: "hourpay" as const }
  : c.worker_id === me
    ? { id: c.hirer_id as string, name: shortName(c.hirer_name), avatarUrl: avatarUrl(c.hirer_id, c.hirer_avatar_at), role: "hirer" as const }
    : { id: c.worker_id as string, name: shortName(c.worker_name), avatarUrl: avatarUrl(c.worker_id, c.worker_avatar_at), role: "worker" as const };

async function blockState(q: Q, me: string, other: string | null) {
  if (!other) return { byMe: false, byThem: false };
  const rows = await q.query(`SELECT blocker_id FROM user_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)`, [me, other]);
  return { byMe: rows.some((r) => r.blocker_id === me), byThem: rows.some((r) => r.blocker_id === other) };
}

/** Opens (or finds) the chat for a job and worker. The worker needs an offer on the job; the hirer must own it. */
export async function openConversation(q: Q, me: string, jobId: string, workerId?: string) {
  const j = await q.one(`SELECT id, hirer_id FROM jobs WHERE id=$1`, [jobId]);
  if (!j) throw notFound("Job");
  const worker = j.hirer_id === me ? workerId : me;
  if (!worker) throw bad("Choose which worker to message");
  if (worker === j.hirer_id) throw bad("You can't message yourself");
  const offer = await q.one(`SELECT 1 FROM offers WHERE job_id=$1 AND worker_id=$2`, [jobId, worker]);
  if (!offer) throw new ApiError(403, "chat_locked", j.hirer_id === me
    ? "Chat opens once this worker makes an offer or you send them a request"
    : "Chat opens once you make an offer on this job");
  await q.query(`INSERT INTO conversations (kind, job_id, worker_id, hirer_id) VALUES ('job',$1,$2,$3) ON CONFLICT DO NOTHING`, [jobId, worker, j.hirer_id]);
  return (await q.one(`SELECT id FROM conversations WHERE kind='job' AND job_id=$1 AND worker_id=$2`, [jobId, worker])).id as string;
}

const REASONS = ["harassment", "unsafe", "payment_pressure", "discrimination", "fraud", "other"] as const;

export function chatRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/conversations", { preHandler: requireUser }, async (req) => {
    const me = req.user!.id;
    const rows = await db.query(
      `SELECT c.*, j.title AS job_title, w.name AS worker_name, w.avatar_at AS worker_avatar_at, h.name AS hirer_name, h.avatar_at AS hirer_avatar_at,
              lm.body AS last_body, lm.sender_id AS last_sender, lm.created_at AS last_at,
              (SELECT count(*)::int FROM messages m WHERE m.conversation_id=c.id AND m.sender_id IS DISTINCT FROM $1
                 AND m.created_at > COALESCE(r.last_read_at, '-infinity'::timestamptz)) AS unread,
              EXISTS (SELECT 1 FROM engagements e WHERE e.job_id=c.job_id AND e.worker_id=c.worker_id AND e.status <> 'cancelled') AS booked
         FROM conversations c LEFT JOIN jobs j ON j.id=c.job_id JOIN users w ON w.id=c.worker_id LEFT JOIN users h ON h.id=c.hirer_id
         LEFT JOIN conversation_reads r ON r.conversation_id=c.id AND r.user_id=$1
         LEFT JOIN LATERAL (SELECT body, sender_id, created_at FROM messages m WHERE m.conversation_id=c.id ORDER BY created_at DESC LIMIT 1) lm ON true
        WHERE c.worker_id=$1 OR c.hirer_id=$1
        ORDER BY (c.kind='alerts') DESC, COALESCE(lm.created_at, c.created_at) DESC LIMIT 100`, [me]);
    return rows.map((c) => ({
      id: c.id, kind: c.kind, job: c.job_id ? { id: c.job_id, title: c.job_title } : null,
      other: otherOf(c, me), booked: c.booked, unread: c.unread,
      last: c.last_at ? { body: c.last_body, at: c.last_at, mine: c.last_sender === me } : null,
    }));
  });

  app.post("/v1/conversations", { preHandler: requireUser }, async (req) => {
    const b = z.object({ jobId: z.string().uuid(), workerId: z.string().uuid().optional() }).parse(req.body);
    return { id: await openConversation(db, req.user!.id, b.jobId, b.workerId) };
  });

  // The worker's Hourpay thread (job alerts by chat). Made on first open.
  app.post("/v1/conversations/hourpay", { preHandler: requireUser }, async (req) => ({ id: await alertsThread(db, req.user!.id) }));

  app.get("/v1/conversations/:id", { preHandler: requireUser }, async (req) => {
    const me = req.user!.id;
    const { after } = z.object({ after: z.string().datetime({ offset: true }).optional() }).parse(req.query ?? {});
    const c = await loadConversation(db, (req.params as any).id, me);
    const msgs = await db.query(
      `SELECT * FROM (SELECT id, sender_id, body, masked, link, created_at FROM messages WHERE conversation_id=$1 ${after ? "AND date_trunc('milliseconds', created_at) > $2" : ""}
         ORDER BY created_at DESC LIMIT 200) x ORDER BY created_at`, after ? [c.id, after] : [c.id]);
    const other = otherOf(c, me);
    const read = await db.one(`SELECT last_read_at FROM conversation_reads WHERE conversation_id=$1 AND user_id=$2`, [c.id, other.id ?? "00000000-0000-0000-0000-000000000000"]);
    return {
      id: c.id, kind: c.kind, job: c.job_id ? { id: c.job_id, title: c.job_title, status: c.job_status } : null,
      other, booked: c.booked, engagementId: c.engagement_id ?? null, role: c.kind === "alerts" ? "worker" : c.worker_id === me ? "worker" : "hirer",
      blocked: await blockState(db, me, other.id),
      otherReadAt: read?.last_read_at ?? null,
      messages: msgs.map((m) => ({ id: m.id, mine: m.sender_id === me, fromHourpay: m.sender_id == null, body: m.body, masked: m.masked, link: m.link, at: m.created_at })),
    };
  });

  app.post("/v1/conversations/:id/messages", { preHandler: requireUser }, async (req) => {
    const me = req.user!.id;
    const { body } = z.object({ body: z.string().trim().min(1, "Type a message").max(1000, "Keep messages under 1,000 characters") }).parse(req.body);
    const c = await loadConversation(db, (req.params as any).id, me);
    if (c.kind === "alerts") throw new ApiError(403, "read_only", "This thread is for Hourpay alerts. For help, use Support");
    const other = otherOf(c, me);
    const bl = await blockState(db, me, other.id);
    if (bl.byMe) throw new ApiError(403, "blocked", "You blocked this person. Unblock them to send messages");
    if (bl.byThem) throw new ApiError(403, "blocked", "You can't message this person");
    const recent = await db.one(`SELECT count(*)::int AS n FROM messages WHERE sender_id=$1 AND created_at > now() - interval '1 minute'`, [me]);
    if (recent.n >= 20) throw new ApiError(429, "slow_down", "You're sending messages too fast. Wait a minute");
    const m = maskContacts(body, c.booked);
    const row = await db.one(
      `INSERT INTO messages (conversation_id, sender_id, body, masked) VALUES ($1,$2,$3,$4) RETURNING id, created_at`, [c.id, me, m.text, m.masked]);
    await db.query(`UPDATE conversations SET last_message_at=now() WHERE id=$1`, [c.id]);
    await db.query(`INSERT INTO conversation_reads (conversation_id, user_id, last_read_at) VALUES ($1,$2,now())
                    ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at=now()`, [c.id, me]);
    // One push per chat every 10 minutes while unread, so a burst of messages is one buzz.
    const bucket = Math.floor(Date.now() / 600_000);
    const sender = otherOf(c, other.id!);
    await notify(db, other.id!, {
      kind: "message", ref: `message:${c.id}:${bucket}`,
      title: `${sender.name} · ${c.job_title}`, body: m.text.length > 120 ? m.text.slice(0, 117) + "…" : m.text, link: `/messages/${c.id}`,
    });
    return {
      id: row.id, at: row.created_at, body: m.text, masked: m.masked,
      notice: m.masked ? (c.booked ? "Links are hidden in chat to keep you safe from scams." : "Phone numbers, emails and links stay hidden until the worker is booked. Keep talking here: it protects you both.") : null,
    };
  });

  app.post("/v1/conversations/:id/read", { preHandler: requireUser }, async (req) => {
    const c = await loadConversation(db, (req.params as any).id, req.user!.id);
    await db.query(`INSERT INTO conversation_reads (conversation_id, user_id, last_read_at) VALUES ($1,$2,now())
                    ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at=now()`, [c.id, req.user!.id]);
    if (c.kind === "alerts") await db.query(`UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL AND kind IN ('job_alert','auto_applied')`, [req.user!.id]);
    else await db.query(`UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL AND kind='message' AND link=$2`, [req.user!.id, `/messages/${c.id}`]);
    return { ok: true };
  });

  app.post("/v1/conversations/:id/report", { preHandler: requireUser }, async (req) => {
    const me = req.user!.id;
    const b = z.object({ reason: z.enum(REASONS), note: z.string().trim().max(1000).optional(), block: z.boolean().default(true) }).parse(req.body);
    const c = await loadConversation(db, (req.params as any).id, me);
    const other = otherOf(c, me);
    if (!other.id) throw bad("You can't report Hourpay's alerts thread");
    await db.query(`INSERT INTO chat_reports (reporter_id, reported_id, conversation_id, reason, note) VALUES ($1,$2,$3,$4,$5)`, [me, other.id, c.id, b.reason, b.note ?? null]);
    if (b.block) await db.query(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [me, other.id]);
    return { ok: true, blocked: b.block };
  });

  app.post("/v1/conversations/:id/block", { preHandler: requireUser }, async (req) => {
    const me = req.user!.id;
    const { blocked } = z.object({ blocked: z.boolean() }).parse(req.body);
    const c = await loadConversation(db, (req.params as any).id, me);
    const other = otherOf(c, me);
    if (!other.id) throw bad("You can't block Hourpay's alerts thread");
    if (blocked) await db.query(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [me, other.id]);
    else await db.query(`DELETE FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2`, [me, other.id]);
    return { ok: true, blocked };
  });

  // Safety team: chat reports. status=open (default) or reviewed. Each comes with the chat (last 40 messages),
  // how often the reported person was reported before, and whether they're still active.
  app.get("/v1/admin/chat-reports", { preHandler: requireAdmin }, async (req) => {
    const { status } = z.object({ status: z.enum(["open", "reviewed"]).default("open") }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT r.*, a.name AS reporter_name, a.phone AS reporter_phone, b.name AS reported_name, b.phone AS reported_phone, b.status AS reported_status,
              j.id AS job_id, j.title AS job_title, j.area AS job_area, hb.name AS handler_name,
              (SELECT count(*)::int FROM chat_reports x WHERE x.reported_id=r.reported_id AND x.id <> r.id) AS prior_reports,
              (SELECT count(DISTINCT x.reporter_id)::int FROM chat_reports x WHERE x.reported_id=r.reported_id) AS distinct_reporters,
              EXISTS (SELECT 1 FROM engagements e WHERE e.job_id=c.job_id AND e.worker_id=c.worker_id AND e.status <> 'cancelled') AS booked,
              (CASE WHEN c.worker_id=r.reported_id THEN 'worker' ELSE 'hirer' END) AS reported_role
         FROM chat_reports r
         JOIN users a ON a.id=r.reporter_id JOIN users b ON b.id=r.reported_id
         JOIN conversations c ON c.id=r.conversation_id LEFT JOIN jobs j ON j.id=c.job_id LEFT JOIN users hb ON hb.id=r.handled_by
        WHERE r.status=$1 AND ($2::text IS NULL OR b.country=$2) ORDER BY r.created_at ${status === "open" ? "ASC" : "DESC"} LIMIT 100`, [status, adminCountry(req.query)]);
    const out = [];
    for (const r of rows) {
      const msgs = await db.query(`SELECT sender_id, body, masked, created_at FROM messages WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT 40`, [r.conversation_id]);
      out.push({
        id: r.id, reason: r.reason, note: r.note, status: r.status, createdAt: r.created_at,
        job: r.job_id ? { id: r.job_id, title: r.job_title, area: r.job_area } : null, booked: r.booked,
        reporter: { id: r.reporter_id, name: r.reporter_name, phone: r.reporter_phone },
        reported: { id: r.reported_id, name: r.reported_name, phone: r.reported_phone, status: r.reported_status, role: r.reported_role, priorReports: r.prior_reports, distinctReporters: r.distinct_reporters },
        outcome: r.outcome, resolution: r.resolution, handledBy: r.handler_name, handledAt: r.handled_at,
        messages: msgs.reverse().map((m) => ({ from: m.sender_id === r.reporter_id ? "reporter" : m.sender_id === r.reported_id ? "reported" : "hourpay", body: m.body, masked: m.masked, at: m.created_at })),
      });
    }
    return out;
  });

  // Decide a report: no action, a warning (texted and in the app), or suspension (signed out everywhere).
  // Every open report against the same person is closed with the same decision. The reporter is told it was reviewed.
  app.post("/v1/admin/chat-reports/:id/review", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({
      outcome: z.enum(["no_action", "warned", "suspended"]),
      note: z.string().trim().min(10, "Say what you found and why (at least 10 characters)").max(2000),
    }).parse(req.body);
    const r = await db.one(`SELECT r.*, u.phone AS reported_phone FROM chat_reports r JOIN users u ON u.id=r.reported_id WHERE r.id=$1`, [(req.params as any).id]);
    if (!r) throw notFound("Report");
    if (r.status !== "open") throw new ApiError(409, "already_reviewed", "Someone already reviewed this report");
    if (b.outcome === "suspended" && r.reported_id === req.user!.id) throw forbidden("You can't suspend your own account");
    if (b.outcome === "suspended" && config.adminPhones.includes(r.reported_phone)) throw forbidden("Founding admin accounts (ADMIN_PHONES) can't be suspended here");
    const closed = await db.tx(async (q) => {
      const ids = await q.query(
        `UPDATE chat_reports SET status='reviewed', outcome=$2, resolution=$3, handled_by=$4, handled_at=now()
          WHERE reported_id=$1 AND status='open' RETURNING id, reporter_id`, [r.reported_id, b.outcome, b.note, req.user!.id]);
      if (b.outcome === "suspended") {
        await q.query(`UPDATE users SET status='suspended', suspended_at=now(), suspended_reason=$2 WHERE id=$1`, [r.reported_id, `Chat report: ${b.note}`]);
        await q.query(`UPDATE refresh_tokens SET revoked=true WHERE user_id=$1`, [r.reported_id]);
      }
      await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`,
        [req.user!.id, `chat_report.${b.outcome}`, r.reported_id, JSON.stringify({ reports: ids.map((x: any) => x.id), note: b.note })]);
      return ids as { id: string; reporter_id: string }[];
    });
    if (b.outcome === "warned") {
      await notify(db, r.reported_id, {
        kind: "safety", ref: `warning:${r.id}`, outside: "always", critical: true,
        title: "A warning from Hourpay's Safety team",
        body: "We reviewed a report about your messages. Keep chats respectful, never ask for payment outside Hourpay, and follow the community rules. Another report may suspend your account.",
        link: "/support",
      });
    }
    for (const reporter of new Set(closed.map((x) => x.reporter_id))) {
      await notify(db, reporter, {
        kind: "safety", ref: `report_reviewed:${r.id}:${reporter}`,
        title: "We reviewed your report",
        body: b.outcome === "no_action" ? "Thanks for telling us. We looked into it and found no rule was broken. You can keep them blocked." : "Thanks for telling us. We've taken action. You can keep them blocked.",
        link: "/messages",
      });
    }
    return { ok: true, closed: closed.length, outcome: b.outcome };
  });
}
