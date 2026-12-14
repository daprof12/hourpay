import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { platform, post, userAvail } from "../src/modules/ledger.js";
import { outbox } from "../src/modules/messaging.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function otp(phone: string, device: string) {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  return app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } });
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const b = JSON.parse((await otp(phone, device)).body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  await givePin(db, s.id);
  return s;
}
const wallet = async (s: S) => (await call(s, "GET", "/v1/wallet")).body.availableKobo;

let admin: S, hirer: S, worker: S;
let jobId = "";
let shifts: string[] = [];
const site = { lat: 6.4474, lng: 3.4723 };

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "ops-admin-device", "Hourpay Admin");
  hirer = await onboard("08031110001", "ops-hirer-device", "Ngozi Okafor");
  worker = await onboard("08031110002", "ops-worker-device", "Musa Bello");
  await call(worker, "PUT", "/v1/me/skills/electrician", { rateKobo: 3000_00, ...site });
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
  const j = await call(hirer, "POST", "/v1/jobs", {
    category: "electrician", title: "Rewire two bedrooms", description: "Replace old wiring in two bedrooms and fit new sockets and switches.",
    ...site, area: "Lekki Phase 1", address: "3 Admiralty Way", rateKobo: 3000_00, hoursPerDay: 4, days: 2, headcount: 2, startsAt: new Date().toISOString(),
  });
  jobId = j.body.id;
  await call(hirer, "POST", `/v1/jobs/${jobId}/fund`);
  const o = await call(worker, "POST", `/v1/jobs/${jobId}/offers`, {});
  expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).status).toBe(200);
  shifts = (await call(worker, "GET", "/v1/engagements")).body[0].shifts.map((s: any) => s.id);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

/** Put a shift into dispute as if the worker had clocked out and the hirer disputed it. */
async function dispute(shiftId: string, raisedBy: S, minutes = 240) {
  await db.query(`UPDATE shifts SET status='disputed', clock_in_at=now() - interval '4 hours', clock_out_at=now(), billable_minutes=$2 WHERE id=$1`, [shiftId, minutes]);
  await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'shift.dispute',$2,$3)`, [raisedBy.id, shiftId, JSON.stringify({ reason: "Left two hours early" })]);
}

describe("admin operations", () => {
  it("is admins only", async () => {
    for (const url of ["/v1/admin/users", "/v1/admin/jobs", "/v1/admin/disputes", "/v1/admin/safety-events", "/v1/admin/withdrawals", "/v1/admin/finance", "/v1/admin/audit", "/v1/admin/settings"]) {
      expect((await call(hirer, "GET", url)).status).toBe(403);
    }
  });

  it("finds users and shows their full record", async () => {
    const list = await call(admin, "GET", "/v1/admin/users?q=musa");
    expect(list.body).toEqual([expect.objectContaining({ id: worker.id, name: "Musa Bello", kycLevel: 1, status: "active", skills: 1 })]);
    const d = await call(admin, "GET", `/v1/admin/users/${worker.id}`);
    expect(d.body.skills).toEqual([expect.objectContaining({ name: "Electrician" })]);
    expect(d.body.shifts).toHaveLength(2);
    expect((await call(admin, "GET", `/v1/admin/users/${hirer.id}`)).body.jobs[0]).toMatchObject({ id: jobId, status: "live", filled: 1 });
  });

  it("decides a dispute with part payment, and tells both sides", async () => {
    await dispute(shifts[0], hirer);
    const open = await call(admin, "GET", "/v1/admin/disputes");
    expect(open.body[0]).toMatchObject({ shiftId: shifts[0], reason: "Left two hours early", raisedBy: "hirer", billableMinutes: 240, maxMinutes: 240 });
    expect((await call(admin, "POST", `/v1/admin/disputes/${shifts[0]}/resolve`, { outcome: "pay_partial", note: "short" })).status).toBe(400);
    expect((await call(admin, "POST", `/v1/admin/disputes/${shifts[0]}/resolve`, { outcome: "pay_partial", minutes: 300, note: "Worker left at 2pm per both accounts" })).status).toBe(400);
    const r = await call(admin, "POST", `/v1/admin/disputes/${shifts[0]}/resolve`, { outcome: "pay_partial", minutes: 120, note: "Worker left at 2pm per both accounts" });
    expect(r.body.amounts.workerNet).toBe(5700_00); // 3,000 × 2 h = 6,000 − 5%
    expect(await wallet(worker)).toBe(5700_00);
    expect(outbox.some((m) => m.body.includes("Hourpay decision on") && m.body.includes("+2348133774698"))).toBe(true);
    expect((await call(admin, "POST", `/v1/admin/disputes/${shifts[0]}/resolve`, { outcome: "refund", note: "Second decision attempt" })).status).toBe(409);
    const decided = await call(admin, "GET", "/v1/admin/disputes?status=decided");
    expect(decided.body[0].decision).toMatchObject({ outcome: "pay_partial", minutes: 120, by: "Hourpay Admin" });
  });

  it("refunds a disputed shift and returns unused escrow to the hirer", async () => {
    await dispute(shifts[1], worker);
    await call(admin, "POST", `/v1/admin/disputes/${shifts[1]}/resolve`, { outcome: "refund", note: "Worker didn't attend; confirmed on call" });
    const s = await db.one(`SELECT status FROM shifts WHERE id=$1`, [shifts[1]]);
    expect(s.status).toBe("voided");
    // Funded 2 × 26,400 = 52,800. One slot moved to the engagement; 6,600 released; 19,800 refunded.
    expect(await wallet(hirer)).toBe(100_000_00 - 52_800_00 + 19_800_00);
  });

  it("takes a live job down and refunds the unfilled escrow", async () => {
    expect((await call(admin, "POST", `/v1/admin/jobs/${jobId}/remove`, { reason: "too short" })).status).toBe(400);
    const r = await call(admin, "POST", `/v1/admin/jobs/${jobId}/remove`, { reason: "Duplicate posting, hirer asked us to remove it" });
    expect(r.body.refundedKobo).toBe(26_400_00);
    expect(await wallet(hirer)).toBe(100_000_00 - 6_600_00);
    expect((await call(admin, "GET", "/v1/admin/jobs?status=cancelled")).body[0]).toMatchObject({ id: jobId, removedReason: expect.stringContaining("Duplicate") });
    expect((await call(admin, "POST", `/v1/admin/jobs/${jobId}/remove`, { reason: "Duplicate posting, again" })).status).toBe(409);
  });

  it("handles safety events: acknowledge, then resolve with a note", async () => {
    await call(worker, "POST", "/v1/sos", { ...site });
    const list = await call(admin, "GET", "/v1/admin/safety-events");
    const ev = list.body.find((e: any) => e.kind === "sos");
    expect(ev.user).toMatchObject({ id: worker.id, name: "Musa Bello" });
    await call(admin, "POST", `/v1/admin/safety-events/${ev.id}`, { status: "acknowledged" });
    expect((await call(admin, "POST", `/v1/admin/safety-events/${ev.id}`, { status: "resolved" })).status).toBe(400);
    await call(admin, "POST", `/v1/admin/safety-events/${ev.id}`, { status: "resolved", note: "Called Musa, he is safe; pocket-dial" });
    const done = await call(admin, "GET", "/v1/admin/safety-events?status=resolved");
    expect(done.body[0]).toMatchObject({ id: ev.id, handledBy: "Hourpay Admin", resolution: expect.stringContaining("pocket-dial") });
  });

  it("fails a stuck payout and returns the money; the ledger stays balanced", async () => {
    const w = await db.tx(async (q) => {
      const row = await q.one(`INSERT INTO withdrawals (user_id, amount_kobo, bank_name, account_no, account_name) VALUES ($1,100000,'GTBank','0123456789','MUSA BELLO') RETURNING id`, [worker.id]);
      await post(q, { kind: "withdrawal", idempotencyKey: `wd:test:${row.id}`, refType: "withdrawal", refId: row.id, lines: [{ account: userAvail(worker.id), amountKobo: -1000_00 }, { account: platform("payout_in_transit"), amountKobo: 1000_00 }] });
      return row;
    });
    expect(await wallet(worker)).toBe(4700_00);
    expect((await call(admin, "GET", "/v1/admin/finance")).body.payoutsProcessing).toEqual({ count: 1, kobo: 1000_00 });
    await call(admin, "POST", `/v1/admin/withdrawals/${w.id}`, { action: "fail", reason: "Bank returned: account dormant" });
    expect(await wallet(worker)).toBe(5700_00);
    expect((await call(admin, "POST", `/v1/admin/withdrawals/${w.id}`, { action: "settle", reason: "Bank confirmed late" })).status).toBe(409);
    const f = await call(admin, "GET", "/v1/admin/finance");
    expect(f.body.ledgerHealthy).toBe(true);
    expect(f.body.balances.payoutsInTransit).toBe(0);
  });

  it("suspends an account at once, and reinstates it", async () => {
    expect((await call(admin, "POST", `/v1/admin/users/${admin.id}/status`, { action: "suspend", reason: "Testing self suspension" })).status).toBe(403);
    await call(admin, "POST", `/v1/admin/users/${worker.id}/status`, { action: "suspend", reason: "Fake ID reported by two hirers" });
    const me = await call(worker, "GET", "/v1/me");
    expect(me.status).toBe(403);
    expect(me.body.code).toBe("account_suspended");
    expect((await otp("08031110002", "ops-worker-device")).statusCode).toBe(403);
    expect((await call(hirer, "GET", "/v1/admin/users")).status).toBe(403);
    await call(admin, "POST", `/v1/admin/users/${worker.id}/status`, { action: "reinstate", reason: "ID re-checked with NIMC, genuine" });
    expect((await call(worker, "GET", "/v1/me")).status).toBe(200);
  });

  it("role changes take effect without a new login; founding admins are protected", async () => {
    await call(admin, "POST", `/v1/admin/users/${hirer.id}/role`, { role: "admin", reason: "New support agent, Lagos office" });
    expect((await call(hirer, "GET", "/v1/admin/overview")).status).toBe(200);
    expect((await call(hirer, "POST", `/v1/admin/users/${admin.id}/role`, { role: "user", reason: "Trying to demote founder" })).status).toBe(403);
    expect((await call(hirer, "POST", `/v1/admin/users/${admin.id}/status`, { action: "suspend", reason: "Trying to suspend founder" })).status).toBe(403);
    await call(admin, "POST", `/v1/admin/users/${hirer.id}/role`, { role: "user", reason: "Agent left the company" });
    expect((await call(hirer, "GET", "/v1/admin/overview")).status).toBe(403);
  });

  it("places users and jobs by state and city, filters by place and reports by location", async () => {
    expect((await call(hirer, "GET", "/v1/admin/locations")).status).toBe(403);
    // The worker offers a skill at a Victoria Island point, so they are placed in Lagos.
    const u = (await call(admin, "GET", `/v1/admin/users/${worker.id}`)).body;
    expect(u.place).toMatchObject({ state: "Lagos", source: "skill" });

    const inLagos = (await call(admin, "GET", "/v1/admin/users?state=Lagos")).body;
    expect(inLagos.map((x: any) => x.id)).toContain(worker.id);
    expect(inLagos.every((x: any) => x.place?.state === "Lagos")).toBe(true);
    expect((await call(admin, "GET", "/v1/admin/users?state=Kano")).body.map((x: any) => x.id)).not.toContain(worker.id);
    expect((await call(admin, "GET", "/v1/admin/jobs?state=Lagos")).body.map((j: any) => j.id)).toContain(jobId);
    expect((await call(admin, "GET", "/v1/admin/jobs?state=Kano")).body.map((j: any) => j.id)).not.toContain(jobId);

    const byState = (await call(admin, "GET", "/v1/admin/locations?period=all")).body;
    expect(byState.level).toBe("state");
    const lagos = byState.rows.find((r: any) => r.key === "Lagos");
    expect(lagos.users).toBeGreaterThanOrEqual(2);
    expect(lagos.jobs).toBeGreaterThanOrEqual(1);
    expect(lagos.workers).toBeGreaterThanOrEqual(1);
    expect(byState.totals.jobs).toBeGreaterThanOrEqual(lagos.jobs);
    expect(byState.skills.find((x: any) => x.category === "electrician")).toMatchObject({ workers: expect.any(Number), jobs: expect.any(Number) });
    expect(byState.states.length).toBe(37);

    const cities = (await call(admin, "GET", "/v1/admin/locations?state=Lagos&period=all")).body;
    expect(cities.level).toBe("city");
    expect(cities.rows.length).toBeGreaterThan(0);
    expect(cities.rows.reduce((t: number, r: any) => t + r.jobs, 0) + (cities.unknown?.jobs ?? 0)).toBe(lagos.jobs);
    expect((await call(admin, "GET", "/v1/admin/locations?state=Atlantis")).status).toBe(400);
  });

  it("opens the detail of a job, a visit, a payout, a ledger entry and a safety event", async () => {
    for (const url of [`/v1/admin/jobs/${jobId}`, `/v1/admin/shifts/${shifts[0]}`, `/v1/admin/users/${worker.id}/ledger`]) {
      expect((await call(hirer, "GET", url)).status).toBe(403);
    }
    const job = (await call(admin, "GET", `/v1/admin/jobs/${jobId}`)).body;
    expect(job).toMatchObject({ title: "Rewire two bedrooms", hirer: { id: hirer.id }, fees: { employerPct: 10, workerPct: 5 } });
    expect(job.engagements[0].worker.id).toBe(worker.id);
    expect(job.engagements[0].shifts.map((x: any) => x.id)).toEqual(expect.arrayContaining(shifts));
    expect(job.ledger.some((e: any) => e.kind === "job_funding")).toBe(true);

    const visit = (await call(admin, "GET", `/v1/admin/shifts/${shifts[0]}`)).body;
    expect(visit).toMatchObject({ job: { id: jobId }, worker: { id: worker.id }, hirer: { id: hirer.id } });
    expect(visit.decision).not.toBeNull(); // decided in the dispute tests above
    expect(visit.history.some((h: any) => h.action.startsWith("dispute."))).toBe(true);
    expect(visit.otherDays).toHaveLength(2);

    const ev = (await call(admin, "GET", "/v1/admin/safety-events?status=resolved")).body[0];
    const safety = (await call(admin, "GET", `/v1/admin/safety-events/${ev.id}`)).body;
    expect(safety.resolution).toMatch(/pocket-dial/);
    expect(safety.history.map((h: any) => h.action)).toEqual(expect.arrayContaining(["safety.acknowledged", "safety.resolved"]));

    const wd = (await call(admin, "GET", "/v1/admin/withdrawals")).body[0];
    const payout = (await call(admin, "GET", `/v1/admin/withdrawals/${wd.id}`)).body;
    expect(payout).toMatchObject({ status: "failed", user: { id: worker.id }, bank: { name: "GTBank" } });
    expect(payout.ledger.map((e: any) => e.kind)).toEqual(expect.arrayContaining(["withdrawal", "payout_reversed"]));

    const entry = (await call(admin, "GET", `/v1/admin/ledger/${payout.ledger[0].id}`)).body;
    expect(entry.balanced).toBe(true);
    expect(entry.postings.some((p: any) => p.ownerType === "user" && p.ownerName === "Musa Bello")).toBe(true);

    const mine = (await call(admin, "GET", `/v1/admin/users/${worker.id}/ledger`)).body;
    expect(mine.some((e: any) => e.kind === "payout_reversed" && e.amountKobo === 1000_00)).toBe(true);
    expect((await call(admin, "GET", "/v1/admin/jobs/not-a-uuid")).status).toBe(404);
  });

  it("records everything in the audit log, and shows settings and the support number", async () => {
    const a = await call(admin, "GET", "/v1/admin/audit?q=user.");
    expect(a.body.map((x: any) => x.action)).toEqual(expect.arrayContaining(["user.suspend", "user.reinstate", "user.role:admin", "user.role:user"]));
    const all = (await call(admin, "GET", "/v1/admin/audit")).body.map((x: any) => x.action);
    expect(all).toEqual(expect.arrayContaining(["dispute.pay_partial", "dispute.refund", "job.remove", "safety.resolved", "payout.fail"]));
    const s = await call(admin, "GET", "/v1/admin/settings");
    expect(s.body.support.whatsappNumber).toBe("+2348133774698");
    expect(s.body.admins).toEqual([expect.objectContaining({ name: "Hourpay Admin", founding: true })]);
    const pub = await call(null, "GET", "/v1/support/public-contact");
    expect(pub.body.whatsappUrl).toMatch(/^https:\/\/wa\.me\/2348133774698\?text=/);
    const o = await call(admin, "GET", "/v1/admin/overview");
    expect(o.body.counts).toMatchObject({ disputes_open: 0, safety_open: 0, users_suspended: 0, payouts_processing: 0 });
  });
});
