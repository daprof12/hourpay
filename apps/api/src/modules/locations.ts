import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { ApiError, bad, haversineM } from "../lib/util.js";
import { DEFAULT_PREFS, findCity, locationsOf, inAreas, isState, nearestPlace, type Area, type LocationPrefs } from "../lib/ngLocations.js";
import { browseCountry, countryName, countryOf, hasPlaces, HOME } from "../lib/countries.js";
import { requireUser } from "./auth.js";
import { ensureHandle } from "./profiles.js";
import { trustFor } from "./trust.js";
import { avatarUrl } from "./avatars.js";

const AreaSchema = z.object({ state: z.string(), city: z.string().nullable().default(null) });
export const PrefsSchema = z.object({
  mode: z.enum(["nearby", "areas"]),
  radiusKm: z.number().int().min(1).max(100),
  areas: z.array(AreaSchema).max(10),
});
const SearchQuery = z.object({
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  mode: z.enum(["nearby", "areas"]).optional(),
  radiusKm: z.coerce.number().int().min(1).max(100).optional(),
});

function validateAreas(areas: Area[], country: string): Area[] {
  const seen = new Set<string>();
  return areas.filter((a) => {
    if (!isState(a.state, country)) throw bad(isState(a.state) ? `${a.state} isn't in ${countryName(country)}. Choose places in your own country` : `Unknown state: ${a.state}`);
    if (a.city && !findCity(a.state, a.city)) throw bad(`Unknown city in ${a.state}: ${a.city}`);
    const k = `${a.state}|${a.city ?? "*"}`;
    return !seen.has(k) && seen.add(k);
  });
}

export async function loadPrefs(q: Q, userId: string): Promise<LocationPrefs & { base: { lat: number; lng: number } | null }> {
  const u = await q.one(`SELECT location_prefs, base_lat, base_lng FROM users WHERE id=$1`, [userId]);
  const prefs = { ...DEFAULT_PREFS, ...(u?.location_prefs ?? {}) } as LocationPrefs;
  return { ...prefs, base: u?.base_lat != null ? { lat: u.base_lat, lng: u.base_lng } : null };
}

/**
 * Works out how to search for the current user: "nearby" uses the detected point (or their last known base),
 * "areas" uses the states/cities they picked. Query params override saved prefs for one request.
 * A detected point is remembered (rounded to ~100 m) so people searching nearby can find this user.
 */
export async function resolveSearch(db: Db, userId: string, query: unknown) {
  const qs = SearchQuery.parse(query ?? {});
  const prefs = await loadPrefs(db, userId);
  const mode = qs.mode ?? prefs.mode;
  const radiusKm = qs.radiusKm ?? prefs.radiusKm;
  let origin: { lat: number; lng: number } | null = null;
  if (qs.lat !== undefined && qs.lng !== undefined) {
    origin = { lat: qs.lat, lng: qs.lng };
    await db.query(`UPDATE users SET base_lat=$2, base_lng=$3, place_at = CASE WHEN base_lat IS DISTINCT FROM $2 OR base_lng IS DISTINCT FROM $3 THEN NULL ELSE place_at END WHERE id=$1`, [userId, round3(qs.lat), round3(qs.lng)]);
  } else origin = prefs.base;
  if (mode === "nearby" && !origin) {
    throw new ApiError(409, "location_needed", "Turn on location, or choose the states and cities you want", {});
  }
  if (mode === "areas" && prefs.areas.length === 0) {
    throw new ApiError(409, "areas_needed", "Choose at least one state or city", {});
  }
  const matches = (lat: number, lng: number, place?: { state: string; city: string }) => {
    const d = origin ? haversineM(origin.lat, origin.lng, lat, lng) : undefined;
    if (mode === "nearby") return d! <= radiusKm * 1000 ? { d } : null;
    return inAreas(prefs.areas, place ?? nearestPlace(lat, lng)) ? { d } : null;
  };
  return { mode, radiusKm, areas: prefs.areas, origin, matches, here: origin ? nearestPlace(origin.lat, origin.lng) : null };
}
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function locationRoutes(app: FastifyInstance, db: Db) {
  // ?country= picks the country (Nigeria without it, for older app versions).
  app.get("/v1/locations", async (req) => locationsOf(String((req.query as any)?.country ?? HOME).toUpperCase()).map((s) => ({ state: s.state, cities: s.cities.map((c) => c.name) })));

  app.get("/v1/locations/resolve", async (req) => {
    const { lat, lng } = z.object({ lat: z.coerce.number(), lng: z.coerce.number() }).parse(req.query);
    const n = nearestPlace(lat, lng);
    // Outside the countries we know (or far from any known city) we still answer, but flag it.
    return { ...n, approximate: n.distanceM > 40_000 };
  });

  app.get("/v1/me/location-prefs", { preHandler: requireUser }, async (req) => {
    const p = await loadPrefs(db, req.user!.id);
    return { mode: p.mode, radiusKm: p.radiusKm, areas: p.areas, here: p.base ? nearestPlace(p.base.lat, p.base.lng) : null };
  });

  app.put("/v1/me/location-prefs", { preHandler: requireUser }, async (req) => {
    const b = PrefsSchema.parse(req.body);
    const areas = validateAreas(b.areas, await countryOf(db, req.user!.id));
    if (b.mode === "areas" && areas.length === 0) throw bad("Choose at least one state or city");
    const prefs: LocationPrefs = { mode: b.mode, radiusKm: b.radiusKm, areas };
    await db.query(`UPDATE users SET location_prefs=$2::jsonb, place_at=NULL WHERE id=$1`, [req.user!.id, JSON.stringify(prefs)]);
    return prefs;
  });

  // Hirer side: verified workers in a trade who are near the hirer, or based in / willing to work in the chosen areas.
  app.get("/v1/workers/nearby", { preHandler: requireUser }, async (req) => {
    const { category, vettedOnly } = z.object({ category: z.string().optional(), vettedOnly: z.enum(["true", "false"]).optional() }).parse(req.query ?? {});
    const { country, abroad } = await browseCountry(db, req.user!.id, (req.query as any)?.country);
    const local = !abroad && hasPlaces(country);
    const s = local ? await resolveSearch(db, req.user!.id, req.query) : null; // looking at another country: everyone there, no distances
    const rows = await db.query(
      `SELECT ws.user_id, ws.category, ws.rate_kobo, ws.vetted_until, ws.lat AS skill_lat, ws.lng AS skill_lng, c.name AS category_name,
              u.name, u.handle, u.profile_public, u.kyc_level, u.avatar_at, u.base_lat, u.base_lng, u.location_prefs,
              (SELECT count(*)::int FROM shifts sh JOIN engagements e ON e.id=sh.engagement_id
                WHERE e.worker_id=u.id AND sh.status='approved') AS shifts_done,
              (SELECT count(DISTINCT e.id)::int FROM engagements e JOIN shifts sh ON sh.engagement_id=e.id
                WHERE e.worker_id=u.id AND sh.status='approved') AS jobs_done,
              (SELECT avg(r.rating)::float FROM reviews r WHERE r.reviewee_id=u.id AND r.direction='hirer_to_worker' AND NOT r.hidden) AS rating,
              (SELECT count(*)::int FROM reviews r WHERE r.reviewee_id=u.id AND r.direction='hirer_to_worker' AND NOT r.hidden) AS reviews
         FROM worker_skills ws JOIN users u ON u.id=ws.user_id JOIN categories c ON c.slug=ws.category
        WHERE u.kyc_level >= 1 AND u.status='active' AND u.id <> $1 AND u.country=$2 ${vettedOnly === "true" ? "AND ws.vetted_until > now()" : ""} ${category ? "AND ws.category = $3" : ""}`,
      category ? [req.user!.id, country, category] : [req.user!.id, country],
    );
    const out = [];
    for (const r of rows) {
      const lat = r.base_lat ?? r.skill_lat;
      const lng = r.base_lng ?? r.skill_lng;
      const place = hasPlaces(country) ? nearestPlace(lat, lng, country) : { state: "", city: "" };
      let m: { d: number | undefined } | null = s ? s.matches(lat, lng, place) : { d: undefined };
      // A worker who chose to take jobs in the hirer's areas also counts, even if their base is elsewhere.
      const wAreas: Area[] = r.location_prefs?.mode === "areas" ? r.location_prefs.areas ?? [] : [];
      if (s && !m && wAreas.length) {
        const coversHirer =
          s.mode === "areas"
            ? wAreas.some((a) => inAreas(s.areas, { state: a.state, city: a.city ?? "" }) || s.areas.some((h) => h.state === a.state && !a.city))
            : !!s.here && inAreas(wAreas, s.here);
        if (coversHirer) m = { d: s.origin ? haversineM(s.origin.lat, s.origin.lng, lat, lng) : undefined };
      }
      if (!m) continue;
      out.push({
        id: `${r.user_id}:${r.category}`,
        name: shortName(r.name), avatarUrl: avatarUrl(r.user_id, r.avatar_at),
        handle: r.profile_public && r.name ? r.handle ?? (await ensureHandle(db, r.user_id)) : null,
        category: r.category,
        categoryName: r.category_name,
        rateKobo: Number(r.rate_kobo),
        kycLevel: r.kyc_level,
        vetted: !!r.vetted_until && new Date(r.vetted_until) > new Date(),
        shiftsDone: r.shifts_done,
        jobsDone: r.jobs_done,
        rating: r.reviews ? Math.round(r.rating * 10) / 10 : null,
        reviews: r.reviews,
        city: place.city,
        state: place.state,
        // Privacy: never exact. Round to 500 m.
        distanceM: m.d !== undefined ? Math.max(500, Math.round(m.d / 500) * 500) : undefined,
      });
    }
    // Trust chip per worker, so hirers can filter by Trust 70+ and "Rehired".
    const trust = await trustFor(db, out.map((w) => w.id.split(":")[0]));
    for (const w of out as any[]) {
      const t = trust.get(w.id.split(":")[0]);
      w.trust = t ? { score: t.score, rehired: t.rehired, level: t.level } : null;
    }
    // Vetted first, then nearest, then cheapest.
    out.sort((a, b) => Number(b.vetted) - Number(a.vetted) || (a.distanceM ?? 1e12) - (b.distanceM ?? 1e12) || a.rateKobo - b.rateKobo);
    return { search: s ? { mode: s.mode, radiusKm: s.radiusKm, areas: s.areas, here: s.here } : null, workers: out.slice(0, 50) };
  });
}

/** "Tunde Bello" → "Tunde B." so hirers can't look workers up before engaging. */
export const shortName = (n: string | null) => {
  if (!n) return "Worker";
  const [first, ...rest] = n.trim().split(/\s+/);
  return rest.length ? `${first} ${rest[rest.length - 1][0]}.` : first;
};
