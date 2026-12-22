import type { Q } from "../db.js";
import { config } from "../config.js";
import { sendSms, sendWhatsAppTemplate } from "./messaging.js";

/**
 * Reaching a Hourpay user outside the app. WhatsApp comes first for those who said yes to it; SMS is the backup:
 *  - straight away if WhatsApp is off for them, the API refuses the message, or we already know they aren't on WhatsApp;
 *  - later, from the WhatsApp webhook, if Meta reports the message failed (see whatsappDeliveryFailed).
 * Login and PIN codes go the way the person chose (see codes.ts). Texts to people who aren't users (safety contacts,
 * guarantors) stay on SMS: see sendSms callers.
 */

/** After Meta says a number isn't on WhatsApp, use SMS for this long before trying WhatsApp again. */
const UNREACHABLE_RETRY_DAYS = 30;

/** Template parameters can't hold new lines, tabs or long runs of spaces, and the template already says "Hourpay". */
export const templateText = (body: string) =>
  body.replace(/^Hourpay:\s*/, "").replace(/[\r\n\t]+/g, " · ").replace(/ {4,}/g, "   ").trim().slice(0, 1000);

export async function textUser(
  q: Pick<Q, "one" | "query">, phone: string, body: string,
  o: { template?: { name: string; params: string[] }; urgent?: boolean } = {},
): Promise<"whatsapp" | "sms"> {
  const u = await q.one(
    `SELECT u.id, COALESCE(p.whatsapp, false) AS whatsapp,
            (u.whatsapp_unreachable_at IS NOT NULL AND u.whatsapp_unreachable_at > now() - make_interval(days => $2)) AS unreachable
       FROM users u LEFT JOIN notification_prefs p ON p.user_id=u.id WHERE u.phone=$1`, [phone, UNREACHABLE_RETRY_DAYS]);
  if (u?.whatsapp && !u.unreachable) {
    const t = o.template ?? { name: config.whatsapp.templates.update, params: [templateText(body)] };
    const r = await sendWhatsAppTemplate(phone.replace(/\D/g, ""), t.name, t.params);
    if (r.delivery !== "failed") {
      if (r.id) await q.query(`INSERT INTO outbound_messages (user_id, phone, wa_message_id, fallback_body) VALUES ($1,$2,$3,$4)`, [u.id, phone, r.id, body]);
      // Urgent safety and security notices also go by SMS, in case they're offline on WhatsApp.
      if (o.urgent) await sendSms(phone, body);
      return "whatsapp";
    }
  }
  await sendSms(phone, body);
  return "sms";
}

/**
 * Meta webhook status "failed" for a message we sent: text it by SMS instead (once), and if the number isn't on
 * WhatsApp (error 131026), use SMS for them for a while.
 */
export async function whatsappDeliveryFailed(q: Pick<Q, "one" | "query">, waMessageId: string, errorCode?: number) {
  const m = await q.one(
    `UPDATE outbound_messages SET status='failed', fallback_sent_at=now() WHERE wa_message_id=$1 AND fallback_sent_at IS NULL RETURNING phone, fallback_body, user_id`,
    [waMessageId]);
  if (!m) return false;
  if (errorCode === 131026 && m.user_id) await q.query(`UPDATE users SET whatsapp_unreachable_at=now() WHERE id=$1`, [m.user_id]);
  await sendSms(m.phone, m.fallback_body);
  return true;
}
