import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { outbox } from "../src/modules/messaging.js";
import { matchScore } from "../src/modules/notify.js";
import { textUser } from "../src/modules/outreach.js";
import { CALLS_PER_DAY } from "../src/modules/calls.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type Session = { token: string; device: string; id: string };

async function call(s: Session | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
  if (res.statusCode >= 500 && res.statusCode !== 502) console.error("500", url, res.body);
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
const prefs = (over: object = {}) => ({ push: true, chat: true, sms: false, quietStart: 0, quietEnd: 0, autoApply: false, autoMinRateKobo: null, autoMaxKm: 10, autoEscrowOnly: true, autoDailyCap: 5, ...over });

let admin: Session, hirer: Session, worker: Session, stranger: Session, jobId: string, engagementId: string, convo: string;

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "sc-admin", "Hourpay Admin");
  hirer = await onboard("08031290001", "sc-hirer", "Ngozi Eze");
  worker = await onboard("08031290002", "sc-worker", "Femi Ojo");
  stranger = await onboard("08031290003", "sc-stranger", "Lola Ade");
  await call(worker, "PUT", "/v1/me/skills/painter", { rateKobo: 2500_00, ...site });
  await call(worker, "PUT", "/v1/me/alert-prefs", prefs({ whatsapp: true }));
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
  const f = await call(hirer, "POST", "/v1/liveness/sessions", { action: "post_physical_job" });
  await call(hirer, "POST", "/v1/liveness/mock/capture", { checkId: f.body.checkId, image: FRAME });
  const j = await call(hirer, "POST", "/v1/jobs", {
    category: "painter", title: "Paint the guest room", description: "One guest room, walls and ceiling. Paint is already bought.",
    ...site, area: "Yaba", address: "5 Herbert Macaulay Way", state: "Lagos", city: "Yaba",
    rateKobo: 3000_00, hoursPerDay: 4, days: 1, startsAt: new Date(Date.now() + 5 * 3_600_000).toISOString(),
  });
  jobId = j.body.id;
  await call(hirer, "POST", `/v1/jobs/${jobId}/fund`);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("WhatsApp job alerts", () => {
  it("go out as an approved template only to workers who opted in, with a consent time", async () => {
    const sent = outbox.filter((m) => m.channel === "whatsapp" && m.to === "2348031290002");
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toBe("[template hourpay_job_alert] Painter | Paint the guest room | Yaba, under 1 km away | ₦3,000/h, 4 h × 1 day");
    const n = (await call(worker, "GET", "/v1/notifications")).body.find((x: any) => x.kind === "job_alert");
    expect(n.channels).toContain("whatsapp");
    const row = await db.one(`SELECT whatsapp, whatsapp_opted_in_at FROM notification_prefs WHERE user_id=$1`, [worker.id]);
    expect(row.whatsapp).toBe(true);
    expect(row.whatsapp_opted_in_at).toBeTruthy();
    // Leaving whatsapp out keeps the choice; turning it off clears the consent time.
    expect((await call(worker, "PUT", "/v1/me/alert-prefs", prefs())).body.whatsapp).toBe(true);
    await call(worker, "PUT", "/v1/me/alert-prefs", prefs({ whatsapp: false }));
    expect((await db.one(`SELECT whatsapp_opted_in_at FROM notification_prefs WHERE user_id=$1`, [worker.id])).whatsapp_opted_in_at).toBeNull();
  });
});

describe("WhatsApp needs a yes first", () => {
  it("is off for new people, who are asked once; the answer leaves other alert settings alone", async () => {
    const p = await onboard("08031290009", "sc-asked", "Bola Ige");
    const get = async () => (await call(p, "GET", "/v1/me/alert-prefs")).body;
    const row = () => db.one(`SELECT whatsapp, whatsapp_opted_in_at FROM notification_prefs WHERE user_id=$1`, [p.id]);
    expect(await get()).toMatchObject({ whatsapp: false, whatsappAsked: false, push: true, chat: true, sms: false });
    // Important notices still reach them, by SMS.
    expect(await textUser(db, "+2348031290009", "Hourpay: test")).toBe("sms");

    await call(p, "PUT", "/v1/me/whatsapp-alerts", { on: true });
    expect(await get()).toMatchObject({ whatsapp: true, whatsappAsked: true, push: true, chat: true, sms: false });
    expect((await row()).whatsapp_opted_in_at).toBeTruthy();
    expect(await textUser(db, "+2348031290009", "Hourpay: test")).toBe("whatsapp");

    await call(p, "PUT", "/v1/me/alert-prefs", prefs({ sms: true, autoMaxKm: 25 }));
    await call(p, "PUT", "/v1/me/whatsapp-alerts", { on: false });
    expect(await get()).toMatchObject({ whatsapp: false, whatsappAsked: true, sms: true, autoMaxKm: 25 });
    expect((await row()).whatsapp_opted_in_at).toBeNull();
  });
});

describe("ranking who gets alerted first", () => {
  it("combines closeness and trust; a cheaper worker doesn't jump the queue", () => {
    const nearNew = matchScore({ distanceM: 500, radiusKm: 10, trust: 40, vetted: false, rateFits: true });
    const fartherTrusted = matchScore({ distanceM: 6000, radiusKm: 10, trust: 90, vetted: true, rateFits: true });
    expect(fartherTrusted).toBeGreaterThan(nearNew);
    expect(matchScore({ distanceM: 0, radiusKm: 10, trust: 100, vetted: true, rateFits: true })).toBe(100);
    // Only "does the job pay their own rate" counts, and only a little.
    expect(matchScore({ distanceM: 2000, radiusKm: 10, trust: 70, vetted: false, rateFits: true }) - matchScore({ distanceM: 2000, radiusKm: 10, trust: 70, vetted: false, rateFits: false })).toBe(5);
  });
});

describe("masked calls after booking", () => {
  it("only opens once the worker is booked, and only to the two of them", async () => {
    await call(worker, "POST", `/v1/jobs/${jobId}/offers`, {});
    convo = (await call(worker, "POST", "/v1/conversations", { jobId })).body.id;
    expect((await call(worker, "GET", `/v1/conversations/${convo}`)).body.engagementId).toBeNull();
    const offer = (await call(hirer, "GET", `/v1/jobs/${jobId}/offers`)).body[0];
    engagementId = (await call(hirer, "POST", `/v1/offers/${offer.id}/respond`, { action: "accept" })).body.engagementId;
    expect((await call(worker, "GET", `/v1/conversations/${convo}`)).body.engagementId).toBe(engagementId);

    const r = await call(worker, "POST", `/v1/engagements/${engagementId}/call`);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("logged"); // no voice provider in tests
    expect((await call(stranger, "POST", `/v1/engagements/${engagementId}/call`)).status).toBe(403);
    const log = (await call(hirer, "GET", `/v1/engagements/${engagementId}/calls`)).body;
    expect(log[0]).toMatchObject({ byMe: false, status: "logged" });
  });

  it(`stops at ${CALLS_PER_DAY} calls a day per job`, async () => {
    for (let i = 1; i < CALLS_PER_DAY; i++) expect((await call(worker, "POST", `/v1/engagements/${engagementId}/call`)).status).toBe(200);
    const over = await call(worker, "POST", `/v1/engagements/${engagementId}/call`);
    expect(over.status).toBe(429);
    expect(over.body.code).toBe("too_many_calls");
  });

  it("the provider callback connects the other person by number, behind a secret", async () => {
    process.env.VOICE_CALLBACK_SECRET = "test-voice-secret";
    const s = await db.one(`SELECT id FROM call_sessions WHERE engagement_id=$1 ORDER BY created_at LIMIT 1`, [engagementId]);
    await db.query(`UPDATE call_sessions SET provider_ref='ATVId_test1', status='ringing' WHERE id=$1`, [s.id]);
    const post = (key: string, body: string) => app.inject({ method: "POST", url: `/v1/voice/callback?key=${key}`, payload: body, headers: { "content-type": "application/x-www-form-urlencoded" } });

    expect((await post("wrong-secret-value", "sessionId=ATVId_test1&isActive=1")).statusCode).toBe(403);
    const live = await post("test-voice-secret", "sessionId=ATVId_test1&isActive=1&callerNumber=%2B2348031290002");
    expect(live.statusCode).toBe(200);
    expect(live.body).toContain('<Dial phoneNumbers="+2348031290001"');
    const end = await post("test-voice-secret", "sessionId=ATVId_test1&isActive=0&durationInSeconds=42&status=Success");
    expect(end.statusCode).toBe(200);
    expect(await db.one(`SELECT status, duration_sec FROM call_sessions WHERE id=$1`, [s.id])).toEqual({ status: "ended", duration_sec: 42 });
    expect((await post("test-voice-secret", "sessionId=unknown&isActive=1")).body).toContain("<Reject/>");
  });
});

describe("Safety team review of chat reports", () => {
  it("lists open reports with the chat and the person's report history", async () => {
    await call(hirer, "POST", `/v1/conversations/${convo}/messages`, { body: "Pay me ₦5,000 cash first or I cancel." });
    expect((await call(worker, "POST", `/v1/conversations/${convo}/report`, { reason: "payment_pressure", block: false })).status).toBe(200);
    expect((await call(hirer, "GET", "/v1/admin/chat-reports")).status).toBe(403);
    const list = (await call(admin, "GET", "/v1/admin/chat-reports")).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      reason: "payment_pressure", booked: true, job: { title: "Paint the guest room" },
      reporter: { name: "Femi Ojo" }, reported: { name: "Ngozi Eze", role: "hirer", status: "active", priorReports: 0 },
    });
    expect(list[0].messages.at(-1)).toMatchObject({ from: "reported", body: "Pay me ₦5,000 cash first or I cancel." });
    expect((await call(admin, "GET", "/v1/admin/overview")).body.counts.chat_reports_open).toBe(1);
  });

  it("a warning texts the person and tells the reporter it was reviewed", async () => {
    const id = (await call(admin, "GET", "/v1/admin/chat-reports")).body[0].id;
    expect((await call(admin, "POST", `/v1/admin/chat-reports/${id}/review`, { outcome: "warned", note: "short" })).status).toBe(400);
    const r = await call(admin, "POST", `/v1/admin/chat-reports/${id}/review`, { outcome: "warned", note: "Asked for cash up front on an escrow job. First warning." });
    expect(r.body).toEqual({ ok: true, closed: 1, outcome: "warned" });
    expect(outbox.some((m) => m.channel === "sms" && m.to === "+2348031290001" && m.body.includes("A warning from Hourpay's Safety team"))).toBe(true);
    expect((await call(worker, "GET", "/v1/notifications")).body.some((n: any) => n.title === "We reviewed your report" && n.body.includes("taken action"))).toBe(true);
    expect((await call(admin, "POST", `/v1/admin/chat-reports/${id}/review`, { outcome: "warned", note: "Second time somebody clicks it" })).status).toBe(409);
    const done = (await call(admin, "GET", "/v1/admin/chat-reports?status=reviewed")).body[0];
    expect(done).toMatchObject({ outcome: "warned", handledBy: "Hourpay Admin" });
  });

  it("suspension signs the person out and closes every open report about them", async () => {
    await call(worker, "POST", `/v1/conversations/${convo}/report`, { reason: "harassment", note: "Insults after the warning", block: true });
    const open = (await call(admin, "GET", "/v1/admin/chat-reports")).body;
    expect(open[0].reported.priorReports).toBe(1);
    await call(admin, "POST", `/v1/admin/chat-reports/${open[0].id}/review`, { outcome: "suspended", note: "Harassment after a warning for payment pressure." });
    expect((await db.one(`SELECT status FROM users WHERE id=$1`, [hirer.id])).status).toBe("suspended");
    expect((await call(hirer, "GET", "/v1/me")).status).toBe(403);
    expect((await call(admin, "GET", "/v1/admin/audit")).body.some((a: any) => a.action === "chat_report.suspended")).toBe(true);
  });
});

describe("WhatsApp first, SMS as backup", () => {
  it("texts users on WhatsApp once they said yes; SMS if they turned WhatsApp off or aren't users", async () => {
    const { textUser, templateText } = await import("../src/modules/outreach.js");
    expect(templateText("Hourpay: line one\nline two")).toBe("line one · line two");
    await call(stranger, "PUT", "/v1/me/whatsapp-alerts", { on: true });
    expect(await textUser(db, "+2348031290003", "Hourpay: hello")).toBe("whatsapp");
    expect(outbox.at(-1)).toMatchObject({ channel: "whatsapp", to: "2348031290003", body: "[template hourpay_update] hello" });
    await call(stranger, "PUT", "/v1/me/alert-prefs", prefs({ whatsapp: false }));
    expect(await textUser(db, "+2348031290003", "Hourpay: hello")).toBe("sms");
    expect(await textUser(db, "+2348099999999", "Hourpay: not a user")).toBe("sms");
  });

  it("a failed WhatsApp delivery is sent again by SMS once, and a number not on WhatsApp gets SMS next time", async () => {
    const { textUser, whatsappDeliveryFailed } = await import("../src/modules/outreach.js");
    await db.query(`INSERT INTO outbound_messages (user_id, phone, wa_message_id, fallback_body) VALUES ($1,$2,'wamid.TEST1','Hourpay: your day was moved.')`, [worker.id, "+2348031290002"]);
    const before = outbox.length;
    expect(await whatsappDeliveryFailed(db, "wamid.TEST1", 131026)).toBe(true);
    expect(await whatsappDeliveryFailed(db, "wamid.TEST1", 131026)).toBe(false);
    expect(outbox.slice(before)).toEqual([expect.objectContaining({ channel: "sms", to: "+2348031290002", body: "Hourpay: your day was moved." })]);
    await call(worker, "PUT", "/v1/me/alert-prefs", prefs({ whatsapp: true }));
    expect(await textUser(db, "+2348031290002", "Hourpay: next one")).toBe("sms");
  });
});
