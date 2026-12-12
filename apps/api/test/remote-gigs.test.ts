import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { feedScore, offerFit } from "../src/modules/ranking.js";
import { IMPACT_MIN_WORKERS } from "../src/modules/performance.js";
import { config } from "../src/config.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type Session = { token: string; device: string; id: string };

async function call(s: Session | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function onboard(phone: string, device: string, name: string): Promise<Session> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: r2.accessToken, device, id: r2.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  await givePin(db, s.id);
  return s;
}
const lagos = { lat: 6.4474, lng: 3.4723 };
const abuja = { lat: 9.0765, lng: 7.3986 }; // ~520 km away
const soon = () => new Date(Date.now() + 5 * 60_000).toISOString();

let hirer: Session, designer: Session, painter: Session;

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  hirer = await onboard("08031277001", "rg-hirer", "Ngozi Eze");
  designer = await onboard("08031277002", "rg-designer", "Femi Ojo");
  painter = await onboard("08031277003", "rg-painter", "Lola Ade");
  await call(designer, "PUT", "/v1/me/skills/ui-designer", { rateKobo: 4000_00, ...abuja });
  await call(painter, "PUT", "/v1/me/skills/painter", { rateKobo: 2500_00, ...abuja });
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 500_000_00 });
  const f = await call(hirer, "POST", "/v1/liveness/sessions", { action: "post_physical_job" });
  await call(hirer, "POST", "/v1/liveness/mock/capture", { checkId: f.body.checkId, image: FRAME });
});
afterAll(async () => {
  await app.close();
  await db.close();
});

const remoteJob = (over: object = {}) => ({
  category: "ui-designer", workMode: "remote", title: "Design 5 app screens", description: "Login, home, wallet and two settings screens in our brand colours. Figma file.",
  state: "Lagos", city: "Ikeja", area: "x", address: "x", rateKobo: 4500_00, hoursPerDay: 4, days: 2, startsAt: soon(), ...over,
});

describe("remote (online) jobs", () => {
  let jobId: string, shiftId: string;

  it("only skills that can be done online, never home, family, driving or security work", async () => {
    const cleaner = await call(hirer, "POST", "/v1/jobs", remoteJob({ category: "cleaner" }));
    expect(cleaner.status).toBe(400);
    expect(cleaner.body.title).toMatch(/can't be remote/);
    const plumber = await call(hirer, "POST", "/v1/jobs", remoteJob({ category: "plumber" }));
    expect(plumber.status).toBe(400);
    expect(plumber.body.title).toMatch(/on-site work/);
  });

  it("has no address, no cash, and shows as Remote", async () => {
    const j = await call(hirer, "POST", "/v1/jobs", remoteJob({ paymentMethod: "cash" }));
    expect(j.status).toBe(200);
    jobId = j.body.id;
    expect(j.body).toMatchObject({ workMode: "remote", area: "Remote", payment: { method: "wallet" } });
    const fund = await call(hirer, "POST", `/v1/jobs/${jobId}/fund`);
    expect(fund.body.status).toBe("live");
    expect(fund.body.workersAlerted).toBeGreaterThanOrEqual(1); // the designer, 500 km away
    const n = (await call(designer, "GET", "/v1/notifications")).body;
    expect(n.find((x: any) => x.kind === "job_alert")?.title).toBe("New remote UI designer job");
  });

  it("reaches workers anywhere in the feed, with reasons; on-site jobs far away don't", async () => {
    await call(hirer, "POST", "/v1/jobs", {
      category: "painter", title: "Paint the guest room", description: "One guest room, walls and ceiling. Paint is already bought.",
      ...lagos, area: "Yaba", address: "5 Herbert Macaulay Way", state: "Lagos", city: "Yaba", rateKobo: 3000_00, hoursPerDay: 4, days: 1, startsAt: soon(),
    }).then((j) => call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`));
    const feed = (await call(designer, "GET", `/v1/feed?lat=${abuja.lat}&lng=${abuja.lng}`)).body;
    const r = feed.find((x: any) => x.id === jobId);
    expect(r).toMatchObject({ workMode: "remote", matchesSkill: true, address: null });
    expect(r.distanceM).toBeUndefined();
    expect(r.rank.reasons).toContain("In your skills");
    expect(r.rank.reasons).toContain("Remote: work from anywhere");
    expect(feed.some((x: any) => x.title === "Paint the guest room")).toBe(false);
    // Remote work outside a worker's skills still shows (a way into online work), ranked below their own skills.
    const pf = (await call(painter, "GET", `/v1/feed?lat=${abuja.lat}&lng=${abuja.lng}`)).body;
    expect(pf.find((x: any) => x.id === jobId)?.matchesSkill).toBe(false);
    expect((await call(designer, "GET", "/v1/feed?work=onsite")).body.some((x: any) => x.id === jobId)).toBe(false);
  });

  it("hirers see offers best fit first, with reasons, not cheapest first", async () => {
    const o = await call(designer, "POST", `/v1/jobs/${jobId}/offers`);
    expect(o.status).toBe(200);
    const list = (await call(hirer, "GET", `/v1/jobs/${jobId}/offers`)).body;
    expect(list[0].fit.score).toBeGreaterThan(0);
    expect(list[0].fit.reasons).toContain("New on Hourpay: give them a first job");
    expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
    const e = (await call(designer, "GET", "/v1/engagements")).body[0];
    expect(e).toMatchObject({ workMode: "remote", address: null, lat: null });
    shiftId = e.shifts[0].id;
  });

  it("clock in with no location or face check; clock out with a work log the hirer approves", async () => {
    const a = await call(designer, "POST", `/v1/shifts/${shiftId}/arrive`, {});
    expect(a.body).toMatchObject({ status: "in_progress", proof: "remote" });
    const noLog = await call(designer, "POST", `/v1/shifts/${shiftId}/clock-out`, { devWorkedMinutes: 180 });
    expect(noLog.status).toBe(400);
    const badLink = await call(designer, "POST", `/v1/shifts/${shiftId}/clock-out`, { devWorkedMinutes: 180, workLog: "Finished the login and home screens, started wallet.", workLinks: ["http://example.com"] });
    expect(badLink.status).toBe(400);
    const out = await call(designer, "POST", `/v1/shifts/${shiftId}/clock-out`, { devWorkedMinutes: 180, workLog: "Finished the login and home screens, started wallet.", workLinks: ["https://www.figma.com/file/abc"] });
    expect(out.body.status).toBe("awaiting_approval");
    const h = (await call(hirer, "GET", "/v1/engagements")).body[0];
    expect(h.shifts[0]).toMatchObject({ workLog: "Finished the login and home screens, started wallet.", workLinks: ["https://www.figma.com/file/abc"] });
    expect((await call(hirer, "POST", `/v1/shifts/${shiftId}/approve`)).body.status).toBe("approved");
  });

  it("performance shows the worker's paid hours and the hirer's job-creator progress", async () => {
    const w = (await call(designer, "GET", "/v1/me/performance")).body;
    expect(w.worker.allTime).toMatchObject({ hours: 3, shifts: 1, hirers: 1, remoteHours: 3 });
    expect(w.worker.allTime.earnedKobo).toBeGreaterThan(0);
    expect(w.worker.onTimeRate).toBe(100);
    expect(w.hirer).toBeNull();
    const h = (await call(hirer, "GET", "/v1/me/performance")).body.hirer;
    expect(h).toMatchObject({ jobsFunded: 2, workersHired: 1, firstJobsGiven: 1, remoteJobs: 1 });
    expect(h.creator.level).toBeNull();
    expect(h.creator.next).toMatchObject({ level: "bronze" });
  });

  it("the public impact report publishes nothing until enough people were paid", async () => {
    const r = await call(null, "GET", "/v1/impact");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ready: false, minWorkers: IMPACT_MIN_WORKERS });
    expect(r.body.allTime).toBeUndefined();
  });
});

describe("gig listings", () => {
  let gigId: string;
  const gig = (over: object = {}) => ({
    category: "ui-designer", title: "I will design your mobile app screens", workMode: "remote", payType: "fixed",
    description: "Up to 5 screens in Figma, matched to your brand. Two rounds of changes included. Clickable prototype.",
    priceKobo: 60_000_00, hours: 12, deliveryDays: 3, ...over,
  });

  it("only for the worker's own skills, above the wage floor, without contact details", async () => {
    expect((await call(designer, "POST", "/v1/gigs", gig({ category: "plumber" }))).body.title).toMatch(/Add Plumber to your skills/);
    expect((await call(designer, "POST", "/v1/gigs", gig({ description: "Call me on 08031234567 for the best designs in town, any time." }))).status).toBe(400);
    expect((await call(designer, "POST", "/v1/gigs", gig({ priceKobo: 1000_00 }))).body.title).toMatch(/can't be below/);
    expect((await call(painter, "POST", "/v1/gigs", gig({ category: "painter", workMode: "remote" }))).body.title).toMatch(/must be on-site/);
    const g = await call(designer, "POST", "/v1/gigs", gig());
    expect(g.status).toBe(200);
    gigId = g.body.id;
  });

  it("hirers browse by fit with reasons; the worker's address is never shown", async () => {
    const list = (await call(hirer, "GET", "/v1/gigs?mode=remote")).body;
    expect(list[0]).toMatchObject({ id: gigId, workMode: "remote", priceKobo: 60_000_00 });
    expect(list[0].worker.name).toBe("Femi O.");
    expect(list[0].worker.city).toBeNull();
    expect(list[0].rank.score).toBeGreaterThan(0);
  });

  it("buying sends the worker a funded direct hire at the gig's price", async () => {
    const r = await call(hirer, "POST", `/v1/gigs/${gigId}/buy`, { brief: "Five screens for our savings app: login, home, wallet, send, settings.", startsAt: soon() });
    expect(r.body.status).toBe("live");
    const feed = (await call(designer, "GET", "/v1/feed?work=remote")).body;
    expect(feed[0]).toMatchObject({ id: r.body.jobId, gigId, payType: "fixed", rateKobo: 60_000_00, hoursPerDay: 4, days: 3 });
    expect(feed[0].rank.reasons[0]).toBe("Sent to you directly");
    expect((await call(designer, "GET", "/v1/gigs/mine")).body[0].sold).toBe(1);
    expect((await call(designer, "POST", `/v1/gigs/${gigId}/buy`, { brief: "Buying my own gig to test this thing out.", startsAt: soon() })).status).toBe(400);
  });

  it("staff can take a gig down; the worker is told why", async () => {
    const admin = await onboard(config.adminPhones[0], "rg-admin", "Hourpay Admin");
    expect((await call(admin, "POST", `/v1/admin/gigs/${gigId}/hide`, { hidden: true, note: "The sample images belong to another studio." })).status).toBe(200);
    const n = await db.one(`SELECT title, body, link FROM notifications WHERE user_id=$1 AND title LIKE 'Your gig%' ORDER BY created_at DESC LIMIT 1`, [designer.id]);
    expect(n).toMatchObject({ title: 'Your gig "I will design your mobile app screens" was taken down', link: "/gigs/mine" });
    expect(n.body).toContain("The sample images belong to another studio.");
    await call(admin, "POST", `/v1/admin/gigs/${gigId}/hide`, { hidden: false, note: "Images replaced; thanks." });
  });

  it("a paused gig can't be found or bought", async () => {
    await call(designer, "PATCH", `/v1/gigs/${gigId}`, { active: false });
    expect((await call(hirer, "GET", "/v1/gigs")).body.some((g: any) => g.id === gigId)).toBe(false);
    expect((await call(hirer, "GET", `/v1/gigs/${gigId}`)).status).toBe(404);
  });
});

describe("ranking rules", () => {
  const base = { trust: 60, vetted: false, rating: 4.5, reviews: 6, jobsDone: 8, workedForYou: 0, trainedByYou: false, remote: false, distanceM: 3000, overPostedPct: 0, categoryName: "Painter" };
  it("a cheaper counter never beats a vetted, trusted worker", () => {
    const trusted = offerFit({ ...base, vetted: true, trust: 80, overPostedPct: 0.2 });
    const cheap = offerFit({ ...base, trust: 30 });
    expect(trusted.score).toBeGreaterThan(cheap.score);
    expect(trusted.reasons[0]).toBe("Vetted in painter");
  });
  it("rehires and the hirer's own graduates move up", () => {
    expect(offerFit({ ...base, workedForYou: 2 }).score).toBeGreaterThan(offerFit(base).score);
    expect(offerFit({ ...base, trainedByYou: true }).reasons).toContain("Trained in your programme");
  });
  it("feed: own skill first, vetted-only jobs a worker can't take sink, partner jobs rise", () => {
    const f = { mine: true, remote: false, distanceM: 2000, radiusKm: 10, payPerHourKobo: 3000_00, myRateKobo: 2500_00, hirerTrust: 70, creator: null, ageH: 2, vettedOnlyBlocked: false, trainedByHirer: false, remoteSkill: true };
    expect(feedScore(f).score).toBeGreaterThan(feedScore({ ...f, mine: false }).score);
    expect(feedScore({ ...f, vettedOnlyBlocked: true }).reasons[0]).toMatch(/Vetted workers only/);
    expect(feedScore({ ...f, trainedByHirer: true }).reasons[0]).toBe("From your training partner");
    expect(feedScore({ ...f, creator: "gold" }).reasons).toContain("Pays your rate or more");
  });
});
