import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { availabilityBlock, findClash, jobBlocks, lagosDate, type Availability } from "../src/modules/availability.js";
import { offerFit, pickForAlerts } from "../src/modules/ranking.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };
const H = 3_600_000;

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function face(s: S, action: string) {
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: r2.accessToken, device, id: r2.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await face(s, "onboarding");
  await givePin(db, s.id);
  return s;
}
const site = { lat: 6.4474, lng: 3.4723 };
/** A Lagos date n days from now at this hour, as an ISO time. */
const at = (n: number, hour: number, min = 0) => new Date(`${lagosDate(Date.now() + n * 24 * H)}T${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}:00+01:00`).toISOString();
const dow = (n: number) => new Date(Date.parse(at(n, 12)) + H).getUTCDay();

async function hirerWithMoney(phone: string, device: string, name: string) {
  const h = await onboard(phone, device, name);
  await call(h, "POST", "/v1/wallet/dev-fund", { amountKobo: 500_000_00 });
  await face(h, "post_physical_job");
  return h;
}
async function post(h: S, startsAt: string, over: object = {}) {
  const j = await call(h, "POST", "/v1/jobs", {
    category: "painter", title: "Paint the hall", description: "Walls and ceiling of one hall. Paint is already bought.",
    ...site, area: "Yaba", address: "5 Herbert Macaulay Way", state: "Lagos", city: "Yaba",
    rateKobo: 3000_00, hoursPerDay: 8, days: 1, startsAt, ...over,
  });
  expect(j.status).toBe(200);
  const f = await call(h, "POST", `/v1/jobs/${j.body.id}/fund`);
  expect(f.body.status).toBe("live");
  return j.body.id as string;
}
const alertedFor = async (w: S, jobId: string) => ((await call(w, "GET", "/v1/notifications")).body as any[]).some((n) => n.link === `/jobs/${jobId}`);

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("clash guard: nobody is booked for two things at once", () => {
  it("refuses overlapping or too-close work, withdraws clashing offers once booked, and tells hirers", async () => {
    const hA = await hirerWithMoney("08051110001", "device-av-hA", "Adaeze Nwosu");
    const hB = await hirerWithMoney("08051110002", "device-av-hB", "Bode Akin");
    const w = await onboard("08051110003", "device-av-w", "Chidi Eze");
    await call(w, "PUT", "/v1/me/skills/painter", { rateKobo: 2500_00, ...site });

    const jobA = await post(hA, at(2, 9), { title: "Paint the hall" });             // 9 am–5 pm
    const jobB = await post(hB, at(2, 12), { title: "Paint the gate", hoursPerDay: 4 }); // noon–4 pm: overlaps A
    const jobC = await post(hB, at(2, 17, 30), { title: "Touch up the door", hoursPerDay: 2 }); // 30 min after A: no time to travel
    const jobD = await post(hB, at(3, 9), { title: "Paint the fence" });            // the next day

    // Both open: not booked yet, so both offers can go in.
    const oA = await call(w, "POST", `/v1/jobs/${jobA}/offers`, {});
    expect((await call(w, "POST", `/v1/jobs/${jobB}/offers`, {})).status).toBe(200);
    expect((await call(hA, "POST", `/v1/offers/${oA.body.id}/respond`, { action: "accept" })).body.status).toBe("accepted");

    // Booked for A: the offer on B is withdrawn and B's hirer is told.
    expect((await call(hB, "GET", `/v1/jobs/${jobB}/offers`)).body).toHaveLength(0);
    const hBInbox = (await call(hB, "GET", "/v1/notifications")).body as any[];
    expect(hBInbox.find((n) => n.title.includes("no longer available"))?.body).toMatch(/Paint the gate/);
    expect(((await call(w, "GET", "/v1/notifications")).body as any[]).find((n) => n.title.includes("You're booked"))?.body).toMatch(/withdrew your other offer/);

    // Applying again, or to work too close to travel to, is refused with what they're booked for.
    const again = await call(w, "POST", `/v1/jobs/${jobB}/offers`, {});
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: "schedule_clash" });
    expect(again.body.title).toMatch(/already booked for "Paint the hall"/);
    expect((await call(w, "POST", `/v1/jobs/${jobC}/offers`, {})).body.title).toMatch(/too close to get from one to the other \(60 min/);
    expect((await call(w, "POST", `/v1/jobs/${jobD}/offers`, {})).status).toBe(200);

    // The job page and the feed say so before they try.
    expect((await call(w, "GET", `/v1/jobs/${jobB}`)).body.scheduleClash).toMatch(/already booked/);
    expect((await call(w, "GET", `/v1/jobs/${jobD}`)).body.scheduleClash).toBeNull();
    const feed = (await call(w, "GET", "/v1/feed?mode=nearby&lat=6.4474&lng=3.4723")).body as any[];
    const b = feed.find((j) => j.id === jobB);
    expect(b.busyThen).toBe(true);
    expect(b.rank.reasons[0]).toMatch(/^Clashes with your booking on /);

    // A hirer can't book them for that time either (an offer that slipped through, e.g. made before the booking).
    const jobE = await post(hB, at(2, 10), { title: "Paint the kitchen", hoursPerDay: 3 });
    const sneak = await db.one(`INSERT INTO offers (job_id, worker_id, rate_kobo, last_actor, expires_at) VALUES ($1,$2,300000,'worker', now() + interval '1 day') RETURNING id`, [jobE, w.id]);
    const blocked = await call(hB, "POST", `/v1/offers/${sneak.id}/respond`, { action: "accept" });
    expect(blocked.body).toMatchObject({ code: "schedule_clash" });
    expect(blocked.body.title).toMatch(/^Chidi E\. is already booked at that time/);
    expect(blocked.body.title).not.toMatch(/Paint the hall/); // another hirer's job stays private

    // Moving a booked day onto the other booking is refused too.
    const oD = (await call(hB, "GET", `/v1/jobs/${jobD}/offers`)).body[0];
    await call(hB, "POST", `/v1/offers/${oD.id}/respond`, { action: "accept" });
    const shiftD = await db.one(`SELECT s.id FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE e.job_id=$1`, [jobD]);
    const ask = await call(hB, "POST", `/v1/shifts/${shiftD.id}/reschedule`, { startsAt: at(2, 13), reason: "Can you come a day early?" });
    expect(ask.status).toBe(200);
    const moved = await call(w, "POST", `/v1/reschedules/${ask.body.id}/respond`, { action: "accept" });
    expect(moved.body).toMatchObject({ code: "schedule_clash" });
  });

  it("works out busy time correctly", () => {
    const day = Date.parse(at(5, 9));
    const onsite = jobBlocks({ starts_at: new Date(day).toISOString(), hours_per_day: 8, days: 2 });
    expect(onsite.map((b) => (b.end - b.start) / H)).toEqual([8, 8]);
    expect(onsite[1].start - onsite[0].start).toBe(24 * H);
    // Remote fixed-price work is done whenever suits: it never clashes. Remote hourly work does.
    expect(jobBlocks({ starts_at: new Date(day).toISOString(), hours_per_day: 4, days: 3, work_mode: "remote", pay_type: "fixed" })).toEqual([]);
    const remoteHourly = jobBlocks({ starts_at: new Date(day + 8.5 * H).toISOString(), hours_per_day: 2, days: 1, work_mode: "remote", pay_type: "hourly" });
    expect(findClash(remoteHourly, onsite)).toBeNull(); // no travel time needed from home
    const onsiteAfter = jobBlocks({ starts_at: new Date(day + 8.5 * H).toISOString(), hours_per_day: 2, days: 1 });
    expect(findClash(onsiteAfter, onsite)).not.toBeNull();
    expect(findClash(jobBlocks({ starts_at: new Date(day + 9 * H).toISOString(), hours_per_day: 2, days: 1 }), onsite)).toBeNull();
  });
});

describe("pause and working hours", () => {
  it("pauses alerts and auto-apply for a day, some days or until resumed, and follows working hours", async () => {
    const h = await hirerWithMoney("08051120001", "device-av-h2", "Ngozi Obi");
    const w = await onboard("08051120002", "device-av-w2", "Femi Ade");
    await call(w, "PUT", "/v1/me/skills/painter", { rateKobo: 2500_00, ...site });
    await call(w, "PUT", "/v1/me/alert-prefs", { push: true, chat: true, sms: false, whatsapp: false, quietStart: 0, quietEnd: 0, autoApply: true, autoMinRateKobo: null, autoMaxKm: 10, autoEscrowOnly: true, autoDailyCap: 20 });

    expect((await call(w, "GET", "/v1/me/availability")).body).toMatchObject({ paused: false, pausedNow: false, weekly: null, maxHoursPerDay: null, booked: [] });

    // Some days off: jobs on those days skip them; jobs after go ahead (and auto-apply).
    const p = await call(w, "PUT", "/v1/me/availability", { pause: { mode: "dates", from: lagosDate(Date.now() + 2 * 24 * H), until: lagosDate(Date.now() + 3 * 24 * H) } });
    expect(p.body).toMatchObject({ paused: true, pausedNow: false });
    expect(p.body.resumeAt).toBe(new Date(`${lagosDate(Date.now() + 4 * 24 * H)}T00:00:00+01:00`).toISOString());
    const during = await post(h, at(3, 9));
    const after = await post(h, at(4, 9));
    expect(await alertedFor(w, during)).toBe(false);
    expect(await alertedFor(w, after)).toBe(true);
    expect((await call(h, "GET", `/v1/jobs/${after}/offers`)).body).toHaveLength(1); // auto-applied
    // Applying by hand is still their choice.
    expect((await call(w, "POST", `/v1/jobs/${during}/offers`, {})).status).toBe(200);

    // Until they turn it back on: nothing at all.
    expect((await call(w, "PUT", "/v1/me/availability", { pause: { mode: "indefinite" } })).body).toMatchObject({ paused: true, pausedNow: true, resumeAt: null });
    const later = await post(h, at(9, 9));
    expect(await alertedFor(w, later)).toBe(false);
    // Today only: back tomorrow morning.
    const today = (await call(w, "PUT", "/v1/me/availability", { pause: { mode: "today" } })).body;
    expect(today.resumeAt).toBe(new Date(`${lagosDate(Date.now() + 24 * H)}T00:00:00+01:00`).toISOString());
    expect((await call(w, "PUT", "/v1/me/availability", { pause: { mode: "off" } })).body.paused).toBe(false);

    // Working hours: 8 am–6 pm, with one day off.
    const offDay = 10, weekly: (null | [number, number])[] = Array.from({ length: 7 }, () => [8, 18]);
    weekly[dow(offDay)] = null;
    expect((await call(w, "PUT", "/v1/me/availability", { weekly })).body.weekly).toEqual(weekly);
    const early = await post(h, at(11, 6), { hoursPerDay: 4 });   // 6–10 am
    const dayOff = await post(h, at(offDay, 9), { hoursPerDay: 4 });
    const fits = await post(h, at(11, 9), { hoursPerDay: 4 });    // 9 am–1 pm
    expect(await alertedFor(w, early)).toBe(false);
    expect(await alertedFor(w, dayOff)).toBe(false);
    expect(await alertedFor(w, fits)).toBe(true);

    // Bad input is explained.
    expect((await call(w, "PUT", "/v1/me/availability", { pause: { mode: "dates", from: lagosDate(Date.now() + 3 * 24 * H), until: lagosDate(Date.now() + 2 * 24 * H) } })).body.title).toMatch(/last day must be on or after/);
    expect((await call(w, "PUT", "/v1/me/availability", { weekly: Array(7).fill(null) })).body.title).toMatch(/at least one working day/);
    expect((await call(w, "PUT", "/v1/me/availability", { weekly: [[18, 8], null, null, null, null, null, null] })).status).toBe(400);
  });

  it("keeps to the most hours a day", () => {
    const day = Date.parse(at(5, 8));
    const booked = jobBlocks({ starts_at: new Date(day).toISOString(), hours_per_day: 7, days: 1 });
    const more = jobBlocks({ starts_at: new Date(day + 9 * H).toISOString(), hours_per_day: 4, days: 1 });
    const a: Availability = { paused: false, pausedFrom: null, resumeAt: null, weekly: null, maxHoursPerDay: 10 };
    const win = { start: day, end: day + 24 * H };
    expect(availabilityBlock(a, more, booked, win)).toMatch(/Over your 10-hour day .*7 h already booked/);
    expect(availabilityBlock({ ...a, maxHoursPerDay: 12 }, more, booked, win)).toBeNull();
    expect(availabilityBlock(undefined, more, booked, win)).toBeNull();
  });
});

describe("fair share for people new to Hourpay", () => {
  const worker = (i: number, score: number, paidJobs: number, recentAlerts = 0) => ({ id: `w${i}`, score, d: i, paidJobs, recentAlerts });

  it("keeps alert places for new workers even where many experienced workers rank higher", () => {
    const pros = Array.from({ length: 60 }, (_, i) => worker(i, 90, 20));
    const fresh = Array.from({ length: 15 }, (_, i) => worker(100 + i, 40, i % 3)); // 0–2 paid jobs
    const picked = pickForAlerts([...pros, ...fresh], 50, 10);
    expect(picked).toHaveLength(50);
    expect(picked.filter((w) => w.paidJobs < 3)).toHaveLength(10);
    expect(picked.filter((w) => w.paidJobs < 3).map((w) => w.id)).toEqual(fresh.slice(0, 10).map((w) => w.id)); // best-fitting newcomers (closest, as equal scores)
    expect(pickForAlerts([...pros, ...fresh], 50, 0).filter((w) => w.paidJobs < 3)).toHaveLength(0);
    // Few workers around: everyone hears about it.
    expect(pickForAlerts(fresh.slice(0, 4), 50, 10)).toHaveLength(4);
  });

  it("among equally good workers, the one who heard about fewer jobs this week goes first", () => {
    const busy = worker(1, 83, 10, 12), quiet = worker(2, 81, 10, 0), best = worker(3, 95, 10, 30);
    expect(pickForAlerts([busy, quiet, best], 50, 10).map((w) => w.id)).toEqual(["w3", "w2", "w1"]);
  });

  it("lifts a worker's first job in the offers a hirer sees", () => {
    const base = { trust: 55, vetted: false, rating: null, reviews: 0, workedForYou: 0, trainedByYou: false, remote: false, distanceM: 2000, overPostedPct: 0, categoryName: "Painter" };
    const first = offerFit({ ...base, jobsDone: 0 }), second = offerFit({ ...base, jobsDone: 1 });
    expect(first.score - second.score).toBe(config.matching.firstJobBoost - 1); // jobsDone/2 adds half a point, rounded
    expect(first.reasons).toContain("New on Hourpay: give them a first job");
  });

  it("lets staff tune the fair-share settings and shows how fast new workers get paid", async () => {
    const admin = await onboard("08000000000", "device-av-admin", "Ops Lead");
    expect((await call(admin, "PUT", "/v1/admin/settings", { changes: { "marketplace.newcomerAlertSlots": 15, "marketplace.travelBufferMin": 45, "marketplace.firstJobBoost": 8 } })).status).toBe(200);
    expect(config.matching).toMatchObject({ newcomerAlertSlots: 15, travelBufferMin: 45, firstJobBoost: 8 });
    expect((await call(admin, "PUT", "/v1/admin/settings", { changes: { "marketplace.newcomerAlertSlots": 60 } })).status).toBe(400);
    await call(admin, "PUT", "/v1/admin/settings", { changes: { "marketplace.newcomerAlertSlots": null, "marketplace.travelBufferMin": null, "marketplace.firstJobBoost": null } });
    expect(config.matching).toMatchObject({ newcomerAlertSlots: 10, travelBufferMin: 60, firstJobBoost: 6 });
    const c = (await call(admin, "GET", "/v1/admin/overview")).body.counts;
    expect(c).toMatchObject({ new_workers_cohort: expect.any(Number), new_workers_paid_14d: expect.any(Number) });
  });
});
