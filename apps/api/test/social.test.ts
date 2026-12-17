import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { publishDue, runAutopilot } from "../src/modules/social/routes.js";
import { setSocialFetch, linkedinText } from "../src/modules/social/publishers.js";
import { captionLength } from "../src/modules/social/content.js";
import { hasFfmpeg } from "../src/modules/social/cards.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };
const media = mkdtempSync(join(tmpdir(), "hp-social-"));

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  const json = res.headers["content-type"]?.toString().includes("json");
  return { status: res.statusCode, body: json && res.body ? JSON.parse(res.body) : null, raw: res.rawPayload, type: String(res.headers["content-type"]) };
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  return s;
}

let admin: S, hirer: S;
const site = { lat: 6.5095, lng: 3.3711 };
const saved = { ...config.social };

beforeAll(async () => {
  config.social.mediaDir = media;
  config.social.launchDate = "";
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "soc-admin-device", "Hourpay Admin");
  hirer = await onboard("08051110001", "soc-hirer-device", "Ada Obi");
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 500_000_00 });
});
afterEach(() => setSocialFetch(null));
afterAll(async () => {
  Object.assign(config.social, saved);
  await app.close();
  await db.close();
  rmSync(media, { recursive: true, force: true });
});

async function postJob(title: string, area: string, rateKobo: number, category = "tiler") {
  const j = await call(hirer, "POST", "/v1/jobs", {
    category, title, description: "Tile the kitchen floor and the walls behind the sink, neatly and level.",
    ...site, area, address: "14 Secret Close, Flat 3", rateKobo, hoursPerDay: 6, days: 2, headcount: 1, startsAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  if (j.status !== 200) console.error(j.body);
  expect(j.status).toBe(200);
  expect((await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`)).status).toBe(200);
  return j.body.id as string;
}

describe("social engine", () => {
  it("is for admins only", async () => {
    expect((await call(hirer, "GET", "/v1/admin/social")).status).toBe(403);
    expect((await call(hirer, "POST", "/v1/admin/social/autopilot/run")).status).toBe(403);
  });

  it("autopilot posts nothing when there are no open jobs", async () => {
    expect((await call(admin, "POST", "/v1/admin/social/autopilot/run")).body.created).toBe(0);
  });

  it("daily jobs: one post per enabled channel, public details only, sized for each platform, once a day", async () => {
    for (let i = 0; i < 6; i++) await postJob(`Tile bathroom ${i}`, i % 2 ? "Yaba" : "Surulere", 2000_00 + i * 100_00);
    // Posting refuses contact details, but older or edited jobs might have them: the engine strips them anyway.
    await db.query(`UPDATE jobs SET title='Tile kitchen, call 08031234567' WHERE title='Tile bathroom 0'`);
    const r = await call(admin, "POST", "/v1/admin/social/autopilot/run");
    expect(r.body).toMatchObject({ created: 8, jobs: 6 }); // 8 channels are on by default
    expect((await call(admin, "POST", "/v1/admin/social/autopilot/run")).body.created).toBe(0); // once a day

    const posts = (await call(admin, "GET", "/v1/admin/social/posts?kind=daily_jobs")).body;
    expect(posts).toHaveLength(8);
    for (const p of posts) {
      expect(p.status).toBe("draft"); // waits for approval
      expect(p.caption).not.toContain("08031234567");
      expect(p.caption).not.toContain("Secret Close");
      expect(captionLength(p.platform, p.caption)).toBeLessThanOrEqual({ x: 280, threads: 500 }[p.platform as "x"] ?? 5000);
    }
    const x = posts.find((p: any) => p.platform === "x");
    expect(x.caption).toMatch(/\/s\/[A-Za-z0-9]{7}/); // a tracked link; it redirects to the site with utm tags
    const t = await db.one(`SELECT target FROM track_links WHERE post_id=$1`, [x.id]);
    expect(t.target).toContain("utm_source=x");
    expect(t.target).toContain("utm_medium=social");
    expect(posts.find((p: any) => p.platform === "tiktok").media).toBe("video");

    // The brand card is public (platforms fetch it) and shows no address or phone number.
    const svg = await call(null, "GET", `/v1/social/cards/${x.id}.svg`);
    expect(svg.type).toContain("image/svg+xml");
    expect(svg.raw.toString()).not.toContain("Secret Close");
    expect(svg.raw.toString()).not.toContain("08031234567");
    const jpg = await call(null, "GET", `/v1/social/cards/${x.id}.jpg`);
    expect(jpg.type).toContain("image/jpeg");
    expect(jpg.raw[0]).toBe(0xff);
    expect(jpg.raw[1]).toBe(0xd8);
  });

  it("publishes approved posts on connected platforms, retries failures, and leaves the rest manual", async () => {
    Object.assign(config.social, { facebookPageId: "123", facebookPageToken: "fb-test", xToken: "x-test" });
    const seen: string[] = [];
    setSocialFetch(async (url: any, init: any) => {
      const u = String(url);
      seen.push(u);
      if (u.includes("graph.facebook.com/v21.0/123/photos")) {
        const body = new URLSearchParams(init.body);
        expect(body.get("url")).toMatch(/\/v1\/social\/cards\/[0-9a-f-]{36}\.jpg$/);
        return new Response(JSON.stringify({ id: "999", post_id: "123_999" }), { status: 200 });
      }
      if (u.includes("api.x.com/2/tweets")) return new Response(JSON.stringify({ title: "Forbidden", detail: "You are not permitted" }), { status: 403 });
      return new Response("{}", { status: 404 });
    });
    const posts = (await call(admin, "GET", "/v1/admin/social/posts?kind=daily_jobs")).body;
    const fb = posts.find((p: any) => p.platform === "facebook");
    const x = posts.find((p: any) => p.platform === "x");
    const wa = posts.find((p: any) => p.platform === "whatsapp");
    expect(fb.manual).toBe(false);
    expect(wa.manual).toBe(true);
    // Drafts are never sent.
    expect((await publishDue(db)).published).toBe(0);
    for (const p of [fb, x, wa]) expect((await call(admin, "PATCH", `/v1/admin/social/posts/${p.id}`, { action: "approve" })).body.status).toBe("scheduled");

    expect(await publishDue(db)).toEqual({ published: 1, failed: 1 });
    const after = (await call(admin, "GET", "/v1/admin/social/posts?kind=daily_jobs")).body;
    expect(after.find((p: any) => p.id === fb.id)).toMatchObject({ status: "published", externalUrl: "https://www.facebook.com/123_999" });
    const x1 = after.find((p: any) => p.id === x.id);
    expect(x1).toMatchObject({ status: "scheduled", attempts: 1 });
    expect(x1.error).toContain("403");
    // Third failure gives up.
    await db.query(`UPDATE social_posts SET scheduled_at=now() - interval '1 minute' WHERE id=$1`, [x.id]);
    await publishDue(db);
    await db.query(`UPDATE social_posts SET scheduled_at=now() - interval '1 minute' WHERE id=$1`, [x.id]);
    await publishDue(db);
    expect((await call(admin, "GET", "/v1/admin/social/posts?platform=x")).body.find((p: any) => p.id === x.id).status).toBe("failed");
    // WhatsApp is never sent automatically; the admin posts it by hand and marks it.
    expect(after.find((p: any) => p.id === wa.id).status).toBe("scheduled");
    expect((await call(admin, "POST", `/v1/admin/social/posts/${wa.id}/publish`)).body.code).toBe("manual_platform");
    expect((await call(admin, "POST", `/v1/admin/social/posts/${wa.id}/posted`, { url: "https://whatsapp.com/channel/abc" })).body.status).toBe("published");
    expect((await call(admin, "PATCH", `/v1/admin/social/posts/${wa.id}`, { caption: "changed" })).status).toBe(409);
    Object.assign(config.social, { facebookPageId: "", facebookPageToken: "", xToken: "" });
  });

  it("countdown, library, skill, job and custom posts; captions are checked against each platform's limit", async () => {
    config.social.launchDate = new Date(Date.now() + 3_600_000 + 3 * 86_400_000).toISOString().slice(0, 10);
    const r = await runAutopilot(db, new Date(), { force: true });
    expect(r.daysToLaunch).toBe(3);
    const cd = (await call(admin, "GET", "/v1/admin/social/posts?kind=countdown")).body;
    expect(cd).toHaveLength(8);
    expect((await call(null, "GET", `/v1/social/cards/${cd[0].id}.svg`)).raw.toString()).toContain("DAYS TO GO");

    const lib = await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "stat_informal", platforms: ["x", "linkedin"] });
    expect(lib.status).toBe(200);
    expect(lib.body.find((p: any) => p.platform === "linkedin").caption).toContain("NBS Labour Force Survey");
    expect(captionLength("x", lib.body.find((p: any) => p.platform === "x").caption)).toBeLessThanOrEqual(280);

    const skill = await call(admin, "POST", "/v1/admin/social/posts", { kind: "skill", category: "tiler", platforms: ["instagram"], approve: true });
    expect(skill.body[0]).toMatchObject({ status: "scheduled", kind: "skill" });
    expect(skill.body[0].caption).toMatch(/6 open jobs/);

    const jobs = (await call(admin, "GET", "/v1/admin/social/posts?kind=daily_jobs")).body;
    expect(jobs.length).toBeGreaterThan(0);
    const one = await call(admin, "POST", "/v1/admin/social/posts", { kind: "job", jobId: (await db.one(`SELECT id FROM jobs LIMIT 1`)).id, platforms: ["facebook"] });
    expect(one.body[0].caption).not.toContain("Secret Close");

    const custom = await call(admin, "POST", "/v1/admin/social/posts", { kind: "custom", caption: "Build log: wallet-first payments shipped.", platforms: ["x"] });
    expect((await call(admin, "PATCH", `/v1/admin/social/posts/${custom.body[0].id}`, { caption: "a".repeat(300) })).status).toBe(400);
    expect((await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "nope", platforms: ["x"] })).status).toBe(404);
    config.social.launchDate = "";
  });

  it("LinkedIn text escapes reserved characters and keeps hashtags", () => {
    expect(linkedinText("Pay (per hour) #EverySkillPays")).toBe("Pay \\(per hour\\) {hashtag|\\#|EverySkillPays}");
  });

  it("ad campaigns track spend and cost per result", async () => {
    const c = await call(admin, "POST", "/v1/admin/social/campaigns", { name: "Yaba workers", platform: "meta", objective: "workers", dailyBudgetKobo: 20_000_00, audience: "Yaba + 10km" });
    expect(c.body.status).toBe("draft");
    const u = await call(admin, "PATCH", `/v1/admin/social/campaigns/${c.body.id}`, { status: "active", spendKobo: 50_000_00, impressions: 40_000, clicks: 800, results: 40 });
    expect(u.body).toMatchObject({ status: "active", costPerResultKobo: 1_250_00, costPerClickKobo: 62_50, ctr: 0.02 });
    expect((await call(admin, "GET", "/v1/admin/social/campaigns")).body[0].id).toBe(c.body.id);
  });

  it("makes a 9:16 video for TikTok / Shorts / Reels", async () => {
    if (!(await hasFfmpeg())) return; // the server needs ffmpeg for videos
    const tt = (await call(admin, "GET", "/v1/admin/social/posts?kind=daily_jobs&platform=tiktok")).body[0];
    const v = await call(null, "GET", `/v1/social/media/${tt.id}.mp4`);
    expect(v.status).toBe(200);
    expect(v.type).toContain("video/mp4");
    expect(v.raw.subarray(4, 8).toString()).toBe("ftyp");
  }, 120_000);
});

describe("generate every content type", () => {
  it("offers all twelve content types under Generate", async () => {
    const o = (await call(admin, "GET", "/v1/admin/social")).body;
    expect(o.contentTypes).toHaveLength(12);
    expect(o.contentTypes.every((t: any) => t.generate)).toBe(true);
  });

  it("jobs: finds the open jobs on Hourpay that the description asks for", async () => {
    await postJob("Harvest cassava on a 2-acre farm", "Ikorodu", 1500_00, "farm-hand");
    await postJob("Weed and water a vegetable farm", "Ikorodu", 1200_00, "farm-hand");
    await postJob("Feed poultry and clean the pens", "Ikorodu", 1300_00, "farm-hand");
    await postJob("Plant maize seedlings", "Epe", 1400_00, "farm-hand");
    await postJob("Deep clean a 2-bedroom flat", "Ikorodu", 2500_00, "cleaner");
    const g = await call(admin, "POST", "/v1/admin/social/library/generate", { type: "jobs", audience: "workers", count: 3, brief: "Farm jobs in Ikorodu" });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body).toMatchObject({ source: "data", matched: { skills: ["Farm hand / farming"], areas: ["Ikorodu"], jobs: 3 } });
    const [digest, ...singles] = g.body.items;
    expect(g.body.items).toHaveLength(3);
    expect(digest).toMatchObject({ contentType: "jobs", status: "pending", title: "Jobs · 3 farm hand jobs in Ikorodu" });
    expect(digest.card.jobs.map((j: any) => j.title).sort()).toEqual(["Feed poultry and clean the pens", "Harvest cassava on a 2-acre farm", "Weed and water a vegetable farm"]);
    expect(Object.values(digest.card.copy)).toEqual(["*3* farm hand jobs in *Ikorodu*"]); // the heading says what was asked for
    expect(digest.captionLong).toContain("Harvest cassava");
    expect(digest.captionLong).not.toContain("Plant maize"); // Epe
    expect(digest.captionLong).not.toContain("Deep clean"); // not a farm job
    expect(digest.captionLong).not.toContain("Secret Close"); // public details only
    for (const one of singles) expect(one.card).toMatchObject({ template: "job", skill: "Farm hand / farming", area: "Ikorodu" });
    expect((await app.inject({ url: digest.previewUrl })).statusCode).toBe(200);

    const one = (await call(admin, "POST", "/v1/admin/social/library/generate", { type: "jobs", audience: "workers", count: 2, brief: "farming work in Epe" })).body;
    expect(one.matched).toMatchObject({ areas: ["Epe"], jobs: 1 });
    expect(one.items.map((i: any) => i.card.template)).toEqual(["job"]); // one job: a single-job card
    const none = await call(admin, "POST", "/v1/admin/social/library/generate", { type: "jobs", audience: "workers", count: 3, brief: "Cleaners in Epe" });
    expect(none.status).toBe(409);
    expect(none.body.title).toMatch(/no open (home )?cleaner jobs in Epe/i);
  });

  it("launch countdown: the days the description names, from the countdown plan", async () => {
    const g = (await call(admin, "POST", "/v1/admin/social/library/generate", { type: "launch", audience: "everyone", count: 4, brief: "T-10 and launch day" })).body;
    expect(g.items.map((i: any) => i.card.days)).toEqual([10, 0]);
    expect(g.items[1].card).toMatchObject({ template: "launch", ground: "ochre", ask: "Join free today", contentType: "launch" });
    const safety = (await call(admin, "POST", "/v1/admin/social/library/generate", { type: "launch", audience: "everyone", count: 2, brief: "the safety day" })).body;
    expect(safety.items[0].card.eyebrow).toBe("T-5 · Safety");
  });

  it("headers and email art: variants of the kit's headers without Claude", async () => {
    const g = (await call(admin, "POST", "/v1/admin/social/library/generate", { type: "asset", audience: "everyone", count: 2 })).body;
    expect(g.source).toBe("template");
    expect(g.items.length).toBeGreaterThan(0);
    for (const i of g.items) expect(["banner", "emailhead"]).toContain(i.card.template);
  });
});
