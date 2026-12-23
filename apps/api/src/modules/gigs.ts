import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { ApiError, bad, conflict, hasPhone, haversineM, notFound } from "../lib/util.js";
import { floorFor, money } from "../lib/money.js";
import { assertSameCountry, browseCountry, countryName, countryOf, hasPlaces, requireWorkOpen } from "../lib/countries.js";
import { nearestPlace } from "../lib/ngLocations.js";
import { mediaFor } from "./media.js";
import { requireAdmin, requireUser } from "./auth.js";
import { avatarUrl } from "./avatars.js";
import { trustFor } from "./trust.js";
import { createJob, fundJob, minRateKobo } from "./marketplace.js";
import { notify } from "./notify.js";

/**
 * Gig listings: a worker's ready-made offer, like a shop shelf. "I'll design your logo: ₦25,000, delivered in 3 days"
 * or "Home deep-clean: ₦2,500/h, 4 h". A hirer who buys one sends the worker a funded direct-hire job at that price,
 * so everything after (accept, escrow, clock-in, approval, reviews) is the normal Hourpay flow.
 *
 * Fixed gigs: price is for the whole gig, `hours` is the total work it takes (checked against the hourly wage floor),
 * `deliveryDays` the days it is spread over. Hourly gigs: price per hour, `hours` per session, `deliveryDays` sessions.
 */
const CONTACT = /https?:\/\/|www\.|@[a-z0-9-]+\.[a-z]/i;
const shortName = (n: string | null) => { if (!n) return "Worker"; const p = n.trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0]; };
const MAX_ACTIVE = 10;

const GigBody = z.object({
  category: z.string(),
  title: z.string().trim().min(10).max(80),
  description: z.string().trim().min(40).max(2000),
  workMode: z.enum(["onsite", "remote"]),
  payType: z.enum(["fixed", "hourly"]),
  priceKobo: z.number().int().positive().max(100_000_000_00),
  hours: z.number().min(1).max(200).multipleOf(0.5),
  deliveryDays: z.number().int().min(1).max(60),
});

/** Per-day hours for a gig's job: fixed work is spread over its days (at most 12 h a day). */
export const gigSchedule = (g: { pay_type: string; hours: number; delivery_days: number }) => {
  const hoursPerDay = g.pay_type === "fixed" ? Math.max(1, Math.ceil((Number(g.hours) / g.delivery_days) * 2) / 2) : Number(g.hours);
  return { hoursPerDay, days: g.delivery_days };
};

async function checkGig(db: Db, userId: string, b: z.infer<typeof GigBody>) {
  const country = await countryOf(db, userId);
  const cat = await db.one(`SELECT * FROM categories WHERE slug=$1 AND active`, [b.category]);
  if (!cat) throw bad("Unknown skill");
  const mine = await db.one(`SELECT 1 FROM worker_skills WHERE user_id=$1 AND category=$2`, [userId, b.category]);
  if (!mine) throw bad(`Add ${cat.name} to your skills first, then list a gig for it`);
  if (b.workMode === "remote" && !cat.remote_ok) throw bad(`${cat.name} is on-site work, so the gig must be on-site`);
  if (CONTACT.test(`${b.title} ${b.description}`) || hasPhone(`${b.title} ${b.description}`)) throw bad("Remove phone numbers, emails and links. Contact details are shared after a booking");
  const { hoursPerDay, days } = gigSchedule({ pay_type: b.payType, hours: b.hours, delivery_days: b.deliveryDays });
  if (hoursPerDay > 12) throw bad("That's more than 12 hours a day. Give it more days, or shorter sessions");
  const floor = floorFor(cat.rate_floor_kobo, country);
  const min = minRateKobo(floor, b.payType, b.payType === "fixed" ? Number(b.hours) / days : hoursPerDay, days);
  if (b.priceKobo < min) throw bad(`The price can't be below ${money(min, country)} (the ${money(floor, country)}/h minimum wage floor${b.payType === "fixed" ? ` for ${b.hours} h of work` : ""})`);
  return cat;
}

function gigView(g: any, extra: Record<string, unknown> = {}) {
  const place = g.base_lat != null && hasPlaces(g.country) ? nearestPlace(Number(g.base_lat), Number(g.base_lng), g.country) : null;
  return {
    id: g.id, country: g.country, countryName: countryName(g.country), category: g.category, categoryName: g.category_name, title: g.title, description: g.description,
    workMode: g.work_mode, payType: g.pay_type, priceKobo: Number(g.price_kobo), hours: Number(g.hours), deliveryDays: g.delivery_days,
    active: g.active && !g.admin_hidden, hidden: !!g.admin_hidden, sold: g.sold ?? 0,
    worker: g.worker_name !== undefined ? {
      id: g.worker_id, name: shortName(g.worker_name), avatarUrl: avatarUrl(g.worker_id, g.avatar_at), kycLevel: g.kyc_level,
      vetted: !!g.vetted, rating: g.reviews ? Math.round(g.rating * 10) / 10 : null, reviews: g.reviews ?? 0, jobsDone: g.jobs_done ?? 0,
      handle: g.profile_public ? g.handle ?? null : null,
      city: g.work_mode === "onsite" && place ? place.city : null, // on-site gigs show the worker's city, never an address
    } : undefined,
    ...extra,
  };
}

const GIG_SELECT = `SELECT g.*, c.name AS category_name, u.name AS worker_name, u.avatar_at, u.kyc_level, u.country, u.base_lat, u.base_lng, u.handle, u.profile_public,
    (SELECT ws.vetted_until > now() FROM worker_skills ws WHERE ws.user_id=g.worker_id AND ws.category=g.category) AS vetted,
    (SELECT avg(r.rating)::float FROM reviews r WHERE r.reviewee_id=g.worker_id AND r.direction='hirer_to_worker' AND NOT r.hidden) AS rating,
    (SELECT count(*)::int FROM reviews r WHERE r.reviewee_id=g.worker_id AND r.direction='hirer_to_worker' AND NOT r.hidden) AS reviews,
    (SELECT count(DISTINCT e.id)::int FROM engagements e JOIN shifts s ON s.engagement_id=e.id WHERE e.worker_id=g.worker_id AND s.status='approved') AS jobs_done,
    (SELECT count(*)::int FROM jobs j WHERE j.gig_id=g.id AND j.status IN ('live','filled','completed')) AS sold
  FROM gig_listings g JOIN categories c ON c.slug=g.category JOIN users u ON u.id=g.worker_id`;

export function gigRoutes(app: FastifyInstance, db: Db) {
  // ---- Worker: their shelf ----
  app.post("/v1/gigs", { preHandler: requireUser }, async (req) => {
    await requireWorkOpen(db, req.user!.id);
    const b = GigBody.parse(req.body);
    const u = await db.one(`SELECT kyc_level, status FROM users WHERE id=$1`, [req.user!.id]);
    if ((u?.kyc_level ?? 0) < 1) throw new ApiError(403, "kyc_required", "Verify your ID and complete a face check first", { requiredLevel: 1 });
    await checkGig(db, req.user!.id, b);
    const n = await db.one(`SELECT count(*)::int AS n FROM gig_listings WHERE worker_id=$1 AND active`, [req.user!.id]);
    if (n.n >= MAX_ACTIVE) throw conflict("too_many_gigs", `You can have ${MAX_ACTIVE} gigs live at once. Pause one first`);
    const g = await db.one(
      `INSERT INTO gig_listings (worker_id, category, title, description, work_mode, pay_type, price_kobo, hours, delivery_days)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [req.user!.id, b.category, b.title, b.description, b.workMode, b.payType, b.priceKobo, b.hours, b.deliveryDays]);
    return gigView(await db.one(`${GIG_SELECT} WHERE g.id=$1`, [g.id]), { media: [] });
  });

  app.put("/v1/gigs/:id", { preHandler: requireUser }, async (req) => {
    const g = await db.one(`SELECT * FROM gig_listings WHERE id=$1`, [(req.params as any).id]);
    if (!g || g.worker_id !== req.user!.id) throw notFound("Gig");
    const b = GigBody.parse(req.body);
    await checkGig(db, req.user!.id, b);
    await db.query(
      `UPDATE gig_listings SET category=$2, title=$3, description=$4, work_mode=$5, pay_type=$6, price_kobo=$7, hours=$8, delivery_days=$9, updated_at=now() WHERE id=$1`,
      [g.id, b.category, b.title, b.description, b.workMode, b.payType, b.priceKobo, b.hours, b.deliveryDays]);
    return gigView(await db.one(`${GIG_SELECT} WHERE g.id=$1`, [g.id]));
  });

  app.patch("/v1/gigs/:id", { preHandler: requireUser }, async (req) => {
    const { active } = z.object({ active: z.boolean() }).parse(req.body);
    const g = await db.one(`SELECT * FROM gig_listings WHERE id=$1`, [(req.params as any).id]);
    if (!g || g.worker_id !== req.user!.id) throw notFound("Gig");
    if (active && g.admin_hidden) throw conflict("admin_hidden", "Hourpay paused this gig. Contact support on WhatsApp to resume it");
    await db.query(`UPDATE gig_listings SET active=$2, updated_at=now() WHERE id=$1`, [g.id, active]);
    return { ok: true };
  });

  app.get("/v1/gigs/mine", { preHandler: requireUser }, async (req) => {
    const rows = await db.query(`${GIG_SELECT} WHERE g.worker_id=$1 ORDER BY g.active DESC, g.created_at DESC`, [req.user!.id]);
    const media = await mediaFor(db, "gig", rows.map((g: any) => g.id));
    return rows.map((g: any) => gigView(g, { media: media.get(g.id) ?? [] }));
  });

  // ---- Hirers: browse and buy ----
  // Best first: trust, vetted in that skill, reviews and finished jobs; on-site gigs only within 50 km of the hirer.
  // Never cheapest first (MATCH-02); ?sort=price is the hirer's own choice.
  app.get("/v1/gigs", { preHandler: requireUser }, async (req) => {
    const qs = z.object({
      category: z.string().optional(), mode: z.enum(["all", "remote", "onsite"]).default("all"), q: z.string().trim().max(60).optional(),
      sort: z.enum(["best", "price"]).default("best"), lat: z.coerce.number().optional(), lng: z.coerce.number().optional(),
    }).parse(req.query ?? {});
    const { country, abroad } = await browseCountry(db, req.user!.id, (req.query as any)?.country);
    const params: unknown[] = [req.user!.id, country];
    let where = `g.active AND u.country=$2 AND NOT g.admin_hidden AND u.status='active' AND u.kyc_level >= 1 AND g.worker_id <> $1
      AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=g.worker_id) OR (b.blocker_id=g.worker_id AND b.blocked_id=$1))`;
    if (qs.category) where += ` AND g.category = $${params.push(qs.category)}`;
    if (qs.mode !== "all") where += ` AND g.work_mode = $${params.push(qs.mode)}`;
    if (qs.q) where += ` AND (g.title ILIKE $${params.push(`%${qs.q}%`)} OR c.name ILIKE $${params.length})`;
    const rows = await db.query(`${GIG_SELECT} WHERE ${where} LIMIT 300`, params);
    const me = await db.one(`SELECT base_lat, base_lng FROM users WHERE id=$1`, [req.user!.id]);
    const here = abroad || !hasPlaces(country) ? null : qs.lat !== undefined && qs.lng !== undefined ? { lat: qs.lat, lng: qs.lng } : me?.base_lat != null ? { lat: Number(me.base_lat), lng: Number(me.base_lng) } : null;
    const kept = rows
      .map((g) => ({ g, d: g.work_mode === "onsite" && here && g.base_lat != null ? haversineM(here.lat, here.lng, Number(g.base_lat), Number(g.base_lng)) : undefined }))
      .filter(({ g, d }) => g.work_mode === "remote" || d === undefined || d <= 50_000);
    const trust = await trustFor(db, kept.map(({ g }) => g.worker_id), "worker");
    const scored = kept.map(({ g, d }) => {
      const t = trust.get(g.worker_id)?.score ?? 0;
      const reasons: string[] = [];
      if (g.vetted) reasons.push(`Vetted in ${String(g.category_name).toLowerCase()}`);
      if (g.reviews >= 3 && g.rating >= 4.5) reasons.push(`${(Math.round(g.rating * 10) / 10).toFixed(1)}★ from ${g.reviews} reviews`);
      if (g.jobs_done >= 5) reasons.push(`${g.jobs_done} jobs done`);
      if (d !== undefined) reasons.push(d < 1000 ? "Under 1 km away" : `${(d / 1000).toFixed(1)} km away`);
      if (!g.jobs_done && !g.vetted) reasons.push("New on Hourpay");
      const score = t * 0.5 + (g.vetted ? 20 : 0) + (g.reviews ? (g.rating / 5) * 20 * Math.min(1, g.reviews / 3) : 0) + Math.min(10, g.jobs_done / 2)
        + (d !== undefined ? Math.max(0, 1 - d / 50_000) * 10 : 5);
      return { g, d, score: Math.round(score), reasons: reasons.slice(0, 3), trust: t };
    });
    scored.sort(qs.sort === "price" ? (a, b) => Number(a.g.price_kobo) - Number(b.g.price_kobo) || b.score - a.score : (a, b) => b.score - a.score);
    const top = scored.slice(0, 60);
    const media = await mediaFor(db, "gig", top.map(({ g }) => g.id));
    return top.map(({ g, d, score, reasons, trust: t }) =>
      gigView(g, { distanceM: d !== undefined ? Math.round(d / 100) * 100 : undefined, rank: { score, reasons }, trust: t, media: media.get(g.id) ?? [] }));
  });

  app.get("/v1/gigs/:id", { preHandler: requireUser }, async (req) => {
    const g = await db.one(`${GIG_SELECT} WHERE g.id=$1`, [(req.params as any).id]);
    if (!g || (g.worker_id !== req.user!.id && (!g.active || g.admin_hidden))) throw notFound("Gig");
    const t = (await trustFor(db, [g.worker_id], "worker")).get(g.worker_id);
    return gigView(g, { trust: t?.score ?? 0, mine: g.worker_id === req.user!.id, media: (await mediaFor(db, "gig", [g.id], { [g.worker_id]: "worker" })).get(g.id) ?? [] });
  });

  // Buy: a funded direct-hire job for this worker at the gig's price. The worker then accepts (or counters).
  // Not enough in the wallet: the job is saved as a draft, and the hirer funds it from My jobs.
  app.post("/v1/gigs/:id/buy", { preHandler: requireUser }, async (req) => {
    const b = z.object({
      brief: z.string().trim().min(20).max(2000), // what the hirer needs, in their words
      startsAt: z.string().datetime({ offset: true }),
      area: z.string().trim().min(2).max(80).optional(), address: z.string().trim().min(5).max(200).optional(),
      lat: z.number().optional(), lng: z.number().optional(), state: z.string().optional(), city: z.string().optional(),
    }).parse(req.body);
    const g = await db.one(`${GIG_SELECT} WHERE g.id=$1`, [(req.params as any).id]);
    if (!g || !g.active || g.admin_hidden) throw notFound("Gig");
    if (g.worker_id === req.user!.id) throw bad("You can't buy your own gig");
    assertSameCountry(await countryOf(db, req.user!.id), g.country, "This gig");
    const remote = g.work_mode === "remote";
    if (!remote && (!b.area || !b.address)) throw bad("Add the area and address where the work happens");
    const { hoursPerDay, days } = gigSchedule(g);
    const job = await createJob(db, req.user!, {
      category: g.category, title: g.title.slice(0, 80), description: `${b.brief}\n\nBooked from the gig "${g.title}".`.slice(0, 3000), aiDrafted: false,
      lat: b.lat, lng: b.lng, state: b.state, city: b.city, area: b.area ?? "Remote", address: b.address ?? "Remote: online",
      rateKobo: Number(g.price_kobo), hoursPerDay, days, headcount: 1, paymentRule: "auto", autoHours: 24, startsAt: b.startsAt,
      vettedOnly: false, payType: g.pay_type, paymentMethod: "wallet", inviteWorkerId: g.worker_id, workMode: g.work_mode, gigId: g.id,
    });
    try {
      const f = await fundJob(db, req.user!.id, job.id);
      return { jobId: job.id, status: f.status, fundedKobo: f.fundedKobo };
    } catch (e) {
      if (e instanceof ApiError && e.code === "insufficient_funds") {
        e.extra = { ...(e.extra ?? {}), jobId: job.id };
        e.message = "Add money to your wallet, then fund this booking from My jobs. We saved it as a draft";
      }
      throw e;
    }
  });

  // ---- Staff: hide a gig that breaks the rules ----
  app.post("/v1/admin/gigs/:id/hide", { preHandler: requireAdmin }, async (req) => {
    const { hidden, note } = z.object({ hidden: z.boolean(), note: z.string().trim().min(5).max(300) }).parse(req.body);
    const g = await db.one(`UPDATE gig_listings SET admin_hidden=$2, active = CASE WHEN $2 THEN false ELSE active END, updated_at=now() WHERE id=$1 RETURNING id, worker_id, title`, [(req.params as any).id, hidden]);
    if (!g) throw notFound("Gig");
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`, [req.user!.id, hidden ? "gig.hide" : "gig.unhide", g.id, JSON.stringify({ note })]);
    await notify(db, g.worker_id, hidden
      ? { kind: "safety", title: `Your gig "${g.title}" was taken down`, body: `${note} Edit it to fix this, or reply in this chat to ask Hourpay.`, link: "/gigs/mine", chat: true, outside: "prefs", ref: `gig-hide:${g.id}:${Date.now()}` }
      : { kind: "safety", title: `Your gig "${g.title}" can be shown again`, body: `${note} Turn it back on from your gigs when you're ready.`, link: "/gigs/mine", chat: true, outside: "prefs", ref: `gig-unhide:${g.id}:${Date.now()}` });
    return { ok: true };
  });
}

