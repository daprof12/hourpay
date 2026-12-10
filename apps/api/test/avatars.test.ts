import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type Session = { token: string; device: string; id: string };

async function call(s: Session | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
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
// A tiny real PNG (1×1) padded past the minimum size the API accepts.
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex"), Buffer.alloc(400, 1)]);
const dataUrl = (mime: string, b: Buffer) => `data:${mime};base64,${b.toString("base64")}`;

describe("profile photos", () => {
  let me: Session;
  it("uploads, serves, replaces and removes a photo", async () => {
    me = await onboard("08031250001", "device-avatar-01", "Ada Obi");
    expect((await call(me, "GET", "/v1/me")).body.avatarUrl).toBeNull();
    const up = await call(me, "PUT", "/v1/me/avatar", { image: dataUrl("image/png", PNG) });
    expect(up.status).toBe(200);
    expect(up.body.avatarUrl.startsWith(`/v1/avatars/${me.id}?v=`)).toBe(true);
    expect((await call(me, "GET", "/v1/me")).body.avatarUrl).toBe(up.body.avatarUrl);

    const img = await app.inject({ method: "GET", url: up.body.avatarUrl });
    expect(img.statusCode).toBe(200);
    expect(img.headers["content-type"]).toBe("image/png");
    expect(img.rawPayload.equals(PNG)).toBe(true);

    await new Promise((r) => setTimeout(r, 5));
    const again = await call(me, "PUT", "/v1/me/avatar", { image: dataUrl("image/png", PNG) });
    expect(again.body.avatarUrl).not.toBe(up.body.avatarUrl); // new version, so caches refresh

    expect((await call(me, "DELETE", "/v1/me/avatar")).body.avatarUrl).toBeNull();
    expect((await app.inject({ method: "GET", url: `/v1/avatars/${me.id}` })).statusCode).toBe(404);
  });

  it("refuses files that aren't photos, wrong types and big files", async () => {
    expect((await call(me, "PUT", "/v1/me/avatar", { image: dataUrl("image/jpeg", PNG) })).status).toBe(400); // says JPEG, is PNG
    expect((await call(me, "PUT", "/v1/me/avatar", { image: dataUrl("image/gif", PNG) })).status).toBe(400);
    expect((await call(me, "PUT", "/v1/me/avatar", { image: dataUrl("image/png", Buffer.concat([PNG, Buffer.alloc(500_000)])) })).status).toBe(400);
    expect((await call(null, "PUT", "/v1/me/avatar", { image: dataUrl("image/png", PNG) })).status).toBe(401);
  });

  it("suspended accounts' photos aren't served", async () => {
    await call(me, "PUT", "/v1/me/avatar", { image: dataUrl("image/png", PNG) });
    await db.query(`UPDATE users SET status='suspended' WHERE id=$1`, [me.id]);
    expect((await app.inject({ method: "GET", url: `/v1/avatars/${me.id}` })).statusCode).toBe(404);
  });

  it("staff see the photo and can take it down, with a reason, logged", async () => {
    await db.query(`UPDATE users SET status='active' WHERE id=$1`, [me.id]);
    const admin = await onboard("08000000000", "device-avatar-admin", "Hourpay Admin");
    const other = await onboard("08031250009", "device-avatar-09", "Bola Ade");
    await call(me, "PUT", "/v1/me/avatar", { image: dataUrl("image/png", PNG) });
    const d = await call(admin, "GET", `/v1/admin/users/${me.id}`);
    expect(d.body.avatarUrl.startsWith("/v1/avatars/")).toBe(true);
    expect(d.body.commission).toMatchObject({ owedKobo: 0, acceptsCash: false });
    expect(d.body.cashRecord).toMatchObject({ paid: 0, of: 0 });
    expect((await call(other, "POST", `/v1/admin/users/${me.id}/avatar/remove`, { reason: "Not a photo of the person" })).status).toBe(403);
    expect((await call(admin, "POST", `/v1/admin/users/${me.id}/avatar/remove`, { reason: "short" })).status).toBe(400);
    expect((await call(admin, "POST", `/v1/admin/users/${me.id}/avatar/remove`, { reason: "Not a photo of the person" })).body.ok).toBe(true);
    expect((await call(admin, "GET", `/v1/admin/users/${me.id}`)).body.avatarUrl).toBeNull();
    expect((await app.inject({ method: "GET", url: `/v1/avatars/${me.id}` })).statusCode).toBe(404);
    expect((await db.one(`SELECT action FROM audit_log WHERE target=$1 ORDER BY id DESC LIMIT 1`, [me.id])).action).toBe("user.avatar_remove");
    expect((await call(admin, "POST", `/v1/admin/users/${me.id}/avatar/remove`, { reason: "Not a photo of the person" })).body.code).toBe("no_photo");
  });
});
