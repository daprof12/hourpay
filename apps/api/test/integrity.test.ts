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
  return (await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME })).body;
}
async function onboard(phone: string, name: string): Promise<S> {
  const device = `int-${phone}`;
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  await face(s, "onboarding");
  return s;
}
let k = 0;
const idem = () => ({ "idempotency-key": `int-key-${++k}-${Date.now()}` });
const LEKKI = { lat: 6.4474, lng: 3.4723 };
const SHARE = Math.round((500000 * config.vetting.centreShareBps) / 10_000); // painter fee ₦5,000: the centre's 70%
const avail = (s: S) => balance(db, "user", s.id, "available");

let admin: S, owner: S, assessor: S, hirer: S, w1: S, w2: S, w3: S, centreId: string;

/** Pay, book at the centre, check in, and get a pass from `by`. */
async function passAt(c: S, by: S) {
  await call(c, "PUT", "/v1/me/skills/painter", { rateKobo: 300000, ...LEKKI });
  await call(c, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
  const id = (await call(c, "POST", "/v1/assessments", { category: "painter" }, idem())).body.id;
  expect((await call(c, "POST", `/v1/assessments/${id}/book`, { centreId, slotAt: new Date(Date.now() + 40 * 60_000).toISOString() })).body.status).toBe("booked");
  await face(c, "assessment_checkin");
  const code = (await call(c, "POST", `/v1/assessments/${id}/checkin`)).body.code;
  expect((await call(by, "POST", "/v1/centre/checkin", { code })).status).toBe(200);
  await face(c, "assessment_finish");
  await call(c, "POST", `/v1/assessments/${id}/finish`);
  await face(by, "assessor_result");
  const r = await call(by, "POST", `/v1/centre/assessments/${id}/result`, { passed: true, score: 80, notes: "Even coats, clean edges." });
  expect(r.body.status).toBe("passed");
  return id as string;
}
/** The centre's 14-day hold ends now; the sweep pays whatever is due. */
async function endHold(id: string) {
  await db.query(`UPDATE assessments SET centre_release_at = now() - interval '1 minute' WHERE id=$1`, [id]);
  await runSweeps(db);
}
let jobN = 0;
/** A painter job for `w` from the hirer: a no-show and a 1-star rating. */
async function complain(w: S) {
  const job = `00000000-0000-0000-0000-${String(++jobN).padStart(12, "0")}`;
  await db.query(
    `INSERT INTO jobs (id, hirer_id, category, title, description, lat, lng, area, address, rate_kobo, hours_per_day, days, headcount, payment_rule, auto_hours, starts_at, status)
     VALUES ($1,$2,'painter','Paint the sitting room','Paint one room white, two coats.',6.45,3.47,'Lekki','1 Road',300000,4,2,1,'auto',24,now(),'completed')`, [job, hirer.id]);
  const offer = await db.one(`INSERT INTO offers (job_id, worker_id, rate_kobo, last_actor, status, expires_at) VALUES ($1,$2,300000,'hirer','accepted',now()) RETURNING id`, [job, w.id]);
  const eng = await db.one(
    `INSERT INTO engagements (job_id, offer_id, worker_id, hirer_id, rate_kobo, hours_per_day, days, qr_secret, status)
     VALUES ($1,$2,$3,$4,300000,4,2,'x','completed') RETURNING id`, [job, offer.id, w.id, hirer.id]);
  await db.query(`INSERT INTO shifts (engagement_id, day_index, scheduled_start, status) VALUES ($1,0,now(),'no_show')`, [eng.id]);
  await db.query(`INSERT INTO reviews (engagement_id, reviewer_id, reviewee_id, direction, rating, comment) VALUES ($1,$2,$3,'hirer_to_worker',1,'Could not paint a straight edge.')`, [eng.id, hirer.id, w.id]);
}

beforeAll(async () => {
  config.vetting.auditSampleBps = 0;
  config.vetting.practicalEvidence = false; // evidence is tested in vetting-controls
  config.otpLimits.perIp10Min = 100;
  db = await openDb({ memory: true });
  app = await buildApp(db);
  await db.query(`UPDATE categories SET assessment_mode='physical' WHERE slug IN ('painter','tiler')`);
  admin = await onboard("08000000000", "Hourpay Admin");
  owner = await onboard("08037790001", "Femi Ojo");
  assessor = await onboard("08037790002", "Kemi Bello");
  hirer = await onboard("08037790003", "Ada Obi");
  w1 = await onboard("08037790004", "Bayo Musa");
  w2 = await onboard("08037790005", "Tolu Ade");
  w3 = await onboard("08037790006", "Segun Ola");
  centreId = (await call(owner, "POST", "/v1/businesses", {
    name: "Ojo Painting Centre", cacNumber: "RC 7654321", state: "Lagos", city: "Ikeja", address: "4 Allen Avenue, Ikeja",
    offersTraining: false, offersAssessment: true, assessmentCategories: ["painter", "tiler"],
  })).body.id;
  await call(admin, "POST", `/v1/admin/businesses/${centreId}/review`, { decision: "approve" });
  await call(owner, "POST", `/v1/businesses/${centreId}/assessors`, { phone: "08037790002" });
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("taking back vetting and holding centres to account", () => {
  it("hirer complaints put a vetted worker up for review; revoking over the centre's assessment takes its paid share back", async () => {
    const a1 = await passAt(w1, assessor);
    await endHold(a1);
    expect(await avail(owner)).toBe(SHARE);

    await complain(w1);
    await runSweeps(db);
    await runSweeps(db); // only one review per worker and skill
    const open = (await call(admin, "GET", "/v1/admin/vetting/reviews")).body;
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ source: "complaints", stillVetted: true, worker: { name: "Bayo Musa" }, vettedVia: { centre: "Ojo Painting Centre", assessor: "Kemi Bello" } });
    expect(open[0].reason).toMatch(/1 job problem .* and 1 rating of 1-2 stars in Painter/);
    expect(open[0].evidence.problems[0]).toMatchObject({ what: "No-show", hirer: "Ada Obi" });
    expect(open[0].evidence.ratings[0]).toMatchObject({ rating: 1, comment: "Could not paint a straight edge." });
    expect((await call(w1, "GET", "/v1/admin/vetting/reviews")).status).toBe(403);

    const d = await call(admin, "POST", `/v1/admin/vetting/reviews/${open[0].id}`, {
      decision: "revoke", note: "Two hirers found the work far below a vetted painter.", waitDays: 30, freeRetake: true, blameCentre: true,
    });
    expect(d.body).toMatchObject({ status: "revoked", centreResultVoided: true, clawedBackKobo: SHARE });
    expect(await avail(owner)).toBe(0);
    expect((await call(w1, "GET", "/v1/me")).body.skills.find((s: any) => s.category === "painter").vetted).toBe(false);
    expect((await db.one(`SELECT revoked_at FROM certificates WHERE assessment_id=$1`, [a1])).revoked_at).not.toBeNull();
    const told = await db.one(`SELECT body FROM notifications WHERE user_id=$1 AND ref=$2`, [w1.id, `audit-void:${a1}`]);
    expect(told.body).toMatch(/at a different centre, free of charge/);

    // The worker waits 30 days, then retakes free, somewhere else.
    const mine = (await call(w1, "GET", "/v1/assessments")).body.find((x: any) => x.id === a1);
    expect(mine).toMatchObject({ voided: true, retake: { open: false, notAtCentre: "Ojo Painting Centre", offer: { free: true } } });
    expect((await call(w1, "POST", "/v1/assessments", { category: "painter" }, idem())).body.code).toBe("retake_cooldown");
    await db.query(`UPDATE assessments SET retake_not_before = now() - interval '1 minute' WHERE id=$1`, [a1]);
    const w0 = await avail(w1);
    const re = (await call(w1, "POST", "/v1/assessments", { category: "painter" }, idem())).body;
    expect(re).toMatchObject({ feeKobo: 0, subsidyKobo: 500000 });
    expect(await avail(w1)).toBe(w0);
    const same = await call(w1, "POST", `/v1/assessments/${re.id}/book`, { centreId, slotAt: new Date(Date.now() + 40 * 60_000).toISOString() });
    expect(same.body.code).toBe("centre_excluded");
    await call(w1, "POST", `/v1/assessments/${re.id}/cancel`);
    expect(await verifyBalances(db)).toEqual([]);
  });

  it("staff can keep a badge after review; old complaints don't reopen it", async () => {
    await passAt(w2, assessor);
    await complain(w2);
    await runSweeps(db);
    const r = (await call(admin, "GET", "/v1/admin/vetting/reviews")).body.find((x: any) => x.worker.id === w2.id);
    expect((await call(admin, "GET", "/v1/admin/overview")).body.counts.vetting_reviews).toBe(1);

    // Paused while staff look: hirers and the certificate page stop showing it as valid, and it can't be re-bought.
    const skill = async () => (await call(w2, "GET", "/v1/me")).body.skills.find((s: any) => s.category === "painter");
    expect((await call(admin, "POST", `/v1/admin/vetting/reviews/${r.id}/pause`, { note: "Two hirers complained; we're calling them." })).body.paused).toBe(true);
    expect(await skill()).toMatchObject({ vetted: false, badgePaused: true });
    const certNo = (await db.one(`SELECT number FROM certificates WHERE user_id=$1 AND category='painter'`, [w2.id])).number;
    expect((await call(null, "GET", `/v1/public/certificates/${certNo}`)).body.status).toBe("paused");
    expect((await app.inject({ method: "GET", url: `/c/${certNo}` })).body).toContain("Painter certificate under review");
    expect((await call(w2, "POST", "/v1/assessments", { category: "painter" }, idem())).body.code).toBe("under_review");
    expect((await call(admin, "GET", "/v1/admin/vetting/reviews")).body.find((x: any) => x.id === r.id)).toMatchObject({ paused: true, stillVetted: true });

    expect((await call(admin, "POST", `/v1/admin/vetting/reviews/${r.id}`, { decision: "keep", note: "Hirer later said the job was mis-described." })).body.status).toBe("kept");
    expect(await skill()).toMatchObject({ vetted: true, badgePaused: false });
    expect((await call(null, "GET", `/v1/public/certificates/${certNo}`)).body.status).toBe("valid");
    await runSweeps(db);
    expect((await call(admin, "GET", "/v1/admin/vetting/reviews")).body.filter((x: any) => x.worker.id === w2.id)).toEqual([]);
    expect((await call(admin, "GET", "/v1/admin/vetting/reviews?status=kept")).body[0].decision.note).toMatch(/mis-described/);
    expect((await call(w2, "GET", "/v1/me")).body.skills.find((s: any) => s.category === "painter").vetted).toBe(true);
  });

  it("revoking a badge staff granted still makes the worker wait", async () => {
    await call(hirer, "PUT", "/v1/me/skills/tiler", { rateKobo: 300000, ...LEKKI });
    await call(admin, "POST", "/v1/admin/vetted", { userId: hirer.id, category: "tiler", action: "grant", reason: "City & Guilds tiling certificate checked by phone." });
    await call(admin, "POST", "/v1/admin/vetted", { userId: hirer.id, category: "tiler", action: "revoke", reason: "The certificate turned out to be forged.", waitDays: 90 });
    const s = (await call(hirer, "GET", "/v1/me")).body.skills.find((x: any) => x.category === "tiler");
    expect(s.vetted).toBe(false);
    expect(new Date(s.reassessAfter).getTime()).toBeGreaterThan(Date.now() + 89 * 86_400_000);
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    expect((await call(hirer, "POST", "/v1/assessments", { category: "tiler" }, idem())).body.code).toBe("retake_cooldown");
    // Granting again clears the wait.
    await call(admin, "POST", "/v1/admin/vetted", { userId: hirer.id, category: "tiler", action: "grant", reason: "Real certificate now checked with the issuer." });
    expect((await call(hirer, "GET", "/v1/me")).body.skills.find((x: any) => x.category === "tiler").reassessAfter).toBeNull();
  });

  it("false accreditation: void every pass a centre gave in a window, take paid shares back, and bar the assessor", async () => {
    const a3 = await passAt(w3, assessor);
    const a2 = (await db.one(`SELECT id FROM assessments WHERE user_id=$1 AND status='passed'`, [w2.id])).id;
    await endHold(a2);
    await endHold(a3);
    expect(await avail(owner)).toBe(2 * SHARE);
    // The owner spends it, so what's taken back becomes a debt.
    const cat = (await call(owner, "GET", "/v1/vetting/catalog")).body;
    for (const trade of ["tiler", "plumber", "electrician"]) {
      const left = await avail(owner);
      if (left === 0) break;
      const fee = cat.find((c: any) => c.category === trade).feeKobo;
      await call(owner, "PUT", `/v1/me/skills/${trade}`, { rateKobo: 300000, ...LEKKI });
      if (fee > left) await call(owner, "POST", "/v1/wallet/dev-fund", { amountKobo: fee - left });
      expect((await call(owner, "POST", "/v1/assessments", { category: trade }, idem())).status).toBe(200);
    }
    expect(await avail(owner)).toBe(0);

    const day = new Date().toISOString().slice(0, 10);
    const preview = (await call(admin, "GET", `/v1/admin/centres/${centreId}/recheck?from=${day}&to=${day}`)).body;
    expect(preview).toMatchObject({ count: 2, paidOutKobo: 2 * SHARE }); // w1's was already voided
    const v = await call(admin, "POST", `/v1/admin/centres/${centreId}/recheck`, { from: day, to: day, action: "void", note: "Mystery visits show this centre passed people who couldn't paint.", freeRetake: true });
    expect(v.body).toMatchObject({ count: 2, clawedKobo: 2 * SHARE });
    const standing = (await call(owner, "GET", `/v1/businesses/${centreId}/standing`)).body;
    expect(standing.owedKobo).toBe(2 * SHARE);
    for (const w of [w2, w3]) expect((await call(w, "GET", "/v1/me")).body.skills.find((s: any) => s.category === "painter").vetted).toBe(false);
    expect((await db.one(`SELECT body FROM notifications WHERE user_id=$1 AND ref LIKE 'recheck:%'`, [owner.id])).body).toMatch(/You owe ₦7,000/);

    // The assessor who passed them is barred everywhere.
    expect((await call(admin, "POST", `/v1/admin/assessors/${assessor.id}/ban`, { reason: "Passed painters who failed basic checks." })).body.banned).toBe(true);
    const centre = (await call(admin, "GET", `/v1/admin/centres/${centreId}`)).body;
    expect(centre.people.find((p: any) => p.userId === assessor.id)).toMatchObject({ role: "assessor", passes: 3, voided: 3, banned: { reason: "Passed painters who failed basic checks." } });
    expect((await call(owner, "POST", `/v1/businesses/${centreId}/assessors`, { phone: "08037790002" })).body.code).toBe("assessor_banned");

    // A new share pays the debt down before it reaches the wallet.
    const w4 = await onboard("08037790008", "Ngozi Uba");
    await endHold(await passAt(w4, owner));
    expect((await call(owner, "GET", `/v1/businesses/${centreId}/standing`)).body.owedKobo).toBe(SHARE);
    expect(await avail(owner)).toBe(0);
    expect(await verifyBalances(db)).toEqual([]);
  });

  it("suspension freezes shares and frees bookings; reinstatement needs every condition met and the debt repaid, then probation", async () => {
    const held = await passAt(hirer, owner); // a pass whose share is still held
    const booked = await onboard("08037790007", "Uche Eze");
    await call(booked, "PUT", "/v1/me/skills/painter", { rateKobo: 300000, ...LEKKI });
    await call(booked, "POST", "/v1/wallet/dev-fund", { amountKobo: 50_000_00 });
    const bk = (await call(booked, "POST", "/v1/assessments", { category: "painter" }, idem())).body.id;
    await call(booked, "POST", `/v1/assessments/${bk}/book`, { centreId, slotAt: new Date(Date.now() + 3 * 86_400_000).toISOString() });

    const s = await call(admin, "POST", `/v1/admin/businesses/${centreId}/review`, {
      decision: "suspend", note: "False accreditation found in audit.",
      conditions: ["Retrain or replace the assessor who passed unqualified painters", "Repay the shares taken back"],
    });
    expect(s.body).toMatchObject({ status: "suspended", conditions: [{ met: false }, { met: false }] });
    expect((await call(booked, "GET", "/v1/assessments")).body.find((x: any) => x.id === bk)).toMatchObject({ status: "paid", centre: null });
    expect((await db.one(`SELECT title FROM notifications WHERE user_id=$1 AND ref=$2`, [booked.id, `centre-suspended:${bk}`])).title).toMatch(/is cancelled/);

    const before = await avail(owner);
    await endHold(held);
    expect(await avail(owner)).toBe(before); // frozen

    const blocked = await call(admin, "POST", `/v1/admin/businesses/${centreId}/review`, { decision: "approve" });
    expect(blocked.body).toMatchObject({ code: "conditions_open", owedKobo: SHARE });
    expect(blocked.body.open).toHaveLength(2);

    const conds = (await call(owner, "GET", `/v1/businesses/${centreId}/standing`)).body.conditions;
    await call(owner, "POST", `/v1/businesses/${centreId}/conditions/${conds[0].id}`, { note: "Kemi has left; our new assessor holds a City & Guilds cert." });
    for (const c of conds) expect((await call(admin, "POST", `/v1/admin/centres/${centreId}/conditions/${c.id}`, { met: true, note: "Checked the certificate and called them." })).status).toBe(200);
    expect((await call(admin, "POST", `/v1/admin/businesses/${centreId}/review`, { decision: "approve" })).body.code).toBe("conditions_open"); // still owes

    expect((await call(owner, "POST", `/v1/businesses/${centreId}/repay`)).body.code).toBe("insufficient_funds");
    await call(owner, "POST", "/v1/wallet/dev-fund", { amountKobo: SHARE });
    expect((await call(owner, "POST", `/v1/businesses/${centreId}/repay`)).body).toEqual({ paidKobo: SHARE, owedKobo: 0 });

    const back = await call(admin, "POST", `/v1/admin/businesses/${centreId}/review`, { decision: "approve", note: "Conditions met." });
    expect(back.body).toMatchObject({ status: "approved", probationLeft: config.vetting.probationResults, suspendedAt: null });
    const paidBefore = await avail(owner);
    await runSweeps(db);
    expect(await avail(owner)).toBe(paidBefore + SHARE); // the frozen share is released

    // On probation every result is audited before the centre is paid.
    await call(booked, "POST", `/v1/assessments/${bk}/cancel`);
    const p = await passAt(booked, owner);
    expect((await db.one(`SELECT audit_status FROM assessments WHERE id=$1`, [p])).audit_status).toBe("pending");
    expect((await call(admin, "GET", `/v1/admin/centres/${centreId}`)).body.probationLeft).toBe(config.vetting.probationResults - 1);
    expect(await verifyBalances(db)).toEqual([]);
  });
});
