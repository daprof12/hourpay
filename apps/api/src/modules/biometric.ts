import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { Db } from "../db.js";
import { config } from "../config.js";
import { ApiError, bad, forbidden, notFound, randomToken, sha256 } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { textUser } from "./outreach.js";
import { lockedUntil, requirePin } from "./pin.js";

/**
 * Fingerprint / face unlock (WebAuthn, platform authenticator, user verification required).
 * Turning it on needs the PIN. Using it returns a one-time token that money routes accept in place of the PIN
 * (requirePin in pin.ts). The PIN lock applies to it too.
 */

const TOKEN_TTL_SEC = 120;
const CHALLENGE_TTL_SEC = 300;

/** Production: the one web origin. Dev: whichever local origin the browser is on (localhost, LAN IP), so phones on Wi-Fi can test. */
function relyingParty(req: FastifyRequest) {
  const origin = config.isProd ? config.webOrigin : (typeof req.headers.origin === "string" ? req.headers.origin : config.webOrigin);
  return { origin, rpID: new URL(origin).hostname };
}
const b64url = (u: Uint8Array) => Buffer.from(u).toString("base64url");

async function saveChallenge(db: Db, req: FastifyRequest, kind: "register" | "unlock", challenge: string) {
  await db.query(
    `INSERT INTO webauthn_challenges (user_id, device_id, kind, challenge, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5))
     ON CONFLICT (user_id, device_id, kind) DO UPDATE SET challenge=EXCLUDED.challenge, expires_at=EXCLUDED.expires_at`,
    [req.user!.id, req.user!.deviceId, kind, challenge, CHALLENGE_TTL_SEC],
  );
}
/** Read and delete in one go: a challenge answers exactly one ceremony. */
async function takeChallenge(db: Db, req: FastifyRequest, kind: "register" | "unlock"): Promise<string> {
  const r = await db.one(
    `DELETE FROM webauthn_challenges WHERE user_id=$1 AND device_id=$2 AND kind=$3 RETURNING challenge, expires_at`,
    [req.user!.id, req.user!.deviceId, kind],
  );
  if (!r || new Date(r.expires_at) < new Date()) throw bad("That took too long. Please try again");
  return r.challenge;
}

export function biometricRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/me/biometrics", { preHandler: requireUser }, async (req) => {
    const rows = await db.query(`SELECT id, device_id, label, created_at, last_used_at FROM webauthn_credentials WHERE user_id=$1 ORDER BY created_at`, [req.user!.id]);
    return rows.map((r) => ({ id: r.id, label: r.label, createdAt: r.created_at, lastUsedAt: r.last_used_at, thisDevice: r.device_id === req.user!.deviceId }));
  });

  /** Step 1 of turning it on. The PIN itself (not a biometric token) must come with this request. */
  app.post("/v1/me/biometrics/register/options", { preHandler: requireUser }, async (req) => {
    await requirePin(db, req, { pinOnly: true });
    const u = await db.one(`SELECT phone, name FROM users WHERE id=$1`, [req.user!.id]);
    const existing = await db.query(`SELECT id, transports FROM webauthn_credentials WHERE user_id=$1`, [req.user!.id]);
    const { rpID } = relyingParty(req);
    const options = await generateRegistrationOptions({
      rpName: "Hourpay", rpID, userName: u.phone, userDisplayName: u.name ?? u.phone,
      userID: new TextEncoder().encode(req.user!.id),
      attestationType: "none",
      excludeCredentials: existing.map((c) => ({ id: c.id, transports: c.transports })),
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
    });
    await saveChallenge(db, req, "register", options.challenge);
    return options;
  });

  /** Step 2: the phone made a key after a fingerprint/face scan. Keep its public key, tied to this device. */
  app.post("/v1/me/biometrics/register", { preHandler: requireUser }, async (req) => {
    const b = z.object({ response: z.any(), label: z.string().trim().max(60).optional() }).parse(req.body);
    const expectedChallenge = await takeChallenge(db, req, "register");
    const { origin, rpID } = relyingParty(req);
    let v;
    try {
      v = await verifyRegistrationResponse({ response: b.response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    } catch (e) { throw bad(`Couldn't turn on fingerprint unlock: ${(e as Error).message}`); }
    if (!v.verified) throw bad("Couldn't turn on fingerprint unlock. Please try again");
    const c = v.registrationInfo.credential;
    await db.query(
      `INSERT INTO webauthn_credentials (id, user_id, device_id, public_key, counter, transports, label) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [c.id, req.user!.id, req.user!.deviceId, b64url(c.publicKey), c.counter, c.transports ?? [], b.label || "This phone"],
    );
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'biometric.add',$2,$3)`, [req.user!.id, c.id, JSON.stringify({ device: req.user!.deviceId })]);
    await textUser(db, req.user!.phone, "Fingerprint/face unlock for payments was turned on for your Hourpay account. If this wasn't you, contact Hourpay support on WhatsApp now.", { urgent: true });
    return { id: c.id };
  });

  app.delete("/v1/me/biometrics/:credId", { preHandler: requireUser }, async (req) => {
    const id = (req.params as { credId: string }).credId;
    const r = await db.one(`DELETE FROM webauthn_credentials WHERE id=$1 AND user_id=$2 RETURNING id`, [id, req.user!.id]);
    if (!r) throw notFound("Fingerprint unlock");
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'biometric.remove',$2,'{}')`, [req.user!.id, id]);
    return { removed: true };
  });

  /** Unlock step 1: a challenge for this device's key(s). */
  app.post("/v1/me/biometrics/unlock/options", { preHandler: requireUser }, async (req) => {
    const until = await lockedUntil(db, req.user!.id);
    if (until) throw new ApiError(423, "pin_locked", "Too many wrong PINs. Money actions are paused for now", { lockedUntil: until.toISOString() });
    const creds = await db.query(`SELECT id, transports FROM webauthn_credentials WHERE user_id=$1 AND device_id=$2`, [req.user!.id, req.user!.deviceId]);
    if (!creds.length) throw new ApiError(409, "biometric_not_set", "Fingerprint unlock isn't on for this phone. Use your PIN");
    const options = await generateAuthenticationOptions({
      rpID: relyingParty(req).rpID, userVerification: "required", timeout: 60_000,
      allowCredentials: creds.map((c) => ({ id: c.id, transports: c.transports })),
    });
    await saveChallenge(db, req, "unlock", options.challenge);
    return options;
  });

  /** Unlock step 2: check the signed answer; hand back a token good for one money action in the next 2 minutes. */
  app.post("/v1/me/biometrics/unlock", { preHandler: requireUser }, async (req) => {
    const { response } = z.object({ response: z.object({ id: z.string() }).passthrough() }).parse(req.body);
    const expectedChallenge = await takeChallenge(db, req, "unlock");
    const cred = await db.one(`SELECT * FROM webauthn_credentials WHERE id=$1`, [response.id]);
    if (!cred || cred.user_id !== req.user!.id || cred.device_id !== req.user!.deviceId) throw forbidden("That fingerprint key isn't set up for this account on this phone");
    const { origin, rpID } = relyingParty(req);
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: response as any, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: cred.id, publicKey: new Uint8Array(Buffer.from(cred.public_key, "base64url")), counter: Number(cred.counter), transports: cred.transports },
      });
    } catch (e) { throw new ApiError(403, "biometric_failed", `Fingerprint check failed: ${(e as Error).message}`); }
    if (!v.verified) throw new ApiError(403, "biometric_failed", "Fingerprint check failed. Use your PIN");
    await db.query(`UPDATE webauthn_credentials SET counter=$2, last_used_at=now() WHERE id=$1`, [cred.id, v.authenticationInfo.newCounter]);
    const token = randomToken();
    await db.query(
      `INSERT INTO money_auth_tokens (token_hash, user_id, device_id, expires_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4))`,
      [sha256(token), req.user!.id, req.user!.deviceId, TOKEN_TTL_SEC],
    );
    return { token, expiresInSec: TOKEN_TTL_SEC };
  });
}
