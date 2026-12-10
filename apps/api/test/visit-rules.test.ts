import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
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

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("visit rules: clock-in window and end-of-job reviews", () => {
  let hirer: Session, worker: Session, shifts: string[], engId: string;
  const face = async (s: Session, action: string) => {
    const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
    await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  };

  it("books a 2-day job starting now", async () => {
    hirer = await onboard("08031238001", "device-hirer-vr01", "Ada Obi");
    worker = await onboard("08031238002", "device-worker-vr01", "Sule Bako");
    await face(hirer, "post_physical_job");
    const j = await call(hirer, "POST", "/v1/jobs", {
      category: "painter", title: "Paint two rooms", description: "Two coats on the walls and ceilings of two bedrooms.",
      ...site, area: "Lekki Phase 1", address: "3 Fola Osibo Road", state: "Lagos", city: "Lekki",
      rateKobo: 2500_00, hoursPerDay: 4, days: 2, startsAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    });
    expect(j.status).toBe(200);
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`);
    const o = await call(worker, "POST", `/v1/jobs/${j.body.id}/offers`, {});
    await face(hirer, "confirm_engagement");
    engId = (await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).body.engagementId;
    shifts = (await call(worker, "GET", "/v1/engagements")).body[0].shifts.map((s: any) => s.id);
  });

  it("can't clock in to tomorrow's day today; today's opens an hour before the start", async () => {
    await face(worker, "clock_in");
    const early = await call(worker, "POST", `/v1/shifts/${shifts[1]}/arrive`, site);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe("too_early");
    expect(early.body.title).toMatch(/You can clock in from/);
    const r = await call(worker, "POST", `/v1/shifts/${shifts[0]}/arrive`, site);
    expect(r.status).toBe(200);
    if (r.body.status === "arrived") {
      await face(hirer, "handshake_hirer");
      expect((await call(hirer, "POST", `/v1/handshakes/${r.body.handshake.id}/confirm`)).status).toBe(200);
    }
  });

  it("asks for a review only when the job is over, not after day 1", async () => {
    await call(worker, "POST", `/v1/shifts/${shifts[0]}/clock-out`, { ...site, devWorkedMinutes: 240 });
    await face(hirer, "release");
    expect((await call(hirer, "POST", `/v1/shifts/${shifts[0]}/approve`)).body.status).toBe("approved");
    const mid = (await call(worker, "GET", "/v1/engagements")).body.find((e: any) => e.id === engId);
    expect(mid).toMatchObject({ canReview: false, reviewAfter: "job_end" });
    const tooSoon = await call(hirer, "POST", `/v1/engagements/${engId}/review`, { rating: 5 });
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body.title).toMatch(/after the last day/);

    expect((await call(hirer, "POST", `/v1/shifts/${shifts[1]}/cancel`, { reason: "Finished in one day" })).status).toBe(200);
    const done = (await call(worker, "GET", "/v1/engagements")).body.find((e: any) => e.id === engId);
    expect(done).toMatchObject({ canReview: true, reviewAfter: null });
    expect((await call(hirer, "POST", `/v1/engagements/${engId}/review`, { rating: 5 })).status).toBe(200);
  });
});
