import type { Db } from "../db.js";
import { config } from "../config.js";
import { sendSms, sendWhatsAppTemplate } from "./messaging.js";
import { templateText } from "./outreach.js";
import { sendPush } from "./push.js";

/**
 * Pages the 24/7 Safety on-call team (docs/10 §8) about urgent alerts: SMS and WhatsApp to the on-call phones
 * (SAFETY_ONCALL_PHONES, else ADMIN_PHONES) and a push to every staff account. Repeats every few minutes until someone
 * acknowledges the alert in Admin → Safety, up to MAX_PAGES times. Runs right after an alert is recorded (kick) and
 * from the 30 s sweep, so a missed kick is picked up within half a minute.
 */
export const URGENT_SAFETY = ["sos", "whatsapp_sos", "handshake_mismatch", "checkin_missed"];
const REPAGE_MIN = 5;
const MAX_PAGES = 4;

const LABEL: Record<string, string> = {
  sos: "SOS", whatsapp_sos: "SOS by WhatsApp", handshake_mismatch: "Door Handshake mismatch", checkin_missed: "Missed safety check-in",
};

export const oncallPhones = () => (config.safety.oncallPhones.length ? config.safety.oncallPhones : config.adminPhones);

let pagerDb: Db | null = null;
/** Called once at start-up so code inside a transaction can ask for a page after it commits. */
export function registerSafetyPager(db: Db) { pagerDb = db; }
/** Page soon (after the caller's transaction has committed). */
export function kickSafetyPager() {
  const db = pagerDb;
  if (!db) return;
  setTimeout(() => { pageSafetyOnCall(db).catch((e) => console.error("[safety] pager", e)); }, 500).unref?.();
}

let running = false;
export async function pageSafetyOnCall(db: Db) {
  if (running) return 0; // the sweep and a kick can overlap: one at a time
  running = true;
  try {
    const due = await db.query(
      `SELECT s.id, s.kind, s.note, s.created_at, s.page_count, u.name, u.phone, j.title, j.area
         FROM safety_events s
         LEFT JOIN users u ON u.id = s.user_id
         LEFT JOIN shifts sh ON sh.id = s.shift_id LEFT JOIN engagements e ON e.id = sh.engagement_id LEFT JOIN jobs j ON j.id = e.job_id
        WHERE s.status = 'open' AND s.kind = ANY($1::text[]) AND s.created_at > now() - interval '1 day'
          AND s.page_count < $2 AND (s.paged_at IS NULL OR s.paged_at < now() - make_interval(mins => $3))
        ORDER BY s.created_at LIMIT 20`,
      [URGENT_SAFETY, MAX_PAGES, REPAGE_MIN],
    );
    if (due.length === 0) return 0;
    const staff = await db.query(`SELECT id FROM users WHERE role='admin' AND status='active'`);
    for (const e of due) {
      // Claim it first, so two runs never page twice for the same round.
      const claimed = await db.one(
        `UPDATE safety_events SET paged_at=now(), page_count=page_count+1 WHERE id=$1 AND page_count=$2 RETURNING page_count`, [e.id, e.page_count]);
      if (!claimed) continue;
      const who = [e.name, e.phone].filter(Boolean).join(" ") || "unknown user";
      const where = e.title ? ` on "${e.title}"${e.area ? `, ${e.area}` : ""}` : "";
      const again = claimed.page_count > 1 ? ` STILL OPEN after ${Math.round((Date.now() - new Date(e.created_at).getTime()) / 60_000)} min.` : "";
      const link = `${config.webOrigin}/admin/safety/${e.id}`;
      const text = `Hourpay SAFETY: ${LABEL[e.kind] ?? e.kind} from ${who}${where}.${again} Call them now, then mark it handled: ${link}`;
      for (const phone of oncallPhones()) {
        await sendSms(phone, text).catch(() => {});
        await sendWhatsAppTemplate(phone.replace(/\D/g, ""), config.whatsapp.templates.update, [templateText(text)]).catch(() => {});
      }
      for (const s of staff) {
        await sendPush(db, s.id, { title: `Safety: ${LABEL[e.kind] ?? e.kind}`, body: `${who}${where}`, link: `/admin/safety/${e.id}`, tag: `safety-${e.id}` }).catch(() => 0);
      }
      console.warn(`[safety] paged on-call (${claimed.page_count}/${MAX_PAGES}) ${e.kind} ${e.id}`);
    }
    return due.length;
  } finally {
    running = false;
  }
}
