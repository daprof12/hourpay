import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: Db;
let app: FastifyInstance;
const DEVICE = "auth-test-device-01";

const post = async (url: string, payload: unknown) => {
  const r = await app.inject({ method: "POST", url, payload: payload as any, headers: { "x-device-id": DEVICE } });
  return { status: r.statusCode, body: JSON.parse(r.body) };
};

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("refresh token rotation", () => {
  it("rotates on use, and reuse of an old token ends the whole session", async () => {
    const { body: otp } = await post("/v1/auth/otp/request", { phone: "08035550000" });
    const { body: t0 } = await post("/v1/auth/otp/verify", { phone: "08035550000", code: otp.devCode });

    const r1 = await post("/v1/auth/refresh", { refreshToken: t0.refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.refreshToken).not.toBe(t0.refreshToken);

    // Someone replays the old (already rotated) token: rejected...
    const replay = await post("/v1/auth/refresh", { refreshToken: t0.refreshToken });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("token_reuse");

    // ...and the legitimate newer token is revoked too, so a thief can't keep the session alive.
    const after = await post("/v1/auth/refresh", { refreshToken: r1.body.refreshToken });
    expect(after.status).toBe(401);
  });

  it("refuses a refresh token from a different device", async () => {
    const { body: otp } = await post("/v1/auth/otp/request", { phone: "08035550001" });
    const { body: t0 } = await post("/v1/auth/otp/verify", { phone: "08035550001", code: otp.devCode });
    const r = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: t0.refreshToken }, headers: { "x-device-id": "some-other-device" } });
    expect(r.statusCode).toBe(401);
  });
});

describe("OTP request limits (SMS pumping)", () => {
  const ask = (phone: string, ip: string) =>
    app.inject({ method: "POST", url: "/v1/auth/otp/request", payload: { phone }, remoteAddress: ip, headers: { "x-device-id": DEVICE } });

  it("limits codes per caller IP, leaves other IPs alone, and has a platform-wide cap", async () => {
    const { config } = await import("../src/config.js");
    const saved = { ...config.otpLimits };
    try {
      config.otpLimits.perIp10Min = 3;
      for (const n of ["08036660001", "08036660002", "08036660003"]) expect((await ask(n, "203.0.113.7")).statusCode).toBe(200);
      const blocked = await ask("08036660004", "203.0.113.7");
      expect(blocked.statusCode).toBe(429);
      expect(JSON.parse(blocked.body).code).toBe("otp_ip_limit");
      expect((await ask("08036660005", "198.51.100.9")).statusCode).toBe(200); // a different network is unaffected

      config.otpLimits.globalHour = 1; // breaker: already past it, so everyone gets a calm 503
      const busy = await ask("08036660006", "192.0.2.44");
      expect(busy.statusCode).toBe(503);
      expect(JSON.parse(busy.body).code).toBe("otp_busy");
    } finally {
      Object.assign(config.otpLimits, saved);
    }
  });
});
