import type { Db, Q } from "../../db.js";
import { config } from "../../config.js";
import { normalizeNgPhone, randomToken } from "../../lib/util.js";
import { sendEmail, sendSms, sendWhatsAppTemplate } from "../messaging.js";
import { notify } from "../notify.js";
import { templateText } from "../outreach.js";
import { APP_SEGMENTS, KIT_SEQUENCES, KIT_TEMPLATES, KIT_WORKFLOWS } from "./kit.js";
import { tagCrmLinks } from "../social/tracking.js";

/**
 * The CRM engine (docs/21-crm.md). Industry practice, sized for Hourpay:
 *  - consent per channel (NDPA 2023), a suppression list checked before every send, STOP/unsubscribe honoured at once;
 *  - SMS, WhatsApp and calls only 08:00–20:00 Lagos; at most one marketing message per contact every 48 hours;
 *  - merge fields must all be filled, or the message is skipped (never "Dear [Name]");
 *  - every send, open, click, reply and call lands on the contact's timeline and moves their lead score;
 *  - workflows (trigger → conditions → actions), sequences (cadences across email, WhatsApp, SMS, calls, LinkedIn)
 *    and campaigns (one-off broadcasts to a segment) all go through the same send path.
 */

export const B2B = new Set(["employer", "government", "ngo", "university", "training", "community", "campus", "media"]);
export const AUDIENCES = ["employer", "government", "ngo", "university", "training", "community", "campus", "media", "worker", "hirer"] as const;
export const LIFECYCLES = ["lead", "contacted", "qualified", "customer", "partner", "lost"] as const;
export const SEND_CHANNELS = ["email", "sms", "whatsapp"] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];
export const CAP_HOURS = 48;
const WINDOW = { from: 8, to: 20 }; // Lagos hours for SMS, WhatsApp and calls

export const apiBase = () => config.social.mediaBaseUrl.replace(/\/$/, "");
const lagosHour = (d: Date) => (d.getUTCHours() + 1) % 24;
export const inWindow = (channel: string, now = new Date()) =>
  channel === "email" || (lagosHour(now) >= WINDOW.from && lagosHour(now) < WINDOW.to);
/** The next 08:00 Lagos (07:00 UTC) after now. */
export function nextWindow(now = new Date()) {
  const d = new Date(now);
  d.setUTCHours(WINDOW.from - 1, 0, 0, 0);
  if (d <= now) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

export async function crmSettings(q: Q): Promise<Record<string, string>> {
  return Object.fromEntries((await q.query(`SELECT key, value FROM crm_settings`)).map((r) => [r.key, r.value]));
}

export const firstName = (name: string) => {
  const parts = String(name ?? "").trim().split(/\s+/);
  const titled = /^(mr|mrs|ms|miss|dr|prof|engr|chief|hon|pastor|rev|alhaji|alhaja|barr)\.?$/i.test(parts[0] ?? "");
  return (titled ? parts[1] : parts[0]) ?? "";
};

/** Fill {{fields}}. Anything left empty is reported, so the caller can skip instead of sending a broken message. */
export function render(t: { subject?: string | null; body: string }, vars: Record<string, string | null | undefined>) {
  const missing = new Set<string>();
  const fill = (s: string) => s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => {
    const v = vars[k];
    if (v === undefined || v === null || String(v).trim() === "") { missing.add(k); return ""; }
    return String(v);
  });
  return { subject: t.subject ? fill(t.subject) : null, body: fill(t.body), missing: [...missing] };
}

export async function varsFor(q: Q, c: any, extra: Record<string, string> = {}) {
  const s = await crmSettings(q);
  const org = c.org_id ? await q.one(`SELECT name FROM crm_orgs WHERE id=$1`, [c.org_id]) : null;
  // Messages are signed by the contact's owner unless Settings name a real sender (not the generic team name).
  const owner = c.owner_id ? await q.one<{ name: string | null }>(`SELECT name FROM users WHERE id=$1`, [c.owner_id]) : null;
  const generic = !s.senderName || /hourpay team/i.test(s.senderName);
  return {
    ...s,
    ...(generic && owner?.name ? { senderName: owner.name } : {}),
    name: c.name, firstName: firstName(c.name) || c.name, title: c.title, orgName: org?.name ?? null,
    state: c.state, city: c.city,
    link: `${s.website ?? config.payments.appUrl}`,
    ...extra,
  } as Record<string, string | null>;
}

export const addressFor = (c: any, channel: string) => (channel === "email" ? (c.email ? String(c.email).toLowerCase() : null) : c.phone ?? null);

export async function isSuppressed(q: Q, channel: string, address: string) {
  return !!(await q.one(`SELECT 1 FROM crm_suppressions WHERE address=$2 AND channel IN ($1,'all')`, [channel, address.toLowerCase()]));
}
export async function suppress(q: Q, channel: string, address: string, reason: string) {
  await q.query(`INSERT INTO crm_suppressions (channel, address, reason) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [channel, address.toLowerCase(), reason]);
}

/** Why we may not send marketing to this contact on this channel (null = allowed). */
export function consentBlock(c: any, channel: string): string | null {
  if (c.do_not_contact) return "Marked do not contact";
  if (channel === "email") {
    if (c.consent_email) return null;
    // B2B legitimate interest: a named business contact may get a relevant email with a one-click way out.
    if (B2B.has(c.audience) && ["business_contact", "form", "import"].includes(c.consent_basis ?? "")) return null;
    return "No email consent";
  }
  if (channel === "sms") return c.consent_sms ? null : "No SMS consent";
  if (channel === "whatsapp") return c.consent_whatsapp ? null : "No WhatsApp consent";
  return null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Branded HTML email (the kit's EmailKit look): logo header, body with tracked links, footer with address + unsubscribe. */
function emailHtml(body: string, token: string, links: string[], s: Record<string, string>) {
  const base = apiBase();
  let i = -1;
  const html = esc(body).replace(/https?:\/\/[^\s<)]+/g, () => {
    i++;
    return `<a href="${base}/v1/crm/t/c/${token}/${i}" style="color:#155e4b">${esc(links[i])}</a>`;
  }).replace(/\n/g, "<br>");
  return `<!doctype html><html><body style="margin:0;background:#f5f1e8;font-family:Inter,'Segoe UI',Roboto,Arial,sans-serif;color:#111412">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;border:1px solid #e3dccd">
<tr><td style="background:#0f4a3b;padding:18px 28px;border-radius:12px 12px 0 0"><img src="${esc(config.payments.appUrl)}/logo-dark.png" alt="Hourpay" height="28" style="display:block"></td></tr>
<tr><td style="padding:28px;font-size:15px;line-height:1.6">${html}</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #ece6d8;font-size:12px;color:#4a514c">${esc(s.postalAddress ?? "Hourpay")} · #EverySkillPays<br>
<a href="${base}/v1/crm/u/${token}" style="color:#4a514c">Unsubscribe</a> from Hourpay emails.</td></tr>
</table></td></tr></table><img src="${base}/v1/crm/t/o/${token}.gif" width="1" height="1" alt=""></body></html>`;
}

export interface SendOpts {
  template: { id?: string | null; subject?: string | null; body: string };
  channel: SendChannel;
  vars?: Record<string, string>;
  campaignId?: string; enrollmentId?: string; workflowId?: string;
  /** A reply the contact asked for (form acknowledgement): no frequency cap, no marketing footer on SMS. */
  transactional?: boolean;
  actor?: string | null;
  now?: Date;
}
export type SendResult = { status: "sent" | "logged" | "failed" | "skipped" | "deferred" | "capped"; reason?: string; messageId?: string };

/** The one send path for CRM contacts. Never throws for a contact-level reason: it reports it. */
export async function sendToContact(q: Q, c: any, o: SendOpts): Promise<SendResult> {
  const now = o.now ?? new Date();
  const to = addressFor(c, o.channel);
  if (!to) return { status: "skipped", reason: o.channel === "email" ? "No email address" : "No phone number" };
  const block = consentBlock(c, o.channel);
  if (block && !(o.transactional && !c.do_not_contact)) return { status: "skipped", reason: block };
  if (await isSuppressed(q, o.channel, to)) return { status: "skipped", reason: "Unsubscribed on this channel" };
  if (!inWindow(o.channel, now)) return { status: "deferred", reason: "Outside 08:00–20:00 Lagos" };
  if (!o.transactional) {
    const recent = await q.one(
      `SELECT 1 FROM crm_messages WHERE contact_id=$1 AND status IN ('sent','logged') AND sent_at > $2::timestamptz - make_interval(hours => $3) LIMIT 1`,
      [c.id, now.toISOString(), CAP_HOURS]);
    if (recent) return { status: "capped", reason: `Already messaged in the last ${CAP_HOURS} hours` };
  }
  const r = render(o.template, await varsFor(q, c, o.vars));
  if (r.missing.length) return { status: "skipped", reason: `Missing: ${r.missing.join(", ")}` };
  // Links to our site carry utm tags (source crm), so a visit or sign-up from this message is attributed to it.
  let body = tagCrmLinks(r.body, o.channel, o.campaignId ? `crm-${o.campaignId.slice(0, 8)}` : o.enrollmentId ? "crm-sequence" : o.workflowId ? "crm-automation" : "crm-direct");
  if (o.channel === "sms" && !o.transactional && !/reply stop/i.test(body)) body = `${body} Reply STOP to opt out`;
  const token = randomToken(18);
  const links = o.channel === "email" ? body.match(/https?:\/\/[^\s<)]+/g) ?? [] : [];
  const msg = await q.one(
    `INSERT INTO crm_messages (token, contact_id, campaign_id, enrollment_id, workflow_id, template_id, channel, to_addr, subject, body, links)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [token, c.id, o.campaignId ?? null, o.enrollmentId ?? null, o.workflowId ?? null, o.template.id ?? null, o.channel, to, r.subject, body, links]);
  let delivery: "sent" | "logged" | "failed";
  if (o.channel === "email") {
    const s = await crmSettings(q);
    const unsub = `${apiBase()}/v1/crm/u/${token}`;
    delivery = (await sendEmail({ to, subject: r.subject ?? "Hourpay", html: emailHtml(body, token, links, s), text: `${body}\n\n${s.postalAddress ?? ""}\nUnsubscribe: ${unsub}`, unsubscribeUrl: unsub, replyTo: s.senderEmail })).delivery;
  } else if (o.channel === "sms") {
    delivery = await sendSms(to, body);
  } else {
    delivery = (await sendWhatsAppTemplate(to.replace(/\D/g, ""), config.whatsapp.templates.update, [templateText(body)])).delivery;
  }
  await q.query(`UPDATE crm_messages SET status=$2, sent_at=CASE WHEN $2 <> 'failed' THEN now() END WHERE id=$1`, [msg!.id, delivery]);
  await q.query(
    `INSERT INTO crm_activities (contact_id, kind, direction, subject, body, template_id, message_id, automated, created_by, outcome)
     VALUES ($1,$2,'out',$3,$4,$5,$6,$7,$8,$9)`,
    [c.id, o.channel, r.subject ?? null, body, o.template.id ?? null, msg!.id, !o.actor, o.actor ?? null, delivery === "failed" ? "failed" : null]);
  if (delivery !== "failed") {
    await q.query(
      `UPDATE crm_contacts SET last_contacted_at=now(), first_contacted_at=COALESCE(first_contacted_at, now()), last_activity_at=now(),
              lifecycle = CASE WHEN lifecycle='lead' THEN 'contacted' ELSE lifecycle END, updated_at=now() WHERE id=$1`, [c.id]);
  }
  return { status: delivery, messageId: msg!.id };
}

export async function templateByKey(q: Q, key: string) {
  return q.one(`SELECT * FROM crm_templates WHERE key=$1 AND status='active'`, [key]);
}

export async function createTask(q: Q, t: { contactId?: string | null; dealId?: string | null; kind: string; title: string; body?: string | null; templateId?: string | null; dueAt: Date; ownerId?: string | null; automated?: boolean; actor?: string | null }) {
  return q.one(
    `INSERT INTO crm_activities (contact_id, deal_id, kind, subject, body, template_id, status, due_at, owner_id, automated, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,'open',$7,$8,$9,$10) RETURNING *`,
    [t.contactId ?? null, t.dealId ?? null, t.kind, t.title, t.body ?? null, t.templateId ?? null, t.dueAt.toISOString(), t.ownerId ?? null, t.automated ?? true, t.actor ?? null]);
}

/** Round robin: the admin with the fewest open leads and tasks. */
export async function assignOwner(q: Q, contactId: string) {
  const c = await q.one(`SELECT owner_id FROM crm_contacts WHERE id=$1`, [contactId]);
  if (!c || c.owner_id) return c?.owner_id ?? null;
  const pick = await q.one(
    `SELECT u.id FROM users u WHERE u.role='admin' AND u.status='active'
      ORDER BY (SELECT count(*) FROM crm_contacts c WHERE c.owner_id=u.id AND c.lifecycle IN ('lead','contacted','qualified'))
             + (SELECT count(*) FROM crm_activities a WHERE a.owner_id=u.id AND a.status='open'), u.created_at LIMIT 1`);
  if (!pick) return null;
  await q.query(`UPDATE crm_contacts SET owner_id=$2 WHERE id=$1 AND owner_id IS NULL`, [contactId, pick.id]);
  return pick.id as string;
}

const DECISION_MAKER = /\b(ceo|founder|co-founder|owner|director|head|manager|hr|human resources|commissioner|permanent secretary|perm sec|registrar|dean|coordinator|chairman|chairperson|md|gm|principal|vc|vice[- ]chancellor|pastor|imam|president)\b/i;
const AUDIENCE_FIT: Record<string, number> = { government: 25, employer: 20, ngo: 20, university: 20, training: 20, hirer: 15, community: 10, campus: 10, media: 10, worker: 5 };

/** Lead score 0–100: fit (who they are) + engagement (what they did) − staleness. Recomputed on every event. */
export async function scoreContact(q: Q, id: string) {
  const c = await q.one(`SELECT c.*, o.size FROM crm_contacts c LEFT JOIN crm_orgs o ON o.id=c.org_id WHERE c.id=$1`, [id]);
  if (!c) return 0;
  let s = AUDIENCE_FIT[c.audience] ?? 5;
  if (c.title && DECISION_MAKER.test(c.title)) s += 15;
  s += ({ "51-200": 5, "201-1000": 10, "1000+": 15 } as Record<string, number>)[c.size ?? ""] ?? 0;
  if (c.email) s += 5;
  if (c.phone) s += 5;
  if (c.source === "web_form" || c.source === "referral") s += 15;
  const e = await q.one(
    `SELECT count(*) FILTER (WHERE opened_at IS NOT NULL)::int AS opens, count(*) FILTER (WHERE clicked_at IS NOT NULL)::int AS clicks,
            count(*) FILTER (WHERE replied_at IS NOT NULL)::int AS replies FROM crm_messages WHERE contact_id=$1`, [id]);
  s += Math.min(3, e.opens) * 5 + Math.min(2, e.clicks) * 10 + (e.replies > 0 || c.replied_at ? 25 : 0);
  const a = await q.one(
    `SELECT count(*) FILTER (WHERE kind='meeting' AND status='done')::int AS meetings, count(*) FILTER (WHERE kind='call' AND outcome='connected')::int AS calls
       FROM crm_activities WHERE contact_id=$1`, [id]);
  s += Math.min(1, a.meetings) * 20 + Math.min(2, a.calls) * 5;
  if (c.last_activity_at && Date.now() - new Date(c.last_activity_at).getTime() > 30 * 86_400_000) s -= 15;
  if (c.lifecycle === "lost" || c.do_not_contact) s = Math.min(s, 10);
  s = Math.max(0, Math.min(100, s));
  await q.query(`UPDATE crm_contacts SET score=$2 WHERE id=$1`, [id, s]);
  if (s > (c.score ?? 0)) await fireWorkflows(q, "score_reached", { contactId: id, score: s });
  return s;
}

// ---------------------------------------------------------------------------------------------------------------
// Workflows

interface Ctx { contactId?: string | null; dealId?: string; pipeline?: string; stage?: string; outcome?: string | null; score?: number; recordKey?: string }

function matches(cond: any, c: any, ctx: Ctx) {
  if (cond.audience && c?.audience !== cond.audience) return false;
  if (cond.source && c?.source !== cond.source) return false;
  if (cond.pipeline && ctx.pipeline !== cond.pipeline) return false;
  if (cond.stage && ctx.stage !== cond.stage) return false;
  if (cond.outcome && ctx.outcome !== cond.outcome) return false;
  if (cond.score && (ctx.score ?? 0) < cond.score) return false;
  return true;
}

export async function stopSequences(q: Q, contactId: string, reason: string) {
  await q.query(`UPDATE crm_enrollments SET status='stopped', stop_reason=$2 WHERE contact_id=$1 AND status='active'`, [contactId, reason]);
}

export async function enroll(q: Q, sequenceId: string, contactId: string) {
  const r = await q.one(
    `INSERT INTO crm_enrollments (sequence_id, contact_id) VALUES ($1,$2) ON CONFLICT (sequence_id, contact_id) WHERE status='active' DO NOTHING RETURNING id`,
    [sequenceId, contactId]);
  return r?.id ?? null;
}

async function runActions(q: Q, wf: any, c: any, ctx: Ctx) {
  for (const a of wf.actions as any[]) {
    if (a.type === "assign" && c) c.owner_id = await assignOwner(q, c.id);
    else if (a.type === "send" && c) {
      let t = a.templateKey ? await templateByKey(q, a.templateKey) : null;
      if (t && !addressFor(c, t.channel) && a.fallbackKey) t = await templateByKey(q, a.fallbackKey);
      if (t && SEND_CHANNELS.includes(t.channel)) await sendToContact(q, c, { template: t, channel: t.channel, workflowId: wf.id, transactional: !!a.transactional });
    } else if (a.type === "task") {
      const t = a.templateKey ? await templateByKey(q, a.templateKey) : null;
      await createTask(q, { contactId: c?.id ?? null, dealId: ctx.dealId ?? null, kind: a.kind ?? "task", title: a.title, templateId: t?.id ?? null,
        dueAt: new Date(Date.now() + (a.dueHours ?? 24) * 3_600_000), ownerId: c?.owner_id ?? (ctx.dealId ? (await q.one(`SELECT owner_id FROM crm_deals WHERE id=$1`, [ctx.dealId]))?.owner_id : null) });
    } else if (a.type === "notify_owner" && c?.owner_id) {
      await notify(q, c.owner_id, { kind: "message", title: a.text ?? "CRM", body: `${c.name}${c.score ? ` · score ${c.score}` : ""}`, link: `/admin/crm/contacts/${c.id}`, ref: `crm:${wf.id}:${c.id}` });
    } else if (a.type === "tag" && c) {
      await q.query(`UPDATE crm_contacts SET tags = array(SELECT DISTINCT unnest(tags || ARRAY[$2]::text[])) WHERE id=$1`, [c.id, a.tag]);
    } else if (a.type === "lifecycle" && c) {
      const v = a.value === "auto_won" ? (c.audience === "employer" || c.audience === "hirer" ? "customer" : "partner") : a.value;
      await q.query(`UPDATE crm_contacts SET lifecycle=$2, updated_at=now() WHERE id=$1`, [c.id, v]);
    } else if (a.type === "stop_sequences" && c) await stopSequences(q, c.id, a.reason ?? "workflow");
    else if (a.type === "enroll" && c) {
      const s = await q.one(`SELECT id FROM crm_sequences WHERE key=$1 AND active`, [a.sequenceKey]);
      if (s) await enroll(q, s.id, c.id);
    }
  }
}

/** Run every active workflow for a trigger. Each rule fires once per record (crm_workflow_runs). */
export async function fireWorkflows(q: Q, trigger: string, ctx: Ctx) {
  const wfs = await q.query(`SELECT * FROM crm_workflows WHERE active AND trigger=$1`, [trigger]);
  if (!wfs.length) return 0;
  let contactId = ctx.contactId ?? null;
  if (!contactId && ctx.dealId) contactId = (await q.one(`SELECT contact_id FROM crm_deals WHERE id=$1`, [ctx.dealId]))?.contact_id ?? null;
  let fired = 0;
  for (const wf of wfs) {
    const c = contactId ? await q.one(`SELECT * FROM crm_contacts WHERE id=$1`, [contactId]) : null;
    if (!matches(wf.conditions ?? {}, c, ctx)) continue;
    const key = ctx.recordKey ?? (ctx.dealId ? `${ctx.dealId}:${ctx.stage}` : contactId ?? "");
    if (!key) continue;
    const ran = await q.one(`INSERT INTO crm_workflow_runs (workflow_id, record_key) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1 AS ok`, [wf.id, key]);
    if (!ran) continue;
    await runActions(q, wf, c, ctx);
    await q.query(`UPDATE crm_workflows SET runs=runs+1, last_run_at=now() WHERE id=$1`, [wf.id]);
    fired++;
  }
  return fired;
}

// ---------------------------------------------------------------------------------------------------------------
// Replies and opt-outs

const STOP = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|no thanks|remove me|opt ?out)\b/i;

/** A message came in from someone (WhatsApp webhook, or staff logging an email/SMS reply). */
export async function crmInbound(q: Q, channel: "whatsapp" | "sms" | "email", from: string, text: string) {
  let addr = from.trim();
  if (channel !== "email") { try { addr = normalizeNgPhone(addr); } catch { return null; } }
  const c = await q.one(channel === "email" ? `SELECT * FROM crm_contacts WHERE lower(email)=lower($1)` : `SELECT * FROM crm_contacts WHERE phone=$1`, [addr]);
  if (!c) return null;
  if (STOP.test(text ?? "")) {
    await suppress(q, channel, addr, `Replied "${String(text).trim().slice(0, 40)}"`);
    const col = channel === "email" ? "consent_email" : channel === "sms" ? "consent_sms" : "consent_whatsapp";
    await q.query(`UPDATE crm_contacts SET ${col}=false, updated_at=now() WHERE id=$1`, [c.id]);
    await stopSequences(q, c.id, "unsubscribed");
    await q.query(`INSERT INTO crm_activities (contact_id, kind, direction, subject, body, automated) VALUES ($1,'system','in',$2,$3,true)`,
      [c.id, `Opted out of ${channel}`, String(text).slice(0, 500)]);
    return { contactId: c.id, optedOut: true };
  }
  await q.query(`UPDATE crm_contacts SET replied_at=now(), last_activity_at=now(), updated_at=now() WHERE id=$1`, [c.id]);
  await q.query(`UPDATE crm_messages SET replied_at=now() WHERE id=(SELECT id FROM crm_messages WHERE contact_id=$1 AND channel=$2 ORDER BY created_at DESC LIMIT 1)`, [c.id, channel]);
  await q.query(`INSERT INTO crm_activities (contact_id, kind, direction, subject, body, automated) VALUES ($1,$2,'in','Reply',$3,true)`, [c.id, channel, String(text).slice(0, 2000)]);
  await stopSequences(q, c.id, "replied");
  await createTask(q, { contactId: c.id, kind: "task", title: `Reply from ${c.name}: respond`, dueAt: new Date(Date.now() + 2 * 3_600_000), ownerId: c.owner_id });
  await scoreContact(q, c.id);
  return { contactId: c.id, optedOut: false };
}

// ---------------------------------------------------------------------------------------------------------------
// Background: campaigns, sequences, time-based rules. Runs with the other sweeps (server.ts).

export async function campaignAudience(q: Q, target: any, limit = 5000) {
  if (target?.kind === "app") {
    const seg = APP_SEGMENTS[target.segment];
    return seg ? q.query(`${seg.sql} LIMIT ${limit}`) : [];
  }
  return q.query(
    `SELECT * FROM crm_contacts c WHERE NOT c.do_not_contact
        AND ($1::text IS NULL OR c.audience=$1) AND ($2::text IS NULL OR c.lifecycle=$2) AND ($3::text IS NULL OR c.state=$3)
        AND ($4::text IS NULL OR $4 = ANY(c.tags)) AND c.score >= COALESCE($5::int, 0) ORDER BY c.score DESC LIMIT ${limit}`,
    [target?.audience ?? null, target?.lifecycle ?? null, target?.state ?? null, target?.tag ?? null, target?.minScore ?? null]);
}

async function runCampaign(db: Db, camp: any, now: Date) {
  if (!inWindow(camp.channel, now)) return;
  const t = await db.one(`SELECT * FROM crm_templates WHERE id=$1`, [camp.template_id]);
  const people = await campaignAudience(db, camp.target);
  const done = new Set((await db.query(`SELECT COALESCE(contact_id, user_id) AS id FROM crm_messages WHERE campaign_id=$1`, [camp.id])).map((r) => r.id));
  let n = 0;
  for (const p of people) {
    if (done.has(p.id)) continue;
    if (n++ >= 200) return; // next sweep carries on
    if (camp.target?.kind === "app") {
      const token = randomToken(18);
      const blocked = p.phone && (await isSuppressed(db, camp.channel, p.phone));
      const body = render(t, { ...(await crmSettings(db)), firstName: firstName(p.name ?? "") || "there", ...(camp.variables ?? {}) }).body;
      const r = blocked ? null : await notify(db, p.id, { kind: "marketing", ref: `crm:${camp.id}`, title: camp.name, body, outside: "prefs" });
      await db.query(
        `INSERT INTO crm_messages (token, user_id, campaign_id, template_id, channel, to_addr, body, status, skip_reason, sent_at) VALUES ($1,$2,$3,$4,'app',$5,$6,$7,$8,now())`,
        [token, p.id, camp.id, t.id, p.phone ?? "", body, blocked ? "skipped" : "sent", blocked ? "Unsubscribed" : r && !r.channels.some((c) => c === "whatsapp" || c === "sms") ? "In-app only (their settings or quiet hours)" : null]);
      continue;
    }
    const r = await sendToContact(db, p, { template: t, channel: camp.channel, vars: camp.variables ?? {}, campaignId: camp.id, now });
    if (r.status === "skipped" || r.status === "capped" || r.status === "deferred") {
      await db.query(
        `INSERT INTO crm_messages (token, contact_id, campaign_id, template_id, channel, to_addr, body, status, skip_reason) VALUES ($1,$2,$3,$4,$5,$6,'', 'skipped', $7)`,
        [randomToken(18), p.id, camp.id, t.id, camp.channel, addressFor(p, camp.channel) ?? "", r.reason ?? r.status]);
    } else await scoreContact(db, p.id);
  }
  await db.query(`UPDATE crm_campaigns SET status='sent', finished_at=now() WHERE id=$1 AND status='sending'`, [camp.id]);
}

async function runEnrollment(db: Db, e: any, now: Date) {
  const seq = await db.one(`SELECT * FROM crm_sequences WHERE id=$1`, [e.sequence_id]);
  const c = await db.one(`SELECT * FROM crm_contacts WHERE id=$1`, [e.contact_id]);
  const steps = (seq?.steps ?? []) as any[];
  if (!seq?.active || !c || c.do_not_contact || ["customer", "partner", "lost"].includes(c.lifecycle) || e.step >= steps.length) {
    await db.query(`UPDATE crm_enrollments SET status=$2, stop_reason=$3 WHERE id=$1`, [e.id, e.step >= steps.length ? "completed" : "stopped", e.step >= steps.length ? null : "not eligible"]);
    return;
  }
  const step = steps[e.step];
  const key = String(step.templateKey ?? "").replace("{audience}", c.audience);
  const t = (step.templateId ? await db.one(`SELECT * FROM crm_templates WHERE id=$1`, [step.templateId]) : null)
    ?? (await templateByKey(db, key)) ?? (await templateByKey(db, String(step.templateKey ?? "").replace("{audience}", "employer")));
  if (["call", "linkedin", "task"].includes(step.channel)) {
    if (!inWindow("call", now) && step.channel === "call") { await db.query(`UPDATE crm_enrollments SET next_at=$2 WHERE id=$1`, [e.id, nextWindow(now).toISOString()]); return; }
    await createTask(db, {
      contactId: c.id, kind: step.channel === "task" ? "task" : step.channel, templateId: t?.id ?? null, ownerId: c.owner_id, dueAt: now,
      title: `${seq.name}: step ${e.step + 1} · ${step.channel === "call" ? "call" : step.channel === "linkedin" ? "send on LinkedIn" : "to do"}${step.note ? ` (${step.note})` : ""}`,
      body: t ? render(t, await varsFor(db, c)).body : null,
    });
  } else if (t) {
    const r = await sendToContact(db, c, { template: t, channel: step.channel, enrollmentId: e.id, now });
    if (r.status === "deferred" || r.status === "capped") {
      await db.query(`UPDATE crm_enrollments SET next_at=$2 WHERE id=$1`, [e.id, (r.status === "deferred" ? nextWindow(now) : new Date(now.getTime() + 12 * 3_600_000)).toISOString()]);
      return;
    }
    if (r.status === "skipped") {
      await db.query(`INSERT INTO crm_activities (contact_id, kind, subject, body, automated) VALUES ($1,'system',$2,$3,true)`, [c.id, `${seq.name}: step ${e.step + 1} skipped`, r.reason ?? ""]);
    }
  }
  const next = e.step + 1;
  if (next >= steps.length) {
    await db.query(`UPDATE crm_enrollments SET step=$2, status='completed' WHERE id=$1`, [e.id, next]);
  } else {
    const at = new Date(new Date(e.created_at).getTime() + Number(steps[next].delayDays ?? 0) * 86_400_000);
    await db.query(`UPDATE crm_enrollments SET step=$2, next_at=$3 WHERE id=$1`, [e.id, next, (at > now ? at : now).toISOString()]);
  }
}

export async function runCrm(db: Db, now = new Date()) {
  await db.query(`UPDATE crm_campaigns SET status='sending', started_at=now() WHERE status='scheduled' AND scheduled_at <= $1`, [now.toISOString()]);
  for (const camp of await db.query(`SELECT * FROM crm_campaigns WHERE status='sending' ORDER BY started_at LIMIT 5`)) await runCampaign(db, camp, now);

  for (const e of await db.query(`SELECT * FROM crm_enrollments WHERE status='active' AND next_at <= $1 ORDER BY next_at LIMIT 100`, [now.toISOString()])) {
    await runEnrollment(db, e, now);
  }

  // Time-based rules.
  for (const wf of await db.query(`SELECT * FROM crm_workflows WHERE active AND trigger IN ('lead_uncontacted','no_reply','deal_rotting')`)) {
    const days = Number(wf.conditions?.days ?? 1);
    const rows = wf.trigger === "lead_uncontacted"
      ? await db.query(`SELECT id FROM crm_contacts WHERE lifecycle='lead' AND first_contacted_at IS NULL AND NOT do_not_contact AND created_at < $1::timestamptz - make_interval(days => $2) LIMIT 100`, [now.toISOString(), days])
      : wf.trigger === "no_reply"
        ? await db.query(`SELECT id FROM crm_contacts WHERE lifecycle='contacted' AND replied_at IS NULL AND first_contacted_at < $1::timestamptz - make_interval(days => $2) LIMIT 100`, [now.toISOString(), days])
        : await db.query(`SELECT d.id, d.stage, d.pipeline FROM crm_deals d JOIN crm_stages s ON s.pipeline=d.pipeline AND s.key=d.stage
                           WHERE s.outcome IS NULL AND d.stage_changed_at < $1::timestamptz - make_interval(days => s.rot_days) LIMIT 100`, [now.toISOString()]);
    for (const r of rows) {
      if (wf.trigger === "deal_rotting") await fireWorkflows(db, "deal_rotting", { dealId: r.id, stage: r.stage, pipeline: r.pipeline, recordKey: `${r.id}:${r.stage}:rot` });
      else await fireWorkflows(db, wf.trigger, { contactId: r.id });
    }
  }
}

/** Load the kit's templates, sequences and automations. Idempotent: staff edits are kept. */
export async function seedCrm(q: Q) {
  // One query per list: a hosted database is a network trip away, and this runs at every start.
  const rows = "FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t(r, n) ORDER BY n";
  await q.query(`INSERT INTO crm_templates (key, channel, audience, name, subject, body, source)
    SELECT r->>'key', r->>'channel', r->>'audience', r->>'name', r->>'subject', r->>'body', 'kit' ${rows}
    ON CONFLICT (key) DO UPDATE SET name=EXCLUDED.name, subject=EXCLUDED.subject, body=EXCLUDED.body WHERE crm_templates.source='kit' AND crm_templates.updated_at = crm_templates.created_at`, [JSON.stringify(KIT_TEMPLATES)]);
  await q.query(`INSERT INTO crm_sequences (key, name, audience, steps) SELECT r->>'key', r->>'name', r->>'audience', r->'steps' ${rows} ON CONFLICT (key) DO NOTHING`, [JSON.stringify(KIT_SEQUENCES)]);
  await q.query(`INSERT INTO crm_workflows (key, name, trigger, conditions, actions) SELECT r->>'key', r->>'name', r->>'trigger', r->'conditions', r->'actions' ${rows} ON CONFLICT (key) DO NOTHING`, [JSON.stringify(KIT_WORKFLOWS)]);
}
