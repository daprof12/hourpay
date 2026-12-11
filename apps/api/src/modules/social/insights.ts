import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../../config.js";
import type { Db } from "../../db.js";
import { bad, conflict, notFound } from "../../lib/util.js";
import { requireAdmin, requireUser } from "../auth.js";
import { ACTION_TYPES, canAnalyse, generateInsights, type GeneratedInsight } from "../ai.js";
import { generateCrmTemplates } from "../crm/routes.js";
import { AUDIENCES as CRM_AUDIENCES } from "../crm/core.js";
import { ConnectError, cred } from "./accounts.js";
import { COMPETITOR_PLATFORMS, competitorView, fetchCompetitor, loadCompetitorNames, refreshCompetitors } from "./competitors.js";
import { GENERATABLE, contentTypeLabel, contentTypeOf } from "./content-types.js";
import { PLATFORM_KEYS, PLATFORMS, type Platform } from "./content.js";
import { AUDIENCES, BRAND_RULES } from "./kit.js";
import { syncMetrics, type PostMetrics } from "./metrics.js";
import { adLink, cleanAcquisition, followLink } from "./tracking.js";

/**
 * Growth insights (Admin → Social → Insights). Puts the numbers from social posts, ads, CRM campaigns, the sign-up
 * funnel and competitors' public stats side by side; Claude (or, without it, built-in rules) reads them and proposes
 * actions. Nothing changes until an admin approves an action. Claude is given aggregates only.
 */

// ---------------------------------------------------------------------------------------------------------------- digest
const naira = (kobo: number) => Math.round(Number(kobo) / 100);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const lagos = (d: Date) => new Date(d.getTime() + 3_600_000);
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const engagements = (m: PostMetrics | null) => (m ? (m.likes ?? 0) + (m.comments ?? 0) + (m.shares ?? 0) + (m.saves ?? 0) : 0);
const seen = (m: PostMetrics | null) => (m ? m.impressions ?? m.reach ?? m.views ?? 0 : 0);
const srcKey = (a: any) => (a?.source ? `${a.source} / ${a.medium ?? "?"}` : "direct / unknown");

type Agg = { posts: number; withMetrics: number; seen: number; engagements: number; clicks: number };
const agg = () => ({ posts: 0, withMetrics: 0, seen: 0, engagements: 0, clicks: 0 } as Agg);
const done = <K extends string>(m: Map<K, Agg>, keyName: string) => [...m.entries()].map(([k, a]) => ({
  [keyName]: k, posts: a.posts, impressions: a.seen, engagements: a.engagements, clicks: a.clicks,
  avgEngagements: a.withMetrics ? Math.round((a.engagements / a.withMetrics) * 10) / 10 : null, engagementRate: pct(a.engagements, a.seen), clicksPerPost: Math.round((a.clicks / a.posts) * 10) / 10,
})).sort((x: any, y: any) => (y.engagementRate ?? -1) - (x.engagementRate ?? -1));

export async function buildDigest(db: Db, days = 30) {
  const since = `now() - make_interval(days => ${Math.max(1, Math.min(180, Math.round(days)))})`;
  // ---- social
  const posts = await db.query(
    `SELECT p.id, p.platform, p.kind, p.card, p.media, p.caption, p.published_at, p.metrics,
            COALESCE((SELECT sum(t.clicks) FROM track_links t WHERE t.post_id=p.id), 0)::int AS tclicks
       FROM social_posts p WHERE p.status='published' AND p.published_at > ${since}`);
  const byPlatform = new Map<string, Agg>(), byType = new Map<string, Agg>(), byHour = new Map<string, Agg>(), byDay = new Map<string, Agg>(), byMedia = new Map<string, Agg>();
  const add = (m: Map<string, Agg>, k: string, p: any) => {
    const a = m.get(k) ?? agg();
    a.posts++; a.clicks += p.tclicks;
    if (p.metrics) { a.withMetrics++; a.seen += seen(p.metrics); a.engagements += engagements(p.metrics); }
    m.set(k, a);
  };
  const rows = posts.map((p) => {
    const at = lagos(new Date(p.published_at));
    const type = contentTypeOf(p.card);
    const r = { ...p, type, hour: `${String(at.getUTCHours()).padStart(2, "0")}:00`, weekday: WEEKDAYS[at.getUTCDay()] };
    add(byPlatform, p.platform, r); add(byType, type, r); add(byHour, r.hour, r); add(byDay, r.weekday, r); add(byMedia, p.media, r);
    return r;
  });
  const score = (p: any) => engagements(p.metrics) + p.tclicks * 2;
  const brief = (p: any) => ({ platform: p.platform, contentType: p.type, kind: p.kind, media: p.media, hour: p.hour, weekday: p.weekday,
    caption: String(p.caption).replace(/https?:\/\/\S+/g, "").slice(0, 140), impressions: seen(p.metrics) || null, engagements: p.metrics ? engagements(p.metrics) : null, clicks: p.tclicks });
  const ranked = [...rows].sort((a, b) => score(b) - score(a));
  const followers = await db.query(
    `SELECT platform, (array_agg(followers ORDER BY day DESC))[1] AS now, (array_agg(followers ORDER BY day ASC))[1] AS first
       FROM social_account_stats WHERE day > (${since})::date - 1 GROUP BY platform`);
  const channels = await db.query(`SELECT platform, enabled, post_time, daily_jobs, countdown, auto_publish FROM social_channels ORDER BY platform`);

  // ---- ads
  const ads = await db.query(
    `SELECT c.*, COALESCE((SELECT sum(t.clicks) FROM track_links t WHERE t.campaign_id=c.id), 0)::int AS tclicks,
            (SELECT count(*) FROM users u WHERE u.acquisition->>'campaign' = 'ad-' || left(c.id::text, 8))::int AS signups
       FROM social_campaigns c WHERE c.status IN ('active','paused') OR c.updated_at > ${since} ORDER BY c.created_at DESC LIMIT 30`);

  // ---- CRM
  const crmCampaigns = await db.query(
    `SELECT c.id, c.name, c.channel, c.status, t.source AS template_source,
            count(m.*) FILTER (WHERE m.status IN ('sent','logged'))::int AS sent, count(m.*) FILTER (WHERE m.opened_at IS NOT NULL)::int AS opened,
            count(m.*) FILTER (WHERE m.clicked_at IS NOT NULL)::int AS clicked, count(m.*) FILTER (WHERE m.replied_at IS NOT NULL)::int AS replied,
            count(m.*) FILTER (WHERE m.unsubscribed_at IS NOT NULL)::int AS unsubscribed
       FROM crm_campaigns c JOIN crm_templates t ON t.id=c.template_id LEFT JOIN crm_messages m ON m.campaign_id=c.id
      WHERE c.created_at > ${since} OR c.finished_at > ${since} GROUP BY c.id, t.source ORDER BY c.created_at DESC LIMIT 20`);
  const crmChannels = await db.query(
    `SELECT channel, CASE WHEN campaign_id IS NOT NULL THEN 'campaign' WHEN enrollment_id IS NOT NULL THEN 'sequence' WHEN workflow_id IS NOT NULL THEN 'automation' ELSE 'one-to-one' END AS via,
            count(*) FILTER (WHERE status IN ('sent','logged'))::int AS sent, count(*) FILTER (WHERE opened_at IS NOT NULL)::int AS opened,
            count(*) FILTER (WHERE clicked_at IS NOT NULL)::int AS clicked, count(*) FILTER (WHERE replied_at IS NOT NULL)::int AS replied,
            count(*) FILTER (WHERE unsubscribed_at IS NOT NULL)::int AS unsubscribed
       FROM crm_messages WHERE created_at > ${since} GROUP BY 1, 2 ORDER BY 3 DESC`);
  const contacts = await db.query(
    `SELECT source, count(*)::int AS contacts, count(*) FILTER (WHERE lifecycle IN ('qualified','customer','partner'))::int AS qualified,
            count(*) FILTER (WHERE lifecycle IN ('customer','partner'))::int AS customers
       FROM crm_contacts WHERE created_at > ${since} GROUP BY source ORDER BY 2 DESC`);
  const deals = await db.query(
    `SELECT COALESCE(ct.source, 'none') AS source, count(*)::int AS deals,
            count(*) FILTER (WHERE s.outcome IS NULL)::int AS open, COALESCE(sum(d.value_kobo) FILTER (WHERE s.outcome IS NULL), 0)::bigint AS open_value,
            count(*) FILTER (WHERE s.outcome='won')::int AS won, COALESCE(sum(d.value_kobo) FILTER (WHERE s.outcome='won'), 0)::bigint AS won_value,
            count(*) FILTER (WHERE s.outcome='lost')::int AS lost
       FROM crm_deals d JOIN crm_stages s ON s.pipeline=d.pipeline AND s.key=d.stage LEFT JOIN crm_contacts ct ON ct.id=d.contact_id
      WHERE d.created_at > ${since} OR d.closed_at > ${since} OR s.outcome IS NULL GROUP BY 1 ORDER BY 2 DESC`);

  // ---- funnel: traffic source → clicks → sign-ups → verified / funded hirers → CRM contacts → won deals
  const funnel = new Map<string, { clicks: number; signups: number; verified: number; fundedHirers: number; crmContacts: number; deals: number; wonValueNaira: number }>();
  const f = (k: string) => { const v = funnel.get(k) ?? { clicks: 0, signups: 0, verified: 0, fundedHirers: 0, crmContacts: 0, deals: 0, wonValueNaira: 0 }; funnel.set(k, v); return v; };
  for (const r of await db.query(
    `SELECT COALESCE(p.platform, c.platform) AS source, CASE WHEN t.kind='ad' THEN 'paid' ELSE 'social' END AS medium, count(*)::int AS n
       FROM track_clicks k JOIN track_links t ON t.code=k.code LEFT JOIN social_posts p ON p.id=t.post_id LEFT JOIN social_campaigns c ON c.id=t.campaign_id
      WHERE k.at > ${since} GROUP BY 1, 2`)) f(`${r.source} / ${r.medium}`).clicks += r.n;
  for (const r of await db.query(`SELECT COUNT(m.*) FILTER (WHERE m.clicked_at IS NOT NULL)::int AS n, m.channel FROM crm_messages m WHERE m.created_at > ${since} GROUP BY m.channel`))
    if (r.n) f(`crm / ${r.channel}`).clicks += r.n;
  for (const u of await db.query(
    `SELECT u.acquisition, u.kyc_level, EXISTS (SELECT 1 FROM jobs j WHERE j.hirer_id=u.id AND j.status IN ('live','filled','completed')) AS funded
       FROM users u WHERE u.created_at > ${since} AND u.role <> 'admin'`)) {
    const v = f(srcKey(u.acquisition)); v.signups++; if (u.kyc_level >= 1) v.verified++; if (u.funded) v.fundedHirers++;
  }
  for (const c of await db.query(
    `SELECT COALESCE(c.acquisition, u.acquisition) AS acq,
            (SELECT count(*) FROM crm_deals d WHERE d.contact_id=c.id)::int AS deals,
            (SELECT COALESCE(sum(d.value_kobo), 0) FROM crm_deals d JOIN crm_stages s ON s.pipeline=d.pipeline AND s.key=d.stage WHERE d.contact_id=c.id AND s.outcome='won')::bigint AS won
       FROM crm_contacts c LEFT JOIN users u ON u.id=c.user_id WHERE c.created_at > ${since}`)) {
    if (!c.acq) continue; // contacts added by hand or imported have no traffic source
    const v = f(srcKey(c.acq)); v.crmContacts++; v.deals += c.deals; v.wonValueNaira += naira(c.won);
  }

  // ---- competitors
  const competitors = (await db.query(`SELECT * FROM social_competitors ORDER BY name`)).map((r) => ({
    name: r.name, platform: r.platform, handle: r.handle, stats: r.stats ? { ...r.stats, recent: (r.stats.recent ?? []).slice(0, 3) } : null,
    statsAt: r.stats_at, source: r.stats_source, notes: r.notes ? String(r.notes).slice(0, 500) : null,
  }));

  return {
    period: { days, to: new Date().toISOString() },
    social: {
      connected: PLATFORM_KEYS.filter((p) => !!cred(p)),
      channels: channels.map((c) => ({ platform: c.platform, enabled: c.enabled, postTime: c.post_time, dailyJobs: c.daily_jobs, countdown: c.countdown, autoPublish: c.auto_publish })),
      followers: followers.map((r) => ({ platform: r.platform, followers: r.now, change: r.now !== null && r.first !== null ? r.now - r.first : null })),
      published: rows.length, withMetrics: rows.filter((r) => r.metrics).length, trackedClicks: rows.reduce((t, r) => t + r.tclicks, 0),
      byPlatform: done(byPlatform, "platform"), byContentType: done(byType, "contentType").map((r: any) => ({ ...r, label: contentTypeLabel(r.contentType) })),
      byHour: done(byHour, "hour"), byWeekday: done(byDay, "weekday"), byMedia: done(byMedia, "media"),
      top: ranked.slice(0, 5).map(brief), bottom: ranked.length > 8 ? ranked.slice(-3).map(brief) : [],
    },
    ads: ads.map((c) => ({
      id: c.id, name: c.name, platform: c.platform, objective: c.objective, status: c.status, dailyBudgetNaira: naira(c.daily_budget_kobo), spendNaira: naira(c.spend_kobo),
      impressions: Number(c.impressions), clicks: Number(c.clicks), trackedClicks: c.tclicks, results: Number(c.results), signups: c.signups,
      ctr: pct(Number(c.clicks), Number(c.impressions)), costPerResultNaira: Number(c.results) ? Math.round(naira(c.spend_kobo) / Number(c.results)) : null,
    })),
    crm: {
      campaigns: crmCampaigns.map((c) => ({ id: c.id, name: c.name, channel: c.channel, status: c.status, templateSource: c.template_source, sent: c.sent,
        openRate: c.channel === "email" ? pct(c.opened, c.sent) : null, clickRate: pct(c.clicked, c.sent), replyRate: pct(c.replied, c.sent), unsubscribeRate: pct(c.unsubscribed, c.sent) })),
      byChannel: crmChannels.map((c) => ({ channel: c.channel, via: c.via, sent: c.sent, openRate: c.channel === "email" ? pct(c.opened, c.sent) : null, clickRate: pct(c.clicked, c.sent), replyRate: pct(c.replied, c.sent), unsubscribeRate: pct(c.unsubscribed, c.sent) })),
      newContactsBySource: contacts,
      dealsBySource: deals.map((d) => ({ source: d.source, deals: d.deals, open: d.open, openValueNaira: naira(d.open_value), won: d.won, wonValueNaira: naira(d.won_value), lost: d.lost })),
    },
    funnel: [...funnel.entries()].map(([source, v]) => ({ source, ...v, signupsPerClick: v.clicks ? pct(v.signups, v.clicks) : null })).sort((a, b) => b.signups + b.crmContacts - (a.signups + a.crmContacts) || b.clicks - a.clicks),
    competitors,
  };
}
export type Digest = Awaited<ReturnType<typeof buildDigest>>;

// ---------------------------------------------------------------------------------------------------------------- rules (no Claude)
type Action = { type: (typeof ACTION_TYPES)[number]; title: string; why: string; impact: string; params: Record<string, unknown> };
/** A plain reading of the numbers when Claude is off: the clearest wins and problems, with the matching actions. */
export function rulesReport(d: Digest): GeneratedInsight {
  const highlights: GeneratedInsight["highlights"] = [], findings: GeneratedInsight["findings"] = [], actions: Action[] = [];
  const s = d.social;
  if (s.published === 0) {
    findings.push({ area: "social", title: "No published posts in this period", detail: "There's nothing to learn from yet.", evidence: "0 published posts", confidence: "high" });
    actions.push({ type: "advice", title: "Approve and post from the queue", why: "Results need posts.", impact: "Starts the data", params: {} });
  } else {
    highlights.push({ title: `${s.published} posts published`, detail: `${s.withMetrics} with platform results; ${s.trackedClicks} tracked link clicks.` });
    if (s.withMetrics < s.published / 2) findings.push({ area: "social", title: "Most posts have no platform results", detail: "Connected accounts may lack read permission, or posts were made by hand.", evidence: `${s.withMetrics} of ${s.published} posts have results`, confidence: "high" });
  }
  const types = s.byContentType.filter((t: any) => t.posts >= 2 && t.engagementRate !== null);
  if (types.length >= 2) {
    const best: any = types[0], worst: any = types[types.length - 1];
    findings.push({ area: "social", title: `${best.label} engage best`, detail: `${best.label} get ${best.engagementRate}% engagement against ${worst.engagementRate}% for ${worst.label}.`, evidence: `${best.posts} vs ${worst.posts} posts`, confidence: best.posts >= 5 ? "medium" : "low" });
    actions.push({ type: "generate_content", title: `Make 3 more ${best.label.toLowerCase()}`, why: `Our best-engaging content type (${best.engagementRate}%).`, impact: "More engagement per post",
      params: { contentType: best.contentType, audience: "everyone", language: "en", count: 3, brief: `More like our best ${best.label.toLowerCase()}: ${s.top.find((t) => t.contentType === best.contentType)?.caption ?? ""}`.slice(0, 400) } });
  }
  const hours = s.byHour.filter((h: any) => h.posts >= 2 && h.avgEngagements !== null).sort((a: any, b: any) => (b.avgEngagements ?? 0) - (a.avgEngagements ?? 0));
  if (hours.length >= 2 && (hours[0] as any).avgEngagements > ((hours[hours.length - 1] as any).avgEngagements ?? 0) * 1.3) {
    const best: any = hours[0];
    findings.push({ area: "social", title: `Posts at ${best.hour} do best`, detail: `${best.avgEngagements} engagements per post on average.`, evidence: `${best.posts} posts at ${best.hour}`, confidence: best.posts >= 5 ? "medium" : "low" });
    for (const c of s.channels.filter((c) => c.enabled && c.postTime.slice(0, 2) !== best.hour.slice(0, 2) && s.byPlatform.some((p: any) => p.platform === c.platform)).slice(0, 3))
      actions.push({ type: "set_post_time", title: `Post on ${PLATFORMS[c.platform as Platform]?.label ?? c.platform} at ${best.hour}`, why: `Our posts do best at ${best.hour} (Lagos); it posts at ${c.postTime}.`, impact: "Higher reach on the daily posts", params: { platform: c.platform, time: best.hour } });
  }
  const paid = d.ads.filter((a) => a.spendNaira > 0 && a.costPerResultNaira !== null);
  if (paid.length >= 2) {
    const sorted = [...paid].sort((a, b) => a.costPerResultNaira! - b.costPerResultNaira!);
    const best = sorted[0], worst = sorted[sorted.length - 1];
    if (worst.costPerResultNaira! > best.costPerResultNaira! * 2) {
      findings.push({ area: "ads", title: `"${worst.name}" costs ${Math.round(worst.costPerResultNaira! / best.costPerResultNaira!)}× more per result`, detail: `₦${worst.costPerResultNaira} per result against ₦${best.costPerResultNaira} for "${best.name}".`, evidence: `${worst.results} vs ${best.results} results`, confidence: "medium" });
      if (worst.status === "active") actions.push({ type: "ad_status", title: `Pause "${worst.name}"`, why: "Highest cost per result.", impact: `Frees ₦${worst.dailyBudgetNaira}/day`, params: { campaignId: worst.id, status: "paused" } });
      if (best.status === "active") actions.push({ type: "ad_budget", title: `Raise "${best.name}" by 20%`, why: "Lowest cost per result.", impact: "More results at the best price", params: { campaignId: best.id, dailyBudgetNaira: Math.round(best.dailyBudgetNaira * 1.2) } });
    }
  } else if (d.ads.some((a) => a.status === "active" && a.spendNaira === 0)) {
    actions.push({ type: "advice", title: "Record ad spend and results", why: "Active ads have no spend recorded, so they can't be compared.", impact: "Lets ads be judged on cost per result", params: {} });
  }
  const email = d.crm.byChannel.filter((c) => c.channel === "email" && c.sent >= 20);
  for (const e of email) if (e.openRate !== null && e.openRate < 15) {
    findings.push({ area: "crm", title: `Email opens are low (${e.openRate}%) on ${e.via} messages`, detail: "Subject lines or sender name may not be landing.", evidence: `${e.sent} sent`, confidence: "medium" });
    actions.push({ type: "crm_templates", title: "Write new email templates with stronger subject lines", why: `Open rate ${e.openRate}%.`, impact: "More opens, replies and meetings", params: { channel: "email", audience: "employer", count: 2, brief: "Short, specific subject lines naming the reader's need (staff in hours, vetted, pay by the hour)" } });
    break;
  }
  const f = d.funnel.filter((r) => r.source !== "direct / unknown");
  const bestSrc = [...f].filter((r) => r.clicks >= 10).sort((a, b) => (b.signupsPerClick ?? 0) - (a.signupsPerClick ?? 0))[0];
  if (bestSrc) findings.push({ area: "funnel", title: `${bestSrc.source} turns clicks into sign-ups best`, detail: `${bestSrc.signupsPerClick}% of clicks sign up; ${bestSrc.crmContacts} became CRM contacts.`, evidence: `${bestSrc.clicks} clicks, ${bestSrc.signups} sign-ups`, confidence: bestSrc.clicks >= 50 ? "medium" : "low" });
  const won = d.crm.dealsBySource.filter((r) => r.won > 0).sort((a, b) => b.wonValueNaira - a.wonValueNaira)[0];
  if (won) highlights.push({ title: `Won deals come most from ${won.source}`, detail: `${won.won} won, ₦${won.wonValueNaira.toLocaleString("en-NG")} a month.` });
  for (const c of d.competitors.filter((c) => c.stats?.postsPerWeek)) {
    const ours = s.published / Math.max(1, d.period.days / 7);
    if (c.stats!.postsPerWeek! > ours * 1.5) findings.push({ area: "competitors", title: `${c.name} posts ${c.stats!.postsPerWeek}× a week on ${c.platform}`, detail: `We post about ${Math.round(ours * 10) / 10}× a week across platforms.`, evidence: "Public numbers", confidence: "medium" });
  }
  if (!d.competitors.length) actions.push({ type: "advice", title: "Add the competitors you watch", why: "Comparisons need their public numbers.", impact: "Clearer positioning", params: {} });
  const summary = s.published
    ? `${s.published} posts, ${s.trackedClicks} tracked clicks and ${d.funnel.reduce((t, r) => t + r.signups, 0)} sign-ups in the last ${d.period.days} days. ${findings[0]?.title ?? "Not enough data for firm conclusions yet."}.`
    : `Nothing was published in the last ${d.period.days} days, so there are no results to read yet.`;
  return { summary, highlights, findings, actions: actions.slice(0, 8) as any };
}

// ---------------------------------------------------------------------------------------------------------------- reports
const insightView = (r: any, actions: any[]) => ({
  id: r.id, periodDays: r.period_days, source: r.source, focus: r.focus, summary: r.summary, highlights: r.report.highlights ?? [], findings: r.report.findings ?? [],
  createdAt: r.created_at, auto: !r.created_by,
  actions: actions.map((a) => ({ id: a.id, type: a.type, title: a.title, why: a.why, impact: a.impact, params: a.params, status: a.status, result: a.result, decidedAt: a.decided_at })),
});

/** Ask Claude (or the rules) for a report and save it with its proposed actions. */
export async function createInsight(db: Db, opts: { days: number; focus?: string; by: string | null }) {
  const digest = await buildDigest(db, opts.days);
  const ai = await generateInsights(digest, BRAND_RULES, opts.focus);
  const report = ai ?? rulesReport(digest);
  const row = await db.one(
    `INSERT INTO growth_insights (period_days, source, focus, summary, report, digest, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [opts.days, ai ? "ai" : "rules", opts.focus ?? null, report.summary.slice(0, 2000), JSON.stringify({ highlights: report.highlights, findings: report.findings }), JSON.stringify(digest), opts.by]);
  const acts = [];
  for (const a of report.actions.slice(0, 8)) {
    const params = Object.fromEntries(Object.entries(a.params ?? {}).filter(([, v]) => v !== "" && v !== 0 && v !== null && v !== undefined || typeof v === "boolean"));
    acts.push(await db.one(`INSERT INTO growth_actions (insight_id, type, title, why, impact, params) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [row.id, a.type, a.title.slice(0, 200), a.why.slice(0, 600), (a.impact ?? "").slice(0, 300), JSON.stringify(params)]));
  }
  return insightView(row, acts);
}

/** Do an approved action. Returns what happened, in words. */
async function applyAction(db: Db, a: any, by: string): Promise<string> {
  const p = a.params ?? {};
  const platform = z.enum(PLATFORM_KEYS as [Platform, ...Platform[]]);
  switch (a.type) {
    case "generate_content": {
      const b = z.object({ contentType: z.enum(GENERATABLE), audience: z.enum(AUDIENCES).catch("everyone"), language: z.enum(["en", "pcm"]).catch("en"), brief: z.string().max(1000).optional(), count: z.number().int().min(1).max(4).catch(3) }).parse(p);
      const { generateLibrary } = await import("./routes.js");
      const r = await generateLibrary(db, { type: b.contentType, audience: b.audience, language: b.language, brief: b.brief, count: b.count }, by);
      return `${r.items.length} new ${contentTypeLabel(b.contentType).toLowerCase()} in the Kit library, waiting for approval`;
    }
    case "set_post_time": {
      const b = z.object({ platform, time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).parse(p);
      await db.query(`UPDATE social_channels SET post_time=$2, updated_at=now() WHERE platform=$1`, [b.platform, b.time]);
      return `${PLATFORMS[b.platform].label} now posts at ${b.time}`;
    }
    case "channel_setting": {
      const b = z.object({ platform, setting: z.enum(["enabled", "dailyJobs", "countdown"]), value: z.boolean() }).parse(p);
      const col = { enabled: "enabled", dailyJobs: "daily_jobs", countdown: "countdown" }[b.setting];
      await db.query(`UPDATE social_channels SET ${col}=$2, updated_at=now() WHERE platform=$1`, [b.platform, b.value]);
      return `${PLATFORMS[b.platform].label}: ${b.setting} ${b.value ? "on" : "off"}`;
    }
    case "ad_status": {
      const b = z.object({ campaignId: z.string().uuid(), status: z.enum(["active", "paused"]) }).parse(p);
      const r = await db.one(`UPDATE social_campaigns SET status=$2, updated_at=now() WHERE id=$1 RETURNING name`, [b.campaignId, b.status]);
      if (!r) throw notFound("Campaign");
      return `"${r.name}" marked ${b.status} in Hourpay: make the same change in the ad manager`;
    }
    case "ad_budget": {
      const b = z.object({ campaignId: z.string().uuid(), dailyBudgetNaira: z.number().min(0).max(10_000_000) }).parse(p);
      const cur = await db.one(`SELECT name, daily_budget_kobo FROM social_campaigns WHERE id=$1`, [b.campaignId]);
      if (!cur) throw notFound("Campaign");
      const was = naira(cur.daily_budget_kobo);
      if (was > 0 && b.dailyBudgetNaira > was * 1.3) throw bad(`That's more than 30% above the current ₦${was}/day: raise it in steps`);
      await db.query(`UPDATE social_campaigns SET daily_budget_kobo=$2, updated_at=now() WHERE id=$1`, [b.campaignId, Math.round(b.dailyBudgetNaira * 100)]);
      return `"${cur.name}" planned at ₦${b.dailyBudgetNaira.toLocaleString("en-NG")}/day (was ₦${was.toLocaleString("en-NG")}): set the same budget in the ad manager`;
    }
    case "crm_templates": {
      const b = z.object({ channel: z.enum(["email", "sms", "whatsapp", "call"]), audience: z.enum(CRM_AUDIENCES).catch("employer"), brief: z.string().max(300).optional(), count: z.number().int().min(1).max(3).catch(2) }).parse(p);
      const r = await generateCrmTemplates({ channel: b.channel, audience: b.audience, angle: b.brief?.slice(0, 300), count: b.count }, by);
      return `${r.length} new ${b.channel} template${r.length === 1 ? "" : "s"} in CRM → Templates, waiting for approval`;
    }
    case "advice": return "Marked as done";
    default: throw bad("Unknown action");
  }
}

let lastAuto = 0;
/** The social sweep: refresh results (hourly), competitors (daily), and a weekly report from Claude when it's on. */
export async function runGrowth(db: Db, now = new Date()) {
  const r = await syncMetrics(db, { now });
  if (!r.ran) return r;
  await refreshCompetitors(db);
  if (config.social.weeklyInsights && canAnalyse() && now.getTime() - lastAuto > 6 * 3_600_000) {
    lastAuto = now.getTime();
    const recent = await db.one(`SELECT 1 FROM growth_insights WHERE created_at > now() - interval '7 days' LIMIT 1`);
    const posts = await db.one(`SELECT count(*)::int AS n FROM social_posts WHERE status='published' AND published_at > now() - interval '7 days'`);
    if (!recent && posts.n >= 5) await createInsight(db, { days: 7, by: null });
  }
  return r;
}

// ---------------------------------------------------------------------------------------------------------------- routes
const audit = (db: Db, actor: string, action: string, target: string, detail?: object) =>
  db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`, [actor, action, target, detail ? JSON.stringify(detail) : null]);

export function growthRoutes(app: FastifyInstance, db: Db) {
  app.addHook("onReady", async () => { await loadCompetitorNames(db); });

  // Tracked links: count the click (people, not link previews), then on to the site with its UTM tags.
  app.get("/s/:code", async (req, reply) => {
    const code = z.string().regex(/^[A-Za-z0-9]{4,16}$/).catch("").parse((req.params as any).code);
    const to = code ? await followLink(db, code, req.headers["user-agent"]) : null;
    reply.header("cache-control", "no-store").header("x-robots-tag", "noindex");
    return reply.redirect(to ?? config.social.publicUrl, 302);
  });
  // The site sends the first UTM tags it saw once the person has an account (kept only if none are recorded yet).
  app.post("/v1/me/acquisition", { preHandler: requireUser }, async (req) => {
    const acq = cleanAcquisition(req.body);
    if (!acq) return { ok: false };
    await db.query(`UPDATE users SET acquisition=$2 WHERE id=$1 AND acquisition IS NULL AND created_at > now() - interval '30 days'`, [req.user!.id, JSON.stringify(acq)]);
    await db.query(`UPDATE crm_contacts SET acquisition=COALESCE(acquisition, $2) WHERE user_id=$1`, [req.user!.id, JSON.stringify(acq)]);
    return { ok: true };
  });
  app.post("/v1/admin/social/campaigns/:id/link", { preHandler: requireAdmin }, async (req) => {
    const c = await db.one(`SELECT id, platform, name FROM social_campaigns WHERE id=$1`, [z.string().uuid().parse((req.params as any).id)]);
    if (!c) throw notFound("Campaign");
    const url = await adLink(db, c);
    const t = await db.one(`SELECT clicks FROM track_links WHERE campaign_id=$1`, [c.id]);
    return { url, clicks: t?.clicks ?? 0 };
  });

  app.get("/v1/admin/growth", { preHandler: requireAdmin }, async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(7).max(180).default(30) }).parse(req.query ?? {});
    const insights = await db.query(`SELECT * FROM growth_insights ORDER BY created_at DESC LIMIT 10`);
    const latest = insights[0] ? insightView(insights[0], await db.query(`SELECT * FROM growth_actions WHERE insight_id=$1 ORDER BY id`, [insights[0].id])) : null;
    const lastSync = await db.one(`SELECT max(metrics_at) AS at FROM social_posts`);
    const errors = await db.query(`SELECT platform, max(metrics_error) AS error, count(*)::int AS n FROM social_posts WHERE metrics_error IS NOT NULL AND metrics_at > now() - interval '2 days' GROUP BY platform`);
    return {
      digest: await buildDigest(db, days), latest, history: insights.map((i) => ({ id: i.id, createdAt: i.created_at, source: i.source, periodDays: i.period_days, summary: i.summary })),
      competitors: (await db.query(`SELECT * FROM social_competitors ORDER BY name`)).map(competitorView),
      lastSyncAt: lastSync?.at ?? null, readErrors: errors, aiEnabled: canAnalyse(),
    };
  });
  app.post("/v1/admin/growth/sync", { preHandler: requireAdmin }, async () => {
    const r = await syncMetrics(db, { force: true });
    await refreshCompetitors(db, { force: true });
    return r;
  });
  app.post("/v1/admin/growth/insights", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ days: z.number().int().min(7).max(180).default(30), focus: z.string().max(500).optional() }).parse(req.body ?? {});
    const r = await createInsight(db, { days: b.days, focus: b.focus, by: req.user!.id });
    await audit(db, req.user!.id, "growth.insight", r.id, { source: r.source, days: b.days });
    return r;
  });
  app.get("/v1/admin/growth/insights/:id", { preHandler: requireAdmin }, async (req) => {
    const r = await db.one(`SELECT * FROM growth_insights WHERE id=$1`, [z.string().uuid().parse((req.params as any).id)]);
    if (!r) throw notFound("Report");
    return insightView(r, await db.query(`SELECT * FROM growth_actions WHERE insight_id=$1 ORDER BY id`, [r.id]));
  });
  app.post("/v1/admin/growth/actions/:id/:decision", { preHandler: requireAdmin }, async (req) => {
    const { id, decision } = z.object({ id: z.string().uuid(), decision: z.enum(["apply", "dismiss"]) }).parse(req.params);
    const a = await db.one(`UPDATE growth_actions SET status='working' WHERE id=$1 AND status IN ('pending','failed') RETURNING *`, [id]);
    if (!a) throw conflict("decided", "This action has already been decided");
    if (decision === "dismiss") {
      await db.query(`UPDATE growth_actions SET status='dismissed', decided_by=$2, decided_at=now() WHERE id=$1`, [id, req.user!.id]);
      return { id, status: "dismissed" };
    }
    try {
      const result = await applyAction(db, a, req.user!.id);
      await db.query(`UPDATE growth_actions SET status='applied', result=$3, decided_by=$2, decided_at=now() WHERE id=$1`, [id, req.user!.id, result]);
      await audit(db, req.user!.id, "growth.action", id, { type: a.type, params: a.params, result });
      return { id, status: "applied", result };
    } catch (e) {
      const msg = e instanceof z.ZodError ? "This action's details aren't valid any more" : (e as any).problem?.title ?? (e as Error).message;
      await db.query(`UPDATE growth_actions SET status='failed', result=$2 WHERE id=$1`, [id, String(msg).slice(0, 300)]);
      throw bad(String(msg));
    }
  });

  // Competitors
  const Comp = z.object({
    name: z.string().trim().min(2).max(80), platform: z.enum(COMPETITOR_PLATFORMS), handle: z.string().trim().max(120).nullable().optional(),
    url: z.string().url().max(300).nullable().optional().or(z.literal("")), notes: z.string().max(2000).nullable().optional(),
    stats: z.object({ followers: z.number().int().min(0).optional(), postsPerWeek: z.number().min(0).max(200).optional(), avgLikes: z.number().min(0).optional(), avgComments: z.number().min(0).optional(), engagementRate: z.number().min(0).max(100).optional() }).optional(),
  });
  app.post("/v1/admin/growth/competitors", { preHandler: requireAdmin }, async (req) => {
    const b = Comp.parse(req.body);
    const row = await db.one(
      `INSERT INTO social_competitors (name, platform, handle, url, notes, stats, stats_at, stats_source, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [b.name, b.platform, b.handle || null, b.url || null, b.notes ?? null, b.stats ? JSON.stringify(b.stats) : null, b.stats ? new Date() : null, b.stats ? "manual" : null, req.user!.id]);
    await loadCompetitorNames(db);
    await audit(db, req.user!.id, "growth.competitor_add", row.id, { name: b.name });
    return competitorView(row);
  });
  app.patch("/v1/admin/growth/competitors/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = Comp.partial().parse(req.body);
    const r = await db.one(`SELECT * FROM social_competitors WHERE id=$1`, [id]);
    if (!r) throw notFound("Competitor");
    const row = await db.one(
      `UPDATE social_competitors SET name=$2, platform=$3, handle=$4, url=$5, notes=$6, stats=COALESCE($7, stats), stats_at=CASE WHEN $7::jsonb IS NULL THEN stats_at ELSE now() END,
              stats_source=CASE WHEN $7::jsonb IS NULL THEN stats_source ELSE 'manual' END WHERE id=$1 RETURNING *`,
      [id, b.name ?? r.name, b.platform ?? r.platform, b.handle !== undefined ? b.handle || null : r.handle, b.url !== undefined ? b.url || null : r.url, b.notes !== undefined ? b.notes : r.notes, b.stats ? JSON.stringify(b.stats) : null]);
    await loadCompetitorNames(db);
    return competitorView(row);
  });
  app.delete("/v1/admin/growth/competitors/:id", { preHandler: requireAdmin }, async (req) => {
    await db.query(`DELETE FROM social_competitors WHERE id=$1`, [z.string().uuid().parse((req.params as any).id)]);
    await loadCompetitorNames(db);
    return { ok: true };
  });
  app.post("/v1/admin/growth/competitors/:id/refresh", { preHandler: requireAdmin }, async (req) => {
    const r = await db.one(`SELECT * FROM social_competitors WHERE id=$1`, [z.string().uuid().parse((req.params as any).id)]);
    if (!r) throw notFound("Competitor");
    try {
      const s = await fetchCompetitor(r.platform, r.handle ?? "");
      return competitorView(await db.one(`UPDATE social_competitors SET stats=$2, stats_at=now(), stats_source='api', stats_error=NULL WHERE id=$1 RETURNING *`, [r.id, JSON.stringify(s)]));
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300);
      await db.query(`UPDATE social_competitors SET stats_error=$2 WHERE id=$1`, [r.id, msg]);
      throw e instanceof ConnectError ? bad(msg) : e;
    }
  });
}
