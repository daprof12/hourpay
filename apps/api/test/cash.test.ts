import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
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
const site = { lat: 6.4474, lng: 3.4723 };

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("cash and transfer jobs", () => {
  let hirer: Session, worker: Session, admin: Session, shifts: string[];
  const face = async (s: Session, action: string) => {
    const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
    await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  };
  const inH = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const job = (over: object = {}) => ({
    category: "painter", title: "Paint the shop front", description: "Scrape and repaint the shop front and the two side walls.",
    ...site, area: "Lekki Phase 1", address: "3 Fola Osibo Road", state: "Lagos", city: "Lekki",
    rateKobo: 2500_00, hoursPerDay: 4, days: 2, startsAt: inH(3), paymentMethod: "cash", ...over,
  });
  const avail = async (s: Session) => (await call(s, "GET", "/v1/wallet")).body.availableKobo;
  const owed = async (s: Session) => (await call(s, "GET", "/v1/me/commission")).body.owedKobo;
  const work = async (id: string) => {
    await db.query(`UPDATE shifts SET status='in_progress', clock_in_at = now() - interval '4 hours' WHERE id=$1`, [id]);
    return call(worker, "POST", `/v1/shifts/${id}/clock-out`, { ...site });
  };
  const book = async (body: object) => {
    const j = await call(hirer, "POST", "/v1/jobs", body);
    expect(j.status).toBe(200);
    await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`);
    const o = await call(worker, "POST", `/v1/jobs/${j.body.id}/offers`, {});
    expect(o.status).toBe(200);
    await face(hirer, "confirm_engagement");
    expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
    return (await call(worker, "GET", "/v1/engagements")).body.find((e: any) => e.jobId === j.body.id || e.title === (body as any).title);
  };

  it("posting: cash days are paid daily, capped at ₦50,000, and only the 10% fee is paid in the app", async () => {
    admin = await onboard("08000000000", "device-admin-cash", "Hourpay Admin");
    hirer = await onboard("08031240001", "device-hirer-cash", "Ngozi Eze");
    worker = await onboard("08031240002", "device-worker-cash", "Sani Musa");
    await face(hirer, "post_physical_job");
    expect((await call(hirer, "POST", "/v1/jobs", job({ rateKobo: 20_000_00 }))).status).toBe(400); // ₦80,000 a day
    const j = await call(hirer, "POST", "/v1/jobs", job());
    expect(j.body).toMatchObject({ paymentRule: "daily", payment: { method: "cash", escrow: false, inAppKobo: 2_000_00 } });
    expect(j.body.payment.perDay).toEqual({ hirerPaysKobo: 10_000_00, prepaidFeeKobo: 1_000_00, workerOwesKobo: 500_00, workerKeepsKobo: 9_500_00 });
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 10_000_00 });
    expect((await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`)).body.status).toBe("live");
    expect(await avail(hirer)).toBe(8_000_00);

    // Workers opt in before they can take one.
    const no = await call(worker, "POST", `/v1/jobs/${j.body.id}/offers`, {});
    expect(no.body.code).toBe("cash_opt_in");
    await call(worker, "PUT", "/v1/me/payment-prefs", { acceptsCash: true });
    expect((await call(worker, "GET", "/v1/feed?pay=wallet&mode=nearby&lat=6.4474&lng=3.4723")).body.some((x: any) => x.id === j.body.id)).toBe(false);
    expect((await call(worker, "GET", "/v1/feed?pay=direct&mode=nearby&lat=6.4474&lng=3.4723")).body.find((x: any) => x.id === j.body.id).hirer.cashRecord).toEqual({ paid: 0, of: 0 });
    const o = await call(worker, "POST", `/v1/jobs/${j.body.id}/offers`, {});
    await face(hirer, "confirm_engagement");
    expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
    const e = (await call(worker, "GET", "/v1/engagements")).body[0];
    expect(e).toMatchObject({ paymentMethod: "cash" });
    shifts = e.shifts.map((s: any) => s.id);
    expect((await call(worker, "GET", "/v1/wallet")).body.upcomingKobo).toBe(0); // cash isn't paid into the wallet
  });

  it("both confirm: the hirer says paid, the worker says received, and the worker owes 5%", async () => {
    const out = await work(shifts[0]);
    expect(out.body).toMatchObject({ autoApproveAt: null, due: { hirerPaysKobo: 10_000_00, workerOwesKobo: 500_00 } });
    expect((await call(hirer, "POST", `/v1/shifts/${shifts[0]}/approve`)).body.code).toBe("use_paid");
    expect((await call(worker, "POST", `/v1/shifts/${shifts[0]}/paid`)).status).toBe(403);
    const p = await call(hirer, "POST", `/v1/shifts/${shifts[0]}/paid`);
    expect(p.status).toBe(200);
    const view = (await call(worker, "GET", `/v1/shifts/${shifts[0]}`)).body.payment;
    expect(view).toMatchObject({ method: "cash", due: { hirerPaysKobo: 10_000_00 } });
    expect(view.hirerPaidAt).toBeTruthy();
    expect((await call(worker, "POST", `/v1/shifts/${shifts[0]}/received`)).body.status).toBe("approved");
    expect(await owed(worker)).toBe(500_00);
    expect(await avail(worker)).toBe(0);
  });

  it("\"I wasn't paid\" goes to support; a confirmed report counts against the hirer", async () => {
    await work(shifts[1]);
    const r = await call(worker, "POST", `/v1/shifts/${shifts[1]}/not-paid`, { note: "He said he'll pay next week" });
    expect(r.body.status).toBe("disputed");
    const d = (await call(admin, "GET", "/v1/admin/disputes")).body.find((x: any) => x.shiftId === shifts[1]);
    expect(d).toMatchObject({ paymentMethod: "cash", notPaid: true, raisedBy: "worker" });
    expect((await call(admin, "POST", `/v1/admin/disputes/${shifts[1]}/resolve`, { outcome: "pay_full", note: "Checked with both sides" })).status).toBe(400);
    expect((await call(admin, "POST", `/v1/admin/disputes/${shifts[1]}/resolve`, { outcome: "cash_unpaid", note: "Hirer admits he hasn't paid" })).status).toBe(200);
    expect(await owed(worker)).toBe(500_00); // no commission on a day that wasn't paid
    expect(await avail(hirer)).toBe(9_000_00); // the unused prepaid fee came back when the booking closed
    // Workers see the record on the hirer's next cash job: paid on time 1 of 2 days.
    const j = (await call(hirer, "POST", "/v1/jobs", job({ title: "Paint the back gate" }))).body;
    await call(hirer, "POST", `/v1/jobs/${j.id}/fund`);
    const feed = (await call(worker, "GET", "/v1/feed?pay=direct&mode=nearby&lat=6.4474&lng=3.4723")).body;
    expect(feed.find((x: any) => x.id === j.id).hirer.cashRecord).toEqual({ paid: 1, of: 2 });
    // A second confirmed report and the hirer loses cash/transfer.
    await db.query(`UPDATE shifts SET pay_problem_upheld=true WHERE id=$1`, [shifts[0]]);
    expect((await call(hirer, "POST", "/v1/jobs", job({ title: "Paint the kitchen" }))).body.code).toBe("cash_blocked");
    expect((await call(hirer, "POST", "/v1/jobs", job({ title: "Paint the kitchen", paymentMethod: "wallet" }))).status).toBe(200);
    await db.query(`UPDATE shifts SET pay_problem_upheld=NULL WHERE id=$1`, [shifts[0]]);
  });

  it("bank transfer works the same: the hirer's 10% is paid up front and the worker owes 5%", async () => {
    await db.query(`UPDATE jobs SET status='cancelled' WHERE hirer_id=$1 AND status<>'filled'`, [hirer.id]);
    const before = await avail(hirer);
    const e = await book(job({ title: "Paint the fence", days: 1, paymentMethod: "transfer", feeMode: "in_cash" })); // the old option is ignored
    expect(e.paymentMethod).toBe("transfer");
    expect(await avail(hirer)).toBe(before - 1_000_00);
    const out = await work(e.shifts[0].id);
    expect(out.body.due).toEqual({ hirerPaysKobo: 10_000_00, prepaidFeeKobo: 1_000_00, workerOwesKobo: 500_00, workerKeepsKobo: 9_500_00 });
    await call(hirer, "POST", `/v1/shifts/${e.shifts[0].id}/paid`);
    // The worker doesn't answer: after 24 hours the day closes as paid.
    await db.query(`UPDATE shifts SET auto_approve_at = now() - interval '1 minute' WHERE id=$1`, [e.shifts[0].id]);
    await runSweeps(db);
    expect(await owed(worker)).toBe(1_000_00);
  });

  it("a hirer short of the fee is told to transfer it to their Hourpay account", async () => {
    const poor = await onboard("08031240003", "device-hirer-cash2", "Bola Ade");
    await face(poor, "post_physical_job");
    const j = (await call(poor, "POST", "/v1/jobs", job({ title: "Paint the corridor" }))).body;
    const r = await call(poor, "POST", `/v1/jobs/${j.id}/fund`);
    expect(r.body).toMatchObject({ code: "insufficient_funds", feeKobo: 2_000_00 });
    expect(r.body.payIn).toMatchObject({ bankName: "Wema Bank", accountName: "Hourpay / Bola Ade" });
    expect(r.body.payIn.accountNo).toMatch(/^9[0-9]{9}$/);
    await call(poor, "POST", "/v1/wallet/dev-fund", { amountKobo: 2_000_00 }); // the transfer arrives
    expect((await call(poor, "POST", `/v1/jobs/${j.id}/fund`)).body.status).toBe("live");
  });

  it("past 7 days (or ₦5,000) no new cash jobs; a transfer into their Hourpay account pays it off", async () => {
    await db.query(`UPDATE users SET debt_since = now() - interval '8 days' WHERE id=$1`, [worker.id]);
    const c = (await call(worker, "GET", "/v1/me/commission")).body;
    expect(c).toMatchObject({ owedKobo: 1_000_00, blocked: true, reason: "overdue" });
    expect(c.payIn.accountName).toBe("Hourpay / Sani Musa");
    expect((await call(worker, "GET", "/v1/wallet")).body.payIn.accountNo).toBe(c.payIn.accountNo);
    expect(c.entries.map((x: any) => x.kind)).toEqual(["direct_settlement", "direct_settlement"]);
    const j = (await call(hirer, "POST", "/v1/jobs", job({ title: "Paint the garage door" }))).body;
    await call(hirer, "POST", `/v1/jobs/${j.id}/fund`);
    expect((await call(worker, "POST", `/v1/jobs/${j.id}/offers`, {})).body.code).toBe("commission_due");
    expect((await call(worker, "POST", "/v1/me/commission/pay")).body.code).toBe("insufficient_funds");

    expect((await call(worker, "POST", "/v1/wallet/dev-fund", { amountKobo: 600_00 })).body.commissionPaidKobo).toBe(600_00);
    expect(await owed(worker)).toBe(400_00);
    await call(worker, "POST", "/v1/wallet/dev-fund", { amountKobo: 3_000_00 });
    expect((await call(worker, "GET", "/v1/me/commission")).body).toMatchObject({ owedKobo: 0, blocked: false, since: null });
    expect(await avail(worker)).toBe(2_600_00);
    expect((await call(worker, "POST", `/v1/jobs/${j.id}/offers`, {})).status).toBe(200);

    const debts = (await call(admin, "GET", "/v1/admin/commission-debts")).body;
    expect(debts.totalKobo).toBe(0);
    expect(await verifyBalances(db)).toEqual([]);
  });
});
