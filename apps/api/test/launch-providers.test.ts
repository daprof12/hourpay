import { givePin, TEST_PIN } from "./pin-helper.js";
import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { outbox, sendSms, setSmsFetch } from "../src/modules/messaging.js";
import { setIdentityFetch, openNin } from "../src/modules/identity.js";
import { DojahProvider } from "../src/modules/liveness/providers.js";
import { resetProviders, SandboxProvider, setPaymentFetch } from "../src/modules/payments/providers.js";
import { setReadinessFetch } from "../src/modules/readiness-tests.js";
import { pageSafetyOnCall } from "../src/modules/safety-oncall.js";

// Real providers, with every network call answered by a stand-in. Nothing leaves the machine.
let db: Db;
let app: FastifyInstance;
let dojahApp: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };

async function call(s: S | null, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}, on = app) {
  const res = await on.inject({ method: method as any, url, payload: payload as any, headers: { ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {}), ...headers } });
  if (res.statusCode >= 500 && res.statusCode !== 503) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function signIn(phone: string, device: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  return { token: b.accessToken, device, id: b.userId };
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const s = await signIn(phone, device);
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/capture", { checkId: sess.body.checkId, image: FRAME });
  await givePin(db, s.id);
  return s;
}
/** Answers fetch calls by URL; records them. */
function stubFetch(route: (url: URL, init: any) => { status?: number; json: unknown } | undefined, calls: { url: string; body: any; headers: any }[]) {
  return (async (input: any, init?: any) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" ? (init.body.startsWith("{") ? JSON.parse(init.body) : init.body) : init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : null;
    calls.push({ url: url.origin + url.pathname + url.search, body, headers: init?.headers ?? {} });
    const r = route(url, init) ?? { status: 404, json: { message: "Not stubbed" } };
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const ENV_KEYS = ["TERMII_API_KEY", "TERMII_BASE_URL", "TERMII_SENDER_ID", "AT_SMS_API_KEY", "AT_USERNAME", "VOICE_PROVIDER_KEY", "VOICE_USERNAME"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  dojahApp = await buildApp(db, { livenessProvider: new DojahProvider() });
});
afterEach(() => {
  setSmsFetch(null); setIdentityFetch(null); setPaymentFetch(null);
  for (const k of ENV_KEYS) savedEnv[k] === undefined ? delete process.env[k] : (process.env[k] = savedEnv[k]);
  config.kyc.provider = "mock";
  Object.assign(config.payments, { paystackSecret: "", flutterwaveSecret: "", flutterwaveWebhookHash: "", payoutProvider: "" });
  resetProviders();
});
afterAll(async () => {
  await dojahApp.close();
  await app.close();
  await db.close();
});

describe("SMS", () => {
  it("logs in dev with no provider, sends through Termii, and falls back to Africa's Talking when Termii fails", async () => {
    expect(await sendSms("+2348031112222", "hello")).toBe("logged");

    Object.assign(process.env, { TERMII_API_KEY: "tk", TERMII_BASE_URL: "https://termii.test/", TERMII_SENDER_ID: "Hourpay", AT_SMS_API_KEY: "ak", AT_USERNAME: "hourpay" });
    const calls: any[] = [];
    let termiiUp = true;
    setSmsFetch(stubFetch((u) => {
      if (u.host === "termii.test") return termiiUp ? { json: { code: "ok", message_id: "t1", message: "Successfully Sent" } } : { status: 400, json: { message: "Insufficient balance" } };
      if (u.host === "api.africastalking.com") return { status: 201, json: { SMSMessageData: { Recipients: [{ status: "Success", messageId: "a1" }] } } };
      return undefined;
    }, calls));

    expect(await sendSms("+2348031112222", "Your code is 123456")).toBe("sent");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://termii.test/api/sms/send");
    expect(calls[0].body).toMatchObject({ api_key: "tk", to: "2348031112222", from: "Hourpay", sms: "Your code is 123456", type: "plain", channel: "dnd" });

    termiiUp = false;
    expect(await sendSms("+2348031112222", "Your code is 654321")).toBe("sent");
    expect(calls.map((c) => new URL(c.url).host)).toEqual(["termii.test", "termii.test", "api.africastalking.com"]);
    expect(calls[2].headers).toMatchObject({ apiKey: "ak" });
    expect(calls[2].body).toMatchObject({ username: "hourpay", to: "+2348031112222", message: "Your code is 654321" });

    // Both down: the caller hears "failed", never "sent".
    setSmsFetch(stubFetch(() => ({ status: 500, json: {} }), []));
    expect(await sendSms("+2348031112222", "x")).toBe("failed");
  });
});

describe("Identity through Dojah", () => {
  it("checks the NIN and its name, stores the NIN encrypted, and matches the face to the NIN photo", async () => {
    config.kyc.provider = "dojah";
    const calls: any[] = [];
    let confidence = 96;
    setIdentityFetch(stubFetch((u, init) => {
      if (u.pathname === "/api/v1/kyc/nin") {
        return u.searchParams.get("nin") === "70123456789"
          ? { json: { entity: { first_name: "CHIOMA", middle_name: "ADA", last_name: "EZE", date_of_birth: "1994-03-02" } } }
          : { status: 404, json: { error: "not found" } };
      }
      if (u.pathname === "/api/v1/kyc/nin/verify" && init.method === "POST") {
        return { json: { entity: { selfie_verification: { confidence_value: confidence, match: confidence >= 85 } } } };
      }
      return undefined;
    }, calls));

    const s = await signIn("08062220001", "id-device-1");
    expect((await call(s, "POST", "/v1/kyc/nin", { nin: "11111111111", fullName: "Chioma Eze" })).body.title).toMatch(/couldn't find that NIN/);
    expect((await call(s, "POST", "/v1/kyc/nin", { nin: "70123456789", fullName: "Tunde Bakare" })).body.title).toMatch(/doesn't match the name on this NIN/);
    expect((await call(s, "POST", "/v1/kyc/nin", { nin: "70123456789", fullName: "chioma eze" })).status).toBe(200);
    expect(calls[0].headers).toMatchObject({ AppId: config.kyc.dojahAppId, Authorization: config.kyc.dojahSecret });

    const u = await db.one(`SELECT name, nin_verified, nin_last4, nin_enc, nin_provider FROM users WHERE id=$1`, [s.id]);
    expect(u).toMatchObject({ name: "Chioma Ada Eze", nin_verified: true, nin_last4: "6789", nin_provider: "dojah" });
    expect(u.nin_enc).not.toContain("70123456789");
    expect(openNin(u.nin_enc)).toBe("70123456789");

    // Face check: Dojah matches the camera frame to the NIN photo.
    const low = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" }, {}, dojahApp);
    expect(low.body.sdk.captureUrl).toBe("/v1/liveness/capture");
    confidence = 40;
    expect((await call(s, "POST", "/v1/liveness/capture", { checkId: low.body.checkId, image: FRAME }, {}, dojahApp)).body).toMatchObject({ result: "fail", failReason: expect.stringMatching(/didn't match/) });
    confidence = 96;
    const ok = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" }, {}, dojahApp);
    expect((await call(s, "POST", "/v1/liveness/capture", { checkId: ok.body.checkId, image: FRAME, forceFail: true }, {}, dojahApp)).body.result).toBe("pass");
    const verify = calls.filter((c) => c.url.endsWith("/api/v1/kyc/nin/verify"));
    expect(verify.at(-1).body).toMatchObject({ nin: "70123456789", threshold: Math.round(config.liveness.matchThreshold * 100) });
    expect(verify.at(-1).body.selfie_image.startsWith("data:")).toBe(false);
    expect((await db.one(`SELECT kyc_level FROM users WHERE id=$1`, [s.id])).kyc_level).toBe(1);

    // The same NIN can't verify a second account.
    const twin = await signIn("08062220009", "id-device-2");
    expect((await call(twin, "POST", "/v1/kyc/nin", { nin: "70123456789", fullName: "Chioma Eze" })).body.code).toBe("nin_in_use");
  });
});

describe("Level 2 bank check", () => {
  it("takes the account name from the bank, not from what was typed", async () => {
    const s = await onboard("08062220002", "l2-device", "Emeka Obi");
    await db.query(`UPDATE users SET name='Emeka Obi' WHERE id=$1`, [s.id]);
    SandboxProvider.names.set("0011223344", "Grace Adebayo");
    const theirs = await call(s, "POST", "/v1/kyc/level2", { address: "4 Bode Thomas Street, Surulere, Lagos", bankCode: "058", accountNo: "0011223344", accountName: "Emeka Obi" });
    expect(theirs.body.title).toMatch(/doesn't match the name on your NIN/);
    expect((await call(s, "POST", "/v1/kyc/level2", { address: "4 Bode Thomas Street, Surulere, Lagos", bankCode: "nope", accountNo: "0011223344" })).body.title).toMatch(/Choose your bank/);
    SandboxProvider.names.set("0099887766", "OBI EMEKA JOHN");
    expect((await call(s, "POST", "/v1/kyc/level2", { address: "4 Bode Thomas Street, Surulere, Lagos", bankCode: "058", accountNo: "0099887766" })).body).toEqual({ level: 2 });
    expect((await db.one(`SELECT bank_name, bank_account_last4 FROM users WHERE id=$1`, [s.id]))).toEqual({ bank_name: "Guaranty Trust Bank", bank_account_last4: "7766" });
  });
});

describe("Pay-in accounts (Paystack)", () => {
  it("issues a dedicated account once, then credits a transfer into it exactly once", async () => {
    const u = await onboard("08062220003", "payin-device", "Kemi Lawal");
    Object.assign(config.payments, { paystackSecret: "sk_test_abc" });
    resetProviders();
    const calls: any[] = [];
    setPaymentFetch(stubFetch((url) => {
      if (url.pathname === "/customer") return { json: { status: true, data: { customer_code: "CUS_kemi" } } };
      if (url.pathname === "/dedicated_account") return { json: { status: true, data: { account_number: "9930000123", account_name: "Hourpay/Kemi Lawal", bank: { name: "Test Bank" } } } };
      if (url.pathname === "/transaction/verify/T_payin_1") return { json: { status: true, data: { status: "success", amount: 15_000_00, currency: "NGN", id: 777, channel: "dedicated_nuban" } } };
      return undefined;
    }, calls));

    const w1 = await call(u, "GET", "/v1/wallet");
    expect(w1.body.payIn).toEqual({ bankName: "Test Bank", accountNo: "9930000123", accountName: "Hourpay/Kemi Lawal", sandbox: false });
    expect(calls.find((c) => c.url.endsWith("/dedicated_account")).body).toMatchObject({ customer: "CUS_kemi", preferred_bank: "test-bank" });
    await call(u, "GET", "/v1/wallet");
    expect(calls.filter((c) => c.url.endsWith("/customer"))).toHaveLength(1); // kept, not re-issued

    const raw = JSON.stringify({ event: "charge.success", data: { reference: "T_payin_1", amount: 15_000_00, channel: "dedicated_nuban", customer: { customer_code: "CUS_kemi" } } });
    const sig = createHmac("sha512", "sk_test_abc").update(raw).digest("hex");
    const hook = () => app.inject({ method: "POST", url: "/v1/webhooks/paystack", payload: raw, headers: { "content-type": "application/json", "x-paystack-signature": sig } });
    expect((await hook()).statusCode).toBe(200);
    await hook(); // replayed
    expect((await call(u, "GET", "/v1/wallet")).body.availableKobo).toBe(15_000_00);
    expect((await call(u, "GET", "/v1/wallet/deposits")).body[0]).toMatchObject({ reference: "T_payin_1", status: "success", creditedKobo: 15_000_00 });
  });
});

describe("Safety on-call and launch readiness", () => {
  it("pages on-call for an SOS until someone handles it, and shows staff what's missing for launch", async () => {
    const admin = await onboard("08000000000", "oncall-admin", "Ops Lead");
    const w = await onboard("08062220004", "oncall-worker", "Musa Garba");
    await db.query(`INSERT INTO safety_events (user_id, kind, note) VALUES ($1,'sos','test')`, [w.id]);
    outbox.length = 0;
    await pageSafetyOnCall(db);
    const page = outbox.find((m) => m.channel === "sms" && m.to === config.adminPhones[0]);
    expect(page?.body).toMatch(/Hourpay SAFETY: SOS from Musa Garba/);
    expect(outbox.some((m) => m.channel === "whatsapp" || m.body.includes("SAFETY"))).toBe(true);

    outbox.length = 0;
    await pageSafetyOnCall(db); // too soon to page again
    expect(outbox.filter((m) => m.body.includes("SAFETY"))).toHaveLength(0);
    await db.query(`UPDATE safety_events SET paged_at = now() - interval '6 minutes' WHERE user_id=$1`, [w.id]);
    await pageSafetyOnCall(db);
    expect(outbox.find((m) => m.channel === "sms")?.body).toMatch(/STILL OPEN/);
    outbox.length = 0;
    await db.query(`UPDATE safety_events SET status='acknowledged', paged_at = now() - interval '6 minutes' WHERE user_id=$1`, [w.id]);
    await pageSafetyOnCall(db);
    expect(outbox.filter((m) => m.body.includes("SAFETY"))).toHaveLength(0);

    expect((await call(w, "GET", "/v1/admin/readiness")).status).toBe(403);
    const r = (await call(admin, "GET", "/v1/admin/readiness")).body;
    expect(r.ready).toBe(false);
    expect(r.checks.find((c: any) => c.key === "sms")).toMatchObject({ ok: false, required: true });
    expect(JSON.stringify(r)).not.toContain(config.jwtSecret);

    // Set up isn't enough: each provider is asked whether it accepts the key.
    const was = { wa: { ...config.whatsapp }, pay: { ...config.payments }, resend: process.env.RESEND_API_KEY, from: process.env.EMAIL_FROM };
    try {
      Object.assign(config.whatsapp, { token: "wa-expired-token", phoneNumberId: "123" });
      Object.assign(config.payments, { paystackSecret: "sk_test_abc", flutterwaveSecret: "" }); resetProviders();
      process.env.RESEND_API_KEY = "re_down"; process.env.EMAIL_FROM = "Hourpay <info@hourpay.live>";
      let asked: string[] = [], waOk = false;
      setReadinessFetch((async (u: any) => {
        const h = new URL(String(u)).host; asked.push(h);
        if (h === "graph.facebook.com") return waOk ? Response.json({ id: "123" }) : Response.json({ error: { message: "bad token wa-expired-token" } }, { status: 401 });
        if (h === "api.paystack.co") return Response.json({ status: true, data: [] });
        throw new Error("offline");
      }) as typeof fetch);
      const get = async (q = "") => { const x = (await call(admin, "GET", `/v1/admin/readiness${q}`)).body; return (k: string) => x.checks.find((c: any) => c.key === k); };
      let by = await get();
      expect(by("whatsapp")).toMatchObject({ ok: false, problem: expect.stringMatching(/expired/) });
      expect(JSON.stringify(by("whatsapp"))).not.toContain("wa-expired-token"); // a provider's reply can repeat the key
      expect(by("payments")).toMatchObject({ ok: true, note: expect.stringMatching(/test keys/) });
      expect(by("email")).toMatchObject({ ok: true, note: expect.stringMatching(/didn't answer/) }); // an outage isn't a bad key
      expect(by("ai")).toMatchObject({ ok: false }); expect(by("ai").problem).toBeUndefined(); // missing, not broken
      expect(asked.filter((h) => h === "api.paystack.co")).toHaveLength(1); // payments and pay-in share one question
      asked = [];
      await get(); expect(asked).toEqual([]); // remembered
      waOk = true; setReadinessFetch((async (u: any) => (String(u).includes("facebook") ? Response.json({ id: "1" }) : Response.json({}))) as typeof fetch);
      by = await get("?fresh=1");
      expect(by("whatsapp").ok).toBe(true);
    } finally {
      Object.assign(config.whatsapp, was.wa); Object.assign(config.payments, was.pay); resetProviders(); setReadinessFetch(null);
      for (const [k, v] of [["RESEND_API_KEY", was.resend], ["EMAIL_FROM", was.from]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }

    const legal = (await call(null, "GET", "/v1/public/legal")).body;
    expect(legal).toMatchObject({ reviewed: false, fees: { employerPct: 10, workerPct: 5 } });
  });
});
