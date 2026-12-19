import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { outbox, setSmsFetch, setWhatsAppFetch } from "../src/modules/messaging.js";
import { givePin } from "./pin-helper.js";

// Sign-in and PIN codes by SMS or WhatsApp. Every network call is answered by a stand-in; nothing leaves the machine.
let db: Db;
let app: FastifyInstance;
const DEVICE = "codes-device-01";
const ENV = ["TERMII_API_KEY", "TERMII_BASE_URL", "AT_SMS_API_KEY", "AT_USERNAME", "VOICE_PROVIDER_KEY", "VOICE_USERNAME"];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const wa = { ...config.whatsapp };
const echo = config.otpDevEcho;

const post = async (url: string, payload?: unknown, token?: string) => {
  const r = await app.inject({ method: "POST", url, payload: payload as any, headers: { "x-device-id": DEVICE, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  return { status: r.statusCode, body: JSON.parse(r.body) };
};
const ask = (phone: string, channel?: string) => post("/v1/auth/otp/request", { phone, ...(channel ? { channel } : {}) });
const verify = (phone: string, code: string) => post("/v1/auth/otp/verify", { phone, code });
const smsTo = (e164: string) => outbox.filter((m) => m.channel === "sms" && m.to === e164);
const codeIn = (s: string) => /\b(\d{6})\b/.exec(s)![1];

/** Connects a pretend WhatsApp; each accepted message gets the next id. */
function connect(answer: () => Response | Promise<Response>) {
  const calls: any[] = [];
  Object.assign(config.whatsapp, { token: "test-token", phoneNumberId: "555" });
  setWhatsAppFetch((async (url: any, init: any) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return answer(); }) as typeof fetch);
  return calls;
}
const accepted = (id: string) => () => new Response(JSON.stringify({ messages: [{ id }] }));
async function undelivered(id: string) {
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id, status: "failed", errors: [{ code: 131026 }] }] } }] }] });
  const r = await app.inject({ method: "POST", url: "/webhooks/whatsapp", payload: raw,
    headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + createHmac("sha256", config.whatsapp.appSecret).update(raw).digest("hex") } });
  return JSON.parse(r.body).handled;
}

beforeAll(async () => { db = await openDb({ memory: true }); app = await buildApp(db); });
afterEach(() => {
  setWhatsAppFetch(null); setSmsFetch(null); outbox.length = 0;
  Object.assign(config.whatsapp, wa); config.otpDevEcho = echo;
  for (const k of ENV) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});
afterAll(async () => { await app.close(); await db.close(); });

describe("sign-in codes", () => {
  it("go by SMS unless WhatsApp is chosen", async () => {
    const r = await ask("08035551001");
    expect(r.body.channel).toBe("sms");
    expect(smsTo("+2348035551001")).toHaveLength(1);
    expect(outbox.some((m) => m.channel === "whatsapp")).toBe(false);
    expect((await ask("08035551009", "pigeon")).status).toBe(400);
  });

  it("go on WhatsApp in the authentication template, and sign the person in", async () => {
    const calls = connect(accepted("wamid.1"));
    const r = await ask("08035551002", "whatsapp");
    expect(r.body.channel).toBe("whatsapp");
    const parameters = [{ type: "text", text: r.body.devCode }];
    expect(calls[0].body).toMatchObject({
      to: "2348035551002", type: "template",
      template: { name: "hourpay_code", components: [{ type: "body", parameters }, { type: "button", sub_type: "url", index: "0", parameters }] },
    });
    expect(smsTo("+2348035551002")).toHaveLength(0);
    expect((await ask("08035551002", "sms")).status).toBe(429); // the one-minute wait covers both ways
    expect((await verify("08035551002", r.body.devCode)).status).toBe(200);
    // A late failure report for a used code sends nothing.
    await undelivered("wamid.1");
    expect(smsTo("+2348035551002")).toHaveLength(0);
  });

  it("fall back to SMS when WhatsApp refuses, is unreachable or is turned off", async () => {
    connect(() => new Response("{}", { status: 400 }));
    expect((await ask("08035551003", "whatsapp")).body.channel).toBe("sms");
    connect(() => { throw new Error("network down"); });
    const r = await ask("08035551004", "whatsapp");
    expect(r.body.channel).toBe("sms");
    expect(codeIn(smsTo("+2348035551004")[0].body)).toBe(r.body.devCode);
    const calls = connect(accepted("wamid.off"));
    config.whatsapp.codes = false;
    expect((await ask("08035551005", "whatsapp")).body.channel).toBe("sms");
    expect(calls).toHaveLength(0);
    expect(JSON.parse((await app.inject({ url: "/v1/support/public-contact" })).body).whatsappCodes).toBe(false);
  });

  it("are replaced by a new SMS code, once, when Meta reports no delivery; wrong tries still count", async () => {
    connect(accepted("wamid.2"));
    const r = await ask("08035551006", "whatsapp");
    const wrong = r.body.devCode === "111111" ? "222222" : "111111";
    for (let i = 0; i < 3; i++) await verify("08035551006", wrong);
    expect(await undelivered("wamid.2")).toBe(1);
    expect(await undelivered("wamid.2")).toBe(0);
    const texts = smsTo("+2348035551006");
    expect(texts).toHaveLength(1);
    expect((await db.one(`SELECT attempts FROM otps WHERE phone='+2348035551006'`)).attempts).toBe(3);
    expect((await verify("08035551006", codeIn(texts[0].body))).status).toBe(200);
  });

  it("an old failure report doesn't replace a newer code", async () => {
    connect(accepted("wamid.3"));
    await ask("08035551007", "whatsapp");
    await db.query(`UPDATE otps SET sent_at = now() - interval '2 minutes' WHERE phone='+2348035551007'`);
    const newer = await ask("08035551007", "sms");
    outbox.length = 0;
    await undelivered("wamid.3");
    expect(outbox).toHaveLength(0);
    expect((await verify("08035551007", newer.body.devCode)).status).toBe(200);
  });

  it("SMS falls back to WhatsApp; if neither works the person is told and can retry at once", async () => {
    config.otpDevEcho = false;
    Object.assign(process.env, { TERMII_API_KEY: "tk", TERMII_BASE_URL: "https://termii.test" });
    setSmsFetch((async () => new Response("{}", { status: 500 })) as typeof fetch);
    connect(accepted("wamid.4"));
    expect((await ask("08035551008", "sms")).body.channel).toBe("whatsapp");
    connect(() => new Response("{}", { status: 500 }));
    for (let i = 0; i < 2; i++) {
      const r = await ask("08035551010", "sms");
      expect(r.status).toBe(503);
      expect(r.body.code).toBe("otp_not_sent");
    }
  });
});

describe("PIN reset codes", () => {
  it("can go on WhatsApp, with the same SMS backup", async () => {
    const s = (await verify("08035551020", (await ask("08035551020")).body.devCode)).body;
    await givePin(db, s.userId);
    outbox.length = 0;
    connect(accepted("wamid.pin"));
    const r = await post("/v1/me/pin/reset", { channel: "whatsapp" }, s.accessToken);
    expect(r.body).toMatchObject({ sent: true, channel: "whatsapp" });
    expect(await undelivered("wamid.pin")).toBe(1);
    const put = (resetCode: string) => app.inject({ method: "PUT", url: "/v1/me/pin", payload: { pin: "5038", resetCode }, headers: { "x-device-id": DEVICE, authorization: `Bearer ${s.accessToken}` } });
    expect((await put(codeIn(smsTo("+2348035551020")[0].body))).statusCode).toBe(200);
  });
});
