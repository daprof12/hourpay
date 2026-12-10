import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {} });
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
  await givePin(db, s.id);
  return s;
}
const site = { lat: 6.6018, lng: 3.3515 }; // Ikeja

let admin: S, hirerA: S, hirerB: S, worker: S;
let handle = "";

/** Book the worker for `days` days and return the engagement + shift ids. */
async function book(hirer: S, title: string, days: number) {
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
  const j = await call(hirer, "POST", "/v1/jobs", {
    category: "electrician", title, description: "Electrical work at a home in Ikeja: sockets, lights and the distribution board.",
    ...site, area: "Allen Avenue", address: "12 Allen Avenue, Ikeja", rateKobo: 3000_00, hoursPerDay: 4, days, startsAt: new Date().toISOString(),
  });
  await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`);
  const o = await call(worker, "POST", `/v1/jobs/${j.body.id}/offers`, {});
  expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).status).toBe(200);
  const e = (await call(worker, "GET", "/v1/engagements")).body.find((x: any) => x.title === title);
  return { engagementId: e.id as string, shifts: e.shifts.map((s: any) => s.id as string) };
}
/** Pay a shift the normal way: worked time recorded, then the hirer approves. */
async function payShift(hirer: S, shiftId: string, minutes: number) {
  await db.query(`UPDATE shifts SET status='awaiting_approval', clock_in_at=now() - interval '4 hours', clock_out_at=now(), billable_minutes=$2 WHERE id=$1`, [shiftId, minutes]);
  expect((await call(hirer, "POST", `/v1/shifts/${shiftId}/approve`)).body.status).toBe("approved");
}

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "rev-admin-device", "Hourpay Admin");
  hirerA = await onboard("08034440001", "rev-hirer-a-device", "Ngozi Okafor");
  hirerB = await onboard("08034440002", "rev-hirer-b-device", "Yusuf Garba");
  worker = await onboard("08034440003", "rev-worker-device", "Tunde Bakare");
  await call(worker, "PUT", "/v1/me/skills/electrician", { rateKobo: 3000_00, ...site });
  handle = (await call(worker, "GET", "/v1/me/profile")).body.handle;
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("earned portfolio: built from paid work, earnings and reviews", () => {
  let jobA: { engagementId: string; shifts: string[] };
  let jobB: { engagementId: string; shifts: string[] };

  it("starts empty, and nobody can review before a shift is paid", async () => {
    const p = (await call(null, "GET", `/v1/public/profiles/${handle}`)).body;
    expect(p.portfolio.summary).toMatchObject({ jobsDone: 0, hours: 0, earnedKobo: 0, rating: null });
    jobA = await book(hirerA, "Rewire 3-bedroom flat", 2);
    const r = await call(hirerA, "POST", `/v1/engagements/${jobA.engagementId}/review`, { rating: 5 });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("not_yet");
    expect((await call(hirerA, "GET", "/v1/engagements")).body[0].canReview).toBe(false);
  });

  it("adds the job, hours and money earned once a shift is paid", async () => {
    await payShift(hirerA, jobA.shifts[0], 240);
    await payShift(hirerA, jobA.shifts[1], 120);
    const p = (await call(null, "GET", `/v1/public/profiles/${handle}`)).body;
    // 3,000/h × 6 h = 18,000 gross − 5% = 17,100 to the worker
    expect(p.portfolio.summary).toMatchObject({ jobsDone: 1, shifts: 2, hours: 6, hirers: 1, earnedKobo: 17_100_00 });
    expect(p.portfolio.jobs[0]).toMatchObject({ title: "Rewire 3-bedroom flat", categoryName: "Electrician", days: 2, hours: 6, earnedKobo: 17_100_00, hirer: "Ngozi O.", review: null });
    expect(p.portfolio.jobs[0].place).toContain("Allen Avenue");
    expect(JSON.stringify(p.portfolio)).not.toMatch(/12 Allen|Okafor|\+234/);
  });

  it("the hirer rates the worker; phone numbers are removed from the comment", async () => {
    expect((await call(hirerA, "GET", "/v1/engagements")).body[0].canReview).toBe(true);
    expect((await call(admin, "POST", `/v1/engagements/${jobA.engagementId}/review`, { rating: 5 })).status).toBe(403);
    expect((await call(hirerA, "POST", `/v1/engagements/${jobA.engagementId}/review`, { rating: 6 })).status).toBe(400);
    const r = await call(hirerA, "POST", `/v1/engagements/${jobA.engagementId}/review`, { rating: 4, comment: "Neat work, call him on 0803 123 4567" });
    expect(r.body.comment).toBe("Neat work, call him on [number removed]");
    // Can change it within 7 days
    await call(hirerA, "POST", `/v1/engagements/${jobA.engagementId}/review`, { rating: 5, comment: "Neat, safe wiring and finished early." });
    const p = (await call(null, "GET", `/v1/public/profiles/${handle}`)).body;
    expect(p.portfolio.summary).toMatchObject({ rating: 5, reviews: 1 });
    expect(p.portfolio.jobs[0].review).toMatchObject({ rating: 5, comment: "Neat, safe wiring and finished early." });
    expect(p.skills[0]).toMatchObject({ name: "Electrician", jobs: 1, rating: 5 });
    // The worker sees what the hirer said
    expect((await call(worker, "GET", "/v1/engagements")).body[0].reviewOfMe).toMatchObject({ rating: 5 });
  });

  it("is locked after 7 days", async () => {
    await db.query(`UPDATE reviews SET created_at = now() - interval '8 days' WHERE engagement_id=$1`, [jobA.engagementId]);
    const r = await call(hirerA, "POST", `/v1/engagements/${jobA.engagementId}/review`, { rating: 1 });
    expect(r.body.code).toBe("review_locked");
  });

  it("averages several hirers and counts repeat hirers", async () => {
    jobB = await book(hirerB, "Install security lights", 1);
    await payShift(hirerB, jobB.shifts[0], 180);
    await call(hirerB, "POST", `/v1/engagements/${jobB.engagementId}/review`, { rating: 4, comment: "Good, a little late." });
    const again = await book(hirerA, "Fix the gate motor wiring", 1);
    await payShift(hirerA, again.shifts[0], 60);
    const p = (await call(null, "GET", `/v1/public/profiles/${handle}`)).body;
    expect(p.portfolio.summary).toMatchObject({ jobsDone: 3, hirers: 2, repeatHirers: 1, rating: 4.5, reviews: 2 });
    expect(p.portfolio.summary.breakdown).toEqual([{ stars: 5, count: 1 }, { stars: 4, count: 1 }, { stars: 3, count: 0 }, { stars: 2, count: 0 }, { stars: 1, count: 0 }]);
    expect(p.portfolio.jobs.map((j: any) => j.title)).toEqual(["Fix the gate motor wiring", "Install security lights", "Rewire 3-bedroom flat"]);
  });

  it("workers rate hirers too, and workers see it on jobs and hirers see worker ratings nearby", async () => {
    await call(worker, "POST", `/v1/engagements/${jobB.engagementId}/review`, { rating: 3, comment: "Paid on time but the site was not ready." });
    const pb = (await call(null, "GET", `/v1/public/profiles/${(await call(hirerB, "GET", "/v1/me/profile")).body.handle}`)).body;
    expect(pb.asHirer).toMatchObject({ hires: 1, rating: 3, reviews: 1 });
    // A new job from hirer B shows their rating to workers
    await call(hirerB, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    const j = await call(hirerB, "POST", "/v1/jobs", {
      category: "electrician", title: "Change ceiling fans", description: "Replace two ceiling fans in the sitting room and bedroom.",
      ...site, area: "Opebi", address: "4 Opebi Road", rateKobo: 3000_00, hoursPerDay: 3, days: 1, startsAt: new Date().toISOString(),
    });
    await call(hirerB, "POST", `/v1/jobs/${j.body.id}/fund`);
    const feed = await call(worker, "GET", `/v1/feed?lat=${site.lat}&lng=${site.lng}`);
    expect(feed.body.find((x: any) => x.id === j.body.id).hirer).toMatchObject({ rating: 3, reviews: 1 });
    const near = await call(hirerB, "GET", `/v1/workers/nearby?lat=${site.lat}&lng=${site.lng}&category=electrician`);
    expect(near.body.workers.find((w: any) => w.name === "Tunde B.")).toMatchObject({ rating: 4.5, reviews: 2, jobsDone: 3 });
  });

  it("the worker can hide earnings; the owner still sees them", async () => {
    await call(worker, "PUT", "/v1/me/profile", { showEarnings: false });
    const p = (await call(null, "GET", `/v1/public/profiles/${handle}`)).body;
    expect(p.portfolio.summary.earnedKobo).toBeNull();
    expect(p.portfolio.jobs.every((x: any) => x.earnedKobo === null)).toBe(true);
    const mine = (await call(worker, "GET", "/v1/me/profile")).body;
    expect(mine).toMatchObject({ showEarnings: false });
    expect(mine.portfolio.earnedKobo).toBeGreaterThan(0);
  });

  it("staff can hide an abusive review; it stops counting and is logged", async () => {
    const list = await call(admin, "GET", `/v1/admin/users/${worker.id}/reviews`);
    const fromB = list.body.find((r: any) => r.received && r.rating === 4);
    expect((await call(hirerA, "POST", `/v1/admin/reviews/${fromB.id}`, { hidden: true, reason: "Hirer used insulting language" })).status).toBe(403);
    await call(admin, "POST", `/v1/admin/reviews/${fromB.id}`, { hidden: true, reason: "Hirer used insulting language" });
    const p = (await call(null, "GET", `/v1/public/profiles/${handle}`)).body;
    expect(p.portfolio.summary).toMatchObject({ rating: 5, reviews: 1 });
    expect(p.portfolio.jobs.find((j: any) => j.title === "Install security lights").review).toBeNull();
    const audit = await call(admin, "GET", "/v1/admin/audit?q=review.hide");
    expect(audit.body[0]).toMatchObject({ action: "review.hide", target: fromB.id });
  });
});

describe("wallet receipts", () => {
  it("opens a receipt for each wallet entry, with the breakdown, and only for the owner", async () => {
    const w = (await call(worker, "GET", "/v1/wallet")).body;
    const paid = w.entries.find((e: any) => e.kind === "shift_release");
    expect(paid.ref).toMatch(/^HP-[0-9A-F]{8}$/);
    const r = (await call(worker, "GET", `/v1/wallet/transactions/${paid.id}`)).body;
    expect(r).toMatchObject({ title: "Shift paid", direction: "in", amountKobo: paid.amountKobo, status: { tone: "ok" }, ref: paid.ref });
    expect(r.details.map((d: any) => d.label)).toEqual(expect.arrayContaining(["Job", "Hirer", "Shift"]));
    const total = r.breakdown.find((x: any) => x.total);
    expect(total).toMatchObject({ label: "You received", amountKobo: paid.amountKobo });
    expect(r.breakdown[0].amountKobo + r.breakdown[1].amountKobo).toBe(total.amountKobo); // gross − 5% fee

    expect((await call(hirerA, "GET", `/v1/wallet/transactions/${paid.id}`)).status).toBe(404);
    expect((await call(worker, "GET", "/v1/wallet/transactions/not-an-id")).status).toBe(404);

    const hw = (await call(hirerA, "GET", "/v1/wallet")).body;
    const funded = hw.entries.find((e: any) => e.kind === "job_funding");
    const fr = (await call(hirerA, "GET", `/v1/wallet/transactions/${funded.id}`)).body;
    expect(fr).toMatchObject({ title: "Job funded", direction: "out", amountKobo: -funded.amountKobo });
    expect(fr.breakdown.at(-1)).toMatchObject({ label: "Held in escrow", amountKobo: -funded.amountKobo, total: true });
    const topup = hw.entries.find((e: any) => e.kind === "funding");
    expect((await call(hirerA, "GET", `/v1/wallet/transactions/${topup.id}`)).body).toMatchObject({ title: "Money added", direction: "in" });
  });
});
