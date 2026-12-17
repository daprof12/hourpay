import type { Q } from "../../db.js";
import { copyKey } from "./cards.js";
import { COUNTDOWN, dailyJobsPost, jobPost, launchCard, publicJob, type PublicJob } from "./content.js";

/**
 * "Generate" for the content types made from our own data, not written by Claude:
 * Jobs: the live jobs that match the description ("farm jobs in Ikorodu" → open Farm hand jobs whose area, city or
 * state is Ikorodu), as a digest and single-job cards. Only public job fields are used, and nothing goes to Claude.
 * Launch countdown: the countdown days the description names ("T-10", "7 days", "safety"), else the next ones.
 */

const STOP = new Set(["job", "jobs", "work", "gig", "gigs", "shift", "shifts", "post", "posts", "make", "create", "about", "with", "from", "near", "this", "that", "week", "today", "tomorrow",
  "open", "paid", "hire", "hiring", "need", "needed", "want", "show", "some", "more", "available", "lagos", "nigeria", "state", "area", "around", "people", "workers", "worker", "staff", "hand", "hands",
  "daily", "digest", "card", "cards", "the", "and", "for", "all", "any", "our", "platform", "hourpay", "every", "skill", "skills"]);
const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/[\s-]+/).filter((w) => w.length >= 3);
const stemOf = (w: string) => w.replace(/(ing|ers|er|s)$/, "");
/** Does a brief word name this word ("farming" → "farm", "cleaners" → "cleaner", "electrical" → "electrician")? */
const names = (brief: string, w: string) => {
  const a = stemOf(brief), b = stemOf(w);
  return a.length >= 4 && b.length >= 4 && (a === b || (a.length >= 5 && b.startsWith(a)) || (b.length >= 5 && a.startsWith(b)) || a.slice(0, 6) === b.slice(0, 6) && a.length >= 6);
};
const title = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

export type JobMatch = { skills: { slug: string; name: string }[]; areas: string[]; words: string[]; jobs: PublicJob[] };

/** The open jobs a description asks for. With no skill or place in it, the soonest open jobs. */
export async function matchJobs(q: Q, brief: string, limit = 15): Promise<JobMatch> {
  const ws = words(brief).filter((w) => !STOP.has(w));
  const cats: { slug: string; name: string; group_name: string }[] = await q.query(`SELECT slug, name, group_name FROM categories`);
  const skills = cats.filter((c) => ws.some((w) => words(`${c.slug} ${c.name}`).filter((x) => !STOP.has(x)).some((x) => names(w, x)) || names(w, c.group_name ?? "")));
  // Places come from the open jobs themselves: area ("Lekki Phase 1"), city and state.
  const places: { p: string }[] = await q.query(
    `SELECT DISTINCT p FROM (SELECT unnest(ARRAY[area, city, state]) AS p FROM jobs WHERE status='live' AND filled < headcount AND removed_reason IS NULL) x WHERE p IS NOT NULL AND length(p) >= 3`);
  const low = ` ${brief.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ")} `;
  const areas = places.map((r) => String(r.p)).filter((p) => {
    const pl = p.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
    return low.includes(` ${pl} `) || pl.split(" ").some((t) => t.length >= 4 && !STOP.has(t) && !/^(phase|road|street|estate|island)$/.test(t) && low.includes(` ${t} `));
  });
  const areaWords = new Set(areas.flatMap((a) => words(a)));
  // Words that name neither a skill nor a place may be in job titles ("inverter", "wedding").
  const left = ws.filter((w) => !areaWords.has(w) && !skills.some((c) => words(`${c.slug} ${c.name} ${c.group_name}`).some((x) => names(w, x))));
  const rows = await q.query(
    `SELECT j.id, j.title, c.name AS skill, j.area, j.city, j.state, j.lat, j.lng, j.rate_kobo, j.pay_type, j.hours_per_day, j.days, j.starts_at, j.headcount - j.filled AS spots
       FROM jobs j JOIN categories c ON c.slug=j.category
      WHERE j.status='live' AND j.filled < j.headcount AND j.starts_at > now() - interval '12 hours' AND j.removed_reason IS NULL
        AND (cardinality($1::text[]) = 0 OR j.category = ANY($1))
        AND (cardinality($2::text[]) = 0 OR EXISTS (SELECT 1 FROM unnest($2::text[]) a WHERE lower(j.area) LIKE '%'||lower(a)||'%' OR lower(coalesce(j.city,'')) = lower(a) OR lower(coalesce(j.state,'')) = lower(a)))
        AND (cardinality($3::text[]) = 0 OR EXISTS (SELECT 1 FROM unnest($3::text[]) w WHERE lower(j.title) LIKE '%'||w||'%'))
      ORDER BY j.starts_at, j.rate_kobo DESC LIMIT $4`,
    [skills.map((c) => c.slug), areas, skills.length ? [] : left.map(stemOf).filter((w) => w.length >= 4), limit]);
  return { skills: skills.map(({ slug, name }) => ({ slug, name })), areas, words: skills.length ? [] : left, jobs: rows.map(publicJob) };
}

/** What a match covers, for titles and the heading: "farm hand jobs in Ikorodu". */
export function matchLabel(m: Pick<JobMatch, "skills" | "areas">) {
  const skill = m.skills.length === 1 ? m.skills[0].name.split(" / ")[0].toLowerCase() : "";
  const area = m.areas.length ? title(m.areas.sort((a, b) => a.length - b.length)[0]) : "";
  return { skill, area };
}

type Made = { title: string; short: string; long: string; card: Record<string, unknown> };

export async function generateJobDesigns(q: Q, brief: string, count: number): Promise<{ made: Made[]; match: JobMatch }> {
  const match = await matchJobs(q, brief);
  if (!match.jobs.length) return { made: [], match };
  const { skill, area } = matchLabel(match);
  const label = [skill ? `${skill} job${match.jobs.length === 1 ? "" : "s"}` : `paid job${match.jobs.length === 1 ? "" : "s"}`, area ? `in ${area}` : "near you"].join(" ");
  const made: Made[] = [];
  if (match.jobs.length > 1 || count === 1) {
    const long = dailyJobsPost("facebook", match.jobs), short = dailyJobsPost("x", match.jobs);
    const n = match.jobs.length, card: Record<string, any> = { ...long.card, contentType: "jobs", video: long.video };
    // The digest's heading names what was asked for: "*3* farm hand jobs in *Ikorodu*".
    if (skill || area) card.copy = { [copyKey(`*${n}* paid job${n === 1 ? "" : "s"} near you`)]: `*${n}* ${label.replace(/ in (.+)$/, " in *$1*")}` };
    made.push({ title: `Jobs · ${n} ${label}`, short: short.caption, long: long.caption, card });
  }
  for (const j of match.jobs.slice(0, Math.max(0, count - made.length))) {
    const long = jobPost("facebook", j), short = jobPost("x", j);
    made.push({ title: `Job · ${j.title} · ${j.area}`, short: short.caption, long: long.caption, card: { ...long.card, contentType: "jobs" } });
  }
  return { made, match };
}

/** Countdown days a description names: "T-10", "10 days", "day 5", a theme ("safety", "students"), or launch day. */
export function launchDays(brief: string, daysToLaunch: number | null, count: number): number[] {
  const b = brief.toLowerCase(), days = new Set<number>();
  for (const m of b.matchAll(/\bt-?\s?(\d{1,2})\b|\b(\d{1,2})\s*days?\b|\bday\s*(\d{1,2})\b/g)) { const n = Number(m[1] ?? m[2] ?? m[3]); if (n >= 0 && n < COUNTDOWN.length) days.add(n); }
  if (/launch day|it'?s live|we'?re live|go live/.test(b)) days.add(0);
  if (/tomorrow|last day|final day/.test(b)) days.add(1);
  const ws = words(b).filter((w) => !STOP.has(w) && !/^(launch|countdown|days?|post|posts)$/.test(w));
  COUNTDOWN.forEach((c, i) => { if (ws.some((w) => words(`${c.theme} ${c.sub}`).some((x) => names(w, x)))) days.add(i); });
  let out = [...days];
  if (!out.length) { // the next days of the countdown, or a spread of it before a launch date is set
    const from = daysToLaunch !== null && daysToLaunch >= 0 && daysToLaunch < COUNTDOWN.length ? daysToLaunch : null;
    out = from !== null ? Array.from({ length: count }, (_, i) => from - i).filter((d) => d >= 0) : [30, 21, 14, 7, 3, 1];
  }
  return out.sort((a, b2) => b2 - a).slice(0, count);
}

export function generateLaunchDesigns(brief: string, daysToLaunch: number | null, count: number): Made[] {
  return launchDays(brief, daysToLaunch, count).map((d) => {
    const c = COUNTDOWN[d];
    const tail = d === 0 ? "Download Hourpay today." : "Join the waitlist and be first in line.";
    return { title: `Countdown · T-${d} · ${c.theme}`, short: `${c.caption}`.slice(0, 250), long: `${c.caption}\n\n${tail} #EverySkillPays`, card: { ...launchCard(d, c), contentType: "launch" } };
  });
}
