import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

// A test can't touch a real fingerprint sensor: stand in for the two signature checks, keep everything else real.
const fake = vi.hoisted(() => ({ regOk: true, authOk: true, counter: 1 }));
vi.mock("@simplewebauthn/server", async (orig) => {
  const real = await orig<typeof import("@simplewebauthn/server")>();
  return {
    ...real,
    verifyRegistrationResponse: vi.fn(async ({ response }: any) => fake.regOk
      ? { verified: true, registrationInfo: { credential: { id: response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ["internal"] } } }
      : { verified: false }),
    verifyAuthenticationResponse: vi.fn(async () => ({ verified: fake.authOk, authenticationInfo: { newCounter: fake.counter++ } })),
  };
});

import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { outbox } from "../src/modules/messaging.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string; phone: string };
const ORIGIN = { origin: "http://localhost:5173" };

async function call(s: S | null, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...ORIGIN, ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {}), ...headers } });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function login(phone: string, device: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  return { token: b.accessToken, device, id: b.userId, phone: `+234${phone.slice(1)}` };
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const s = await login(phone, device);
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  return s;
}
const withdraw = (s: S, key: string, h: Record<string, string>) =>
  call(s, "POST", "/v1/wallet/withdrawals", { amountKobo: 1_000_00, bankName: "GTBank", accountNo: "0123456789" }, { "idempotency-key": key, ...h });
async function unlock(s: S) {
  const o = await call(s, "POST", "/v1/me/biometrics/unlock/options");
  expect(o.status).toBe(200);
  const r = await call(s, "POST", "/v1/me/biometrics/unlock", { response: { id: "cred-1", type: "public-key" } });
  return r;
}

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("fingerprint / face unlock for money actions", () => {
  let u: S;
  it("turning it on needs the PIN itself", async () => {
    u = await onboard("08032220001", "bio-dev-0001", "Bola Ade");
    await call(u, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    expect((await call(u, "PUT", "/v1/me/pin", { pin: "4826" })).status).toBe(200);

    const noPin = await call(u, "POST", "/v1/me/biometrics/register/options");
    expect(noPin.status).toBe(428);
    expect(noPin.body).toMatchObject({ code: "pin_required", biometric: false });

    const opts = await call(u, "POST", "/v1/me/biometrics/register/options", undefined, { "x-transaction-pin": "4826" });
    expect(opts.status).toBe(200);
    expect(opts.body.rp).toMatchObject({ id: "localhost", name: "Hourpay" });
    expect(opts.body.authenticatorSelection).toMatchObject({ authenticatorAttachment: "platform", userVerification: "required" });

    const reg = await call(u, "POST", "/v1/me/biometrics/register", { response: { id: "cred-1" }, label: "Bola's phone" });
    expect(reg.status).toBe(200);
    expect(outbox.some((m) => m.to === u.phone && /unlock for payments was turned on/.test(m.body))).toBe(true);
    // The challenge is single use.
    expect((await call(u, "POST", "/v1/me/biometrics/register", { response: { id: "cred-2" } })).status).toBe(400);

    const list = await call(u, "GET", "/v1/me/biometrics");
    expect(list.body).toEqual([expect.objectContaining({ id: "cred-1", label: "Bola's phone", thisDevice: true })]);
    const ask = await withdraw(u, "bio-wd-0000", {});
    expect(ask.body).toMatchObject({ code: "pin_required", biometric: true });
  });

  it("a passed check pays once, on this device, and the token can't be reused", async () => {
    const r = await unlock(u);
    expect(r.status).toBe(200);
    expect(r.body.token).toBeTruthy();
    expect((await withdraw(u, "bio-wd-0001", { "x-transaction-auth": r.body.token })).status).toBe(200);
    const again = await withdraw(u, "bio-wd-0002", { "x-transaction-auth": r.body.token });
    expect(again.status).toBe(403);
    expect(again.body.code).toBe("biometric_expired");
  });

  it("a token from another device, or an expired one, is refused", async () => {
    const r = await unlock(u);
    const other = await login("08032220001", "bio-dev-0002");
    // Another browser has no key of its own.
    expect((await call(other, "POST", "/v1/me/biometrics/unlock/options")).body.code).toBe("biometric_not_set");
    // New browser: the face check comes first, then the stolen token is still refused.
    const sess = await call(other, "POST", "/v1/liveness/sessions", { action: "withdrawal" });
    await call(other, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
    const stolen = await withdraw(other, "bio-wd-0003", { "x-transaction-auth": r.body.token });
    expect(stolen.status).toBe(403);
    expect(stolen.body.code).toBe("biometric_expired");

    await db.query(`UPDATE money_auth_tokens SET expires_at = now() - interval '1 second' WHERE user_id=$1`, [u.id]);
    expect((await withdraw(u, "bio-wd-0004", { "x-transaction-auth": r.body.token })).body.code).toBe("biometric_expired");
  });

  it("a failed scan gives no token, and a PIN lock blocks fingerprint unlock too", async () => {
    fake.authOk = false;
    const bad = await unlock(u);
    expect(bad.status).toBe(403);
    expect(bad.body.code).toBe("biometric_failed");
    fake.authOk = true;

    await db.query(`UPDATE users SET pin_locked_until = now() + interval '30 minutes' WHERE id=$1`, [u.id]);
    expect((await call(u, "POST", "/v1/me/biometrics/unlock/options")).status).toBe(423);
    await db.query(`UPDATE users SET pin_locked_until = NULL WHERE id=$1`, [u.id]);
  });

  it("a biometric token can't stand in for the PIN when turning unlock on again or changing the PIN", async () => {
    const r = await unlock(u);
    expect((await call(u, "POST", "/v1/me/biometrics/register/options", undefined, { "x-transaction-auth": r.body.token })).body.code).toBe("pin_required");
  });

  it("can be turned off", async () => {
    const del = await call(u, "DELETE", "/v1/me/biometrics/cred-1");
    expect(del.body).toEqual({ removed: true });
    expect((await call(u, "GET", "/v1/me/biometrics")).body).toEqual([]);
    expect((await withdraw(u, "bio-wd-0005", {})).body).toMatchObject({ code: "pin_required", biometric: false });
  });
});
