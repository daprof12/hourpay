import { givePin, TEST_PIN } from "./pin-helper.js";
import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { missingFor } from "../src/lib/countries.js";
import { amountsFor, floorFor, money } from "../src/lib/money.js";
import { GH_LOCATIONS } from "../src/lib/ghLocations.js";
import { NG_LOCATIONS, nearestPlace } from "../src/lib/ngLocations.js";
import { hasPhone } from "../src/lib/util.js";
import { setOverrides } from "../src/lib/rules.js";
import { balance, platform, post, userAvail, verifyBalances } from "../src/modules/ledger.js";
import { matchSelfie, readIdNumber, setIdentityFetch } from "../src/modules/identity.js";
import { providers, resetProviders, SandboxProvider, setPaymentFetch } from "../src/modules/payments/providers.js";

// Ghana end to end: cedis, Ghana Card, regions, minimum pay, mobile money. Nigeria must not change.
let db: Db, app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };
const osu = { lat: 5.556, lng: -0.182 };

async function call(s: S | null, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {}), ...headers } });
  if (res.statusCode >= 500 && res.statusCode !== 502) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function face(s: S, action: string) {
  const c = await call(s, "POST", "/v1/liveness/sessions", { action });
  return call(s, "POST", "/v1/liveness/capture", { checkId: c.body.checkId, image: FRAME });
}
async function signUp(phone: string, device: string, country: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone, country });
  const b = (await call(null, "POST", "/v1/auth/otp/verify", { phone, country, code: r1.body.devCode }, { "x-device-id": device })).body;
  return { token: b.accessToken, device, id: b.userId };
}
async function onboard(phone: string, device: string, name: string, country = "GH") {
  const s = await signUp(phone, device, country);
  const r = country === "GH" ? await call(s, "POST", "/v1/kyc/id", { idNumber: "GHA-123456789-0", fullName: name }) : await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  expect(r.status).toBe(200);
  await face(s, "onboarding");
  await givePin(db, s.id);
  return s;
}
const job = (over: object = {}) => ({
  category: "electrician", title: "Rewire a two-bedroom flat", description: "Replace old wiring in two bedrooms and fit new sockets and switches.",
  ...osu, area: "Osu", address: "12 Oxford Street", rateKobo: 25_00, hoursPerDay: 4, days: 1, headcount: 1, startsAt: new Date(Date.now() + 10 * 60_000).toISOString(), ...over,
});
const wallet = async (s: S) => (await call(s, "GET", "/v1/wallet")).body;

let admin: S, kofi: S, ama: S, ngozi: S;
beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "gh-admin-device", "Hourpay Admin", "NG");
  expect((await call(admin, "PUT", "/v1/admin/countries/GH", { workOpen: true })).status).toBe(200); // nothing missing in dev
  kofi = await onboard("024 111 2222", "gh-kofi-device", "Kofi Boateng");
  ama = await onboard("020 333 4444", "gh-ama-device", "Ama Mensah");
  ngozi = await onboard("08031995551", "gh-ngozi-device", "Ngozi Okafor", "NG");
});
afterEach(() => { setPaymentFetch(null); config.payments.paystackSecretGh = ""; resetProviders(); });
afterAll(async () => { setOverrides(new Map()); await app.close(); await db.close(); });

describe("money, places and numbers", () => {
  it("shows each country's money and keeps Nigeria's amounts as they were", () => {
    expect([money(2500_00), money(3_20, "GH"), money(1200_00, "GH")]).toEqual(["₦2,500", "GH₵3.20", "GH₵1,200"]);
    expect(amountsFor("NG")).toMatchObject({ defaultShieldKobo: 50_000_00, cashDailyCapKobo: 50_000_00, debtLimitKobo: 5_000_00, minWithdrawKobo: 100_00 });
    expect([floorFor(1500_00, "NG"), floorFor(1500_00, "GH")]).toEqual([1500_00, 3_20]);
    // At least the 2027 national daily minimum wage (GH₵25.04) over 8 hours.
    expect(floorFor(0, "GH") * 8).toBeGreaterThanOrEqual(25_04);
  });

  it("knows Ghana's 16 regions, and never mixes them with Nigeria's states", () => {
    expect(GH_LOCATIONS).toHaveLength(16);
    const names = [...NG_LOCATIONS, ...GH_LOCATIONS].map((s) => s.state);
    expect(new Set(names).size).toBe(names.length);
    for (const s of GH_LOCATIONS) for (const c of s.cities) expect([c.name, c.lat > 4.5 && c.lat < 11.3, c.lng > -3.4 && c.lng < 1.3]).toEqual([c.name, true, true]);
    expect(nearestPlace(5.56, -0.19)).toMatchObject({ state: "Greater Accra", city: "Osu" });
    expect(nearestPlace(5.56, -0.19, "NG").state).not.toBe("Greater Accra");
  });

  it("reads Ghana Card numbers and spots phone numbers from both countries", () => {
    for (const x of ["GHA-123456789-0", "gha1234567890", "1234567890", "GHA 123456789 0"]) expect(readIdNumber("GH", x)).toBe("GHA-123456789-0");
    expect(() => readIdNumber("GH", "12345678901")).toThrow(/Ghana Card/);
    expect(() => readIdNumber("NG", "GHA-123456789-0")).toThrow(/NIN must be 11 digits/);
    expect([hasPhone("call 024 123 4567"), hasPhone("+233241234567"), hasPhone("08031234567"), hasPhone("Pay is 2500 for 20 days")]).toEqual([true, true, true, false]);
  });
});

describe("a Ghanaian account", () => {
  it("is checked with a Ghana Card and starts with Ghana's limits", async () => {
    const me = (await call(ama, "GET", "/v1/me")).body;
    expect(me).toMatchObject({ kycLevel: 1, idKind: "ghana_card", idName: "Ghana Card", ninLast4: "7890", shieldKobo: 500_00, maxShieldKobo: 2000_00, country: { code: "GH", currency: "GHS", workOpen: true } });
    expect((await call(ama, "POST", "/v1/kyc/id", { idNumber: "12345678901", fullName: "Ama Mensah" })).body.title).toMatch(/Ghana Card/);
    expect((await call(ngozi, "GET", "/v1/me")).body).toMatchObject({ idKind: "nin", shieldKobo: 50_000_00 });
    expect((await call(ama, "PUT", "/v1/me", { shieldKobo: 3000_00 })).status).toBe(400); // above Ghana's highest
  });

  it("sees Ghana's regions and minimum pay, and can't go below it", async () => {
    expect((await call(null, "GET", "/v1/locations?country=GH")).body).toHaveLength(16);
    expect((await call(null, "GET", "/v1/locations")).body).toHaveLength(37);
    expect((await call(null, "GET", "/v1/categories?country=GH")).body[0].rateFloorKobo).toBe(3_20);
    const low = await call(ama, "PUT", "/v1/me/skills/electrician", { rateKobo: 3_00, ...osu });
    expect(low.body.title).toBe("Rate can't be below GH₵3.20/h");
    expect((await call(ama, "PUT", "/v1/me/skills/electrician", { rateKobo: 25_00, ...osu })).status).toBe(200);
    expect((await call(kofi, "POST", "/v1/jobs", job({ rateKobo: 2_00 }))).body.title).toMatch(/GH₵3\.20\/h/);
    expect((await call(kofi, "POST", "/v1/jobs", job({ state: "Lagos", city: "Ikeja" }))).body.title).toMatch(/your own country/);
    // Staff can change it for Ghana; Nigeria's skills keep their own.
    const put = (v: number | null) => call(admin, "PUT", "/v1/admin/settings", { country: "GH", changes: { "amounts.minHourly": v } });
    expect((await put(4)).status).toBe(200);
    expect(floorFor(0, "GH")).toBe(4_00);
    expect((await call(admin, "GET", "/v1/admin/settings?country=GH")).body.edit).toMatchObject({ values: { "amounts.minHourly": 4 }, defaults: { "amounts.minHourly": 3.2 } });
    await put(null);
    expect(floorFor(0, "GH")).toBe(3_20);
    expect((await call(admin, "PUT", "/v1/admin/settings", { country: "NG", changes: { "amounts.minHourly": 4 } })).status).toBe(400);
    expect((await call(admin, "PUT", "/v1/admin/settings", { country: "GH", changes: { "amounts.defaultShield": 5000 } })).body.title).toMatch(/default shield can't be above/);
  });
});

describe("a paid job in cedis", () => {
  it("holds, pays and takes its fee in cedis, apart from naira", async () => {
    // Some naira first, to prove the two never mix.
    await call(ngozi, "POST", "/v1/wallet/dev-fund", { amountKobo: 9_000_00 });
    const d = await call(kofi, "POST", "/v1/wallet/deposits", { amountKobo: 200_00 });
    expect((await call(kofi, "POST", `/v1/wallet/deposits/${d.body.reference}/verify`)).body).toMatchObject({ creditedKobo: 200_00 });
    expect((await call(kofi, "POST", "/v1/wallet/deposits", { amountKobo: 50 })).body.title ?? "").toMatch(/GH₵1/);
    expect((await wallet(kofi)).payIn).toBeNull(); // no pay-in accounts in Ghana yet

    const id = (await call(kofi, "POST", "/v1/jobs", job())).body.id;
    const f = await call(kofi, "POST", `/v1/jobs/${id}/fund`);
    expect([f.status, f.body.workersAlerted]).toEqual([200, 1]);
    const alert = await db.one(`SELECT body FROM notifications WHERE user_id=$1 AND kind='job_alert'`, [ama.id]);
    expect(alert!.body).toContain("GH₵25/h");
    expect((await call(ama, "GET", `/v1/feed?lat=${osu.lat}&lng=${osu.lng}`)).body[0]).toMatchObject({ id, country: "GH" });

    const o = (await call(ama, "POST", `/v1/jobs/${id}/offers`, {})).body;
    const acc = await call(kofi, "POST", `/v1/offers/${o.id}/respond`, { action: "accept" });
    expect(acc.status).toBe(200);
    const sh = await db.one(`SELECT s.id FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE e.job_id=$1`, [id]);
    await db.query(`UPDATE shifts SET status='awaiting_approval', billable_minutes=240, clock_in_at=now(), clock_out_at=now() WHERE id=$1`, [sh!.id]);
    expect((await call(kofi, "POST", `/v1/shifts/${sh!.id}/approve`)).status).toBe(200);

    expect((await wallet(ama)).availableKobo).toBe(95_00); // GH₵100 less 5%
    expect((await wallet(kofi)).availableKobo).toBe(90_00); // 200 − 100 − 10%
    const acct = async (owner: string) => Number((await db.one(`SELECT balance_kobo, currency FROM ledger_accounts WHERE owner_id=$1 AND kind='fee_revenue'`, [owner]))?.balance_kobo ?? 0);
    expect([Math.abs(await acct("hourpay:GHS")), Math.abs(await acct("hourpay"))]).toEqual([15_00, 0]);
    const paid = await db.one(`SELECT title FROM notifications WHERE user_id=$1 AND ref LIKE 'paid:%'`, [ama.id]);
    expect(paid!.title).toBe("GH₵95 is in your wallet");
    // Every entry is in one currency.
    expect(await db.query(`SELECT p.entry_id FROM postings p JOIN ledger_accounts a ON a.id=p.account_id GROUP BY p.entry_id HAVING count(DISTINCT a.currency) > 1`)).toEqual([]);
    expect(await verifyBalances(db)).toEqual([]);
  });

  it("refuses an entry that mixes naira and cedis, or doesn't say which", async () => {
    await expect(db.tx((q) => post(q, { kind: "x", idempotencyKey: "mix-1", lines: [{ account: userAvail(kofi.id), amountKobo: -1_00 }, { account: userAvail(ngozi.id), amountKobo: 1_00 }] }))).rejects.toThrow(/mixes GHS and NGN/);
    await expect(db.tx((q) => post(q, { kind: "x", idempotencyKey: "mix-2", lines: [{ account: platform("payout_in_transit"), amountKobo: -1 }, { account: platform("psp_clearing"), amountKobo: 1 }] }))).rejects.toThrow(/needs a country/);
    expect(await balance(db, "user", ngozi.id, "available")).toBe(9_000_00);
  });

  it("keeps cash jobs to Ghana's limits", async () => {
    expect((await call(kofi, "POST", "/v1/jobs", job({ paymentMethod: "cash", rateKobo: 150_00 }))).body.title).toMatch(/up to GH₵500 per worker/);
    expect((await call(kofi, "POST", "/v1/jobs", job({ paymentMethod: "cash", rateKobo: 100_00 }))).status).toBe(200);
  });
});

describe("withdrawing in Ghana", () => {
  it("pays to mobile money or a bank, and only in your own name", async () => {
    const list = (await call(ama, "GET", "/v1/wallet/banks")).body;
    expect(list.filter((b: any) => b.type === "mobile_money").map((b: any) => b.code).sort()).toEqual(["ATL", "MTN", "VOD"]);
    expect(list[0].type).toBe("mobile_money"); // most people there use it, so it comes first
    expect((await call(ngozi, "GET", "/v1/wallet/banks")).body.some((b: any) => b.code === "MTN")).toBe(false);
    await face(ama, "withdrawal");
    const out = (b: object) => call(ama, "POST", "/v1/wallet/withdrawals", { amountKobo: 20_00, bankCode: "MTN", accountNo: "024 999 8888", accountName: "Ama Mensah", ...b }, { "idempotency-key": `gh-wd-${Math.random()}` });
    expect((await out({ amountKobo: 2_00 })).body.title).toBe("Withdraw at least GH₵5");
    expect((await out({ accountNo: "12345" })).body.title).toMatch(/mobile money number/);
    SandboxProvider.names.set("0249998888", "Yaw Owusu");
    expect((await out({ accountName: "Yaw Owusu" })).body.title).toMatch(/your own verified name/);
    SandboxProvider.names.set("0249998888", "AMA MENSAH");
    const ok = await out({});
    expect(ok.status).toBe(200);
    const w = await db.one(`SELECT * FROM withdrawals WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [ama.id]);
    expect(w).toMatchObject({ country: "GH", method: "mobile_money", account_no: "0249998888", bank_name: "MTN MoMo" });
    expect((await wallet(ama)).availableKobo).toBe(75_00);
    expect((await out({ bankCode: "040100", accountNo: "1011130000123" })).status).toBe(200);
    expect(await verifyBalances(db)).toEqual([]);
  });

  it("asks Paystack in cedis, with Ghana's own key, and settles by its own webhook", async () => {
    config.payments.paystackSecretGh = "sk_test_ghana";
    resetProviders();
    const calls: { path: string; body: any; auth: string }[] = [];
    setPaymentFetch((async (input: any, init?: any) => {
      const u = new URL(String(input)), body = init?.body ? JSON.parse(init.body) : null;
      calls.push({ path: u.pathname + u.search, body, auth: init?.headers?.Authorization ?? new Headers(init?.headers).get("authorization") });
      const data: any = u.pathname === "/bank" ? (u.search.includes("mobile_money") ? [{ code: "MTN", name: "MTN", type: "mobile_money", active: true }] : [{ code: "040100", name: "GCB Bank Limited", active: true, type: "ghipss" }, { code: "030100", name: "Absa Bank Ghana Ltd", active: true, type: "ghipss" }])
        : u.pathname === "/bank/resolve" ? { account_name: "AMA MENSAH", account_number: "0249998888" } : u.pathname === "/transferrecipient" ? { recipient_code: "RCP_1" }
        : u.pathname === "/transfer" ? { status: "pending", transfer_code: "TRF_1", reference: body.reference } : u.pathname.startsWith("/transfer/verify") ? { status: "success" }
        : u.pathname === "/transaction/initialize" ? { authorization_url: "https://checkout.paystack.com/x", reference: body.reference } : {};
      return new Response(JSON.stringify({ status: true, data }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch);
    const p = providers("GH")[0];
    expect((await p.listBanks()).map((b) => b.name)).toEqual(["MTN", "GCB Bank Limited"]); // not banks it can't pay
    expect(p.createPayInAccount).toBeUndefined();
    await call(kofi, "POST", "/v1/wallet/deposits", { amountKobo: 30_00 });
    expect(calls.find((c) => c.path === "/transaction/initialize")).toMatchObject({ body: { currency: "GHS", amount: 30_00 }, auth: "Bearer sk_test_ghana" });
    expect(providers("NG")[0].name).toBe("sandbox"); // Ghana's key never serves Nigeria

    await db.query(`UPDATE payout_accounts SET verified_at=now() WHERE user_id=$1`, [ama.id]);
    const w = await call(ama, "POST", "/v1/wallet/withdrawals", { amountKobo: 10_00, bankCode: "MTN", accountNo: "0249998888" }, { "idempotency-key": "gh-wd-paystack" });
    expect(w.status).toBe(200);
    expect(calls.find((c) => c.path === "/transferrecipient")!.body).toMatchObject({ type: "mobile_money", currency: "GHS", bank_code: "MTN", account_number: "0249998888" });
    expect(calls.find((c) => c.path === "/transfer")!.body).toMatchObject({ currency: "GHS", amount: 10_00 });

    const row = await db.one(`SELECT id, reference, status FROM withdrawals WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [ama.id]);
    const raw = JSON.stringify({ event: "transfer.success", data: { reference: row!.reference } });
    const hook = (path: string, key: string) => app.inject({ method: "POST", url: path, payload: raw, headers: { "content-type": "application/json", "x-paystack-signature": createHmac("sha512", key).update(raw).digest("hex") } });
    expect((await hook("/v1/webhooks/paystack/gh", "sk_test_other")).statusCode).toBe(401);
    expect((await hook("/v1/webhooks/paystack/gh", "sk_test_ghana")).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect((await db.one(`SELECT status FROM withdrawals WHERE id=$1`, [row!.id]))!.status).toBe("settled");
    expect(Number((await db.one(`SELECT sum(balance_kobo)::bigint AS k FROM ledger_accounts WHERE currency='GHS'`))!.k)).toBe(0);
    expect(await verifyBalances(db)).toEqual([]);
  });
});

describe("one country for good, and staff totals", () => {
  it("locks the country once the wallet is used, and stays closed on a live server without its accounts", async () => {
    const s = await signUp("0245556666", "gh-new-device", "GH");
    await call(s, "POST", "/v1/wallet/dev-fund", { amountKobo: 5_00 });
    expect((await call(s, "PUT", "/v1/me/country", { country: "NG" })).body.code).toBe("country_locked");
    const prod = config.isProd;
    (config as any).isProd = true;
    try { expect(missingFor("GH").join()).toMatch(/PAYSTACK_SECRET_KEY_GH.*Ghana Card/); expect(missingFor("NG")).toEqual([]); } finally { (config as any).isProd = prod; }
  });

  it("never adds naira and cedis together", async () => {
    const get = async (u: string) => (await call(admin, "GET", u)).body;
    const [gh, ng] = [await get("/v1/admin/finance?country=GH"), await get("/v1/admin/finance")];
    expect(gh).toMatchObject({ moneyCountry: "GH", currency: "GHS", ledgerHealthy: true });
    expect(Math.abs(gh.balances.feeRevenue)).toBe(15_00);
    expect(ng).toMatchObject({ moneyCountry: "NG", balances: { userWallets: 9_000_00, feeRevenue: 0 } });
    expect(ng.others[0]).toMatchObject({ currency: "GHS", country: "GH" });
    expect((await get("/v1/admin/overview?country=GH"))).toMatchObject({ moneyCountry: "GH", revenueKobo: { fee_revenue: 15_00 } });
    expect((await get("/v1/admin/overview")).revenueKobo.fee_revenue).toBe(0);
    expect((await get("/v1/admin/countries")).find((c: any) => c.code === "GH").setup).toMatchObject({ currency: "GHS", id: "Ghana Card", regions: 16, amounts: { minHourlyKobo: 3_20 } });
    expect((await get("/v1/admin/locations?country=GH&period=all")).rows.find((r: any) => r.key === "Greater Accra")).toMatchObject({ paidKobo: 100_00 });
  });
});

describe("Dojah's Ghana Card calls", () => {
  it("looks the card up and matches the selfie to its photo", async () => {
    const was = { ...config.kyc }, seen: { url: string; body: any }[] = [];
    Object.assign(config.kyc, { provider: "dojah" });
    setIdentityFetch((async (u: any, init?: any) => {
      seen.push({ url: String(u), body: init?.body ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({ entity: { first_name: "AMA", last_name: "MENSAH", selfie_verification: { confidence_value: 97.2, match: true } } }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch);
    try {
      expect((await matchSelfie("GHA-123456789-0", FRAME)).match).toBe(true);
      expect(seen[0].url).toContain("/api/v1/gh/kyc/card/facial");
      expect(seen[0].body.id).toBe("GHA-123456789-0");
    } finally { setIdentityFetch(null); Object.assign(config.kyc, was); }
  });
});
