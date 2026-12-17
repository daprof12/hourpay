import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { balance, verifyBalances } from "../src/modules/ledger.js";
import { config } from "../src/config.js";
import { runSweeps } from "../src/modules/work.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };

async function call(s: S | null, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {}), ...headers } });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function face(s: S, action: string) {
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
  expect(sess.status).toBe(200);
  return (await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME })).body;
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } });
  const b = JSON.parse(r2.body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  expect((await face(s, "onboarding")).result).toBe("pass");
  return s;
}
const ageChecks = (userId: string, minutes: number) =>
  db.query(`UPDATE liveness_checks SET decided_at = decided_at - make_interval(mins => $2) WHERE user_id=$1`, [userId, minutes]);
const idem = (k: string) => ({ "idempotency-key": `test-key-${k}` });
const LEKKI = { lat: 6.4474, lng: 3.4723 };

beforeAll(async () => {
  config.vetting.auditSampleBps = 0; // audits are tested on their own below
  config.vetting.practicalEvidence = false; // evidence is tested in vetting-controls
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("skill vetting, assessment centres and training", () => {
  let worker: S, centreOwner: S, admin: S, hirer: S, assessmentId: string, centreId: string, programId: string, enrollmentId: string;

  it("sets up a worker with two trades and money", async () => {
    worker = await onboard("08036660001", "vet-worker-device", "Ngozi Umeh");
    for (const c of ["electrician", "data-analyst"]) {
      expect((await call(worker, "PUT", `/v1/me/skills/${c}`, { rateKobo: 300000, ...LEKKI })).status).toBe(200);
    }
    await call(worker, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
  });

  it("explains the assessment per trade before paying", async () => {
    const cat = (await call(null, "GET", "/v1/vetting/catalog")).body;
    expect(cat.find((c: any) => c.category === "electrician")).toMatchObject({ mode: "both", feeKobo: 600000 });
    expect(cat.find((c: any) => c.category === "data-analyst")).toMatchObject({ mode: "online", feeKobo: 200000 });
    expect(cat.find((c: any) => c.category === "painter")).toMatchObject({ mode: "physical" });
    // Online-only trade with no question bank yet falls back to an in-person assessment.
    expect(cat.find((c: any) => c.category === "accountant").mode).toBe("physical");
  });

  it("only vets trades the user has added, and charges the fee into escrow (idempotently)", async () => {
    expect((await call(worker, "POST", "/v1/assessments", { category: "plumber" }, idem("a0"))).status).toBe(400);
    const r = await call(worker, "POST", "/v1/assessments", { category: "electrician" }, idem("a1"));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "paid", mode: "both", next: "start_online" });
    assessmentId = r.body.id;
    const again = await call(worker, "POST", "/v1/assessments", { category: "electrician" }, idem("a1"));
    expect(again.body.id).toBe(assessmentId);
    expect((await call(worker, "POST", "/v1/assessments", { category: "electrician" }, idem("a2"))).body.code).toBe("assessment_open");
    expect(await balance(db, "user", worker.id, "available")).toBe(50_000_00 - 600000);
  });

  it("needs a live face check to start the online test, then grades it", async () => {
    await ageChecks(worker.id, 10);
    const blocked = await call(worker, "POST", `/v1/assessments/${assessmentId}/online/start`);
    expect(blocked.status).toBe(428);
    expect(blocked.body).toMatchObject({ action: "assessment_start", tier: "NOW_ACTIVE" });
    await face(worker, "assessment_start");
    const t = await call(worker, "POST", `/v1/assessments/${assessmentId}/online/start`);
    expect(t.status).toBe(200);
    expect(t.body.questions.length).toBe(6);
    expect(t.body.questions[0]).not.toHaveProperty("answer_index");
    const key = await db.query(`SELECT id, answer_index FROM assessment_questions WHERE id = ANY($1::uuid[])`, [t.body.questions.map((q: any) => q.id)]);
    const answers = Object.fromEntries(key.map((k, i) => [k.id, i === 0 ? (k.answer_index + 1) % 4 : k.answer_index])); // 5/6 right = 83%
    const r = await call(worker, "POST", `/v1/assessments/${assessmentId}/online/submit`, { answers });
    expect(r.body).toMatchObject({ passed: true, score: 83, next: "book" });
  });

  it("registers a training + assessment business, which Hourpay staff approve", async () => {
    centreOwner = await onboard("08036660002", "vet-centre-device", "Femi Ojo");
    const bad = await call(centreOwner, "POST", "/v1/businesses", { name: "Ojo Skills", cacNumber: "hello", state: "Lagos", city: "Ikeja", address: "4 Allen Avenue", offersTraining: true, offersAssessment: false });
    expect(bad.status).toBe(400);
    const r = await call(centreOwner, "POST", "/v1/businesses", {
      name: "Ojo Skills Academy", cacNumber: "RC 1234567", state: "Lagos", city: "Ikeja", address: "4 Allen Avenue, Ikeja",
      offersTraining: true, offersAssessment: true, assessmentCategories: ["electrician", "solar-installer"],
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "pending", cacNumber: "RC1234567" });
    centreId = r.body.id;
    // Not approved yet: can't list training.
    const early = await call(centreOwner, "POST", `/v1/businesses/${centreId}/programs`, { category: "electrician", title: "Domestic wiring", description: "Eight weeks of hands-on house wiring with real installs.", mode: "in_person", durationWeeks: 8, priceKobo: 150_000_00 });
    expect(early.body.code).toBe("not_approved");

    admin = await onboard("08000000000", "vet-admin-device", "Hourpay Admin");
    expect((await call(admin, "GET", "/v1/admin/businesses")).body).toHaveLength(1);
    expect((await call(admin, "POST", `/v1/admin/businesses/${centreId}/review`, { decision: "approve" })).body.status).toBe("approved");
    // The owner never sees their own centre as a place to be assessed.
    expect((await call(centreOwner, "GET", "/v1/assessment-centres?category=electrician")).body).toEqual([]);
  });

  it("books the practical, checks in with a face check and a code, and the centre records a pass", async () => {
    const centres = await call(worker, "GET", "/v1/assessment-centres?category=electrician");
    expect(centres.body.map((c: any) => c.id)).toEqual([centreId]);
    const slot = new Date(Date.now() + 40 * 60_000).toISOString();
    expect((await call(worker, "POST", `/v1/assessments/${assessmentId}/book`, { centreId, slotAt: slot })).body.status).toBe("booked");

    await ageChecks(worker.id, 10);
    expect((await call(worker, "POST", `/v1/assessments/${assessmentId}/checkin`)).status).toBe(428);
    await face(worker, "assessment_checkin");
    const ci = await call(worker, "POST", `/v1/assessments/${assessmentId}/checkin`);
    expect(ci.body.code).toMatch(/^\d{6}$/);

    expect((await call(centreOwner, "POST", "/v1/centre/checkin", { code: "000000" })).status).toBe(400);
    const seen = await call(centreOwner, "POST", "/v1/centre/checkin", { code: ci.body.code });
    expect(seen.body.candidate.name).toBe("Ngozi Umeh");
    expect(seen.body.candidate.faceCheckedAt).toBeTruthy();

    // A pass needs the candidate's own face check at the end of the practical.
    const noFinish = await call(centreOwner, "POST", `/v1/centre/assessments/${assessmentId}/result`, { passed: true, score: 82, notes: "Wired a ring circuit and DB board safely." });
    expect(noFinish.body.code).toBe("finish_check_needed");
    await face(worker, "assessment_finish");
    expect((await call(worker, "POST", `/v1/assessments/${assessmentId}/finish`)).body.finished).toBe(true);

    await ageChecks(centreOwner.id, 10);
    const needFace = await call(centreOwner, "POST", `/v1/centre/assessments/${assessmentId}/result`, { passed: true, score: 82, notes: "Wired a ring circuit and DB board safely." });
    expect(needFace.status).toBe(428);
    await face(centreOwner, "assessor_result");
    expect((await call(centreOwner, "POST", `/v1/centre/assessments/${assessmentId}/result`, { passed: true, score: 82, notes: "Wired a ring circuit and DB board safely." })).body.status).toBe("passed");

    const me = await call(worker, "GET", "/v1/me");
    expect(me.body.skills.find((s: any) => s.category === "electrician").vetted).toBe(true);
    // The pass comes with a certificate naming how and where they were assessed. Scores are hidden unless the worker shows them.
    const [cert] = (await call(worker, "GET", "/v1/me/certificates")).body;
    expect(cert).toMatchObject({ skill: "Electrician", method: "online_practical", status: "valid", scores: { onlineScore: 83, practicalScore: 82 } });
    expect(cert.centre.id).toBe(centreId);
    expect((await call(null, "GET", `/v1/public/certificates/${cert.number}`)).body.scores).toBeNull();
    // The centre's share is held for 14 days, then paid: ₦6,000 fee → ₦4,200 to the centre, ₦1,800 to Hourpay.
    expect(await balance(db, "user", centreOwner.id, "available")).toBe(0);
    await db.query(`UPDATE assessments SET centre_release_at = now() - interval '1 minute' WHERE id=$1`, [assessmentId]);
    expect((await runSweeps(db)).centresPaid).toBe(1);
    expect(await balance(db, "user", centreOwner.id, "available")).toBe(420000);
    expect(await balance(db, "platform", "hourpay", "assessment_revenue")).toBe(180000);
  });

  it("vetted-only jobs reject unvetted workers; hirers see the badge", async () => {
    hirer = await onboard("08036660003", "vet-hirer-device", "Bisi Cole");
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    const job = (category: string) => ({
      category, title: "Rewire 2-bed flat", description: "Full rewiring of a two bedroom flat with new DB.", ...LEKKI, area: "Lekki",
      address: "9 Admiralty Way", rateKobo: 300000, hoursPerDay: 6, days: 1, startsAt: new Date(Date.now() + 86_400_000).toISOString(), vettedOnly: true,
    });
    const j1 = (await call(hirer, "POST", "/v1/jobs", job("electrician"))).body;
    expect(j1.vettedOnly).toBe(true);
    await call(hirer, "POST", `/v1/jobs/${j1.id}/fund`);
    const j2 = (await call(hirer, "POST", "/v1/jobs", job("data-analyst"))).body;
    await call(hirer, "POST", `/v1/jobs/${j2.id}/fund`);

    expect((await call(worker, "POST", `/v1/jobs/${j2.id}/offers`, {})).body.code).toBe("vetting_required");
    expect((await call(worker, "POST", `/v1/jobs/${j1.id}/offers`, {})).status).toBe(200);
    const offers = await call(hirer, "GET", `/v1/jobs/${j1.id}/offers`);
    expect(offers.body[0].vettedUntil).toBeTruthy();
    const near = await call(hirer, "GET", `/v1/workers/nearby?category=electrician&vettedOnly=true&lat=${LEKKI.lat}&lng=${LEKKI.lng}`);
    expect(near.body.workers[0]).toMatchObject({ name: "Ngozi U.", vetted: true });
  });

  it("a failed online test goes to Hourpay and blocks retakes for 7 days", async () => {
    const a = (await call(worker, "POST", "/v1/assessments", { category: "data-analyst" }, idem("b1"))).body;
    expect(a.mode).toBe("online");
    await face(worker, "assessment_start");
    const t = await call(worker, "POST", `/v1/assessments/${a.id}/online/start`);
    const r = await call(worker, "POST", `/v1/assessments/${a.id}/online/submit`, { answers: Object.fromEntries(t.body.questions.map((q: any) => [q.id, 9])) });
    expect(r.body).toMatchObject({ passed: false, score: 0 });
    const retry = await call(worker, "POST", "/v1/assessments", { category: "data-analyst" }, idem("b2"));
    expect(retry.body.code).toBe("retake_cooldown");
    expect(await balance(db, "platform", "hourpay", "assessment_revenue")).toBe(180000 + 200000);
  });

  it("cancelling before starting refunds the fee", async () => {
    await call(worker, "PUT", "/v1/me/skills/painter", { rateKobo: 200000, ...LEKKI });
    const before = await balance(db, "user", worker.id, "available");
    const a = (await call(worker, "POST", "/v1/assessments", { category: "painter" }, idem("c1"))).body;
    expect(a.next).toBe("book");
    expect((await call(worker, "POST", `/v1/assessments/${a.id}/cancel`)).body.refundedKobo).toBe(500000);
    expect(await balance(db, "user", worker.id, "available")).toBe(before);
  });

  it("learners pay for training into escrow; the provider is paid on completion minus 15%", async () => {
    const p = await call(centreOwner, "POST", `/v1/businesses/${centreId}/programs`, {
      category: "solar-installer", title: "Solar installation bootcamp", description: "Six weeks: sizing, mounting, wiring inverters and batteries safely.",
      mode: "in_person", durationWeeks: 6, priceKobo: 100_000_00, seats: 20,
    });
    expect(p.status).toBe(200);
    programId = p.body.id;
    const list = await call(worker, "GET", "/v1/training?category=solar-installer");
    expect(list.body[0]).toMatchObject({ id: programId, business: { name: "Ojo Skills Academy", verified: true }, seatsLeft: 20 });

    await call(worker, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    await ageChecks(worker.id, 10);
    // Paying from the wallet needs no face check, even above the ₦50,000 shield.
    const ok = await call(worker, "POST", `/v1/training/${programId}/enroll`);
    expect(ok.body.status).toBe("enrolled");
    enrollmentId = ok.body.id;
    expect((await call(worker, "POST", `/v1/training/${programId}/enroll`)).body.alreadyEnrolled).toBe(true);

    const ownerBefore = await balance(db, "user", centreOwner.id, "available");
    const done = await call(centreOwner, "POST", `/v1/enrollments/${enrollmentId}/complete`);
    expect(done.body).toMatchObject({ paidKobo: 85_000_00, commissionKobo: 15_000_00 });
    expect(await balance(db, "user", centreOwner.id, "available")).toBe(ownerBefore + 85_000_00);
    expect((await call(worker, "GET", "/v1/enrollments")).body[0].status).toBe("completed");
  });

  it("lets learners report a problem and staff settle stuck enrolments, pause and resume courses", async () => {
    const p = await call(centreOwner, "POST", `/v1/businesses/${centreId}/programs`, {
      category: "electrician", title: "Inverter wiring weekend class", description: "Two weekends of hands-on inverter and battery wiring.",
      mode: "in_person", durationWeeks: 2, priceKobo: 20_000_00,
    });
    const pid = p.body.id;
    const learnerBefore = await balance(db, "user", worker.id, "available");
    const e = (await call(worker, "POST", `/v1/training/${pid}/enroll`)).body;
    expect(e.status).toBe("enrolled");

    // Learner reports a problem; the provider and staff see it.
    expect((await call(worker, "POST", `/v1/enrollments/${e.id}/issue`, { text: "short" })).status).toBe(400);
    expect((await call(centreOwner, "POST", `/v1/enrollments/${e.id}/issue`, { text: "Not my enrolment at all here" })).status).toBe(404);
    expect((await call(worker, "POST", `/v1/enrollments/${e.id}/issue`, { text: "The centre never started the class and stopped answering calls." })).status).toBe(200);
    const mine = (await call(worker, "GET", "/v1/enrollments")).body.find((x: any) => x.id === e.id);
    expect(mine).toMatchObject({ issue: expect.stringContaining("never started"), overdue: false });
    expect(mine.endsAt).toBeTruthy();
    const biz = (await call(centreOwner, "GET", "/v1/businesses/mine")).body[0];
    expect(biz.enrollments.find((x: any) => x.id === e.id).issue).toContain("never started");

    expect((await call(worker, "GET", "/v1/admin/training")).status).toBe(403);
    const t = (await call(admin, "GET", "/v1/admin/training?filter=attention")).body;
    expect(t.programs).toHaveLength(1);
    expect(t.programs[0]).toMatchObject({ id: pid, issues: 1, learning: 1, heldKobo: 20_000_00 });
    expect(t.summary).toMatchObject({ issues: 1, heldKobo: 20_000_00, commissionKobo: 15_000_00 });
    expect((await call(admin, "GET", "/v1/admin/overview")).body.counts.training_attention).toBe(1);
    const learners = (await call(admin, "GET", `/v1/admin/training/${pid}/enrollments`)).body;
    expect(learners[0]).toMatchObject({ id: e.id, status: "enrolled", learner: { name: "Ngozi Umeh" } });

    // Staff refund it (after the learner's own 48-hour window), with a reason.
    expect((await call(admin, "POST", `/v1/admin/enrollments/${e.id}`, { action: "refund", reason: "short" })).status).toBe(400);
    const r = await call(admin, "POST", `/v1/admin/enrollments/${e.id}`, { action: "refund", reason: "Centre confirmed the class was cancelled" });
    expect(r.body).toMatchObject({ status: "refunded", refundedKobo: 20_000_00 });
    expect(await balance(db, "user", worker.id, "available")).toBe(learnerBefore);
    expect((await call(admin, "POST", `/v1/admin/enrollments/${e.id}`, { action: "complete", reason: "Trying to pay it out twice" })).status).toBe(409);
    expect((await call(worker, "GET", "/v1/enrollments")).body.find((x: any) => x.id === e.id)).toMatchObject({ status: "refunded", resolution: expect.stringContaining("cancelled") });

    // Re-enrol, then the provider forgets to mark it complete: it goes overdue and staff pay the provider.
    expect((await call(worker, "POST", `/v1/training/${pid}/enroll`)).body.status).toBe("enrolled");
    await db.query(`UPDATE training_enrollments SET created_at = now() - interval '35 days' WHERE id=$1`, [e.id]);
    expect((await call(admin, "GET", "/v1/admin/training")).body.summary.overdue).toBe(1);
    const ownerBefore = await balance(db, "user", centreOwner.id, "available");
    const done = await call(admin, "POST", `/v1/admin/enrollments/${e.id}`, { action: "complete", reason: "Learner confirmed by phone they finished" });
    expect(done.body).toMatchObject({ status: "completed", paidKobo: 17_000_00, commissionKobo: 3_000_00 });
    expect(await balance(db, "user", centreOwner.id, "available")).toBe(ownerBefore + 17_000_00);
    expect((await call(admin, "GET", "/v1/admin/overview")).body.counts.training_attention).toBe(0);

    // Staff pause: hidden from learners, and the provider can't resume it.
    await call(admin, "POST", `/v1/admin/training/${pid}`, { action: "pause", reason: "Learners say the class never runs" });
    expect((await call(worker, "GET", "/v1/training?category=electrician")).body).toHaveLength(0);
    const resume = await call(centreOwner, "PATCH", `/v1/programs/${pid}`, { active: true });
    expect(resume.status).toBe(409);
    expect(resume.body.code).toBe("admin_paused");
    expect((await call(centreOwner, "GET", "/v1/businesses/mine")).body[0].programs.find((x: any) => x.id === pid)).toMatchObject({ adminPaused: true, adminNote: "Learners say the class never runs" });
    await call(admin, "POST", `/v1/admin/training/${pid}`, { action: "resume", reason: "Provider showed the new class schedule" });
    expect((await call(worker, "GET", "/v1/training?category=electrician")).body).toHaveLength(1);
    const log = (await db.query(`SELECT action FROM audit_log WHERE action LIKE 'program.%' OR action LIKE 'enrolment.%' ORDER BY id`)).map((x) => x.action);
    expect(log).toEqual(["enrolment.refund", "enrolment.complete", "program.pause", "program.resume"]);
  });

  it("job seekers must have a face check in the last 30 days to send offers", async () => {
    const j = (await call(hirer, "GET", "/v1/jobs/mine")).body.find((x: any) => x.category === "data-analyst");
    await db.query(`UPDATE jobs SET vetted_only=false WHERE id=$1`, [j.id]);
    await ageChecks(worker.id, 31 * 24 * 60);
    const r = await call(worker, "POST", `/v1/jobs/${j.id}/offers`, {});
    expect(r.status).toBe(428);
    expect(r.body.action).toBe("send_offer");
  });

  it("keeps the ledger balanced", async () => {
    expect(await verifyBalances(db)).toEqual([]);
  });
});
