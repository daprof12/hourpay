import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { outbox } from "../src/modules/messaging.js";
import { maskContacts } from "../src/modules/chat.js";
import { autoApplyBlock, inQuietHours, type Prefs } from "../src/modules/notify.js";
import { encryptPayload } from "../src/modules/push.js";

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
const far = { lat: 6.6018, lng: 3.3515 }; // Ikeja, ~21 km away

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

const prefs = (over: Partial<Prefs> = {}) => ({
  push: true, chat: true, sms: false, whatsapp: false, quietStart: 22, quietEnd: 6,
  autoApply: false, autoMinRateKobo: null, autoMaxKm: 10, autoEscrowOnly: true, autoDailyCap: 5, ...over,
});

describe("job alerts, auto-apply and the skill-first feed", () => {
  let hirer: Session, painter: Session, auto: Session, farPainter: Session, plumber: Session;
  const job = (over: object = {}) => ({
    category: "painter", title: "Paint my sitting room", description: "One sitting room, walls and ceiling. Paint is already bought.",
    ...site, area: "Yaba", address: "5 Herbert Macaulay Way", state: "Lagos", city: "Yaba",
    rateKobo: 3000_00, hoursPerDay: 4, days: 1, startsAt: new Date(Date.now() + 5 * 3_600_000).toISOString(), ...over,
  });
  const post = async (over: object = {}) => {
    const j = await call(hirer, "POST", "/v1/jobs", job(over));
    expect(j.status).toBe(200);
    const f = await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`);
    expect(f.body.status).toBe("live");
    return { id: j.body.id as string, alerted: f.body.workersAlerted as number };
  };
  const inbox = async (s: Session) => (await call(s, "GET", "/v1/notifications")).body as any[];

  it("alerts nearby workers in that skill only, and auto-applies for those who chose it", async () => {
    hirer = await onboard("08031270001", "device-ca-hirer", "Kemi Bello");
    painter = await onboard("08031270002", "device-ca-painter", "Ade Okafor");
    auto = await onboard("08031270003", "device-ca-auto", "Bisi Lawal");
    farPainter = await onboard("08031270004", "device-ca-far", "Tunde Ayo");
    plumber = await onboard("08031270005", "device-ca-plumber", "Musa Bala");
    await call(painter, "PUT", "/v1/me/skills/painter", { rateKobo: 2500_00, ...site });
    await call(auto, "PUT", "/v1/me/skills/painter", { rateKobo: 2500_00, ...site });
    await call(farPainter, "PUT", "/v1/me/skills/painter", { rateKobo: 2500_00, ...far });
    await call(plumber, "PUT", "/v1/me/skills/plumber", { rateKobo: 2500_00, ...site });
    await call(painter, "PUT", "/v1/me/alert-prefs", prefs({ sms: true, quietStart: 0, quietEnd: 0 }));
    const set = await call(auto, "PUT", "/v1/me/alert-prefs", prefs({ autoApply: true, quietStart: 0, quietEnd: 0 }));
    expect(set.body.autoApply).toBe(true);
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    const sess = await call(hirer, "POST", "/v1/liveness/sessions", { action: "post_physical_job" });
    await call(hirer, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });

    const { id, alerted } = await post();
    expect(alerted).toBe(2);

    const a = (await inbox(painter)).find((n) => n.link === `/jobs/${id}`);
    expect(a).toMatchObject({ kind: "job_alert", title: "New Painter job near you", read: false });
    expect(a.channels).toEqual(expect.arrayContaining(["chat", "sms"]));
    expect(outbox.some((m) => m.channel === "sms" && m.body.includes("New Painter job near you"))).toBe(true);
    // The alert is also in the Hourpay chat thread.
    const threads = (await call(painter, "GET", "/v1/conversations")).body;
    expect(threads[0]).toMatchObject({ kind: "alerts", other: { name: "Hourpay" }, unread: 1 });

    // Auto-apply sent an offer at the posted rate, and told both sides.
    expect((await inbox(auto)).find((n) => n.link === `/jobs/${id}`)).toMatchObject({ kind: "auto_applied" });
    const offers = (await call(hirer, "GET", `/v1/jobs/${id}/offers`)).body;
    expect(offers).toHaveLength(1);
    expect(offers[0].rateKobo).toBe(3000_00);
    expect((await inbox(hirer)).some((n) => n.kind === "offer" && n.title.includes("Paint my sitting room"))).toBe(true);

    expect(await inbox(farPainter)).toEqual([]); // outside the 10 km on their skill
    expect(await inbox(plumber)).toEqual([]);    // another skill
  });

  it("auto-apply skips jobs outside the worker's rules, and says why", async () => {
    const low = await post({ title: "Paint a small store room", rateKobo: 2000_00 });
    const n = (await inbox(auto)).find((x) => x.link === `/jobs/${low.id}`);
    expect(n.kind).toBe("job_alert");
    expect(n.body).toContain("Not auto-applied: Pays less than your ₦2,500/h auto-apply minimum");
    expect((await call(hirer, "GET", `/v1/jobs/${low.id}/offers`)).body).toHaveLength(0);

    const p = prefs({ autoApply: true });
    const j = { high_safety: false, category: "painter", payment_method: "wallet", rate_kobo: 3000_00, pay_type: "hourly", hours_per_day: 4, days: 1 };
    expect(autoApplyBlock(p, j, 2500_00, 2000, 0)).toBeNull();
    expect(autoApplyBlock(p, { ...j, high_safety: true }, 2500_00, 2000, 0)).toMatch(/Home and family/);
    expect(autoApplyBlock(p, { ...j, payment_method: "cash" }, 2500_00, 2000, 0)).toMatch(/escrow jobs only/);
    expect(autoApplyBlock(p, j, 2500_00, 12_000, 0)).toMatch(/10 km/);
    expect(autoApplyBlock(p, j, 2500_00, 2000, 5)).toMatch(/today's limit/);
    // A fixed price is compared per expected hour: ₦10,000 for 4 h is ₦2,500/h.
    expect(autoApplyBlock(p, { ...j, pay_type: "fixed", rate_kobo: 10_000_00 }, 2500_00, 2000, 0)).toBeNull();
  });

  it("shows jobs in the worker's skills first, then every other job near them", async () => {
    await post({ category: "plumber", title: "Fix a leaking kitchen sink" });
    const feed = (await call(painter, "GET", `/v1/feed?mode=nearby&lat=${site.lat}&lng=${site.lng}`)).body as any[];
    const firstOther = feed.findIndex((j) => !j.matchesSkill);
    expect(firstOther).toBeGreaterThan(0);
    expect(feed.slice(0, firstOther).every((j) => j.category === "painter")).toBe(true);
    expect(feed.slice(firstOther).map((j) => j.title)).toContain("Fix a leaking kitchen sink");
  });

  it("a worker can withdraw an offer (e.g. one auto-apply sent) and apply again later", async () => {
    const job1 = (await inbox(auto)).find((n) => n.kind === "auto_applied").link.split("/").pop();
    const f = (await call(auto, "GET", `/v1/jobs/${job1}`)).body;
    expect((await call(auto, "POST", `/v1/offers/${f.myOffer.id}/withdraw`)).body.status).toBe("withdrawn");
    expect((await call(auto, "GET", `/v1/jobs/${job1}`)).body.myOffer).toBeNull();
  });

  it("quiet hours hold back push and SMS (Lagos time)", () => {
    const p = { quietStart: 22, quietEnd: 6 };
    expect(inQuietHours(p, new Date("2026-12-10T22:30:00Z"))).toBe(true);  // 23:30 Lagos
    expect(inQuietHours(p, new Date("2026-12-10T04:00:00Z"))).toBe(true);  // 05:00
    expect(inQuietHours(p, new Date("2026-12-10T05:00:00Z"))).toBe(false); // 06:00
    expect(inQuietHours({ quietStart: 0, quietEnd: 0 }, new Date())).toBe(false);
  });
});

describe("chat between hirer and worker", () => {
  let hirer: Session, worker: Session, stranger: Session, jobId: string, convo: string;

  it("is locked until the worker makes an offer", async () => {
    hirer = await onboard("08031280001", "device-ch-hirer", "Ngozi Eze");
    worker = await onboard("08031280002", "device-ch-worker", "Femi Ojo");
    stranger = await onboard("08031280003", "device-ch-stranger", "Lola Ade");
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    const sess = await call(hirer, "POST", "/v1/liveness/sessions", { action: "post_physical_job" });
    await call(hirer, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
    const j = await call(hirer, "POST", "/v1/jobs", {
      category: "electrician", title: "Fix two sockets", description: "Two sockets in the bedroom stopped working last week.",
      ...site, area: "Yaba", address: "5 Herbert Macaulay Way", state: "Lagos", city: "Yaba",
      rateKobo: 3000_00, hoursPerDay: 3, days: 1, startsAt: new Date(Date.now() + 5 * 3_600_000).toISOString(),
    });
    jobId = j.body.id;
    await call(hirer, "POST", `/v1/jobs/${jobId}/fund`);
    const locked = await call(worker, "POST", "/v1/conversations", { jobId });
    expect(locked.status).toBe(403);
    expect(locked.body.code).toBe("chat_locked");
    expect((await call(hirer, "POST", "/v1/conversations", { jobId, workerId: worker.id })).body.code).toBe("chat_locked");

    expect((await call(worker, "POST", `/v1/jobs/${jobId}/offers`, {})).status).toBe(200);
    const open = await call(worker, "POST", "/v1/conversations", { jobId });
    expect(open.status).toBe(200);
    convo = open.body.id;
    // Both sides get the same chat.
    expect((await call(hirer, "POST", "/v1/conversations", { jobId, workerId: worker.id })).body.id).toBe(convo);
    expect((await call(stranger, "GET", `/v1/conversations/${convo}`)).status).toBe(403);
  });

  it("hides phone numbers, emails and links before booking, and notifies the other side", async () => {
    const sent = await call(worker, "POST", `/v1/conversations/${convo}/messages`, { body: "Hi, call me on 0803 123 4567 or femi@mail.com, see www.example.com" });
    expect(sent.status).toBe(200);
    expect(sent.body.body).toBe("Hi, call me on [number hidden] or [email hidden], see [link hidden]");
    expect(sent.body.notice).toContain("until the worker is booked");

    const sum = (await call(hirer, "GET", "/v1/inbox/summary")).body;
    expect(sum.messages).toBe(1);
    expect(sum.latest.some((n: any) => n.link === `/messages/${convo}`)).toBe(true);
    const thread = (await call(hirer, "GET", `/v1/conversations/${convo}`)).body;
    expect(thread).toMatchObject({ role: "hirer", booked: false, other: { name: "Femi O." }, job: { title: "Fix two sockets" } });
    expect(thread.messages[0]).toMatchObject({ mine: false, masked: true });
    await call(hirer, "POST", `/v1/conversations/${convo}/read`);
    expect((await call(hirer, "GET", "/v1/inbox/summary")).body.messages).toBe(0);
  });

  it("allows phone numbers once booked; links stay hidden", async () => {
    const offer = (await call(hirer, "GET", `/v1/jobs/${jobId}/offers`)).body[0];
    expect((await call(hirer, "POST", `/v1/offers/${offer.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
    expect((await call(worker, "GET", "/v1/notifications")).body.some((n: any) => n.kind === "booked")).toBe(true);
    const r = await call(hirer, "POST", `/v1/conversations/${convo}/messages`, { body: "Gate code is fine, my number is 08031234567. Pay link: https://pay.example.com" });
    expect(r.body.body).toBe("Gate code is fine, my number is 08031234567. Pay link: [link hidden]");
  });

  it("report and block from chat stops messages both ways", async () => {
    const rep = await call(worker, "POST", `/v1/conversations/${convo}/report`, { reason: "payment_pressure", note: "Asked me to pay outside the app" });
    expect(rep.body).toEqual({ ok: true, blocked: true });
    const blocked = await call(hirer, "POST", `/v1/conversations/${convo}/messages`, { body: "Hello?" });
    expect(blocked.status).toBe(403);
    expect((await call(worker, "POST", `/v1/conversations/${convo}/messages`, { body: "Hi" })).body.title).toContain("Unblock");
    expect((await call(worker, "POST", `/v1/conversations/${convo}/block`, { blocked: false })).body.blocked).toBe(false);
    expect((await call(hirer, "POST", `/v1/conversations/${convo}/messages`, { body: "Hello again" })).status).toBe(200);
  });
});

describe("masking and push encryption", () => {
  it("masks Nigerian and international numbers, but not prices or times", () => {
    expect(maskContacts("Call +234 803 123 4567", false).text).toBe("Call [number hidden]");
    expect(maskContacts("It costs ₦25,000 and starts at 8:30", false)).toEqual({ text: "It costs ₦25,000 and starts at 8:30", masked: false });
    expect(maskContacts("my email is ade@gmail.com", true).text).toBe("my email is ade@gmail.com");
    expect(maskContacts("visit hourpay.ng/jobs", true).text).toBe("visit [link hidden]");
  });

  it("encrypts Web Push payloads so the browser can decrypt them (RFC 8291)", () => {
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    const auth = randomBytes(16);
    const msg = Buffer.from(JSON.stringify({ title: "New job", body: "Paint a room" }));
    const enc = encryptPayload(msg, ua.getPublicKey().toString("base64url"), auth.toString("base64url"));
    // Decrypt as a browser would.
    const salt = enc.subarray(0, 16), idlen = enc[20], asPub = enc.subarray(21, 21 + idlen), ct = enc.subarray(21 + idlen);
    expect(enc.readUInt32BE(16)).toBe(4096);
    const shared = ua.computeSecret(asPub);
    const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPub]), 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    expect(plain[plain.length - 1]).toBe(2);
    expect(JSON.parse(plain.subarray(0, -1).toString())).toEqual({ title: "New job", body: "Paint a room" });
  });
});
