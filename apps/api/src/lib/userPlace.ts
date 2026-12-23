import type { Q } from "../db.js";
import { hasPlaces } from "./countries.js";
import { findCity, isState, nearestPlace } from "./ngLocations.js";

/**
 * A user's state and city, for staff filters and location reports (never shown to other users).
 * Best evidence first: their last detected location, where they offer a skill, where they last posted a job,
 * then the first area they chose to search in. "none" when there's nothing to go on yet.
 */
export async function refreshUserPlaces(q: Q, opts: { ids?: string[]; limit?: number } = {}) {
  const rows = await q.query(
    `SELECT u.id, u.country, u.base_lat, u.base_lng, u.location_prefs,
            (SELECT json_build_object('lat', s.lat, 'lng', s.lng) FROM worker_skills s WHERE s.user_id=u.id LIMIT 1) AS skill,
            (SELECT json_build_object('state', j.state, 'city', j.city) FROM jobs j WHERE j.hirer_id=u.id AND j.state IS NOT NULL AND j.work_mode='onsite' ORDER BY j.created_at DESC LIMIT 1) AS job
       FROM users u
      WHERE ${opts.ids ? "u.id = ANY($1::uuid[])" : "(u.place_at IS NULL OR (u.place_source='none' AND u.place_at < now() - interval '1 day'))"}
      LIMIT ${Math.max(1, Math.min(opts.limit ?? 500, 2000))}`,
    opts.ids ? [opts.ids] : [],
  );
  for (const r of rows) {
    let place: { state: string; city: string | null } | null = null;
    let source = "none";
    // Only countries whose places we know: a point in Accra isn't "near Lagos".
    if (!hasPlaces(r.country)) { /* no place yet */ }
    else if (r.base_lat != null) { const p = nearestPlace(r.base_lat, r.base_lng, r.country); place = p; source = "gps"; }
    else if (r.skill) { const p = nearestPlace(Number(r.skill.lat), Number(r.skill.lng), r.country); place = p; source = "skill"; }
    else if (r.job?.state) { place = { state: r.job.state, city: r.job.city ?? null }; source = "job"; }
    else {
      const a = (r.location_prefs?.areas ?? [])[0];
      if (a && isState(a.state, r.country)) { place = { state: a.state, city: a.city && findCity(a.state, a.city) ? a.city : null }; source = "chosen"; }
    }
    await q.query(`UPDATE users SET state=$2, city=$3, place_source=$4, place_at=now() WHERE id=$1`,
      [r.id, place?.state ?? null, place?.city ?? null, source]);
  }
  return rows.length;
}
