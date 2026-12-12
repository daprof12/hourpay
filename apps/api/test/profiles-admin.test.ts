import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  const json = res.headers["content-type"]?.toString().includes("json");
  return { status: res.statusCode, body: json && res.body ? JSON.parse(res.body) : res.rawPayload, headers: res.headers };
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } });
  const b = JSON.parse(r2.body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  return s;
}

let worker: S;
let admin: S;
let handle = "";

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  worker = await onboard("08037770001", "prof-worker-device", "Chidinma Eze");
  admin = await onboard("08000000000", "prof-admin-device", "Hourpay Admin");
  await call(worker, "PUT", "/v1/me/skills/ui-designer", { rateKobo: 5000_00, lat: 6.6018, lng: 3.3515 });
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("public profile", () => {
  it("creates a share link and lets the user edit their profile", async () => {
    const p = await call(worker, "GET", "/v1/me/profile");
    expect(p.body.handle).toMatch(/^chidinma-[a-z0-9]{4}$/);
    expect(p.body.sharePath).toBe(`/p/${p.body.handle}`);
    expect((await call(worker, "PUT", "/v1/me/profile", { handle: "Bad Handle!" })).status).toBe(400);
    expect((await call(worker, "PUT", "/v1/me/profile", { handle: "chidinma-designs", headline: "UI designer · fintech apps", bio: "I design mobile apps for Nigerian startups." })).status).toBe(200);
    expect((await call(admin, "PUT", "/v1/me/profile", { handle: "chidinma-designs" })).body.code).toBe("handle_taken");
    handle = "chidinma-designs";
  });

  it("is viewable without logging in, with no phone or full name", async () => {
    const p = await call(null, "GET", `/v1/public/profiles/${handle}`);
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ name: "Chidinma E.", headline: "UI designer · fintech apps", verified: true, city: "Ikeja", state: "Lagos" });
    expect(p.body.skills).toEqual([expect.objectContaining({ name: "UI designer", rateKobo: 500000, vetted: false })]);
    // No work done yet: an empty earned portfolio (there is nothing to upload).
    expect(p.body.portfolio.summary).toMatchObject({ jobsDone: 0, earnedKobo: 0, rating: null, reviews: 0 });
    expect(p.body.portfolio.jobs).toEqual([]);
    expect(JSON.stringify(p.body)).not.toMatch(/Eze|\+234|phone/);
    expect((await call(worker, "POST", "/v1/me/portfolio", { title: "Uploads are gone" })).status).toBe(404);

    await call(worker, "PUT", "/v1/me/profile", { showFullName: true });
    expect((await call(null, "GET", `/v1/public/profiles/${handle}`)).body.name).toBe("Chidinma Eze");
    await call(worker, "PUT", "/v1/me/profile", { profilePublic: false });
    expect((await call(null, "GET", `/v1/public/profiles/${handle}`)).status).toBe(404);
    await call(worker, "PUT", "/v1/me/profile", { profilePublic: true });
  });

});

describe("business page", () => {
  it("is public once approved, and the owner can update it", async () => {
    const owner = await onboard("08037770002", "prof-biz-device", "Bisi Ade");
    const biz = await call(owner, "POST", "/v1/businesses", {
      name: "Bisi Design School", cacNumber: "BN 3456789", state: "Lagos", city: "Ikeja", address: "9 Allen Avenue, Ikeja", offersTraining: true, offersAssessment: false,
    });
    expect((await call(null, "GET", `/v1/public/businesses/${biz.body.id}`)).status).toBe(404);
    await call(admin, "POST", `/v1/admin/businesses/${biz.body.id}/review`, { decision: "approve" });
    expect((await call(owner, "PUT", `/v1/businesses/${biz.body.id}/profile`, { about: "Figma and product design bootcamps.", website: "https://bisi.example" })).status).toBe(200);
    expect((await call(worker, "PUT", `/v1/businesses/${biz.body.id}/profile`, { about: "hijack" })).status).toBe(404);
    await call(owner, "POST", `/v1/businesses/${biz.body.id}/programs`, { category: "ui-designer", title: "UI design bootcamp", description: "Twelve weeks of Figma, design systems and real client briefs.", mode: "hybrid", durationWeeks: 12, priceKobo: 120_000_00 });
    const page = await call(null, "GET", `/v1/public/businesses/${biz.body.id}`);
    expect(page.body).toMatchObject({ name: "Bisi Design School", about: "Figma and product design bootcamps.", website: "https://bisi.example", cacRegistered: true });
    expect(page.body.programs[0]).toMatchObject({ title: "UI design bootcamp", priceKobo: 12_000_000 });
    expect(JSON.stringify(page.body)).not.toMatch(/BN3456789|owner/);

    // Staff can send the owner a note without changing the status; the owner is told every time.
    const inbox = async () => (await db.query(`SELECT title, body FROM notifications WHERE user_id=$1 ORDER BY created_at`, [owner.id])).map((r) => r.title);
    expect(await inbox()).toContain("Bisi Design School is approved");
    expect((await call(admin, "POST", `/v1/admin/businesses/${biz.body.id}/review`, { decision: "note" })).status).toBe(400);
    const noted = await call(admin, "POST", `/v1/admin/businesses/${biz.body.id}/review`, { decision: "note", note: "Please add your training venue photos." });
    expect(noted.body).toMatchObject({ status: "approved", reviewNote: "Please add your training venue photos." });
    expect(await inbox()).toContain("A note from Hourpay about Bisi Design School");
    expect((await call(owner, "GET", "/v1/businesses/mine")).body.find?.((b: any) => b.id === biz.body.id)?.reviewNote ?? noted.body.reviewNote).toBe("Please add your training venue photos.");
    expect((await call(admin, "POST", `/v1/admin/businesses/${biz.body.id}/review`, { decision: "suspend" })).body.title).toMatch(/Tell the owner why/);
    const log = await db.one(`SELECT detail FROM audit_log WHERE action='business.note' AND target=$1`, [biz.body.id]);
    expect(log.detail).toMatchObject({ note: "Please add your training venue photos.", from: "approved", to: "approved" });
  });
});

describe("admin console", () => {
  it("is admins only", async () => {
    expect((await call(worker, "GET", "/v1/admin/overview")).status).toBe(403);
    expect((await call(worker, "POST", "/v1/admin/categories", {})).status).toBe(403);
  });

  it("adds a new skill, edits it and retires it", async () => {
    const add = await call(admin, "POST", "/v1/admin/categories", {
      name: "Welder", group: "Construction & trades", rateFloorKobo: 1500_00, highSafety: false, assessmentMode: "physical", assessmentFeeKobo: 5000_00, passMark: 70, active: true,
    });
    expect(add.body).toMatchObject({ slug: "welder", name: "Welder", assessmentMode: "physical" });
    expect((await call(admin, "POST", "/v1/admin/categories", { ...add.body, name: "welder" })).body.code).toBe("skill_exists");
    expect((await call(worker, "GET", "/v1/categories")).body.map((c: any) => c.slug)).toContain("welder");

    await call(admin, "PATCH", "/v1/admin/categories/welder", { assessmentFeeKobo: 7000_00, passMark: 75 });
    const cat = (await call(worker, "GET", "/v1/vetting/catalog")).body.find((c: any) => c.category === "welder");
    expect(cat).toMatchObject({ feeKobo: 700000, passMark: 75 });

    await call(admin, "PATCH", "/v1/admin/categories/welder", { active: false });
    expect((await call(worker, "GET", "/v1/categories")).body.map((c: any) => c.slug)).not.toContain("welder");
    expect((await call(worker, "PUT", "/v1/me/skills/welder", { rateKobo: 2000_00, lat: 6.6, lng: 3.35 })).status).toBe(400);
    const all = (await call(admin, "GET", "/v1/admin/categories")).body;
    expect(all.categories.find((c: any) => c.slug === "welder").active).toBe(false);
  });

  it("manages question banks", async () => {
    const qs = (await call(admin, "GET", "/v1/admin/questions?category=electrician")).body;
    expect(qs.length).toBeGreaterThanOrEqual(6);
    expect(qs[0]).toHaveProperty("answerIndex");
    await call(admin, "PATCH", `/v1/admin/questions/${qs[0].id}`, { active: false });
    const cats = (await call(admin, "GET", "/v1/admin/categories")).body.categories;
    expect(cats.find((c: any) => c.slug === "electrician").questions).toBe(qs.length - 1);
  });

  it("grants and revokes a Vetted badge with a reason, and it shows on the profile", async () => {
    const found = (await call(admin, "GET", "/v1/admin/workers?q=Chidinma")).body;
    expect(found[0]).toMatchObject({ name: "Chidinma Eze", category: "ui-designer", vetted: false });
    expect((await call(admin, "POST", "/v1/admin/vetted", { userId: worker.id, category: "ui-designer", action: "grant", reason: "short" })).status).toBe(400);
    await call(admin, "POST", "/v1/admin/vetted", { userId: worker.id, category: "ui-designer", action: "grant", reason: "Google UX certificate checked by staff", months: 12 });
    expect((await call(null, "GET", `/v1/public/profiles/${handle}`)).body.skills[0].vetted).toBe(true);
    expect((await call(admin, "GET", "/v1/admin/vetted")).body[0]).toMatchObject({ name: "Chidinma Eze", via: "staff" });

    await call(admin, "POST", "/v1/admin/vetted", { userId: worker.id, category: "ui-designer", action: "revoke", reason: "Certificate could not be confirmed" });
    expect((await call(null, "GET", `/v1/public/profiles/${handle}`)).body.skills[0].vetted).toBe(false);
    const log = await db.query(`SELECT action FROM audit_log WHERE target=$1 ORDER BY id`, [worker.id]);
    expect(log.map((l) => l.action)).toEqual(["vetting.grant:ui-designer", "vetting.revoke:ui-designer"]);
    const told = await db.query(`SELECT title, body FROM notifications WHERE user_id=$1 AND title LIKE '%vett%' ORDER BY created_at`, [worker.id]);
    expect(told.map((t) => t.title)).toEqual(["You're vetted in UI designer", "Your UI designer vetting was removed"]);
    expect(told[1].body).toContain("Certificate could not be confirmed");
  });

  it("pauses training programmes and shows a dashboard", async () => {
    const programs = (await call(admin, "GET", "/v1/admin/training")).body.programs;
    expect(programs[0]).toMatchObject({ title: "UI design bootcamp", active: true, live: true });
    await call(admin, "POST", `/v1/admin/training/${programs[0].id}`, { action: "pause", reason: "Course content being reviewed" });
    expect((await call(worker, "GET", "/v1/training")).body).toHaveLength(0);
    const o = (await call(admin, "GET", "/v1/admin/overview")).body;
    expect(o.counts).toMatchObject({ businesses_approved: 1 });
    expect(o.revenueKobo).toHaveProperty("assessment_revenue");
  });
});
