import type { FastifyInstance } from "fastify";
import { feesOf, JOB_FEES } from "../lib/fees.js";
import type { Db } from "../db.js";
import { requireUser } from "./auth.js";
import { shiftAmounts } from "./work.js";
import { trustFor } from "./trust.js";
import { creatorLevels, CREATOR_TIERS } from "./ranking.js";
import { hasPlaces, HOME } from "../lib/countries.js";
import { floorFor } from "../lib/money.js";
import { nearestPlace } from "../lib/ngLocations.js";

/**
 * Performance (each person's own numbers) and Impact (Hourpay's public numbers).
 *
 * Every figure comes from shifts that were approved and paid. Nothing is estimated or rounded up. The impact report
 * shows a figure only once it covers enough people (IMPACT_MIN_WORKERS), so a small or early number can't single
 * anyone out or be read as a claim. Below that, it says "not enough data yet".
 */
export const IMPACT_MIN_WORKERS = 20;
const STATE_MIN_WORKERS = 10;
const ON_TIME_GRACE_MIN = 15;
const DAY = 86_400_000;

type Paid = { employer_fee_bps: number; worker_fee_bps: number; worker_id: string; hirer_id: string; rate_kobo: string; billable_minutes: number | null; pay_type: string; days: number; hours_per_day: string; approved_at: string; work_mode: string; lat: number; lng: number; state: string | null };
const minutesOf = (s: Paid) => (s.pay_type === "fixed" ? Math.round(Number(s.hours_per_day) * 60) : s.billable_minutes ?? 0);
const grossOf = (s: Paid) => shiftAmounts(Number(s.rate_kobo), s.billable_minutes ?? 0, s.pay_type, s.days, feesOf(s)).gross;
const hours = (m: number) => Math.round((m / 60) * 10) / 10;
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);

const PAID_SQL = `SELECT e.worker_id, e.hirer_id, e.rate_kobo, s.billable_minutes, e.pay_type, e.days, e.hours_per_day, s.approved_at, j.work_mode, j.lat, j.lng, j.state, ${JOB_FEES}
  FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id WHERE s.status='approved'`;

export function performanceRoutes(app: FastifyInstance, db: Db) {
  // What a person sees about themselves: as a worker, and (if they hire) as a hirer. Last 90 days and all time.
  app.get("/v1/me/performance", { preHandler: requireUser }, async (req) => {
    const me = req.user!.id;
    const since = Date.now() - 90 * DAY;

    // ---- As a worker ----
    const paid = (await db.query(`${PAID_SQL} AND e.worker_id=$1`, [me])) as Paid[];
    const recent = paid.filter((s) => new Date(s.approved_at).getTime() > since);
    const sum = (xs: Paid[]) => ({
      hours: hours(xs.reduce((t, s) => t + minutesOf(s), 0)),
      earnedKobo: xs.reduce((t, s) => t + shiftAmounts(Number(s.rate_kobo), s.billable_minutes ?? 0, s.pay_type, s.days, feesOf(s)).workerNet, 0),
      shifts: xs.length, hirers: new Set(xs.map((s) => s.hirer_id)).size,
      remoteHours: hours(xs.filter((s) => s.work_mode === "remote").reduce((t, s) => t + minutesOf(s), 0)),
    });
    const ends = await db.one(
      `SELECT count(*) FILTER (WHERE s.status='approved')::int AS done,
              count(*) FILTER (WHERE s.status='no_show')::int AS no_show,
              count(*) FILTER (WHERE s.status='cancelled' AND s.cancelled_by='worker')::int AS i_cancelled,
              count(*) FILTER (WHERE s.clock_in_at IS NOT NULL)::int AS clocked,
              count(*) FILTER (WHERE s.clock_in_at IS NOT NULL AND s.clock_in_at <= s.scheduled_start + make_interval(mins => $2))::int AS on_time
         FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE e.worker_id=$1`, [me, ON_TIME_GRACE_MIN]);
    const offers = await db.one(
      `SELECT count(*)::int AS sent, count(*) FILTER (WHERE status='accepted')::int AS won FROM offers WHERE worker_id=$1 AND created_at > now() - interval '90 days'`, [me]);
    const rehire = await db.one(
      `SELECT count(*)::int AS n FROM (SELECT hirer_id FROM engagements WHERE worker_id=$1 AND status <> 'cancelled' GROUP BY hirer_id HAVING count(*) > 1) x`, [me]);
    const rev = await db.one(
      `SELECT avg(rating)::float AS r, count(*)::int AS n FROM reviews WHERE reviewee_id=$1 AND direction='hirer_to_worker' AND NOT hidden`, [me]);
    const skills = await db.query(
      `SELECT ws.category, c.name, ws.vetted_until > now() AS vetted, c.remote_ok FROM worker_skills ws JOIN categories c ON c.slug=ws.category WHERE ws.user_id=$1`, [me]);
    const learn = await db.one(`SELECT count(*) FILTER (WHERE status='completed')::int AS done, count(*) FILTER (WHERE status='enrolled')::int AS doing FROM training_enrollments WHERE learner_id=$1`, [me]);
    const gigs = await db.one(`SELECT count(*) FILTER (WHERE active)::int AS live FROM gig_listings WHERE worker_id=$1`, [me]);
    const trust = (await trustFor(db, [me], "worker")).get(me);
    const committed = ends.done + ends.no_show + ends.i_cancelled;

    // Next steps: the few things that most raise this worker's chances, from their own numbers.
    const next: { id: string; text: string; link: string }[] = [];
    if (!skills.length) next.push({ id: "skills", text: "Add your skills so matching jobs reach you", link: "/me?tab=skills" });
    const unvetted = skills.find((s) => !s.vetted);
    if (unvetted) next.push({ id: "vet", text: `Get vetted in ${unvetted.name}: vetted workers rank higher and can take vetted-only jobs`, link: "/grow" });
    if (skills.length && !gigs.live) next.push({ id: "gig", text: "List a gig so hirers can book you directly", link: "/gigs/mine" });
    if (skills.some((s) => s.remote_ok) && !paid.some((s) => s.work_mode === "remote")) next.push({ id: "remote", text: "Your skills can be done online: try the Remote filter in Find work", link: "/jobs" });
    if (ends.clocked >= 3 && pct(ends.on_time, ends.clocked)! < 90) next.push({ id: "time", text: "Clock in on time: punctual workers get rehired more", link: "/work" });

    // ---- As a hirer ----
    const hired = (await db.query(`${PAID_SQL} AND e.hirer_id=$1`, [me])) as Paid[];
    let hirer = null;
    const posted = await db.one(
      `SELECT count(*) FILTER (WHERE status <> 'draft')::int AS funded, count(*) FILTER (WHERE status IN ('filled','completed'))::int AS filled,
              count(*) FILTER (WHERE work_mode='remote' AND status <> 'draft')::int AS remote
         FROM jobs WHERE hirer_id=$1`, [me]);
    if (posted.funded || hired.length) {
      const level = (await creatorLevels(db, [me])).get(me)!;
      const workers = new Set(hired.map((s) => s.worker_id));
      const firstJobs = await db.one(
        `SELECT count(*)::int AS n FROM (
           SELECT e.worker_id, min(s.approved_at) AS first FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE s.status='approved' GROUP BY e.worker_id) f
         WHERE EXISTS (SELECT 1 FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE e.hirer_id=$1 AND e.worker_id=f.worker_id AND s.approved_at=f.first)`, [me]);
      const hrev = await db.one(`SELECT avg(rating)::float AS r, count(*)::int AS n FROM reviews WHERE reviewee_id=$1 AND direction='worker_to_hirer' AND NOT hidden`, [me]);
      const rehired = await db.one(
        `SELECT count(*)::int AS n FROM (SELECT worker_id FROM engagements WHERE hirer_id=$1 AND status <> 'cancelled' GROUP BY worker_id HAVING count(*) > 1) x`, [me]);
      hirer = {
        jobsFunded: posted.funded, jobsFilled: posted.filled, fillRate: pct(posted.filled, posted.funded), remoteJobs: posted.remote,
        hoursPaid: hours(hired.reduce((t, s) => t + minutesOf(s), 0)), paidKobo: hired.reduce((t, s) => t + grossOf(s), 0),
        workersHired: workers.size, workersRehired: rehired.n,
        firstJobsGiven: firstJobs.n, // people whose first ever paid Hourpay shift was with you
        rating: hrev.n ? Math.round(hrev.r * 10) / 10 : null, reviews: hrev.n,
        trust: (await trustFor(db, [me], "hirer")).get(me)?.score ?? null,
        creator: { ...level, tiers: CREATOR_TIERS },
      };
    }

    return {
      worker: {
        last90: sum(recent), allTime: sum(paid),
        completionRate: pct(ends.done, committed), // of shifts they were booked for and that are over
        onTimeRate: pct(ends.on_time, ends.clocked),
        offersSent: offers.sent, offersWon: offers.won, winRate: pct(offers.won, offers.sent),
        rehiredBy: rehire.n, rating: rev.n ? Math.round(rev.r * 10) / 10 : null, reviews: rev.n,
        trust: trust ? { score: trust.score, level: trust.level } : null,
        skills: skills.map((s) => ({ category: s.category, name: s.name, vetted: !!s.vetted, remoteOk: !!s.remote_ok })),
        training: { completed: learn.done, inProgress: learn.doing }, gigsLive: gigs.live,
        next: next.slice(0, 3),
      },
      hirer,
    };
  });

  // Public impact report: what work on Hourpay has paid, to how many people, where. Real totals only.
  // One country at a time (?country=, Nigeria without it): its money, minimum pay and people.
  const cached = new Map<string, { at: number; body: unknown }>();
  app.get("/v1/impact", async (req) => {
    const asked = String((req.query as any)?.country ?? "").toUpperCase(), country = hasPlaces(asked) ? asked : HOME;
    const had = cached.get(country);
    if (had && Date.now() - had.at < 10 * 60_000) return had.body;
    const paid = (await db.query(`${PAID_SQL} AND j.country=$1`, [country])) as Paid[];
    const workers = new Set(paid.map((s) => s.worker_id));
    const asOf = new Date().toISOString();
    if (workers.size < IMPACT_MIN_WORKERS) {
      const body = { ready: false, country, asOf, minWorkers: IMPACT_MIN_WORKERS, message: "Not enough paid work yet to publish figures. They appear here once enough people have been paid." };
      cached.set(country, { at: Date.now(), body });
      return body;
    }
    const last30 = paid.filter((s) => new Date(s.approved_at).getTime() > Date.now() - 30 * DAY);
    const totals = (xs: Paid[]) => ({
      workersPaid: new Set(xs.map((s) => s.worker_id)).size, hirers: new Set(xs.map((s) => s.hirer_id)).size,
      hoursPaid: Math.round(xs.reduce((t, s) => t + minutesOf(s), 0) / 60), paidToWorkersKobo: xs.reduce((t, s) => t + grossOf(s), 0),
      remoteSharePct: pct(xs.filter((s) => s.work_mode === "remote").reduce((t, s) => t + minutesOf(s), 0), xs.reduce((t, s) => t + minutesOf(s), 0)),
    });
    // Rehired: workers a hirer booked again (a second booking with the same hirer).
    const rehired = await db.one(
      `SELECT count(DISTINCT worker_id)::int AS n FROM (SELECT worker_id FROM engagements WHERE status <> 'cancelled' AND worker_id IN (SELECT id FROM users WHERE country=$1) GROUP BY worker_id, hirer_id HAVING count(*) > 1) x`, [country]);
    const hourly = paid.filter((s) => s.pay_type !== "fixed").map((s) => Number(s.rate_kobo)).sort((a, b) => a - b);
    const floor = await db.one(`SELECT min(rate_floor_kobo)::bigint AS f FROM categories WHERE active`);
    const byState = new Map<string, Set<string>>();
    for (const s of paid) {
      if (s.work_mode === "remote") continue;
      const st = s.state ?? nearestPlace(s.lat, s.lng, country).state;
      (byState.get(st) ?? byState.set(st, new Set()).get(st)!).add(s.worker_id);
    }
    const certs = await db.one(`SELECT count(*)::int AS n FROM certificates WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE country=$1)`, [country]);
    const trained = await db.one(`SELECT count(*)::int AS n FROM training_enrollments WHERE status='completed' AND learner_id IN (SELECT id FROM users WHERE country=$1)`, [country]);
    const body = {
      ready: true, country, asOf, minWorkers: IMPACT_MIN_WORKERS,
      allTime: totals(paid), last30Days: totals(last30),
      peopleWithPaidWork: workers.size, workersRehired: rehired.n, rehireRatePct: pct(rehired.n, workers.size),
      medianHourlyKobo: hourly.length ? hourly[Math.floor(hourly.length / 2)] : null, minimumFloorKobo: floorFor(floor?.f ?? 0, country),
      vettedCertificates: certs.n, trainingCompleted: trained.n,
      // States only where enough different people were paid; the rest are grouped.
      states: [...byState.entries()].filter(([, w]) => w.size >= STATE_MIN_WORKERS).map(([state, w]) => ({ state, workersPaid: w.size })).sort((a, b) => b.workersPaid - a.workersPaid),
      method: "Counts approved, paid shifts on Hourpay only. Hours are billable hours; money is what hirers paid workers before Hourpay's fee. States appear once at least 10 different people were paid there.",
    };
    cached.set(country, { at: Date.now(), body });
    return body;
  });
}
