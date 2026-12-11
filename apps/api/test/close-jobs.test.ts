import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { runUpkeep, START_GRACE_HOURS } from "../src/modules/upkeep.js";
import { balance, platform, post, userDebt } from "../src/modules/ledger.js";
import { markDebt } from "../src/modules/cash.js";
import { linked } from "../src/modules/assessments.js";
import { tellGraduate } from "../src/modules/businesses.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type Session = { token: string; device: string; id: string };

async function call(s: Session | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {} });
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
  await givePin(db, s.id);
  return s;
}
const soon = () => new Date(Date.now() + 5 * 60_000).toISOString();
const wallet = (s: Session) => balance(db, "user", s.id, "available");
const notices = async (s: Session) => (await call(s, "GET", "/v1/notifications")).body as any[];

let hirer: Session, designer: Session, writer: Session;

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  hirer = await onboard("08031288001", "cj-hirer", "Ngozi Eze");
  designer = await onboard("08031288002", "cj-designer", "Femi Ojo");
  writer = await onboard("08031288003", "cj-writer", "Lola Ade");
  await call(designer, "PUT", "/v1/me/skills/ui-designer", { rateKobo: 4000_00, lat: 9.07, lng: 7.39 });
  await call(writer, "PUT", "/v1/me/skills/ui-designer", { rateKobo: 4000_00, lat: 9.07, lng: 7.39 });
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 500_000_00 });
});
afterAll(async () => {
  await app.close();
  await db.close();
});

const job = (over: object = {}) => ({
  category: "ui-designer", workMode: "remote", title: "Design app screens", description: "Login, home and wallet screens in our brand colours. Figma file.",
  state: "Lagos", city: "Ikeja", rateKobo: 4500_00, hoursPerDay: 4, days: 1, startsAt: soon(), ...over,
});
async function liveJob(over: object = {}) {
  const j = await call(hirer, "POST", "/v1/jobs", job(over));
  expect((await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`)).body.status).toBe("live");
  return j.body.id as string;
}
async function book(jobId: string, w: Session) {
  const o = await call(w, "POST", `/v1/jobs/${jobId}/offers`);
  expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
}

describe("places nobody took", () => {
  it("with someone booked, the hirer can close the open places and gets that money back", async () => {
    const id = await liveJob({ headcount: 3 });
    await book(id, designer);
    const held = await balance(db, "job", id, "escrow");
    expect(held).toBeGreaterThan(0);
    const before = await wallet(hirer);
    const r = await call(hirer, "POST", `/v1/jobs/${id}/cancel`);
    expect(r.body).toMatchObject({ status: "filled", placesClosed: 2, booked: 1, refundedKobo: held });
    expect(await wallet(hirer)).toBe(before + held);
    const mine = (await call(hirer, "GET", "/v1/jobs/mine")).body.find((j: any) => j.id === id);
    expect(mine).toMatchObject({ status: "filled", headcount: 1, filled: 1 });
    expect(mine.closed.reason).toBe("Cancelled by the hirer");
    // The booked worker's visit is untouched.
    expect((await db.one(`SELECT status FROM engagements WHERE job_id=$1`, [id])).status).toBe("confirmed");
  });

  it(`a job still open ${START_GRACE_HOURS} h after its start closes by itself and refunds`, async () => {
    const empty = await liveJob();
    const partly = await liveJob({ headcount: 2 });
    await book(partly, writer);
    await db.query(`UPDATE jobs SET starts_at = now() - interval '7 hours' WHERE id = ANY($1)`, [[empty, partly]]);
    const before = await wallet(hirer);
    const owed = (await balance(db, "job", empty, "escrow")) + (await balance(db, "job", partly, "escrow"));
    await runUpkeep(db);
    await runUpkeep(db); // safe to run again: nothing paid twice
    expect(await wallet(hirer)).toBe(before + owed);
    expect((await db.one(`SELECT status FROM jobs WHERE id=$1`, [empty])).status).toBe("cancelled");
    expect((await db.one(`SELECT status, headcount FROM jobs WHERE id=$1`, [partly]))).toMatchObject({ status: "filled", headcount: 1 });
    const n = await notices(hirer);
    expect(n.some((x) => x.title === `Nobody took "Design app screens"`)).toBe(true);
    expect(n.some((x) => x.title === `Open places closed: "Design app screens"`)).toBe(true);
  });
});

describe("drafts nobody funded", () => {
  it("one reminder after a day, then withdrawn once the start passes", async () => {
    const d = (await call(hirer, "POST", "/v1/jobs", job({ title: "Unfunded draft", startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }))).body.id;
    await db.query(`UPDATE jobs SET created_at = now() - interval '25 hours' WHERE id=$1`, [d]);
    await runUpkeep(db);
    await runUpkeep(db);
    expect((await notices(hirer)).filter((x) => x.title === `"Unfunded draft" isn't live yet`)).toHaveLength(1);
    await db.query(`UPDATE jobs SET starts_at = now() - interval '1 minute' WHERE id=$1`, [d]);
    await runUpkeep(db);
    expect((await db.one(`SELECT status FROM jobs WHERE id=$1`, [d])).status).toBe("cancelled");
  });
});

describe("gig bookings", () => {
  let gigId: string;
  it("a declined booking is refunded at once and can't be opened to everyone", async () => {
    const g = await call(designer, "POST", "/v1/gigs", {
      category: "ui-designer", title: "I will design your app screens", workMode: "remote", payType: "fixed",
      description: "Up to 5 screens in Figma, matched to your brand. Two rounds of changes included.", priceKobo: 60_000_00, hours: 12, deliveryDays: 3,
    });
    gigId = g.body.id;
    const before = await wallet(hirer);
    const r = await call(hirer, "POST", `/v1/gigs/${gigId}/buy`, { brief: "Five screens for our savings app: login, home, wallet.", startsAt: soon() });
    expect(r.body.status).toBe("live");
    expect((await call(hirer, "POST", `/v1/jobs/${r.body.jobId}/open`)).body.code).toBe("gig_booking");
    const offer = await db.one(`SELECT id FROM offers WHERE job_id=$1`, [r.body.jobId]);
    const d = await call(designer, "POST", `/v1/offers/${offer.id}/respond`, { action: "decline" });
    expect(d.body.status).toBe("declined");
    expect(await wallet(hirer)).toBe(before);
    expect((await db.one(`SELECT status FROM jobs WHERE id=$1`, [r.body.jobId])).status).toBe("cancelled");
  });

  it("a booking the worker never answered is refunded by the sweep", async () => {
    const before = await wallet(hirer);
    const r = await call(hirer, "POST", `/v1/gigs/${gigId}/buy`, { brief: "Three onboarding screens for our app, please.", startsAt: soon() });
    await db.query(`UPDATE offers SET expires_at = now() - interval '1 minute' WHERE job_id=$1`, [r.body.jobId]);
    await db.query(`UPDATE offers SET status='expired' WHERE job_id=$1`, [r.body.jobId]);
    await runUpkeep(db);
    expect(await wallet(hirer)).toBe(before);
    expect((await notices(hirer)).some((x) => x.title === "No answer on your gig booking")).toBe(true);
  });
});

describe("commission owed from cash jobs", () => {
  it("the worker is warned 2 days before cash jobs are blocked, once per debt", async () => {
    await db.tx(async (q) => {
      await post(q, { kind: "direct_settlement", idempotencyKey: "test-debt", lines: [{ account: userDebt(writer.id), amountKobo: -1500_00 }, { account: platform("fee_revenue"), amountKobo: 1500_00 }] });
      await markDebt(q, writer.id);
    });
    await runUpkeep(db);
    expect((await notices(writer)).some((x) => x.title === "₦1,500 commission due")).toBe(false); // too early
    await db.query(`UPDATE users SET debt_since = now() - interval '5 days 1 hour' WHERE id=$1`, [writer.id]);
    await runUpkeep(db);
    await runUpkeep(db);
    expect((await notices(writer)).filter((x) => x.title === "₦1,500 commission due")).toHaveLength(1);
  });
});

describe("training then vetting", () => {
  let programId: string, enrolId: string, bizId: string;
  it("a learner is told what's next when the course ends", async () => {
    bizId = (await db.one(
      `INSERT INTO businesses (owner_id, name, cac_number, state, city, address, offers_training, offers_assessment, status)
       VALUES ($1,'Design Hub','RC123456','Lagos','Ikeja','1 Road',true,true,'approved') RETURNING id`, [hirer.id])).id;
    programId = (await db.one(
      `INSERT INTO training_programs (business_id, category, title, description, mode, duration_weeks, price_kobo, placement_hours)
       VALUES ($1,'ui-designer','UI design basics','Figma, layout and colour over four weeks.','online',4,0,40) RETURNING id`, [bizId])).id;
    enrolId = (await db.one(
      `INSERT INTO training_enrollments (program_id, learner_id, price_kobo, status, completed_at) VALUES ($1,$2,0,'completed',now()) RETURNING id`, [programId, designer.id])).id;
    await tellGraduate(db, enrolId);
    const n = (await notices(designer)).find((x) => x.title === `You finished "UI design basics"`);
    expect(n.body).toMatch(/get vetted in UI designer/i);
    expect(n.body).toMatch(/Design Hub has pledged paid work/);
    expect(n.link).toBe("/grow?tab=vetted");
  });

  it("the business that trained someone can't be the one to assess them", async () => {
    const learner = await onboard("08031288004", "cj-learner", "Bayo Musa"); // never worked with the hirer
    expect(await linked(db, hirer.id, learner.id)).toBeNull();
    await db.query(`INSERT INTO training_enrollments (program_id, learner_id, price_kobo, status) VALUES ($1,$2,0,'enrolled')`, [programId, learner.id]);
    expect(await linked(db, hirer.id, learner.id)).toBe("This candidate trained with your business");
  });

  it("the partner sees how many graduates it has paid for work since", async () => {
    const biz = (await call(hirer, "GET", "/v1/businesses/mine")).body.find((b: any) => b.id === bizId);
    expect(biz.programs[0].placement).toMatchObject({ graduates: 1 });
    expect(biz.programs[0].placement.paidGraduates).toBeGreaterThanOrEqual(0);
  });
});
