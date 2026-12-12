import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { DEFAULTS, FIELDS, loadSettings } from "../src/modules/settings.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  await givePin(db, s.id);
  return s;
}

let admin: S, hirer: S, worker: S;
const site = { lat: 6.4474, lng: 3.4723 };
const jobBody = (title: string) => ({
  category: "electrician", title, description: "Replace old wiring in two bedrooms and fit new sockets and switches.",
  ...site, area: "Lekki Phase 1", address: "3 Admiralty Way", rateKobo: 3000_00, hoursPerDay: 4, days: 1, headcount: 1, startsAt: new Date().toISOString(),
});

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "set-admin-device", "Hourpay Admin");
  hirer = await onboard("08031120001", "set-hirer-device", "Ngozi Okafor");
  worker = await onboard("08031120002", "set-worker-device", "Musa Bello");
  await call(worker, "PUT", "/v1/me/skills/electrician", { rateKobo: 3000_00, ...site });
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
});
afterAll(async () => {
  for (const [k, f] of Object.entries(FIELDS)) f.set(DEFAULTS[k]); // leave config as we found it
  await app.close();
  await db.close();
});

describe("admin settings", () => {
  it("is admins only", async () => {
    expect((await call(hirer, "PUT", "/v1/admin/settings", { changes: { "fees.employerPct": 1 } })).status).toBe(403);
  });

  it("shows every editable value with its default", async () => {
    const s = (await call(admin, "GET", "/v1/admin/settings")).body;
    expect(Object.keys(s.edit.values).sort()).toEqual(Object.keys(FIELDS).sort());
    expect(s.edit.values["fees.employerPct"]).toBe(10);
    expect(s.edit.defaults["marketplace.offerTtlHours"]).toBe(24);
    expect(s.edit.changed).toEqual({});
  });

  it("rejects unknown keys, out-of-range values and a default shield above the highest", async () => {
    const put = (changes: object) => call(admin, "PUT", "/v1/admin/settings", { changes });
    expect((await put({ "fees.nope": 1 })).body.title).toMatch(/Unknown setting/);
    expect((await put({ "fees.employerPct": 45 })).body.title).toMatch(/Hirer fee: at most 30/);
    expect((await put({ "vetting.onlineQuestions": 2.5 })).body.title).toMatch(/whole numbers/);
    expect((await put({ "support.whatsappNumber": "12" })).body.title).toMatch(/country code/);
    expect((await put({ "safety.defaultShieldNaira": 300_000 })).body.title).toMatch(/default shield/);
    expect((await put({})).status).toBe(400);
  });

  it("applies a change at once, audits it, and survives a reload", async () => {
    const r = await call(admin, "PUT", "/v1/admin/settings", { changes: { "support.whatsappNumber": "0803 111 2222", "marketplace.offerTtlHours": 48 }, note: "New support line" });
    expect(r.status).toBe(200);
    expect(config.whatsapp.supportNumber).toBe("2348031112222");
    expect(config.offerTtlMin).toBe(48 * 60);
    expect((await call(null, "GET", "/v1/support/public-contact")).body.supportNumber).toBe("+2348031112222");
    const log = await db.one(`SELECT detail FROM audit_log WHERE action='settings.update' ORDER BY id DESC LIMIT 1`);
    expect(log.detail.changes["marketplace.offerTtlHours"]).toEqual({ from: 24, to: 48 });
    expect(log.detail.note).toBe("New support line");
    const s = (await call(admin, "GET", "/v1/admin/settings")).body;
    expect(s.edit.changed["marketplace.offerTtlHours"].by).toBe("Hourpay Admin");

    config.offerTtlMin = 1; // as if another instance hadn't picked it up yet
    await loadSettings(db);
    expect(config.offerTtlMin).toBe(48 * 60);
  });

  it("resets a setting to its default with null", async () => {
    await call(admin, "PUT", "/v1/admin/settings", { changes: { "marketplace.offerTtlHours": null } });
    expect(config.offerTtlMin).toBe(24 * 60);
    expect((await call(admin, "GET", "/v1/admin/settings")).body.edit.changed["marketplace.offerTtlHours"]).toBeUndefined();
  });

  it("a fee change applies to new jobs; a job already funded keeps the fee it was posted with", async () => {
    const old = await call(hirer, "POST", "/v1/jobs", jobBody("Rewire the kitchen"));
    expect((await call(hirer, "POST", `/v1/jobs/${old.body.id}/fund`)).status).toBe(200);
    const o = await call(worker, "POST", `/v1/jobs/${old.body.id}/offers`, {});
    expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).status).toBe(200);

    expect((await call(admin, "PUT", "/v1/admin/settings", { changes: { "fees.employerPct": 20, "fees.workerPct": 8 } })).status).toBe(200);
    expect((await call(null, "GET", "/v1/public/fees")).body).toMatchObject({ employerPct: 20, workerPct: 8 });

    // The old job: 4 h × ₦3,000 = ₦12,000, still at 10% / 5%. Escrow covers it exactly; the worker nets 95%.
    const shift = (await call(worker, "GET", "/v1/engagements")).body[0].shifts[0].id;
    await db.query(`UPDATE shifts SET status='awaiting_approval', clock_in_at=now() - interval '4 hours', clock_out_at=now(), billable_minutes=240 WHERE id=$1`, [shift]);
    const before = (await call(worker, "GET", "/v1/wallet")).body.availableKobo;
    expect((await call(hirer, "POST", `/v1/shifts/${shift}/approve`)).status).toBe(200);
    expect((await call(worker, "GET", "/v1/wallet")).body.availableKobo - before).toBe(11_400_00);

    // A new job: 20% on top.
    const fresh = await call(hirer, "POST", "/v1/jobs", jobBody("Fit new sockets"));
    expect(fresh.body.cost).toMatchObject({ grossKobo: 12_000_00, serviceFeeKobo: 2_400_00, employerFeeBps: 2000, workerFeeBps: 800 });
  });
});
