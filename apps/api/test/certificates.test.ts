import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };
const site = { lat: 6.4474, lng: 3.4723 };

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  const json = res.headers["content-type"]?.toString().includes("json");
  return { status: res.statusCode, body: res.body && json ? JSON.parse(res.body) : res.body, headers: res.headers };
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: r2.accessToken, device, id: r2.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  return s;
}

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("vetted-skill certificates", () => {
  let worker: S, admin: S, number: string;
  const grant = (action: "grant" | "revoke") =>
    call(admin, "POST", "/v1/admin/vetted", { userId: worker.id, category: "plumber", action, reason: "Checked a trade test certificate in person" });

  it("a Vetted badge comes with a certificate the worker can see", async () => {
    worker = await onboard("08031237001", "device-cert-w1", "Amaka Nwosu");
    admin = await onboard("08000000000", "device-cert-admin", "Hourpay Admin");
    await call(worker, "PUT", "/v1/me/skills/plumber", { rateKobo: 3000_00, ...site });
    expect((await call(worker, "GET", "/v1/me/certificates")).body).toEqual([]);
    expect((await grant("grant")).status).toBe(200);
    const [c] = (await call(worker, "GET", "/v1/me/certificates")).body;
    expect(c).toMatchObject({ holder: "Amaka Nwosu", skill: "Plumber", method: "staff", status: "valid", centre: null, showScore: false });
    expect(c.number).toMatch(/^HP-PLU-[2-9A-HJKMNP-Z]{5}$/);
    expect(c.sharePath).toBe(`/c/${c.number}`);
    number = c.number;
  });

  it("anyone can check it without logging in, and it never shows phone or NIN", async () => {
    const r = await call(null, "GET", `/v1/public/certificates/${number.toLowerCase()}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ number, holder: "Amaka Nwosu", skill: "Plumber", status: "valid", idVerified: true, scores: null });
    expect(JSON.stringify(r.body)).not.toMatch(/0803123|12345678901/);
    expect((await call(null, "GET", "/v1/public/certificates/HP-PLU-ZZZZZ")).status).toBe(404);
    expect((await call(null, "GET", "/v1/public/certificates/not-a-number")).status).toBe(404);
  });

  it("the share link has a link preview and sends people to the verify page", async () => {
    const r = await call(null, "GET", `/c/${number}`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/html/);
    expect(r.body).toContain(`og:title" content="Amaka Nwosu: Vetted Plumber"`);
    expect(r.body).toContain(`/v/${number}`);
    expect(r.body).toMatch(/Valid until/);
  });

  it("renewing keeps the number; revoking shows Revoked; a lapsed one shows Expired", async () => {
    expect((await grant("grant")).status).toBe(200);
    expect((await call(worker, "GET", "/v1/me/certificates")).body.map((c: any) => c.number)).toEqual([number]);

    await grant("revoke");
    expect((await call(null, "GET", `/v1/public/certificates/${number}`)).body.status).toBe("revoked");
    const shared = (await call(null, "GET", `/c/${number}`)).body;
    expect(shared).toMatch(/Revoked/);
    expect(shared).toContain(`og:title" content="Amaka Nwosu: Plumber certificate revoked"`);
    expect(shared).not.toContain("Vetted Plumber");

    await grant("grant"); // re-vetted later: the same certificate is valid again
    expect((await call(null, "GET", `/v1/public/certificates/${number}`)).body.status).toBe("valid");

    await db.query(`UPDATE certificates SET valid_until = now() - interval '1 day' WHERE number=$1`, [number]);
    expect((await call(null, "GET", `/v1/public/certificates/${number}`)).body.status).toBe("expired");
    await db.query(`UPDATE certificates SET valid_until = now() + interval '700 days' WHERE number=$1`, [number]);
  });

  it("removing the skill and adding it back keeps the badge while the certificate is valid", async () => {
    await call(worker, "DELETE", "/v1/me/skills/plumber");
    await call(worker, "PUT", "/v1/me/skills/plumber", { rateKobo: 3500_00, ...site });
    expect((await call(worker, "GET", "/v1/me")).body.skills.find((s: any) => s.category === "plumber").vetted).toBe(true);
  });

  it("only the holder can choose to show scores", async () => {
    const other = await onboard("08031237002", "device-cert-w2", "Bola Ade");
    expect((await call(other, "PUT", `/v1/me/certificates/${number}`, { showScore: true })).status).toBe(404);
    expect((await call(worker, "PUT", `/v1/me/certificates/${number}`, { showScore: true })).status).toBe(200);
    expect((await call(worker, "GET", "/v1/me/certificates")).body[0].showScore).toBe(true);
  });
});
