import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { runSweeps } from "../src/modules/work.js";
import { verifyBalances } from "../src/modules/ledger.js";
import { acceptRisk } from "../src/modules/liveness/risk.js";
import { requiredTier } from "../src/modules/liveness/policy.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type Session = { token: string; device: string; id: string };

async function call(s: Session | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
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

describe("hirer's offers on My jobs", () => {
  let hirer: Session, w1: Session, w2: Session, w3: Session, jobId: string;
  const face = async (s: Session, action: string) => {
    const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
    await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  };
  const mine = async () => (await call(hirer, "GET", "/v1/jobs/mine")).body.find((j: any) => j.id === jobId);
  const offers = async () => (await call(hirer, "GET", `/v1/jobs/${jobId}/offers`)).body as any[];
  const waiting = async () => (await call(hirer, "GET", "/v1/offers/waiting")).body.count;

  it("counts offers that need the hirer's answer, separately from all offers", async () => {
    hirer = await onboard("08031250001", "device-hirer-off", "Kemi Bello");
    w1 = await onboard("08031250002", "device-w1-off", "Tayo Ade");
    w2 = await onboard("08031250003", "device-w2-off", "Musa Bala");
    w3 = await onboard("08031250004", "device-w3-off", "Ada Obi");
    await face(hirer, "post_physical_job");
    const j = await call(hirer, "POST", "/v1/jobs", {
      category: "painter", title: "Paint two bedrooms", description: "Two bedrooms, walls and ceilings, paint is already bought.",
      ...site, area: "Yaba", address: "5 Herbert Macaulay Way", state: "Lagos", city: "Yaba",
      rateKobo: 2500_00, hoursPerDay: 4, days: 1, headcount: 3, startsAt: new Date(Date.now() + 5 * 3_600_000).toISOString(),
    });
    expect(j.status).toBe(200);
    jobId = j.body.id;
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 40_000_00 });
    expect((await call(hirer, "POST", `/v1/jobs/${jobId}/fund`)).body.status).toBe("live");
    expect(await mine()).toMatchObject({ offersTotal: 0, offersWaiting: 0 });

    expect((await call(w1, "POST", `/v1/jobs/${jobId}/offers`, {})).status).toBe(200);
    expect((await call(w2, "POST", `/v1/jobs/${jobId}/offers`, { rateKobo: 2800_00 })).status).toBe(200);
    expect(await mine()).toMatchObject({ offersTotal: 2, offersWaiting: 2 });
    expect(await waiting()).toBe(2);

    // The hirer counters w2: still pending, but now the worker's turn.
    const o2 = (await offers()).find((o) => o.rateKobo === 2800_00);
    expect((await call(hirer, "POST", `/v1/offers/${o2.id}/respond`, { action: "counter", rateKobo: 2600_00 })).status).toBe(200);
    expect(await mine()).toMatchObject({ offersTotal: 2, offersWaiting: 1 });
    expect(await waiting()).toBe(1);
    expect((await offers()).find((o) => o.id === o2.id)).toMatchObject({ status: "pending", yourTurn: false, rateKobo: 2600_00 });

    // The hirer can still withdraw (decline) while waiting on the worker.
    expect((await call(hirer, "POST", `/v1/offers/${o2.id}/respond`, { action: "decline" })).body.status).toBe("declined");
    expect(await mine()).toMatchObject({ offersTotal: 2, offersWaiting: 1 });
  });

  it("an expired offer shows as expired, isn't counted, can't be accepted, and can be cleared", async () => {
    const o1 = (await offers()).find((o) => o.status === "pending");
    await db.query(`UPDATE offers SET expires_at = now() - interval '1 minute' WHERE id=$1`, [o1.id]);
    expect((await offers()).find((o) => o.id === o1.id).status).toBe("expired");
    expect(await mine()).toMatchObject({ offersWaiting: 0 });
    expect(await waiting()).toBe(0);
    expect((await call(hirer, "POST", `/v1/offers/${o1.id}/respond`, { action: "accept" })).body.code).toBe("offer_expired");
    expect((await call(hirer, "POST", `/v1/offers/${o1.id}/respond`, { action: "decline" })).body.status).toBe("expired");
  });

  it("accepting a rate above what was funded asks for the difference, with the hirer's pay-in account", async () => {
    // ₦7,000 is spare in the wallet; ₦9,000/h for 4 h needs far more than the ₦10,000 slot plus that.
    await db.query(`UPDATE offers SET status='declined' WHERE job_id=$1 AND status='pending'`, [jobId]);
    expect((await call(w3, "POST", `/v1/jobs/${jobId}/offers`, { rateKobo: 9000_00 })).status).toBe(200);
    const o3 = (await offers()).find((o) => o.status === "pending");
    const r = await call(hirer, "POST", `/v1/offers/${o3.id}/respond`, { action: "accept" });
    expect(r.body.code).toBe("needs_topup");
    expect(r.body.shortByKobo).toBeGreaterThan(0);
    expect(r.body.payIn.accountNo).toMatch(/^9[0-9]{9}$/);
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: r.body.shortByKobo });
    expect((await call(hirer, "POST", `/v1/offers/${o3.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
    expect(await mine()).toMatchObject({ filled: 1, offersWaiting: 0 });
  });

  it("asks for a face check to accept only when something looks off", async () => {
    expect(requiredTier("confirm_engagement", {})).toBe("NONE");
    expect(requiredTier("confirm_engagement", { newDevice: true })).toBe("NOW");
    expect(requiredTier("confirm_engagement", { riskFlag: true })).toBe("NOW");
    expect(await acceptRisk(db, hirer.id)).toBeNull();

    // A worker raised SOS on one of this hirer's visits.
    const sh = await db.one(`SELECT s.id, e.worker_id FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE e.hirer_id=$1 LIMIT 1`, [hirer.id]);
    await db.query(`INSERT INTO safety_events (user_id, kind, shift_id) VALUES ($1, 'sos', $2)`, [sh.worker_id, sh.id]);
    expect(await acceptRisk(db, hirer.id)).toMatch(/safety alert/);
    await db.query(`UPDATE safety_events SET created_at = now() - interval '100 days' WHERE shift_id=$1`, [sh.id]);
    expect(await acceptRisk(db, hirer.id)).toBeNull();

    // No face check passed for over 30 days.
    await db.query(`UPDATE liveness_checks SET decided_at = decided_at - interval '31 days', created_at = created_at - interval '31 days' WHERE user_id=$1`, [hirer.id]);
    expect(await acceptRisk(db, hirer.id)).toMatch(/while since/);
    // ...and the accept itself is then held for a check.
    await db.query(`UPDATE offers SET status='pending', last_actor='worker', expires_at = now() + interval '1 hour' WHERE job_id=$1 AND worker_id=$2`, [jobId, w1.id]);
    const o1 = (await offers()).find((o) => o.status === "pending");
    const held = await call(hirer, "POST", `/v1/offers/${o1.id}/respond`, { action: "accept" });
    expect(held.status).toBe(428);
    expect(held.body.reason).toMatch(/while since/);
    await face(hirer, "confirm_engagement");
    expect((await call(hirer, "POST", `/v1/offers/${o1.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
    expect(await acceptRisk(db, hirer.id)).toBeNull();

    // Too many bookings in the past hour (this hirer has made 2; lower the bar to 2 to see it fire).
    const was = config.liveness.acceptRisk.burstPerHour;
    config.liveness.acceptRisk.burstPerHour = 2;
    try { expect(await acceptRisk(db, hirer.id)).toMatch(/lot of workers/); } finally { config.liveness.acceptRisk.burstPerHour = was; }
  });
});
