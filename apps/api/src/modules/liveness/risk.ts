import type { Q } from "../../db.js";
import { config } from "../../config.js";

/**
 * Accepting an offer needs no face check, because the hirer already proved who they are to post the job and
 * the Door Handshake checks them again at the door on a first home visit. These signals ask for a fresh check
 * before a worker is sent out. A new device is handled by the policy itself (it always asks for one now).
 * Returns the reason shown to the hirer, or null when nothing looks off.
 */
export async function acceptRisk(q: Q, hirerId: string): Promise<string | null> {
  const r = config.liveness.acceptRisk;
  const s = (await q.one<{ failed: number; safety: number; burst: number; last_pass: string | null }>(
    `SELECT
       (SELECT count(*)::int FROM liveness_checks
         WHERE user_id=$1 AND (result='fail' OR injection_flag) AND created_at > now() - make_interval(days => $2)) AS failed,
       (SELECT count(*)::int FROM safety_events se
          JOIN shifts s ON s.id = se.shift_id JOIN engagements e ON e.id = s.engagement_id
         WHERE e.hirer_id=$1 AND se.user_id <> $1
           AND se.kind IN ('sos','leave_safely','handshake_mismatch')
           AND se.created_at > now() - make_interval(days => $3)) AS safety,
       (SELECT count(*)::int FROM engagements WHERE hirer_id=$1 AND created_at > now() - interval '1 hour') AS burst,
       (SELECT max(decided_at) FROM liveness_checks WHERE user_id=$1 AND result='pass') AS last_pass`,
    [hirerId, r.failedCheckDays, r.safetyDays],
  ))!;
  if (s.failed > 0) return "A recent face check on your account didn't pass. Confirm it's you before a worker is sent to you.";
  if (s.safety > 0) return "A worker raised a safety alert on one of your recent visits. Confirm it's you before booking another.";
  if (s.burst >= r.burstPerHour) return "You've booked a lot of workers in the past hour. Confirm it's you before booking more.";
  if (!s.last_pass || Date.now() - new Date(s.last_pass).getTime() > r.staleDays * 86_400_000)
    return "It's been a while since we last checked it's you. A quick face check before a worker is sent to you.";
  return null;
}
