import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { verifyBalances } from "../src/modules/ledger.js";
import { resetProviders, setPaymentFetch } from "../src/modules/payments/providers.js";
import { reconcilePayments } from "../src/modules/payments/routes.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };

async function call(s: S | null, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {}), ...headers } });
  if (res.statusCode >= 500 && res.statusCode !== 502) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function face(s: S, action: string) {
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
  return (await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME })).body;
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  await face(s, "onboarding");
  await givePin(db, s.id);
  return s;
}
const wallet = async (s: S) => (await call(s, "GET", "/v1/wallet")).body.availableKobo as number;
const webhook = (name: string, body: object, headers: Record<string, string>) =>
  app.inject({ method: "POST", url: `/v1/webhooks/${name}`, payload: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });

/** A stand-in for the provider's API: answers by URL, records every call. */
type Route = (url: URL, body: any) => { status?: number; json: unknown } | undefined;
let calls: { url: string; body: any }[] = [];
function stub(route: Route) {
  calls = [];
  setPaymentFetch((async (input: any, init?: any) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url: url.pathname + url.search, body });
    const r = route(url, body) ?? { status: 404, json: { status: false, message: "Not stubbed" } };
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
}
function useKeys(k: Partial<typeof config.payments>) {
  Object.assign(config.payments, { paystackSecret: "", flutterwaveSecret: "", flutterwaveWebhookHash: "", payoutProvider: "" }, k);
  resetProviders();
}

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterEach(() => { setPaymentFetch(null); useKeys({}); });
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("sandbox (no keys): add money, wallet first", () => {
  let u: S;
  it("adds money through the sandbox checkout and credits it exactly once", async () => {
    u = await onboard("08061110001", "pay-sbx-device", "Ada Obi");
    const d = await call(u, "POST", "/v1/wallet/deposits", { amountKobo: 7_500_00, returnTo: "/grow?tab=vetted" });
    expect(d.body.provider).toBe("sandbox");
    expect(d.body.checkoutUrl).toContain(`/wallet/added?reference=${d.body.reference}`);
    const v1 = await call(u, "POST", `/v1/wallet/deposits/${d.body.reference}/verify`);
    expect(v1.body).toMatchObject({ status: "success", creditedKobo: 7_500_00, returnTo: "/grow?tab=vetted", availableKobo: 7_500_00 });
    await call(u, "POST", `/v1/wallet/deposits/${d.body.reference}/verify`);
    expect(await wallet(u)).toBe(7_500_00);
    // Another user can't look at it, and return paths can't leave the app.
    const other = await onboard("08061110002", "pay-sbx-device-2", "Bayo Ade");
    expect((await call(other, "POST", `/v1/wallet/deposits/${d.body.reference}/verify`)).status).toBe(403);
    const evil = await call(u, "POST", "/v1/wallet/deposits", { amountKobo: 1_000_00, returnTo: "//evil.example" });
    expect((await call(u, "POST", `/v1/wallet/deposits/${evil.body.reference}/verify`)).body.returnTo).toBe("/wallet");
  });

  it("a payment from the wallet needs no face check; when the wallet is short it says by how much", async () => {
    for (const c of ["painter", "plumber"]) await call(u, "PUT", `/v1/me/skills/${c}`, { rateKobo: 300000, lat: 6.45, lng: 3.47 });
    await db.query(`UPDATE liveness_checks SET decided_at = now() - interval '40 days' WHERE user_id=$1`, [u.id]); // no recent check at all
    expect(await wallet(u)).toBe(8_500_00);
    const paid = await call(u, "POST", "/v1/assessments", { category: "painter" }, { "idempotency-key": "pay-sbx-assess-1" });
    expect([paid.status, paid.body.status]).toEqual([200, "paid"]); // ₦5,000 from the wallet, no face check
    const short = await call(u, "POST", "/v1/assessments", { category: "plumber" }, { "idempotency-key": "pay-sbx-assess-2" });
    expect([short.status, short.body.code, short.body.shortByKobo]).toEqual([409, "insufficient_funds", 2_500_00]); // ₦6,000 fee, ₦3,500 left
    // Add the difference by transfer, then the same payment goes through.
    const d = await call(u, "POST", "/v1/wallet/deposits", { amountKobo: 2_500_00, returnTo: "/grow" });
    await call(u, "POST", `/v1/wallet/deposits/${d.body.reference}/verify`);
    expect((await call(u, "POST", "/v1/assessments", { category: "plumber" }, { "idempotency-key": "pay-sbx-assess-2" })).body.status).toBe("paid");
    expect(await wallet(u)).toBe(0);
  });
});

describe("Paystack (stubbed API)", () => {
  const SECRET = "sk_test_stubbed";
  const sign = (raw: string) => createHmac("sha512", SECRET).update(raw).digest("hex");
  let u: S;

  it("deposit: checkout link from Paystack; credited for the amount Paystack confirms, by return page or webhook, once", async () => {
    useKeys({ paystackSecret: SECRET });
    u = await onboard("08061110003", "pay-ps-device", "Chika Nwosu");
    let paid: Record<string, number> = {};
    stub((url, body) => {
      if (url.pathname === "/transaction/initialize") return { json: { status: true, data: { authorization_url: `https://checkout.paystack.com/${body.reference}`, access_code: "ac_1", reference: body.reference } } };
      if (url.pathname.startsWith("/transaction/verify/")) {
        const ref = decodeURIComponent(url.pathname.split("/").pop()!);
        return { json: { status: true, data: paid[ref] ? { status: "success", amount: paid[ref], currency: "NGN", id: 99, channel: "bank_transfer" } : { status: "ongoing", amount: 0, currency: "NGN" } } };
      }
    });
    const d = await call(u, "POST", "/v1/wallet/deposits", { amountKobo: 20_000_00 });
    expect(d.body).toMatchObject({ provider: "paystack", checkoutUrl: `https://checkout.paystack.com/${d.body.reference}` });
    expect(calls[0].body).toMatchObject({ amount: 20_000_00, currency: "NGN", reference: d.body.reference, callback_url: "http://localhost:5173/wallet/added" });
    expect(calls[0].body.email).not.toContain("0806"); // never the phone number

    // Not paid yet: stays pending, nothing credited.
    expect((await call(u, "POST", `/v1/wallet/deposits/${d.body.reference}/verify`)).body.status).toBe("pending");
    expect(await wallet(u)).toBe(0);

    // Paid (Paystack confirms ₦20,000): the webhook must be signed by our secret.
    paid[d.body.reference] = 20_000_00;
    const raw = JSON.stringify({ event: "charge.success", data: { reference: d.body.reference, amount: 20_000_00 } });
    expect((await webhook("paystack", JSON.parse(raw), { "x-paystack-signature": "bad" })).statusCode).toBe(401);
    expect(await wallet(u)).toBe(0);
    expect((await webhook("paystack", JSON.parse(raw), { "x-paystack-signature": sign(raw) })).statusCode).toBe(200);
    expect(await wallet(u)).toBe(20_000_00);
    // Replayed webhook and the return page afterwards: no second credit.
    await webhook("paystack", JSON.parse(raw), { "x-paystack-signature": sign(raw) });
    await call(u, "POST", `/v1/wallet/deposits/${d.body.reference}/verify`);
    expect(await wallet(u)).toBe(20_000_00);

    // A deposit nobody came back for is picked up by the sweep.
    const d2 = await call(u, "POST", "/v1/wallet/deposits", { amountKobo: 1_000_00 });
    paid[d2.body.reference] = 1_000_00;
    await db.query(`UPDATE deposits SET created_at = now() - interval '5 minutes' WHERE reference=$1`, [d2.body.reference]);
    await reconcilePayments(db);
    expect(await wallet(u)).toBe(21_000_00);
    paid = {};
  });

  it("withdrawal: the bank's account name must match; Paystack transfer is settled or reversed by its webhook", async () => {
    let accountName = "Someone Else";
    let transferStatus = "pending";
    stub((url, body) => {
      if (url.pathname === "/bank") return { json: { status: true, data: [{ name: "Guaranty Trust Bank", code: "058", active: true }, { name: "Access Bank", code: "044", active: true }] } };
      if (url.pathname === "/bank/resolve") return { json: { status: true, data: { account_name: accountName, account_number: url.searchParams.get("account_number") } } };
      if (url.pathname === "/transferrecipient") return { json: { status: true, data: { recipient_code: "RCP_1" } } };
      if (url.pathname === "/transfer") return { json: { status: true, data: { status: transferStatus, transfer_code: "TRF_1", reference: body.reference } } };
    });
    useKeys({ paystackSecret: SECRET });
    expect((await call(u, "GET", "/v1/wallet/banks")).body.map((b: any) => b.code)).toEqual(["044", "058"]);
    const look = await call(u, "POST", "/v1/wallet/resolve-account", { bankCode: "058", accountNo: "0123456789" });
    expect(look.body).toEqual({ accountName: "Someone Else", matchesYou: false });

    const body = { amountKobo: 5_000_00, bankCode: "058", accountNo: "0123456789" };
    const wrong = await call(u, "POST", "/v1/wallet/withdrawals", body, { "idempotency-key": "pay-ps-wd-0001" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.title).toMatch(/Someone Else/);

    accountName = "NWOSU CHIKA";
    await face(u, "withdrawal"); // first withdrawal: fresh face check (money leaving Hourpay)
    const w = await call(u, "POST", "/v1/wallet/withdrawals", body, { "idempotency-key": "pay-ps-wd-0002" });
    expect(w.body).toMatchObject({ status: "processing", amountKobo: 5_000_00, bankName: "Guaranty Trust Bank", accountName: "NWOSU CHIKA", provider: "paystack" });
    const sent = calls.find((c) => c.url === "/transfer")!.body;
    expect(sent).toMatchObject({ amount: 5_000_00, recipient: "RCP_1", currency: "NGN", source: "balance" });
    expect(sent.reference).toMatch(/^hpwd-[0-9a-f]{32}$/);
    expect(await wallet(u)).toBe(16_000_00);
    expect((await call(u, "GET", "/v1/wallet")).body).toMatchObject({ withdrawingKobo: 5_000_00, payoutAccount: { bankCode: "058", accountNo: "0123456789" } });

    // The bank bounced it: the money comes back.
    const raw = JSON.stringify({ event: "transfer.failed", data: { reference: sent.reference, reason: "Account closed" } });
    await webhook("paystack", JSON.parse(raw), { "x-paystack-signature": sign(raw) });
    expect(await wallet(u)).toBe(21_000_00);
    expect((await call(u, "GET", "/v1/wallet/withdrawals")).body[0]).toMatchObject({ status: "failed", failureReason: "Account closed" });

    // A transfer Paystack completes at once is settled straight away.
    transferStatus = "success";
    const w2 = await call(u, "POST", "/v1/wallet/withdrawals", { ...body, amountKobo: 1_000_00 }, { "idempotency-key": "pay-ps-wd-0003" });
    expect(w2.body.status).toBe("settled");
    expect(await wallet(u)).toBe(20_000_00);

    // Paystack refuses outright (e.g. low balance): nothing left, so the money is back at once.
    stub((url) => url.pathname === "/transfer" ? { status: 400, json: { status: false, message: "Your balance is not enough to fulfil this request" } }
      : url.pathname === "/bank" ? { json: { status: true, data: [{ name: "Guaranty Trust Bank", code: "058" }] } }
      : url.pathname === "/bank/resolve" ? { json: { status: true, data: { account_name: "NWOSU CHIKA" } } }
      : url.pathname === "/transferrecipient" ? { json: { status: true, data: { recipient_code: "RCP_1" } } } : undefined);
    const w3 = await call(u, "POST", "/v1/wallet/withdrawals", { ...body, amountKobo: 2_000_00 }, { "idempotency-key": "pay-ps-wd-0004" });
    expect(w3.status).toBe(502);
    expect(w3.body.title).toMatch(/back in your wallet/);
    expect(await wallet(u)).toBe(20_000_00);
    expect(await verifyBalances(db)).toEqual([]);
  });
});

describe("Flutterwave (stubbed API)", () => {
  it("deposit: amounts in naira; webhook must carry our secret hash; verified before crediting", async () => {
    useKeys({ flutterwaveSecret: "FLWSECK_TEST-stub", flutterwaveWebhookHash: "our-secret-hash" });
    const u = await onboard("08061110004", "pay-flw-device", "Dayo Bello");
    let paidNaira = 0;
    stub((url, body) => {
      if (url.pathname === "/v3/payments") return { json: { status: "success", data: { link: `https://checkout.flutterwave.com/pay/${body.tx_ref}` } } };
      if (url.pathname === "/v3/transactions/verify_by_reference") return { json: { status: "success", data: paidNaira ? { status: "successful", amount: paidNaira, currency: "NGN", id: 7, payment_type: "bank_transfer" } : { status: "pending", amount: 0, currency: "NGN" } } };
    });
    const d = await call(u, "POST", "/v1/wallet/deposits", { amountKobo: 12_500_00 });
    expect(d.body.provider).toBe("flutterwave");
    expect(calls[0].body).toMatchObject({ tx_ref: d.body.reference, amount: 12_500, currency: "NGN", payment_options: "banktransfer,ussd,card" });

    const ev = { event: "charge.completed", data: { tx_ref: d.body.reference, status: "successful", amount: 12_500 } };
    expect((await webhook("flutterwave", ev, { "verif-hash": "wrong" })).statusCode).toBe(401);
    // Signed, but Flutterwave's own API doesn't confirm it yet: nothing credited.
    await webhook("flutterwave", ev, { "verif-hash": "our-secret-hash" });
    expect(await wallet(u)).toBe(0);
    paidNaira = 12_500;
    await webhook("flutterwave", ev, { "verif-hash": "our-secret-hash" });
    expect(await wallet(u)).toBe(12_500_00);
    expect((await call(u, "GET", "/v1/wallet")).body.entries[0]).toMatchObject({ kind: "funding", memo: "Bank transfer via Flutterwave", amountKobo: 12_500_00 });
  });

  it("with both set up, the user can pick; payouts use PAYOUT_PROVIDER", async () => {
    useKeys({ paystackSecret: "sk_test_x", flutterwaveSecret: "FLWSECK_TEST-x", flutterwaveWebhookHash: "h", payoutProvider: "flutterwave" });
    const u = await onboard("08061110005", "pay-both-device", "Ngozi Eze");
    const o = await call(u, "GET", "/v1/payments/options");
    expect(o.body).toEqual({ providers: [{ name: "paystack", label: "Paystack" }, { name: "flutterwave", label: "Flutterwave" }], sandbox: false, payout: "flutterwave" });
  });
});

describe("wallet activity: search, filters, date range", () => {
  it("filters by text, receipt number, direction, type and Lagos dates, and pages without skipping", async () => {
    const u = await onboard("08061110099", "act-device", "Tolu Bakare");
    const add = async (k: number) => {
      const d = await call(u, "POST", "/v1/wallet/deposits", { amountKobo: k });
      await call(u, "POST", `/v1/wallet/deposits/${d.body.reference}/verify`);
    };
    for (let i = 0; i < 33; i++) await add(1_000_00 + i * 100);
    const w = await call(u, "POST", "/v1/wallet/withdrawals", { amountKobo: 2_000_00, bankCode: "058", accountNo: "0123456789" }, { "idempotency-key": "act-wd-1" });
    if (w.status === 428 || w.status === 403) { await face(u, "withdrawal"); await call(u, "POST", "/v1/wallet/withdrawals", { amountKobo: 2_000_00, bankCode: "058", accountNo: "0123456789" }, { "idempotency-key": "act-wd-1" }); }
    const get = async (qs: string) => (await call(u, "GET", `/v1/wallet/activity?${qs}`)).body;

    const p1 = await get("");
    expect(p1.entries).toHaveLength(30);
    expect(p1.next).toBeTruthy();
    const p2 = await get(`before=${encodeURIComponent(p1.next)}`);
    const all = [...p1.entries, ...p2.entries];
    expect(new Set(all.map((e: any) => e.id)).size).toBe(34); // 33 top-ups + 1 withdrawal, none lost to shared timestamps
    expect(p2.next).toBeNull();

    expect((await get("dir=out")).entries.map((e: any) => e.kind)).toEqual(["withdrawal"]);
    expect((await get("dir=in")).entries.every((e: any) => e.amountKobo > 0)).toBe(true);
    expect((await get("kinds=withdrawal,payout_reversed")).entries).toHaveLength(1);
    expect((await get("q=withdrawal&qKinds=withdrawal")).entries).toHaveLength(1); // matched by label
    expect((await get("q=sandbox")).entries.length).toBeGreaterThan(0); // memo "… via Sandbox"
    const ref = p1.entries[3].ref as string;
    expect((await get(`q=${ref}`)).entries.map((e: any) => e.id)).toEqual([p1.entries[3].id]);
    expect((await get("q=100%25")).entries).toHaveLength(0); // % is literal, not a wildcard

    const today = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() + 3_600_000 - 86_400_000).toISOString().slice(0, 10);
    expect((await get(`from=${today}&to=${today}&dir=out`)).entries).toHaveLength(1);
    expect((await get(`to=${yesterday}`)).entries).toHaveLength(0);
    expect((await call(u, "GET", "/v1/wallet/activity?from=yesterday")).status).toBe(400);
    expect((await call(u, "GET", "/v1/wallet/activity?kinds=x%27%3Bdrop")).status).toBe(200); // bad kinds are dropped
  });
});
