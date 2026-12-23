import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { timeZoneOf } from "../lib/countries.js";
import { ApiError, bad, randomDigits, sha256 } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { codeChannel, codeHash, codeNotSent, sendCode } from "./codes.js";
import { textUser } from "./outreach.js";
import { assure } from "./liveness/policy.js";

/**
 * Transaction PIN (SRS AUTH-05). Every withdrawal and escrow release sends it in the X-Transaction-Pin header.
 * 5 wrong tries lock money actions for 30 minutes. A forgotten PIN is reset with a code sent to the account's phone
 * (plus a face check only when that happens on a new phone or browser).
 */

export const PIN_HEADER = "x-transaction-pin";
/** One-time token from a fingerprint/face check (biometric.ts), accepted in place of the PIN. */
export const AUTH_HEADER = "x-transaction-auth";
const MAX_TRIES = 5;
const LOCK_MINUTES = 30;
const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  return `s1$${salt.toString("hex")}$${(await scryptAsync(pin, salt, 32)).toString("hex")}`;
}
async function pinMatches(pin: string, stored: string): Promise<boolean> {
  const [v, saltHex, hashHex] = stored.split("$");
  if (v !== "s1" || !saltHex || !hashHex) return false;
  const want = Buffer.from(hashHex, "hex");
  const got = await scryptAsync(pin, Buffer.from(saltHex, "hex"), want.length);
  return timingSafeEqual(got, want);
}

/** 4–6 digits, and not one anyone would guess first: all the same digit, or a straight run like 1234 or 654321. */
export function pinProblem(pin: string): string | null {
  if (!/^\d{4,6}$/.test(pin)) return "Your PIN must be 4 to 6 digits";
  if (/^(\d)\1+$/.test(pin)) return "Don't use the same digit for every number";
  const d = [...pin].map(Number);
  const step = d[1] - d[0];
  if ((step === 1 || step === -1) && d.every((x, i) => i === 0 || x - d[i - 1] === step)) return "Don't use a run of numbers like 1234";
  return null;
}

/** When money actions are paused for this user (too many wrong PINs), or null. */
export async function lockedUntil(q: Q, userId: string): Promise<Date | null> {
  const u = await q.one(`SELECT pin_locked_until FROM users WHERE id=$1`, [userId]);
  return u?.pin_locked_until && new Date(u.pin_locked_until) > new Date() ? new Date(u.pin_locked_until) : null;
}

const lockedError = (until: Date, country: string) =>
  new ApiError(423, "pin_locked", `Too many wrong PINs. Money actions are paused until ${until.toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", timeZone: timeZoneOf(country) })}`, { lockedUntil: until.toISOString() });

/**
 * Check the caller's transaction PIN before money leaves their wallet or escrow. Throws:
 * 428 pin_setup_required (no PIN yet), 428 pin_required (header missing; says whether this device has biometric unlock),
 * 423 pin_locked, 403 pin_invalid (with attemptsLeft), 403 biometric_expired.
 * pinOnly: refuse a biometric token (e.g. turning biometric unlock on must prove the PIN itself).
 */
export async function requirePin(q: Q, req: FastifyRequest, opts: { pinOnly?: boolean } = {}) {
  const u = await q.one(`SELECT pin_hash, pin_locked_until, country FROM users WHERE id=$1`, [req.user!.id]);
  if (u.pin_locked_until && new Date(u.pin_locked_until) > new Date()) throw lockedError(new Date(u.pin_locked_until), u.country);
  if (!u.pin_hash) throw new ApiError(428, "pin_setup_required", "Set a transaction PIN to protect your money. You'll enter it for every withdrawal and payment release.");
  const auth = req.headers[AUTH_HEADER];
  if (!opts.pinOnly && typeof auth === "string" && auth) {
    // Single use, short-lived, and only on the phone/browser that did the fingerprint check.
    const ok = await q.one(
      `UPDATE money_auth_tokens SET used_at=now()
        WHERE token_hash=$1 AND user_id=$2 AND device_id=$3 AND used_at IS NULL AND expires_at > now() RETURNING 1 AS ok`,
      [sha256(auth), req.user!.id, req.user!.deviceId],
    );
    if (ok) return;
    throw new ApiError(403, "biometric_expired", "Your fingerprint check has expired. Try again or use your PIN");
  }
  const pin = req.headers[PIN_HEADER];
  if (typeof pin !== "string" || !pin) {
    const bio = opts.pinOnly ? null : await q.one(`SELECT 1 AS ok FROM webauthn_credentials WHERE user_id=$1 AND device_id=$2 LIMIT 1`, [req.user!.id, req.user!.deviceId]);
    throw new ApiError(428, "pin_required", "Enter your transaction PIN", { biometric: Boolean(bio) });
  }
  if (/^\d{4,6}$/.test(pin) && (await pinMatches(pin, u.pin_hash))) {
    await q.query(`UPDATE users SET pin_failed=0, pin_locked_until=NULL WHERE id=$1 AND pin_failed > 0`, [req.user!.id]);
    return;
  }
  // Count the miss atomically so parallel guesses can't slip past the limit.
  const r = await q.one(
    `UPDATE users SET pin_failed = pin_failed + 1,
       pin_locked_until = CASE WHEN pin_failed + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE NULL END
     WHERE id=$1 RETURNING pin_failed, pin_locked_until`,
    [req.user!.id, MAX_TRIES, LOCK_MINUTES],
  );
  await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'pin.wrong',$3,$2)`, [req.user!.id, JSON.stringify({ tries: r.pin_failed, path: req.url }), req.user!.id]);
  if (r.pin_locked_until) {
    await q.query(`UPDATE users SET pin_failed=0 WHERE id=$1`, [req.user!.id]);
    throw lockedError(new Date(r.pin_locked_until), u.country);
  }
  const left = MAX_TRIES - r.pin_failed;
  throw new ApiError(403, "pin_invalid", `Wrong PIN. ${left} ${left === 1 ? "try" : "tries"} left before money actions pause for ${LOCK_MINUTES} minutes`, { attemptsLeft: left });
}

export function pinRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/me/pin", { preHandler: requireUser }, async (req) => {
    const u = await db.one(`SELECT pin_hash, pin_set_at, pin_locked_until FROM users WHERE id=$1`, [req.user!.id]);
    const locked = u.pin_locked_until && new Date(u.pin_locked_until) > new Date();
    return { set: Boolean(u.pin_hash), setAt: u.pin_set_at, lockedUntil: locked ? u.pin_locked_until : null };
  });

  /**
   * Set or change the PIN. First time: just the new PIN. Changing: the current PIN (a wrong one counts towards the lock).
   * Forgotten: the SMS code from POST /v1/me/pin/reset.
   */
  app.put("/v1/me/pin", { preHandler: requireUser }, async (req) => {
    const b = z.object({ pin: z.string(), currentPin: z.string().optional(), resetCode: z.string().optional() }).parse(req.body);
    const problem = pinProblem(b.pin);
    if (problem) throw bad(problem);
    const id = req.user!.id;
    const u = await db.one(`SELECT pin_hash, pin_reset_hash, pin_reset_expires, pin_reset_attempts FROM users WHERE id=$1`, [id]);
    let how = "set";
    if (u.pin_hash) {
      if (b.resetCode) {
        if (!u.pin_reset_hash || new Date(u.pin_reset_expires) < new Date()) throw new ApiError(400, "otp_expired", "That code has expired. Request a new one");
        if (u.pin_reset_attempts >= 5) throw new ApiError(429, "otp_locked", "Too many wrong attempts. Request a new code");
        if (u.pin_reset_hash !== sha256(`pin:${id}:${b.resetCode}`)) {
          await db.query(`UPDATE users SET pin_reset_attempts = pin_reset_attempts + 1 WHERE id=$1`, [id]);
          throw new ApiError(400, "otp_invalid", "That code is not correct");
        }
        how = "reset";
      } else {
        if (!b.currentPin) throw bad("Enter your current PIN");
        await requirePin(db, { ...req, headers: { ...req.headers, [PIN_HEADER]: b.currentPin } } as FastifyRequest, { pinOnly: true });
        how = "change";
      }
    }
    await db.query(
      `UPDATE users SET pin_hash=$2, pin_set_at=now(), pin_failed=0, pin_locked_until=NULL,
         pin_reset_hash=NULL, pin_reset_expires=NULL, pin_reset_attempts=0 WHERE id=$1`,
      [id, await hashPin(b.pin)],
    );
    await db.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,'{}')`, [id, `pin.${how}`, id]);
    if (how !== "set") await textUser(db, req.user!.phone, `Your Hourpay transaction PIN was ${how === "reset" ? "reset" : "changed"}. If this wasn't you, contact Hourpay support on WhatsApp now.`, { urgent: true });
    return { set: true };
  });

  /** Forgot PIN: send a 6-digit code (SMS or WhatsApp) to the account's own phone. A new phone or browser also needs a face check. */
  app.post("/v1/me/pin/reset", { preHandler: requireUser }, async (req) => {
    const id = req.user!.id;
    const { channel } = z.object({ channel: codeChannel }).parse(req.body ?? {});
    const u = await db.one(`SELECT pin_hash, pin_reset_sent_at FROM users WHERE id=$1`, [id]);
    if (!u.pin_hash) throw bad("You haven't set a PIN yet");
    if (u.pin_reset_sent_at && Date.now() - new Date(u.pin_reset_sent_at).getTime() < 60_000) throw new ApiError(429, "otp_cooldown", "Please wait a minute before requesting another code");
    await assure(db, req.user!, "pin_reset");
    const code = randomDigits(6);
    await db.query(
      `UPDATE users SET pin_reset_hash=$2, pin_reset_expires=now() + interval '10 minutes', pin_reset_attempts=0, pin_reset_sent_at=now() WHERE id=$1`,
      [id, codeHash("pin", { phone: req.user!.phone, userId: id }, code)],
    );
    const sentBy = await sendCode(db, { kind: "pin", phone: req.user!.phone, userId: id, code, channel });
    if (!sentBy && !config.otpDevEcho) {
      await db.query(`UPDATE users SET pin_reset_hash=NULL, pin_reset_expires=NULL, pin_reset_sent_at=NULL WHERE id=$1`, [id]);
      throw codeNotSent();
    }
    return { sent: true, channel: sentBy ?? channel, expiresInSec: 600, ...(config.otpDevEcho ? { devCode: code } : {}) };
  });
}
