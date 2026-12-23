import type { Db } from "../db.js";
import { money } from "../lib/money.js";
import { timeZoneOf } from "../lib/countries.js";
import { closeJob } from "./marketplace.js";
import { notify } from "./notify.js";
import { CASH, debtOf } from "./cash.js";
import { refreshUserPlaces } from "../lib/userPlace.js";
import { pageSafetyOnCall } from "./safety-oncall.js";

/**
 * Housekeeping that keeps money and posts from getting stuck. Runs with the other sweeps (server.ts), every 30 s.
 *  - A live job whose start time passed hours ago stops taking workers: places nobody took are refunded.
 *  - A gig booking the worker let lapse is closed and refunded.
 *  - A draft (never funded) gets one reminder; a draft whose start time passed is withdrawn.
 *  - A worker who owes commission from cash/transfer jobs is told 2 days before it blocks cash jobs.
 */
export const START_GRACE_HOURS = 6; // after this long past the start, nobody new can sensibly take the job
const DEBT_WARN_DAYS = 2;

export async function runUpkeep(db: Db) {
  await pageSafetyOnCall(db); // urgent safety alerts nobody has acknowledged yet
  await refreshUserPlaces(db, { limit: 500 }); // state/city for staff reports, for new users and anyone who moved
  await db.query(`DELETE FROM otp_sends WHERE sent_at < now() - interval '2 days'`); // OTP rate-limit log
  await db.query(`DELETE FROM code_messages WHERE created_at < now() - interval '2 days'`);
  // 1. Started long ago and still open.
  const stale = await db.query(
    `SELECT id FROM jobs WHERE status='live' AND starts_at < now() - make_interval(hours => $1) LIMIT 100`, [START_GRACE_HOURS]);
  for (const s of stale) {
    const r = await db.tx((q) => closeJob(q, s.id, "The start time passed"));
    if (!r) continue;
    await notify(db, r.hirerId, r.booked > 0 ? {
      kind: "payment", ref: `closed:${s.id}`, outside: "always",
      title: `Open places closed: "${r.title}"`,
      body: `It has started, so the ${r.placesClosed} place${r.placesClosed === 1 ? "" : "s"} nobody took ${r.placesClosed === 1 ? "is" : "are"} closed.${r.refundedKobo ? ` ${money(r.refundedKobo, r.country)} is back in your wallet.` : ""} Your booked worker${r.booked === 1 ? "" : "s"} carry on as planned.`,
      link: "/hire",
    } : {
      kind: "payment", ref: `closed:${s.id}`, outside: "always",
      title: `Nobody took "${r.title}"`,
      body: `The start time has passed, so we closed it.${r.refundedKobo ? ` ${money(r.refundedKobo, r.country)} is back in your wallet.` : ""} Post it again with a new time, a higher rate, or try Gigs.`,
      link: "/hire",
    });
  }

  // 2. Gig bookings the worker never answered (their 24 hours ran out).
  const lapsed = await db.query(
    `SELECT j.id FROM jobs j WHERE j.status='live' AND j.gig_id IS NOT NULL AND j.filled=0
        AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.job_id=j.id AND o.status IN ('pending','accepted')) LIMIT 100`);
  for (const g of lapsed) {
    const r = await db.tx((q) => closeJob(q, g.id, "The worker didn't answer the gig booking"));
    if (!r) continue;
    await notify(db, r.hirerId, {
      kind: "payment", ref: `closed:${g.id}`, outside: "always",
      title: `No answer on your gig booking`,
      body: `The worker didn't reply to "${r.title}" in time.${r.refundedKobo ? ` ${money(r.refundedKobo, r.country)} is back in your wallet.` : ""} Other gigs are in Hire → Nearby → Gigs.`,
      link: "/hire/workers?view=gigs",
    });
  }

  // 3. Drafts: withdraw those whose start passed (nothing was paid), remind the rest once after a day.
  const pastDrafts = await db.query(`SELECT id FROM jobs WHERE status='draft' AND starts_at < now() LIMIT 100`);
  for (const d of pastDrafts) {
    const r = await db.tx((q) => closeJob(q, d.id, "The start time passed before it was funded"));
    if (r) await notify(db, r.hirerId, { kind: "payment", ref: `closed:${d.id}`, title: `"${r.title}" wasn't posted`, body: "It was never funded and its start time has passed. Post it again with a new time when you're ready.", link: "/hire/new" });
  }
  const drafts = await db.query(
    `UPDATE jobs SET draft_reminded_at=now()
      WHERE id IN (SELECT id FROM jobs WHERE status='draft' AND draft_reminded_at IS NULL AND created_at < now() - interval '24 hours' AND starts_at > now() LIMIT 100)
      RETURNING id, hirer_id, title`);
  for (const d of drafts) {
    await notify(db, d.hirer_id, {
      kind: "payment", ref: `draft:${d.id}`, outside: "prefs",
      title: `"${d.title}" isn't live yet`, body: "Workers can't see it until it's funded. Fund it from My jobs, or cancel it if you no longer need it.", link: "/hire",
    });
  }

  // 4. Commission owed from cash/transfer jobs: warn before it blocks them (7 days, or the money limit).
  const owing = await db.query(
    `SELECT id FROM users WHERE debt_since IS NOT NULL AND debt_since < now() - make_interval(days => $1)
        AND (debt_reminded_at IS NULL OR debt_reminded_at < debt_since) LIMIT 100`, [CASH.debtDays - DEBT_WARN_DAYS]);
  for (const u of owing) {
    await db.query(`UPDATE users SET debt_reminded_at=now() WHERE id=$1`, [u.id]);
    const d = await debtOf(db, u.id);
    if (d.owedKobo <= 0 || d.blocked) continue;
    await notify(db, u.id, {
      kind: "payment", ref: `debt:${u.id}:${new Date(d.since!).getTime()}`, outside: "always",
      title: `${money(d.owedKobo, d.country)} commission due`,
      body: `From your cash and transfer jobs. Pay it by ${d.dueBy!.toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: timeZoneOf(d.country) })} to keep taking them: add it to your Hourpay wallet, or it's taken from your next wallet payment. Wallet jobs aren't affected.`,
      link: "/wallet",
    });
  }
}
