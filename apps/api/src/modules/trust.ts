import type { Q } from "../db.js";
import { countryName } from "../lib/countries.js";
import { amountsFor } from "../lib/money.js";
import { nearestPlace } from "../lib/ngLocations.js";

/**
 * Trust score (0–100), shown as "Trust 87 · ★4.9 (64) · Rehired 11×". Built only from things that happened on
 * Hourpay, never from anything a user types about themselves. The parts are published so people can see how to raise it:
 *
 *   Identity     up to 40  Level 1 (NIN + face) 30 · Level 2 (address + own bank account) 35 · Level 3 Verified+ (guarantors) 40
 *   Reviews      up to 30  average stars ÷ 5 × 30; no reviews yet counts as 15 (neutral)
 *   Reliability  up to 20  shifts completed ÷ (completed + no-shows + shifts they cancelled); none yet counts as 10
 *   Repeat work  up to 10  2 points for each repeat booking with the same person, up to 5
 *
 * The same formula applies to hirers, with reviews from workers and the shifts they cancelled.
 */
export interface Trust { score: number; level: number; rating: number | null; reviews: number; rehired: number; shifts: number; parts: { identity: number; reviews: number; reliability: number; repeat: number } }

const IDENTITY = [0, 30, 35, 40];

export async function trustFor(q: Q, ids: string[], as: "worker" | "hirer" = "worker"): Promise<Map<string, Trust>> {
  const out = new Map<string, Trust>();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return out;
  const me = as === "worker" ? "worker_id" : "hirer_id";
  const other = as === "worker" ? "hirer_id" : "worker_id";
  const direction = as === "worker" ? "hirer_to_worker" : "worker_to_hirer";
  const rows = await q.query(
    `SELECT u.id, u.kyc_level,
            (SELECT avg(r.rating)::float FROM reviews r WHERE r.reviewee_id=u.id AND r.direction=$2 AND NOT r.hidden) AS rating,
            (SELECT count(*)::int FROM reviews r WHERE r.reviewee_id=u.id AND r.direction=$2 AND NOT r.hidden) AS reviews,
            (SELECT count(*)::int FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE e.${me}=u.id AND s.status='approved') AS done,
            (SELECT count(*)::int FROM shifts s JOIN engagements e ON e.id=s.engagement_id
              WHERE e.${me}=u.id AND ((s.status='no_show' AND $3) OR (s.status='cancelled' AND s.cancelled_by=$4))) AS failed,
            (SELECT count(*)::int - count(DISTINCT e.${other})::int FROM engagements e
              WHERE e.${me}=u.id AND EXISTS (SELECT 1 FROM shifts s WHERE s.engagement_id=e.id AND s.status='approved')) AS rehired
       FROM users u WHERE u.id = ANY($1::uuid[])`,
    [uniq, direction, as === "worker", as],
  );
  for (const r of rows) {
    const identity = IDENTITY[Math.min(3, Math.max(0, r.kyc_level))];
    const reviews = r.reviews ? (r.rating / 5) * 30 : 15;
    const total = r.done + r.failed;
    const reliability = total ? (r.done / total) * 20 : 10;
    const rehired = Math.max(0, r.rehired);
    const repeat = Math.min(5, rehired) * 2;
    out.set(r.id, {
      score: Math.round(identity + reviews + reliability + repeat),
      level: r.kyc_level, rating: r.reviews ? Math.round(r.rating * 10) / 10 : null, reviews: r.reviews, rehired, shifts: r.done,
      parts: { identity, reviews: Math.round(reviews), reliability: Math.round(reliability), repeat },
    });
  }
  return out;
}

export const trustOne = async (q: Q, id: string, as: "worker" | "hirer" = "worker") => (await trustFor(q, [id], as)).get(id) ?? null;

/**
 * Rate guidance for a counter offer: what workers in this trade charge, from the rates they set on Hourpay and
 * the rates agreed on real bookings in the last 90 days. In the job's state when there's enough data, else Nigeria.
 */
export async function rateGuide(q: Q, category: string, state: string | null, country: string) {
  if (category === "custom") return null;
  const skills = await q.query(
    `SELECT ws.rate_kobo, ws.lat, ws.lng FROM worker_skills ws JOIN users u ON u.id=ws.user_id WHERE ws.category=$1 AND u.status='active' AND u.country=$2`, [category, country]);
  const booked = await q.query(
    `SELECT e.rate_kobo, j.state, j.lat, j.lng FROM engagements e JOIN jobs j ON j.id=e.job_id
      WHERE j.category=$1 AND e.pay_type='hourly' AND e.created_at > now() - interval '90 days' AND j.country=$2`, [category, country]);
  const stateOf = (r: any) => r.state ?? nearestPlace(r.lat, r.lng, country)?.state;
  const pick = (inState: boolean) => [...skills, ...booked]
    .filter((r) => !inState || stateOf(r) === state)
    .map((r) => Number(r.rate_kobo)).sort((a, b) => a - b);
  let rates = state ? pick(true) : [];
  let scope = state ?? countryName(country);
  if (rates.length < 3) { rates = pick(false); scope = countryName(country); }
  if (rates.length < 3) return null;
  const at = (p: number) => rates[Math.round(p * (rates.length - 1))];
  const step = amountsFor(country).roundToKobo; // to the nearest ₦100, or GH₵1
  const round = (k: number) => Math.round(k / step) * step;
  return { lowKobo: round(at(0.25)), highKobo: round(at(0.75)), medianKobo: round(at(0.5)), sample: rates.length, scope };
}
