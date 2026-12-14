import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db, Q } from "../../db.js";
import { config } from "../../config.js";
import { ApiError, forbidden, notFound } from "../../lib/util.js";
import { requireUser } from "../auth.js";
import { MockProvider, makeProvider, signCallback, type LivenessProvider, type ProviderResult } from "./providers.js";
import { isNewDevice, reasonFor, requiredTier, type Action } from "./policy.js";

const ACTIONS = [
  "onboarding", "withdrawal", "release", "raise_shield", "post_physical_job",
  "confirm_engagement", "accept_high_safety", "clock_in", "handshake_hirer", "send_offer", "assessment_start",
  "assessment_checkin", "assessment_finish", "assessor_result", "register_business", "payment",
] as const;

/** Record a vendor decision (from the signed callback). Idempotent per nonce. */
export async function applyResult(q: Q, r: ProviderResult) {
  const check = await q.one(`SELECT * FROM liveness_checks WHERE nonce=$1 FOR UPDATE`, [r.nonce]);
  if (!check) throw notFound("Liveness session");
  if (check.result !== "pending") return check;
  const ageMs = Date.now() - new Date(check.created_at).getTime();
  let result = "pass";
  let reason: string | null = null;
  if (ageMs > 10 * 60_000) [result, reason] = ["expired", "Session expired. Please try again"];
  else if (r.injectionDetected) [result, reason] = ["fail", "We couldn't use that camera feed. Use your phone's front camera"];
  else if (!r.isLive) [result, reason] = ["fail", "We couldn't see a live face. Face the camera in good light and hold still"];
  else if (r.matchScore < config.liveness.matchThreshold) [result, reason] = ["fail", "Your face didn't match your verified photo"];

  if (result === "pass" && check.action === "onboarding") {
    const u = await q.one(`SELECT nin_verified FROM users WHERE id=$1`, [check.user_id]);
    if (!u?.nin_verified) [result, reason] = ["fail", "Verify your NIN first"];
    else await q.query(`UPDATE users SET kyc_level = GREATEST(kyc_level, 1), reference_ref = $2 WHERE id=$1`, [check.user_id, r.providerRef]);
  }
  return q.one(
    `UPDATE liveness_checks SET result=$2, fail_reason=$3, is_live=$4, match_score=$5, injection_flag=$6,
            provider_ref=$7, decided_at=now() WHERE id=$1 RETURNING *`,
    [check.id, result, reason, r.isLive, r.matchScore, r.injectionDetected, r.providerRef],
  );
}

const view = (c: any) => ({
  id: c.id, action: c.action, mode: c.mode, result: c.result, failReason: c.fail_reason,
  attempt: c.attempt, createdAt: c.created_at, decidedAt: c.decided_at,
});

export function livenessRoutes(app: FastifyInstance, db: Db, provider: LivenessProvider = makeProvider()) {
  app.post("/v1/liveness/sessions", { preHandler: requireUser }, async (req) => {
    const { action, retainDays } = z
      .object({ action: z.enum(ACTIONS), retainDays: z.union([z.literal(30), z.literal(90)]).optional() })
      .parse(req.body);
    const u = req.user!;
    const user = await db.one(`SELECT reference_ref FROM users WHERE id=$1`, [u.id]);
    const recentFails = await db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM liveness_checks
        WHERE user_id=$1 AND action=$2 AND result IN ('fail','expired') AND created_at > now() - interval '15 minutes'`,
      [u.id, action],
    );
    const attempt = (recentFails?.n ?? 0) + 1;
    if (attempt > 3) {
      // docs/13 §6: after 3 failures offer stronger/assisted options instead of endless retries.
      throw new ApiError(429, "liveness_fallback", "Let's try another way to confirm it's you", {
        options: action === "clock_in" ? ["active_check", "agent_video", "hirer_qr"] : ["active_check", "agent_video"],
        retryAfterMin: 15,
      });
    }
    // Active challenge for onboarding, NOW_ACTIVE tiers, a new device (policy raises every tier one step there, so an
    // action that needs NOW needs NOW_ACTIVE), or after a failed passive attempt. An active pass satisfies every tier.
    const tier = requiredTier(action as Action, {});
    const newDevice = await isNewDevice(db, u.id, u.deviceId);
    const mode = action === "onboarding" || tier === "NOW_ACTIVE" || newDevice || attempt > 1 ? "active" : "passive";
    const nonce = randomUUID();
    const session = await provider.startSession({ nonce, userId: u.id, mode, referenceRef: user?.reference_ref ?? null });
    const check = await db.one(
      `INSERT INTO liveness_checks (user_id, action, mode, nonce, device_id, provider, attempt, retain_until)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(days => $8)) RETURNING *`,
      [u.id, action, mode, nonce, u.deviceId, provider.name, attempt, retainDays ?? 30],
    );
    return { checkId: check.id, nonce, mode, attempt, reason: reasonFor(action as Action), ...session };
  });

  app.get("/v1/liveness/sessions/:id", { preHandler: requireUser }, async (req) => {
    const c = await db.one(`SELECT * FROM liveness_checks WHERE id=$1`, [(req.params as any).id]);
    if (!c) throw notFound("Liveness session");
    if (c.user_id !== req.user!.id) throw forbidden();
    return view(c);
  });

  app.get("/v1/me/verification-activity", { preHandler: requireUser }, async (req) =>
    (await db.query(`SELECT * FROM liveness_checks WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50`, [req.user!.id])).map(view),
  );

  // Vendor → Hourpay, server to server. The only way a check can pass.
  app.post("/v1/liveness/callback", async (req) => {
    const r = provider.parseCallback(req.headers as any, (req as any).rawBody ?? "");
    const c = await db.tx((q) => applyResult(q, r));
    return { ok: true, result: c.result };
  });

  // Providers that judge one camera frame (dojah; mock in dev): the app posts the frame here, the provider decides,
  // and the result goes through applyResult like any vendor decision. The client never reports "pass" itself.
  if (provider.decideFrame) {
    const capture = async (req: any) => {
      const b = z.object({ checkId: z.string().uuid(), image: z.string().min(10), forceFail: z.boolean().optional() }).parse(req.body);
      const c = await db.one(`SELECT * FROM liveness_checks WHERE id=$1`, [b.checkId]);
      if (!c) throw notFound("Liveness session");
      if (c.user_id !== req.user!.id || c.device_id !== req.user!.deviceId) throw forbidden();
      if (c.result !== "pending") return view(c);
      const u = await db.one(`SELECT nin_enc FROM users WHERE id=$1`, [c.user_id]);
      let decision: ProviderResult = await provider.decideFrame!(c.nonce, b.image, { ninSealed: u?.nin_enc ?? null, forceFail: config.isProd ? undefined : b.forceFail });
      if (provider instanceof MockProvider) {
        const raw = JSON.stringify(decision);
        decision = provider.parseCallback(signCallback(raw), raw); // the same signed path a callback vendor uses
      }
      const updated = await db.tx((q) => applyResult(q, decision));
      return view(updated);
    };
    app.post("/v1/liveness/capture", { preHandler: requireUser, bodyLimit: 2_000_000 }, capture);
    app.post("/v1/liveness/mock/capture", { preHandler: requireUser, bodyLimit: 2_000_000 }, capture); // older app versions
  }
}
