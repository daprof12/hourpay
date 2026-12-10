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
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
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
const site = { lat: 6.6018, lng: 3.3515 }; // Ikeja
const job = (over: object) => ({
  title: "Fix my industrial sewing machine", description: "My Juki industrial machine skips stitches and the motor is noisy. Needs servicing and repair.",
  ...site, area: "Allen Avenue", address: "12 Allen Avenue, Ikeja", rateKobo: 25_000_00, hoursPerDay: 3, days: 1, startsAt: new Date().toISOString(), ...over,
});

let admin: S, hirer: S, worker: S, electrician: S;

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "cr-admin-device", "Hourpay Admin");
  hirer = await onboard("08035550001", "cr-hirer-device", "Amaka Eze");
  worker = await onboard("08035550002", "cr-worker-device", "Sule Musa");
  electrician = await onboard("08035550003", "cr-elec-device", "Tobi Ade");
  await call(electrician, "PUT", "/v1/me/skills/electrician", { rateKobo: 3000_00, ...site });
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 500_000_00 });
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("custom job requests: skills that aren't on the list", () => {
  let jobId = "";

  it("posts a custom request with the hirer's own skill name and rate", async () => {
    const r = await call(hirer, "POST", "/v1/jobs", job({ category: "custom", customSkill: "  sewing   machine repair engineer " }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ category: "custom", custom: true, categoryName: "Sewing machine repair engineer", rateKobo: 25_000_00 });
    jobId = r.body.id;
    expect((await call(hirer, "POST", `/v1/jobs/${jobId}/fund`)).body.status).toBe("live");
  });

  it("checks the skill name and refuses 'vetted only'", async () => {
    expect((await call(hirer, "POST", "/v1/jobs", job({ category: "custom" }))).status).toBe(400);
    expect((await call(hirer, "POST", "/v1/jobs", job({ category: "custom", customSkill: "call 08031234567" }))).status).toBe(400);
    expect((await call(hirer, "POST", "/v1/jobs", job({ category: "custom", customSkill: "Kiln repairer", vettedOnly: true }))).status).toBe(400);
    expect((await call(hirer, "POST", "/v1/jobs", job({ category: "custom", customSkill: "Kiln repairer", rateKobo: 100_00 }))).status).toBe(400); // below the wage floor
  });

  it("uses the listed skill when the words match one", async () => {
    const r = await call(hirer, "POST", "/v1/jobs", job({ category: "custom", customSkill: "plumber", title: "Fix a leaking kitchen sink" }));
    expect(r.body).toMatchObject({ category: "plumber", custom: false, categoryName: "Plumber" });
  });

  it("is never offered as a skill to pick", async () => {
    const cats = (await call(null, "GET", "/v1/categories")).body;
    expect(cats.some((c: any) => c.slug === "custom")).toBe(false);
    expect((await call(worker, "PUT", "/v1/me/skills/custom", { rateKobo: 3000_00, ...site })).status).toBeGreaterThanOrEqual(400);
  });

  it("shows in every nearby worker's feed, even ones with other skills, and they can offer", async () => {
    for (const w of [worker, electrician]) {
      const feed = (await call(w, "GET", `/v1/feed?lat=${site.lat}&lng=${site.lng}`)).body;
      expect(feed.find((j: any) => j.id === jobId)).toMatchObject({ custom: true, categoryName: "Sewing machine repair engineer" });
    }
    const o = await call(worker, "POST", `/v1/jobs/${jobId}/offers`, { rateKobo: 22_000_00 });
    expect(o.status).toBe(200);
    expect(o.body.isCounter).toBe(true);
    expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).status).toBe(200);
    const e = (await call(worker, "GET", "/v1/engagements")).body[0];
    expect(e).toMatchObject({ categoryName: "Sewing machine repair engineer", rateKobo: 22_000_00 });
  });

  it("lets staff see demand and map the requests to a real skill", async () => {
    await call(hirer, "POST", "/v1/jobs/" + (await call(hirer, "POST", "/v1/jobs", job({ category: "custom", customSkill: "Sewing Machine Repair Engineer", title: "Service two sewing machines" }))).body.id + "/fund");
    expect((await call(hirer, "GET", "/v1/admin/custom-requests")).status).toBe(403);
    const list = (await call(admin, "GET", "/v1/admin/custom-requests")).body;
    expect(list[0]).toMatchObject({ key: "sewing machine repair engineer", jobs: 2, hirers: 1, offers: 1, topRateKobo: 25_000_00 });
    expect((await call(admin, "GET", "/v1/admin/overview")).body.counts.custom_skills).toBe(1);

    const created = await call(admin, "POST", "/v1/admin/categories", {
      name: "Sewing machine repairer", group: "Construction & trades", rateFloorKobo: 1000_00, highSafety: false,
      assessmentMode: "physical", assessmentFeeKobo: 5000_00, passMark: 70, active: true,
    });
    const m = await call(admin, "POST", "/v1/admin/custom-requests/map", { skill: list[0].skill, category: created.body.slug });
    expect(m.body.moved).toBe(2);
    expect((await call(admin, "GET", "/v1/admin/custom-requests")).body).toEqual([]);
    expect((await call(hirer, "GET", `/v1/jobs/${jobId}`)).body).toMatchObject({ custom: false, categoryName: "Sewing machine repairer" });
    const a = (await call(admin, "GET", "/v1/admin/audit?q=custom.map")).body;
    expect(a[0]).toMatchObject({ action: "custom.map", detail: { jobs: 2 } });
  });
});
