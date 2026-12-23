import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { bad } from "../lib/util.js";
import { isState, nearestPlace } from "../lib/ngLocations.js";
import { browseCountry, countryName, hasPlaces } from "../lib/countries.js";
import { requireUser } from "./auth.js";
import { shortName } from "./locations.js";

/**
 * Market insights for the home screens: what's trending, which skills are short of workers, what pays best,
 * who is hiring, and the employer and employee of the week. Nationwide, or for one state.
 *
 * Privacy: individuals only ever appear as "Tunde B."; a hirer shows under their business name only if they own
 * a Hourpay-approved business. Figures come from live data; at scale, move this to an hourly materialized view.
 */
const DAY = 86_400_000;
const TOP = 5;

type Row = Record<string, any>;
const placeOf = (r: Row) => (r.state ? { state: r.state as string, city: r.city as string } : nearestPlace(r.lat, r.lng));
const hoursOf = (r: Row) => Number(r.hours_per_day) * Number(r.days) * Number(r.headcount ?? 1);
const countBy = <T,>(xs: T[], key: (x: T) => string) => xs.reduce<Record<string, T[]>>((acc, x) => ((acc[key(x)] ??= []).push(x), acc), {});
const mostCommon = (xs: string[]) => Object.entries(countBy(xs, (x) => x)).sort((a, b) => b[1].length - a[1].length)[0]?.[0];

export function insightsRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/insights", { preHandler: requireUser }, async (req) => {
    const { state } = z.object({ state: z.string().optional() }).parse(req.query ?? {});
    const { country } = await browseCountry(db, req.user!.id, (req.query as any)?.country);
    if (state && (!isState(state, country))) throw bad(`Unknown state: ${state}`);
    const inScope = (r: Row) => !state || placeOf(r).state === state;
    const now = Date.now();

    // Jobs that really went out to workers (funded at some point) in the last 30 days.
    const jobs = (
      await db.query(
        `SELECT j.id, j.hirer_id, j.category, CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS category_name, CASE WHEN j.pay_type='fixed' THEN round(j.rate_kobo / greatest(j.hours_per_day * j.days, 1))::bigint ELSE j.rate_kobo END AS rate_kobo, j.hours_per_day, j.days, j.headcount,
                j.status, j.created_at, j.state, j.city, j.lat, j.lng
           FROM jobs j JOIN categories c ON c.slug = j.category
          WHERE j.status IN ('live','filled','completed') AND j.created_at > now() - interval '30 days' AND j.country=$1`, [country],
      )
    ).filter(inScope);
    const age = (r: Row) => now - new Date(r.created_at).getTime();
    const byCat = countBy(jobs, (j) => j.category);
    delete byCat.custom; // custom requests aren't a skill yet, so they don't rank as one
    const nameOf = (cat: string) => byCat[cat]?.[0]?.category_name ?? cat;

    // 1. Trending: most jobs posted this week, with the change on the week before.
    const trending = Object.keys(byCat)
      .map((cat) => {
        const week = byCat[cat].filter((j) => age(j) <= 7 * DAY).length;
        const prev = byCat[cat].filter((j) => age(j) > 7 * DAY && age(j) <= 14 * DAY).length;
        return { category: cat, name: nameOf(cat), jobs: week, prevJobs: prev, changePct: prev ? Math.round(((week - prev) / prev) * 100) : null };
      })
      .filter((t) => t.jobs > 0)
      .sort((a, b) => b.jobs - a.jobs || (b.changePct ?? 999) - (a.changePct ?? 999))
      .slice(0, TOP);

    // 2. In demand: open places per available worker in that trade.
    const workers = (
      await db.query(
        `SELECT ws.category, ws.lat, ws.lng, u.base_lat, u.base_lng FROM worker_skills ws JOIN users u ON u.id = ws.user_id
          WHERE u.kyc_level >= 1 AND u.status = 'active' AND u.country=$1`, [country],
      )
    ).filter((w) => inScope({ lat: w.base_lat ?? w.lat, lng: w.base_lng ?? w.lng }));
    const workersByCat = countBy(workers, (w) => w.category);
    const demanding = Object.keys(byCat)
      .map((cat) => {
        const openings = byCat[cat].filter((j) => j.status === "live").reduce((s, j) => s + Number(j.headcount), 0);
        const available = workersByCat[cat]?.length ?? 0;
        return { category: cat, name: nameOf(cat), openings, workers: available, perWorker: Math.round((openings / Math.max(1, available)) * 10) / 10 };
      })
      .filter((d) => d.openings > 0)
      .sort((a, b) => b.perWorker - a.perWorker || b.openings - a.openings)
      .slice(0, TOP);

    // 3. Highest paying: average hourly rate offered (weighted by hours), last 30 days.
    const highestPaying = Object.keys(byCat)
      .map((cat) => {
        const js = byCat[cat];
        const hours = js.reduce((s, j) => s + hoursOf(j), 0);
        const avg = Math.round(js.reduce((s, j) => s + Number(j.rate_kobo) * hoursOf(j), 0) / Math.max(1, hours));
        return { category: cat, name: nameOf(cat), avgRateKobo: avg, topRateKobo: Math.max(...js.map((j) => Number(j.rate_kobo))), jobs: js.length };
      })
      .sort((a, b) => b.avgRateKobo - a.avgRateKobo)
      .slice(0, TOP);

    // Display names for hirers: approved business name, else "First L."
    const hirerIds = [...new Set(jobs.map((j) => j.hirer_id))];
    const hirerNames = new Map<string, { name: string; type: "business" | "individual"; city: string | null; businessId: string | null; handle: string | null }>();
    if (hirerIds.length) {
      const rows = await db.query(
        `SELECT u.id, u.name, CASE WHEN u.profile_public THEN u.handle END AS handle,
                (SELECT b.id FROM businesses b WHERE b.owner_id = u.id AND b.status = 'approved' ORDER BY b.created_at LIMIT 1) AS biz_id,
                (SELECT b.name FROM businesses b WHERE b.owner_id = u.id AND b.status = 'approved' ORDER BY b.created_at LIMIT 1) AS biz,
                (SELECT b.city FROM businesses b WHERE b.owner_id = u.id AND b.status = 'approved' ORDER BY b.created_at LIMIT 1) AS biz_city
           FROM users u WHERE u.id = ANY($1::uuid[])`,
        [hirerIds],
      );
      for (const r of rows) hirerNames.set(r.id, r.biz ? { name: r.biz, type: "business", city: r.biz_city, businessId: r.biz_id, handle: null } : { name: shortName(r.name), type: "individual", city: null, businessId: null, handle: r.handle });
    }

    // 4. Top hirers: most workers wanted in 30 days, with what they pay per hour.
    const topHirers = Object.entries(countBy(jobs, (j) => j.hirer_id))
      .map(([id, js]) => {
        const hours = js.reduce((s, j) => s + hoursOf(j), 0);
        return {
          ...hirerNames.get(id)!,
          jobs: js.length,
          workersWanted: js.reduce((s, j) => s + Number(j.headcount), 0),
          hours: Math.round(hours),
          avgRateKobo: Math.round(js.reduce((s, j) => s + Number(j.rate_kobo) * hoursOf(j), 0) / Math.max(1, hours)),
          trades: [...new Set(js.map((j) => j.category_name as string))].slice(0, 3),
          city: hirerNames.get(id)?.city ?? placeOf(js[0]).city,
        };
      })
      .sort((a, b) => b.workersWanted - a.workersWanted || b.avgRateKobo - a.avgRateKobo)
      .slice(0, TOP);

    // 5 & 6. Of the week: paid shifts approved in the last 7 days. Anyone with a disputed shift this week is skipped.
    const shifts = (
      await db.query(
        `SELECT sh.billable_minutes, sh.approved_by, e.worker_id, e.hirer_id, CASE WHEN e.pay_type='fixed' THEN round(e.rate_kobo / greatest(e.hours_per_day * e.days, 1))::bigint ELSE e.rate_kobo END AS rate_kobo, j.category, CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS category_name, j.state, j.city, j.lat, j.lng
           FROM shifts sh JOIN engagements e ON e.id = sh.engagement_id JOIN jobs j ON j.id = e.job_id JOIN categories c ON c.slug = j.category
          WHERE sh.status = 'approved' AND sh.approved_at > now() - interval '7 days' AND j.country=$1`, [country],
      )
    ).filter(inScope);
    const disputed = await db.query(
      `SELECT DISTINCT e.worker_id, e.hirer_id FROM shifts sh JOIN engagements e ON e.id = sh.engagement_id
        WHERE sh.status = 'disputed' AND sh.scheduled_start > now() - interval '7 days'`,
    );
    const badWorkers = new Set(disputed.map((d) => d.worker_id));
    const badHirers = new Set(disputed.map((d) => d.hirer_id));
    const minutes = (xs: Row[]) => xs.reduce((s, x) => s + Number(x.billable_minutes ?? 0), 0);

    const bestWorker = Object.entries(countBy(shifts.filter((s) => !badWorkers.has(s.worker_id)), (s) => s.worker_id))
      .sort((a, b) => minutes(b[1]) - minutes(a[1]) || b[1].length - a[1].length)[0];
    let employeeOfWeek = null;
    if (bestWorker) {
      const [id, ss] = bestWorker;
      const u = await db.one(`SELECT name, kyc_level, CASE WHEN profile_public THEN handle END AS handle FROM users WHERE id = $1`, [id]);
      const trade = mostCommon(ss.map((s) => s.category))!;
      const vetted = !!(await db.one(`SELECT 1 FROM worker_skills WHERE user_id = $1 AND category = $2 AND vetted_until > now()`, [id, trade]));
      const place = placeOf(ss[0]);
      employeeOfWeek = {
        name: shortName(u.name), handle: u.handle as string | null, categoryName: ss.find((s) => s.category === trade)!.category_name, hours: Math.round(minutes(ss) / 6) / 10,
        shifts: ss.length, employers: new Set(ss.map((s) => s.hirer_id)).size, vetted, city: place.city, state: place.state,
      };
    }

    const bestHirer = Object.entries(countBy(shifts.filter((s) => !badHirers.has(s.hirer_id)), (s) => s.hirer_id))
      .sort((a, b) => minutes(b[1]) - minutes(a[1]) || b[1].length - a[1].length)[0];
    let employerOfWeek = null;
    if (bestHirer) {
      const [id, ss] = bestHirer;
      let who = hirerNames.get(id);
      if (!who) {
        const u = await db.one(`SELECT name, CASE WHEN profile_public THEN handle END AS handle FROM users WHERE id = $1`, [id]);
        who = { name: shortName(u.name), type: "individual", city: null, businessId: null, handle: u.handle };
      }
      const mins = minutes(ss);
      const place = placeOf(ss[0]);
      employerOfWeek = {
        name: who.name, type: who.type, businessId: who.businessId, handle: who.handle, hours: Math.round(mins / 6) / 10, workers: new Set(ss.map((s) => s.worker_id)).size,
        avgRateKobo: Math.round(ss.reduce((s, x) => s + Number(x.rate_kobo) * Number(x.billable_minutes ?? 0), 0) / Math.max(1, mins)),
        // Hirers who approve pay themselves (rather than letting it auto-release after 24 h) pay workers faster.
        approvedPromptlyPct: Math.round((ss.filter((s) => String(s.approved_by).startsWith("hirer:")).length / ss.length) * 100),
        city: who.city ?? place.city, state: place.state,
      };
    }

    return { scope: { country, countryName: countryName(country), state: state ?? null }, generatedAt: new Date().toISOString(), trending, demanding, highestPaying, topHirers, employerOfWeek, employeeOfWeek };
  });
}
