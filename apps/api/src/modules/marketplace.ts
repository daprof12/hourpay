import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { reviewable } from "./reviews.js";
import { rescheduleView } from "./reschedule.js";
import { ApiError, hasPhone, bad, bps, conflict, forbidden, haversineM, notFound } from "../lib/util.js";
import { mediaFor } from "./media.js";
import { requireUser } from "./auth.js";
import { assure } from "./liveness/policy.js";
import { acceptRisk } from "./liveness/risk.js";
import { draftJob } from "./ai.js";
import { engEscrow, jobEscrow, post, userAvail, type Line } from "./ledger.js";
import { assertSameCountry, browseCountry, countryClosed, countryName, countryOf, hasPlaces, HOME, requireWorkOpen, workOpen } from "../lib/countries.js";
import { rulesFor } from "../lib/rules.js";
import { amountsFor, floorFor, money } from "../lib/money.js";
import { findCity, isState, nearestPlace } from "../lib/ngLocations.js";
import { resolveSearch } from "./locations.js";
import { ensureHandle } from "./profiles.js";
import { rateGuide, trustFor, type Trust } from "./trust.js";
import { perShiftKobo, shiftAmounts } from "./work.js";
import { feesOf, JOB_FEES, type Fees } from "../lib/fees.js";
import { CASH, cashRecordFor, directSplit, inAppKobo, isDirect, payInAccount, requireDirectOk } from "./cash.js";
import { avatarUrl } from "./avatars.js";
import { balance } from "./ledger.js";
import { creatorLevels, feedScore, graduatesOf, offerFit, trainersOf } from "./ranking.js";
import { matchJob, notify, type Notice } from "./notify.js";
import { assertNoClash, blockText, bookedBlocks, clashMessage, findClash, jobBlocks, withdrawClashingOffers } from "./availability.js";

/** Gross worker pay in kobo for rate × hours × days (hours may be fractional). */
/** What one worker is paid for the whole job, before fees. Fixed price: the price, as the sum of equal daily shares. */
export const grossKobo = (rateKobo: number, hoursPerDay: number, days: number, payType = "hourly") =>
  payType === "fixed" ? perShiftKobo(rateKobo, days) * days : Math.round(rateKobo * hoursPerDay * days);
/** Lowest rate allowed: the hourly floor, or for a fixed price the floor × the hours the hirer expects (whole naira or cedis). */
export const minRateKobo = (floorKobo: number, payType: string, hoursPerDay: number, days: number) =>
  payType === "fixed" ? Math.ceil((floorKobo * hoursPerDay * days) / 100) * 100 : floorKobo;
const belowFloor = (min: number, payType: string, country: string) => bad(payType === "fixed"
  ? `That price is below the minimum wage floor for these hours (at least ${money(min, country)})`
  : "That rate is below the minimum wage floor");
export const withEmployerFee = (gross: number, fees: Fees = feesOf()) => gross + bps(gross, fees.employerBps);

export function costPreview(rateKobo: number, hoursPerDay: number, days: number, headcount: number, payType = "hourly", fees: Fees = feesOf()) {
  const gross = grossKobo(rateKobo, hoursPerDay, days, payType) * headcount;
  const fee = bps(gross, fees.employerBps);
  return { grossKobo: gross, serviceFeeKobo: fee, totalKobo: gross + fee, employerFeeBps: fees.employerBps, workerFeeBps: fees.workerBps };
}

async function requireKyc(q: Q, userId: string, level = 1) {
  const u = await q.one(`SELECT kyc_level, country FROM users WHERE id=$1`, [userId]);
  if (u && !workOpen(u.country)) throw countryClosed(u.country);
  if ((u?.kyc_level ?? 0) < level) {
    throw new ApiError(403, "kyc_required", "Verify your ID and complete a face check first", { requiredLevel: level });
  }
  return u.country as string;
}

/**
 * A custom request's skill as the hirer typed it ("sewing machine repair engineer"), tidied: single spaces, first letter
 * capital. Must be a few real words: no numbers that look like phones, no links.
 */
export function cleanCustomSkill(raw: string) {
  const s = raw.replace(/\s+/g, " ").trim();
  if (s.length < 3 || s.length > 60) throw bad("Describe the skill in 3 to 60 characters, e.g. Sewing machine repair engineer");
  if (!/[a-z]{3}/i.test(s)) throw bad("Use words to describe the skill you need");
  if (/\d{5,}|https?:|www\.|@/i.test(s)) throw bad("Remove phone numbers, links and emails from the skill name");
  return s[0].toUpperCase() + s.slice(1);
}

/** Stored state/city, or the nearest known city for jobs posted before locations existed. */
const placeOf = (j: any) => (j.state && j.city ? { state: j.state as string, city: j.city as string } : (({ state, city }) => ({ state, city }))(nearestPlace(j.lat, j.lng)));

const trustChip = (t: Trust | undefined) => (t ? { score: t.score, rehired: t.rehired, level: t.level } : null);

/** Where an offer stands: whose turn it is, how many counters are left and when it lapses. */
export const negotiation = (o: any, viewer: "worker" | "hirer", country = HOME) => ({
  round: o.round, maxRounds: rulesFor(country).maxCounterRounds, countersLeft: Math.max(0, rulesFor(country).maxCounterRounds - o.round),
  yourTurn: o.status === "pending" && o.last_actor !== viewer, expiresAt: o.expires_at,
});

/** How a job is paid: wallet (escrow) or cash/transfer straight to the worker, and a full day's split. */
function paymentView(j: any) {
  const method = j.payment_method ?? "wallet";
  const gross = grossKobo(Number(j.rate_kobo), Number(j.hours_per_day), j.days, j.pay_type);
  const day = shiftAmounts(Number(j.rate_kobo), Math.round(Number(j.hours_per_day) * 60), j.pay_type, j.days, feesOf(j));
  return {
    method, escrow: !isDirect(method),
    inAppKobo: inAppKobo(gross, method, feesOf(j)) * j.headcount, // what the hirer pays into Hourpay (cash/transfer: the 10% fee)
    perDay: isDirect(method) ? directSplit(day) : null, // per worker, for a full day
  };
}

function jobView(j: any, opts: { revealAddress: boolean; distanceM?: number; hirerTrust?: Trust; cashRecord?: { paid: number; of: number } }) {
  return {
    payment: paymentView(j),
    id: j.id, hirerId: j.hirer_id, country: j.country, countryName: countryName(j.country), category: j.category, categoryName: j.category_name, highSafety: j.high_safety,
    custom: j.category === "custom", // a skill that isn't on Hourpay's list yet; categoryName is the hirer's wording
    title: j.title, description: j.description, aiDrafted: j.ai_drafted, area: j.area, ...placeOf(j), proofRequired: !!j.proof_required,
    address: opts.revealAddress ? j.address : null, lat: opts.revealAddress ? j.lat : null, lng: opts.revealAddress ? j.lng : null,
    distanceM: opts.distanceM !== undefined && j.work_mode !== "remote" ? Math.round(opts.distanceM / 100) * 100 : undefined, // ±100 m public precision
    workMode: j.work_mode ?? "onsite", // "remote": done online, so no address, distance or door checks
    gigId: j.gig_id ?? null, // bought from this worker's gig listing
    closed: j.closed_at ? { at: j.closed_at, reason: j.removed_reason ?? null } : null, // stopped taking workers; unfilled places refunded
    payType: j.pay_type ?? "hourly", // "fixed": rateKobo is one price for the whole job (per worker), not per hour
    rateKobo: Number(j.rate_kobo), hoursPerDay: Number(j.hours_per_day), days: j.days, headcount: j.headcount, filled: j.filled,
    paymentRule: j.payment_rule, autoHours: j.auto_hours, vettedOnly: !!j.vetted_only,
    verifiedPlusOnly: config.verifiedPlusForHighSafety && !!j.high_safety, startsAt: j.starts_at, status: j.status, funded: j.status !== "draft",
    hirer: j.hirer_name !== undefined
      ? { name: j.hirer_name ?? "Hirer", kycLevel: j.hirer_kyc, rating: j.hirer_reviews ? Math.round(j.hirer_rating * 10) / 10 : null, reviews: j.hirer_reviews ?? 0, trust: trustChip(opts.hirerTrust), cashRecord: opts.cashRecord ? { paid: opts.cashRecord.paid, of: opts.cashRecord.of } : null }
      : undefined,
    cost: costPreview(Number(j.rate_kobo), Number(j.hours_per_day), j.days, j.headcount, j.pay_type, feesOf(j)),
    // Direct hire: sent to one worker, not listed publicly. The hirer sees who; the worker just sees it's for them.
    directHire: j.invited_worker_id ? { workerId: j.invited_worker_id, workerName: j.invited_name ? shortWorkerName(j.invited_name) : "Worker" } : null,
  };
}

const shortWorkerName = (n: string) => { const p = n.trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0]; };

const JOB_SELECT = `SELECT j.*, CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS category_name, c.high_safety, c.remote_ok, u.name AS hirer_name, u.kyc_level AS hirer_kyc,
                           (SELECT avg(r.rating)::float FROM reviews r WHERE r.reviewee_id=u.id AND r.direction='worker_to_hirer' AND NOT r.hidden) AS hirer_rating,
                           (SELECT count(*)::int FROM reviews r WHERE r.reviewee_id=u.id AND r.direction='worker_to_hirer' AND NOT r.hidden) AS hirer_reviews,
                           (SELECT iw.name FROM users iw WHERE iw.id=j.invited_worker_id) AS invited_name
                      FROM jobs j JOIN categories c ON c.slug=j.category JOIN users u ON u.id=j.hirer_id`;

/** Home, family and driving jobs need a Verified+ worker (Level 3). Checked when the offer is sent and again on acceptance. */
export const needsVerifiedPlus = (highSafety: boolean, workerLevel: number) => config.verifiedPlusForHighSafety && highSafety && workerLevel < 3;
const verifiedPlusError = (forHirer: boolean) => new ApiError(403, "verified_plus_required", forHirer
  ? "This worker isn't Verified+ yet. Home, family and driving jobs need a worker with two confirmed guarantors"
  : "Home, family and driving jobs need Verified+. Add two guarantors in My Profile → Verification & trust, then come back", {});

/**
 * A worker's offer on a listed job: at the posted rate (rateKobo omitted) or their counter. Used by the Apply button
 * and by auto-apply (opts.auto), so both go through the same checks: ID, vetting, Verified+, cash rules, face check.
 */
export async function makeOffer(db: Db, u: { id: string; deviceId: string }, jobId: string, rateKobo?: number, opts: { auto?: boolean } = {}) {
  const country = await requireKyc(db, u.id);
  const j = await db.one(`${JOB_SELECT} WHERE j.id=$1`, [jobId]);
  if (!j || j.status !== "live") throw notFound("Job");
  if (j.hirer_id === u.id) throw bad("You can't apply to your own job");
  assertSameCountry(country, j.country, "This job");
  if (j.invited_worker_id && j.invited_worker_id !== u.id) throw notFound("Job");
  const blocked = await db.one(`SELECT 1 FROM user_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)`, [u.id, j.hirer_id]);
  if (blocked) throw notFound("Job");
  // Nobody is booked for two things at once (availability.ts): checked before vetting, ID or a face check is asked for.
  await assertNoClash(db, u.id, jobBlocks(j), "worker");
  if (j.vetted_only) {
    const v = await db.one(`SELECT 1 FROM worker_skills WHERE user_id=$1 AND category=$2 AND vetted_until > now()`, [u.id, j.category]);
    if (!v) throw new ApiError(403, "vetting_required", "This hirer only accepts workers vetted in this trade. Get vetted from the Grow tab", { category: j.category });
  }
  if (j.high_safety) {
    const lv = await db.one(`SELECT kyc_level FROM users WHERE id=$1`, [u.id]);
    if (needsVerifiedPlus(true, lv.kyc_level)) throw verifiedPlusError(false);
  }
  if (isDirect(j.payment_method)) await requireDirectOk(db, u.id);
  // Auto-apply runs with no device in hand: it relies on the worker's last face check (within 30 days).
  await assure(db, u, j.high_safety ? "accept_high_safety" : "send_offer", opts.auto ? { newDevice: false } : {});
  const rate = rateKobo ?? Number(j.rate_kobo);
  const cat = await db.one(`SELECT rate_floor_kobo FROM categories WHERE slug=$1`, [j.category]);
  const min = minRateKobo(floorFor(cat.rate_floor_kobo, j.country), j.pay_type, Number(j.hours_per_day), j.days);
  if (rate < min) throw belowFloor(min, j.pay_type, j.country);
  const existing = await db.one(`SELECT id FROM offers WHERE job_id=$1 AND worker_id=$2`, [j.id, u.id]);
  if (existing) throw conflict("offer_exists", "You already made an offer on this job");
  const o = await db.one(
    `INSERT INTO offers (job_id, worker_id, rate_kobo, last_actor, expires_at, auto)
     VALUES ($1,$2,$3,'worker', now() + make_interval(mins => $4), $5) RETURNING *`,
    [j.id, u.id, rate, rulesFor(j.country).offerTtlMin, !!opts.auto],
  );
  const w = await db.one(`SELECT name FROM users WHERE id=$1`, [u.id]);
  await notify(db, j.hirer_id, {
    kind: "offer", ref: `offer:${o.id}:0`,
    title: `New offer on "${j.title}"`,
    body: `${shortWorkerName(w?.name ?? "A worker")} ${rate === Number(j.rate_kobo) ? "accepted your rate" : `offered ${money(rate, j.country)}${j.pay_type === "fixed" ? "" : "/h"}`}. Answer before it expires.`,
    link: "/hire",
  });
  return { id: o.id, rateKobo: Number(o.rate_kobo), status: o.status, isCounter: rate !== Number(j.rate_kobo), auto: !!opts.auto };
}

/** Confirm an engagement from an accepted offer: reserve the slot and move escrow at the agreed rate. */
async function confirmEngagement(q: Q, offerId: string, actor: "hirer" | "worker") {
  const offer = await q.one(`SELECT * FROM offers WHERE id=$1 FOR UPDATE`, [offerId]);
  const job = await q.one(`SELECT * FROM jobs WHERE id=$1 FOR UPDATE`, [offer.job_id]);
  if (job.status !== "live" || job.filled >= job.headcount) throw conflict("job_filled", "This job has already been filled");
  const gate = await q.one(`SELECT c.high_safety, u.kyc_level FROM categories c, users u WHERE c.slug=$1 AND u.id=$2`, [job.category, offer.worker_id]);
  if (needsVerifiedPlus(gate.high_safety, gate.kyc_level)) throw verifiedPlusError(true);
  // One booking per worker at a time goes through here, so two hirers accepting at once can't double-book them.
  const wk = await q.one(`SELECT name FROM users WHERE id=$1 FOR UPDATE`, [offer.worker_id]);
  await assertNoClash(q, offer.worker_id, jobBlocks(job), actor, { workerName: shortWorkerName(wk?.name ?? "This worker") });

  const hours = Number(job.hours_per_day);
  if (isDirect(job.payment_method)) await requireDirectOk(q, offer.worker_id, true);
  // Funded per worker at the posted rate; needed at the agreed rate. Cash/transfer: only the prepaid fee, or nothing.
  const slot = inAppKobo(grossKobo(Number(job.rate_kobo), hours, job.days, job.pay_type), job.payment_method, feesOf(job));
  const need = inAppKobo(grossKobo(Number(offer.rate_kobo), hours, job.days, job.pay_type), job.payment_method, feesOf(job));

  const eng = await q.one(
    `INSERT INTO engagements (job_id, offer_id, worker_id, hirer_id, rate_kobo, hours_per_day, days, qr_secret, pay_type)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [job.id, offer.id, offer.worker_id, job.hirer_id, offer.rate_kobo, hours, job.days, randomBytes(20).toString("hex"), job.pay_type],
  );
  const lines: Line[] = [
    { account: jobEscrow(job.id), amountKobo: -slot },
    { account: engEscrow(eng.id), amountKobo: need },
  ];
  if (need !== slot) lines.push({ account: userAvail(job.hirer_id), amountKobo: slot - need }); // top-up (−) or refund (+)
  if (slot || need) try {
    await post(q, { kind: "engagement_escrow", idempotencyKey: `engage:${offer.id}`, refType: "engagement", refId: eng.id, lines });
  } catch (e) {
    if (e instanceof ApiError && e.code === "insufficient_funds") {
      // The agreed rate is above what was funded: the difference comes from the wallet. Say exactly how much to transfer.
      const short = Number((e.extra as any)?.shortByKobo ?? need - slot);
      const h = await q.one(`SELECT name FROM users WHERE id=$1`, [job.hirer_id]);
      throw conflict("needs_topup", `This rate needs ${money(need - slot, job.country)} more than you funded. Add ${money(short, job.country)} to your wallet, then accept`,
        { needKobo: need - slot, shortByKobo: short, payIn: await payInAccount(q, job.hirer_id) });
    }
    throw e;
  }
  for (let i = 0; i < job.days; i++) {
    await q.query(
      `INSERT INTO shifts (engagement_id, day_index, scheduled_start) VALUES ($1,$2::int, $3::timestamptz + make_interval(days => $2::int))`,
      [eng.id, i, job.starts_at],
    );
  }
  const filled = job.filled + 1;
  await q.query(`UPDATE jobs SET filled=$2::int, status = CASE WHEN $2::int >= headcount THEN 'filled' ELSE status END WHERE id=$1`, [job.id, filled]);
  await q.query(`UPDATE offers SET status='accepted' WHERE id=$1`, [offer.id]);
  if (filled >= job.headcount) await q.query(`UPDATE offers SET status='expired' WHERE job_id=$1 AND status='pending'`, [job.id]);
  return eng;
}

export function marketplaceRoutes(app: FastifyInstance, db: Db) {
  app.post("/v1/jobs/ai-draft", { preHandler: requireUser }, async (req) => {
    const b = z.object({ category: z.string(), customSkill: z.string().optional(), prompt: z.string().trim().min(5).max(1000), area: z.string().max(80).optional() }).parse(req.body);
    const area = [b.area, countryName(await countryOf(db, req.user!.id))].filter(Boolean).join(", ");
    if (b.category === "custom") return draftJob({ categoryName: cleanCustomSkill(b.customSkill ?? ""), prompt: b.prompt, area });
    const cat = await db.one(`SELECT * FROM categories WHERE slug=$1`, [b.category]);
    if (!cat) throw bad("Unknown category");
    return draftJob({ categoryName: cat.name, prompt: b.prompt, area });
  });

  app.post("/v1/jobs", { preHandler: requireUser }, async (req) => {
    const b = z
      .object({
        category: z.string(),
        customSkill: z.string().max(200).optional(), // with category "custom": the skill in the hirer's words
        title: z.string().trim().min(5).max(80),
        description: z.string().trim().min(20).max(3000),
        aiDrafted: z.boolean().default(false),
        lat: z.number().min(-90).max(90).optional(),
        lng: z.number().min(-180).max(180).optional(),
        area: z.string().trim().max(80).default(""), // on-site: 2+ characters (checked in createJob); remote: not used
        address: z.string().trim().max(200).default(""),
        rateKobo: z.number().int().positive(),
        hoursPerDay: z.number().min(1).max(12).multipleOf(0.5),
        days: z.number().int().min(1).max(60),
        headcount: z.number().int().min(1).max(50).default(1),
        paymentRule: z.enum(["auto", "daily"]).default("auto"),
        autoHours: z.number().int().min(2).max(72).default(24),
        startsAt: z.string().datetime({ offset: true }),
        state: z.string().optional(),
        city: z.string().optional(),
        vettedOnly: z.boolean().default(false),
        payType: z.enum(["hourly", "fixed"]).default("hourly"),
        paymentMethod: z.enum(["wallet", "cash", "transfer"]).default("wallet"),
        inviteWorkerId: z.string().uuid().optional(), // direct hire from Nearby workers: only this worker sees it
        workMode: z.enum(["onsite", "remote"]).default("onsite"),
        proofRequired: z.boolean().default(false), // the worker adds an after photo or video before clocking out
      })
      .parse(req.body);
    const job = await createJob(db, req.user!, b);
    if (b.proofRequired && b.workMode !== "remote") await db.query(`UPDATE jobs SET proof_required=true WHERE id=$1`, [job.id]);
    return { ...job, proofRequired: b.proofRequired && b.workMode !== "remote", media: [] };
  });

  // Fund escrow from the wallet; the job only becomes visible to workers once funded.
  app.post("/v1/jobs/:id/fund", { preHandler: requireUser }, async (req) => fundJob(db, req.user!.id, (req.params as any).id));
  moreMarketplaceRoutes(app, db);
}

export type NewJob = {
  category: string; customSkill?: string; title: string; description: string; aiDrafted: boolean; lat?: number; lng?: number;
  area: string; address: string; rateKobo: number; hoursPerDay: number; days: number; headcount: number; paymentRule: "auto" | "daily";
  autoHours: number; startsAt: string; state?: string; city?: string; vettedOnly: boolean; payType: "hourly" | "fixed";
  paymentMethod: "wallet" | "cash" | "transfer"; inviteWorkerId?: string; workMode: "onsite" | "remote"; gigId?: string;
};

/** Where a remote job sits in reports when we don't know where its hirer is: the main city. */
const MIDDLE: Record<string, { lat: number; lng: number }> = { NG: { lat: 6.5244, lng: 3.3792 }, GH: { lat: 5.545, lng: -0.207 } };

/** Saves a draft job after every check. Used by Post a job, and by buying a worker's gig listing. */
export async function createJob(db: Db, u: { id: string; deviceId: string }, b: NewJob) {
    const country = await requireWorkOpen(db, u.id);
    const fees = rulesFor(country).fees;
    const remote = b.workMode === "remote";
    if (remote) {
      // Online work: nowhere to go, so no address, no cash and no door checks. A city is kept for reports only.
      b.area = "Remote";
      b.address = "Remote: online";
      b.paymentMethod = "wallet";
    } else {
      if (b.area.length < 2) throw bad("Add the area, e.g. Yaba");
      if (b.address.length < 5) throw bad("Add the exact address. Workers see it only after you confirm one");
    }
    if (b.inviteWorkerId) {
      // A direct hire is one worker, in a skill they have. Checked before anything is saved so the hirer can fix it.
      if (b.inviteWorkerId === u.id) throw bad("You can't hire yourself");
      if (b.category === "custom") throw bad("Pick one of this worker's skills");
      const w = await db.one(
        `SELECT u.kyc_level, u.status, u.country, c.high_safety FROM users u JOIN worker_skills ws ON ws.user_id=u.id AND ws.category=$2 JOIN categories c ON c.slug=ws.category
          WHERE u.id=$1`, [b.inviteWorkerId, b.category]);
      if (!w || w.status !== "active" || w.kyc_level < 1) throw bad("This worker doesn't offer that skill on Hourpay");
      assertSameCountry(await countryOf(db, u.id), w.country, "This worker");
      if (needsVerifiedPlus(w.high_safety, w.kyc_level)) throw verifiedPlusError(true);
      if (isDirect(b.paymentMethod)) {
        const ok = await db.one(`SELECT accepts_cash FROM users WHERE id=$1`, [b.inviteWorkerId]);
        if (!ok?.accepts_cash) throw bad("This worker doesn't take cash or transfer jobs. Pay through the Hourpay wallet");
      }
      b.headcount = 1;
      b.vettedOnly = false;
    }
    await requireKyc(db, u.id);
    if (!remote) await assure(db, u as any, "post_physical_job");
    // Custom request: a skill that isn't on the list. If the words match a listed skill, use that skill instead,
    // so workers who have it see the job.
    let customSkill: string | null = null;
    if (b.category === "custom") {
      customSkill = cleanCustomSkill(b.customSkill ?? "");
      const listed = await db.one(`SELECT slug FROM categories WHERE active AND lower(name)=lower($1)`, [customSkill]);
      if (listed) { b.category = listed.slug; customSkill = null; }
      else if (b.vettedOnly) throw bad("There's no Hourpay skills test for a custom request yet, so it can't be limited to vetted workers");
    }
    const cat = await db.one(`SELECT * FROM categories WHERE slug=$1 AND (active OR slug='custom')`, [b.category]);
    if (!cat) throw bad("Unknown or retired skill");
    if (remote && cat.high_safety) throw bad("Home, family, driving and security work can't be remote");
    if (remote && b.category !== "custom" && !cat.remote_ok) throw bad(`${cat.name} is on-site work. Choose On-site, or a skill that can be done online`);
    const floor = floorFor(cat.rate_floor_kobo, country);
    if (b.payType === "fixed") {
      // A fixed price still can't work out below the hourly floor for the hours the hirer expects.
      const min = minRateKobo(floor, "fixed", b.hoursPerDay, b.days);
      if (b.rateKobo < min) throw bad(`For ${b.hoursPerDay} h × ${b.days} day${b.days > 1 ? "s" : ""}, the price can't be below ${money(min, country)} (${money(floor, country)}/h minimum wage floor)`);
    } else if (b.rateKobo < floor) throw bad(`Rate can't be below ${money(floor, country)}/h (minimum wage floor)`);
    if (isDirect(b.paymentMethod)) {
      // Cash/transfer: paid day by day, no escrow, so it's kept to smaller days and to hirers who pay.
      b.paymentRule = "daily";
      const day = directSplit(shiftAmounts(b.rateKobo, Math.round(b.hoursPerDay * 60), b.payType, b.days, fees));
      const cap = amountsFor(country).cashDailyCapKobo;
      if (day.hirerPaysKobo > cap) throw bad(`Cash and transfer are for days up to ${money(cap, country)} per worker. Use the Hourpay wallet for this job`);
      if ((await cashRecordFor(db, [u.id])).get(u.id)?.blocked) throw conflict("cash_blocked", "Workers reported not being paid on your earlier jobs. Pay through the Hourpay wallet");
    }
    if (hasPhone(`${b.title} ${b.description}`) || /https?:\/\//.test(`${b.title} ${b.description}`)) {
      throw bad("Remove phone numbers and links from the description. Contact details are shared after you confirm a worker");
    }
    // State/city: what the hirer picked (validated), else the nearest known city to the pin.
    if (b.state && !isState(b.state, country)) throw bad(isState(b.state) ? "Choose a place in your own country" : "Unknown state");
    if (b.state && b.city && !findCity(b.state, b.city)) throw bad("Unknown city for that state");
    // No GPS pin? Then a state + city is required and the job sits at that city's centre point.
    let { lat, lng } = b;
    if (remote && (lat === undefined || lng === undefined) && !(b.state && b.city)) {
      const home = await db.one(`SELECT base_lat, base_lng FROM users WHERE id=$1`, [u.id]);
      ({ lat, lng } = home?.base_lat != null ? { lat: Number(home.base_lat), lng: Number(home.base_lng) } : MIDDLE[country] ?? MIDDLE[HOME]); // reports only
    }
    if (lat === undefined || lng === undefined) {
      const c = b.state && b.city ? findCity(b.state, b.city) : undefined;
      if (!c) throw bad("Turn on location, or choose the job's state and city");
      ({ lat, lng } = c);
    }
    const place = b.state && b.city ? { state: b.state, city: b.city } : nearestPlace(lat, lng, country);
    const j = await db.one(
      `INSERT INTO jobs (hirer_id, category, title, description, ai_drafted, lat, lng, area, address, rate_kobo, hours_per_day, days,
                         headcount, payment_rule, auto_hours, starts_at, state, city, vetted_only, custom_skill, pay_type, payment_method, invited_worker_id, work_mode, gig_id,
                         employer_fee_bps, worker_fee_bps, country)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) RETURNING id`,
      [u.id, b.category, b.title, b.description, b.aiDrafted, lat, lng, b.area, b.address, b.rateKobo, b.hoursPerDay, b.days,
        b.headcount, b.paymentRule, b.autoHours, b.startsAt, place.state, place.city, b.vettedOnly && !customSkill, customSkill, b.payType, b.paymentMethod, b.inviteWorkerId ?? null, b.workMode, b.gigId ?? null, fees.employerBps, fees.workerBps, country],
    );
    // A hirer we couldn't place yet is placed where they post on-site work.
    if (b.workMode !== "remote") await db.query(`UPDATE users SET place_at=NULL WHERE id=$1 AND (place_source IS NULL OR place_source IN ('none','chosen','job'))`, [u.id]);
    return jobView(await db.one(`${JOB_SELECT} WHERE j.id=$1`, [j.id]), { revealAddress: true });
}

/**
 * Stop a job taking more workers and give back the money for places nobody took. Call inside a transaction.
 * No one booked: the job is cancelled and all its escrow returned. Some booked: headcount shrinks to who's booked, the
 * job is "filled", and the unfilled places' escrow goes back to the hirer; booked visits carry on as normal.
 * Returns null if the job was already closed (so sweeps can run it safely more than once).
 */
export async function closeJob(q: Q, jobId: string, reason: string) {
  const j = await q.one(`SELECT * FROM jobs WHERE id=$1 FOR UPDATE`, [jobId]);
  if (!j || !["draft", "live"].includes(j.status)) return null;
  const left = await balance(q, "job", jobId, "escrow");
  if (left > 0) {
    await post(q, {
      kind: "escrow_refund", idempotencyKey: `close:${jobId}`, refType: "job", refId: jobId,
      memo: j.filled > 0 ? `Unfilled places closed: escrow returned (${reason})` : `Job closed: escrow returned (${reason})`,
      lines: [{ account: jobEscrow(jobId), amountKobo: -left }, { account: userAvail(j.hirer_id), amountKobo: left }],
    });
  }
  if (j.filled > 0) {
    await q.query(`UPDATE jobs SET status='filled', headcount=filled, closed_at=now(), removed_reason=$2 WHERE id=$1`, [jobId, reason]);
  } else {
    await q.query(`UPDATE jobs SET status='cancelled', closed_at=now(), removed_reason=$2 WHERE id=$1`, [jobId, reason]);
  }
  await q.query(`UPDATE offers SET status='expired' WHERE job_id=$1 AND status='pending'`, [jobId]);
  return {
    status: j.filled > 0 ? "filled" as const : "cancelled" as const, refundedKobo: left,
    placesClosed: j.headcount - j.filled, booked: j.filled as number, title: j.title as string, hirerId: j.hirer_id as string, wasLive: j.status === "live", country: j.country as string,
  };
}

/** Moves the job's money into escrow and lists it (or sends it to the invited worker). */
export async function fundJob(db: Db, userId: string, id: string) {
    await requireWorkOpen(db, userId);
    return db.tx(async (q) => {
      const j = await q.one(`SELECT * FROM jobs WHERE id=$1 FOR UPDATE`, [id]);
      if (!j) throw notFound("Job");
      if (j.hirer_id !== userId) throw forbidden();
      if (j.status !== "draft") return { status: j.status, alreadyFunded: true };
      const totalKobo = inAppKobo(grossKobo(Number(j.rate_kobo), Number(j.hours_per_day), j.days, j.pay_type), j.payment_method, feesOf(j)) * j.headcount;
      if (totalKobo > 0) try {
        await post(q, {
          kind: "job_funding", idempotencyKey: `fund:${id}`, refType: "job", refId: id,
          lines: [{ account: userAvail(j.hirer_id), amountKobo: -totalKobo }, { account: jobEscrow(id), amountKobo: totalKobo }],
        });
      } catch (e) {
        if (e instanceof ApiError && e.code === "insufficient_funds") {
          if (isDirect(j.payment_method)) {
            const payIn = await payInAccount(q, String(j.hirer_id)), fee = money(totalKobo, j.country);
            throw conflict("insufficient_funds", payIn ? `Transfer the ${fee} service fee to your Hourpay account, then publish` : `Add the ${fee} service fee to your wallet, then publish`, { ...e.extra, feeKobo: totalKobo, payIn });
          }
          throw conflict("insufficient_funds", "Add money to your wallet to fund this job", e.extra);
        }
        throw e;
      }
      await q.query(`UPDATE jobs SET status='live' WHERE id=$1`, [id]);
      if (j.invited_worker_id) {
        // Direct hire: the hirer's offer at the posted rate, so it's the worker's turn to accept, counter or decline.
        await q.query(
          `INSERT INTO offers (job_id, worker_id, rate_kobo, last_actor, expires_at) VALUES ($1,$2,$3,'hirer', now() + make_interval(mins => $4))`,
          [id, j.invited_worker_id, j.rate_kobo, rulesFor(j.country).offerTtlMin]);
        return { status: "live", fundedKobo: totalKobo, notify: j.invited_worker_id as string, title: j.title as string };
      }
      return { status: "live", fundedKobo: totalKobo };
    }).then(async (r: any) => {
      if (r.notify) {
        const h = await db.one(`SELECT name FROM users WHERE id=$1`, [userId]);
        await notify(db, r.notify, {
          kind: "offer", ref: `direct_hire:${id}`, outside: "always",
          title: `${h?.name ? shortWorkerName(h.name) : "A hirer"} wants to hire you`,
          body: `For "${r.title}". Open Hourpay to accept, counter or decline within 24 hours.`,
          link: `/jobs/${id}`,
        });
      }
      // A newly listed job: alert matching workers nearby and apply for those who turned on auto-apply.
      const match = r.status === "live" && !r.alreadyFunded ? await matchJob(db, id) : undefined;
      return { status: r.status, fundedKobo: r.fundedKobo, alreadyFunded: r.alreadyFunded, workersAlerted: match ? match.alerted + match.autoApplied : undefined };
    });
}

function moreMarketplaceRoutes(app: FastifyInstance, db: Db) {

  // Direct hire the worker declined or let lapse: list it for everyone (it then works like any job).
  app.patch("/v1/jobs/:id/proof", { preHandler: requireUser }, async (req) => {
    const { required } = z.object({ required: z.boolean() }).parse(req.body);
    const j = await db.one(`SELECT hirer_id, status, work_mode FROM jobs WHERE id=$1`, [(req.params as any).id]);
    if (!j || j.hirer_id !== req.user!.id) throw notFound("Job");
    if (j.work_mode === "remote") throw bad("Remote work is checked by its work log and links");
    if (!["draft", "live", "filled"].includes(j.status)) throw conflict("bad_state", "This job is closed");
    await db.query(`UPDATE jobs SET proof_required=$2 WHERE id=$1`, [(req.params as any).id, required]);
    return { proofRequired: required };
  });

  app.post("/v1/jobs/:id/open", { preHandler: requireUser }, async (req) => {
    const j = await db.one(`SELECT hirer_id, status, invited_worker_id, filled, gig_id FROM jobs WHERE id=$1`, [(req.params as any).id]);
    if (!j) throw notFound("Job");
    if (j.hirer_id !== req.user!.id) throw forbidden();
    if (!j.invited_worker_id) return { ok: true };
    if (j.gig_id) throw conflict("gig_booking", "A gig booking is only for that worker. Cancel it to get your money back, or post a job for everyone");
    if (!["draft", "live"].includes(j.status) || j.filled > 0) throw conflict("bad_state", "This job is already booked");
    await db.query(`UPDATE jobs SET invited_worker_id=NULL WHERE id=$1`, [(req.params as any).id]);
    if (j.status === "live") await matchJob(db, (req.params as any).id); // now listed for everyone: alert matching workers
    return { ok: true };
  });

  // The hirer cancels a job nobody is booked on yet. Escrow (or the prepaid fee) goes back to the wallet; open offers close.
  app.post("/v1/jobs/:id/cancel", { preHandler: requireUser }, async (req) => {
    const id = (req.params as any).id;
    return db.tx(async (q) => {
      const j = await q.one(`SELECT * FROM jobs WHERE id=$1 FOR UPDATE`, [id]);
      if (!j) throw notFound("Job");
      if (j.hirer_id !== req.user!.id) throw forbidden();
      if (!["draft", "live"].includes(j.status)) throw conflict("bad_state", `This job is ${j.status}`);
      // Someone is booked: close the places still open and refund them. Booked visits carry on (cancel those in Visits).
      return (await closeJob(q, id, "Cancelled by the hirer"))!;
    });
  });

  // The worker card for "Hire" on Nearby workers: their skills and rates, for a job sent only to them.
  app.get("/v1/workers/:id/hire-card", { preHandler: requireUser }, async (req) => {
    const id = (req.params as any).id;
    const u = await db.one(`SELECT id, name, kyc_level, status, avatar_at, accepts_cash FROM users WHERE id=$1`, [id]);
    if (!u || u.status !== "active" || u.kyc_level < 1 || u.id === req.user!.id) throw notFound("Worker");
    const skills = await db.query(
      `SELECT ws.category, c.name, ws.rate_kobo, ws.vetted_until, c.high_safety FROM worker_skills ws JOIN categories c ON c.slug=ws.category
        WHERE ws.user_id=$1 AND c.active ORDER BY c.name`, [id]);
    if (!skills.length) throw notFound("Worker");
    return {
      id: u.id, name: u.name ? shortWorkerName(u.name) : "Worker", avatarUrl: avatarUrl(u.id, u.avatar_at), kycLevel: u.kyc_level, acceptsCash: !!u.accepts_cash,
      skills: skills.map((s) => ({ category: s.category, categoryName: s.name, rateKobo: Number(s.rate_kobo), vetted: !!s.vetted_until && new Date(s.vetted_until) > new Date(),
        highSafety: !!s.high_safety, needsVerifiedPlus: needsVerifiedPlus(s.high_safety, u.kyc_level) })),
    };
  });

  app.get("/v1/jobs/mine", { preHandler: requireUser }, async (req) => {
    const rows = await db.query(
      `SELECT x.*,
              (SELECT count(*)::int FROM offers o WHERE o.job_id=x.id AND o.status='pending' AND o.expires_at > now()) AS n,
              (SELECT count(*)::int FROM offers o WHERE o.job_id=x.id AND o.status='pending' AND o.expires_at > now() AND o.last_actor='worker') AS waiting,
              (SELECT count(*)::int FROM offers o WHERE o.job_id=x.id) AS total,
              (SELECT CASE WHEN o.status='pending' AND o.expires_at < now() THEN 'expired' ELSE o.status END || ':' || o.last_actor
                 FROM offers o WHERE o.job_id=x.id AND o.worker_id=x.invited_worker_id) AS invite
         FROM (${JOB_SELECT} WHERE j.hirer_id=$1) x ORDER BY x.created_at DESC`,
      [req.user!.id],
    );
    // pendingOffers: still open; offersWaiting: the worker made the last move, so it's the hirer's turn; offersTotal: ever made.
    // invite: for a direct hire, where the request to the worker stands (pending · their turn or mine, declined, expired, accepted).
    return rows.map((r) => {
      const [st, last] = r.invite ? String(r.invite).split(":") : [null, null];
      return { ...jobView(r, { revealAddress: true }), pendingOffers: r.n, offersWaiting: r.waiting, offersTotal: r.total,
        invite: r.invited_worker_id ? { status: st ?? "not_sent", turn: st === "pending" ? (last === "hirer" ? "worker" : "hirer") : null } : null };
    });
  });

  // Hire nav badge: offers across all my jobs waiting for my answer.
  app.get("/v1/offers/waiting", { preHandler: requireUser }, async (req) => {
    const r = await db.one(
      `SELECT count(*)::int AS n FROM offers o JOIN jobs j ON j.id=o.job_id
        WHERE j.hirer_id=$1 AND j.status='live' AND o.status='pending' AND o.expires_at > now() AND o.last_actor='worker'`, [req.user!.id]);
    return { count: r.n };
  });

  app.get("/v1/jobs/:id", { preHandler: requireUser }, async (req) => {
    const j = await db.one(`${JOB_SELECT} WHERE j.id=$1`, [(req.params as any).id]);
    if (!j) throw notFound("Job");
    const engaged = await db.one(`SELECT 1 FROM engagements WHERE job_id=$1 AND worker_id=$2`, [j.id, req.user!.id]);
    if (j.status === "draft" && j.hirer_id !== req.user!.id) throw notFound("Job");
    if (j.invited_worker_id && j.hirer_id !== req.user!.id && j.invited_worker_id !== req.user!.id && !engaged) throw notFound("Job");
    const myOffer = await db.one(`SELECT id, rate_kobo, status, last_actor, round, expires_at FROM offers WHERE job_id=$1 AND worker_id=$2`, [j.id, req.user!.id]);
    const trust = await trustFor(db, [j.hirer_id], "hirer");
    return {
      ...jobView(j, { revealAddress: j.hirer_id === req.user!.id || !!engaged, hirerTrust: trust.get(j.hirer_id) }),
      myOffer: myOffer ? { ...myOffer, rate_kobo: Number(myOffer.rate_kobo), ...negotiation(myOffer, "worker", j.country) } : null,
      maxCounterRounds: rulesFor(j.country).maxCounterRounds,
      // For a worker deciding whether to apply: are they booked then already?
      scheduleClash: j.hirer_id !== req.user!.id && !engaged && !myOffer && j.status === "live" ? await clashMessage(db, req.user!.id, jobBlocks(j)) : null,
      rateGuide: j.pay_type === "fixed" ? null : await rateGuide(db, j.category, placeOf(j).state, j.country), // guidance is per hour
      media: (await mediaFor(db, "job", [j.id], { [j.hirer_id]: "hirer" })).get(j.id) ?? [],
    };
  });

  // Worker feed: funded jobs either near them ("Near me", the default) or in the states/cities they chose.
  // Jobs in the worker's own skills come first (matchesSkill), then every other job around them; each group nearest first.
  // Remote jobs show to every worker who can do them, wherever they are (?work=remote|onsite filters).
  // Order: a direct hire for me first, then feedScore (ranking.ts), with the reasons the worker sees.
  app.get("/v1/feed", { preHandler: requireUser }, async (req) => {
    const qq = (req.query ?? {}) as Record<string, unknown>;
    // My own country's jobs, or another country's to look at (?country=): those have no distance from me.
    const { country, abroad } = await browseCountry(db, req.user!.id, qq.country);
    const { work } = z.object({ work: z.enum(["all", "onsite", "remote"]).default("all") }).parse({ work: qq.work ?? undefined });
    const me = req.user!.id;
    let s: Awaited<ReturnType<typeof resolveSearch>> | null = null;
    if (!abroad && hasPlaces(country)) try { s = await resolveSearch(db, me, { ...qq, work: undefined }); } catch (e) {
      // No location yet: a remote-only feed doesn't need one.
      if (!(work === "remote" && e instanceof ApiError)) throw e;
    }
    const skills = await db.query(`SELECT category, rate_kobo, vetted_until FROM worker_skills WHERE user_id=$1`, [me]);
    const cats = new Map(skills.map((x) => [x.category as string, Number(x.rate_kobo) || 0]));
    const vetted = new Set(skills.filter((x) => x.vetted_until && new Date(x.vetted_until) > new Date()).map((x) => x.category as string));
    const rows = await db.query(
      `${JOB_SELECT} WHERE j.status='live' AND j.country=$2 AND u.status='active' AND j.hirer_id <> $1
          AND (j.invited_worker_id IS NULL OR j.invited_worker_id = $1)
          AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=j.hirer_id) OR (b.blocker_id=j.hirer_id AND b.blocked_id=$1))
        ORDER BY j.created_at DESC LIMIT 500`,
      [me, country],
    );
    const { pay } = z.object({ pay: z.enum(["all", "wallet", "direct"]).default("all") }).parse({ pay: qq.pay ?? undefined });
    if (pay !== "all") for (let i = rows.length - 1; i >= 0; i--) if (isDirect(rows[i].payment_method) !== (pay === "direct")) rows.splice(i, 1);
    const offers = await db.query(`SELECT id, job_id, status, rate_kobo, last_actor, round, expires_at FROM offers WHERE worker_id=$1`, [me]);
    const offerBy = new Map(offers.map((o) => [o.job_id, { ...o, rate_kobo: Number(o.rate_kobo), ...negotiation(o, "worker", country) }]));
    const found = rows
      .filter((j) => work === "all" || (j.work_mode ?? "onsite") === work)
      .map((j) => {
        const remote = j.work_mode === "remote";
        // Remote jobs show wherever the worker is; a direct hire for me shows wherever I'm searching.
        const m = remote || abroad || !hasPlaces(country) ? { d: undefined } : s ? s.matches(j.lat, j.lng, placeOf(j)) : null;
        return { j, remote, m: !m && j.invited_worker_id === me ? { d: undefined } : m };
      })
      .filter((x): x is { j: any; remote: boolean; m: { d: number | undefined } } => !!x.m)
      // Remote jobs nationwide would flood the feed: keep those in my skills, sent to me, or in skills done online.
      .filter((x) => !x.remote || abroad || cats.has(x.j.category) || x.j.invited_worker_id === me || x.j.category === "custom" || x.j.remote_ok)
      .map((x) => ({ ...x, mine: cats.has(x.j.category) }))
      .sort((a, b) => Number(b.mine) - Number(a.mine) || (a.m.d ?? 0) - (b.m.d ?? 0))
      .slice(0, 200);
    const hirers = found.map(({ j }) => j.hirer_id);
    const [trust, creators, trainers, booked] = await Promise.all([trustFor(db, hirers, "hirer"), creatorLevels(db, hirers), trainersOf(db, me), bookedBlocks(db, [me])]);
    const myBooked = booked.get(me) ?? [];
    const now = Date.now();
    const picked = found
      .map((x) => {
        const j = x.j;
        const perHour = j.pay_type === "fixed" ? Number(j.rate_kobo) / Math.max(1, Number(j.hours_per_day) * j.days) : Number(j.rate_kobo);
        const clash = offerBy.has(j.id) ? null : findClash(jobBlocks(j), myBooked);
        const r = feedScore({
          weights: rulesFor(country).matching,
          clash: clash ? `Clashes with your booking on ${blockText(clash.theirs).split(",")[0]}` : undefined,
          mine: x.mine, remote: x.remote, distanceM: x.m.d, radiusKm: s?.radiusKm ?? 10, payPerHourKobo: perHour, myRateKobo: cats.get(j.category) || undefined,
          hirerTrust: trust.get(j.hirer_id)?.score ?? 0, creator: creators.get(j.hirer_id)?.level ?? null,
          ageH: (now - new Date(j.created_at).getTime()) / 3_600_000, vettedOnlyBlocked: !!j.vetted_only && !vetted.has(j.category),
          trainedByHirer: trainers.has(j.hirer_id), remoteSkill: x.mine, // remote jobs outside my skills still show, lower down
        });
        return { ...x, r, clash };
      })
      .sort((a, b) => Number(b.j.invited_worker_id === me) - Number(a.j.invited_worker_id === me) || b.r.score - a.r.score || (a.m.d ?? 1e12) - (b.m.d ?? 1e12))
      .slice(0, 60);
    const cash = await cashRecordFor(db, picked.filter(({ j }) => isDirect(j.payment_method)).map(({ j }) => j.hirer_id));
    return picked.map(({ j, m, mine, r, clash }) => ({
      ...jobView(j, { revealAddress: false, distanceM: m.d, hirerTrust: trust.get(j.hirer_id), cashRecord: isDirect(j.payment_method) ? cash.get(j.hirer_id) ?? { paid: 0, of: 0 } : undefined }),
      matchesSkill: mine, myOffer: offerBy.get(j.id) ?? null, busyThen: !!clash,
      rank: { score: r.score, reasons: j.invited_worker_id === me ? ["Sent to you directly", ...r.reasons].slice(0, 3) : r.reasons },
      hirerCreator: creators.get(j.hirer_id)?.level ?? null,
    }));
  });

  // Worker: accept at the posted rate (omit rateKobo) or counter with their own rate.
  app.post("/v1/jobs/:id/offers", { preHandler: requireUser }, async (req) => {
    const { rateKobo } = z.object({ rateKobo: z.number().int().positive().optional() }).parse(req.body ?? {});
    return makeOffer(db, req.user!, (req.params as any).id, rateKobo);
  });

  // The worker withdraws an offer the hirer hasn't answered (e.g. one auto-apply sent).
  app.post("/v1/offers/:id/withdraw", { preHandler: requireUser }, async (req) => {
    const o = await db.one(`SELECT id, worker_id, status FROM offers WHERE id=$1`, [(req.params as any).id]);
    if (!o) throw notFound("Offer");
    if (o.worker_id !== req.user!.id) throw forbidden();
    if (o.status !== "pending") throw conflict("offer_closed", "This offer is no longer open");
    await db.query(`DELETE FROM offers WHERE id=$1`, [o.id]); // gone, so they can apply again later
    return { status: "withdrawn" };
  });

  app.get("/v1/jobs/:id/offers", { preHandler: requireUser }, async (req) => {
    const j = await db.one(
      `SELECT j.hirer_id, j.rate_kobo, j.lat, j.lng, j.work_mode, j.country, CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS category_name
         FROM jobs j JOIN categories c ON c.slug=j.category WHERE j.id=$1`, [(req.params as any).id]);
    if (!j) throw notFound("Job");
    if (j.hirer_id !== req.user!.id) throw forbidden();
    const rows = await db.query(
      `SELECT o.*, u.name AS worker_name, u.kyc_level, u.avatar_at,
              (SELECT ws.vetted_until FROM worker_skills ws JOIN jobs jj ON jj.id=o.job_id WHERE ws.user_id=o.worker_id AND ws.category=jj.category AND ws.vetted_until > now()) AS vetted_until,
              (SELECT count(*)::int FROM shifts s JOIN engagements e ON e.id=s.engagement_id
                WHERE e.worker_id=o.worker_id AND s.status='approved') AS shifts_done,
              (SELECT count(DISTINCT e.id)::int FROM shifts s JOIN engagements e ON e.id=s.engagement_id
                WHERE e.worker_id=o.worker_id AND s.status='approved') AS jobs_done,
              (SELECT avg(r.rating)::float FROM reviews r WHERE r.reviewee_id=o.worker_id AND r.direction='hirer_to_worker' AND NOT r.hidden) AS rating,
              (SELECT count(*)::int FROM reviews r WHERE r.reviewee_id=o.worker_id AND r.direction='hirer_to_worker' AND NOT r.hidden) AS reviews,
              (SELECT count(DISTINCT e.id)::int FROM engagements e WHERE e.worker_id=o.worker_id AND e.hirer_id=$2 AND e.status <> 'cancelled') AS worked_for_you,
              u.base_lat, u.base_lng, u.handle, u.profile_public
         FROM offers o JOIN users u ON u.id=o.worker_id WHERE o.job_id=$1 ORDER BY o.created_at`,
      [(req.params as any).id, j.hirer_id],
    );
    for (const o of rows) if (o.profile_public && o.worker_name && !o.handle) o.handle = await ensureHandle(db, o.worker_id);
    const trust = await trustFor(db, rows.map((o) => o.worker_id), "worker");
    const grads = await graduatesOf(db, j.hirer_id, rows.map((o) => o.worker_id));
    // Best fit first (trust, vetting, rating, history with you), never cheapest first. Ties keep who applied first.
    const fit = new Map(rows.map((o) => [o.id, offerFit({
      rules: rulesFor(j.country).matching,
      trust: trust.get(o.worker_id)?.score ?? 0, vetted: !!o.vetted_until, rating: o.reviews ? o.rating : null, reviews: o.reviews, jobsDone: o.jobs_done,
      workedForYou: o.worked_for_you, trainedByYou: grads.has(o.worker_id), remote: j.work_mode === "remote",
      distanceM: o.base_lat != null ? haversineM(Number(o.base_lat), Number(o.base_lng), j.lat, j.lng) : undefined,
      overPostedPct: Math.max(0, (Number(o.rate_kobo) - Number(j.rate_kobo)) / Number(j.rate_kobo)), categoryName: j.category_name ?? "this skill",
    })]));
    rows.sort((a, b) => fit.get(b.id)!.score - fit.get(a.id)!.score);
    return rows.map((o) => ({
      fit: fit.get(o.id)!, trainedByYou: grads.has(o.worker_id),
      trust: trustChip(trust.get(o.worker_id)), ...negotiation(o, "hirer", j.country),
      id: o.id, workerId: o.worker_id, workerName: o.worker_name ?? "Worker", avatarUrl: avatarUrl(o.worker_id, o.avatar_at), kycLevel: o.kyc_level, shiftsDone: o.shifts_done,
      rateKobo: Number(o.rate_kobo), deltaKobo: Number(o.rate_kobo) - Number(j.rate_kobo), round: o.round,
      lastActor: o.last_actor, status: o.status === "pending" && new Date(o.expires_at) < new Date() ? "expired" : o.status, expiresAt: o.expires_at, vettedUntil: o.vetted_until ?? null,
      jobsDone: o.jobs_done, rating: o.reviews ? Math.round(o.rating * 10) / 10 : null, reviews: o.reviews, handle: o.profile_public ? o.handle ?? null : null,
    }));
  });

  // Either side responds to the other's latest proposal.
  app.post("/v1/offers/:id/respond", { preHandler: requireUser }, async (req) => {
    const b = z.object({ action: z.enum(["accept", "counter", "decline"]), rateKobo: z.number().int().positive().optional() }).parse(req.body);
    const u = req.user!;
    const o = await db.one(`SELECT o.*, j.hirer_id FROM offers o JOIN jobs j ON j.id=o.job_id WHERE o.id=$1`, [(req.params as any).id]);
    if (!o) throw notFound("Offer");
    const actor = o.hirer_id === u.id ? "hirer" : o.worker_id === u.id ? "worker" : null;
    if (!actor) throw forbidden();
    if (o.status !== "pending") throw conflict("offer_closed", "This offer is no longer open");
    if (new Date(o.expires_at) < new Date()) {
      if (b.action === "decline") { await db.query(`UPDATE offers SET status='expired' WHERE id=$1`, [o.id]); return { status: "expired" }; }
      throw conflict("offer_expired", "This offer has expired");
    }
    if (b.action !== "decline" && o.last_actor === actor) throw conflict("not_your_turn", "Waiting for the other side to respond");
    // Checked before the face check so nobody does one for an offer that can't go through.
    if (b.action === "accept") {
      const gate = await db.one(`SELECT c.high_safety, w.kyc_level FROM jobs j JOIN categories c ON c.slug=j.category JOIN users w ON w.id=$2 WHERE j.id=$1`, [o.job_id, o.worker_id]);
      if (needsVerifiedPlus(gate.high_safety, gate.kyc_level)) throw verifiedPlusError(actor === "hirer");
      const cj = await db.one(`SELECT j.starts_at, j.hours_per_day, j.days, j.work_mode, j.pay_type, j.country, w.name FROM jobs j JOIN users w ON w.id=$2 WHERE j.id=$1`, [o.job_id, o.worker_id]);
      await assertNoClash(db, o.worker_id, jobBlocks(cj), actor, { workerName: shortWorkerName(cj.name ?? "This worker") });
    }
    // A direct hire's first answer from the worker gets the same checks as making an offer on a listed job.
    if (actor === "worker" && b.action !== "decline" && o.round === 0 && o.last_actor === "hirer") {
      const dj = await db.one(`SELECT j.payment_method, c.high_safety FROM jobs j JOIN categories c ON c.slug=j.category WHERE j.id=$1`, [o.job_id]);
      await requireKyc(db, u.id);
      if (isDirect(dj.payment_method)) await requireDirectOk(db, u.id);
      await assure(db, u, dj.high_safety ? "accept_high_safety" : "send_offer");
    }
    // Accepting needs a face check only on a new device or when acceptRisk finds something off. Countering never does.
    if (actor === "hirer" && b.action === "accept") {
      const riskReason = await acceptRisk(db, u.id);
      await assure(db, u, "confirm_engagement", riskReason ? { riskFlag: true, riskReason } : {});
    }

    // Tell the other side what happened. Workers land on the job; hirers on My jobs.
    const info = await db.one(`SELECT j.title, j.pay_type, j.country, h.name AS hirer_name, w.name AS worker_name FROM jobs j JOIN users h ON h.id=j.hirer_id JOIN users w ON w.id=$2 WHERE j.id=$1`, [o.job_id, o.worker_id]);
    const otherId = actor === "hirer" ? o.worker_id : o.hirer_id;
    const myName = shortWorkerName(actor === "hirer" ? info.hirer_name ?? "The hirer" : info.worker_name ?? "The worker");
    const linkFor = (to: "hirer" | "worker") => (to === "worker" ? `/jobs/${o.job_id}` : "/hire");
    const tell = (title: string, body: string, extra: Partial<Notice> = {}) =>
      notify(db, otherId, { kind: "offer", ref: `offer:${o.id}:${b.action}:${o.round}`, title, body, link: linkFor(actor === "hirer" ? "worker" : "hirer"), ...extra });

    if (b.action === "decline") {
      await db.query(`UPDATE offers SET status='declined' WHERE id=$1`, [o.id]);
      // A gig booking the worker turned down: it was only ever for them, so close it and refund the hirer now.
      const gig = actor === "worker" ? await db.one(`SELECT gig_id FROM jobs WHERE id=$1 AND gig_id IS NOT NULL AND filled=0`, [o.job_id]) : null;
      const closed = gig ? await db.tx((q) => closeJob(q, o.job_id, "The worker declined the gig booking")) : null;
      if (closed) {
        await tell(`Gig booking declined: "${info.title}"`, `${myName} can't take this one. ${money(closed.refundedKobo, info.country)} is back in your wallet. Other gigs are in Hire → Nearby → Gigs.`, { kind: "payment", link: "/hire/workers?view=gigs", outside: "always" });
        return { status: "declined", refundedKobo: closed.refundedKobo };
      }
      await tell(`Offer declined: "${info.title}"`, `${myName} declined. ${actor === "hirer" ? "Other jobs are waiting in Find work." : "Other workers can still offer."}`);
      return { status: "declined" };
    }
    if (b.action === "counter") {
      if (!b.rateKobo) throw bad("Enter your counter rate");
      const cj = await db.one(`SELECT j.pay_type, j.hours_per_day, j.days, j.country, c.rate_floor_kobo FROM jobs j JOIN categories c ON c.slug=j.category WHERE j.id=$1`, [o.job_id]);
      const cmin = minRateKobo(floorFor(cj.rate_floor_kobo, cj.country), cj.pay_type, Number(cj.hours_per_day), cj.days);
      if (b.rateKobo < cmin) throw belowFloor(cmin, cj.pay_type, cj.country);
      if (o.round >= rulesFor(cj.country).maxCounterRounds) throw conflict("max_rounds", "No more counters. Accept or decline");
      await db.query(
        `UPDATE offers SET rate_kobo=$2, round=round+1, last_actor=$3, expires_at = now() + make_interval(mins => $4) WHERE id=$1`,
        [o.id, b.rateKobo, actor, rulesFor(cj.country).offerTtlMin],
      );
      await tell(`New counter on "${info.title}"`, `${myName} countered at ${money(b.rateKobo, info.country)}${info.pay_type === "fixed" ? "" : "/h"}. Accept, counter or decline before it expires.`);
      return { status: "pending", rateKobo: b.rateKobo, round: o.round + 1 };
    }
    const eng = await db.tx((q) => confirmEngagement(q, o.id, actor));
    // Their other offers for the same time can't go ahead now: withdraw them, and tell those hirers.
    const bj = await db.one(`SELECT starts_at, hours_per_day, days, work_mode, pay_type, country FROM jobs WHERE id=$1`, [o.job_id]);
    const withdrawn = await withdrawClashingOffers(db, o.worker_id, jobBlocks(bj), (hirerId, title) => notify(db, hirerId, {
      kind: "offer", ref: `busy:${eng.id}:${title}`, title: `${shortWorkerName(info.worker_name ?? "A worker")} is no longer available`,
      body: `They were booked for another job at the same time, so their offer on "${title}" is withdrawn. Other offers are in My jobs.`, link: "/hire",
    }));
    await notify(db, o.worker_id, {
      kind: "booked", ref: `booked:${eng.id}`, outside: "always",
      title: `You're booked: "${info.title}"`, body: `The address and schedule are in Work. Chat with the hirer any time from the job.${withdrawn ? ` We withdrew your ${withdrawn === 1 ? "other offer" : `${withdrawn} other offers`} for the same time.` : ""}`, link: "/work",
    });
    await notify(db, o.hirer_id, {
      kind: "booked", ref: `booked:${eng.id}`,
      title: `${shortWorkerName(info.worker_name ?? "Your worker")} is booked`, body: `For "${info.title}". See the visit in Visits.`, link: "/work",
    });
    return { status: "accepted", engagementId: eng.id };
  });

  app.get("/v1/engagements", { preHandler: requireUser }, async (req) => {
    const rows = await db.query(
      `SELECT e.*, j.title, j.area, j.address, j.lat, j.lng, j.payment_rule, j.payment_method, j.work_mode, j.category, ${JOB_FEES}, CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS category_name, c.high_safety,
              w.name AS worker_name, w.phone AS worker_phone, w.avatar_at AS worker_avatar_at, h.name AS hirer_name, h.phone AS hirer_phone, h.avatar_at AS hirer_avatar_at
         FROM engagements e JOIN jobs j ON j.id=e.job_id JOIN categories c ON c.slug=j.category
         JOIN users w ON w.id=e.worker_id JOIN users h ON h.id=e.hirer_id
        WHERE e.worker_id=$1 OR e.hirer_id=$1 ORDER BY e.created_at DESC`,
      [req.user!.id],
    );
    const out = [];
    for (const e of rows) {
      const shifts = await db.query(
        `SELECT s.*, hs.id AS handshake_id, hs.status AS handshake_status FROM shifts s
           LEFT JOIN LATERAL (SELECT * FROM handshakes h WHERE h.shift_id=s.id ORDER BY created_at DESC LIMIT 1) hs ON true
          WHERE s.engagement_id=$1 ORDER BY s.day_index`,
        [e.id],
      );
      const role = e.worker_id === req.user!.id ? "worker" : "hirer";
      const moves = await rescheduleView(db, shifts.map((s) => s.id), role);
      const reviews = await db.query(`SELECT reviewer_id, rating, comment, created_at, hidden FROM reviews WHERE engagement_id=$1`, [e.id]);
      const mine = reviews.find((r) => r.reviewer_id === req.user!.id);
      const theirs = reviews.find((r) => r.reviewer_id !== req.user!.id && !r.hidden);
      out.push({
        id: e.id, jobId: e.job_id, workerId: e.worker_id, role, status: e.status, title: e.title, category: e.category, categoryName: e.category_name, highSafety: e.high_safety,
        area: e.area, address: e.work_mode === "remote" ? null : e.address, lat: e.work_mode === "remote" ? null : e.lat, lng: e.work_mode === "remote" ? null : e.lng, paymentRule: e.payment_rule, workMode: e.work_mode ?? "onsite",
        paymentMethod: e.payment_method,
        rateKobo: Number(e.rate_kobo), hoursPerDay: Number(e.hours_per_day), days: e.days, payType: e.pay_type ?? "hourly",
        counterparty: role === "worker" ? { name: e.hirer_name ?? "Hirer", avatarUrl: avatarUrl(e.hirer_id, e.hirer_avatar_at) } : { name: e.worker_name ?? "Worker", avatarUrl: avatarUrl(e.worker_id, e.worker_avatar_at) },
        shifts: shifts.map((s) => ({
          id: s.id, dayIndex: s.day_index, scheduledStart: s.scheduled_start, status: s.status, clockInAt: s.clock_in_at,
          clockOutAt: s.clock_out_at, billableMinutes: s.billable_minutes, autoApproveAt: s.auto_approve_at,
          handshakeId: s.handshake_id, handshakeStatus: s.handshake_status, workLog: s.work_log ?? null, workLinks: s.work_links ?? [],
          reschedule: moves.get(s.id) ?? null,
          ...(isDirect(e.payment_method) ? {
            hirerPaidAt: s.hirer_paid_at, workerReceivedAt: s.worker_received_at, payProblemAt: s.pay_problem_at,
            due: s.billable_minutes != null ? directSplit(shiftAmounts(Number(e.rate_kobo), s.billable_minutes, e.pay_type, e.days, feesOf(e))) : null,
          } : {}),
        })),
        // Reviews open when the whole job is over (no day still to come or unsettled) and at least one day was paid;
        // changeable for 7 days. reviewAfter: a day is paid but more are still to come.
        canReview: reviewable(shifts) && (!mine || Date.now() - new Date(mine.created_at).getTime() < 7 * 86_400_000),
        reviewAfter: !reviewable(shifts) && shifts.some((s) => s.status === "approved") ? "job_end" : null,
        clockInOpensMin: config.clockInEarlyMin,
        myReview: mine ? { rating: mine.rating, comment: mine.comment } : null,
        reviewOfMe: theirs ? { rating: theirs.rating, comment: theirs.comment } : null,
      });
    }
    return out;
  });
}
