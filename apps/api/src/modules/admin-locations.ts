import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { bad } from "../lib/util.js";
import { countryOfState, findCity, isState, locationsOf } from "../lib/ngLocations.js";
import { HOME } from "../lib/countries.js";
import { adminCountry } from "./countries.js";
import { refreshUserPlaces } from "../lib/userPlace.js";
import { requireAdmin } from "./auth.js";

/**
 * Admin → Locations: people, jobs and money by state (or by city inside a state), for reports and decisions such as
 * where to recruit workers, open an assessment centre or advertise. Users are placed by lib/userPlace.ts; jobs by
 * the state/city they were posted for. Counts only: no names or exact points here.
 */
const n = (v: unknown) => Number(v ?? 0);
export const REMOTE = "Remote (online)";
const Query = z.object({
  state: z.string().trim().optional(),
  city: z.string().trim().optional(),
  category: z.string().trim().optional(),
  period: z.enum(["7", "30", "90", "365", "all"]).default("30"),
});

interface Row {
  key: string | null; users: number; newUsers: number; workers: number; vetted: number; hirers: number; jobs: number; live: number;
  headcount: number; filled: number; avgRateKobo: number | null; paidKobo: number; safety: number; disputes: number;
}

export function adminLocationRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/admin/locations", { preHandler: requireAdmin }, async (req) => {
    const f = Query.parse(req.query ?? {});
    const state = f.state || null;
    const city = state && f.city ? f.city : null;
    if (state && !isState(state)) throw bad("Unknown state");
    if (city && !findCity(state!, city)) throw bad("Unknown city for that state");
    const category = f.category || null;
    const since = f.period === "all" ? null : new Date(Date.now() - Number(f.period) * 86_400_000).toISOString();
    // Group by state, or by city once a state is chosen.
    const key = (a: string) => (state ? `${a}.city` : `${a}.state`);
    // Remote jobs have no real place (they carry a placeholder point), so they get their own row, and only when no
    // state is chosen.
    const jkey = (a: string) => `CASE WHEN ${a}.work_mode='remote' THEN '${REMOTE}' ELSE ${key(a)} END`;
    const jwhere = (a: string) => `($1::text IS NULL OR (${a}.state=$1 AND ${a}.work_mode='onsite')) AND ($2::text IS NULL OR ${a}.city=$2) AND ($5::text IS NULL OR ${a}.country=$5)`;
    const where = (a: string) => `($1::text IS NULL OR ${a}.state=$1) AND ($2::text IS NULL OR ${a}.city=$2) AND ($5::text IS NULL OR ${a}.country=$5)`;
    const country = adminCountry(req.query);
    if (state && country && !isState(state, country)) throw bad("That state isn't in the country you chose. Clear the state");
    // Money can't be added up across currencies: with no country (or state) chosen, amounts are Nigeria's only.
    const moneyCountry = country ?? (state ? countryOfState(state) : null) ?? HOME;
    const inMoney = (a: string) => `${a}.country='${moneyCountry}'`;
    const p = [state, city, category, since, country];
    await refreshUserPlaces(db, { limit: 2000 }); // anyone not placed yet (the sweep normally keeps up)

    const [users, workers, jobs, paid, safety, disputes] = await Promise.all([
      db.query(
        `SELECT ${key("u")} AS k, count(*)::int AS users, count(*) FILTER (WHERE $4::timestamptz IS NULL OR u.created_at >= $4)::int AS new_users
           FROM users u
          WHERE u.role='user' AND ${where("u")}
            AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM worker_skills s WHERE s.user_id=u.id AND s.category=$3))
          GROUP BY 1`, p),
      db.query(
        `SELECT ${key("u")} AS k, count(DISTINCT s.user_id)::int AS workers, count(DISTINCT s.user_id) FILTER (WHERE s.vetted_until > now())::int AS vetted
           FROM worker_skills s JOIN users u ON u.id=s.user_id
          WHERE u.status='active' AND ${where("u")} AND ($3::text IS NULL OR s.category=$3) AND ($4::timestamptz IS NULL OR true)
          GROUP BY 1`, p),
      db.query(
        `SELECT ${jkey("j")} AS k,
                count(*) FILTER (WHERE $4::timestamptz IS NULL OR j.created_at >= $4)::int AS jobs,
                count(DISTINCT j.hirer_id) FILTER (WHERE $4::timestamptz IS NULL OR j.created_at >= $4)::int AS hirers,
                count(*) FILTER (WHERE j.status='live')::int AS live,
                COALESCE(sum(j.headcount) FILTER (WHERE $4::timestamptz IS NULL OR j.created_at >= $4),0)::int AS headcount,
                COALESCE(sum(j.filled) FILTER (WHERE $4::timestamptz IS NULL OR j.created_at >= $4),0)::int AS filled,
                avg(j.rate_kobo) FILTER (WHERE j.pay_type='hourly' AND ${inMoney("j")} AND ($4::timestamptz IS NULL OR j.created_at >= $4)) AS avg_rate
           FROM jobs j WHERE j.status <> 'draft' AND ${jwhere("j")} AND ($3::text IS NULL OR j.category=$3)
          GROUP BY 1`, p),
      db.query(
        `SELECT ${jkey("j")} AS k,
                COALESCE(sum(CASE WHEN e.pay_type='fixed' THEN e.rate_kobo / GREATEST(e.days,1) ELSE e.rate_kobo * sh.billable_minutes / 60 END) FILTER (WHERE ${inMoney("j")}),0)::bigint AS paid
           FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id JOIN jobs j ON j.id=e.job_id
          WHERE sh.status='approved' AND ${jwhere("j")} AND ($3::text IS NULL OR j.category=$3) AND ($4::timestamptz IS NULL OR sh.approved_at >= $4)
          GROUP BY 1`, p),
      // A safety alert counts where the visit was; alerts outside a visit count where the person is.
      db.query(
        `SELECT COALESCE(${jkey("j")}, ${key("u")}) AS k, count(*)::int AS safety
           FROM safety_events s LEFT JOIN shifts sh ON sh.id=s.shift_id LEFT JOIN engagements e ON e.id=sh.engagement_id
           LEFT JOIN jobs j ON j.id=e.job_id LEFT JOIN users u ON u.id=s.user_id
          WHERE ($4::timestamptz IS NULL OR s.created_at >= $4) AND ($3::text IS NULL OR j.category=$3)
            AND (($1::text IS NULL OR COALESCE(CASE WHEN j.work_mode='onsite' THEN j.state END, u.state)=$1) AND ($2::text IS NULL OR COALESCE(CASE WHEN j.work_mode='onsite' THEN j.city END, u.city)=$2)) AND ($5::text IS NULL OR COALESCE(j.country, u.country)=$5)
          GROUP BY 1`, p),
      db.query(
        `SELECT ${jkey("j")} AS k, count(*)::int AS disputes
           FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id JOIN jobs j ON j.id=e.job_id
          WHERE sh.status='disputed' AND ${jwhere("j")} AND ($3::text IS NULL OR j.category=$3) AND ($4::timestamptz IS NULL OR true)
          GROUP BY 1`, p),
    ]);

    const rows = new Map<string, Row>();
    const row = (k: string | null) => {
      const id = k ?? "";
      if (!rows.has(id)) rows.set(id, { key: k, users: 0, newUsers: 0, workers: 0, vetted: 0, hirers: 0, jobs: 0, live: 0, headcount: 0, filled: 0, avgRateKobo: null, paidKobo: 0, safety: 0, disputes: 0 });
      return rows.get(id)!;
    };
    for (const r of users) Object.assign(row(r.k), { users: n(r.users), newUsers: n(r.new_users) });
    for (const r of workers) Object.assign(row(r.k), { workers: n(r.workers), vetted: n(r.vetted) });
    for (const r of jobs) Object.assign(row(r.k), { jobs: n(r.jobs), hirers: n(r.hirers), live: n(r.live), headcount: n(r.headcount), filled: n(r.filled), avgRateKobo: r.avg_rate != null ? Math.round(n(r.avg_rate)) : null });
    for (const r of paid) row(r.k).paidKobo = n(r.paid);
    for (const r of safety) row(r.k).safety = n(r.safety);
    for (const r of disputes) row(r.k).disputes = n(r.disputes);

    const shape = (r: Row) => ({
      ...r,
      fillPct: r.headcount ? Math.round((r.filled / r.headcount) * 100) : null,
      // Workers available for each open job: low = hard to fill (recruit there); high = not enough work (bring hirers).
      workersPerLiveJob: r.live ? Math.round((r.workers / r.live) * 10) / 10 : null,
    });
    const all = [...rows.values()];
    const known = all.filter((r) => r.key).map(shape).sort((a, b) => b.users + b.jobs - (a.users + a.jobs));
    const unknown = rows.get("") ? shape(rows.get("")!) : null;
    const sum = (k: keyof Row) => all.reduce((t, r) => t + (Number(r[k]) || 0), 0);
    // One hirer can post in several places: count them once in the total.
    const distinctHirers = await db.one(
      `SELECT count(DISTINCT j.hirer_id)::int AS n FROM jobs j
        WHERE j.status <> 'draft' AND ${jwhere("j")} AND ($3::text IS NULL OR j.category=$3) AND ($4::timestamptz IS NULL OR j.created_at >= $4)`, p);
    const totals = shape({
      key: null, users: sum("users"), newUsers: sum("newUsers"), workers: sum("workers"), vetted: sum("vetted"), hirers: n(distinctHirers?.n), jobs: sum("jobs"), live: sum("live"),
      headcount: sum("headcount"), filled: sum("filled"), avgRateKobo: null, paidKobo: sum("paidKobo"), safety: sum("safety"), disputes: sum("disputes"),
    });

    // Supply and demand by skill in the chosen area: where to recruit, test or advertise.
    const [supply, demand] = await Promise.all([
      db.query(
        `SELECT s.category, count(DISTINCT s.user_id)::int AS workers, count(DISTINCT s.user_id) FILTER (WHERE s.vetted_until > now())::int AS vetted, avg(s.rate_kobo) FILTER (WHERE ${inMoney("u")}) AS ask
           FROM worker_skills s JOIN users u ON u.id=s.user_id WHERE u.status='active' AND ${where("u")} AND ($3::text IS NULL OR s.category=$3) AND ($4::timestamptz IS NULL OR true)
          GROUP BY 1`, p),
      db.query(
        `SELECT j.category, count(*) FILTER (WHERE $4::timestamptz IS NULL OR j.created_at >= $4)::int AS jobs, count(*) FILTER (WHERE j.status='live')::int AS live,
                avg(j.rate_kobo) FILTER (WHERE j.pay_type='hourly' AND ${inMoney("j")}) AS offer,
                COALESCE(sum(j.headcount) FILTER (WHERE $4::timestamptz IS NULL OR j.created_at >= $4),0)::int AS headcount,
                COALESCE(sum(j.filled) FILTER (WHERE $4::timestamptz IS NULL OR j.created_at >= $4),0)::int AS filled
           FROM jobs j WHERE j.status <> 'draft' AND j.category <> 'custom' AND ${jwhere("j")} AND ($3::text IS NULL OR j.category=$3)
          GROUP BY 1`, p),
    ]);
    const cats = await db.query(`SELECT slug, name, group_name FROM categories WHERE slug <> 'custom'`);
    const skills = cats.map((c) => {
      const s = supply.find((x) => x.category === c.slug);
      const d = demand.find((x) => x.category === c.slug);
      const workers = n(s?.workers), live = n(d?.live), jobsN = n(d?.jobs);
      return {
        category: c.slug, name: c.name, group: c.group_name, workers, vetted: n(s?.vetted), jobs: jobsN, live,
        fillPct: n(d?.headcount) ? Math.round((n(d?.filled) / n(d?.headcount)) * 100) : null,
        askKobo: s?.ask != null ? Math.round(n(s.ask)) : null, offerKobo: d?.offer != null ? Math.round(n(d.offer)) : null,
        // shortage: live jobs but few workers here; idle: workers but no jobs in the period
        signal: live > 0 && workers < live * 2 ? "shortage" : workers >= 5 && jobsN === 0 ? "idle" : null,
      };
    }).filter((x) => x.workers || x.jobs || x.live).sort((a, b) => b.jobs + b.workers - (a.jobs + a.workers));

    const placed = await db.one(`SELECT count(*) FILTER (WHERE state IS NOT NULL)::int AS placed, count(*)::int AS total FROM users WHERE role='user' AND ($1::text IS NULL OR country=$1)`, [country]);
    return {
      level: state ? (city ? "city-only" : "city") : "state",
      moneyCountry, filters: { country, state, city, category, period: f.period },
      rows: city ? known.filter((r) => r.key === city) : known,
      unknown, totals, skills,
      coverage: { placed: n(placed.placed), total: n(placed.total) },
      states: locationsOf(country ?? moneyCountry).map((s) => ({ state: s.state, cities: s.cities.map((c) => c.name) })),
    };
  });
}
