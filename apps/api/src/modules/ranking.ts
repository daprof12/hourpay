import type { Q } from "../db.js";
import { config } from "../config.js";
import type { Weights } from "../lib/rules.js";

/**
 * How Hourpay orders things, in one place (docs/20-online-gigs-and-matching.md explains each choice):
 *  - feedScore: the jobs a worker sees, after direct hires and jobs in their own skills.
 *  - offerFit: the offers and candidates a hirer sees on a job.
 *  - creatorLevels: hirers who create the most paid work, shown with a badge and in the impact report.
 * Every score comes with plain-language reasons, so people can see why something is shown first.
 * Price never wins on its own: a cheaper counter-offer only loses a few points, it never pushes trust aside.
 */

export type CreatorLevel = { level: "gold" | "silver" | "bronze" | null; hours90: number; workers90: number; firstJobs: number; next: { level: string; hours: number; workers: number } | null };

/** Job-creator levels from paid work in the last 90 days: hours paid and different people hired. */
export const CREATOR_TIERS = [
  { level: "gold", hours: 500, workers: 15 },
  { level: "silver", hours: 100, workers: 5 },
  { level: "bronze", hours: 20, workers: 2 },
] as const;

const PAID_MINUTES = `CASE WHEN e.pay_type='fixed' THEN round(e.hours_per_day * 60) ELSE COALESCE(s.billable_minutes, 0) END`;

export async function creatorLevels(q: Pick<Q, "query">, hirerIds: string[]): Promise<Map<string, CreatorLevel>> {
  const out = new Map<string, CreatorLevel>();
  const ids = [...new Set(hirerIds)];
  if (!ids.length) return out;
  const rows = await q.query(
    `SELECT e.hirer_id,
            COALESCE(sum(${PAID_MINUTES}) FILTER (WHERE s.approved_at > now() - interval '90 days'), 0)::float / 60 AS hours90,
            count(DISTINCT e.worker_id) FILTER (WHERE s.approved_at > now() - interval '90 days')::int AS workers90,
            count(DISTINCT e.worker_id) FILTER (WHERE s.approved_at = (
              SELECT min(s2.approved_at) FROM shifts s2 JOIN engagements e2 ON e2.id=s2.engagement_id WHERE e2.worker_id=e.worker_id AND s2.status='approved'))::int AS first_jobs
       FROM shifts s JOIN engagements e ON e.id=s.engagement_id
      WHERE s.status='approved' AND e.hirer_id = ANY($1::uuid[])
      GROUP BY e.hirer_id`, [ids]);
  for (const id of ids) {
    const r = rows.find((x) => x.hirer_id === id);
    const hours90 = Math.round(Number(r?.hours90 ?? 0) * 10) / 10, workers90 = Number(r?.workers90 ?? 0);
    const tier = CREATOR_TIERS.find((t) => hours90 >= t.hours && workers90 >= t.workers);
    const nextTier = [...CREATOR_TIERS].reverse().find((t) => !(hours90 >= t.hours && workers90 >= t.workers));
    out.set(id, {
      level: tier?.level ?? null, hours90, workers90, firstJobs: Number(r?.first_jobs ?? 0),
      next: nextTier && (!tier || CREATOR_TIERS.indexOf(nextTier) < CREATOR_TIERS.indexOf(tier)) ? { ...nextTier } : null,
    });
  }
  return out;
}

const CREATOR_POINTS = { gold: 6, silver: 4, bronze: 2 } as const;
const km = (m: number) => (m < 1000 ? "Under 1 km away" : `${(m / 1000).toFixed(1)} km away`);

/**
 * A job's place in a worker's feed, 0–100, with up to three reasons. Inputs the caller already has:
 * whether it's in their skills, distance (on-site) or remote, pay against their own rate, the hirer's Trust Score and
 * job-creator level, how fresh it is, whether it's limited to vetted workers they aren't, and whether they trained
 * with this hirer.
 */
export function feedScore(x: {
  mine: boolean; remote: boolean; distanceM?: number; radiusKm: number; payPerHourKobo: number; myRateKobo?: number;
  hirerTrust: number; creator: CreatorLevel["level"]; ageH: number; vettedOnlyBlocked: boolean; trainedByHirer: boolean; remoteSkill: boolean;
  /** How much distance, trust and pay count in this country (Admin → Settings). */
  weights?: Weights;
  /** Set when the worker is already booked at that time: they can't take it, so it sinks, with the reason first. */
  clash?: string;
}) {
  const reasons: string[] = [], w = x.weights ?? config.matching;
  let s = 0;
  if (x.mine) { s += 35; reasons.push("In your skills"); }
  if (x.remote) { s += x.remoteSkill ? 15 : 4; reasons.push("Remote: work from anywhere"); }
  else if (x.distanceM !== undefined) {
    s += Math.max(0, 1 - x.distanceM / Math.max(1000, x.radiusKm * 1000)) * 20 * w.distancePct / 100;
    reasons.push(km(x.distanceM));
  }
  if (x.myRateKobo && x.payPerHourKobo >= x.myRateKobo) { s += 10 * w.payPct / 100; reasons.push("Pays your rate or more"); }
  s += (Math.min(100, Math.max(0, x.hirerTrust)) / 100) * 15 * w.trustPct / 100;
  if (x.hirerTrust >= 70) reasons.push("Trusted hirer");
  if (x.creator) { s += CREATOR_POINTS[x.creator]; reasons.push(`${x.creator[0].toUpperCase()}${x.creator.slice(1)} job creator`); }
  if (x.ageH < 24) { s += 5; reasons.push("New today"); }
  if (x.trainedByHirer) { s += 8; reasons.unshift("From your training partner"); }
  if (x.vettedOnlyBlocked) { s -= 25; reasons.unshift("Vetted workers only: get vetted to apply"); }
  if (x.clash) { s -= 40; reasons.unshift(x.clash); }
  return { score: Math.round(Math.max(0, Math.min(100, s))), reasons: reasons.slice(0, 3) };
}

/**
 * How well an applicant fits a hirer's job, 0–100, with reasons the hirer sees on each offer:
 * Trust Score (up to 35), vetted in this trade (15), rating (up to 15), finished jobs (up to 10),
 * worked for this hirer before (10), trained in this hirer's programme (5), closeness for on-site jobs (up to 10),
 * and a small step down for a counter above the posted rate (at most −10).
 */
export function offerFit(x: {
  trust: number; vetted: boolean; rating: number | null; reviews: number; jobsDone: number; workedForYou: number;
  trainedByYou: boolean; distanceM?: number; remote: boolean; overPostedPct: number; categoryName: string;
  /** This country's rules (Admin → Settings). */
  rules?: Weights & { firstJobBoost: number };
}) {
  const reasons: string[] = [], w = x.rules ?? config.matching;
  let s = (Math.min(100, Math.max(0, x.trust)) / 100) * 35 * w.trustPct / 100;
  if (x.vetted) { s += 15 * w.vettedPct / 100; reasons.push(`Vetted in ${x.categoryName.toLowerCase()}`); }
  if (x.workedForYou > 0) { s += 10; reasons.push(x.workedForYou === 1 ? "Worked for you before" : `Worked for you ${x.workedForYou} times`); }
  if (x.trainedByYou) { s += 5; reasons.push("Trained in your programme"); }
  if (x.rating !== null && x.reviews > 0) {
    s += (x.rating / 5) * 15 * Math.min(1, x.reviews / 3); // a single 5★ counts for less than five of them
    if (x.rating >= 4.5 && x.reviews >= 3) reasons.push(`${x.rating.toFixed(1)}★ from ${x.reviews} reviews`);
  }
  s += Math.min(10, x.jobsDone / 2);
  if (x.jobsDone >= 5) reasons.push(`${x.jobsDone} jobs done`);
  if (!x.remote && x.distanceM !== undefined) { s += Math.max(0, 1 - x.distanceM / 20_000) * 10 * w.distancePct / 100; if (x.distanceM < 5000) reasons.push(km(x.distanceM)); }
  if (x.remote) s += 5;
  if (x.overPostedPct > 0) s -= Math.min(10, x.overPostedPct * 50) * w.payPct / 100;
  // A first job is the hardest to land: a small lift (Admin → Settings) and a reason the hirer sees.
  if (x.jobsDone === 0) { s += w.firstJobBoost; reasons.push("New on Hourpay: give them a first job"); }
  return { score: Math.round(Math.max(0, Math.min(100, s))), reasons: reasons.slice(0, 3) };
}

/** Fewer paid jobs than this and a worker counts as new, for the alert places kept for newcomers. */
export const NEWCOMER_JOBS = 3;

/**
 * Who hears about a new job, from everyone free to take it (notify.ts matchJob):
 *  - Order by fit. Workers within 5 points of each other count as equally good, and among them whoever heard about
 *    the fewest jobs in the last 7 days goes first, so the same people don't get every alert.
 *  - Up to newcomerSlots of the topN places go to the best-fitting workers with fewer than NEWCOMER_JOBS paid jobs,
 *    so people new to Hourpay hear about work even where many experienced workers are nearby.
 *  - The rest go to the best fit overall. The result keeps the order above.
 */
export function pickForAlerts<T extends { score: number; d: number; paidJobs: number; recentAlerts: number }>(ws: T[], topN: number, newcomerSlots: number): T[] {
  const ranked = [...ws].sort((a, b) => Math.floor(b.score / 5) - Math.floor(a.score / 5) || a.recentAlerts - b.recentAlerts || b.score - a.score || a.d - b.d);
  const keep = new Set(ranked.filter((w) => w.paidJobs < NEWCOMER_JOBS).slice(0, Math.max(0, Math.min(newcomerSlots, topN))));
  for (const w of ranked) { if (keep.size >= topN) break; keep.add(w); }
  return ranked.filter((w) => keep.has(w));
}

/** Workers who finished one of this hirer's own training programmes (any business the hirer owns). */
export async function graduatesOf(q: Pick<Q, "query">, hirerId: string, workerIds: string[]): Promise<Set<string>> {
  if (!workerIds.length) return new Set();
  const rows = await q.query(
    `SELECT DISTINCT e.learner_id FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN businesses b ON b.id=p.business_id
      WHERE b.owner_id=$1 AND e.status='completed' AND e.learner_id = ANY($2::uuid[])`, [hirerId, workerIds]);
  return new Set(rows.map((r) => r.learner_id as string));
}

/** Hirers (business owners) whose training this worker finished. */
export async function trainersOf(q: Pick<Q, "query">, workerId: string): Promise<Set<string>> {
  const rows = await q.query(
    `SELECT DISTINCT b.owner_id FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN businesses b ON b.id=p.business_id
      WHERE e.learner_id=$1 AND e.status='completed'`, [workerId]);
  return new Set(rows.map((r) => r.owner_id as string));
}
