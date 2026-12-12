import type { Q } from "../../db.js";
import { config } from "../../config.js";
import { ApiError } from "../../lib/util.js";

/**
 * Risk-based liveness policy (docs/13 §3–4). Every sensitive action declares the freshness it needs;
 * risk signals escalate it. SOS, 112 and "leave safely" are never gated (they don't call this).
 */
export type Tier = "NONE" | "RECENT_30D" | "RECENT_24H" | "NOW" | "NOW_ACTIVE";
const ORDER: Tier[] = ["NONE", "RECENT_30D", "RECENT_24H", "NOW", "NOW_ACTIVE"];
const DAY = 86_400_000;

export type Action =
  | "onboarding"
  | "withdrawal"
  | "release"
  | "raise_shield"
  | "post_physical_job"
  | "confirm_engagement"
  | "accept_high_safety"
  | "clock_in"
  | "handshake_hirer"
  | "send_offer"
  | "assessment_start"
  | "assessment_checkin"
  | "assessment_finish"
  | "assessor_result"
  | "register_business"
  | "payment"
  | "pin_reset";

export interface PolicyCtx {
  amountKobo?: number;
  shieldKobo?: number;
  highSafety?: boolean;
  firstWithHirer?: boolean;
  firstWithdrawal?: boolean;
  newDevice?: boolean;
  riskFlag?: boolean;
  /** Why riskFlag was raised, shown to the user instead of the action's usual reason. */
  riskReason?: string;
}

const REASONS: Record<Action, string> = {
  onboarding: "We confirm you are the person on this NIN, once, to keep everyone on Hourpay safe.",
  withdrawal: "This withdrawal is protected by your Large Transaction Shield. A quick face check confirms it's really you.",
  release: "Something about this payment looks unusual, so we check it's really you first.",
  raise_shield: "Raising your shield limit needs a quick face check.",
  post_physical_job: "Workers will come to your location, so we confirm hirers are who they say they are.",
  confirm_engagement: "A worker will travel to you. We check it's really you before confirming them.",
  accept_high_safety: "This job is in a home with families. We confirm it's you before you accept.",
  clock_in: "We check it's you at the start of this shift to protect the household.",
  handshake_hirer: "Your worker is at the door. Confirm it's really you so they can enter safely.",
  send_offer: "Hirers only meet face-verified workers. A quick check keeps your profile trusted.",
  assessment_start: "We check it's really you taking this test, so your Vetted badge can be trusted.",
  assessment_checkin: "The assessor needs proof that the person at the centre is you.",
  assessment_finish: "We check it's still you at the end, so nobody else can do the practical for you.",
  assessor_result: "Results earn people a Vetted badge, so we confirm it's really you recording them.",
  register_business: "We confirm the owner's identity before a business can sell training or assessments.",
  payment: "Something about this payment looks unusual, so we check it's really you first.",
  pin_reset: "Resetting your PIN on a new phone or browser needs a quick face check.",
};

export function baseTier(action: Action, c: PolicyCtx): Tier {
  switch (action) {
    case "onboarding":
      return "NOW_ACTIVE";
    case "withdrawal":
      return (c.amountKobo ?? 0) >= Math.min(c.shieldKobo ?? config.liveness.defaultShieldKobo, config.liveness.maxShieldKobo) || c.firstWithdrawal ? "NOW" : "NONE";
    case "release":
      // Paying a worker for approved work needs no face check; only if something looks off (a risk flag).
      return c.riskFlag ? "RECENT_24H" : "NONE";
    case "raise_shield":
      return "NOW";
    case "post_physical_job":
      return "RECENT_30D";
    case "confirm_engagement":
      return c.riskFlag ? "RECENT_24H" : "NONE"; // only when something looks off (risk.ts); escalated to NOW below
    case "accept_high_safety":
      return "RECENT_24H";
    case "clock_in":
      return c.highSafety || c.firstWithHirer ? "NOW" : "NONE";
    case "handshake_hirer":
      return "NOW";
    case "send_offer":
      return "RECENT_30D"; // job seekers re-prove identity at least monthly, same as hirers posting jobs
    case "assessment_start":
    case "assessment_checkin":
    case "assessment_finish":
      return "NOW_ACTIVE";
    case "assessor_result":
    case "register_business":
      return "NOW";
    case "payment":
      // Paying from your own wallet (fees, courses, jobs) needs no face check; only if something looks off.
      return c.riskFlag ? "RECENT_24H" : "NONE";
    case "pin_reset":
      // Only a new phone/browser (see NEW_DEVICE_SENSITIVE) or a risk flag asks for a face check here.
      return c.riskFlag ? "RECENT_24H" : "NONE";
  }
}

/** Money and trust actions that a brand-new device may not perform without a fresh check. */
const NEW_DEVICE_SENSITIVE = new Set<Action>(["withdrawal", "raise_shield", "confirm_engagement", "post_physical_job", "send_offer", "pin_reset"]);

export function requiredTier(action: Action, c: PolicyCtx): Tier {
  let t = baseTier(action, c);
  if (c.newDevice && NEW_DEVICE_SENSITIVE.has(action) && ORDER.indexOf(t) < ORDER.indexOf("NOW")) t = "NOW";
  else if ((c.newDevice || c.riskFlag) && t !== "NONE") t = ORDER[Math.min(ORDER.indexOf(t) + 1, ORDER.length - 1)];
  return t;
}

export interface LastPass {
  decided_at: string | Date;
  device_id: string;
  mode: string;
}

export function satisfied(tier: Tier, last: LastPass | undefined, deviceId: string, now = Date.now()): boolean {
  if (tier === "NONE") return true;
  if (!last) return false;
  const age = now - new Date(last.decided_at).getTime();
  const sameDevice = last.device_id === deviceId;
  switch (tier) {
    case "RECENT_30D":
      return age <= 30 * DAY;
    case "RECENT_24H":
      return age <= DAY && sameDevice;
    case "NOW":
      return age <= config.liveness.resultTtlMs && sameDevice;
    case "NOW_ACTIVE":
      return age <= config.liveness.resultTtlMs && sameDevice && last.mode === "active";
  }
}

/** True when this device was first seen < 72 h ago and the account already had an older device. */
export async function isNewDevice(q: Q, userId: string, deviceId: string): Promise<boolean> {
  const r = await q.one<{ new_device: boolean }>(
    `SELECT (d.first_seen > now() - interval '72 hours')
            AND EXISTS (SELECT 1 FROM devices o WHERE o.user_id = d.user_id AND o.id <> d.id AND o.first_seen < d.first_seen) AS new_device
       FROM devices d WHERE d.user_id=$1 AND d.id=$2`,
    [userId, deviceId],
  );
  return Boolean(r?.new_device);
}

/**
 * Enforce the policy. Throws HTTP 428 `liveness_required` when a fresh check is needed; the client runs
 * the face check and retries the same request (same Idempotency-Key for money actions).
 */
export async function assure(q: Q, user: { id: string; deviceId: string }, action: Action, ctx: PolicyCtx = {}): Promise<Tier> {
  const newDevice = ctx.newDevice ?? (await isNewDevice(q, user.id, user.deviceId));
  const tier = requiredTier(action, { ...ctx, newDevice });
  if (tier === "NONE") return tier;
  const last = await q.one<LastPass>(
    `SELECT decided_at, device_id, mode FROM liveness_checks
      WHERE user_id=$1 AND result='pass' ORDER BY decided_at DESC LIMIT 1`,
    [user.id],
  );
  if (!satisfied(tier, last, user.deviceId)) {
    const reason = ctx.riskReason ?? reasonText(action, ctx, newDevice);
    throw new ApiError(428, "liveness_required", reason, { action, tier, reason });
  }
  return tier;
}

export const reasonFor = (a: Action) => REASONS[a];

/** Say what actually triggered the check: when only the new phone did (e.g. a ₦2,000 fee under the shield), don't cite the shield. */
function reasonText(action: Action, ctx: PolicyCtx, newDevice: boolean): string {
  if (!newDevice || !NEW_DEVICE_SENSITIVE.has(action)) return REASONS[action];
  if (requiredTier(action, { ...ctx, newDevice: false }) === "NONE") return "You're on a new phone or browser, so we check it's really you first.";
  return `You're on a new phone or browser. ${REASONS[action]}`;
}
