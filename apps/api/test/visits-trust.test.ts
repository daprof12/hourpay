import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { outbox } from "../src/modules/messaging.js";
import { runSweeps } from "../src/modules/work.js";
import { verifyBalances } from "../src/modules/ledger.js";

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
const smsTo = (phone: string) => outbox.filter((m) => m.channel === "sms" && m.to === phone).map((m) => m.body);
const waTo = (phone: string) => outbox.filter((m) => m.channel === "whatsapp" && m.to === phone.replace(/\D/g, "")).map((m) => m.body);
const setShift = (id: string, sql: string) => db.query(`UPDATE shifts SET ${sql} WHERE id=$1`, [id]);

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("negotiation, trust, visits lifecycle, wallet statement, verification levels", () => {
  let hirer: Session, worker: Session, jobId: string, offerId: string, shifts: string[];
  const site = { lat: 6.4474, lng: 3.4723 };

  it("setup: hirer funds a 3-day plumbing job; other plumbers' rates exist in Lagos", async () => {
    hirer = await onboard("08031234001", "device-hirer-vt01", "Ngozi Eze");
    worker = await onboard("08031234002", "device-worker-vt01", "Musa Garba");
    for (const p of [hirer, worker]) await call(p, "PUT", "/v1/me/whatsapp-alerts", { on: true });
    const others = await Promise.all(["08031234003", "08031234004", "08031234005"].map((p, i) => onboard(p, `device-other-vt0${i}`, `Plumber Number${i}`)));
    for (const [s, rate] of [[worker, 3000_00], [others[0], 2500_00], [others[1], 3500_00], [others[2], 4000_00]] as const) {
      expect((await call(s, "PUT", "/v1/me/skills/plumber", { rateKobo: rate, ...site })).status).toBeLessThan(300);
    }
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    const j = await call(hirer, "POST", "/v1/jobs", {
      category: "plumber", title: "Fix bathroom plumbing", description: "Replace a leaking shower mixer and unblock the basin drain in one bathroom.",
      ...site, area: "Lekki Phase 1", address: "3 Fola Osibo Road", state: "Lagos", city: "Lekki",
      rateKobo: 3000_00, hoursPerDay: 4, days: 3, startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    });
    expect(j.status).toBe(200);
    jobId = j.body.id;
    expect((await call(hirer, "POST", `/v1/jobs/${jobId}/fund`)).body.status).toBe("live");
  });

  it("counter offer screen: rate guidance from Lagos plumbers, rounds left, whose turn", async () => {
    const d = await call(worker, "GET", `/v1/jobs/${jobId}`);
    expect(d.body.rateGuide).toMatchObject({ lowKobo: 3000_00, highKobo: 3500_00, scope: "Lagos", sample: 4 });
    expect(d.body.maxCounterRounds).toBe(2);
    expect(d.body.hirer.trust.score).toBe(30 + 15 + 10); // level 1, no reviews, no shifts yet

    const o = await call(worker, "POST", `/v1/jobs/${jobId}/offers`, { rateKobo: 3500_00 });
    offerId = o.body.id;
    const mine = (await call(worker, "GET", `/v1/jobs/${jobId}`)).body.myOffer;
    expect(mine).toMatchObject({ round: 0, countersLeft: 2, yourTurn: false });
    const list = (await call(hirer, "GET", `/v1/jobs/${jobId}/offers`)).body;
    expect(list[0]).toMatchObject({ yourTurn: true, countersLeft: 2 });
    expect(list[0].trust).toMatchObject({ score: 55, rehired: 0, level: 1 });

    await call(hirer, "POST", `/v1/offers/${offerId}/respond`, { action: "counter", rateKobo: 3200_00 });
    const after = (await call(worker, "GET", `/v1/jobs/${jobId}`)).body.myOffer;
    expect(after).toMatchObject({ round: 1, countersLeft: 1, yourTurn: true });
    const feedItem = (await call(worker, "GET", `/v1/feed?lat=${site.lat}&lng=${site.lng}`)).body.find((x: any) => x.id === jobId);
    expect(new Date(feedItem.myOffer.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(feedItem.hirer.trust.score).toBe(55);

    expect((await call(worker, "POST", `/v1/offers/${offerId}/respond`, { action: "accept" })).body.status).toBe("accepted");
    const engs = (await call(worker, "GET", "/v1/engagements")).body;
    shifts = engs[0].shifts.map((s: any) => s.id);
    expect(shifts).toHaveLength(3);
  });

  it("worker's wallet shows money booked for upcoming shifts", async () => {
    const w = (await call(worker, "GET", "/v1/wallet")).body;
    expect(w.upcomingShifts).toBe(3);
    expect(w.upcomingKobo).toBe(3 * (3200_00 * 4 - 3200_00 * 4 * 0.05)); // 3 × 4 h × ₦3,200, less 5%
  });

  it("either side can cancel a shift that hasn't started; the other side is told", async () => {
    expect((await call(worker, "POST", `/v1/shifts/${shifts[2]}/cancel`, { reason: "no" })).status).toBe(400);
    const c = await call(hirer, "POST", `/v1/shifts/${shifts[2]}/cancel`, { reason: "Family travelling that day" });
    expect(c.body.status).toBe("cancelled");
    expect(waTo("+2348031234002").some((b) => b.includes("cancelled by the hirer") && b.includes("Family travelling"))).toBe(true);
    expect((await call(worker, "POST", `/v1/shifts/${shifts[2]}/cancel`, { reason: "Changed my mind" })).status).toBe(409);
    const d = (await call(worker, "GET", `/v1/shifts/${shifts[2]}`)).body;
    expect(d.cancelled).toMatchObject({ by: "hirer", reason: "Family travelling that day" });
  });

  it("no-show: hirer can report after 30 minutes; otherwise it closes itself after 3 hours", async () => {
    expect((await call(hirer, "POST", `/v1/shifts/${shifts[1]}/no-show`)).status).toBe(409); // not started yet
    await setShift(shifts[1], `scheduled_start = now() - interval '4 hours'`);
    const r = await runSweeps(db);
    expect(r.noShows).toBe(1);
    expect((await call(worker, "GET", `/v1/shifts/${shifts[1]}`)).body.status).toBe("no_show");
    expect(waTo("+2348031234001").some((b) => b.includes("didn't clock in") && b.includes("won't be charged"))).toBe(true);
  });

  it("“Are you safe?” when a shift runs past its hours; unanswered → contacts and the Safety team", async () => {
    await call(worker, "POST", "/v1/me/safety-contacts", { name: "Aisha Garba", phone: "08055551111", relation: "wife" });
    await setShift(shifts[0], `status='in_progress', clock_in_at = now() - interval '4 hours 40 minutes'`);
    expect((await runSweeps(db)).safetyChecks).toBe(1);
    expect(smsTo("+2348031234002").some((b) => b.includes("Are you safe?"))).toBe(true);
    let d = (await call(worker, "GET", `/v1/shifts/${shifts[0]}`)).body;
    expect(d.safetyCheck).toMatchObject({ escalated: false });
    expect((await runSweeps(db)).safetyChecks).toBe(0); // doesn't nag twice

    await setShift(shifts[0], `safety_check_at = now() - interval '11 minutes'`);
    expect((await runSweeps(db)).escalated).toBe(1);
    expect(smsTo("+2348055551111").some((b) => b.includes("hasn't answered our safety check"))).toBe(true);
    const ev = await db.one(`SELECT kind FROM safety_events WHERE shift_id=$1 ORDER BY created_at DESC LIMIT 1`, [shifts[0]]);
    expect(ev.kind).toBe("checkin_missed");
    expect((await runSweeps(db)).escalated).toBe(0); // once per check

    await call(worker, "POST", `/v1/shifts/${shifts[0]}/safe`);
    d = (await call(worker, "GET", `/v1/shifts/${shifts[0]}`)).body;
    expect(d.safetyCheck).toBeNull();
    expect((await runSweeps(db)).safetyChecks).toBe(0); // next check only an hour after the answer
  });

  it("clock out, approve: monthly statement balances; the booking closes and unused money goes back", async () => {
    await call(worker, "POST", `/v1/shifts/${shifts[0]}/clock-out`, { ...site });
    expect((await call(hirer, "POST", `/v1/shifts/${shifts[0]}/approve`)).body.status).toBe("approved");
    const st = (await call(worker, "GET", "/v1/wallet/statement")).body;
    expect(st.openingKobo).toBe(0);
    expect(st.closingKobo).toBe(3200_00 * 4 * 0.95);
    expect(st.entries.at(-1).balanceKobo).toBe(st.closingKobo);
    expect(st.inKobo - st.outKobo).toBe(st.closingKobo - st.openingKobo);
    expect((await call(worker, "GET", "/v1/wallet/statement?month=2026-13")).status).toBe(400);
    const hw = (await call(hirer, "GET", "/v1/wallet")).body;
    expect(hw.inEscrowKobo).toBe(0); // no-show + cancelled days refunded when the booking closed
    expect(await verifyBalances(db)).toEqual([]);

    const t = (await call(worker, "GET", "/v1/me/verification")).body.trust.asWorker;
    // 1 approved, 1 no-show (the hirer's cancellation doesn't count against the worker)
    expect(t.parts.reliability).toBe(10);
  });

  it("verification levels: Level 2 needs a bank account in your own name; two guarantors make you Verified+", async () => {
    expect((await call(worker, "POST", "/v1/kyc/guarantors", { name: "Ali Musa", phone: "08055552222", relation: "uncle" })).status).toBe(403);
    const bad = await call(worker, "POST", "/v1/kyc/level2", { address: "12 Admiralty Way, Lekki, Lagos", bankName: "GTBank", accountNo: "0123456789", accountName: "Somebody Else" });
    expect(bad.status).toBe(400);
    const ok = await call(worker, "POST", "/v1/kyc/level2", { address: "12 Admiralty Way, Lekki, Lagos", bankName: "GTBank", accountNo: "0123456789", accountName: "GARBA MUSA" });
    expect(ok.body.level).toBe(2);

    expect((await call(worker, "POST", "/v1/kyc/guarantors", { name: "Me Myself", phone: "08031234002", relation: "self" })).status).toBe(400);
    for (const [name, phone] of [["Ali Musa", "08055552222"], ["Grace Okon", "08055553333"]]) {
      expect((await call(worker, "POST", "/v1/kyc/guarantors", { name, phone, relation: "Former employer" })).status).toBe(201);
    }
    expect((await call(worker, "POST", "/v1/kyc/guarantors", { name: "Third Person", phone: "08055554444", relation: "friend" })).status).toBe(409);
    const tok = (phone: string) => smsTo(phone).join(" ").match(/\/g\/([\w-]+)/)![1];

    const g1 = tok("+2348055552222");
    expect((await call(null, "GET", `/v1/public/guarantor/${g1}`)).body).toMatchObject({ applicant: "Musa G.", status: "pending" });
    expect((await call(null, "POST", `/v1/public/guarantor/${g1}`, { decision: "vouch", fullName: "Wrong Name", knownYears: 5 })).status).toBe(400);
    expect((await call(null, "POST", `/v1/public/guarantor/${g1}`, { decision: "vouch", fullName: "Ali Musa", knownYears: 5 })).body.status).toBe("confirmed");
    expect((await call(null, "POST", `/v1/public/guarantor/${g1}`, { decision: "decline" })).status).toBe(409);
    expect((await call(worker, "GET", "/v1/me")).body.kycLevel).toBe(2);
    await call(null, "POST", `/v1/public/guarantor/${tok("+2348055553333")}`, { decision: "vouch", fullName: "grace okon", knownYears: 2 });

    const v = (await call(worker, "GET", "/v1/me/verification")).body;
    expect(v).toMatchObject({ level: 3, label: "Verified+" });
    expect(v.trust.asWorker.parts.identity).toBe(40);
    expect(waTo("+2348031234002").some((b) => b.includes("You're now Verified+"))).toBe(true);
  });
});
