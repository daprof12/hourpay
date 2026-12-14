import { smsProviders } from "../messaging.js";
import { cleanAcquisition } from "../social/tracking.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db, Q } from "../../db.js";
import { ApiError, bad, conflict, notFound, normalizeNgPhone } from "../../lib/util.js";
import { requireAdmin } from "../auth.js";
import { canGenerateCopy, generateTemplates } from "../ai.js";
import { BRAND_RULES, brandGuard } from "../social/kit.js";
import { APP_SEGMENTS } from "./kit.js";
import {
  AUDIENCES, LIFECYCLES, SEND_CHANNELS, addressFor, assignOwner, campaignAudience, consentBlock, createTask, crmInbound, enroll, fireWorkflows,
  isSuppressed, render, scoreContact, seedCrm, sendToContact, stopSequences, suppress, varsFor,
} from "./core.js";

const audit = (q: Q, actor: string, action: string, target: string, detail?: object) =>
  q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`, [actor, action, target, detail ? JSON.stringify(detail) : null]);

const n = (v: unknown) => Number(v ?? 0);
const phoneOrNull = (p?: string | null) => {
  if (!p || !p.trim()) return null;
  try { return normalizeNgPhone(p); } catch { throw bad("That phone number doesn't look right. Use a Nigerian number, e.g. 0803 123 4567"); }
};

const contactView = (c: any) => ({
  id: c.id, name: c.name, title: c.title, email: c.email, phone: c.phone, orgId: c.org_id, orgName: c.org_name ?? null, audience: c.audience,
  lifecycle: c.lifecycle, source: c.source, sourceDetail: c.source_detail, score: c.score, ownerId: c.owner_id, ownerName: c.owner_name ?? null,
  state: c.state, city: c.city, tags: c.tags ?? [], notes: c.notes, userId: c.user_id,
  consent: { email: c.consent_email, sms: c.consent_sms, whatsapp: c.consent_whatsapp, calls: c.consent_calls, basis: c.consent_basis, at: c.consent_at },
  doNotContact: c.do_not_contact, firstContactedAt: c.first_contacted_at, lastContactedAt: c.last_contacted_at, lastActivityAt: c.last_activity_at,
  repliedAt: c.replied_at, createdAt: c.created_at,
  grade: c.score >= 70 ? "hot" : c.score >= 40 ? "warm" : "cold",
});
const dealView = (d: any) => ({
  id: d.id, pipeline: d.pipeline, stage: d.stage, title: d.title, orgId: d.org_id, orgName: d.org_name ?? null, contactId: d.contact_id, contactName: d.contact_name ?? null,
  valueKobo: n(d.value_kobo), expectedClose: d.expected_close, ownerId: d.owner_id, ownerName: d.owner_name ?? null, lostReason: d.lost_reason,
  stageChangedAt: d.stage_changed_at, closedAt: d.closed_at, createdAt: d.created_at, rotting: !!d.rotting,
});
const actView = (a: any) => ({
  id: a.id, contactId: a.contact_id, contactName: a.contact_name ?? null, dealId: a.deal_id, kind: a.kind, direction: a.direction, subject: a.subject, body: a.body,
  outcome: a.outcome, status: a.status, dueAt: a.due_at, doneAt: a.done_at, ownerId: a.owner_id, ownerName: a.owner_name ?? null, templateId: a.template_id,
  automated: a.automated, createdAt: a.created_at, phone: a.phone ?? null,
});
const tplView = (t: any) => ({ id: t.id, key: t.key, channel: t.channel, audience: t.audience, name: t.name, subject: t.subject, body: t.body, source: t.source, status: t.status, flags: t.flags ?? [], updatedAt: t.updated_at });

const ContactIn = z.object({
  name: z.string().trim().min(2).max(120), title: z.string().max(120).nullable().optional(), email: z.string().trim().email().max(200).nullable().optional().or(z.literal("")),
  phone: z.string().max(30).nullable().optional(), orgId: z.string().uuid().nullable().optional(), orgName: z.string().trim().max(160).optional(),
  orgType: z.enum(["company", "government", "ngo", "university", "training", "community", "media", "other"]).optional(),
  audience: z.enum(AUDIENCES).optional(), lifecycle: z.enum(LIFECYCLES).optional(), source: z.enum(["web_form", "import", "manual", "app", "referral", "event", "social"]).optional(),
  sourceDetail: z.string().max(200).nullable().optional(), state: z.string().max(60).nullable().optional(), city: z.string().max(60).nullable().optional(),
  tags: z.array(z.string().max(30)).max(20).optional(), notes: z.string().max(4000).nullable().optional(), ownerId: z.string().uuid().nullable().optional(),
  consentEmail: z.boolean().optional(), consentSms: z.boolean().optional(), consentWhatsapp: z.boolean().optional(), consentCalls: z.boolean().optional(),
  consentBasis: z.enum(["form", "business_contact", "verbal", "import"]).nullable().optional(), doNotContact: z.boolean().optional(),
});

async function orgFor(q: Q, name?: string, type?: string, state?: string | null) {
  if (!name) return null;
  const o = await q.one(
    `INSERT INTO crm_orgs (name, type, state) VALUES ($1, COALESCE($2,'company'), $3) ON CONFLICT (lower(name)) DO UPDATE SET updated_at=now() RETURNING id`,
    [name, type ?? null, state ?? null]);
  return o!.id as string;
}

/** Create a contact, or return the existing one (same email or phone): never two records for one person. */
export async function upsertContact(q: Q, b: z.infer<typeof ContactIn>, actor: string | null): Promise<{ contact: any; created: boolean }> {
  const email = b.email ? b.email.toLowerCase() : null;
  const phone = phoneOrNull(b.phone);
  if (!email && !phone) throw bad("Add an email or a phone number");
  const dup = await q.one(`SELECT * FROM crm_contacts WHERE ($1::text IS NOT NULL AND lower(email)=$1) OR ($2::text IS NOT NULL AND phone=$2) LIMIT 1`, [email, phone]);
  if (dup) return { contact: dup, created: false };
  const orgId = b.orgId ?? (await orgFor(q, b.orgName, b.orgType, b.state));
  const anyConsent = b.consentEmail || b.consentSms || b.consentWhatsapp || b.consentCalls || b.consentBasis;
  const user = phone ? await q.one(`SELECT id FROM users WHERE phone=$1`, [phone]) : null;
  const c = await q.one(
    `INSERT INTO crm_contacts (org_id, user_id, name, title, email, phone, audience, lifecycle, source, source_detail, state, city, tags, notes, owner_id,
                               consent_email, consent_sms, consent_whatsapp, consent_calls, consent_basis, consent_at, do_not_contact)
     VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7,'employer'),COALESCE($8,'lead'),COALESCE($9,'manual'),$10,$11,$12,COALESCE($13::text[],'{}'),$14,$15,
             COALESCE($16,false),COALESCE($17,false),COALESCE($18,false),COALESCE($19,false),$20, CASE WHEN $21 THEN now() END, COALESCE($22,false)) RETURNING *`,
    [orgId, user?.id ?? null, b.name, b.title ?? null, email, phone, b.audience ?? null, b.lifecycle ?? null, b.source ?? null, b.sourceDetail ?? null,
      b.state ?? null, b.city ?? null, b.tags ?? null, b.notes ?? null, b.ownerId ?? null,
      b.consentEmail ?? null, b.consentSms ?? null, b.consentWhatsapp ?? null, b.consentCalls ?? null, b.consentBasis ?? null, !!anyConsent, b.doNotContact ?? null]);
  await q.query(`INSERT INTO crm_activities (contact_id, kind, subject, created_by, automated) VALUES ($1,'system',$2,$3,$4)`,
    [c!.id, `Added (${c!.source})`, actor, !actor]);
  await scoreContact(q, c!.id);
  return { contact: await q.one(`SELECT * FROM crm_contacts WHERE id=$1`, [c!.id]), created: true };
}

export const TemplateGenZ = z.object({ channel: z.enum(["email", "sms", "whatsapp", "call"]), audience: z.string().max(20), angle: z.string().max(300).optional(), count: z.number().int().min(1).max(4).default(2) });
let crmTemplateGen: ((b: z.infer<typeof TemplateGenZ>, by: string) => Promise<any[]>) | null = null;
/** Generate CRM templates (needs Claude): the same as Admin → CRM → Templates → Generate. */
export const generateCrmTemplates = (b: z.infer<typeof TemplateGenZ>, by: string) => crmTemplateGen!(b, by);

export function crmRoutes(app: FastifyInstance, db: Db) {
  app.addHook("onReady", async () => { await seedCrm(db); });

  // ---------------------------------------------------------------- Public: partner enquiry form, tracking, unsubscribe
  app.post("/v1/public/partner-enquiry", async (req) => {
    const b = z.object({
      name: z.string().trim().min(2).max(120), organisation: z.string().trim().min(2).max(160), title: z.string().trim().max(120).optional(),
      email: z.string().trim().email().max(200).optional().or(z.literal("")), phone: z.string().max(30).optional().or(z.literal("")),
      interest: z.enum(["employer", "government", "ngo", "university", "training", "community", "media"]), state: z.string().max(60).optional(),
      message: z.string().trim().max(2000).optional(), consent: z.literal(true, { message: "Please agree to be contacted" }),
      website: z.string().max(0).optional(), // honeypot: people never see it, bots fill it
      utm: z.string().max(120).optional(),
      acquisition: z.record(z.string(), z.string().max(120)).optional(), // first-touch utm tags kept by the site
    }).parse(req.body);
    const acq = cleanAcquisition(b.acquisition ?? (b.utm ? { source: b.utm } : null));
    const viaSocial = acq && ["social", "paid", "cpc", "ads"].includes(acq.medium ?? "");
    const ip = String(req.ip ?? "");
    const hits = await db.one(`SELECT count(*)::int AS n FROM crm_form_hits WHERE ip=$1 AND at > now() - interval '1 hour'`, [ip]);
    if (hits.n >= 5) throw new ApiError(429, "too_many", "Too many enquiries from this connection. Please try again later");
    await db.query(`INSERT INTO crm_form_hits (ip) VALUES ($1)`, [ip]);
    const { contact, created } = await db.tx(async (q) => {
      const r = await upsertContact(q, {
        name: b.name, title: b.title ?? null, email: b.email || null, phone: b.phone || null, orgName: b.organisation,
        orgType: b.interest === "employer" ? "company" : b.interest === "media" ? "media" : b.interest,
        audience: b.interest, source: viaSocial ? "social" : "web_form",
        sourceDetail: acq ? [acq.source, acq.medium, acq.campaign].filter(Boolean).join(" / ") : "landing page", state: b.state ?? null,
        consentEmail: !!b.email, consentWhatsapp: !!b.phone, consentCalls: !!b.phone, consentSms: false, consentBasis: "form",
      }, null);
      if (!r.created) {
        await q.query(`UPDATE crm_contacts SET consent_email = consent_email OR $2, consent_whatsapp = consent_whatsapp OR $3, consent_calls = consent_calls OR $3,
                         consent_basis='form', consent_at=now(), last_activity_at=now() WHERE id=$1`, [r.contact.id, !!b.email, !!b.phone]);
      }
      if (acq) await q.query(`UPDATE crm_contacts SET acquisition=COALESCE(acquisition, $2) WHERE id=$1`, [r.contact.id, JSON.stringify(acq)]);
      await q.query(`INSERT INTO crm_activities (contact_id, kind, direction, subject, body, automated) VALUES ($1,'form','in','Partner enquiry from the website',$2,true)`,
        [r.contact.id, b.message ?? ""]);
      return r;
    });
    await fireWorkflows(db, "form_submitted", { contactId: contact.id, recordKey: `${contact.id}:form:${new Date().toISOString().slice(0, 13)}` });
    if (created) await fireWorkflows(db, "contact_created", { contactId: contact.id });
    await scoreContact(db, contact.id);
    return { ok: true };
  });

  const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  app.get("/v1/crm/t/o/:file", async (req, reply) => {
    const token = String((req.params as any).file).replace(/\.gif$/, "");
    const m = await db.one(`UPDATE crm_messages SET opened_at=COALESCE(opened_at, now()) WHERE token=$1 AND opened_at IS NULL RETURNING contact_id`, [token]);
    if (m?.contact_id) await scoreContact(db, m.contact_id);
    reply.header("Cache-Control", "no-store").type("image/gif");
    return reply.send(GIF);
  });
  app.get("/v1/crm/t/c/:token/:i", async (req, reply) => {
    const { token, i } = req.params as { token: string; i: string };
    const m = await db.one(`SELECT id, contact_id, links FROM crm_messages WHERE token=$1`, [token]);
    const url = m?.links?.[Number(i)];
    if (!url || !/^https?:\/\//.test(url)) throw notFound("Link");
    await db.query(`UPDATE crm_messages SET clicked_at=COALESCE(clicked_at, now()), opened_at=COALESCE(opened_at, now()) WHERE id=$1`, [m.id]);
    if (m.contact_id) {
      await db.query(`UPDATE crm_contacts SET last_activity_at=now() WHERE id=$1`, [m.contact_id]);
      await scoreContact(db, m.contact_id);
    }
    return reply.redirect(url, 302);
  });
  const unsubPage = (msg: string, form = "") => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hourpay</title></head>
<body style="font-family:Inter,Segoe UI,Arial,sans-serif;background:#f5f1e8;color:#111412;display:grid;place-items:center;min-height:100vh;margin:0">
<div style="background:#fff;border:1px solid #e3dccd;border-radius:12px;padding:28px;max-width:420px"><h1 style="font-size:20px;margin:0 0 8px">Hourpay emails</h1><p>${msg}</p>${form}</div></body></html>`;
  app.get("/v1/crm/u/:token", async (req, reply) => {
    const m = await db.one(`SELECT to_addr, unsubscribed_at FROM crm_messages WHERE token=$1 AND channel='email'`, [(req.params as any).token]);
    reply.type("text/html");
    if (!m) return unsubPage("This link has expired.");
    if (m.unsubscribed_at) return unsubPage("You're unsubscribed. We won't email you again.");
    return unsubPage("Stop all emails from Hourpay to this address?",
      `<form method="post"><button style="background:#0f4a3b;color:#fff;border:0;border-radius:8px;padding:10px 18px;font:inherit;cursor:pointer">Unsubscribe</button></form>`);
  });
  app.post("/v1/crm/u/:token", async (req, reply) => {
    const token = (req.params as any).token;
    const m = await db.one(`UPDATE crm_messages SET unsubscribed_at=COALESCE(unsubscribed_at, now()) WHERE token=$1 AND channel='email' RETURNING contact_id, to_addr`, [token]);
    if (m) {
      await suppress(db, "email", m.to_addr, "Unsubscribe link");
      if (m.contact_id) {
        await db.query(`UPDATE crm_contacts SET consent_email=false, updated_at=now() WHERE id=$1`, [m.contact_id]);
        await stopSequences(db, m.contact_id, "unsubscribed");
        await db.query(`INSERT INTO crm_activities (contact_id, kind, direction, subject, automated) VALUES ($1,'system','in','Unsubscribed from email',true)`, [m.contact_id]);
      }
    }
    reply.type("text/html");
    return unsubPage("Done: you're unsubscribed. We won't email you again.");
  });

  // ---------------------------------------------------------------- Dashboard
  app.get("/v1/admin/crm/dashboard", { preHandler: requireAdmin }, async () => {
    const stages = await db.query(
      `SELECT s.pipeline, s.key, s.name, s.position, s.probability, s.outcome, count(d.id)::int AS deals, COALESCE(sum(d.value_kobo),0)::bigint AS value
         FROM crm_stages s LEFT JOIN crm_deals d ON d.pipeline=s.pipeline AND d.stage=s.key GROUP BY s.pipeline, s.key ORDER BY s.pipeline, s.position`);
    const life = await db.query(`SELECT lifecycle, count(*)::int AS n FROM crm_contacts GROUP BY lifecycle`);
    const sources = await db.query(`SELECT source, count(*)::int AS n FROM crm_contacts WHERE created_at > now() - interval '30 days' GROUP BY source ORDER BY n DESC`);
    const tasks = await db.one(
      `SELECT count(*) FILTER (WHERE due_at < now())::int AS overdue, count(*) FILTER (WHERE due_at >= now() AND due_at < now() + interval '1 day')::int AS today,
              count(*)::int AS open FROM crm_activities WHERE status='open'`);
    const speed = await db.one(
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_contacted_at - created_at)) AS median_sec
         FROM crm_contacts WHERE first_contacted_at IS NOT NULL AND created_at > now() - interval '90 days'`);
    const msgs = await db.one(
      `SELECT count(*) FILTER (WHERE status IN ('sent','logged'))::int AS sent, count(*) FILTER (WHERE opened_at IS NOT NULL)::int AS opened,
              count(*) FILTER (WHERE clicked_at IS NOT NULL)::int AS clicked, count(*) FILTER (WHERE replied_at IS NOT NULL)::int AS replied,
              count(*) FILTER (WHERE unsubscribed_at IS NOT NULL)::int AS unsubscribed, count(*) FILTER (WHERE status='skipped')::int AS skipped
         FROM crm_messages WHERE created_at > now() - interval '30 days' AND contact_id IS NOT NULL`);
    const closed = await db.one(
      `SELECT count(*) FILTER (WHERE s.outcome='won')::int AS won, count(*) FILTER (WHERE s.outcome='lost')::int AS lost
         FROM crm_deals d JOIN crm_stages s ON s.pipeline=d.pipeline AND s.key=d.stage WHERE d.closed_at > now() - interval '90 days'`);
    const hot = await db.query(
      `SELECT c.*, o.name AS org_name FROM crm_contacts c LEFT JOIN crm_orgs o ON o.id=c.org_id
        WHERE c.lifecycle IN ('lead','contacted','qualified') AND NOT c.do_not_contact ORDER BY c.score DESC, c.created_at DESC LIMIT 8`);
    const pipelines: Record<string, any> = {};
    for (const s of stages) {
      const p = (pipelines[s.pipeline] ??= { key: s.pipeline, stages: [], openValueKobo: 0, weightedKobo: 0, openDeals: 0 });
      p.stages.push({ key: s.key, name: s.name, probability: s.probability, outcome: s.outcome, deals: s.deals, valueKobo: n(s.value) });
      if (!s.outcome) { p.openValueKobo += n(s.value); p.weightedKobo += Math.round((n(s.value) * s.probability) / 100); p.openDeals += s.deals; }
    }
    return {
      pipelines: Object.values(pipelines), lifecycle: Object.fromEntries(life.map((l) => [l.lifecycle, l.n])), sources30d: sources,
      tasks, medianFirstResponseMin: speed?.median_sec ? Math.round(Number(speed.median_sec) / 60) : null, messages30d: msgs,
      winRate90d: closed.won + closed.lost ? closed.won / (closed.won + closed.lost) : null, won90d: closed.won, lost90d: closed.lost,
      hot: hot.map(contactView), aiEnabled: canGenerateCopy(),
    };
  });

  // ---------------------------------------------------------------- Contacts and organisations
  app.get("/v1/admin/crm/contacts", { preHandler: requireAdmin }, async (req) => {
    const f = z.object({
      q: z.string().max(100).optional(), lifecycle: z.string().max(20).optional(), audience: z.string().max(20).optional(), owner: z.string().max(40).optional(),
      grade: z.enum(["hot", "warm", "cold"]).optional(), sort: z.enum(["score", "recent", "name"]).default("score"),
    }).parse(req.query ?? {});
    const like = f.q ? `%${f.q.toLowerCase()}%` : null;
    const rows = await db.query(
      `SELECT c.*, o.name AS org_name, u.name AS owner_name FROM crm_contacts c LEFT JOIN crm_orgs o ON o.id=c.org_id LEFT JOIN users u ON u.id=c.owner_id
        WHERE ($1::text IS NULL OR lower(c.name) LIKE $1 OR lower(COALESCE(c.email,'')) LIKE $1 OR COALESCE(c.phone,'') LIKE $1 OR lower(COALESCE(o.name,'')) LIKE $1)
          AND ($2::text IS NULL OR c.lifecycle=$2) AND ($3::text IS NULL OR c.audience=$3)
          AND ($4::text IS NULL OR ($4='me' AND c.owner_id=$7) OR ($4='none' AND c.owner_id IS NULL) OR c.owner_id::text=$4)
          AND ($5::text IS NULL OR ($5='hot' AND c.score>=70) OR ($5='warm' AND c.score>=40 AND c.score<70) OR ($5='cold' AND c.score<40))
        ORDER BY ${f.sort === "recent" ? "COALESCE(c.last_activity_at, c.created_at) DESC" : f.sort === "name" ? "c.name" : "c.score DESC, c.created_at DESC"} LIMIT $6`,
      [like, f.lifecycle ?? null, f.audience ?? null, f.owner ?? null, f.grade ?? null, 300, (req as any).user.id]);
    return rows.map(contactView);
  });

  app.post("/v1/admin/crm/contacts", { preHandler: requireAdmin }, async (req) => {
    const b = ContactIn.parse(req.body);
    const r = await db.tx((q) => upsertContact(q, { consentBasis: "business_contact", ...b }, req.user!.id));
    if (!r.created) throw conflict("duplicate", "Someone with that email or phone is already in the CRM", { id: r.contact.id });
    await fireWorkflows(db, "contact_created", { contactId: r.contact.id });
    await audit(db, req.user!.id, "crm.contact_create", r.contact.id);
    return contactView(r.contact);
  });

  // Import from a spreadsheet (the web app parses the CSV). Duplicates are merged, never doubled.
  app.post("/v1/admin/crm/contacts/import", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({
      rows: z.array(ContactIn.partial({ name: true }).extend({ name: z.string().max(120).optional() })).min(1).max(2000),
      audience: z.enum(AUDIENCES).optional(), tag: z.string().max(30).optional(), basis: z.enum(["business_contact", "import", "form", "verbal"]).default("import"),
      sequenceId: z.string().uuid().optional(),
    }).parse(req.body);
    let created = 0, merged = 0;
    const errors: { row: number; error: string }[] = [];
    for (const [i, r] of b.rows.entries()) {
      try {
        if (!r.name || r.name.trim().length < 2) throw bad("Name is missing");
        const res = await db.tx((q) => upsertContact(q, {
          ...r, name: r.name!, audience: r.audience ?? b.audience, source: "import", consentBasis: r.consentBasis ?? b.basis, tags: [...(r.tags ?? []), ...(b.tag ? [b.tag] : [])],
        } as any, req.user!.id));
        if (res.created) { created++; await fireWorkflows(db, "contact_created", { contactId: res.contact.id }); } else merged++;
        if (b.sequenceId) await enroll(db, b.sequenceId, res.contact.id);
      } catch (e: any) {
        errors.push({ row: i + 1, error: e?.message ?? "Invalid row" });
      }
    }
    await audit(db, req.user!.id, "crm.import", "contacts", { created, merged, errors: errors.length });
    return { created, merged, errors: errors.slice(0, 50) };
  });

  app.get("/v1/admin/crm/contacts/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const c = await db.one(`SELECT c.*, o.name AS org_name, u.name AS owner_name FROM crm_contacts c LEFT JOIN crm_orgs o ON o.id=c.org_id LEFT JOIN users u ON u.id=c.owner_id WHERE c.id=$1`, [id]);
    if (!c) throw notFound("Contact");
    const timeline = await db.query(
      `SELECT a.*, u.name AS owner_name FROM crm_activities a LEFT JOIN users u ON u.id=COALESCE(a.owner_id, a.created_by)
        WHERE a.contact_id=$1 OR a.deal_id IN (SELECT id FROM crm_deals WHERE contact_id=$1) ORDER BY COALESCE(a.done_at, a.created_at) DESC LIMIT 200`, [id]);
    const deals = await db.query(`SELECT d.*, o.name AS org_name FROM crm_deals d LEFT JOIN crm_orgs o ON o.id=d.org_id WHERE d.contact_id=$1 ORDER BY d.created_at DESC`, [id]);
    const enrollments = await db.query(
      `SELECT e.*, s.name, jsonb_array_length(s.steps) AS total FROM crm_enrollments e JOIN crm_sequences s ON s.id=e.sequence_id WHERE e.contact_id=$1 ORDER BY e.created_at DESC`, [id]);
    const messages = await db.query(
      `SELECT id, channel, subject, status, skip_reason, sent_at, opened_at, clicked_at, replied_at, unsubscribed_at, created_at FROM crm_messages WHERE contact_id=$1 ORDER BY created_at DESC LIMIT 50`, [id]);
    const supp = await db.query(`SELECT channel, reason, created_at FROM crm_suppressions WHERE address = ANY($1)`, [[c.email?.toLowerCase(), c.phone].filter(Boolean)]);
    const app = c.user_id ? await db.one(
      `SELECT u.id, u.name, u.kyc_level, (SELECT count(*)::int FROM jobs j WHERE j.hirer_id=u.id) AS jobs, (SELECT count(*)::int FROM engagements e WHERE e.worker_id=u.id) AS shifts
         FROM users u WHERE u.id=$1`, [c.user_id]) : null;
    return {
      ...contactView(c), timeline: timeline.map(actView), deals: deals.map(dealView), suppressions: supp,
      enrollments: enrollments.map((e) => ({ id: e.id, sequenceId: e.sequence_id, name: e.name, step: e.step, total: e.total, status: e.status, stopReason: e.stop_reason, nextAt: e.next_at })),
      messages: messages.map((m) => ({ id: m.id, channel: m.channel, subject: m.subject, status: m.status, skipReason: m.skip_reason, sentAt: m.sent_at, openedAt: m.opened_at, clickedAt: m.clicked_at, repliedAt: m.replied_at, unsubscribedAt: m.unsubscribed_at })),
      canSend: Object.fromEntries(SEND_CHANNELS.map((ch) => [ch, !addressFor(c, ch) ? (ch === "email" ? "No email address" : "No phone number") : consentBlock(c, ch)])),
      appAccount: app ? { id: app.id, name: app.name, verified: app.kyc_level >= 1, jobsPosted: app.jobs, shifts: app.shifts } : null,
    };
  });

  app.patch("/v1/admin/crm/contacts/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = ContactIn.partial().parse(req.body);
    const c = await db.one(`SELECT * FROM crm_contacts WHERE id=$1`, [id]);
    if (!c) throw notFound("Contact");
    const orgId = b.orgName !== undefined ? await orgFor(db, b.orgName || undefined, b.orgType, b.state ?? c.state) : b.orgId;
    const cols: Record<string, unknown> = {
      name: b.name, title: b.title, email: b.email === "" ? null : b.email?.toLowerCase(), phone: b.phone === undefined ? undefined : phoneOrNull(b.phone), org_id: orgId,
      audience: b.audience, lifecycle: b.lifecycle, state: b.state, city: b.city, tags: b.tags, notes: b.notes, owner_id: b.ownerId,
      consent_email: b.consentEmail, consent_sms: b.consentSms, consent_whatsapp: b.consentWhatsapp, consent_calls: b.consentCalls, consent_basis: b.consentBasis,
      do_not_contact: b.doNotContact,
    };
    const set = Object.entries(cols).filter(([, v]) => v !== undefined);
    if (!set.length) throw bad("Nothing to change");
    const consentChanged = ["consent_email", "consent_sms", "consent_whatsapp", "consent_calls", "consent_basis"].some((k) => cols[k] !== undefined);
    try {
      await db.query(`UPDATE crm_contacts SET ${set.map(([k], i) => `${k}=$${i + 2}`).join(", ")}${consentChanged ? ", consent_at=now()" : ""}, updated_at=now() WHERE id=$1`, [id, ...set.map(([, v]) => v)]);
    } catch (e: any) {
      if (/unique/i.test(e?.message ?? "")) throw conflict("duplicate", "Another contact already has that email or phone");
      throw e;
    }
    if (b.doNotContact) await stopSequences(db, id, "do not contact");
    if (b.lifecycle && b.lifecycle !== c.lifecycle) {
      await db.query(`INSERT INTO crm_activities (contact_id, kind, subject, created_by) VALUES ($1,'stage',$2,$3)`, [id, `Lifecycle: ${c.lifecycle} → ${b.lifecycle}`, req.user!.id]);
      if (["customer", "partner", "lost"].includes(b.lifecycle)) await stopSequences(db, id, b.lifecycle);
    }
    await scoreContact(db, id);
    await audit(db, req.user!.id, "crm.contact_update", id, Object.fromEntries(set.map(([k]) => [k, true])));
    return contactView(await db.one(`SELECT c.*, o.name AS org_name FROM crm_contacts c LEFT JOIN crm_orgs o ON o.id=c.org_id WHERE c.id=$1`, [id]));
  });

  app.get("/v1/admin/crm/orgs", { preHandler: requireAdmin }, async () =>
    (await db.query(
      `SELECT o.*, (SELECT count(*)::int FROM crm_contacts c WHERE c.org_id=o.id) AS contacts,
              (SELECT COALESCE(sum(value_kobo),0)::bigint FROM crm_deals d JOIN crm_stages s ON s.pipeline=d.pipeline AND s.key=d.stage WHERE d.org_id=o.id AND s.outcome IS NULL) AS open_value
         FROM crm_orgs o ORDER BY o.name LIMIT 500`)).map((o) => ({ id: o.id, name: o.name, type: o.type, industry: o.industry, size: o.size, state: o.state, city: o.city, website: o.website, contacts: o.contacts, openValueKobo: n(o.open_value) })));
  app.patch("/v1/admin/crm/orgs/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({ name: z.string().min(2).max(160).optional(), type: z.string().max(20).optional(), industry: z.string().max(80).nullable().optional(),
      size: z.enum(["1-10", "11-50", "51-200", "201-1000", "1000+"]).nullable().optional(), state: z.string().max(60).nullable().optional(), website: z.string().max(200).nullable().optional() }).parse(req.body);
    const set = Object.entries({ name: b.name, type: b.type, industry: b.industry, size: b.size, state: b.state, website: b.website }).filter(([, v]) => v !== undefined);
    if (!set.length) throw bad("Nothing to change");
    await db.query(`UPDATE crm_orgs SET ${set.map(([k], i) => `${k}=$${i + 2}`).join(", ")}, updated_at=now() WHERE id=$1`, [id, ...set.map(([, v]) => v)]);
    for (const c of await db.query(`SELECT id FROM crm_contacts WHERE org_id=$1`, [id])) await scoreContact(db, c.id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Activities: notes, calls, meetings, tasks
  app.post("/v1/admin/crm/activities", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({
      contactId: z.string().uuid().optional(), dealId: z.string().uuid().optional(), kind: z.enum(["note", "call", "meeting", "task", "email", "sms", "whatsapp", "linkedin"]),
      subject: z.string().max(200).optional(), body: z.string().max(5000).optional(),
      outcome: z.enum(["connected", "no_answer", "voicemail", "busy", "wrong_number", "callback", "not_interested"]).optional(),
      dueAt: z.string().datetime({ offset: true }).optional(), ownerId: z.string().uuid().optional(), direction: z.enum(["in", "out"]).optional(),
      followUpAt: z.string().datetime({ offset: true }).optional(), templateId: z.string().uuid().optional(),
    }).parse(req.body);
    if (!b.contactId && !b.dealId) throw bad("Pick a contact or a deal");
    const open = b.kind === "task" || (!!b.dueAt && !b.outcome);
    const a = await db.one(
      `INSERT INTO crm_activities (contact_id, deal_id, kind, direction, subject, body, outcome, status, due_at, done_at, owner_id, template_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [b.contactId ?? null, b.dealId ?? null, b.kind, b.direction ?? (["call", "email", "sms", "whatsapp", "linkedin"].includes(b.kind) ? "out" : null), b.subject ?? null, b.body ?? null,
        b.outcome ?? null, open ? "open" : "done", b.dueAt ?? null, open ? null : new Date().toISOString(), b.ownerId ?? req.user!.id, b.templateId ?? null, req.user!.id]);
    if (b.contactId && !open) {
      const touch = ["call", "email", "sms", "whatsapp", "meeting", "linkedin"].includes(b.kind) && b.direction !== "in";
      await db.query(
        `UPDATE crm_contacts SET last_activity_at=now() ${touch ? ", last_contacted_at=now(), first_contacted_at=COALESCE(first_contacted_at, now()), lifecycle=CASE WHEN lifecycle='lead' THEN 'contacted' ELSE lifecycle END" : ""} WHERE id=$1`,
        [b.contactId]);
      if (b.outcome === "wrong_number") await db.query(`UPDATE crm_contacts SET consent_calls=false WHERE id=$1`, [b.contactId]);
      if (b.outcome === "not_interested") { await db.query(`UPDATE crm_contacts SET lifecycle='lost' WHERE id=$1`, [b.contactId]); await stopSequences(db, b.contactId, "not interested"); }
      if (b.outcome === "connected" || b.kind === "meeting") await stopSequences(db, b.contactId, "talking");
      if (b.outcome === "callback" || b.followUpAt) {
        const c = await db.one(`SELECT owner_id FROM crm_contacts WHERE id=$1`, [b.contactId]);
        await createTask(db, { contactId: b.contactId, kind: "call", title: "Call back", dueAt: new Date(b.followUpAt ?? Date.now() + 86_400_000), ownerId: c?.owner_id ?? req.user!.id, automated: false, actor: req.user!.id });
      }
      await scoreContact(db, b.contactId);
    }
    return actView(a);
  });

  app.patch("/v1/admin/crm/activities/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({ status: z.enum(["done", "cancelled", "open"]).optional(), dueAt: z.string().datetime({ offset: true }).optional(), ownerId: z.string().uuid().optional(),
      outcome: z.enum(["connected", "no_answer", "voicemail", "busy", "wrong_number", "callback", "not_interested"]).optional(), body: z.string().max(5000).optional() }).parse(req.body);
    const a = await db.one(
      `UPDATE crm_activities SET status=COALESCE($2,status), due_at=COALESCE($3,due_at), owner_id=COALESCE($4,owner_id), outcome=COALESCE($5,outcome),
              body=CASE WHEN $6::text IS NULL THEN body ELSE concat_ws(E'\n\n', body, $6) END, done_at=CASE WHEN $2='done' THEN now() ELSE done_at END WHERE id=$1 RETURNING *`,
      [id, b.status ?? null, b.dueAt ?? null, b.ownerId ?? null, b.outcome ?? null, b.body ?? null]);
    if (!a) throw notFound("Task");
    if (a.contact_id && b.status === "done") {
      const touch = ["call", "linkedin", "email", "whatsapp", "sms", "meeting"].includes(a.kind);
      await db.query(
        `UPDATE crm_contacts SET last_activity_at=now() ${touch ? ", last_contacted_at=now(), first_contacted_at=COALESCE(first_contacted_at, now()), lifecycle=CASE WHEN lifecycle='lead' THEN 'contacted' ELSE lifecycle END" : ""} WHERE id=$1`,
        [a.contact_id]);
      if (b.outcome === "connected") await stopSequences(db, a.contact_id, "talking");
      if (b.outcome === "not_interested") { await db.query(`UPDATE crm_contacts SET lifecycle='lost' WHERE id=$1`, [a.contact_id]); await stopSequences(db, a.contact_id, "not interested"); }
      if (b.outcome === "callback") await createTask(db, { contactId: a.contact_id, kind: "call", title: "Call back", dueAt: new Date(Date.now() + 86_400_000), ownerId: a.owner_id, automated: false, actor: req.user!.id });
      await scoreContact(db, a.contact_id);
    }
    return actView(a);
  });

  // Tasks and the call list: mine or everyone's, overdue first.
  app.get("/v1/admin/crm/tasks", { preHandler: requireAdmin }, async (req) => {
    const f = z.object({ who: z.enum(["me", "all"]).default("me"), kind: z.string().max(20).optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT a.*, c.name AS contact_name, c.phone, u.name AS owner_name FROM crm_activities a LEFT JOIN crm_contacts c ON c.id=a.contact_id LEFT JOIN users u ON u.id=a.owner_id
        WHERE a.status='open' AND ($1='all' OR a.owner_id=$2 OR a.owner_id IS NULL) AND ($3::text IS NULL OR a.kind=$3) ORDER BY a.due_at NULLS LAST LIMIT 300`,
      [f.who, req.user!.id, f.kind ?? null]);
    return rows.map(actView);
  });

  // Inbound reply logged by staff (an email or SMS reply), same effect as a WhatsApp reply.
  app.post("/v1/admin/crm/contacts/:id/reply", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({ channel: z.enum(["email", "sms", "whatsapp"]), text: z.string().min(1).max(4000) }).parse(req.body);
    const c = await db.one(`SELECT email, phone FROM crm_contacts WHERE id=$1`, [id]);
    if (!c) throw notFound("Contact");
    const addr = b.channel === "email" ? c.email : c.phone;
    if (!addr) throw bad(b.channel === "email" ? "This contact has no email" : "This contact has no phone");
    return (await crmInbound(db, b.channel, addr, b.text)) ?? { ok: false };
  });

  // Send one message now from a template (or edited text), through the same consent and suppression checks.
  app.post("/v1/admin/crm/contacts/:id/send", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({ templateId: z.string().uuid().optional(), channel: z.enum(SEND_CHANNELS), subject: z.string().max(200).optional(), body: z.string().min(2).max(6000).optional(),
      vars: z.record(z.string(), z.string().max(200)).optional() }).parse(req.body);
    const c = await db.one(`SELECT * FROM crm_contacts WHERE id=$1`, [id]);
    if (!c) throw notFound("Contact");
    const t = b.templateId ? await db.one(`SELECT * FROM crm_templates WHERE id=$1`, [b.templateId]) : null;
    if (!t && !b.body) throw bad("Pick a template or write the message");
    const template = { id: t?.id ?? null, subject: b.subject ?? t?.subject ?? null, body: b.body ?? t!.body };
    if (b.channel === "email" && !template.subject) throw bad("Add a subject");
    const r = await sendToContact(db, c, { template, channel: b.channel, vars: b.vars, actor: req.user!.id });
    if (r.status === "skipped" || r.status === "deferred" || r.status === "capped") throw conflict(`not_sent_${r.status}`, r.reason ?? "Not sent");
    await scoreContact(db, id);
    await audit(db, req.user!.id, "crm.send", id, { channel: b.channel, status: r.status });
    return r;
  });

  // Fill a template for a contact (what they'd receive), with any fields still missing.
  app.post("/v1/admin/crm/templates/:id/preview", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({ contactId: z.string().uuid().optional(), vars: z.record(z.string(), z.string().max(200)).optional() }).parse(req.body ?? {});
    const t = await db.one(`SELECT * FROM crm_templates WHERE id=$1`, [id]);
    if (!t) throw notFound("Template");
    const c = b.contactId ? await db.one(`SELECT * FROM crm_contacts WHERE id=$1`, [b.contactId]) : { name: "Adaeze Okafor", title: "HR Manager", state: "Lagos", city: "Ikeja", org_id: null };
    const vars = await varsFor(db, c, b.vars ?? {});
    if (!b.contactId) vars.orgName = vars.orgName ?? "Sample Company Ltd";
    return render(t, vars);
  });

  // ---------------------------------------------------------------- Deals and pipelines
  app.get("/v1/admin/crm/deals", { preHandler: requireAdmin }, async (req) => {
    const f = z.object({ pipeline: z.enum(["employers", "partnerships"]).default("employers") }).parse(req.query ?? {});
    const stages = await db.query(`SELECT * FROM crm_stages WHERE pipeline=$1 ORDER BY position`, [f.pipeline]);
    const deals = await db.query(
      `SELECT d.*, o.name AS org_name, c.name AS contact_name, u.name AS owner_name, (s.outcome IS NULL AND d.stage_changed_at < now() - make_interval(days => s.rot_days)) AS rotting
         FROM crm_deals d JOIN crm_stages s ON s.pipeline=d.pipeline AND s.key=d.stage LEFT JOIN crm_orgs o ON o.id=d.org_id
         LEFT JOIN crm_contacts c ON c.id=d.contact_id LEFT JOIN users u ON u.id=d.owner_id
        WHERE d.pipeline=$1 AND (s.outcome IS NULL OR d.closed_at > now() - interval '60 days') ORDER BY d.updated_at DESC`, [f.pipeline]);
    return { stages: stages.map((s) => ({ key: s.key, name: s.name, probability: s.probability, outcome: s.outcome, rotDays: s.rot_days })), deals: deals.map(dealView) };
  });

  const DealIn = z.object({
    pipeline: z.enum(["employers", "partnerships"]), stage: z.string().max(30).optional(), title: z.string().trim().min(2).max(160),
    contactId: z.string().uuid().nullable().optional(), orgId: z.string().uuid().nullable().optional(), valueKobo: z.number().int().min(0).max(1e13).optional(),
    expectedClose: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), ownerId: z.string().uuid().nullable().optional(), lostReason: z.string().max(300).nullable().optional(),
  });
  app.post("/v1/admin/crm/deals", { preHandler: requireAdmin }, async (req) => {
    const b = DealIn.parse(req.body);
    const stage = b.stage ?? "new";
    if (!(await db.one(`SELECT 1 FROM crm_stages WHERE pipeline=$1 AND key=$2`, [b.pipeline, stage]))) throw bad("Unknown stage");
    const c = b.contactId ? await db.one(`SELECT org_id, owner_id FROM crm_contacts WHERE id=$1`, [b.contactId]) : null;
    const d = await db.one(
      `INSERT INTO crm_deals (pipeline, stage, title, contact_id, org_id, value_kobo, expected_close, owner_id) VALUES ($1,$2,$3,$4,$5,COALESCE($6,0),$7,$8) RETURNING *`,
      [b.pipeline, stage, b.title, b.contactId ?? null, b.orgId ?? c?.org_id ?? null, b.valueKobo ?? null, b.expectedClose ?? null, b.ownerId ?? c?.owner_id ?? req.user!.id]);
    await db.query(`INSERT INTO crm_activities (contact_id, deal_id, kind, subject, created_by) VALUES ($1,$2,'stage',$3,$4)`, [b.contactId ?? null, d!.id, `Deal opened: ${b.title}`, req.user!.id]);
    if (b.contactId) await db.query(`UPDATE crm_contacts SET lifecycle=CASE WHEN lifecycle IN ('lead','contacted') THEN 'qualified' ELSE lifecycle END WHERE id=$1`, [b.contactId]);
    await audit(db, req.user!.id, "crm.deal_create", d!.id);
    return dealView(d);
  });

  app.patch("/v1/admin/crm/deals/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = DealIn.partial().parse(req.body);
    const d = await db.one(`SELECT * FROM crm_deals WHERE id=$1`, [id]);
    if (!d) throw notFound("Deal");
    let outcome: string | null = null;
    if (b.stage && b.stage !== d.stage) {
      const s = await db.one(`SELECT * FROM crm_stages WHERE pipeline=$1 AND key=$2`, [d.pipeline, b.stage]);
      if (!s) throw bad("Unknown stage");
      if (s.outcome === "lost" && !b.lostReason && !d.lost_reason) throw bad("Say why it was lost (it helps the next pitch)");
      outcome = s.outcome;
    }
    const cols: Record<string, unknown> = { stage: b.stage, title: b.title, contact_id: b.contactId, org_id: b.orgId, value_kobo: b.valueKobo, expected_close: b.expectedClose, owner_id: b.ownerId, lost_reason: b.lostReason };
    const set = Object.entries(cols).filter(([, v]) => v !== undefined);
    if (!set.length) throw bad("Nothing to change");
    const stageMoved = b.stage && b.stage !== d.stage;
    const row = await db.one(
      `UPDATE crm_deals SET ${set.map(([k], i) => `${k}=$${i + 2}`).join(", ")}${stageMoved ? `, stage_changed_at=now(), closed_at=${outcome ? "now()" : "NULL"}` : ""}, updated_at=now() WHERE id=$1 RETURNING *`,
      [id, ...set.map(([, v]) => v)]);
    if (stageMoved) {
      await db.query(`INSERT INTO crm_activities (contact_id, deal_id, kind, subject, body, created_by) VALUES ($1,$2,'stage',$3,$4,$5)`,
        [row.contact_id, id, `${d.title}: ${d.stage} → ${b.stage}`, b.lostReason ?? null, req.user!.id]);
      await fireWorkflows(db, "stage_changed", { dealId: id, pipeline: d.pipeline, stage: b.stage, outcome });
      if (row.contact_id) await scoreContact(db, row.contact_id);
    }
    await audit(db, req.user!.id, "crm.deal_update", id, b);
    return dealView(row);
  });

  // ---------------------------------------------------------------- Templates (kit, AI, staff)
  app.get("/v1/admin/crm/templates", { preHandler: requireAdmin }, async (req) => {
    const f = z.object({ channel: z.string().max(20).optional(), status: z.enum(["active", "pending", "archived"]).optional() }).parse(req.query ?? {});
    return (await db.query(`SELECT * FROM crm_templates WHERE status=COALESCE($2,'active') AND ($1::text IS NULL OR channel=$1) ORDER BY channel, source, name`, [f.channel ?? null, f.status ?? null])).map(tplView);
  });
  const TplIn = z.object({ channel: z.enum(["email", "sms", "whatsapp", "call", "linkedin"]), audience: z.string().max(20), name: z.string().min(2).max(120),
    subject: z.string().max(200).nullable().optional(), body: z.string().min(5).max(8000), status: z.enum(["active", "archived"]).optional() });
  const smsCheck = (ch: string, body: string) => { if (ch === "sms" && body.replace(/\{\{\w+\}\}/g, "x".repeat(20)).length > 160) throw bad("An SMS must be 160 characters or fewer (links count as about 20)"); };
  app.post("/v1/admin/crm/templates", { preHandler: requireAdmin }, async (req) => {
    const b = TplIn.parse(req.body);
    smsCheck(b.channel, b.body);
    const t = await db.one(`INSERT INTO crm_templates (channel, audience, name, subject, body, source, status, flags, created_by) VALUES ($1,$2,$3,$4,$5,'admin','active',$6,$7) RETURNING *`,
      [b.channel, b.audience, b.name, b.subject ?? null, b.body, brandGuard(`${b.subject ?? ""} ${b.body}`), req.user!.id]);
    await audit(db, req.user!.id, "crm.template_create", t!.id);
    return tplView(t);
  });
  app.patch("/v1/admin/crm/templates/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = TplIn.partial().parse(req.body);
    const t = await db.one(`SELECT * FROM crm_templates WHERE id=$1`, [id]);
    if (!t) throw notFound("Template");
    const body = b.body ?? t.body, subject = b.subject === undefined ? t.subject : b.subject;
    smsCheck(b.channel ?? t.channel, body);
    const row = await db.one(
      `UPDATE crm_templates SET channel=$2, audience=$3, name=$4, subject=$5, body=$6, status=COALESCE($7,status), flags=$8, updated_at=now() WHERE id=$1 RETURNING *`,
      [id, b.channel ?? t.channel, b.audience ?? t.audience, b.name ?? t.name, subject, body, b.status ?? null, brandGuard(`${subject ?? ""} ${body}`)]);
    await audit(db, req.user!.id, "crm.template_update", id);
    return tplView(row);
  });
  /** Claude writes new templates (saved as pending). Also used by approved growth actions. */
  crmTemplateGen = async (b: z.infer<typeof TemplateGenZ>, by: string) => {
    if (!canGenerateCopy()) throw conflict("ai_off", "Writing new templates needs Claude: add ANTHROPIC_API_KEY to the API's .env. Until then, duplicate a kit template and edit it");
    const examples = (await db.query(`SELECT body FROM crm_templates WHERE status='active' AND channel=$1 AND (audience=$2 OR audience='any') ORDER BY source='kit' DESC LIMIT 4`, [b.channel, b.audience])).map((t) => t.body.slice(0, 600));
    const out = await generateTemplates({ brandRules: BRAND_RULES, audience: b.audience, language: "en", angle: b.angle, examples, count: b.count, channel: b.channel });
    if (!out?.length) throw conflict("ai_failed", "Claude couldn't write templates just now. Try again in a minute");
    const rows = [];
    for (const t of out) {
      const flags = brandGuard(`${t.subject} ${t.body}`);
      if (b.channel === "sms" && t.body.length > 160) flags.push("Longer than 160 characters");
      if (/\[[^\]]+\]/.test(t.body)) flags.push("Has [brackets] to fill in");
      rows.push(tplView(await db.one(
        `INSERT INTO crm_templates (channel, audience, name, subject, body, source, status, flags, created_by) VALUES ($1,$2,$3,$4,$5,'ai','pending',$6,$7) RETURNING *`,
        [b.channel, b.audience, t.name.slice(0, 120), b.channel === "email" || b.channel === "call" ? t.subject : null, t.body, flags, by])));
    }
    await audit(db, by, "crm.template_generate", b.channel, { count: rows.length });
    return rows;
  };
  app.post("/v1/admin/crm/templates/generate", { preHandler: requireAdmin }, async (req) => crmTemplateGen!(TemplateGenZ.parse(req.body), req.user!.id));

  // ---------------------------------------------------------------- Campaigns
  const campView = async (c: any) => {
    const s = await db.one(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status IN ('sent','logged'))::int AS sent, count(*) FILTER (WHERE status='skipped')::int AS skipped,
              count(*) FILTER (WHERE status='failed')::int AS failed, count(*) FILTER (WHERE opened_at IS NOT NULL)::int AS opened,
              count(*) FILTER (WHERE clicked_at IS NOT NULL)::int AS clicked, count(*) FILTER (WHERE replied_at IS NOT NULL)::int AS replied,
              count(*) FILTER (WHERE unsubscribed_at IS NOT NULL)::int AS unsubscribed FROM crm_messages WHERE campaign_id=$1`, [c.id]);
    return { id: c.id, name: c.name, channel: c.channel, templateId: c.template_id, templateName: c.template_name ?? null, target: c.target, variables: c.variables, status: c.status,
      scheduledAt: c.scheduled_at, startedAt: c.started_at, finishedAt: c.finished_at, createdAt: c.created_at, stats: s };
  };
  app.get("/v1/admin/crm/campaigns", { preHandler: requireAdmin }, async () => {
    const rows = await db.query(`SELECT c.*, t.name AS template_name FROM crm_campaigns c JOIN crm_templates t ON t.id=c.template_id ORDER BY c.created_at DESC LIMIT 100`);
    return Promise.all(rows.map(campView));
  });
  const Target = z.union([
    z.object({ kind: z.literal("contacts"), audience: z.string().max(20).optional(), lifecycle: z.string().max(20).optional(), state: z.string().max(60).optional(), tag: z.string().max(30).optional(), minScore: z.number().int().min(0).max(100).optional() }),
    z.object({ kind: z.literal("app"), segment: z.enum(Object.keys(APP_SEGMENTS) as [string, ...string[]]) }),
  ]);
  // How many it would reach, and how many can't be messaged (and why), before anything is sent.
  app.post("/v1/admin/crm/campaigns/estimate", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ channel: z.enum(SEND_CHANNELS), target: Target }).parse(req.body);
    const people = await campaignAudience(db, b.target);
    if (b.target.kind === "app") return { total: people.length, reachable: people.length, blocked: {} as Record<string, number>, note: "Sent through each person's own notification settings and quiet hours" };
    const blocked: Record<string, number> = {};
    let reachable = 0;
    for (const p of people) {
      const addr = addressFor(p, b.channel);
      const why = !addr ? (b.channel === "email" ? "No email address" : "No phone number") : consentBlock(p, b.channel) ?? ((await isSuppressed(db, b.channel, addr)) ? "Unsubscribed" : null);
      if (why) blocked[why] = (blocked[why] ?? 0) + 1; else reachable++;
    }
    return { total: people.length, reachable, blocked };
  });
  app.post("/v1/admin/crm/campaigns", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ name: z.string().min(2).max(120), channel: z.enum(SEND_CHANNELS), templateId: z.string().uuid(), target: Target,
      variables: z.record(z.string(), z.string().max(300)).optional(), scheduledAt: z.string().datetime({ offset: true }).nullable().optional() }).parse(req.body);
    const t = await db.one(`SELECT * FROM crm_templates WHERE id=$1 AND status='active'`, [b.templateId]);
    if (!t) throw notFound("Template");
    if (t.channel !== b.channel && !(b.target.kind === "app" && ["whatsapp", "sms"].includes(t.channel))) throw bad(`That template is for ${t.channel}`);
    if (t.flags?.length) throw conflict("template_flagged", `Fix the template first: ${t.flags.join("; ")}`);
    const c = await db.one(
      `INSERT INTO crm_campaigns (name, channel, template_id, target, variables, status, scheduled_at, created_by) VALUES ($1,$2,$3,$4,$5,'draft',$6,$7) RETURNING *`,
      [b.name, b.channel, b.templateId, JSON.stringify(b.target), JSON.stringify(b.variables ?? {}), b.scheduledAt ?? null, req.user!.id]);
    await audit(db, req.user!.id, "crm.campaign_create", c!.id);
    return campView({ ...c, template_name: t.name });
  });
  app.post("/v1/admin/crm/campaigns/:id/:action", { preHandler: requireAdmin }, async (req) => {
    const { id, action } = z.object({ id: z.string().uuid(), action: z.enum(["schedule", "send", "pause", "resume", "cancel"]) }).parse(req.params);
    const c = await db.one(`SELECT * FROM crm_campaigns WHERE id=$1`, [id]);
    if (!c) throw notFound("Campaign");
    const next: Record<string, [string[], string]> = {
      schedule: [["draft", "paused"], "scheduled"], send: [["draft", "paused", "scheduled"], "scheduled"], pause: [["scheduled", "sending"], "paused"],
      resume: [["paused"], "scheduled"], cancel: [["draft", "scheduled", "paused", "sending"], "cancelled"],
    };
    const [from, to] = next[action];
    if (!from.includes(c.status)) throw conflict("bad_state", `This campaign is ${c.status}`);
    if (action === "schedule" && !c.scheduled_at) throw bad("Set a send time first, or send now");
    await db.query(`UPDATE crm_campaigns SET status=$2, scheduled_at=CASE WHEN $3 THEN now() ELSE scheduled_at END WHERE id=$1`, [id, to, action === "send" || (action === "resume" && !c.scheduled_at)]);
    await audit(db, req.user!.id, `crm.campaign_${action}`, id);
    return campView(await db.one(`SELECT c.*, t.name AS template_name FROM crm_campaigns c JOIN crm_templates t ON t.id=c.template_id WHERE c.id=$1`, [id]));
  });

  // ---------------------------------------------------------------- Sequences
  app.get("/v1/admin/crm/sequences", { preHandler: requireAdmin }, async () =>
    (await db.query(
      `SELECT s.*, count(e.id) FILTER (WHERE e.status='active')::int AS active_n, count(e.id) FILTER (WHERE e.status='completed')::int AS completed_n,
              count(e.id) FILTER (WHERE e.stop_reason='replied')::int AS replied_n, count(e.id)::int AS total_n
         FROM crm_sequences s LEFT JOIN crm_enrollments e ON e.sequence_id=s.id GROUP BY s.id ORDER BY s.created_at`)).map((s) => ({
      id: s.id, key: s.key, name: s.name, audience: s.audience, steps: s.steps, active: s.active,
      enrolled: { active: s.active_n, completed: s.completed_n, replied: s.replied_n, total: s.total_n }, replyRate: s.total_n ? s.replied_n / s.total_n : null,
    })));
  const Step = z.object({ channel: z.enum(["email", "sms", "whatsapp", "call", "linkedin", "task"]), templateKey: z.string().max(60).optional(), templateId: z.string().uuid().optional(), delayDays: z.number().min(0).max(90), note: z.string().max(200).optional() });
  app.post("/v1/admin/crm/sequences", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ name: z.string().min(2).max(120), audience: z.string().max(20).nullable().optional(), steps: z.array(Step).min(1).max(12) }).parse(req.body);
    const s = await db.one(`INSERT INTO crm_sequences (name, audience, steps) VALUES ($1,$2,$3) RETURNING id`, [b.name, b.audience ?? null, JSON.stringify(b.steps)]);
    await audit(db, req.user!.id, "crm.sequence_create", s!.id);
    return { id: s!.id };
  });
  app.patch("/v1/admin/crm/sequences/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({ active: z.boolean().optional(), name: z.string().min(2).max(120).optional(), steps: z.array(Step).min(1).max(12).optional() }).parse(req.body);
    await db.query(`UPDATE crm_sequences SET active=COALESCE($2,active), name=COALESCE($3,name), steps=COALESCE($4,steps) WHERE id=$1`, [id, b.active ?? null, b.name ?? null, b.steps ? JSON.stringify(b.steps) : null]);
    await audit(db, req.user!.id, "crm.sequence_update", id, b);
    return { ok: true };
  });
  app.post("/v1/admin/crm/sequences/:id/enroll", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({ contactIds: z.array(z.string().uuid()).min(1).max(500) }).parse(req.body);
    const s = await db.one(`SELECT active FROM crm_sequences WHERE id=$1`, [id]);
    if (!s?.active) throw conflict("inactive", "Turn the sequence on first");
    let enrolled = 0;
    const skipped: string[] = [];
    for (const cid of b.contactIds) {
      const c = await db.one(`SELECT name, do_not_contact, lifecycle FROM crm_contacts WHERE id=$1`, [cid]);
      if (!c || c.do_not_contact || ["customer", "partner", "lost"].includes(c.lifecycle)) { skipped.push(c?.name ?? cid); continue; }
      if (await enroll(db, id, cid)) enrolled++; else skipped.push(c.name);
    }
    await audit(db, req.user!.id, "crm.sequence_enroll", id, { enrolled });
    return { enrolled, skipped };
  });
  app.post("/v1/admin/crm/enrollments/:id/stop", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    await db.query(`UPDATE crm_enrollments SET status='stopped', stop_reason='manual' WHERE id=$1 AND status='active'`, [id]);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Automations (workflow rules)
  app.get("/v1/admin/crm/workflows", { preHandler: requireAdmin }, async () =>
    (await db.query(`SELECT * FROM crm_workflows ORDER BY created_at`)).map((w) => ({ id: w.id, key: w.key, name: w.name, trigger: w.trigger, conditions: w.conditions, actions: w.actions, active: w.active, runs: w.runs, lastRunAt: w.last_run_at })));
  const Action = z.object({
    type: z.enum(["send", "task", "assign", "notify_owner", "tag", "lifecycle", "stop_sequences", "enroll"]),
    templateKey: z.string().max(60).optional(), fallbackKey: z.string().max(60).optional(), transactional: z.boolean().optional(), kind: z.string().max(20).optional(),
    title: z.string().max(200).optional(), dueHours: z.number().min(0).max(720).optional(), text: z.string().max(200).optional(), tag: z.string().max(30).optional(),
    value: z.string().max(20).optional(), reason: z.string().max(40).optional(), sequenceKey: z.string().max(60).optional(),
  });
  const WfIn = z.object({
    name: z.string().min(2).max(160), trigger: z.enum(["contact_created", "form_submitted", "stage_changed", "no_reply", "lead_uncontacted", "score_reached", "deal_rotting"]),
    conditions: z.object({ audience: z.string().max(20).optional(), source: z.string().max(20).optional(), pipeline: z.string().max(20).optional(), stage: z.string().max(30).optional(),
      outcome: z.string().max(10).optional(), days: z.number().min(0).max(365).optional(), score: z.number().min(0).max(100).optional() }).default({}),
    actions: z.array(Action).min(1).max(8), active: z.boolean().optional(),
  });
  app.post("/v1/admin/crm/workflows", { preHandler: requireAdmin }, async (req) => {
    const b = WfIn.parse(req.body);
    const w = await db.one(`INSERT INTO crm_workflows (name, trigger, conditions, actions, active) VALUES ($1,$2,$3,$4,COALESCE($5,true)) RETURNING id`,
      [b.name, b.trigger, JSON.stringify(b.conditions), JSON.stringify(b.actions), b.active ?? null]);
    await audit(db, req.user!.id, "crm.workflow_create", w!.id);
    return { id: w!.id };
  });
  app.patch("/v1/admin/crm/workflows/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = WfIn.partial().parse(req.body);
    await db.query(`UPDATE crm_workflows SET active=COALESCE($2,active), name=COALESCE($3,name), conditions=COALESCE($4,conditions), actions=COALESCE($5,actions) WHERE id=$1`,
      [id, b.active ?? null, b.name ?? null, b.conditions ? JSON.stringify(b.conditions) : null, b.actions ? JSON.stringify(b.actions) : null]);
    await audit(db, req.user!.id, "crm.workflow_update", id, { active: b.active });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Compliance and settings
  app.get("/v1/admin/crm/suppressions", { preHandler: requireAdmin }, async () =>
    (await db.query(`SELECT * FROM crm_suppressions ORDER BY created_at DESC LIMIT 500`)).map((s) => ({ channel: s.channel, address: s.address, reason: s.reason, createdAt: s.created_at })));
  app.post("/v1/admin/crm/suppressions", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ channel: z.enum(["email", "sms", "whatsapp", "calls", "all"]), address: z.string().min(5).max(200), reason: z.string().min(2).max(200) }).parse(req.body);
    const addr = b.address.includes("@") ? b.address.toLowerCase() : phoneOrNull(b.address)!;
    await suppress(db, b.channel, addr, b.reason);
    await audit(db, req.user!.id, "crm.suppress", b.channel, { reason: b.reason });
    return { ok: true };
  });
  // Re-subscribe only when the person asked for it: the reason is recorded in the audit log.
  app.post("/v1/admin/crm/suppressions/remove", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ channel: z.string().max(10), address: z.string().max(200), reason: z.string().min(5).max(300) }).parse(req.body);
    await db.query(`DELETE FROM crm_suppressions WHERE channel=$1 AND address=$2`, [b.channel, b.address.toLowerCase()]);
    await audit(db, req.user!.id, "crm.unsuppress", b.channel, { reason: b.reason });
    return { ok: true };
  });
  app.get("/v1/admin/crm/settings", { preHandler: requireAdmin }, async () => {
    const s = Object.fromEntries((await db.query(`SELECT key, value FROM crm_settings`)).map((r) => [r.key, r.value]));
    const owners = await db.query(`SELECT id, name, phone FROM users WHERE role='admin' AND status='active' ORDER BY name`);
    return {
      sender: s, owners: owners.map((o) => ({ id: o.id, name: o.name ?? o.phone })),
      email: { provider: process.env.RESEND_API_KEY && process.env.EMAIL_FROM ? "resend" : null, from: process.env.EMAIL_FROM ?? null },
      sms: smsProviders().length > 0, whatsapp: !!process.env.WHATSAPP_TOKEN || !!process.env.WHATSAPP_ACCESS_TOKEN,
      appSegments: await Promise.all(Object.entries(APP_SEGMENTS).map(async ([key, v]) => ({ key, name: v.name, count: (await campaignAudience(db, { kind: "app", segment: key })).length }))),
      rules: { capHours: 48, window: "08:00–20:00 Lagos for SMS, WhatsApp and calls" },
    };
  });
  app.put("/v1/admin/crm/settings", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ senderName: z.string().min(2).max(80), senderPosition: z.string().max(80), senderPhone: z.string().max(40), senderEmail: z.string().email().max(120),
      website: z.string().url().max(200), postalAddress: z.string().min(5).max(200) }).partial().parse(req.body);
    for (const [k, v] of Object.entries(b)) await db.query(`INSERT INTO crm_settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2`, [k, v]);
    await audit(db, req.user!.id, "crm.settings", "sender", b);
    return { ok: true };
  });

  // Make a CRM contact from an app user (e.g. a big hirer worth a call), linked to their account.
  app.post("/v1/admin/crm/from-user/:userId", { preHandler: requireAdmin }, async (req) => {
    const userId = z.string().uuid().parse((req.params as any).userId);
    const u = await db.one(`SELECT id, name, phone, (SELECT count(*) FROM jobs WHERE hirer_id=users.id)::int AS jobs FROM users WHERE id=$1`, [userId]);
    if (!u) throw notFound("User");
    const r = await db.tx((q) => upsertContact(q, { name: u.name ?? "Hourpay user", phone: u.phone, audience: u.jobs > 0 ? "hirer" : "worker", source: "app", consentBasis: "business_contact" }, req.user!.id));
    return { id: r.contact.id, created: r.created };
  });
}
