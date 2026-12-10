import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";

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

describe("Verified+ is required for home, family and driving jobs", () => {
  let hirer: Session, worker: Session;

  async function postJob(category: string) {
    const j = await call(hirer, "POST", "/v1/jobs", {
      category, title: `Help needed: ${category}`, description: "A clear description of the work that needs doing at the house this week.",
      ...site, area: "Lekki Phase 1", address: "3 Fola Osibo Road", state: "Lagos", city: "Lekki",
      rateKobo: 2000_00, hoursPerDay: 4, days: 1, startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    });
    expect(j.status).toBe(200);
    expect((await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`)).body.status).toBe("live");
    return j.body.id as string;
  }

  it("a Level 1 worker can't offer on a cleaner job, but can on a plumbing job", async () => {
    hirer = await onboard("08031235001", "device-hirer-vp01", "Ngozi Eze");
    worker = await onboard("08031235002", "device-worker-vp01", "Musa Garba");
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });

    const cleaning = await postJob("cleaner");
    const d = await call(worker, "GET", `/v1/jobs/${cleaning}`);
    expect(d.body.verifiedPlusOnly).toBe(true);
    const r = await call(worker, "POST", `/v1/jobs/${cleaning}/offers`, { rateKobo: 2000_00 });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("verified_plus_required");

    const plumbing = await postJob("plumber");
    expect((await call(worker, "GET", `/v1/jobs/${plumbing}`)).body.verifiedPlusOnly).toBe(false);
    expect((await call(worker, "POST", `/v1/jobs/${plumbing}/offers`, { rateKobo: 2000_00 })).status).toBe(200);
  });

  it("an offer made while Verified+ can't be accepted after the worker drops below it", async () => {
    await db.query(`UPDATE users SET kyc_level=3 WHERE id=$1`, [worker.id]);
    const cleaning = await postJob("cleaner");
    const o = await call(worker, "POST", `/v1/jobs/${cleaning}/offers`, { rateKobo: 2000_00 });
    expect(o.status).toBe(200);

    // e.g. a guarantor withdrew and support lowered the level
    await db.query(`UPDATE users SET kyc_level=2 WHERE id=$1`, [worker.id]);
    const acc = await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" });
    expect(acc.status).toBe(403); // before any face check is asked for
    expect(acc.body.code).toBe("verified_plus_required");
    expect(acc.body.title).toMatch(/isn't Verified\+ yet/);
    expect((await db.one(`SELECT count(*)::int AS n FROM engagements WHERE job_id=$1`, [cleaning])).n).toBe(0);
  });
});
