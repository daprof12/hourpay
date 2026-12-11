import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { setSocialFetch } from "../src/modules/social/publishers.js";
import { syncMetrics } from "../src/modules/social/metrics.js";
import { buildDigest } from "../src/modules/social/insights.js";
import { brandGuard } from "../src/modules/social/kit.js";
import { sendToContact } from "../src/modules/crm/core.js";
import { setInsightGenerator, setCopyGenerator } from "../src/modules/ai.js";

let db: Db;
let app: FastifyInstance;
type S = { token: string; device: string; id: string };
let admin: S;
const saved = { ...config.social };

async function call(s: S | null, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {}), ...headers } });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  let body: any = null;
  try { body = res.body ? JSON.parse(res.body) : null; } catch { body = res.body; }
  return { status: res.statusCode, body, headers: res.headers };
}
async function login(phone: string, device: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  return { token: r2.accessToken, device, id: r2.userId };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
function net(routes: Record<string, (url: URL, init: any) => Response>) {
  setSocialFetch(async (u: any, init: any) => {
    const url = new URL(String(u));
    for (const [k, f] of Object.entries(routes)) if (url.toString().includes(k)) return f(url, init);
    return json({ error: { message: `not mocked: ${url.pathname}` } }, 404);
  });
}
const BROWSER = { "user-agent": "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile" };
const blankParams = { contentType: "", audience: "", language: "", brief: "", count: 0, platform: "", time: "", setting: "", value: false, campaignId: "", status: "", dailyBudgetNaira: 0, channel: "" };

beforeAll(async () => {
  Object.assign(config.social, { facebookPageId: "", facebookPageToken: "", instagramToken: "", xToken: "", publicUrl: "http://web.test", mediaBaseUrl: "http://api.test" });
  db = await openDb({ memory: true });
  app = await buildApp(db);
  await app.ready();
  admin = await login(config.adminPhones[0], "growth-admin");
});
afterEach(() => { setSocialFetch(null); setInsightGenerator(null); setCopyGenerator(null); });
afterAll(async () => {
  Object.assign(config.social, saved);
  await app.close();
  await db.close();
});

describe("tracked links and where people come from", () => {
  let postId: string, code: string;
  it("every post link is a tracked /s/ link; people are counted, link previews aren't", async () => {
    const [post] = (await call(admin, "POST", "/v1/admin/social/posts", { kind: "custom", caption: "Find a shift today. #EverySkillPays", link: "http://web.test/?utm_source=facebook&utm_medium=social&utm_campaign=custom", platforms: ["facebook"] })).body;
    expect(post.link).toMatch(/^http:\/\/api\.test\/s\/[A-Za-z0-9]{7}$/);
    postId = post.id; code = post.link.split("/s/")[1];
    const bot = await call(null, "GET", `/s/${code}`, undefined, { "user-agent": "facebookexternalhit/1.1" });
    expect(bot.status).toBe(302);
    const r = await call(null, "GET", `/s/${code}`, undefined, BROWSER);
    const to = new URL(String(r.headers.location));
    expect(to.searchParams.get("utm_source")).toBe("facebook");
    expect(to.searchParams.get("utm_content")).toBe(`post-${code}`);
    expect((await db.one(`SELECT clicks FROM track_links WHERE code=$1`, [code])).clicks).toBe(1);
    expect(new URL(String((await call(null, "GET", "/s/nope123", undefined, BROWSER)).headers.location)).host).toBe("web.test");
  });

  it("a sign-up keeps its first source; partner enquiries from social are tagged in the CRM", async () => {
    const u = await login("08090001111", "growth-user");
    await call(u, "POST", "/v1/me/acquisition", { source: "facebook", medium: "social", campaign: "custom", content: `post-${code}` });
    await call(u, "POST", "/v1/me/acquisition", { source: "x", medium: "social" }); // first touch wins
    expect((await db.one(`SELECT acquisition FROM users WHERE id=$1`, [u.id])).acquisition).toMatchObject({ source: "facebook", medium: "social" });

    await call(null, "POST", "/v1/public/partner-enquiry", { name: "Ngozi Okafor", organisation: "Eko Events Ltd", email: "ngozi@ekoevents.test", interest: "employer", consent: true,
      acquisition: { source: "linkedin", medium: "social", campaign: "library" } });
    const c = await db.one(`SELECT source, source_detail, acquisition FROM crm_contacts WHERE email='ngozi@ekoevents.test'`);
    expect(c).toMatchObject({ source: "social", source_detail: "linkedin / social / library", acquisition: { source: "linkedin" } });
  });

  it("links to our site in CRM messages carry utm tags", async () => {
    const c = await db.one(`SELECT * FROM crm_contacts WHERE email='ngozi@ekoevents.test'`);
    await sendToContact(db, c, { channel: "email", template: { subject: "Staff for your next event", body: "See how it works: http://web.test/hire and https://example.org/x" }, transactional: true });
    const m = await db.one(`SELECT body, links FROM crm_messages WHERE contact_id=$1 ORDER BY created_at DESC LIMIT 1`, [c.id]);
    expect(m.links[0]).toContain("utm_source=crm");
    expect(m.links[0]).toContain("utm_medium=email");
    expect(m.links[1]).toBe("https://example.org/x"); // other sites are left alone
  });

  it("an ad gets its own tracked link", async () => {
    const ad = (await call(admin, "POST", "/v1/admin/social/campaigns", { name: "Yaba workers", platform: "meta", objective: "workers", status: "active", dailyBudgetKobo: 500_000 })).body;
    const l = (await call(admin, "POST", `/v1/admin/social/campaigns/${ad.id}/link`)).body;
    expect(l.url).toMatch(/\/s\//);
    expect((await call(admin, "POST", `/v1/admin/social/campaigns/${ad.id}/link`)).body.url).toBe(l.url); // made once
    const to = new URL(String((await call(null, "GET", new URL(l.url).pathname, undefined, BROWSER)).headers.location));
    expect([to.searchParams.get("utm_medium"), to.searchParams.get("utm_campaign")]).toEqual(["paid", `ad-${ad.id.slice(0, 8)}`]);
  });

  it("reads post results and followers from the connected account", async () => {
    net({ "fields=name&": () => json({ name: "Hourpay NG" }) });
    await call(admin, "POST", "/v1/admin/social/channels/facebook/token", { id: "555", token: "page-token" });
    await db.query(`UPDATE social_posts SET status='published', published_at=now() - interval '2 hours', external_id='555_1' WHERE id=$1`, [postId]);
    net({
      "/555_1?fields=shares": () => json({ shares: { count: 4 }, reactions: { summary: { total_count: 30 } }, comments: { summary: { total_count: 6 } },
        insights: { data: [{ name: "post_impressions", values: [{ value: 1200 }] }, { name: "post_impressions_unique", values: [{ value: 900 }] }, { name: "post_clicks", values: [{ value: 41 }] }] } }),
      "/555?fields=followers_count": () => json({ followers_count: 2300 }),
    });
    const r = await syncMetrics(db, { force: true });
    expect(r).toMatchObject({ ran: true, posts: 1, failed: 0, followers: 1 });
    expect((await db.one(`SELECT metrics FROM social_posts WHERE id=$1`, [postId])).metrics).toEqual({ impressions: 1200, reach: 900, clicks: 41, likes: 30, comments: 6, shares: 4 });
    const d = await buildDigest(db, 30);
    expect(d.social.byPlatform[0]).toMatchObject({ platform: "facebook", posts: 1, impressions: 1200, engagements: 40, clicks: 1, engagementRate: 3.3 });
    expect(d.social.followers).toEqual([{ platform: "facebook", followers: 2300, change: 0 }]);
    const fb = d.funnel.find((f) => f.source === "facebook / social")!;
    expect(fb).toMatchObject({ clicks: 1, signups: 1 });
    expect(d.funnel.find((f) => f.source === "linkedin / social")).toMatchObject({ crmContacts: 1 });
    expect(d.funnel.find((f) => f.source === "crm / email")).toBeUndefined(); // nobody clicked yet
    // Claude only ever gets aggregates: no names, emails or phone numbers.
    const text = JSON.stringify(d);
    for (const pii of ["Ngozi", "ngozi@ekoevents.test", "08090001111", "2348090001111", "Eko Events"]) expect(text).not.toContain(pii);
  });
});

describe("competitors", () => {
  it("staff add a competitor; its name is then blocked in our posts", async () => {
    const c = (await call(admin, "POST", "/v1/admin/growth/competitors", { name: "Rivalwork", platform: "instagram", handle: "@rivalwork", notes: "Posts daily reels; offers a referral bonus",
      stats: { followers: 12000, postsPerWeek: 7 } })).body;
    expect(c).toMatchObject({ name: "Rivalwork", statsSource: "manual", canFetch: true });
    expect(brandGuard("Better than Rivalwork, every time")).toContain("Names a competitor");
    expect(brandGuard("Rival work is hard")).not.toContain("Names a competitor");
  });

  it("reads public Instagram numbers through our own account (Business Discovery), or explains what's needed", async () => {
    const c = (await call(admin, "GET", "/v1/admin/growth")).body.competitors[0];
    const no = await call(admin, "POST", `/v1/admin/growth/competitors/${c.id}/refresh`);
    expect(no.status).toBe(400);
    expect(no.body.title).toContain("Connect your own Instagram account");
    net({ "fields=username&": () => json({ username: "hourpayng" }) });
    await call(admin, "POST", "/v1/admin/social/channels/instagram/token", { id: "1784", token: "ig-token" });
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    net({ "business_discovery": (u) => {
      expect(decodeURIComponent(u.search)).toContain("business_discovery.username(rivalwork)");
      return json({ business_discovery: { followers_count: 15000, media_count: 300, media: { data: [
        { timestamp: day(1), like_count: 300, comments_count: 20, media_type: "VIDEO", caption: "Reel" }, { timestamp: day(8), like_count: 100, comments_count: 10, media_type: "IMAGE", caption: "Post" }] } } });
    } });
    const r = (await call(admin, "POST", `/v1/admin/growth/competitors/${c.id}/refresh`)).body;
    expect(r).toMatchObject({ statsSource: "api", stats: { followers: 15000, posts: 300, avgLikes: 200, avgComments: 15, engagementRate: 1.43, postsPerWeek: 2 } });
  });
});

describe("Claude's report and actions", () => {
  it("without Claude, the built-in rules write a report", async () => {
    const r = (await call(admin, "POST", "/v1/admin/growth/insights", { days: 30 })).body;
    expect(r.source).toBe("rules");
    expect(r.summary).toMatch(/1 posts|posts/);
    const g = (await call(admin, "GET", "/v1/admin/growth")).body;
    expect(g.latest.id).toBe(r.id);
    expect(g.digest.social.published).toBe(1);
  });

  it("Claude's actions run only when approved, within limits", async () => {
    const ad = (await call(admin, "GET", "/v1/admin/social/campaigns")).body[0];
    let given: any;
    setInsightGenerator(async (digest, focus) => { given = { digest, focus }; return {
      summary: "Facebook drives sign-ups; email opens are fine.",
      highlights: [{ title: "Facebook clicks convert", detail: "1 click, 1 sign-up" }],
      findings: [{ area: "funnel", title: "Facebook converts", detail: "Small sample", evidence: "1 click", confidence: "low" }],
      actions: [
        { type: "set_post_time", title: "Post on Facebook at 19:00", why: "Evening posts do better", impact: "Reach", params: { ...blankParams, platform: "facebook", time: "19:00" } },
        { type: "ad_budget", title: "Double the budget", why: "Cheap results", impact: "More results", params: { ...blankParams, campaignId: ad.id, dailyBudgetNaira: 10_000 } },
        { type: "ad_status", title: "Pause Yaba workers", why: "Costly", impact: "Saves money", params: { ...blankParams, campaignId: ad.id, status: "paused" } },
        { type: "generate_content", title: "Two carousels for hirers", why: "Carousels engage", impact: "Engagement", params: { ...blankParams, contentType: "carousel", audience: "hirers", language: "en", count: 2, brief: "Event staff by the hour" } },
        { type: "advice", title: "Reply to comments within 2 hours", why: "Comments go unanswered", impact: "Trust", params: blankParams },
      ],
    }; });
    const r = (await call(admin, "POST", "/v1/admin/growth/insights", { days: 30, focus: "Which channel brings hirers?" })).body;
    expect(r).toMatchObject({ source: "ai", summary: "Facebook drives sign-ups; email opens are fine." });
    expect(given.focus).toBe("Which channel brings hirers?");
    expect(given.digest.ads[0]).toMatchObject({ name: "Yaba workers", dailyBudgetNaira: 5000 });
    const byType = (t: string) => r.actions.find((a: any) => a.type === t);
    expect(byType("set_post_time").params).toEqual({ platform: "facebook", time: "19:00", value: false });
    expect((await db.one(`SELECT post_time FROM social_channels WHERE platform='facebook'`)).post_time).not.toBe("19:00"); // nothing happens yet

    expect((await call(admin, "POST", `/v1/admin/growth/actions/${byType("set_post_time").id}/apply`)).body).toMatchObject({ status: "applied", result: "Facebook Page now posts at 19:00" });
    expect((await db.one(`SELECT post_time FROM social_channels WHERE platform='facebook'`)).post_time).toBe("19:00");
    expect((await call(admin, "POST", `/v1/admin/growth/actions/${byType("set_post_time").id}/apply`)).status).toBe(409); // once

    const big = await call(admin, "POST", `/v1/admin/growth/actions/${byType("ad_budget").id}/apply`);
    expect(big.status).toBe(400);
    expect(big.body.title).toContain("more than 30%");
    expect(Number((await db.one(`SELECT daily_budget_kobo FROM social_campaigns WHERE id=$1`, [ad.id])).daily_budget_kobo)).toBe(500000);

    expect((await call(admin, "POST", `/v1/admin/growth/actions/${byType("ad_status").id}/apply`)).body.result).toContain("make the same change in the ad manager");
    const gen = (await call(admin, "POST", `/v1/admin/growth/actions/${byType("generate_content").id}/apply`)).body;
    expect(gen.result).toMatch(/new carousels in the Kit library, waiting for approval/);
    expect((await db.query(`SELECT 1 FROM social_library WHERE status='pending' AND pillar='Generated · Carousels'`)).length).toBeGreaterThan(0);
    expect((await call(admin, "POST", `/v1/admin/growth/actions/${byType("advice").id}/dismiss`)).body.status).toBe("dismissed");
    const audit = await db.query(`SELECT action FROM audit_log WHERE action='growth.action'`);
    expect(audit.length).toBe(3);
  });

  it("is admin-only", async () => {
    const u = await login("08090002222", "growth-user2");
    expect((await call(u, "GET", "/v1/admin/growth")).status).toBe(403);
    expect((await call(u, "POST", "/v1/admin/growth/insights", {})).status).toBe(403);
  });
});
