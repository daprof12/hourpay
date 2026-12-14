import type { FastifyInstance } from "fastify";
import { feesOf, JOB_FEES } from "../lib/fees.js";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { conflict, forbidden, notFound } from "../lib/util.js";
import { requireAdmin, requireUser } from "./auth.js";
import { shortName } from "./locations.js";
import { shiftAmounts } from "./work.js";

/**
 * Ratings & reviews, and the earned portfolio.
 *
 * A worker's portfolio is not something they upload: it is built from work done and paid through Hourpay
 * (jobs, hours, money earned) and what hirers said about it (ratings and reviews). Nobody can add to it
 * except by doing the work, which is why hirers can trust it.
 *
 *  - Either side reviews the other once per booking, after at least one shift has been paid.
 *  - The review can be changed for 7 days, then it's locked.
 *  - Phone numbers are removed from comments (keeps people from taking deals off the platform).
 *  - Staff can hide an abusive review; it stops counting but is kept.
 */
const EDIT_DAYS = 7;
/** Shifts that still have something to happen: the job isn't over while any is in one of these. */
export const OPEN_SHIFT = ["scheduled", "arrived", "in_progress", "awaiting_approval", "disputed"];
/** A booking can be reviewed once it's over and at least one day was paid (not after day 1 of a 3-day job). */
export const reviewable = (shifts: { status: string }[]) =>
  shifts.some((s) => s.status === "approved") && !shifts.some((s) => OPEN_SHIFT.includes(s.status));
const PHONE = /(\+?234[\s-]?|0)[789][01](?:[\s-]?\d){8}/g;
const n = (v: unknown) => Number(v ?? 0);
const round1 = (x: number) => Math.round(x * 10) / 10;

export const cleanComment = (s?: string | null) => (s ? s.replace(PHONE, "[number removed]").trim() || null : null);

/** Average rating and count for a user, as a worker or as a hirer. */
export async function ratingOf(q: Q, userId: string, direction: "hirer_to_worker" | "worker_to_hirer") {
  const r = await q.one(`SELECT avg(rating)::float AS avg, count(*)::int AS n FROM reviews WHERE reviewee_id=$1 AND direction=$2 AND NOT hidden`, [userId, direction]);
  return { rating: r.n ? round1(r.avg) : null, reviews: r.n as number };
}

/** The worker's track record, built only from paid work and hirers' reviews. */
export async function buildPortfolio(q: Q, userId: string, opts: { showEarnings: boolean }) {
  const shifts = await q.query(
    `SELECT e.id AS engagement_id, e.hirer_id, e.rate_kobo, e.pay_type, e.days AS eng_days, sh.billable_minutes, j.category, ${JOB_FEES}
       FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id JOIN jobs j ON j.id=e.job_id
      WHERE e.worker_id=$1 AND sh.status='approved'`,
    [userId],
  );
  const earned = shifts.reduce((t, s) => t + shiftAmounts(n(s.rate_kobo), s.billable_minutes ?? 0, s.pay_type, s.eng_days, feesOf(s)).workerNet, 0);
  const minutes = shifts.reduce((t, s) => t + (s.billable_minutes ?? 0), 0);
  const engagements = new Set(shifts.map((s) => s.engagement_id));
  const perHirer = new Map<string, Set<string>>();
  for (const s of shifts) perHirer.set(s.hirer_id, (perHirer.get(s.hirer_id) ?? new Set()).add(s.engagement_id));

  const reviews = await q.query(
    `SELECT r.rating, j.category FROM reviews r JOIN engagements e ON e.id=r.engagement_id JOIN jobs j ON j.id=e.job_id
      WHERE r.reviewee_id=$1 AND r.direction='hirer_to_worker' AND NOT r.hidden`,
    [userId],
  );
  const breakdown = [5, 4, 3, 2, 1].map((stars) => ({ stars, count: reviews.filter((r) => r.rating === stars).length }));
  const avg = reviews.length ? round1(reviews.reduce((t, r) => t + r.rating, 0) / reviews.length) : null;

  // Per skill: jobs done and average rating, so a profile can say "Electrician · 14 jobs · 4.9★".
  const bySkill: Record<string, { jobs: number; rating: number | null; reviews: number }> = {};
  for (const s of shifts) {
    bySkill[s.category] ??= { jobs: 0, rating: null, reviews: 0 };
  }
  for (const id of engagements) {
    const cat = shifts.find((s) => s.engagement_id === id)!.category;
    bySkill[cat].jobs++;
  }
  for (const cat of Object.keys(bySkill)) {
    const rs = reviews.filter((r) => r.category === cat);
    bySkill[cat].reviews = rs.length;
    bySkill[cat].rating = rs.length ? round1(rs.reduce((t, r) => t + r.rating, 0) / rs.length) : null;
  }

  const jobs = await q.query(
    `SELECT e.id, e.rate_kobo, e.pay_type, e.days AS eng_days, ${JOB_FEES}, j.title, j.category, CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS category_name, j.area, j.city, j.state, h.name AS hirer_name,
            count(sh.id)::int AS days, coalesce(sum(sh.billable_minutes),0)::int AS minutes, array_agg(sh.billable_minutes) AS minute_list,
            max(sh.approved_at) AS last_at, r.rating, r.comment, r.created_at AS reviewed_at
       FROM engagements e JOIN jobs j ON j.id=e.job_id JOIN categories c ON c.slug=j.category JOIN users h ON h.id=e.hirer_id
       JOIN shifts sh ON sh.engagement_id=e.id AND sh.status='approved'
       LEFT JOIN reviews r ON r.engagement_id=e.id AND r.direction='hirer_to_worker' AND NOT r.hidden
      WHERE e.worker_id=$1
      GROUP BY e.id, j.id, c.name, h.name, r.id
      ORDER BY max(sh.approved_at) DESC NULLS LAST LIMIT 30`,
    [userId],
  );

  return {
    summary: {
      jobsDone: engagements.size,
      shifts: shifts.length,
      hours: Math.round(minutes / 60),
      hirers: perHirer.size,
      repeatHirers: [...perHirer.values()].filter((s) => s.size >= 2).length,
      earnedKobo: opts.showEarnings ? earned : null,
      rating: avg,
      reviews: reviews.length,
      breakdown,
    },
    bySkill,
    jobs: jobs.map((j) => ({
      id: j.id,
      title: j.title,
      category: j.category,
      categoryName: j.category_name,
      place: j.city ? `${j.area ? `${j.area}, ` : ""}${j.city}` : j.area,
      days: j.days,
      hours: round1(j.minutes / 60),
      earnedKobo: opts.showEarnings ? (j.minute_list as number[]).reduce((t, m) => t + shiftAmounts(n(j.rate_kobo), m ?? 0, j.pay_type, j.eng_days, feesOf(j)).workerNet, 0) : null,
      completedAt: j.last_at,
      hirer: shortName(j.hirer_name) || "Hirer",
      review: j.rating ? { rating: j.rating, comment: j.comment, at: j.reviewed_at } : null,
    })),
  };
}

export function reviewRoutes(app: FastifyInstance, db: Db) {
  // Leave or change a review for the other side of a booking.
  app.post("/v1/engagements/:id/review", { preHandler: requireUser }, async (req) => {
    const b = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(500).optional() }).parse(req.body);
    const e = await db.one(`SELECT * FROM engagements WHERE id=$1`, [(req.params as any).id]);
    if (!e) throw notFound("Booking");
    const me = req.user!.id;
    if (e.worker_id !== me && e.hirer_id !== me) throw forbidden();
    const shifts = await db.query(`SELECT status FROM shifts WHERE engagement_id=$1`, [e.id]);
    if (!shifts.some((s) => s.status === "approved")) throw conflict("not_yet", "You can leave a review once at least one shift has been paid");
    if (!reviewable(shifts)) throw conflict("not_yet", "You can leave a review when the job is finished, after the last day");
    const isHirer = e.hirer_id === me;
    const existing = await db.one(`SELECT id, created_at FROM reviews WHERE engagement_id=$1 AND reviewer_id=$2`, [e.id, me]);
    if (existing && Date.now() - new Date(existing.created_at).getTime() > EDIT_DAYS * 86_400_000) {
      throw conflict("review_locked", `Reviews can only be changed for ${EDIT_DAYS} days`);
    }
    const comment = cleanComment(b.comment);
    const r = existing
      ? await db.one(`UPDATE reviews SET rating=$2, comment=$3, updated_at=now() WHERE id=$1 RETURNING *`, [existing.id, b.rating, comment])
      : await db.one(
          `INSERT INTO reviews (engagement_id, reviewer_id, reviewee_id, direction, rating, comment) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
          [e.id, me, isHirer ? e.worker_id : e.hirer_id, isHirer ? "hirer_to_worker" : "worker_to_hirer", b.rating, comment],
        );
    return { id: r.id, rating: r.rating, comment: r.comment, editableUntil: new Date(new Date(r.created_at).getTime() + EDIT_DAYS * 86_400_000).toISOString() };
  });

  // ---- Staff moderation ----
  app.get("/v1/admin/users/:id/reviews", { preHandler: requireAdmin }, async (req) => {
    const rows = await db.query(
      `SELECT r.*, a.name AS reviewer_name, j.title, j.id AS job_id FROM reviews r JOIN users a ON a.id=r.reviewer_id JOIN engagements e ON e.id=r.engagement_id JOIN jobs j ON j.id=e.job_id
        WHERE r.reviewee_id=$1 OR r.reviewer_id=$1 ORDER BY r.created_at DESC LIMIT 100`,
      [(req.params as any).id],
    );
    const id = (req.params as any).id;
    return rows.map((r) => ({
      id: r.id, received: r.reviewee_id === id, direction: r.direction, rating: r.rating, comment: r.comment, hidden: r.hidden, hiddenReason: r.hidden_reason,
      reviewer: { id: r.reviewer_id, name: r.reviewer_name }, revieweeId: r.reviewee_id, job: r.title, jobId: r.job_id, createdAt: r.created_at,
    }));
  });

  app.post("/v1/admin/reviews/:id", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ hidden: z.boolean(), reason: z.string().trim().min(10).max(500) }).parse(req.body);
    const r = await db.tx(async (q) => {
      const r = await q.one(`UPDATE reviews SET hidden=$2, hidden_reason=$3 WHERE id=$1 RETURNING id`, [(req.params as any).id, b.hidden, b.hidden ? b.reason : null]);
      if (!r) throw notFound("Review");
      await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`, [req.user!.id, b.hidden ? "review.hide" : "review.restore", r.id, JSON.stringify({ reason: b.reason })]);
      return r;
    });
    return { ok: true, id: r.id };
  });
}
