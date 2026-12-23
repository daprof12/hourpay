import type { FastifyInstance, FastifyRequest } from "fastify";
import { SignJWT, jwtVerify } from "jose";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db } from "../db.js";
import { config } from "../config.js";
import { ApiError, bad, randomDigits, randomToken, sha256 } from "../lib/util.js";
import { amountsFor } from "../lib/money.js";
import { codesPerHour, countryName, readPhone, signupOpen } from "../lib/countries.js";
import { codeChannel, codeHash, codeNotSent, sendCode } from "./codes.js";

export interface AuthUser {
  id: string;
  phone: string;
  role: string;
  deviceId: string;
}
declare module "fastify" {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

const key = new TextEncoder().encode(config.jwtSecret);

async function issueTokens(db: Db, userId: string, role: string, phone: string, deviceId: string, family = randomUUID()) {
  const accessToken = await new SignJWT({ role, phone, did: deviceId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${config.accessTtlSec}s`)
    .sign(key);
  const refreshToken = randomToken();
  await db.query(
    `INSERT INTO refresh_tokens (token_hash, user_id, device_id, family, expires_at)
     VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5))`,
    [sha256(refreshToken), userId, deviceId, family, config.refreshTtlSec],
  );
  return { accessToken, refreshToken, expiresIn: config.accessTtlSec };
}

export function deviceIdOf(req: FastifyRequest): string {
  const d = req.headers["x-device-id"];
  if (typeof d !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(d)) throw bad("Missing or invalid X-Device-Id header");
  return d;
}

// Set by authRoutes: lets requireUser see suspensions and role changes at once, not only at the next token refresh.
let authDb: Db | null = null;

/** preHandler: requires a valid access token issued to the calling device, for an account that isn't suspended. */
export async function requireUser(req: FastifyRequest) {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) throw new ApiError(401, "unauthenticated", "Please log in");
  try {
    const { payload } = await jwtVerify(h.slice(7), key, { algorithms: ["HS256"] });
    const deviceId = deviceIdOf(req);
    if (payload.did !== deviceId) throw new Error("device mismatch");
    req.user = { id: String(payload.sub), phone: String(payload.phone), role: String(payload.role), deviceId };
  } catch {
    throw new ApiError(401, "unauthenticated", "Your session has expired. Please log in again");
  }
  // One indexed primary-key read per request. At scale, cache it for ~30 s (Redis) and bust the cache on change.
  if (authDb) {
    const u = await authDb.one<{ status: string; role: string }>(`SELECT status, role FROM users WHERE id=$1`, [req.user!.id]);
    if (!u) throw new ApiError(401, "unauthenticated", "Please log in again");
    if (u.status === "suspended") throw new ApiError(403, "account_suspended", "This account is suspended. Contact Hourpay support on WhatsApp");
    req.user!.role = u.role;
  }
}
export async function requireAdmin(req: FastifyRequest) {
  await requireUser(req);
  // Founding admins come from ADMIN_PHONES; other staff are promoted and demoted in Admin → Users (audited). Role is read per request.
  if (req.user!.role !== "admin") throw new ApiError(403, "forbidden", "Admins only");
}

/** The number as typed, with the country picked next to it. No country (older app versions): a Nigerian number. */
const PhoneBody = z.object({ phone: z.string().max(40), country: z.string().trim().toUpperCase().length(2).optional() });
/** Someone new from a country staff closed to sign-ups. People already registered can always sign in. */
async function assertCanJoin(db: Db, phone: string, country: string) {
  if (!signupOpen(country) && !(await db.one(`SELECT 1 FROM users WHERE phone=$1`, [phone]))) {
    throw new ApiError(403, "signup_closed", `Hourpay isn't taking new sign-ups in ${countryName(country)} right now`);
  }
}

export function authRoutes(app: FastifyInstance, db: Db) {
  authDb = db;
  // Limits: 60 s per phone, 5 attempts per code, and per caller IP + a platform-wide hourly cap (SMS pumping).
  // Cloudflare WAF rate rules sit in front of this in production; these hold even if the edge is bypassed.
  app.post("/v1/auth/otp/request", async (req) => {
    const { phone: raw, country: chosen, channel } = PhoneBody.extend({ channel: codeChannel }).parse(req.body);
    const { phone, country } = readPhone(raw, chosen);
    await assertCanJoin(db, phone, country);
    const prev = await db.one(`SELECT sent_at FROM otps WHERE phone=$1 AND sent_at > now() - interval '60 seconds'`, [phone]);
    if (prev) throw new ApiError(429, "otp_cooldown", "Please wait a minute before requesting another code");
    const lim = config.otpLimits;
    const use = await db.one<{ ip10: number; ipday: number; hour: number; country: number }>(
      `SELECT count(*) FILTER (WHERE ip=$1 AND sent_at > now() - interval '10 minutes')::int AS ip10,
              count(*) FILTER (WHERE ip=$1)::int AS ipday,
              count(*) FILTER (WHERE sent_at > now() - interval '1 hour')::int AS hour,
              count(*) FILTER (WHERE country=$2 AND sent_at > now() - interval '1 hour')::int AS country
         FROM otp_sends WHERE sent_at > now() - interval '1 day'`, [req.ip, country]);
    const perCountry = codesPerHour(country);
    if (perCountry !== null && use!.country >= perCountry) {
      req.log.error({ country, hour: use!.country }, "otp country hourly cap reached");
      throw new ApiError(503, "otp_busy", "Sign-in codes are busy right now. Please try again in a few minutes");
    }
    if (use!.hour >= lim.globalHour) {
      req.log.error({ hour: use!.hour }, "otp global hourly cap reached");
      throw new ApiError(503, "otp_busy", "Sign-in codes are busy right now. Please try again in a few minutes");
    }
    if (use!.ip10 >= lim.perIp10Min || use!.ipday >= lim.perIpDay) {
      req.log.warn({ ip: req.ip }, "otp per-ip limit");
      throw new ApiError(429, "otp_ip_limit", "Too many codes requested from this network. Please try again later");
    }
    await db.query(`INSERT INTO otp_sends (ip, country) VALUES ($1,$2)`, [req.ip, country]);
    const code = randomDigits(6);
    await db.query(
      `INSERT INTO otps (phone, code_hash, expires_at, attempts, sent_at) VALUES ($1,$2, now() + interval '5 minutes', 0, now())
       ON CONFLICT (phone) DO UPDATE SET code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at, attempts=0, sent_at=now()`,
      [phone, codeHash("login", { phone }, code)],
    );
    const sentBy = await sendCode(db, { kind: "login", phone, code, channel });
    if (!sentBy && !config.otpDevEcho) {
      await db.query(`DELETE FROM otps WHERE phone=$1`, [phone]); // nothing arrived, so no one-minute wait
      throw codeNotSent();
    }
    return { phone, channel: sentBy ?? channel, expiresInSec: 300, ...(config.otpDevEcho ? { devCode: code } : {}) };
  });

  app.post("/v1/auth/otp/verify", async (req) => {
    const body = PhoneBody.extend({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    const { phone, country } = readPhone(body.phone, body.country);
    const deviceId = deviceIdOf(req);
    const otp = await db.one(`SELECT * FROM otps WHERE phone=$1`, [phone]);
    if (!otp || new Date(otp.expires_at) < new Date()) throw new ApiError(400, "otp_expired", "That code has expired. Request a new one");
    if (otp.attempts >= 5) throw new ApiError(429, "otp_locked", "Too many wrong attempts. Request a new code");
    if (otp.code_hash !== codeHash("login", { phone }, body.code)) {
      await db.query(`UPDATE otps SET attempts = attempts + 1 WHERE phone=$1`, [phone]);
      throw new ApiError(400, "otp_invalid", "That code is not correct");
    }
    await db.query(`DELETE FROM otps WHERE phone=$1`, [phone]);
    await assertCanJoin(db, phone, country);
    const role = config.adminPhones.includes(phone) ? "admin" : "user";
    const user = await db.one<{ id: string; role: string; status: string }>(
      `INSERT INTO users (phone, role, country, shield_kobo) VALUES ($1,$2,$3,$4)
       ON CONFLICT (phone) DO UPDATE SET role = CASE WHEN $2='admin' THEN 'admin' ELSE users.role END
       RETURNING id, role, status`,
      [phone, role, country, amountsFor(country).defaultShieldKobo],
    );
    if (user!.status === "suspended") throw new ApiError(403, "account_suspended", "This account is suspended. Contact Hourpay support on WhatsApp");
    const dev = await db.one(
      `INSERT INTO devices (id, user_id) VALUES ($1,$2)
       ON CONFLICT (user_id, id) DO UPDATE SET last_seen = now() RETURNING (xmax = 0) AS inserted`,
      [deviceId, user!.id],
    );
    const tokens = await issueTokens(db, user!.id, user!.role, phone, deviceId);
    return { ...tokens, userId: user!.id, newDevice: Boolean(dev?.inserted) };
  });

  // Rotating refresh tokens; reuse of an old token revokes the whole family (stolen-token defence).
  app.post("/v1/auth/refresh", async (req) => {
    const { refreshToken } = z.object({ refreshToken: z.string() }).parse(req.body);
    const deviceId = deviceIdOf(req);
    const r = await db.tx(async (q) => {
      const t = await q.one(`SELECT * FROM refresh_tokens WHERE token_hash=$1 FOR UPDATE`, [sha256(refreshToken)]);
      if (!t || t.revoked || new Date(t.expires_at) < new Date() || t.device_id !== deviceId) {
        throw new ApiError(401, "unauthenticated", "Please log in again");
      }
      // Reuse of an already-rotated token means it was copied: report it and revoke AFTER this transaction,
      // because throwing in here would roll the revocation back.
      if (t.used_at) return { reusedFamily: t.family as string };
      await q.query(`UPDATE refresh_tokens SET used_at = now() WHERE token_hash=$1`, [t.token_hash]);
      const u = await q.one(`SELECT id, role, phone, status FROM users WHERE id=$1`, [t.user_id]);
      if (u.status === "suspended") throw new ApiError(403, "account_suspended", "This account is suspended. Contact Hourpay support on WhatsApp");
      return { tokens: await issueTokens({ ...db, query: q.query, one: q.one } as Db, u.id, u.role, u.phone, deviceId, t.family) };
    });
    if ("reusedFamily" in r) {
      await db.query(`UPDATE refresh_tokens SET revoked = true WHERE family=$1`, [r.reusedFamily]);
      throw new ApiError(401, "token_reuse", "Session ended for your security. Please log in again");
    }
    return r.tokens;
  });

  app.post("/v1/auth/logout", { preHandler: requireUser }, async (req) => {
    await db.query(`UPDATE refresh_tokens SET revoked = true WHERE user_id=$1 AND device_id=$2`, [req.user!.id, req.user!.deviceId]);
    return { ok: true };
  });
}
