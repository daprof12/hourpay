import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { config } from "../config.js";
import { bad, conflict, notFound } from "../lib/util.js";
import { requireAdmin } from "./auth.js";
import { issueCertificate, revokeCertificate } from "./certificates.js";
import { notify } from "./notify.js";

/**
 * Admin console: the skills catalogue (add, edit, retire), question banks, vetting (see, grant, revoke),
 * training programmes (pause), plus a dashboard. Every change is written to the audit log.
 */
const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const CategoryFields = z.object({
  name: z.string().trim().min(2).max(60),
  group: z.string().trim().min(2).max(40),
  rateFloorKobo: z.number().int().min(100_00).max(1_000_000_00),
  highSafety: z.boolean(),
  assessmentMode: z.enum(["online", "physical", "both"]),
  assessmentFeeKobo: z.number().int().min(0).max(1_000_000_00),
  passMark: z.number().int().min(30).max(100),
  active: z.boolean(),
});

const audit = (db: Db, actor: string, action: string, target: string) =>
  db.query(`INSERT INTO audit_log (actor_id, action, target) VALUES ($1,$2,$3)`, [actor, action, target]);

const catView = (c: any) => ({
  slug: c.slug, name: c.name, group: c.group_name, rateFloorKobo: Number(c.rate_floor_kobo), highSafety: c.high_safety,
  assessmentMode: c.assessment_mode, assessmentFeeKobo: Number(c.assessment_fee_kobo), passMark: c.pass_mark, active: c.active,
  workers: c.workers ?? 0, vetted: c.vetted ?? 0, questions: c.questions ?? 0, programs: c.programs ?? 0,
});

export function adminRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/admin/overview", { preHandler: requireAdmin }, async () => {
    const c = await db.one(`
      SELECT (SELECT count(*)::int FROM users) AS users,
             (SELECT count(*)::int FROM users WHERE kyc_level >= 1) AS verified,
             (SELECT count(DISTINCT user_id)::int FROM worker_skills) AS workers,
             (SELECT count(*)::int FROM worker_skills WHERE vetted_until > now()) AS vetted_skills,
             (SELECT count(*)::int FROM jobs WHERE status='live') AS live_jobs,
             (SELECT count(*)::int FROM businesses WHERE status='pending') AS businesses_pending,
             (SELECT count(*)::int FROM businesses WHERE status='approved') AS businesses_approved,
             (SELECT count(*)::int FROM assessments WHERE status IN ('paid','online_in_progress','online_passed','booked','checked_in')) AS assessments_open,
             (SELECT count(*)::int FROM assessments WHERE audit_status='pending') AS centre_audits,
             (SELECT count(*)::int FROM assessments WHERE status='passed') AS assessments_passed,
             (SELECT count(*)::int FROM assessments WHERE status IN ('failed','online_failed')) AS assessments_failed,
             (SELECT count(*)::int FROM training_enrollments WHERE status='enrolled') AS learners_active,
             (SELECT count(*)::int FROM support_tickets WHERE status='open') AS tickets_open,
             (SELECT count(*)::int FROM categories WHERE active) AS skills_active,
             (SELECT count(*)::int FROM users WHERE status='suspended') AS users_suspended,
             (SELECT count(*)::int FROM jobs WHERE created_at > now() - interval '7 days') AS jobs_week,
             -- First paid work: workers whose first face check passed 14–104 days ago, and how many were paid within 14 days of it.
             (SELECT count(*)::int FROM (SELECT l.user_id, min(l.decided_at) AS at FROM liveness_checks l WHERE l.result='pass' AND EXISTS (SELECT 1 FROM worker_skills ws WHERE ws.user_id=l.user_id) GROUP BY l.user_id) v
               WHERE v.at < now() - interval '14 days' AND v.at > now() - interval '104 days') AS new_workers_cohort,
             (SELECT count(*)::int FROM (SELECT l.user_id, min(l.decided_at) AS at FROM liveness_checks l WHERE l.result='pass' AND EXISTS (SELECT 1 FROM worker_skills ws WHERE ws.user_id=l.user_id) GROUP BY l.user_id) v
               WHERE v.at < now() - interval '14 days' AND v.at > now() - interval '104 days'
                 AND EXISTS (SELECT 1 FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE e.worker_id=v.user_id AND s.status='approved' AND s.approved_at <= v.at + interval '14 days')) AS new_workers_paid_14d,
             (SELECT count(*)::int FROM shifts WHERE status='disputed') AS disputes_open,
             (SELECT count(*)::int FROM shifts WHERE status='awaiting_approval') AS shifts_awaiting,
             (SELECT count(*)::int FROM safety_events WHERE status <> 'resolved') AS safety_open,
             (SELECT count(*)::int FROM chat_reports WHERE status='open') AS chat_reports_open,
             (SELECT count(*)::int FROM safety_events WHERE status='open' AND kind IN ('sos','whatsapp_sos','handshake_mismatch')) AS safety_urgent,
             (SELECT count(*)::int FROM withdrawals WHERE status='processing') AS payouts_processing,
             (SELECT count(*)::int FROM social_posts WHERE status IN ('draft','failed')) AS social_drafts,
             (SELECT count(*)::int FROM crm_activities WHERE status='open' AND due_at < now()) AS crm_overdue,
             (SELECT count(*)::int FROM support_tickets WHERE status='open' AND priority='urgent') AS tickets_urgent,
             (SELECT count(DISTINCT lower(custom_skill))::int FROM jobs WHERE category='custom' AND status IN ('live','filled','completed')) AS custom_skills,
             (SELECT count(*)::int FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id
               WHERE e.status='enrolled' AND (e.issue IS NOT NULL OR e.created_at + make_interval(days => p.duration_weeks * 7 + ${config.training.overdueGraceDays}) < now())) AS training_attention`);
    const rev = await db.query(`SELECT kind, abs(balance_kobo)::bigint AS kobo FROM ledger_accounts WHERE owner_type='platform' AND kind IN ('fee_revenue','assessment_revenue','training_revenue')`);
    const revenue = Object.fromEntries(["fee_revenue", "assessment_revenue", "training_revenue"].map((k) => [k, Number(rev.find((r) => r.kind === k)?.kobo ?? 0)]));
    return { counts: c, revenueKobo: revenue };
  });

  // ---- Skills catalogue ----
  app.get("/v1/admin/categories", { preHandler: requireAdmin }, async () => {
    const rows = await db.query(`
      SELECT c.*, (SELECT count(*)::int FROM worker_skills s WHERE s.category=c.slug) AS workers,
             (SELECT count(*)::int FROM worker_skills s WHERE s.category=c.slug AND s.vetted_until > now()) AS vetted,
             (SELECT count(*)::int FROM assessment_questions q WHERE q.category=c.slug AND q.active) AS questions,
             (SELECT count(*)::int FROM training_programs p WHERE p.category=c.slug AND p.active) AS programs
        FROM categories c WHERE c.slug <> 'custom' ORDER BY c.group_name, c.name`);
    return { groups: [...new Set(rows.map((r) => r.group_name as string))].sort(), categories: rows.map(catView), minBankSize: config.vetting.minBankSize };
  });

  app.post("/v1/admin/categories", { preHandler: requireAdmin }, async (req) => {
    const b = CategoryFields.extend({ slug: z.string().trim().optional() }).parse(req.body);
    const slug = slugify(b.slug || b.name);
    if (slug.length < 2 || slug === "custom") throw bad("Name needs some letters");
    if (await db.one(`SELECT 1 FROM categories WHERE slug=$1 OR lower(name)=lower($2)`, [slug, b.name])) throw conflict("skill_exists", "That skill already exists");
    const r = await db.one(
      `INSERT INTO categories (slug, name, group_name, rate_floor_kobo, high_safety, assessment_mode, assessment_fee_kobo, pass_mark, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [slug, b.name, b.group, b.rateFloorKobo, b.highSafety, b.assessmentMode, b.assessmentFeeKobo, b.passMark, b.active],
    );
    await audit(db, req.user!.id, "skill.create", slug);
    return catView(r);
  });

  app.patch("/v1/admin/categories/:slug", { preHandler: requireAdmin }, async (req) => {
    const b = CategoryFields.partial().parse(req.body);
    const slug = (req.params as any).slug;
    const cur = await db.one(`SELECT * FROM categories WHERE slug=$1`, [slug]);
    if (!cur) throw notFound("Skill");
    const r = await db.one(
      `UPDATE categories SET name=$2, group_name=$3, rate_floor_kobo=$4, high_safety=$5, assessment_mode=$6, assessment_fee_kobo=$7, pass_mark=$8, active=$9
        WHERE slug=$1 RETURNING *`,
      [slug, b.name ?? cur.name, b.group ?? cur.group_name, b.rateFloorKobo ?? cur.rate_floor_kobo, b.highSafety ?? cur.high_safety,
        b.assessmentMode ?? cur.assessment_mode, b.assessmentFeeKobo ?? cur.assessment_fee_kobo, b.passMark ?? cur.pass_mark, b.active ?? cur.active],
    );
    await audit(db, req.user!.id, `skill.update:${Object.keys(b).join(",")}`, slug);
    return catView(r);
  });

  // ---- Question banks ----
  app.get("/v1/admin/questions", { preHandler: requireAdmin }, async (req) => {
    const { category } = z.object({ category: z.string() }).parse(req.query);
    const rows = await db.query(`SELECT id, question, options, answer_index, active FROM assessment_questions WHERE category=$1 ORDER BY active DESC, question`, [category]);
    return rows.map((q) => ({ id: q.id, question: q.question, options: q.options, answerIndex: q.answer_index, active: q.active }));
  });

  app.patch("/v1/admin/questions/:id", { preHandler: requireAdmin }, async (req) => {
    const { active } = z.object({ active: z.boolean() }).parse(req.body);
    const r = await db.one(`UPDATE assessment_questions SET active=$2 WHERE id=$1 RETURNING id`, [(req.params as any).id, active]);
    if (!r) throw notFound("Question");
    await audit(db, req.user!.id, active ? "question.restore" : "question.retire", r.id);
    return { ok: true };
  });

  // ---- Vetting ----
  app.get("/v1/admin/assessments", { preHandler: requireAdmin }, async (req) => {
    const q = z.object({ status: z.string().optional(), category: z.string().optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT a.id, a.category, c.name AS category_name, a.mode, a.status, a.fee_kobo, a.online_score, a.practical_score, a.assessor_notes, a.created_at, a.decided_at,
              a.audit_status, a.centre_paid_at, a.questions_source,
              a.user_id, u.name AS candidate, u.phone, b.name AS centre
         FROM assessments a JOIN categories c ON c.slug=a.category JOIN users u ON u.id=a.user_id LEFT JOIN businesses b ON b.id=a.center_id
        WHERE ($1::text IS NULL OR a.status=$1) AND ($2::text IS NULL OR a.category=$2)
        ORDER BY a.created_at DESC LIMIT 200`,
      [q.status ?? null, q.category ?? null],
    );
    return rows.map((r) => ({
      id: r.id, category: r.category, categoryName: r.category_name, mode: r.mode, status: r.status, feeKobo: Number(r.fee_kobo),
      onlineScore: r.online_score, practicalScore: r.practical_score, assessorNotes: r.assessor_notes, centre: r.centre,
      auditStatus: r.audit_status, centrePaid: !!r.centre_paid_at, questionsSource: r.questions_source,
      candidate: { id: r.user_id, name: r.candidate, phone: r.phone }, createdAt: r.created_at, decidedAt: r.decided_at,
    }));
  });

  app.get("/v1/admin/vetted", { preHandler: requireAdmin }, async (req) => {
    const { category } = z.object({ category: z.string().optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT s.user_id, s.category, c.name AS category_name, s.vetted_at, s.vetted_until, s.vetted_assessment_id, u.name, u.phone,
              (SELECT number FROM certificates ce WHERE ce.user_id=s.user_id AND ce.category=s.category) AS certificate
         FROM worker_skills s JOIN users u ON u.id=s.user_id JOIN categories c ON c.slug=s.category
        WHERE s.vetted_until > now() AND ($1::text IS NULL OR s.category=$1) ORDER BY s.vetted_at DESC LIMIT 300`,
      [category ?? null],
    );
    return rows.map((r) => ({
      userId: r.user_id, name: r.name, phone: r.phone, category: r.category, categoryName: r.category_name,
      vettedAt: r.vetted_at, vettedUntil: r.vetted_until, via: r.vetted_assessment_id ? "assessment" : "staff", certificate: r.certificate,
    }));
  });

  // Grant (e.g. a recognised trade certificate checked by staff) or revoke (e.g. after a safety complaint).
  app.post("/v1/admin/vetted", { preHandler: requireAdmin }, async (req) => {
    const b = z
      .object({ userId: z.string().uuid(), category: z.string(), action: z.enum(["grant", "revoke"]), reason: z.string().trim().min(10).max(500), months: z.number().int().min(1).max(36).default(config.vetting.validityMonths) })
      .parse(req.body);
    const skill = await db.one(`SELECT 1 FROM worker_skills WHERE user_id=$1 AND category=$2`, [b.userId, b.category]);
    if (!skill) throw notFound("That worker hasn't added this skill");
    await db.tx(async (q) => {
      if (b.action === "grant") {
        const s = await q.one(`UPDATE worker_skills SET vetted_at=now(), vetted_until=now() + make_interval(months => $3), vetted_assessment_id=NULL WHERE user_id=$1 AND category=$2 RETURNING vetted_until`, [b.userId, b.category, b.months]);
        await issueCertificate(q, b.userId, b.category, s.vetted_until);
      } else {
        await q.query(`UPDATE worker_skills SET vetted_until=NULL WHERE user_id=$1 AND category=$2`, [b.userId, b.category]);
        await revokeCertificate(q, { userId: b.userId, category: b.category });
      }
      await q.query(`INSERT INTO vetting_overrides (user_id, category, action, reason, admin_id) VALUES ($1,$2,$3,$4,$5)`, [b.userId, b.category, b.action, b.reason, req.user!.id]);
      await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`, [req.user!.id, `vetting.${b.action}:${b.category}`, b.userId, JSON.stringify({ reason: b.reason })]);
    });
    const cat = (await db.one(`SELECT name FROM categories WHERE slug=$1`, [b.category]))?.name ?? b.category;
    await notify(db, b.userId, b.action === "grant"
      ? { kind: "payment", title: `You're vetted in ${cat}`, body: `Hourpay staff checked your evidence. Vetted workers rank higher and can take vetted-only jobs. Your certificate is on your profile.`, link: "/me?tab=skills", chat: true, outside: "always", ref: `vetting:${b.userId}:${b.category}:grant:${Date.now()}` }
      : { kind: "safety", title: `Your ${cat} vetting was removed`, body: `${b.reason} You can take the assessment again from the Grow tab.`, link: "/grow?tab=vetted", chat: true, outside: "always", ref: `vetting:${b.userId}:${b.category}:revoke:${Date.now()}` });
    return { ok: true };
  });

  app.get("/v1/admin/workers", { preHandler: requireAdmin }, async (req) => {
    const { q, category } = z.object({ q: z.string().trim().min(2).max(40), category: z.string().optional() }).parse(req.query);
    const rows = await db.query(
      `SELECT u.id, u.name, u.phone, s.category, c.name AS category_name, (s.vetted_until > now()) IS TRUE AS vetted
         FROM users u JOIN worker_skills s ON s.user_id=u.id JOIN categories c ON c.slug=s.category
        WHERE (u.name ILIKE $1 OR u.phone LIKE $2) AND ($3::text IS NULL OR s.category=$3) ORDER BY u.name LIMIT 30`,
      [`%${q}%`, `%${q.replace(/\D/g, "") || "x"}%`, category ?? null],
    );
    return rows.map((r) => ({ userId: r.id, name: r.name, phone: r.phone, category: r.category, categoryName: r.category_name, vetted: r.vetted }));
  });

  // ---- Training programmes ----
  // Training courses: see training-ops.ts (/v1/admin/training).
}
