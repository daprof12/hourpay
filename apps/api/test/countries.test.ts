import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { countryOfZone, localHour, missingFor, readPhone } from "../src/lib/countries.js";
import { rulesFor, setOverrides } from "../src/lib/rules.js";
import { inQuietHours, matchScore } from "../src/modules/notify.js";
import { DEFAULTS, FIELDS } from "../src/modules/settings.js";

let db: Db, app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };
const site = { lat: 6.4474, lng: 3.4723 };

async function call(s: S | null, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : { "x-device-id": "countries-anon" }), ...headers } });
  if (res.statusCode >= 500 && res.statusCode !== 503) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function signUp(phone: string, device: string, country?: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone, country });
  expect(r1.status).toBe(200);
  const b = (await call(null, "POST", "/v1/auth/otp/verify", { phone, country, code: r1.body.devCode }, { "x-device-id": device })).body;
  return { token: b.accessToken, device, id: b.userId };
}
async function onboard(phone: string, device: string, name: string) {
  const s = await signUp(phone, device);
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  const c = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: c.body.checkId, image: FRAME });
  await givePin(db, s.id);
  return s;
}
const job = (over: object = {}) => ({
  category: "electrician", title: "Rewire a two-bedroom flat", description: "Replace old wiring in two bedrooms and fit new sockets and switches.",
  ...site, area: "Lekki Phase 1", address: "3 Admiralty Way", rateKobo: 3000_00, hoursPerDay: 4, days: 1, headcount: 1, startsAt: new Date(Date.now() + 86_400_000).toISOString(), ...over,
});

let admin: S, hirer: S, worker: S, ama: S, jobId: string, gigId: string;
beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "co-admin-device", "Hourpay Admin");
  hirer = await onboard("08031990001", "co-hirer-device", "Ngozi Okafor");
  worker = await onboard("08031990002", "co-worker-device", "Musa Bello");
  await call(worker, "PUT", "/v1/me/skills/electrician", { rateKobo: 3000_00, ...site });
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 200_000_00 });
  jobId = (await call(hirer, "POST", "/v1/jobs", job())).body.id;
  expect((await call(hirer, "POST", `/v1/jobs/${jobId}/fund`)).status).toBe(200);
  gigId = (await call(worker, "POST", "/v1/gigs", { category: "electrician", title: "Socket and switch repairs", description: "I test, repair or replace faulty sockets and switches in your home, with parts you supply.", workMode: "onsite", payType: "fixed", priceKobo: 20_000_00, hours: 3, deliveryDays: 1 })).body.id;
  expect(gigId).toBeTruthy();
  ama = await signUp("024 123 4567", "co-ama-device", "GH");
});
afterAll(async () => {
  setOverrides(new Map());
  for (const [k, f] of Object.entries(FIELDS)) f.set(DEFAULTS[k]);
  await app.close();
  await db.close();
});

describe("phone numbers and sign-up", () => {
  it("reads numbers for the chosen country, and Nigerian ones as before", () => {
    expect(readPhone("0803 123 4567")).toEqual({ phone: "+2348031234567", country: "NG" });
    expect(readPhone("2348031234567")).toEqual({ phone: "+2348031234567", country: "NG" });
    expect(readPhone("024 123 4567", "GH")).toEqual({ phone: "+233241234567", country: "GH" });
    expect(readPhone("+233 24 123 4567", "NG")).toEqual({ phone: "+233241234567", country: "GH" });
    expect(readPhone("613 555 0123", "CA").country).toBe("CA"); // +1 is shared: the choice decides
    expect(() => readPhone("123", "GH")).toThrow(/valid mobile number for Ghana/);
    expect(() => readPhone("0803 123 4567", "ZZ")).toThrow(/Choose your country/);
  });

  it("guesses the visitor's country from the front door, then their time zone, then Nigeria", async () => {
    const at = async (q: string, h = {}) => (await call(null, "GET", `/v1/public/countries${q}`, undefined, h)).body;
    expect((await at("?tz=Africa/Accra", { "x-hourpay-country": "KE" })).detected).toBe("KE");
    const r = await at("?tz=Africa/Accra");
    expect(r.detected).toBe("GH");
    expect((await at("?tz=nonsense")).detected).toBe("NG");
    expect(r.countries.length).toBeGreaterThan(200);
    expect(r.countries.find((c: any) => c.code === "GH")).toMatchObject({ dial: "+233", signupOpen: true, workOpen: false });
    expect(countryOfZone("Asia/Calcutta")).toBe("IN");
  });

  it("puts a new person in the country they chose, and lets them change it only before the ID check", async () => {
    expect((await call(ama, "GET", "/v1/me")).body).toMatchObject({ phone: "+233241234567", country: { code: "GH", name: "Ghana", workOpen: false }, canChangeCountry: true });
    expect((await call(ama, "PUT", "/v1/me/country", { country: "KE" })).body.country.code).toBe("KE");
    expect((await call(ama, "PUT", "/v1/me/country", { country: "GH" })).status).toBe(200);
    expect((await call(worker, "PUT", "/v1/me/country", { country: "GH" })).body.code).toBe("country_locked");
  });

  it("caps codes per country, and can close sign-up while people already in can sign in", async () => {
    expect((await call(admin, "PUT", "/v1/admin/countries/KE", { codesPerHour: 1 })).status).toBe(200);
    expect((await call(null, "POST", "/v1/auth/otp/request", { phone: "0712 345 678", country: "KE" })).status).toBe(200);
    expect((await call(null, "POST", "/v1/auth/otp/request", { phone: "0712 345 679", country: "KE" })).body.code).toBe("otp_busy");
    await call(admin, "PUT", "/v1/admin/countries/GH", { signupOpen: false });
    expect((await call(null, "POST", "/v1/auth/otp/request", { phone: "024 123 9999", country: "GH" })).body.code).toBe("signup_closed");
    expect((await call(null, "POST", "/v1/auth/otp/request", { phone: "024 123 4567", country: "GH" })).body.code).not.toBe("signup_closed");
    await call(admin, "PUT", "/v1/admin/countries/GH", { signupOpen: true });
  });
});

describe("browsing by country", () => {
  it("shows each person their own country's jobs, gigs and workers first", async () => {
    const areas = (state: string) => call(ama, "PUT", "/v1/me/location-prefs", { mode: "areas", radiusKm: 10, areas: [{ state, city: null }] });
    expect((await areas("Lagos")).body.title).toMatch(/isn't in Ghana/); // changing country cleared the areas picked before
    expect((await areas("Greater Accra")).status).toBe(200);
    expect((await call(ama, "GET", "/v1/feed")).body).toEqual([]);
    expect((await call(ama, "GET", "/v1/gigs")).body).toEqual([]);
    expect((await call(ama, "GET", "/v1/workers/nearby")).body.workers).toEqual([]);
    expect((await call(worker, "GET", `/v1/feed?lat=${site.lat}&lng=${site.lng}`)).body.map((j: any) => j.id)).toEqual([jobId]);
  });

  it("lets them look at another country, without distances", async () => {
    const feed = (await call(ama, "GET", "/v1/feed?country=NG&lat=5.6&lng=-0.19")).body;
    expect(feed[0]).toMatchObject({ id: jobId, country: "NG", countryName: "Nigeria", address: null });
    expect(feed[0].distanceM).toBeUndefined();
    expect((await call(ama, "GET", "/v1/gigs?country=NG")).body[0]).toMatchObject({ id: gigId, country: "NG" });
    expect((await call(ama, "GET", "/v1/workers/nearby?country=NG&category=electrician")).body.workers).toHaveLength(1);
    expect((await call(ama, "GET", "/v1/insights?country=NG")).body.scope).toMatchObject({ country: "NG", countryName: "Nigeria" });
    expect((await call(ama, "GET", "/v1/insights")).body.topHirers).toEqual([]);
    expect((await call(worker, "GET", "/v1/feed?country=GH")).body).toEqual([]);
  });
});

describe("a country that isn't open for paid work", () => {
  it("refuses anything to do with ID, money or bookings", async () => {
    const tries: [string, string, object][] = [
      ["POST", "/v1/kyc/nin", { nin: "12345678901", fullName: "Ama Mensah" }], ["POST", "/v1/jobs", job()], ["POST", `/v1/jobs/${jobId}/offers`, {}],
      ["PUT", "/v1/me/skills/electrician", { rateKobo: 3000_00, ...site }], ["POST", "/v1/wallet/deposits", { amountKobo: 5000_00 }],
      ["POST", `/v1/gigs/${gigId}/buy`, { brief: "Please fix three sockets in my kitchen.", startsAt: new Date().toISOString(), area: "Osu", address: "12 Oxford Street", ...site }],
    ];
    for (const [m, u, b] of tries) {
      const r = await call(ama, m, u, b);
      expect([u, r.status, ["country_closed", "other_country"].includes(r.body.code)]).toEqual([u, 403, true]);
    }
    expect((await call(ama, "GET", "/v1/wallet")).body.payIn).toBeNull();
  });

  it("can't be switched on until its parts are built", async () => {
    const r = await call(admin, "PUT", "/v1/admin/countries/KE", { workOpen: true });
    expect(r.status).toBe(409);
    expect(r.body.title).toMatch(/Payments, payouts and prices in KES/);
    expect(missingFor("NG")).toEqual([]);
  });

  it("keeps work inside one country even between verified people", async () => {
    // A verified worker from elsewhere (as when a second country opens) can't apply here, and isn't alerted.
    await db.query(`UPDATE users SET country='GH' WHERE id=$1`, [worker.id]);
    await db.query(`INSERT INTO countries (code, signup_open, work_open) VALUES ('GH', true, true) ON CONFLICT (code) DO UPDATE SET work_open=true`);
    expect((await call(worker, "POST", `/v1/jobs/${jobId}/offers`, {})).status).toBe(403);
    const r = await call(hirer, "POST", "/v1/jobs", job({ inviteWorkerId: worker.id }));
    expect(r.body.code).toBe("other_country");
    const second = (await call(hirer, "POST", "/v1/jobs", job({ title: "Fit a new consumer unit" }))).body.id;
    expect((await call(hirer, "POST", `/v1/jobs/${second}/fund`)).body.workersAlerted).toBe(0);
    await db.query(`UPDATE users SET country='NG' WHERE id=$1`, [worker.id]);
    await db.query(`UPDATE countries SET work_open=false WHERE code='GH'`);
  });

  it("pauses new work in Nigeria when staff switch it off", async () => {
    await call(admin, "PUT", "/v1/admin/countries/NG", { workOpen: false });
    expect((await call(hirer, "POST", "/v1/jobs", job())).body.code).toBe("country_closed");
    await call(admin, "PUT", "/v1/admin/countries/NG", { workOpen: true });
    expect((await call(hirer, "POST", "/v1/jobs", job())).status).toBe(200);
  });
});

describe("admin by country", () => {
  it("is staff only, and lists every country with its numbers", async () => {
    expect((await call(ama, "GET", "/v1/admin/countries")).status).toBe(403);
    const list = (await call(admin, "GET", "/v1/admin/countries")).body;
    expect(list.find((c: any) => c.code === "GH")).toMatchObject({ users: 1, workOpen: false, currency: "GHS" });
    expect(list.find((c: any) => c.code === "NG")).toMatchObject({ workers: 1, workOpen: true, missing: [] });
  });

  it("filters the lists and counts", async () => {
    const get = async (u: string) => { const r = await call(admin, "GET", u); expect([u, r.status]).toEqual([u, 200]); return r.body; };
    expect((await get("/v1/admin/users?country=GH")).map((u: any) => u.id)).toEqual([ama.id]);
    expect((await get("/v1/admin/users")).length).toBe(4);
    expect(await get("/v1/admin/jobs?country=GH")).toEqual([]);
    expect((await get("/v1/admin/jobs?country=NG")).length).toBeGreaterThan(1);
    expect((await get("/v1/admin/overview?country=GH")).counts).toMatchObject({ users: 1, live_jobs: 0, workers: 0 });
    expect((await get("/v1/admin/overview")).counts.users).toBe(4);
    expect((await get("/v1/admin/locations?country=GH")).totals).toMatchObject({ users: 1, jobs: 0 });
    for (const c of ["", "country=GH", "country=NG"]) for (const p of ["disputes", "safety-events", "safety-events?status=open", "withdrawals", "custom-requests", "businesses", "assessments", "assessments/audits", "centres/quality", "training", "support/tickets", "chat-reports", "vetting/reviews", "locations?state=Lagos"]) {
      if (p.includes("state=") && c === "country=GH") continue;
      await get(`/v1/admin/${p}${c ? (p.includes("?") ? "&" : "?") + c : ""}`);
    }
    expect((await call(admin, "GET", "/v1/admin/users?country=ZZ")).status).toBe(400);
  });

  it("gives a country its own rules over the general ones", async () => {
    const put = (changes: object, country?: string) => call(admin, "PUT", "/v1/admin/settings", { changes, country });
    expect((await put({ "fees.employerPct": 12, "marketplace.maxCounterRounds": 4, "matching.trustPct": 150 }, "NG")).status).toBe(200);
    expect(rulesFor("NG")).toMatchObject({ fees: { employerBps: 1200, workerBps: 500 }, maxCounterRounds: 4, matching: { trustPct: 150 } });
    expect(rulesFor("GH").fees.employerBps).toBe(1000);
    expect(config.fees.employerBps).toBe(1000);
    const j = (await call(hirer, "POST", "/v1/jobs", job())).body;
    expect(j.cost.employerFeeBps).toBe(1200);
    expect((await call(hirer, "GET", `/v1/jobs/${j.id}`)).body.maxCounterRounds).toBe(4);
    expect((await call(null, "GET", "/v1/public/fees?country=NG")).body.employerPct).toBe(12);
    expect((await call(null, "GET", "/v1/public/fees?country=GH")).body.employerPct).toBe(10);
    // The general value still moves countries without their own.
    await put({ "fees.employerPct": 9 });
    expect([rulesFor("GH").fees.employerBps, rulesFor("NG").fees.employerBps]).toEqual([900, 1200]);
    const s = (await call(admin, "GET", "/v1/admin/settings?country=NG")).body.edit;
    expect([s.values["fees.employerPct"], s.defaults["fees.employerPct"]]).toEqual([12, 9]);
    expect(s.values["vetting.validityMonths"]).toBeUndefined();
    expect((await put({ "vetting.validityMonths": 12 }, "NG")).status).toBe(400);
    await put({ "fees.employerPct": null, "marketplace.maxCounterRounds": null, "matching.trustPct": null }, "NG");
    expect(rulesFor("NG").fees.employerBps).toBe(900);
    await put({ "fees.employerPct": null });
    const log = await db.query(`SELECT detail FROM audit_log WHERE action='settings.update' AND target='settings:NG'`);
    expect(log.length).toBe(2);
  });

  it("weighs matches and quiet hours by country", () => {
    const m = { distanceM: 0, radiusKm: 10, trust: 50, vetted: false, rateFits: false };
    const base = { distancePct: 100, trustPct: 100, vettedPct: 100, payPct: 100 };
    expect(matchScore({ ...m, weights: base })).toBe(matchScore(m));
    expect(matchScore({ ...m, weights: { ...base, distancePct: 0 } })).toBeLessThan(matchScore(m));
    const at = new Date("2026-12-10T20:30:00Z"); // 21:30 Lagos, 23:30 Nairobi
    expect([localHour("NG", at), localHour("KE", at)]).toEqual([21, 23]);
    expect(inQuietHours({ quietStart: 22, quietEnd: 6 }, at)).toBe(false);
    expect(inQuietHours({ quietStart: 22, quietEnd: 6 }, at, "KE")).toBe(true);
  });
});
