import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Db } from "../db.js";
import { countryOf } from "../lib/countries.js";
import { conflict, notFound } from "../lib/util.js";
import { nearestPlace } from "../lib/ngLocations.js";
import { requireUser } from "./auth.js";
import { shortName } from "./locations.js";
import { trustOne } from "./trust.js";
import { buildPortfolio, ratingOf } from "./reviews.js";
import { avatarUrl } from "./avatars.js";

/**
 * Public profiles (/p/<handle>) with an earned portfolio (paid work, earnings, ratings and reviews: see reviews.ts),
 * and public business pages (/b/<id>).
 * Shareable without logging in. Never exposes phone, NIN, exact location or the full name unless the user opts in.
 */
const HANDLE = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/;
const httpUrl = z.string().trim().url().max(300).refine((u) => /^https?:\/\//i.test(u), "Links must start with http:// or https://");

const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20) || "worker";

export async function ensureHandle(db: Db, userId: string): Promise<string> {
  const u = await db.one(`SELECT handle, name FROM users WHERE id=$1`, [userId]);
  if (u.handle) return u.handle;
  const base = slugify((u.name ?? "worker").split(/\s+/)[0]);
  for (let i = 0; i < 5; i++) {
    const h = `${base}-${randomBytes(3).toString("hex").slice(0, 4)}`;
    const r = await db.one(`UPDATE users SET handle=$2 WHERE id=$1 AND handle IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE lower(handle)=$2) RETURNING handle`, [userId, h]);
    if (r) return r.handle;
  }
  throw conflict("handle_unavailable", "Couldn't create a profile link. Try again");
}

export function profileShareRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/me/profile", { preHandler: requireUser }, async (req) => {
    const handle = await ensureHandle(db, req.user!.id);
    const u = await db.one(`SELECT headline, bio, profile_public, show_full_name, show_earnings FROM users WHERE id=$1`, [req.user!.id]);
    const portfolio = await buildPortfolio(db, req.user!.id, { showEarnings: true }); // the owner always sees their own earnings
    return {
      handle, headline: u.headline, bio: u.bio, profilePublic: u.profile_public, showFullName: u.show_full_name, showEarnings: u.show_earnings,
      sharePath: `/p/${handle}`, portfolio: portfolio.summary,
    };
  });

  app.put("/v1/me/profile", { preHandler: requireUser }, async (req) => {
    const b = z
      .object({
        handle: z.string().trim().toLowerCase().regex(HANDLE, "3–30 letters, numbers or dashes").optional(),
        headline: z.string().trim().max(100).nullable().optional(),
        bio: z.string().trim().max(1000).nullable().optional(),
        profilePublic: z.boolean().optional(),
        showFullName: z.boolean().optional(),
        showEarnings: z.boolean().optional(),
      })
      .parse(req.body);
    await ensureHandle(db, req.user!.id);
    if (b.handle) {
      const taken = await db.one(`SELECT 1 FROM users WHERE lower(handle)=$1 AND id<>$2`, [b.handle, req.user!.id]);
      if (taken) throw conflict("handle_taken", "That profile link is taken. Try another");
    }
    await db.query(
      `UPDATE users SET handle = COALESCE($2, handle),
              headline = CASE WHEN $3::boolean THEN $4 ELSE headline END,
              bio = CASE WHEN $5::boolean THEN $6 ELSE bio END,
              profile_public = COALESCE($7, profile_public), show_full_name = COALESCE($8, show_full_name), show_earnings = COALESCE($9, show_earnings)
        WHERE id=$1`,
      [req.user!.id, b.handle ?? null, b.headline !== undefined, b.headline || null, b.bio !== undefined, b.bio || null, b.profilePublic ?? null, b.showFullName ?? null, b.showEarnings ?? null],
    );
    return { ok: true };
  });

  // ---- Public (no login) ----
  app.get("/v1/public/profiles/:handle", async (req) => {
    const u = await db.one(`SELECT * FROM users WHERE lower(handle)=lower($1) AND profile_public AND status='active'`, [(req.params as any).handle]);
    if (!u) throw notFound("Profile");
    const skills = await db.query(
      `SELECT s.category, c.name, s.rate_kobo, s.vetted_until, s.lat, s.lng FROM worker_skills s JOIN categories c ON c.slug=s.category WHERE s.user_id=$1 ORDER BY (s.vetted_until > now()) IS TRUE DESC, c.name`,
      [u.id],
    );
    const portfolio = await buildPortfolio(db, u.id, { showEarnings: u.show_earnings });
    const asHirer = await ratingOf(db, u.id, "worker_to_hirer");
    const hires = await db.one(
      `SELECT count(DISTINCT e.id)::int AS n FROM engagements e WHERE e.hirer_id=$1 AND EXISTS (SELECT 1 FROM shifts s WHERE s.engagement_id=e.id AND s.status='approved')`,
      [u.id],
    );
    const training = await db.query(
      `SELECT p.title, c.name AS category_name, b.name AS business, b.id AS business_id, e.completed_at
         FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id JOIN businesses b ON b.id=p.business_id JOIN categories c ON c.slug=p.category
        WHERE e.learner_id=$1 AND e.status='completed' ORDER BY e.completed_at DESC`,
      [u.id],
    );
    const businesses = await db.query(`SELECT id, name FROM businesses WHERE owner_id=$1 AND status='approved'`, [u.id]);
    const lat = u.base_lat ?? skills[0]?.lat;
    const place = lat != null ? nearestPlace(lat, u.base_lng ?? skills[0]?.lng) : null;
    const now = new Date();
    return {
      handle: u.handle, country: u.country,
      name: u.show_full_name ? u.name : shortName(u.name), avatarUrl: avatarUrl(u.id, u.avatar_at),
      headline: u.headline, bio: u.bio,
      verified: u.kyc_level >= 1, level: u.kyc_level, verifiedPlus: u.kyc_level >= 3,
      trust: await trustOne(db, u.id, "worker"),
      city: place?.city ?? null, state: place?.state ?? null,
      memberSince: u.created_at,
      skills: skills.map((s) => ({
        category: s.category, name: s.name, rateKobo: Number(s.rate_kobo), vetted: !!s.vetted_until && new Date(s.vetted_until) > now, vettedUntil: s.vetted_until,
        jobs: portfolio.bySkill[s.category]?.jobs ?? 0, rating: portfolio.bySkill[s.category]?.rating ?? null,
      })),
      // Earned portfolio: only work done and paid on Hourpay, and hirers' reviews of it.
      portfolio: { summary: portfolio.summary, jobs: portfolio.jobs },
      asHirer: { hires: hires.n, ...asHirer },
      training: training.map((t) => ({ title: t.title, categoryName: t.category_name, business: t.business, businessId: t.business_id, completedAt: t.completed_at })),
      businesses: businesses.map((b) => ({ id: b.id, name: b.name })),
    };
  });

  app.get("/v1/public/businesses/:id", async (req) => {
    const id = (req.params as any).id as string;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Business");
    const b = await db.one(`SELECT * FROM businesses WHERE id=$1 AND status='approved'`, [id]);
    if (!b) throw notFound("Business");
    const programs = await db.query(
      `SELECT p.id, p.title, p.description, p.mode, p.duration_weeks, p.price_kobo, c.name AS category_name,
              p.seats, (SELECT count(*)::int FROM training_enrollments e WHERE e.program_id=p.id AND e.status NOT IN ('cancelled','refunded')) AS enrolled
         FROM training_programs p JOIN categories c ON c.slug=p.category WHERE p.business_id=$1 AND p.active AND NOT p.admin_paused ORDER BY p.created_at`,
      [b.id],
    );
    const trades = b.assessment_categories?.length
      ? await db.query(`SELECT name FROM categories WHERE slug = ANY($1::text[]) ORDER BY name`, [b.assessment_categories])
      : [];
    const stats = await db.one(
      `SELECT (SELECT count(*)::int FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id WHERE p.business_id=$1 AND e.status='completed') AS trained,
              (SELECT count(*)::int FROM assessments a WHERE a.center_id=$1 AND a.status IN ('passed','failed')) AS assessed`,
      [b.id],
    );
    return {
      id: b.id, country: await countryOf(db, b.owner_id), name: b.name, about: b.about, website: b.website, city: b.city, state: b.state, address: b.address,
      cacRegistered: true, verifiedSince: b.reviewed_at,
      offersTraining: b.offers_training, offersAssessment: b.offers_assessment, assessmentTrades: trades.map((t) => t.name),
      programs: programs.map((p) => ({
        id: p.id, title: p.title, description: p.description, mode: p.mode, durationWeeks: p.duration_weeks, priceKobo: Number(p.price_kobo),
        categoryName: p.category_name, seatsLeft: p.seats != null ? Math.max(0, p.seats - p.enrolled) : null,
      })),
      stats,
    };
  });

  // Owners keep their business page up to date.
  app.put("/v1/businesses/:id/profile", { preHandler: requireUser }, async (req) => {
    const b = z
      .object({ about: z.string().trim().max(1000).nullable().optional(), website: httpUrl.nullable().optional(), address: z.string().trim().min(5).max(200).optional() })
      .parse(req.body);
    const r = await db.one(
      `UPDATE businesses SET about = CASE WHEN $3::boolean THEN $4 ELSE about END, website = CASE WHEN $5::boolean THEN $6 ELSE website END,
              address = COALESCE($7, address)
        WHERE id=$1 AND owner_id=$2 RETURNING id`,
      [(req.params as any).id, req.user!.id, b.about !== undefined, b.about || null, b.website !== undefined, b.website || null, b.address ?? null],
    );
    if (!r) throw notFound("Business");
    return { ok: true };
  });
}
