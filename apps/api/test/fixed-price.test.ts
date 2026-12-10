import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { verifyBalances } from "../src/modules/ledger.js";
import { shiftAmounts } from "../src/modules/work.js";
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
const site = { lat: 6.4474, lng: 3.4723 };
const withFee = (k: number) => k + Math.round((k * config.fees.employerBps) / 10_000);

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("fixed-price jobs", () => {
  let hirer: Session, worker: Session, jobId: string, shifts: string[];
  const body = (rateKobo: number) => ({
    category: "plumber", payType: "fixed", title: "Replumb the kitchen", description: "Move the sink, run new pipes to the washing machine and fix the drain.",
    ...site, area: "Lekki Phase 1", address: "3 Fola Osibo Road", state: "Lagos", city: "Lekki",
    rateKobo, hoursPerDay: 4, days: 3, startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
  });

  it("a fixed price can't work out below the hourly floor for the hours expected", async () => {
    hirer = await onboard("08031236001", "device-hirer-fx01", "Ngozi Eze");
    worker = await onboard("08031236002", "device-worker-fx01", "Musa Garba");
    const low = await call(hirer, "POST", "/v1/jobs", body(100_00));
    expect(low.status).toBe(400);
    expect(low.body.title).toMatch(/4 h × 3 days, the price can't be below/);
  });

  it("the job shows one price; escrow is that price plus the service fee", async () => {
    const j = await call(hirer, "POST", "/v1/jobs", body(30_000_00));
    expect(j.status).toBe(200);
    jobId = j.body.id;
    expect(j.body).toMatchObject({ payType: "fixed", rateKobo: 30_000_00 });
    expect(j.body.cost.grossKobo).toBe(30_000_00);
    expect(j.body.cost.totalKobo).toBe(withFee(30_000_00));
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    expect((await call(hirer, "POST", `/v1/jobs/${jobId}/fund`)).body.status).toBe("live");
    const d = (await call(worker, "GET", `/v1/jobs/${jobId}`)).body;
    expect(d.payType).toBe("fixed");
    expect(d.rateGuide).toBeNull(); // area guidance is per hour
  });

  it("offers and counters are on the whole price", async () => {
    const o = await call(worker, "POST", `/v1/jobs/${jobId}/offers`, { rateKobo: 33_000_00 });
    expect(o.status).toBe(200);
    expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "counter", rateKobo: 500_00 })).status).toBe(400); // below the floor
    expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "counter", rateKobo: 31_000_00 })).status).toBe(200);
    expect((await call(worker, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
    const e = (await call(worker, "GET", "/v1/engagements")).body[0];
    expect(e).toMatchObject({ payType: "fixed", rateKobo: 31_000_00, days: 3 });
    shifts = e.shifts.map((s: any) => s.id);
    const w = (await call(worker, "GET", "/v1/wallet")).body;
    expect(w.upcomingKobo).toBe(3 * shiftAmounts(31_000_00, 0, "fixed", 3).workerNet);
  });

  it("each day pays an equal share of the price, however long it took", async () => {
    await db.query(`UPDATE shifts SET status='in_progress', clock_in_at = now() - interval '70 minutes' WHERE id=$1`, [shifts[0]]);
    const out = await call(worker, "POST", `/v1/shifts/${shifts[0]}/clock-out`, { ...site });
    expect(out.body.amounts.gross).toBe(Math.round(31_000_00 / 3));
    expect((await call(hirer, "POST", `/v1/shifts/${shifts[0]}/approve`)).body.status).toBe("approved");
    const w = (await call(worker, "GET", "/v1/wallet")).body;
    expect(w.availableKobo).toBe(shiftAmounts(31_000_00, 70, "fixed", 3).workerNet);

    // The other two days are cancelled: the booking closes and the rest goes back to the hirer.
    for (const id of shifts.slice(1)) expect((await call(hirer, "POST", `/v1/shifts/${id}/cancel`, { reason: "Finished early" })).status).toBe(200);
    const h = (await call(hirer, "GET", "/v1/wallet")).body;
    expect(h.inEscrowKobo).toBe(0);
    expect(h.availableKobo).toBe(100_000_00 - withFee(Math.round(31_000_00 / 3)));
    expect(await verifyBalances(db)).toEqual([]);
  });
});
