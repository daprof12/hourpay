import { adminCountry } from "./countries.js";
import { rulesFor } from "../lib/rules.js";
import { HOME, isCountry } from "../lib/countries.js";
import { crmInbound } from "./crm/core.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { ApiError, conflict, hmacHex, notFound, safeEqual, shortRef } from "../lib/util.js";
import { requireAdmin, requireUser } from "./auth.js";
import { templateText, whatsappDeliveryFailed } from "./outreach.js";
import { codeDeliveryFailed, whatsappCodesOn } from "./codes.js";
import { sendWhatsAppTemplate, sendWhatsAppText } from "./messaging.js";
import { kickSafetyPager } from "./safety-oncall.js";

/**
 * Customer support over WhatsApp (Meta WhatsApp Business Cloud API).
 *
 *  - Users message the Hourpay support number (or tap "Chat on WhatsApp" in the app → wa.me deep link).
 *  - Meta calls GET /webhooks/whatsapp once to verify, then POSTs every inbound message (signed X-Hub-Signature-256).
 *  - Each conversation becomes a ticket; agents reply from the admin console and replies go back over WhatsApp.
 *  - Safety words (SOS, help me, emergency…) are escalated to the Safety team and answered with 112 guidance at once.
 *  - Free-form replies are only allowed within 24 h of the user's last message (WhatsApp customer-service window).
 */
/** Words that make a support message an urgent Safety ticket (English + common Nigerian Pidgin). Err on the side of escalating. */
export const SAFETY_WORDS = new RegExp(
  "\\b(" +
    [
      "sos", "emergency", "help me", "danger(ous)?", "threat(en|ened|ening|s)?", "attack(ed|ing)?", "assault(ed)?",
      "beat(en|ing)? me", "hit me", "harass(ed|ing|ment)?", "touch(ed|ing) me", "stalk(ed|ing)?", "kidnap(ped)?",
      "rape(d)?", "robbery", "rob(bed)? me", "weapon", "gun", "knife", "cutlass", "lock(ed)? me", "scared",
      "not safe", "unsafe", "wan kill me", "dey follow me", "dem beat me", "i no safe",
    ].join("|") +
    ")\\b",
  "i",
);

export function verifyMetaSignature(rawBody: string, header: unknown): boolean {
  if (typeof header !== "string" || !header.startsWith("sha256=")) return false;
  return safeEqual(header.slice(7), hmacHex(config.whatsapp.appSecret, rawBody));
}

interface InboundMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  button?: { text: string };
  interactive?: { button_reply?: { title: string }; list_reply?: { title: string } };
}

function textOf(m: InboundMessage): string {
  return m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? `[${m.type} message]`;
}

async function reply(q: Q, ticketId: string, to: string, body: string, agentId: string | null, direction: "out" | "system" = "out", viaTemplate = false) {
  // Outside the 24 h window WhatsApp only delivers approved templates: the "update" template carries the text as {{1}}.
  const r = viaTemplate ? await sendWhatsAppTemplate(to, config.whatsapp.templates.update, [templateText(body)]) : await sendWhatsAppText(to, body);
  await q.query(
    `INSERT INTO support_messages (ticket_id, direction, body, wa_message_id, agent_id, delivery) VALUES ($1,$2,$3,$4,$5,$6)`,
    [ticketId, direction, body, r.id ?? null, agentId, r.delivery],
  );
  return r;
}

export async function handleInbound(db: Db, m: InboundMessage, profileName?: string) {
  const body = textOf(m);
  return db.tx(async (q) => {
    const dup = await q.one(`SELECT 1 FROM support_messages WHERE wa_message_id=$1`, [m.id]);
    if (dup) return { duplicate: true };
    let t = await q.one(`SELECT * FROM support_tickets WHERE wa_phone=$1 AND status='open' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [m.from]);
    const isNew = !t;
    if (!t) {
      const user = await q.one(`SELECT id FROM users WHERE phone=$1`, [`+${m.from}`]);
      t = await q.one(
        `INSERT INTO support_tickets (ref, user_id, wa_phone, wa_name) VALUES ($1,$2,$3,$4) RETURNING *`,
        [shortRef("HP"), user?.id ?? null, m.from, profileName ?? null],
      );
    }
    await q.query(
      `INSERT INTO support_messages (ticket_id, direction, body, wa_message_id) VALUES ($1,'in',$2,$3)`,
      [t.id, body, m.id],
    );
    await q.query(`UPDATE support_tickets SET last_inbound_at=now(), updated_at=now() WHERE id=$1`, [t.id]);

    if (SAFETY_WORDS.test(body)) {
      await q.query(`UPDATE support_tickets SET priority='urgent' WHERE id=$1`, [t.id]);
      await q.query(`INSERT INTO safety_events (user_id, kind, note) VALUES ($1,'whatsapp_sos',$2)`, [t.user_id, body.slice(0, 300)]);
      kickSafetyPager();
      await reply(q, t.id, m.from,
        "If you are in danger, call 112 now. Our Safety team has been alerted and will call you right away. " +
        "If you're on a job, you can also hold the SOS button in the Hourpay app.", null, "system");
    } else if (isNew) {
      await reply(q, t.id, m.from,
        `Hi${profileName ? ` ${profileName}` : ""}, thanks for contacting Hourpay support. Your ticket is ${t.ref}. ` +
        "An agent will reply here shortly. Never share your OTP, PIN or card details with anyone, including us.", null, "system");
    }
    return { ticketId: t.id, ref: t.ref, isNew };
  });
}

export function supportRoutes(app: FastifyInstance, db: Db) {
  // Meta webhook verification handshake.
  app.get("/webhooks/whatsapp", async (req, reply) => {
    const q = req.query as Record<string, string>;
    if (q["hub.mode"] === "subscribe" && q["hub.verify_token"] === config.whatsapp.verifyToken) {
      return reply.type("text/plain").send(q["hub.challenge"] ?? "");
    }
    throw new ApiError(403, "forbidden", "Verification failed");
  });

  app.post("/webhooks/whatsapp", async (req) => {
    const raw = (req as any).rawBody ?? "";
    if (!verifyMetaSignature(raw, req.headers["x-hub-signature-256"])) throw new ApiError(401, "bad_signature", "Invalid signature");
    const payload = req.body as any;
    let handled = 0;
    for (const entry of payload?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        const value = change?.value ?? {};
        const names = new Map<string, string>((value.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
        for (const m of value.messages ?? []) {
          await handleInbound(db, m, names.get(m.from));
          // A CRM contact replying (or texting STOP) stops their outreach and lands on their timeline.
          if (m.type === "text" && m.text?.body) await crmInbound(db, "whatsapp", `+${m.from}`, m.text.body).catch((e) => console.error("[crm] inbound", e));
          handled++;
        }
        // Delivery reports for messages we sent. A failed one is sent again by SMS.
        for (const st of value.statuses ?? []) {
          if (st?.status === "failed") { if (await codeDeliveryFailed(db, String(st.id)) || await whatsappDeliveryFailed(db, String(st.id), Number(st.errors?.[0]?.code) || undefined)) handled++; }
          else if (st?.status === "delivered" || st?.status === "read") {
            await db.query(`UPDATE outbound_messages SET status=$2 WHERE wa_message_id=$1 AND status <> 'failed'`, [String(st.id), st.status]);
          }
        }
      }
    }
    return { ok: true, handled }; // always 200 quickly so Meta doesn't retry
  });

  // No login needed: shown on the login screen and to suspended accounts, who can't open the app.
  app.get("/v1/support/public-contact", async () => ({
    whatsappUrl: `https://wa.me/${config.whatsapp.supportNumber}?text=${encodeURIComponent("Hello Hourpay support, I need help.")}`,
    supportNumber: `+${config.whatsapp.supportNumber}`,
    emergency: "112",
    whatsappCodes: whatsappCodesOn(), // offer sign-in and PIN codes on WhatsApp
  }));

  // Who runs Hourpay, for the Terms and Privacy pages. Until LEGAL_REVIEWED=true they show a "draft" notice.
  app.get("/v1/public/legal", async () => ({
    reviewed: process.env.LEGAL_REVIEWED === "true",
    company: process.env.LEGAL_ENTITY_NAME ?? null,         // registered company name, e.g. "Hourpay Technologies Ltd"
    rcNumber: process.env.LEGAL_RC_NUMBER ?? null,           // CAC registration number
    address: process.env.LEGAL_ADDRESS ?? null,
    privacyEmail: process.env.PRIVACY_EMAIL || config.site.email, // the data protection contact (info@ until a privacy address is set)
    contactEmail: config.site.email,
    updated: process.env.LEGAL_UPDATED ?? null,              // YYYY-MM-DD shown as "Last updated"
    supportWhatsapp: `+${config.whatsapp.supportNumber}`,
    fees: { employerPct: config.fees.employerBps / 100, workerPct: config.fees.workerBps / 100 },
  }));

  // Today's fees, for the app's wording ("Service fee (10%)"). A posted job carries its own rates in its cost/payment.
  app.get("/v1/public/fees", async (req) => {
    const c = String((req.query as any)?.country ?? HOME), { fees } = rulesFor(isCountry(c) ? c : HOME);
    return {
      employerPct: fees.employerBps / 100, workerPct: fees.workerBps / 100,
      trainingCommissionPct: config.training.commissionBps / 100, centreSharePct: config.vetting.centreShareBps / 100,
    };
  });

  // In-app: deep link that opens WhatsApp with a prefilled message carrying a non-sensitive reference.
  app.get("/v1/support/contact", { preHandler: requireUser }, async (req) => {
    const ref = req.user!.id.slice(0, 8).toUpperCase();
    const text = `Hello Hourpay support, I need help. (Account ref ${ref})`;
    return {
      whatsappUrl: `https://wa.me/${config.whatsapp.supportNumber}?text=${encodeURIComponent(text)}`,
      supportNumber: `+${config.whatsapp.supportNumber}`,
      emergency: "112",
    };
  });

  // ---- Admin console: support inbox ----
  app.get("/v1/admin/support/tickets", { preHandler: requireAdmin }, async (req) => {
    const status = (req.query as any)?.status ?? "open";
    return db.query(
      `SELECT t.*, (SELECT body FROM support_messages m WHERE m.ticket_id=t.id ORDER BY created_at DESC LIMIT 1) AS last_message,
              u.name AS user_name, u.kyc_level
         FROM support_tickets t LEFT JOIN users u ON u.id=t.user_id
        WHERE t.status=$1 AND ($2::text IS NULL OR u.country=$2) ORDER BY (t.priority='urgent') DESC, t.updated_at DESC LIMIT 100`,
      [status, adminCountry(req.query)],
    );
  });

  app.get("/v1/admin/support/tickets/:id/messages", { preHandler: requireAdmin }, async (req) => {
    const t = await db.one(`SELECT * FROM support_tickets WHERE id=$1`, [(req.params as any).id]);
    if (!t) throw notFound("Ticket");
    const messages = await db.query(`SELECT * FROM support_messages WHERE ticket_id=$1 ORDER BY created_at`, [t.id]);
    const windowOpen = !!t.last_inbound_at && Date.now() - new Date(t.last_inbound_at).getTime() < 24 * 3_600_000;
    return { ticket: t, messages, windowOpen };
  });

  app.post("/v1/admin/support/tickets/:id/reply", { preHandler: requireAdmin }, async (req) => {
    const { body } = z.object({ body: z.string().trim().min(1).max(4000) }).parse(req.body);
    return db.tx(async (q) => {
      const t = await q.one(`SELECT * FROM support_tickets WHERE id=$1 FOR UPDATE`, [(req.params as any).id]);
      if (!t) throw notFound("Ticket");
      const closed = !t.last_inbound_at || Date.now() - new Date(t.last_inbound_at).getTime() > 24 * 3_600_000;
      if (closed && body.length > 1000) throw conflict("template_too_long", "After 24 hours a reply goes as a template message: keep it under 1,000 characters, on one line");
      const r = await reply(q, t.id, t.wa_phone, body, req.user!.id, "out", closed);
      await q.query(`UPDATE support_tickets SET updated_at=now() WHERE id=$1`, [t.id]);
      await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'support.reply',$2,$3)`, [req.user!.id, t.id, JSON.stringify({ via: closed ? "template" : "text" })]);
      return { delivery: r.delivery, via: closed ? "template" : "text" };
    });
  });

  app.post("/v1/admin/support/tickets/:id/close", { preHandler: requireAdmin }, async (req) => {
    const r = await db.one(`UPDATE support_tickets SET status='closed', updated_at=now() WHERE id=$1 RETURNING id`, [(req.params as any).id]);
    if (!r) throw notFound("Ticket");
    await db.query(`INSERT INTO audit_log (actor_id, action, target) VALUES ($1,'support.close',$2)`, [req.user!.id, r.id]);
    return { ok: true };
  });

  app.post("/v1/admin/support/tickets/:id/reopen", { preHandler: requireAdmin }, async (req) => {
    const r = await db.one(`UPDATE support_tickets SET status='open', updated_at=now() WHERE id=$1 RETURNING id`, [(req.params as any).id]);
    if (!r) throw notFound("Ticket");
    await db.query(`INSERT INTO audit_log (actor_id, action, target) VALUES ($1,'support.reopen',$2)`, [req.user!.id, r.id]);
    return { ok: true };
  });
}
