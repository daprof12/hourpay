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
