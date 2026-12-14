import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { balance, verifyBalances } from "../src/modules/ledger.js";
import { config } from "../src/config.js";
import { runSweeps } from "../src/modules/work.js";
import { setQuestionGenerator, type GeneratedQuestion, type TestBrief } from "../src/modules/ai.js";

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
  return (await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME })).body;
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  await face(s, "onboarding");
  return s;
}
const idem = (k: string) => ({ "idempotency-key": `ctl-key-${k}` });
const LEKKI = { lat: 6.4474, lng: 3.4723 };

// Stand-in for the model: 13 questions, two of them malformed, written for whatever trade is asked.
const briefs: TestBrief[] = [];
let batch = 0;
function fakeQuestions(b: TestBrief): GeneratedQuestion[] {
  briefs.push(b);
  batch++;
  const qs = Array.from({ length: 11 }, (_, i) => ({
    topic: `Topic ${i}`, question: `${b.trade} question ${batch}-${i}: which is the correct method?`,
    options: ["Right way", "Wrong way A", "Wrong way B", "Wrong way C"], answerIndex: 0, explanation: "Because it is safe.",
  }));
  qs.push({ topic: "x", question: "Bad question with three options only?", options: ["a", "b", "c"], answerIndex: 0, explanation: "" } as any);
  qs.push({ topic: "x", question: "Bad question with all of the above?", options: ["a", "b", "c", "All of the above"], answerIndex: 3, explanation: "" });
  return qs;
}

beforeAll(async () => {
  config.vetting.auditSampleBps = 0;
  setQuestionGenerator(async (b) => fakeQuestions(b));
  db = await openDb({ memory: true });
  app = await buildApp(db);
  // The centre tests below are about the practical alone: staff can still make a trade practical-only.
  await db.query(`UPDATE categories SET assessment_mode='physical' WHERE slug IN ('painter','tiler')`);
});
afterAll(async () => {
  setQuestionGenerator(null);
  await app.close();
  await db.close();
});

describe("AI-written online tests", () => {
  let worker: S;

  it("a trade with no question bank still gets an online test, written for this candidate", async () => {
    worker = await onboard("08037770001", "ctl-worker-device", "Ada Obi");
    await call(worker, "PUT", "/v1/me/skills/accountant", { rateKobo: 500000, ...LEKKI });
    await call(worker, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    const cat = (await call(null, "GET", "/v1/vetting/catalog")).body;
    expect(cat.find((c: any) => c.category === "accountant").mode).toBe("online"); // not downgraded to practical

    const a = (await call(worker, "POST", "/v1/assessments", { category: "accountant" }, idem("ai1"))).body;
    await face(worker, "assessment_start");
    const t = await call(worker, "POST", `/v1/assessments/${a.id}/online/start`);
    expect(t.status).toBe(200);
    expect(t.body.questions).toHaveLength(config.vetting.onlineQuestions);
    expect(t.body.questions.some((q: any) => /three options|all of the above/i.test(q.question))).toBe(false);
    expect(briefs[0]).toMatchObject({ trade: "Accountant", count: config.vetting.onlineQuestions, avoid: [] });

    // Stored with the attempt, never added to the shared bank; options shuffled but the key still right.
    const rows = await db.query(`SELECT source, active, assessment_id, options, answer_index FROM assessment_questions WHERE id = ANY($1::uuid[])`, [t.body.questions.map((q: any) => q.id)]);
    expect(rows.every((r) => r.source === "ai" && !r.active && r.assessment_id === a.id)).toBe(true);
    expect(rows.every((r) => r.options[r.answer_index] === "Right way")).toBe(true);
    expect((await db.one(`SELECT questions_source FROM assessments WHERE id=$1`, [a.id])).questions_source).toBe("ai");

    const key = await db.query(`SELECT id, answer_index FROM assessment_questions WHERE id = ANY($1::uuid[])`, [t.body.questions.map((q: any) => q.id)]);
    const r = await call(worker, "POST", `/v1/assessments/${a.id}/online/submit`, { answers: Object.fromEntries(key.map((k) => [k.id, (k.answer_index + 1) % 4])) });
    expect(r.body.passed).toBe(false);
  });

  it("a retake never repeats questions the candidate has seen", async () => {
    await db.query(`UPDATE assessments SET decided_at = now() - interval '8 days' WHERE user_id=$1`, [worker.id]);
    const a = (await call(worker, "POST", "/v1/assessments", { category: "accountant" }, idem("ai2"))).body;
    await face(worker, "assessment_start");
    const t = await call(worker, "POST", `/v1/assessments/${a.id}/online/start`);
    expect(t.status).toBe(200);
    expect(briefs[1].avoid).toHaveLength(config.vetting.onlineQuestions);
    expect(briefs[1].avoid[0]).toMatch(/^Accountant question 1-/);
  });

  it("no two candidates share a question: others' questions are avoided, and a repeat from the model is dropped", async () => {
    const asked = (await db.query(`SELECT question FROM assessment_questions WHERE category='accountant' AND source='ai'`)).map((r) => r.question as string);
    let calls = 0;
    // First reply repeats questions other candidates already had (plus 2 new); the retry is all new.
    setQuestionGenerator(async (b) => {
      calls++;
      const fresh = fakeQuestions(b);
      if (calls > 1) return fresh;
      return [...asked.slice(0, 11).map((q) => ({ topic: "t", question: q, options: ["Right way", "Wrong way A", "Wrong way B", "Wrong way C"], answerIndex: 0, explanation: "" })), ...fresh.slice(0, 2)];
    });
    const w3 = await onboard("08037770011", "ctl-worker3-device", "Bisi Lawal");
    await call(w3, "PUT", "/v1/me/skills/accountant", { rateKobo: 500000, ...LEKKI });
    await call(w3, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    const a = (await call(w3, "POST", "/v1/assessments", { category: "accountant" }, idem("ai-unique"))).body;
    await face(w3, "assessment_start");
    const t = await call(w3, "POST", `/v1/assessments/${a.id}/online/start`);
    expect(t.status).toBe(200);
    expect(calls).toBe(2);
    expect(t.body.questions).toHaveLength(config.vetting.onlineQuestions);
    const mine = new Set(t.body.questions.map((q: any) => q.question.toLowerCase()));
    expect(asked.some((q) => mine.has(q.toLowerCase()))).toBe(false);
    expect(briefs.at(-1)!.avoid).toEqual(expect.arrayContaining(asked.slice(0, 5))); // the prompt is told what others had
    setQuestionGenerator(async (b) => fakeQuestions(b));
  });

  it("with AI on, a failed generation never falls back to the shared bank", async () => {
    setQuestionGenerator(async () => null);
    const w4 = await onboard("08037770012", "ctl-worker4-device", "Kemi Ade");
    await call(w4, "PUT", "/v1/me/skills/electrician", { rateKobo: 300000, ...LEKKI });
    await call(w4, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    expect((await db.one(`SELECT count(*)::int AS n FROM assessment_questions WHERE category='electrician' AND active`)).n).toBeGreaterThan(0);
    const a = (await call(w4, "POST", "/v1/assessments", { category: "electrician" }, idem("ai-nobank"))).body;
    expect(a.mode).toBe("both"); // has a reviewed bank, and an online stage
    await face(w4, "assessment_start");
    expect((await call(w4, "POST", `/v1/assessments/${a.id}/online/start`)).status).toBe(503);
    setQuestionGenerator(async (b) => fakeQuestions(b));
  });

  it("trades that were practical-only now start with a theory test written by Claude, then the practical", async () => {
    expect((await db.one(`SELECT count(*)::int AS n FROM categories WHERE assessment_mode='physical' AND slug NOT IN ('painter','tiler','custom')`)).n).toBe(0);
    const cat = (await call(null, "GET", "/v1/vetting/catalog")).body;
    expect(cat.find((c: any) => c.category === "cleaner").mode).toBe("both");
    const w5 = await onboard("08037770013", "ctl-worker5-device", "Ngozi Eze");
    await call(w5, "PUT", "/v1/me/skills/cleaner", { rateKobo: 150000, ...LEKKI });
    await call(w5, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    const a = (await call(w5, "POST", "/v1/assessments", { category: "cleaner" }, idem("ai-cleaner"))).body;
    expect(a.mode).toBe("both");
    await face(w5, "assessment_start");
    const t = await call(w5, "POST", `/v1/assessments/${a.id}/online/start`);
    expect(t.status).toBe(200);
    expect(briefs.at(-1)!.trade).toBe("Home cleaner");
    expect((await db.one(`SELECT questions_source FROM assessments WHERE id=$1`, [a.id])).questions_source).toBe("ai");
  });

  it("when the model is unavailable and there's no bank, the candidate is asked to try again (nothing charged twice)", async () => {
    setQuestionGenerator(async () => null);
    const w2 = await onboard("08037770009", "ctl-worker2-device", "Tolu Ade");
    await call(w2, "PUT", "/v1/me/skills/accountant", { rateKobo: 500000, ...LEKKI });
    await call(w2, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    const a = (await call(w2, "POST", "/v1/assessments", { category: "accountant" }, idem("ai3"))).body;
    await face(w2, "assessment_start");
    const t = await call(w2, "POST", `/v1/assessments/${a.id}/online/start`);
    expect(t.status).toBe(503);
    expect((await db.one(`SELECT status FROM assessments WHERE id=$1`, [a.id])).status).toBe("paid"); // can still cancel for a refund
    setQuestionGenerator(async (b) => fakeQuestions(b));
  });
});

describe("assessment centre fraud controls", () => {
  let owner: S, assessor: S, admin: S, cand: S, cand2: S, centreId: string;

  async function physical(s: S, key: string) {
    await call(s, "PUT", "/v1/me/skills/painter", { rateKobo: 300000, ...LEKKI });
    await call(s, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    const a = (await call(s, "POST", "/v1/assessments", { category: "painter" }, idem(key))).body;
    expect(a.mode).toBe("physical");
    await call(s, "POST", `/v1/assessments/${a.id}/book`, { centreId, slotAt: new Date(Date.now() + 40 * 60_000).toISOString() });
    return a.id as string;
  }
  async function checkIn(s: S, id: string) {
    await face(s, "assessment_checkin");
    return (await call(s, "POST", `/v1/assessments/${id}/checkin`)).body.code as string;
  }

  it("setup: an approved centre whose owner names an assessor", async () => {
    owner = await onboard("08037770002", "ctl-owner-device", "Femi Ojo");
    const r = await call(owner, "POST", "/v1/businesses", {
      name: "Ojo Painting Centre", cacNumber: "RC 7654321", state: "Lagos", city: "Ikeja", address: "4 Allen Avenue, Ikeja",
      offersTraining: false, offersAssessment: true, assessmentCategories: ["painter"],
    });
    centreId = r.body.id;
    admin = await onboard("08000000000", "ctl-admin-device", "Hourpay Admin");
    await call(admin, "POST", `/v1/admin/businesses/${centreId}/review`, { decision: "approve" });

    expect((await call(owner, "POST", `/v1/businesses/${centreId}/assessors`, { phone: "08037770099" })).status).toBe(400); // not on Hourpay
    assessor = await onboard("08037770003", "ctl-assessor-device", "Kemi Bello");
    const add = await call(owner, "POST", `/v1/businesses/${centreId}/assessors`, { phone: "08037770003" });
    expect(add.body.name).toBe("Kemi Bello");
    expect((await call(owner, "GET", `/v1/businesses/${centreId}/assessors`)).body).toHaveLength(1);
    expect((await call(assessor, "GET", `/v1/businesses/${centreId}/assessors`)).status).toBe(403); // only the owner manages staff
  });

  it("the candidate must check in on their own phone, and assessors can't take people they're linked to", async () => {
    cand = await onboard("08037770004", "ctl-cand-device", "Bayo Musa");
    const id = await physical(cand, "p1");

    // Checking in on the assessor's phone is refused (the candidate signs in on the owner's phone here).
    const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone: "08037770004" });
    const b1 = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone: "08037770004", code: r1.body.devCode }, headers: { "x-device-id": owner.device } })).body);
    const onOwnerPhone = { token: b1.accessToken, device: owner.device, id: cand.id };
    await face(onOwnerPhone, "assessment_checkin");
    const code0 = (await call(onOwnerPhone, "POST", `/v1/assessments/${id}/checkin`)).body.code;
    const same = await call(owner, "POST", "/v1/centre/checkin", { code: code0 });
    expect(same.status).toBe(403);
    expect(same.body.title).toMatch(/own phone/);

    // The owner once hired this candidate on Hourpay: they can't assess them.
    const hirerEng = await db.one(`SELECT id FROM jobs LIMIT 1`);
    expect(hirerEng).toBeUndefined();
    await db.query(
      `INSERT INTO jobs (id, hirer_id, category, title, description, lat, lng, area, address, rate_kobo, hours_per_day, days, headcount, payment_rule, auto_hours, starts_at, status)
       VALUES ('00000000-0000-0000-0000-0000000000a1',$1,'painter','Paint a room','Paint one room white, two coats.',6.45,3.47,'Ikeja','1 Road',300000,4,1,1,'auto',24,now(),'completed')`, [owner.id]);
    const offer = await db.one(
      `INSERT INTO offers (job_id, worker_id, rate_kobo, last_actor, status, expires_at) VALUES ('00000000-0000-0000-0000-0000000000a1',$1,300000,'hirer','accepted',now()) RETURNING id`, [cand.id]);
    await db.query(
      `INSERT INTO engagements (job_id, offer_id, worker_id, hirer_id, rate_kobo, hours_per_day, days, qr_secret, status)
       VALUES ('00000000-0000-0000-0000-0000000000a1',$3,$1,$2,300000,4,1,'x','completed')`, [cand.id, owner.id, offer.id]);
    const code1 = await checkIn(cand, id);
    const tied = await call(owner, "POST", "/v1/centre/checkin", { code: code1 });
    expect(tied.status).toBe(403);
    expect(tied.body.title).toMatch(/worked with this candidate/);

    // A named assessor with no link can.
    const code2 = await checkIn(cand, id);
    expect((await call(assessor, "POST", "/v1/centre/checkin", { code: code2 })).status).toBe(200);
    // Only the assessor who checked them in records the result.
    await face(owner, "assessor_result");
    expect((await call(owner, "POST", `/v1/centre/assessments/${id}/result`, { passed: false, score: 30, notes: "Uneven coats and drips." })).status).toBe(403);
  });

  it("a pass needs the candidate's face check at the end; the centre is paid the same for a fail, after a hold", async () => {
    const id = (await db.one(`SELECT id FROM assessments WHERE user_id=$1`, [cand.id])).id;
    await face(assessor, "assessor_result");
    const early = await call(assessor, "POST", `/v1/centre/assessments/${id}/result`, { passed: true, score: 80, notes: "Clean edges, even coats." });
    expect(early.body.code).toBe("finish_check_needed");
    await face(cand, "assessment_finish");
    await call(cand, "POST", `/v1/assessments/${id}/finish`);
    expect((await call(assessor, "POST", `/v1/centre/assessments/${id}/result`, { passed: true, score: 80, notes: "Clean edges, even coats." })).body.status).toBe("passed");
    expect((await call(cand, "GET", "/v1/me")).body.skills.find((s: any) => s.category === "painter").vetted).toBe(true);
    expect(await balance(db, "user", owner.id, "available")).toBe(0); // held

    // A fail pays the centre the same share, so passing people earns them nothing extra.
    cand2 = await onboard("08037770005", "ctl-cand2-device", "Ife Okon");
    const id2 = await physical(cand2, "p2");
    await call(assessor, "POST", "/v1/centre/checkin", { code: await checkIn(cand2, id2) });
    await face(assessor, "assessor_result");
    expect((await call(assessor, "POST", `/v1/centre/assessments/${id2}/result`, { passed: false, score: 35, notes: "Couldn't prepare the wall properly." })).body.status).toBe("failed");

    await db.query(`UPDATE assessments SET centre_release_at = now() - interval '1 minute' WHERE center_id=$1`, [centreId]);
    expect((await runSweeps(db)).centresPaid).toBe(2);
    const share = Math.round(500000 * config.vetting.centreShareBps / 10_000);
    expect(await balance(db, "user", owner.id, "available")).toBe(2 * share);
  });

  it("audits: a sampled pass holds the centre's money; voiding removes the badge and the centre forfeits its share", async () => {
    config.vetting.auditSampleBps = 10_000; // every pass sampled
    const c3 = await onboard("08037770006", "ctl-cand3-device", "Emeka Eze");
    const id = await physical(c3, "p3");
    await call(assessor, "POST", "/v1/centre/checkin", { code: await checkIn(c3, id) });
    await face(c3, "assessment_finish");
    await call(c3, "POST", `/v1/assessments/${id}/finish`);
    await face(assessor, "assessor_result");
    await call(assessor, "POST", `/v1/centre/assessments/${id}/result`, { passed: true, score: 90, notes: "Excellent finish on all walls." });
    config.vetting.auditSampleBps = 0;

    await db.query(`UPDATE assessments SET centre_release_at = now() - interval '1 minute' WHERE id=$1`, [id]);
    expect((await runSweeps(db)).centresPaid).toBe(0); // waiting for the audit
    const queue = (await call(admin, "GET", "/v1/admin/assessments/audits")).body;
    expect(queue.map((x: any) => x.id)).toEqual([id]);

    const before = await balance(db, "user", owner.id, "available");
    const v = await call(admin, "POST", `/v1/admin/assessments/${id}/audit`, { decision: "void", note: "Mystery re-test: candidate couldn't cut in an edge." });
    expect(v.body).toMatchObject({ auditStatus: "voided", centrePaidAlready: false });
    expect((await call(c3, "GET", "/v1/me")).body.skills.find((s: any) => s.category === "painter").vetted).toBe(false);
    const cert = (await call(c3, "GET", "/v1/me/certificates")).body.find((c: any) => c.category === "painter");
    expect((await call(null, "GET", `/v1/public/certificates/${cert.number}`)).body.status).toBe("revoked"); // shared links now say so
    expect(await balance(db, "user", owner.id, "available")).toBe(before);
    expect((await runSweeps(db)).centresPaid).toBe(0);
    // Both sides are told why: the candidate (vetting removed) and the centre (share forfeited).
    const told = async (u: S) => (await db.query(`SELECT body FROM notifications WHERE user_id=$1 AND ref LIKE 'audit-void%'`, [u.id])).map((r) => r.body);
    expect((await told(c3))[0]).toMatch(/couldn't cut in an edge\..*vetting for this skill has been removed/);
    expect((await told(owner))[0]).toContain("share of the fee is forfeited");

    const q = (await call(admin, "GET", "/v1/admin/centres/quality")).body;
    const row = q.centres.find((c: any) => c.id === centreId);
    expect(row).toMatchObject({ results: 3, passes: 2, voided: 1, assessors: 1 });
    expect(row.flags).toContain("results_voided");
    expect(await verifyBalances(db)).toEqual([]);
  });
});

describe("several trades: one visit, each assessed by someone qualified in it", () => {
  let owner: S, painterPro: S, tilerPro: S, cand: S, centreId: string;

  it("a centre assesses several trades and names who is qualified in each", async () => {
    owner = await onboard("08037771001", "multi-owner-device", "Seun Ade");
    const r = await call(owner, "POST", "/v1/businesses", {
      name: "Ade Building Skills", cacNumber: "RC 1112223", state: "Lagos", city: "Ikeja", address: "9 Opebi Road, Ikeja",
      offersTraining: false, offersAssessment: true, assessmentCategories: ["painter"],
    });
    centreId = r.body.id;
    const admin = await onboard("08000000000", "multi-admin-device", "Hourpay Admin");
    await call(admin, "POST", `/v1/admin/businesses/${centreId}/review`, { decision: "approve" });
    expect((await call(owner, "PUT", `/v1/businesses/${centreId}/assessment-trades`, { categories: ["painter", "tiler"] })).body.assessmentCategories).toEqual(["painter", "tiler"]);

    painterPro = await onboard("08037771002", "multi-painter-device", "Kola Paint");
    tilerPro = await onboard("08037771003", "multi-tiler-device", "Uche Tile");
    expect((await call(owner, "POST", `/v1/businesses/${centreId}/assessors`, { phone: "08037771002", categories: ["carpenter"] })).status).toBe(400); // not a centre trade
    expect((await call(owner, "POST", `/v1/businesses/${centreId}/assessors`, { phone: "08037771002", categories: ["painter"] })).body.categories).toEqual(["painter"]);
    await call(owner, "POST", `/v1/businesses/${centreId}/assessors`, { phone: "08037771003", categories: ["tiler"] });
  });

  it("a worker with two trades books both practicals at the centre that can do both, and checks in once", async () => {
    cand = await onboard("08037771004", "multi-cand-device", "Dayo Bello");
    await call(cand, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    const ids: Record<string, string> = {};
    for (const c of ["painter", "tiler"]) {
      await call(cand, "PUT", `/v1/me/skills/${c}`, { rateKobo: 300000, ...LEKKI });
      ids[c] = (await call(cand, "POST", "/v1/assessments", { category: c }, idem(`multi-${c}`))).body.id;
    }
    const centres = (await call(cand, "GET", "/v1/assessment-centres?category=tiler")).body;
    const mine = centres.find((c: any) => c.id === centreId);
    expect(mine.alsoAssesses.map((x: any) => x.category)).toEqual(["painter"]);

    const slotAt = new Date(Date.now() + 40 * 60_000).toISOString();
    for (const c of ["painter", "tiler"]) expect((await call(cand, "POST", `/v1/assessments/${ids[c]}/book`, { centreId, slotAt })).body.status).toBe("booked");
    // Can't drop a trade while candidates are booked for it.
    expect((await call(owner, "PUT", `/v1/businesses/${centreId}/assessment-trades`, { categories: ["painter"] })).body.code).toBe("trade_in_use");

    await face(cand, "assessment_checkin");
    const ci = (await call(cand, "POST", `/v1/assessments/${ids.painter}/checkin`)).body;
    expect(ci.trades.map((t: any) => t.category).sort()).toEqual(["painter", "tiler"]);
    const door = (await call(painterPro, "POST", "/v1/centre/checkin", { code: ci.code })).body;
    expect(door.trades.map((t: any) => [t.category, t.youCanAssess]).sort()).toEqual([["painter", true], ["tiler", false]]);

    // The painter can't sign the tiling result; the tiler can.
    await face(cand, "assessment_finish");
    for (const c of ["painter", "tiler"]) await call(cand, "POST", `/v1/assessments/${ids[c]}/finish`);
    await face(painterPro, "assessor_result");
    const wrong = await call(painterPro, "POST", `/v1/centre/assessments/${ids.tiler}/result`, { passed: true, score: 80, notes: "Level and even grout lines." });
    expect(wrong.status).toBe(403);
    expect(wrong.body.title).toMatch(/not named as qualified/);
    expect((await call(painterPro, "POST", `/v1/centre/assessments/${ids.painter}/result`, { passed: true, score: 78, notes: "Good prep and two even coats." })).body.status).toBe("passed");
    await face(tilerPro, "assessor_result");
    expect((await call(tilerPro, "POST", `/v1/centre/assessments/${ids.tiler}/result`, { passed: true, score: 84, notes: "Level and even grout lines." })).body.status).toBe("passed");

    const skills = (await call(cand, "GET", "/v1/me")).body.skills;
    expect(skills.filter((s: any) => s.vetted).map((s: any) => s.category).sort()).toEqual(["painter", "tiler"]);
    const list = (await call(tilerPro, "GET", "/v1/centre/assessments")).body;
    expect(list.find((x: any) => x.id === ids.painter).canAssess).toBe(false);
    expect(await verifyBalances(db)).toEqual([]);
  });

  it("a check-in code covers only practicals booked for that day; the candidate can find Finish; a pass links the certificate", async () => {
    const c2 = await onboard("08037771005", "multi-cand2-device", "Ngozi Obi");
    await call(c2, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    const ids: Record<string, string> = {};
    for (const c of ["painter", "tiler"]) {
      await call(c2, "PUT", `/v1/me/skills/${c}`, { rateKobo: 300000, ...LEKKI });
      ids[c] = (await call(c2, "POST", "/v1/assessments", { category: c }, idem(`day-${c}`))).body.id;
    }
    // Painter later today... tiler three days later, same centre.
    await call(c2, "POST", `/v1/assessments/${ids.painter}/book`, { centreId, slotAt: new Date(Date.now() + 40 * 60_000).toISOString() });
    await call(c2, "POST", `/v1/assessments/${ids.tiler}/book`, { centreId, slotAt: new Date(Date.now() + 3 * 86_400_000).toISOString() });
    await face(c2, "assessment_checkin");
    const ci = (await call(c2, "POST", `/v1/assessments/${ids.painter}/checkin`)).body;
    expect(ci.trades.map((t: any) => t.category)).toEqual(["painter"]);
    const door = (await call(painterPro, "POST", "/v1/centre/checkin", { code: ci.code })).body;
    expect(door.trades.map((t: any) => t.category)).toEqual(["painter"]);

    const mine = async () => Object.fromEntries((await call(c2, "GET", "/v1/assessments")).body.map((a: any) => [a.category, a]));
    let a = await mine();
    expect([a.painter.status, a.painter.next]).toEqual(["checked_in", "finish"]); // still "open", so Grow shows Continue, not "Get vetted" again
    expect([a.tiler.status, a.tiler.next]).toEqual(["booked", "check_in"]);

    await face(c2, "assessment_finish");
    await call(c2, "POST", `/v1/assessments/${ids.painter}/finish`);
    await face(painterPro, "assessor_result");
    await call(painterPro, "POST", `/v1/centre/assessments/${ids.painter}/result`, { passed: true, score: 81, notes: "Neat cutting in." });
    a = await mine();
    expect(a.painter.status).toBe("passed");
    expect(a.painter.next).toBeNull();
    expect(a.painter.certificate).toMatch(/^HP-PAI-/);
    expect((await call(null, "GET", `/v1/public/certificates/${a.painter.certificate}`)).body.status).toBe("valid");
  });

  it("paying from the wallet needs no face check, even on a new phone", async () => {
    const w = await onboard("08037771006", "newdev-old-phone", "Tayo Ojo");
    await db.query(`UPDATE devices SET first_seen = now() - interval '10 days' WHERE user_id=$1`, [w.id]);
    const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone: "08037771006", code: (await call(null, "POST", "/v1/auth/otp/request", { phone: "08037771006" })).body.devCode }, headers: { "x-device-id": "newdev-new-phone" } })).body);
    const fresh: S = { token: b.accessToken, device: "newdev-new-phone", id: b.userId };
    await call(fresh, "POST", "/v1/wallet/dev-fund", { amountKobo: 10_000_00 });
    await call(fresh, "PUT", "/v1/me/skills/painter", { rateKobo: 300000, ...LEKKI });
    const r = await call(fresh, "POST", "/v1/assessments", { category: "painter" }, idem("newdev-pay"));
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("paid");
  });

  const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
  const soon = () => new Date(Date.now() + 40 * 60_000).toISOString();

  it("a practical checks in only on its day, can be moved twice, and cancelled up to 24 h before (practical-only refunds)", async () => {
    const c = await onboard("08037771007", "resched-cand-device", "Halima Musa");
    await call(c, "POST", "/v1/wallet/dev-fund", { amountKobo: 20_000_00 });
    await call(c, "PUT", "/v1/me/skills/painter", { rateKobo: 300000, ...LEKKI });
    const id = (await call(c, "POST", "/v1/assessments", { category: "painter" }, idem("resched-1"))).body.id;
    const before = await balance(db, "user", c.id, "available");
    await call(c, "POST", `/v1/assessments/${id}/book`, { centreId, slotAt: inDays(3) });

    const early = await call(c, "POST", `/v1/assessments/${id}/checkin`);
    expect([early.status, early.body.code]).toEqual([409, "not_today"]);

    const m1 = await call(c, "POST", `/v1/assessments/${id}/book`, { centreId, slotAt: inDays(2) });
    expect(m1.body.booking).toMatchObject({ reschedulesLeft: 1, canReschedule: true, canCancel: true, cancelRefunds: true, canCheckIn: false, missed: false });
    expect((await call(c, "POST", `/v1/assessments/${id}/book`, { centreId, slotAt: inDays(4) })).body.booking.reschedulesLeft).toBe(0);
    const third = await call(c, "POST", `/v1/assessments/${id}/book`, { centreId, slotAt: inDays(5) });
    expect([third.status, third.body.code]).toEqual([409, "reschedule_limit"]);

    const cancel = await call(c, "POST", `/v1/assessments/${id}/cancel`);
    expect(cancel.body).toEqual({ status: "cancelled", refundedKobo: 5_000_00 });
    expect(await balance(db, "user", c.id, "available")).toBe(before + 5_000_00);
  });

  it("within 2 h a practical can't be moved or cancelled; a missed one can only be rescheduled", async () => {
    const c = await onboard("08037771008", "missed-cand-device", "Emeka Nwosu");
    await call(c, "POST", "/v1/wallet/dev-fund", { amountKobo: 20_000_00 });
    await call(c, "PUT", "/v1/me/skills/painter", { rateKobo: 300000, ...LEKKI });
    const id = (await call(c, "POST", "/v1/assessments", { category: "painter" }, idem("missed-1"))).body.id;
    await call(c, "POST", `/v1/assessments/${id}/book`, { centreId, slotAt: soon() });
    expect((await call(c, "POST", `/v1/assessments/${id}/book`, { centreId, slotAt: inDays(2) })).body.code).toBe("too_late_to_reschedule");
    expect((await call(c, "POST", `/v1/assessments/${id}/cancel`)).body.code).toBe("too_late_to_cancel");

    // They didn't turn up: two days later the slot is missed.
    await db.query(`UPDATE assessments SET slot_at = now() - interval '2 days' WHERE id=$1`, [id]);
    const a = (await call(c, "GET", "/v1/assessments")).body.find((x: any) => x.id === id);
    expect(a.booking).toMatchObject({ missed: true, canReschedule: true, canCancel: false, canCheckIn: false });
    expect((await call(c, "POST", `/v1/assessments/${id}/checkin`)).body.code).toBe("slot_missed");
    expect((await call(c, "POST", `/v1/assessments/${id}/cancel`)).body.code).toBe("too_late_to_cancel");
    const moved = await call(c, "POST", `/v1/assessments/${id}/book`, { centreId, slotAt: soon() });
    expect(moved.body.booking).toMatchObject({ missed: false, canCheckIn: true, reschedulesLeft: 1 });
  });

  it("online + practical: passing online alone isn't Vetted; cancelling the booking keeps the online result", async () => {
    await call(owner, "PUT", `/v1/businesses/${centreId}/assessment-trades`, { categories: ["painter", "tiler", "plumber"] });
    const c = await onboard("08037771009", "both-cand-device", "Kemi Ade");
    await call(c, "POST", "/v1/wallet/dev-fund", { amountKobo: 20_000_00 });
    await call(c, "PUT", "/v1/me/skills/plumber", { rateKobo: 300000, ...LEKKI });
    const id = (await call(c, "POST", "/v1/assessments", { category: "plumber" }, idem("both-1"))).body.id;
    await face(c, "assessment_start");
    const t = await call(c, "POST", `/v1/assessments/${id}/online/start`);
    const key = await db.query(`SELECT id, answer_index FROM assessment_questions WHERE id = ANY($1::uuid[])`, [t.body.questions.map((q: any) => q.id)]);
    const r = await call(c, "POST", `/v1/assessments/${id}/online/submit`, { answers: Object.fromEntries(key.map((k) => [k.id, k.answer_index])) });
    expect([r.body.passed, r.body.next]).toEqual([true, "book"]);

    const mine = async () => (await call(c, "GET", "/v1/assessments")).body.find((x: any) => x.id === id);
    expect(await mine()).toMatchObject({ status: "online_passed", certificate: null, next: "book" });
    expect((await call(c, "GET", "/v1/me")).body.skills.find((s: any) => s.category === "plumber").vetted).toBe(false);
    expect((await call(c, "GET", "/v1/me/certificates")).body.filter((x: any) => x.category === "plumber")).toEqual([]);

    await call(c, "POST", `/v1/assessments/${id}/book`, { centreId, slotAt: inDays(3) });
    expect((await mine()).booking.cancelRefunds).toBe(false);
    expect((await call(c, "POST", `/v1/assessments/${id}/cancel`)).body).toEqual({ status: "online_passed", refundedKobo: 0 });
    expect(await mine()).toMatchObject({ status: "online_passed", next: "book", centre: null, slotAt: null, onlineScore: 100 });
    expect(await verifyBalances(db)).toEqual([]);
  });
});
