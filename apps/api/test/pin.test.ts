import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { pinProblem } from "../src/modules/pin.js";
import { outbox } from "../src/modules/messaging.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string; phone: string };

async function call(s: S | null, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {}), ...headers } });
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
const withdraw = (s: S, key: string, pin?: string) =>
  call(s, "POST", "/v1/wallet/withdrawals", { amountKobo: 1_000_00, bankName: "GTBank", accountNo: "0123456789" }, { "idempotency-key": key, ...(pin ? { "x-transaction-pin": pin } : {}) });

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("transaction PIN (AUTH-05)", () => {
  it("rejects PINs that are too short, too long, repeated or a straight run", () => {
    expect(pinProblem("123")).toMatch(/4 to 6/);
    expect(pinProblem("1234567")).toMatch(/4 to 6/);
    expect(pinProblem("12a4")).toMatch(/4 to 6/);
    expect(pinProblem("0000")).toMatch(/same digit/);
    expect(pinProblem("1234")).toMatch(/run/);
    expect(pinProblem("654321")).toMatch(/run/);
    expect(pinProblem("2580")).toBeNull();
    expect(pinProblem("193746")).toBeNull();
  });

  let u: S;
  it("asks for a PIN to be set before the first withdrawal, then for the PIN itself", async () => {
    u = await onboard("08031110001", "pin-dev-0001", "Ada Obi");
    expect((await call(u, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 })).status).toBe(200);
    expect((await call(u, "GET", "/v1/me/pin")).body).toMatchObject({ set: false });

    const noPin = await withdraw(u, "pin-wd-0001");
    expect(noPin.status).toBe(428);
    expect(noPin.body.code).toBe("pin_setup_required");

    expect((await call(u, "PUT", "/v1/me/pin", { pin: "1111" })).status).toBe(400);
    expect((await call(u, "PUT", "/v1/me/pin", { pin: "4826" })).status).toBe(200);
    const row = await db.one(`SELECT pin_hash FROM users WHERE id=$1`, [u.id]);
    expect(row.pin_hash).toMatch(/^s1\$/);
    expect(row.pin_hash).not.toContain("4826");

    const missing = await withdraw(u, "pin-wd-0002");
    expect(missing.status).toBe(428);
    expect(missing.body.code).toBe("pin_required");

    const ok = await withdraw(u, "pin-wd-0003", "4826");
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBeTruthy();
  });

  it("counts wrong PINs and locks money actions for 30 minutes after 5", async () => {
    for (let i = 4; i >= 1; i--) {
      const r = await withdraw(u, `pin-wd-bad-${i}`, "9999");
      expect(r.status).toBe(403);
      expect(r.body).toMatchObject({ code: "pin_invalid", attemptsLeft: i });
    }
    const fifth = await withdraw(u, "pin-wd-bad-0", "9999");
    expect(fifth.status).toBe(423);
    expect(fifth.body.code).toBe("pin_locked");
    // Even the right PIN is refused while locked.
    expect((await withdraw(u, "pin-wd-0004", "4826")).status).toBe(423);
    expect((await call(u, "GET", "/v1/me/pin")).body.lockedUntil).toBeTruthy();

    await db.query(`UPDATE users SET pin_locked_until = now() - interval '1 minute' WHERE id=$1`, [u.id]);
    expect((await withdraw(u, "pin-wd-0005", "4826")).status).toBe(200);
  });

  it("changing the PIN needs the current one, and texts the account holder", async () => {
    expect((await call(u, "PUT", "/v1/me/pin", { pin: "7391" })).status).toBe(400);
    expect((await call(u, "PUT", "/v1/me/pin", { pin: "7391", currentPin: "0000" })).status).toBe(403);
    expect((await call(u, "PUT", "/v1/me/pin", { pin: "7391", currentPin: "4826" })).status).toBe(200);
    expect(outbox.some((m) => m.to === u.phone && /PIN was changed/.test(m.body))).toBe(true);
    expect((await withdraw(u, "pin-wd-0006", "4826")).status).toBe(403);
    expect((await withdraw(u, "pin-wd-0007", "7391")).status).toBe(200);
  });

  it("a forgotten PIN is reset with an SMS code to the account's phone", async () => {
    const r = await call(u, "POST", "/v1/me/pin/reset");
    expect(r.status).toBe(200);
    expect(outbox.some((m) => m.to === u.phone && m.body.includes(r.body.devCode))).toBe(true);
    expect((await call(u, "POST", "/v1/me/pin/reset")).status).toBe(429); // one code a minute
    expect((await call(u, "PUT", "/v1/me/pin", { pin: "5038", resetCode: "000000" })).status).toBe(400);
    expect((await call(u, "PUT", "/v1/me/pin", { pin: "5038", resetCode: r.body.devCode })).status).toBe(200);
    expect((await withdraw(u, "pin-wd-0008", "5038")).status).toBe(200);
    // The code works once.
    expect((await call(u, "PUT", "/v1/me/pin", { pin: "6149", resetCode: r.body.devCode })).status).toBe(400);
  });

  it("resetting from a new phone or browser needs a face check first", async () => {
    await db.query(`UPDATE users SET pin_reset_sent_at=NULL WHERE id=$1`, [u.id]);
    const other = await login("08031110001", "pin-dev-0002");
    const r = await call(other, "POST", "/v1/me/pin/reset");
    expect(r.status).toBe(428);
    expect(r.body.code).toBe("liveness_required");
  });
});
