import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { rulesFor } from "../lib/rules.js";
import { aheadOfUtc, countryOf, HOME } from "../lib/countries.js";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { bad, conflict } from "../lib/util.js";
import { requireUser } from "./auth.js";

/**
 * When a worker is busy, and when they want work.
 *
 *  - Clash guard (a hard rule): nobody is booked for two things at once. Hourly jobs, and on-site fixed-price jobs, take
 *    their hours on each day from the start time; two on-site bookings also need config.matching.travelBufferMin between
 *    them. Remote fixed-price work is done whenever suits, so it never clashes. Applying (by hand or automatically) and
 *    booking (hirer accepts, worker takes a direct hire or gig, a day is moved) all refuse a clash.
 *  - Availability (the worker's own choice): paused for a day, a period or until further notice; weekly working hours;
 *    the most hours a day. Job alerts and auto-apply follow it. Applying by hand is always the worker's call.
 *
 * All days and hours are the job's country's time (a block's `ahead`): Lagos is UTC+1 and Accra UTC, no daylight saving.
 */

const H = 3_600_000;
export const ACTIVE_SHIFT = ["scheduled", "arrived", "in_progress"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface Block { start: number; end: number; onsite: boolean; /** Minutes needed before and after another on-site booking (the job's country's rule). */ gapMin?: number;
  /** The country's clock, ms ahead of UTC (Nigeria's when missing). */ ahead?: number; title?: string; engagementId?: string }
export interface Availability { paused: boolean; pausedFrom: string | null; resumeAt: string | null; weekly: (null | [number, number])[] | null; maxHoursPerDay: number | null }

const local = (t: number, ahead = H) => new Date(t + ahead);
export const lagosDate = (t: number, ahead = H) => local(t, ahead).toISOString().slice(0, 10);
const hourText = (h: number) => (h === 0 || h === 24 ? "midnight" : h === 12 ? "noon" : h < 12 ? `${h} am` : `${h - 12} pm`);
const clock = (t: number, ahead = H) => {
  const d = local(t, ahead), h = d.getUTCHours(), m = d.getUTCMinutes();
  if (!m) return hourText(h);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
export const dayText = (t: number, ahead = H) => { const d = local(t, ahead); return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
export const blockText = (b: Pick<Block, "start" | "end" | "ahead">) => `${dayText(b.start, b.ahead)}, ${clock(b.start, b.ahead)}–${clock(b.end, b.ahead)}`;

/** The hours a job takes, day by day. Empty for remote fixed-price work (done whenever suits). */
export function jobBlocks(j: { starts_at: string | Date; hours_per_day: number | string; days: number; work_mode?: string | null; pay_type?: string | null; title?: string; country?: string }): Block[] {
  const onsite = (j.work_mode ?? "onsite") !== "remote";
  if (!onsite && j.pay_type === "fixed") return [];
  const start = new Date(j.starts_at).getTime(), len = Number(j.hours_per_day) * H;
  const gapMin = rulesFor(j.country ?? HOME).matching.travelBufferMin, ahead = aheadOfUtc(j.country ?? HOME);
  return Array.from({ length: Math.max(1, Number(j.days)) }, (_, i) => ({ start: start + i * 24 * H, end: start + i * 24 * H + len, onsite, gapMin, ahead, title: j.title }));
}

/** Everything these workers are booked for from yesterday on (shifts not yet finished), by worker. */
export async function bookedBlocks(q: Pick<Q, "query">, workerIds: string[], opts: { excludeEngagementId?: string } = {}): Promise<Map<string, Block[]>> {
  const out = new Map<string, Block[]>();
  const ids = [...new Set(workerIds)];
  if (!ids.length) return out;
  const rows = await q.query(
    `SELECT e.worker_id, e.id AS engagement_id, s.scheduled_start, e.hours_per_day, e.pay_type, j.work_mode, j.title, j.country
       FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id
      WHERE e.worker_id = ANY($1::uuid[]) AND s.status = ANY($2::text[]) AND s.scheduled_start > now() - interval '1 day'
        AND ($3::uuid IS NULL OR e.id <> $3::uuid)`,
    [ids, ACTIVE_SHIFT, opts.excludeEngagementId ?? null]);
  for (const r of rows) {
    const onsite = (r.work_mode ?? "onsite") !== "remote";
    if (!onsite && r.pay_type === "fixed") continue;
    const start = new Date(r.scheduled_start).getTime();
    const list = out.get(r.worker_id) ?? [];
    list.push({ start, end: start + Number(r.hours_per_day) * H, onsite, ahead: aheadOfUtc(r.country), title: r.title, engagementId: r.engagement_id });
    out.set(r.worker_id, list);
  }
  return out;
}

/** The first booking a job would collide with, counting travel time between two on-site jobs. */
export function findClash(job: Block[], booked: Block[]): { mine: Block; theirs: Block } | null {
  for (const a of job) for (const b of booked) {
    const buf = a.onsite && b.onsite ? (a.gapMin ?? config.matching.travelBufferMin) * 60_000 : 0;
    if (a.start < b.end + buf && b.start < a.end + buf) return { mine: a, theirs: b };
  }
  return null;
}

const clashText = (c: { theirs: Block }) => `"${c.theirs.title ?? "another job"}" on ${blockText(c.theirs)}`;

/**
 * Refuse a booking or application that collides with one the worker already has. `who` decides the wording:
 * the worker hears what they're booked for; a hirer only hears that the worker is busy then.
 */
export async function assertNoClash(q: Pick<Q, "query">, workerId: string, blocks: Block[], who: "worker" | "hirer", opts: { workerName?: string; excludeEngagementId?: string } = {}) {
  if (!blocks.length) return;
  const booked = (await bookedBlocks(q, [workerId], opts)).get(workerId) ?? [];
  const c = findClash(blocks, booked);
  if (!c) return;
  const travel = c.mine.onsite && c.theirs.onsite && !(c.mine.start < c.theirs.end && c.theirs.start < c.mine.end);
  throw conflict("schedule_clash", who === "worker"
    ? `You're already booked for ${clashText(c)}${travel ? `, too close to get from one to the other (${c.mine.gapMin ?? config.matching.travelBufferMin} min between on-site jobs)` : ""}. Choose a job at another time, or cancel that day first`
    : `${opts.workerName ?? "This worker"} is already booked at that time (${dayText(c.mine.start, c.mine.ahead)}). Choose someone else, or ask them about another time`,
    { day: lagosDate(c.mine.start, c.mine.ahead) });
}

/** The worker-facing clash message for this job, or null when they are free then (for the job page and feed). */
export async function clashMessage(q: Pick<Q, "query">, workerId: string, blocks: Block[]): Promise<string | null> {
  try { await assertNoClash(q, workerId, blocks, "worker"); return null; }
  catch (e: any) { if (e?.code === "schedule_clash") return e.message; throw e; }
}

/**
 * Once a worker is booked, their other pending offers for the same time can't go ahead: withdraw them and tell those
 * hirers, so nobody waits on someone who is busy. Direct hires and gig bookings stay for the worker to answer.
 */
export async function withdrawClashingOffers(q: Q, workerId: string, booked: Block[], notifyHirer: (hirerId: string, jobTitle: string) => Promise<unknown>): Promise<number> {
  if (!booked.length) return 0;
  const pend = await q.query(
    `SELECT o.id, j.hirer_id, j.title, j.starts_at, j.hours_per_day, j.days, j.work_mode, j.pay_type, j.country FROM offers o JOIN jobs j ON j.id=o.job_id
      WHERE o.worker_id=$1 AND o.status='pending' AND j.invited_worker_id IS NULL`, [workerId]);
  let n = 0;
  for (const p of pend) {
    if (!findClash(jobBlocks(p), booked)) continue;
    await q.query(`DELETE FROM offers WHERE id=$1 AND status='pending'`, [p.id]);
    await notifyHirer(p.hirer_id, p.title);
    n++;
  }
  return n;
}

/** Defaults: always available, no working hours, no daily limit. */
export async function availabilityFor(q: Pick<Q, "query">, ids: string[]): Promise<Map<string, Availability>> {
  const out = new Map<string, Availability>();
  if (!ids.length) return out;
  const rows = await q.query(`SELECT * FROM worker_availability WHERE user_id = ANY($1::uuid[])`, [[...new Set(ids)]]);
  for (const r of rows) out.set(r.user_id, {
    paused: r.paused, pausedFrom: r.paused_from ? new Date(r.paused_from).toISOString() : null, resumeAt: r.resume_at ? new Date(r.resume_at).toISOString() : null,
    weekly: r.weekly ?? null, maxHoursPerDay: r.max_hours_per_day ?? null,
  });
  return out;
}
const NONE: Availability = { paused: false, pausedFrom: null, resumeAt: null, weekly: null, maxHoursPerDay: null };

/** Whether a pause covers this moment. A pause that has ended counts as not paused. */
export function pauseCovers(a: Availability, t: number) {
  if (!a.paused) return false;
  const from = a.pausedFrom ? new Date(a.pausedFrom).getTime() : -Infinity, until = a.resumeAt ? new Date(a.resumeAt).getTime() : Infinity;
  return t >= from && t < until;
}
export const pausedNow = (a: Availability, now = Date.now()) => pauseCovers(a, now);

/**
 * Why a job doesn't suit this worker's own availability, or null if it does. `window` is the job's span, for remote
 * fixed-price work that has no set hours (only a pause applies to it).
 */
export function availabilityBlock(a: Availability | undefined, blocks: Block[], booked: Block[], window: { start: number; end: number; ahead?: number }): string | null {
  a ??= NONE;
  if (a.paused) {
    const hit = blocks.length ? blocks.find((b) => pauseCovers(a, b.start)) : (pauseCovers(a, window.start) || pauseCovers(a, window.end - 1) ? { start: window.start } : null);
    if (hit) return a.resumeAt ? `You paused work until ${dayText(new Date(a.resumeAt).getTime(), window.ahead)}` : "You paused work";
  }
  if (a.weekly) {
    for (const b of blocks) {
      const d = local(b.start, b.ahead), day = d.getUTCDay(), w = a.weekly[day];
      const from = d.getUTCHours() + d.getUTCMinutes() / 60, to = from + (b.end - b.start) / H;
      if (!w) return `You don't work on ${DAYS[day]}s`;
      if (from < w[0] || to > w[1]) return `Outside your working hours (${DAYS[day]} ${hourText(w[0])}–${hourText(w[1])})`;
    }
  }
  if (a.maxHoursPerDay) {
    const byDay = new Map<string, number>();
    for (const b of booked) byDay.set(lagosDate(b.start, b.ahead), (byDay.get(lagosDate(b.start, b.ahead)) ?? 0) + (b.end - b.start) / H);
    for (const b of blocks) {
      const day = lagosDate(b.start, b.ahead), have = byDay.get(day) ?? 0;
      if (have + (b.end - b.start) / H > a.maxHoursPerDay) return `Over your ${a.maxHoursPerDay}-hour day (${dayText(b.start, b.ahead)}: ${Math.round(have * 10) / 10} h already booked)`;
    }
  }
  return null;
}

/**
 * Which of these workers can be told about (and auto-applied to) a job: not booked at that time and available by their
 * own settings. Returns the reason for each one left out.
 */
export async function whoIsFree(q: Pick<Q, "query">, workerIds: string[], j: Parameters<typeof jobBlocks>[0]): Promise<Map<string, string | null>> {
  const blocks = jobBlocks(j);
  const start = new Date(j.starts_at).getTime();
  const window = { start, end: start + Math.max(1, Number(j.days)) * 24 * H, ahead: aheadOfUtc(j.country ?? HOME) };
  const [booked, avail] = await Promise.all([bookedBlocks(q, workerIds), availabilityFor(q, workerIds)]);
  const out = new Map<string, string | null>();
  for (const id of workerIds) {
    const mine = booked.get(id) ?? [];
    const c = findClash(blocks, mine);
    out.set(id, c ? `Booked for ${clashText(c)}` : availabilityBlock(avail.get(id), blocks, mine, window));
  }
  return out;
}

const hourPair = z.tuple([z.number().int().min(0).max(23), z.number().int().min(1).max(24)]).refine(([a, b]) => b > a, "Working hours: the end must be after the start");
const AvailabilityBody = z.object({
  pause: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("off") }),
    z.object({ mode: z.literal("today") }),
    z.object({ mode: z.literal("dates"), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    z.object({ mode: z.literal("indefinite") }),
  ]).optional(),
  weekly: z.array(hourPair.nullable()).length(7).nullable().optional(),
  maxHoursPerDay: z.number().int().min(1).max(24).nullable().optional(),
});
/** Midnight at the start of a date on that country's clock. */
const midnight = (date: string, ahead: number) => new Date(`${date}T00:00:00Z`).getTime() - ahead;

export function availabilityRoutes(app: FastifyInstance, db: Db) {
  async function view(userId: string) {
    const a = (await availabilityFor(db, [userId])).get(userId) ?? NONE;
    const mine = (await bookedBlocks(db, [userId])).get(userId) ?? [];
    const now = Date.now();
    const days = new Map<string, { date: string; label: string; hours: number; jobs: { title: string; when: string }[] }>();
    for (const b of mine.filter((x) => x.end > now).sort((x, y) => x.start - y.start)) {
      const d = lagosDate(b.start, b.ahead);
      const e = days.get(d) ?? { date: d, label: dayText(b.start, b.ahead), hours: 0, jobs: [] };
      e.hours = Math.round((e.hours + (b.end - b.start) / H) * 10) / 10;
      e.jobs.push({ title: b.title ?? "Job", when: `${clock(b.start, b.ahead)}–${clock(b.end, b.ahead)}` });
      days.set(d, e);
    }
    const ended = a.paused && a.resumeAt && new Date(a.resumeAt).getTime() <= now;
    return {
      paused: a.paused && !ended, pausedNow: pausedNow(a, now), pausedFrom: ended ? null : a.pausedFrom, resumeAt: ended ? null : a.resumeAt,
      weekly: a.weekly, maxHoursPerDay: a.maxHoursPerDay, booked: [...days.values()].slice(0, 14),
      travelBufferMin: rulesFor(await countryOf(db, userId)).matching.travelBufferMin,
    };
  }
  app.get("/v1/me/availability", { preHandler: requireUser }, async (req) => view(req.user!.id));

  app.put("/v1/me/availability", { preHandler: requireUser }, async (req) => {
    const b = AvailabilityBody.parse(req.body ?? {});
    const u = req.user!.id;
    const cur = (await availabilityFor(db, [u])).get(u) ?? NONE;
    let { paused, pausedFrom, resumeAt } = cur;
    if (b.pause) {
      const ahead = aheadOfUtc(await countryOf(db, u)), today = lagosDate(Date.now(), ahead);
      if (b.pause.mode === "off") { paused = false; pausedFrom = null; resumeAt = null; }
      else if (b.pause.mode === "indefinite") { paused = true; pausedFrom = null; resumeAt = null; }
      else if (b.pause.mode === "today") { paused = true; pausedFrom = null; resumeAt = new Date(midnight(today, ahead) + 24 * H).toISOString(); }
      else {
        if (b.pause.until < b.pause.from) throw bad("The last day must be on or after the first day");
        if (b.pause.until < today) throw bad("Choose dates from today on");
        if (midnight(b.pause.until, ahead) - midnight(b.pause.from, ahead) > 365 * 24 * H) throw bad("Pause for a year at most. To stop for longer, choose Until I turn it back on");
        paused = true;
        pausedFrom = b.pause.from <= today ? null : new Date(midnight(b.pause.from, ahead)).toISOString();
        resumeAt = new Date(midnight(b.pause.until, ahead) + 24 * H).toISOString(); // back on the morning after the last day
      }
    }
    const weekly = b.weekly === undefined ? cur.weekly : b.weekly;
    if (weekly && weekly.every((d) => !d)) throw bad("Choose at least one working day, or turn working hours off");
    const maxHours = b.maxHoursPerDay === undefined ? cur.maxHoursPerDay : b.maxHoursPerDay;
    await db.query(
      `INSERT INTO worker_availability (user_id, paused, paused_from, resume_at, weekly, max_hours_per_day, updated_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6, now())
       ON CONFLICT (user_id) DO UPDATE SET paused=$2, paused_from=$3, resume_at=$4, weekly=$5::jsonb, max_hours_per_day=$6, updated_at=now()`,
      [u, paused, pausedFrom, resumeAt, weekly ? JSON.stringify(weekly) : null, maxHours]);
    return view(u);
  });
}
