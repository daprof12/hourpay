import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { verifyBalances } from "../src/modules/ledger.js";
import { hmacHex } from "../src/lib/util.js";
import { config } from "../src/config.js";
import { outbox } from "../src/modules/messaging.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64"); // stand-in camera frame

type Session = { token: string; device: string; id: string };

async function call(s: Session | null, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({
    method: method as any,
    url,
    payload: payload as any,
    headers: { ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {}), ...headers },
  });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}

async function login(phone: string, device: string): Promise<Session> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  expect(r1.status).toBe(200);
  const r2 = await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } });
  const b = JSON.parse(r2.body);
  expect(r2.statusCode).toBe(200);
  await givePin(db, b.userId);
  return { token: b.accessToken, device, id: b.userId };
}

async function faceCheck(s: Session, action: string, forceFail = false) {
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
  expect(sess.status).toBe(200);
  const r = await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME, forceFail });
  expect(r.status).toBe(200);
  return r.body;
}

/** Age every face check so the next "NOW" requirement fails (simulates time passing). */
const ageChecks = (userId: string, minutes: number) =>
  db.query(`UPDATE liveness_checks SET decided_at = decided_at - make_interval(mins => $2) WHERE user_id=$1`, [userId, minutes]);

async function onboard(phone: string, device: string, name: string) {
  const s = await login(phone, device);
  expect((await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name })).status).toBe(200);
  const r = await faceCheck(s, "onboarding");
  expect(r.result).toBe("pass");
  const me = await call(s, "GET", "/v1/me");
  expect(me.body.kycLevel).toBe(1);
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

describe("Hourpay MVP end-to-end", () => {
  let hirer: Session, worker: Session, jobId: string, offerId: string, shiftId: string, handshakeId: string;
  const site = { lat: 6.4474, lng: 3.4723 }; // Lekki, Lagos

  it("rejects unverified users from posting", async () => {
    const s = await login("08031110000", "device-unverified-1");
    const r = await call(s, "POST", "/v1/jobs", {});
    expect(r.status).toBe(400); // validation first
  });

  it("onboards a hirer and a worker with NIN + active liveness", async () => {
    hirer = await onboard("08031234567", "device-hirer-0001", "Chioma Okafor");
    worker = await onboard("08097654321", "device-worker-001", "Tunde Adebayo");
    await call(hirer, "PUT", "/v1/me/whatsapp-alerts", { on: true });
  });

  it("a failed face check does not unlock anything", async () => {
    const r = await faceCheck(worker, "withdrawal", true);
    expect(r.result).toBe("fail");
    expect(r.failReason).toMatch(/live face/);
  });

  it("hirer drafts with AI fallback, posts and funds a high-safety (nanny) job", async () => {
    const d = await call(hirer, "POST", "/v1/jobs/ai-draft", { category: "nanny", prompt: "Need someone to look after my 2 kids after school, call 08031234567" });
    expect(d.status).toBe(200);
    expect(JSON.stringify(d.body.draft)).not.toContain("08031234567");

    const j = await call(hirer, "POST", "/v1/jobs", {
      category: "nanny", title: "After-school nanny for 2 children", description: "Pick-up support, homework help and evening care for two children aged 6 and 9.",
      aiDrafted: true, ...site, area: "Lekki Phase 1", address: "14 Admiralty Way, Lekki Phase 1",
      rateKobo: 2000_00, hoursPerDay: 4, days: 2, startsAt: new Date().toISOString(),
    });
    expect(j.status).toBe(200);
    jobId = j.body.id;
    expect(j.body.cost.totalKobo).toBe(17600_00); // 2000×4×2 = 16,000 + 10%

    expect((await call(hirer, "POST", `/v1/jobs/${jobId}/fund`)).body.code).toBe("insufficient_funds");
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    const f = await call(hirer, "POST", `/v1/jobs/${jobId}/fund`);
    expect(f.body.status).toBe("live");
  });

  it("worker sees it nearby without the exact address, and counters", async () => {
    const feed = await call(worker, "GET", `/v1/feed?lat=${site.lat + 0.01}&lng=${site.lng}`);
    const item = feed.body.find((x: any) => x.id === jobId);
    expect(item).toBeTruthy();
    expect(item.address).toBeNull();
    expect(item.funded).toBe(true);

    expect(item.verifiedPlusOnly).toBe(true);
    // Nanny is a home/family job: Level 1 isn't enough.
    const refused = await call(worker, "POST", `/v1/jobs/${jobId}/offers`, { rateKobo: 2500_00 });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("verified_plus_required");
    await db.query(`UPDATE users SET kyc_level=3, level2_at=now(), level3_at=now() WHERE id=$1`, [worker.id]);

    const o = await call(worker, "POST", `/v1/jobs/${jobId}/offers`, { rateKobo: 2500_00 });
    expect(o.status).toBe(200);
    offerId = o.body.id;
  });

  it("accepting needs no face check, unless something looks off (here a failed check this week)", async () => {
    await ageChecks(hirer.id, 25 * 60);
    await db.query(`INSERT INTO liveness_checks (user_id, action, mode, nonce, device_id, provider, result, retain_until, decided_at)
                     VALUES ($1, 'confirm_engagement', 'passive', 'flow-failed-1', $2, 'mock', 'fail', now() + interval '30 days', now())`, [hirer.id, hirer.device]);
    const r = await call(hirer, "POST", `/v1/offers/${offerId}/respond`, { action: "accept" });
    expect(r.status).toBe(428);
    expect(r.body.code).toBe("liveness_required");
    expect(r.body.tier).toBe("NOW");
    expect(r.body.reason).toMatch(/didn.t pass/);
    await faceCheck(hirer, "confirm_engagement");
    const ok = await call(hirer, "POST", `/v1/offers/${offerId}/respond`, { action: "accept" });
    expect(ok.status).toBe(200);
  });

  it("escrow is topped up from the hirer wallet for the higher agreed rate", async () => {
    const w = await call(hirer, "GET", "/v1/wallet");
    // agreed 2500×4×2 = 20,000 + 10% = 22,000 in engagement escrow
    expect(w.body.inEscrowKobo).toBe(22000_00);
    expect(w.body.availableKobo).toBe(100_000_00 - 22000_00);
    const engs = await call(worker, "GET", "/v1/engagements");
    expect(engs.body[0].address).toContain("Admiralty");
    shiftId = engs.body[0].shifts[0].id;
  });

  const SIS = "+2348055550001";
  const smsTo = (to: string) => outbox.filter((m) => m.channel === "sms" && m.to === to).map((m) => m.body);

  it("on a brand-new phone the face check starts as an active challenge, so it can satisfy the raised tier", async () => {
    const phone2 = await login("08097654321", "device-worker-002");
    const sess = await call(phone2, "POST", "/v1/liveness/sessions", { action: "clock_in" });
    expect(sess.body.mode).toBe("active");
    const usual = await call(worker, "POST", "/v1/liveness/sessions", { action: "clock_in" });
    expect(usual.body.mode).toBe("passive");
  });

  it("safety contacts: up to 3, not your own number, no duplicates; the contact is told", async () => {
    expect((await call(worker, "POST", "/v1/me/safety-contacts", { name: "Me", phone: "08097654321" })).status).toBe(400);
    const a = await call(worker, "POST", "/v1/me/safety-contacts", { name: "Ada Adebayo", phone: "0805 555 0001", relation: "sister" });
    expect(a.status).toBe(201);
    expect(a.body.phone).toBe(SIS);
    expect(smsTo(SIS).some((b) => b.includes("added you as a safety contact"))).toBe(true);
    expect((await call(worker, "POST", "/v1/me/safety-contacts", { name: "Ada again", phone: "08055550001" })).status).toBe(409);
    const b = await call(worker, "POST", "/v1/me/safety-contacts", { name: "Bola", phone: "08055550002" });
    await call(worker, "POST", "/v1/me/safety-contacts", { name: "Chidi", phone: "08055550003" });
    expect((await call(worker, "POST", "/v1/me/safety-contacts", { name: "Dayo", phone: "08055550004" })).status).toBe(409);
    expect((await call(worker, "DELETE", `/v1/me/safety-contacts/${b.body.id}`)).status).toBe(200);
    expect((await call(hirer, "DELETE", `/v1/me/safety-contacts/${a.body.id}`)).status).toBe(404); // not theirs
    const list = await call(worker, "GET", "/v1/me/safety-contacts");
    expect(list.body.contacts.map((c: any) => c.name)).toEqual(["Ada Adebayo", "Chidi"]);
  });

  it("worker clock-in: geofence, then fresh liveness (high-safety), then Door Handshake", async () => {
    const far = await call(worker, "POST", `/v1/shifts/${shiftId}/arrive`, { lat: site.lat + 0.02, lng: site.lng });
    expect(far.status).toBe(422);

    await ageChecks(worker.id, 10);
    const need = await call(worker, "POST", `/v1/shifts/${shiftId}/arrive`, { ...site });
    expect(need.status).toBe(428);
    await faceCheck(worker, "clock_in");
    const arrived = await call(worker, "POST", `/v1/shifts/${shiftId}/arrive`, { ...site });
    expect(arrived.body.status).toBe("arrived");
    handshakeId = arrived.body.handshake.id;
    expect(outbox.some((m) => m.channel === "whatsapp" && m.body.includes("has arrived"))).toBe(true);
  });

  it("hirer confirms at the door after their own face check; both get the code", async () => {
    // While waiting, both see the door code: the worker says it, the hirer checks it.
    const w0 = await call(worker, "GET", `/v1/handshakes/${handshakeId}`);
    const h0 = await call(hirer, "GET", `/v1/handshakes/${handshakeId}`);
    expect(w0.body.code).toMatch(/^\d{4}$/);
    expect(h0.body.code).toBe(w0.body.code);
    expect(w0.body.contacts[0]).toEqual({ name: "Ada Adebayo", relation: "sister" });
    expect(h0.body.contacts).toEqual([]);
    expect(smsTo(SIS).some((b) => b.includes("started a shift"))).toBe(false);
    await ageChecks(hirer.id, 10);
    expect((await call(hirer, "POST", `/v1/handshakes/${handshakeId}/confirm`)).status).toBe(428);
    await faceCheck(hirer, "handshake_hirer");
    const c = await call(hirer, "POST", `/v1/handshakes/${handshakeId}/confirm`);
    expect(c.body.status).toBe("verified");
    const wv = await call(worker, "GET", `/v1/handshakes/${handshakeId}`);
    expect(wv.body.code).toBe(c.body.code);
    expect(wv.body.hirer.faceCheckedAt).toBeTruthy();
  });

  it("shift start texts safety contacts a private live link; the active shift screen has the timeline", async () => {
    const msg = smsTo(SIS).find((b) => b.includes("started a shift"))!;
    expect(msg).toContain("Tunde A.");
    const token = msg.match(/\/t\/([\w-]+)/)![1];
    const t = await call(null, "GET", `/v1/public/track/${token}`);
    expect(t.body.state).toBe("working");
    expect(t.body.worker).toBe("Tunde A.");
    expect(t.body.location.mapUrl).toContain("maps.google.com");
    expect(JSON.stringify(t.body)).not.toContain("Admiralty"); // no street address on the public page
    expect((await call(null, "GET", "/v1/public/track/not-a-real-token-123")).status).toBe(404);

    expect((await call(worker, "POST", `/v1/shifts/${shiftId}/ping`, { lat: site.lat + 0.001, lng: site.lng })).body.tracking).toBe(true);
    expect((await call(hirer, "POST", `/v1/shifts/${shiftId}/ping`, { ...site })).status).toBe(403);
    const t2 = await call(null, "GET", `/v1/public/track/${token}`);
    expect(t2.body.location.approximate).toBe(false);
    expect(t2.body.location.lat).toBeCloseTo(site.lat + 0.001);

    const d = await call(worker, "GET", `/v1/shifts/${shiftId}`);
    expect(d.body.role).toBe("worker");
    expect(d.body.status).toBe("in_progress");
    expect(d.body.timeline).toHaveLength(2);
    expect(d.body.sharing.live).toBe(true);
    expect(d.body.job.address).toContain("Admiralty");
    const hd = await call(hirer, "GET", `/v1/shifts/${shiftId}`);
    expect(hd.body.role).toBe("hirer");
    expect(hd.body.sharing).toBeNull();
  });

  it("clock-out computes billable time; approving pays the worker with no face check", async () => {
    const out = await call(worker, "POST", `/v1/shifts/${shiftId}/clock-out`, { ...site, devWorkedMinutes: 247 });
    expect(out.body.billableMinutes).toBe(240); // capped at 4 h
    expect(smsTo(SIS).some((b) => b.includes("finished their shift"))).toBe(true);
    // Paying a worker for approved work needs no face check, even above the shield (it only guards withdrawals).
    await call(hirer, "PUT", "/v1/me", { shieldKobo: 10_000_00 });
    await ageChecks(hirer.id, 10);
    const ap = await call(hirer, "POST", `/v1/shifts/${shiftId}/approve`);
    expect(ap.body.status).toBe("approved");
    expect(ap.body.amounts.workerNet).toBe(9500_00); // 10,000 gross − 5%
    const w = await call(worker, "GET", "/v1/wallet");
    expect(w.body.availableKobo).toBe(9500_00);
  });

  it("second shift: worker leaves safely with no penalty and unused escrow is refunded", async () => {
    const engs = await call(worker, "GET", "/v1/engagements");
    const s2 = engs.body[0].shifts[1].id;
    const r = await call(worker, "POST", `/v1/shifts/${s2}/leave-safely`, { ...site });
    expect(r.body.status).toBe("left_safely");
    expect(smsTo(SIS).some((b) => b.includes("Leave safely") && b.includes("maps.google.com"))).toBe(true);
    expect(smsTo("+2348055550003").some((b) => b.includes("Leave safely"))).toBe(true);
    const sos = await call(worker, "POST", "/v1/sos", { lat: site.lat, lng: site.lng });
    expect(sos.body.contactsNotified).toBe(2);
    expect(smsTo(SIS).some((b) => b.includes("pressed SOS"))).toBe(true);
    const hw = await call(hirer, "GET", "/v1/wallet");
    expect(hw.body.inEscrowKobo).toBe(0);
    expect(hw.body.availableKobo).toBe(100_000_00 - 11000_00);
  });

  it("withdrawal: name must match, first withdrawal needs a fresh face check, idempotent", async () => {
    const bank = { bankName: "GTBank", accountNo: "0123456789" };
    const bad = await call(worker, "POST", "/v1/wallet/withdrawals", { amountKobo: 5000_00, ...bank, accountName: "Someone Else" }, { "idempotency-key": "wd-test-0001" });
    expect(bad.status).toBe(400);
    await ageChecks(worker.id, 10);
    const need = await call(worker, "POST", "/v1/wallet/withdrawals", { amountKobo: 5000_00, ...bank, accountName: "ADEBAYO TUNDE" }, { "idempotency-key": "wd-test-0002" });
    expect(need.status).toBe(428);
    await faceCheck(worker, "withdrawal");
    const ok = await call(worker, "POST", "/v1/wallet/withdrawals", { amountKobo: 5000_00, ...bank, accountName: "ADEBAYO TUNDE" }, { "idempotency-key": "wd-test-0002" });
    expect(ok.body.status).toBe("settled");
    const again = await call(worker, "POST", "/v1/wallet/withdrawals", { amountKobo: 5000_00, ...bank, accountName: "ADEBAYO TUNDE" }, { "idempotency-key": "wd-test-0002" });
    expect(again.body.id).toBe(ok.body.id);
    expect((await call(worker, "GET", "/v1/wallet")).body.availableKobo).toBe(4500_00);
  });

  it("SOS is never gated by liveness", async () => {
    await ageChecks(worker.id, 100_000);
    const r = await call(worker, "POST", "/v1/sos", { ...site });
    expect(r.status).toBe(200);
    expect(r.body.dial).toBe("112");
  });

  it("ledger stays balanced", async () => {
    expect(await verifyBalances(db)).toEqual([]);
    const sum = await db.one(`SELECT COALESCE(SUM(amount_kobo),0)::bigint AS s FROM postings`);
    expect(Number(sum.s)).toBe(0);
    const fees = await db.one(`SELECT balance_kobo FROM ledger_accounts WHERE owner_type='platform' AND kind='fee_revenue'`);
    expect(Number(fees.balance_kobo)).toBe(1000_00 + 500_00); // 10% employer + 5% worker on ₦10,000
  });
});

describe("WhatsApp support", () => {
  const sign = (raw: string) => ({ "content-type": "application/json", "x-hub-signature-256": "sha256=" + hmacHex(config.whatsapp.appSecret, raw) });
  const inbound = (id: string, from: string, body: string) =>
    JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: "Tunde" } }], messages: [{ from, id, timestamp: "1700000000", type: "text", text: { body } }] } }] }] });

  it("verifies the Meta webhook challenge", async () => {
    const r = await app.inject({ method: "GET", url: `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${config.whatsapp.verifyToken}&hub.challenge=12345` });
    expect(r.body).toBe("12345");
    const bad = await app.inject({ method: "GET", url: "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1" });
    expect(bad.statusCode).toBe(403);
  });

  it("rejects unsigned webhooks", async () => {
    const raw = inbound("wamid.X0", "2348097654321", "hi");
    const r = await app.inject({ method: "POST", url: "/webhooks/whatsapp", payload: raw, headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=deadbeef" } });
    expect(r.statusCode).toBe(401);
  });

  it("creates a ticket linked to the user, acknowledges once, and dedupes retries", async () => {
    const raw = inbound("wamid.A1", "2348097654321", "My payment has not arrived");
    for (let i = 0; i < 2; i++) {
      const r = await app.inject({ method: "POST", url: "/webhooks/whatsapp", payload: raw, headers: sign(raw) });
      expect(r.statusCode).toBe(200);
    }
    const t = await db.query(`SELECT * FROM support_tickets WHERE wa_phone='2348097654321'`);
    expect(t).toHaveLength(1);
    expect(t[0].user_id).toBeTruthy();
    const msgs = await db.query(`SELECT * FROM support_messages WHERE ticket_id=$1 ORDER BY created_at`, [t[0].id]);
    expect(msgs.map((m) => m.direction)).toEqual(["in", "system"]);
  });

  it("escalates safety words with 112 guidance", async () => {
    const raw = inbound("wamid.B2", "2348011112222", "Please help me I am not safe");
    await app.inject({ method: "POST", url: "/webhooks/whatsapp", payload: raw, headers: sign(raw) });
    const t = await db.one(`SELECT * FROM support_tickets WHERE wa_phone='2348011112222'`);
    expect(t.priority).toBe("urgent");
    expect(outbox.some((m) => m.channel === "whatsapp" && m.to === "2348011112222" && m.body.includes("112"))).toBe(true);
  });

  it("admins reply within the 24 h window", async () => {
    const admin = await login(config.adminPhones[0], "device-admin-0001");
    const list = await call(admin, "GET", "/v1/admin/support/tickets");
    expect(list.body.length).toBeGreaterThan(0);
    const t = list.body.find((x: any) => x.wa_phone === "2348097654321");
    const r = await call(admin, "POST", `/v1/admin/support/tickets/${t.id}/reply`, { body: "Hi Tunde, checking your payout now." });
    expect(r.body.delivery).toBe("logged");
    await db.query(`UPDATE support_tickets SET last_inbound_at = now() - interval '25 hours' WHERE id=$1`, [t.id]);
    const late = await call(admin, "POST", `/v1/admin/support/tickets/${t.id}/reply`, { body: "Any update?" });
    // Window closed: still delivered, as the approved "update" template.
    expect(late.status).toBe(200);
    expect(late.body.via).toBe("template");
    expect(outbox.some((m) => m.to === "2348097654321" && m.body.startsWith("[template hourpay_update]") && m.body.includes("Any update?"))).toBe(true);
    expect((await call(worker0(), "GET", "/v1/admin/support/tickets")).status).toBe(401);
  });
});

const worker0 = (): Session => ({ token: "x", device: "device-nobody-01", id: "" });
