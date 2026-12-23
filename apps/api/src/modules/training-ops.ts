import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { adminCountry, inCountry } from "./countries.js";
import { currencyOf, HOME } from "../lib/countries.js";
import { money } from "../lib/money.js";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { conflict, notFound } from "../lib/util.js";
import { requireAdmin, requireUser } from "./auth.js";
import { enrollmentEscrow, platform, post, userAvail } from "./ledger.js";
import { textUser } from "./outreach.js";

/**
 * Training operations. Learner money sits in escrow per enrolment until the provider marks the learner complete
 * (provider paid, Hourpay keeps its commission) or the learner cancels within 48 h (refund). This module covers
 * everything after that: learners reporting a problem, staff pausing courses, and staff settling an enrolment
 * either way when the two sides can't, so money is never stuck.
 */

const Reason = z.string().trim().min(10, "Give a reason of at least 10 characters").max(500);
const DAY = 86_400_000;
const n = (v: unknown) => Number(v ?? 0);
const support = () => `WhatsApp +${config.whatsapp.supportNumber}`;

/** When the course should be over, and whether the provider is late marking it (course length + grace period). */
export function enrolmentTiming(createdAt: string | Date, durationWeeks: number) {
  const start = new Date(createdAt).getTime();
  const endsAt = new Date(start + durationWeeks * 7 * DAY);
  return { endsAt: endsAt.toISOString(), overdue: Date.now() > endsAt.getTime() + config.training.overdueGraceDays * DAY };
}
const OVERDUE_SQL = `(e.status='enrolled' AND e.created_at + make_interval(days => p.duration_weeks * 7 + ${config.training.overdueGraceDays}) < now())`;

/** Pay the provider for a completed learner (escrow → provider, commission → Hourpay). Used by providers and staff. */
export async function payOutEnrolment(q: Q, e: { id: string; price_kobo: unknown; owner_id: string; title: string }) {
  const price = n(e.price_kobo);
  const commission = Math.round((price * config.training.commissionBps) / 10_000);
  await q.query(`UPDATE training_enrollments SET status='completed', completed_at=now() WHERE id=$1`, [e.id]);
  if (price > 0) {
    await post(q, {
      kind: "training_payout", idempotencyKey: `enrol-pay:${e.id}`, refType: "enrollment", refId: e.id, memo: `Training completed: ${e.title}`,
      lines: [
        { account: enrollmentEscrow(e.id), amountKobo: -price },
        { account: userAvail(e.owner_id), amountKobo: price - commission },
        { account: platform("training_revenue"), amountKobo: commission },
      ],
    });
  }
  return { paidKobo: price - commission, commissionKobo: commission };
}

const audit = (q: { query: Db["query"] }, actor: string, action: string, target: string, detail?: object) =>
  q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`, [actor, action, target, detail ? JSON.stringify(detail) : null]);

export function trainingOpsRoutes(app: FastifyInstance, db: Db) {
  // ---------------------------------------------------------------- Learner: report a problem
  app.post("/v1/enrollments/:id/issue", { preHandler: requireUser }, async (req) => {
    const { text } = z.object({ text: z.string().trim().min(10, "Tell us what went wrong in a sentence or two").max(1000) }).parse(req.body);
    const e = await db.one(
      `SELECT e.*, p.title, b.owner_id, b.name AS business_name, o.phone AS owner_phone
         FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN businesses b ON b.id=p.business_id JOIN users o ON o.id=b.owner_id
        WHERE e.id=$1`,
      [(req.params as any).id],
    );
    if (!e || e.learner_id !== req.user!.id) throw notFound("Enrolment");
    if (e.status !== "enrolled") throw conflict("bad_state", `This enrolment is already ${e.status}`);
    await db.query(`UPDATE training_enrollments SET issue=$2, issue_at=now() WHERE id=$1`, [e.id, text]);
    await textUser(db, e.owner_phone, `A learner on "${e.title}" reported a problem to Hourpay. Our team will contact you. Their fee stays held until it's sorted. ${support()}`);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Staff: all courses, with money and problems
  app.get("/v1/admin/training", { preHandler: requireAdmin }, async (req) => {
    const qs = z.object({ filter: z.enum(["all", "live", "paused", "attention"]).default("all"), q: z.string().trim().max(60).optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT p.*, c.name AS category_name, b.id AS biz_id, b.name AS business, b.status AS biz_status, b.city, b.state,
              o.id AS owner_id, o.name AS owner_name, o.phone AS owner_phone, o.country,
              count(e.id) FILTER (WHERE e.status='enrolled')::int AS learning,
              count(e.id) FILTER (WHERE e.status='completed')::int AS completed,
              count(e.id) FILTER (WHERE e.status IN ('cancelled','refunded'))::int AS refunded,
              coalesce(sum(e.price_kobo) FILTER (WHERE e.status='enrolled'),0)::bigint AS held,
              count(e.id) FILTER (WHERE ${OVERDUE_SQL})::int AS overdue,
              count(e.id) FILTER (WHERE e.status='enrolled' AND e.issue IS NOT NULL)::int AS issues
         FROM training_programs p JOIN categories c ON c.slug=p.category JOIN businesses b ON b.id=p.business_id JOIN users o ON o.id=b.owner_id
         LEFT JOIN training_enrollments e ON e.program_id=p.id
        WHERE ($1::text IS NULL OR p.title ILIKE '%'||$1||'%' OR b.name ILIKE '%'||$1||'%' OR c.name ILIKE '%'||$1||'%') AND ($2::text IS NULL OR o.country=$2)
        GROUP BY p.id, c.name, b.id, o.id
        ORDER BY count(e.id) FILTER (WHERE e.status='enrolled' AND e.issue IS NOT NULL) DESC, count(e.id) FILTER (WHERE ${OVERDUE_SQL}) DESC, p.created_at DESC`,
      [qs.q && qs.q.length >= 2 ? qs.q : null, adminCountry(req.query)],
    );
    const moneyCountry = adminCountry(req.query) ?? HOME; // totals are in one currency
    const live = (r: any) => r.active && !r.admin_paused && r.biz_status === "approved";
    const keep = rows.filter((r) =>
      qs.filter === "live" ? live(r) : qs.filter === "paused" ? !live(r) : qs.filter === "attention" ? r.issues + r.overdue > 0 : true);
    const s = await db.one(
      `SELECT count(*) FILTER (WHERE e.status='enrolled')::int AS learning,
              count(*) FILTER (WHERE e.status='completed')::int AS completed,
              coalesce(sum(e.price_kobo) FILTER (WHERE e.status='enrolled' AND e.learner_id IN (SELECT id FROM users WHERE country=$2)),0)::bigint AS held,
              count(*) FILTER (WHERE ${OVERDUE_SQL})::int AS overdue,
              count(*) FILTER (WHERE e.status='enrolled' AND e.issue IS NOT NULL)::int AS issues
         FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id WHERE ${inCountry("e.learner_id", 1)}`, [adminCountry(req.query), moneyCountry],
    );
    const rev = await db.one(`SELECT abs(balance_kobo)::bigint AS k FROM ledger_accounts WHERE owner_type='platform' AND kind='training_revenue' AND currency=$1`, [currencyOf(moneyCountry)]);
    return {
      moneyCountry,
      summary: {
        courses: rows.length, live: rows.filter(live).length, learning: s.learning, completed: s.completed, heldKobo: n(s.held),
        commissionKobo: n(rev?.k), overdue: s.overdue, issues: s.issues, commissionPct: config.training.commissionBps / 100,
        overdueGraceDays: config.training.overdueGraceDays,
      },
      programs: keep.map((r) => ({
        id: r.id, title: r.title, description: r.description, mode: r.mode, durationWeeks: r.duration_weeks, priceKobo: n(r.price_kobo), seats: r.seats,
        categoryName: r.category_name, createdAt: r.created_at, country: r.country,
        active: r.active, adminPaused: r.admin_paused, adminNote: r.admin_note, live: live(r),
        business: { id: r.biz_id, name: r.business, status: r.biz_status, place: `${r.city}, ${r.state}`, owner: { id: r.owner_id, name: r.owner_name, phone: r.owner_phone } },
        learning: r.learning, completed: r.completed, refunded: r.refunded, heldKobo: n(r.held), overdue: r.overdue, issues: r.issues,
      })),
    };
  });

  app.get("/v1/admin/training/:id/enrollments", { preHandler: requireAdmin }, async (req) => {
    const rows = await db.query(
      `SELECT e.*, p.duration_weeks, u.name AS learner, u.phone AS learner_phone, r.name AS resolver
         FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN users u ON u.id=e.learner_id LEFT JOIN users r ON r.id=e.resolved_by
        WHERE e.program_id=$1 ORDER BY (e.status='enrolled' AND e.issue IS NOT NULL) DESC, e.status='enrolled' DESC, e.created_at DESC`,
      [(req.params as any).id],
    );
    return rows.map((e) => ({
      id: e.id, status: e.status, priceKobo: n(e.price_kobo), createdAt: e.created_at, completedAt: e.completed_at,
      learner: { id: e.learner_id, name: e.learner, phone: e.learner_phone },
      ...(e.status === "enrolled" ? enrolmentTiming(e.created_at, e.duration_weeks) : { endsAt: null, overdue: false }),
      issue: e.issue, issueAt: e.issue_at, resolution: e.resolution, resolvedBy: e.resolver,
    }));
  });

  // Pause (hide from learners; the provider can't resume it) or resume a course. Learners already enrolled keep their place.
  app.post("/v1/admin/training/:id", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ action: z.enum(["pause", "resume"]), reason: Reason }).parse(req.body);
    const p = await db.one(
      `SELECT p.id, p.title, o.phone FROM training_programs p JOIN businesses b ON b.id=p.business_id JOIN users o ON o.id=b.owner_id WHERE p.id=$1`,
      [(req.params as any).id],
    );
    if (!p) throw notFound("Course");
    if (b.action === "pause") await db.query(`UPDATE training_programs SET admin_paused=true, admin_note=$2 WHERE id=$1`, [p.id, b.reason]);
    else await db.query(`UPDATE training_programs SET admin_paused=false, admin_note=NULL, active=true WHERE id=$1`, [p.id]);
    await audit(db, req.user!.id, `program.${b.action}`, p.id, { reason: b.reason });
    await textUser(db, p.phone, b.action === "pause"
      ? `Hourpay paused your course "${p.title}": ${b.reason}. New learners can't enrol until it's resumed. Current learners aren't affected. ${support()}`
      : `Hourpay resumed your course "${p.title}". Learners can enrol again.`);
    return { ok: true };
  });

  // Settle an enrolment the two sides couldn't: refund the learner in full, or pay the provider as if marked complete.
  app.post("/v1/admin/enrollments/:id", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ action: z.enum(["refund", "complete"]), reason: Reason }).parse(req.body);
    const r = await db.tx(async (q) => {
      const e = await q.one(
        `SELECT e.*, p.title, b.owner_id, l.country, l.phone AS learner_phone, o.phone AS owner_phone
           FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN businesses b ON b.id=p.business_id
           JOIN users l ON l.id=e.learner_id JOIN users o ON o.id=b.owner_id
          WHERE e.id=$1 FOR UPDATE OF e`,
        [(req.params as any).id],
      );
      if (!e) throw notFound("Enrolment");
      if (e.status !== "enrolled") throw conflict("bad_state", `This enrolment is already ${e.status}`);
      const price = n(e.price_kobo);
      let out: { refundedKobo?: number; paidKobo?: number; commissionKobo?: number };
      if (b.action === "refund") {
        await q.query(`UPDATE training_enrollments SET status='refunded' WHERE id=$1`, [e.id]);
        if (price > 0) {
          await post(q, {
            kind: "training_refund", idempotencyKey: `enrol-admin-refund:${e.id}:${new Date(e.created_at).getTime()}`, refType: "enrollment", refId: e.id, memo: `Training refunded by Hourpay: ${e.title}`,
            lines: [{ account: enrollmentEscrow(e.id), amountKobo: -price }, { account: userAvail(e.learner_id), amountKobo: price }],
          });
        }
        out = { refundedKobo: price };
      } else {
        out = await payOutEnrolment(q, e);
      }
      await q.query(`UPDATE training_enrollments SET resolution=$2, resolved_by=$3 WHERE id=$1`, [e.id, b.reason, req.user!.id]);
      await audit(q, req.user!.id, `enrolment.${b.action}`, e.id, { reason: b.reason, ...out });
      return { e, out, price };
    });
    const { e, out, price } = r;
    if (b.action === "refund") {
      await textUser(db, e.learner_phone, `Hourpay refunded your training "${e.title}"${price ? `: ${money(price, e.country)} is back in your wallet` : ""}. ${support()}`);
      await textUser(db, e.owner_phone, `Hourpay refunded a learner on "${e.title}": ${b.reason}. ${support()}`);
    } else {
      await textUser(db, e.owner_phone, `Hourpay marked a learner on "${e.title}" complete${out.paidKobo ? `: ${money(out.paidKobo, e.country)} is in your wallet` : ""}.`);
      await textUser(db, e.learner_phone, `Your training "${e.title}" is marked complete. Next: get vetted from the Grow tab. ${support()}`);
    }
    return { status: b.action === "refund" ? "refunded" : "completed", ...out };
  });
}
