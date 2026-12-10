import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { runSweeps } from "../src/modules/work.js";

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

describe("moving a day instead of cancelling it", () => {
  let hirer: Session, worker: Session, shifts: string[];
  const face = async (s: Session, action: string) => {
    const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
    await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  };
  const inH = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const shift = async (s: Session, id: string) => (await call(s, "GET", `/v1/shifts/${id}`)).body;

  it("books a 2-day job starting in 3 hours", async () => {
    hirer = await onboard("08031239001", "device-hirer-rs01", "Funke Ade");
    worker = await onboard("08031239002", "device-worker-rs01", "Tayo Bello");
    await face(hirer, "post_physical_job");
    const j = await call(hirer, "POST", "/v1/jobs", {
      category: "painter", title: "Paint the office", description: "Two coats on the walls of a small office and the corridor.",
      ...site, area: "Lekki Phase 1", address: "3 Fola Osibo Road", state: "Lagos", city: "Lekki",
      rateKobo: 2500_00, hoursPerDay: 4, days: 2, startsAt: inH(3),
    });
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`);
    const o = await call(worker, "POST", `/v1/jobs/${j.body.id}/offers`, {});
    await face(hirer, "confirm_engagement");
    await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" });
    shifts = (await call(worker, "GET", "/v1/engagements")).body[0].shifts.map((s: any) => s.id);
    expect((await shift(worker, shifts[0])).canReschedule).toBe(true);
  });

  it("checks the new time: not too soon, not on top of another day", async () => {
    const reason = "My bus broke down on the way";
    expect((await call(worker, "POST", `/v1/shifts/${shifts[0]}/reschedule`, { startsAt: inH(0.5), reason })).status).toBe(400);
    const clash = await call(worker, "POST", `/v1/shifts/${shifts[0]}/reschedule`, { startsAt: inH(28), reason });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe("clash");
  });

  it("the other side declines: the original time stands", async () => {
    const before = (await shift(worker, shifts[0])).scheduledStart;
    const r = await call(worker, "POST", `/v1/shifts/${shifts[0]}/reschedule`, { startsAt: inH(6), reason: "A family emergency this morning" });
    expect(r.status).toBe(200);
    expect((await call(worker, "POST", `/v1/shifts/${shifts[0]}/reschedule`, { startsAt: inH(7), reason: "Trying again" })).body.code).toBe("reschedule_pending");
    expect((await call(worker, "POST", `/v1/reschedules/${r.body.id}/respond`, { action: "accept" })).status).toBe(403); // can't accept your own

    const h = await shift(hirer, shifts[0]);
    expect(h.reschedule).toMatchObject({ status: "pending", byMe: false, proposedBy: "worker", reason: "A family emergency this morning" });
    expect(h.canReschedule).toBe(false);
    const eng = (await call(hirer, "GET", "/v1/engagements")).body[0];
    expect(eng.shifts[0].reschedule.status).toBe("pending");

    expect((await call(hirer, "POST", `/v1/reschedules/${r.body.id}/respond`, { action: "decline", note: "I need it done today" })).body.status).toBe("declined");
    const w = await shift(worker, shifts[0]);
    expect(w.scheduledStart).toBe(before);
    expect(w.reschedule).toMatchObject({ status: "declined", byMe: true, declineNote: "I need it done today" });
  });

  it("both agree: the day moves", async () => {
    const r = await call(hirer, "POST", `/v1/shifts/${shifts[0]}/reschedule`, { startsAt: inH(8), reason: "Our gate key won't arrive until the afternoon" });
    expect(r.status).toBe(200);
    expect((await call(worker, "POST", `/v1/reschedules/${r.body.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
    const w = await shift(worker, shifts[0]);
    expect(Math.abs(new Date(w.scheduledStart).getTime() - (Date.now() + 8 * 3_600_000))).toBeLessThan(60_000);
    expect(w).toMatchObject({ reschedulesLeft: 2, canReschedule: true });
    expect(w.reschedule).toMatchObject({ status: "accepted", byMe: false });
  });

  it("withdraw, expiry, and cancelling all close an open request", async () => {
    const a = await call(worker, "POST", `/v1/shifts/${shifts[1]}/reschedule`, { startsAt: inH(50), reason: "Another booking that day" });
    expect((await call(hirer, "POST", `/v1/reschedules/${a.body.id}/withdraw`)).status).toBe(404); // only the asker
    expect((await call(worker, "POST", `/v1/reschedules/${a.body.id}/withdraw`)).body.status).toBe("withdrawn");

    const b = await call(worker, "POST", `/v1/shifts/${shifts[1]}/reschedule`, { startsAt: inH(50), reason: "Another booking that day" });
    await db.query(`UPDATE shift_reschedules SET expires_at = now() - interval '1 minute' WHERE id=$1`, [b.body.id]);
    expect((await runSweeps(db)).rescheduleExpired).toBe(1);
    expect((await call(hirer, "POST", `/v1/reschedules/${b.body.id}/respond`, { action: "accept" })).body.code).toBe("request_closed");

    const c = await call(hirer, "POST", `/v1/shifts/${shifts[1]}/reschedule`, { startsAt: inH(52), reason: "We travel that morning" });
    expect((await call(hirer, "POST", `/v1/shifts/${shifts[1]}/cancel`, { reason: "We'll rebook next week" })).status).toBe(200);
    expect((await call(worker, "POST", `/v1/reschedules/${c.body.id}/respond`, { action: "accept" })).body.code).toBe("request_closed");
  });

  it("a hirer can't report a no-show while a request to move the day is open", async () => {
    const r = await call(worker, "POST", `/v1/shifts/${shifts[0]}/reschedule`, { startsAt: inH(10), reason: "Running very late, sorry" });
    await db.query(`UPDATE shifts SET scheduled_start = now() - interval '45 minutes' WHERE id=$1`, [shifts[0]]);
    expect((await shift(hirer, shifts[0])).canReportNoShow).toBe(false);
    expect((await call(hirer, "POST", `/v1/shifts/${shifts[0]}/no-show`)).body.code).toBe("reschedule_pending");
    expect((await runSweeps(db)).noShows).toBe(0);
    expect(r.status).toBe(200);
  });
});
