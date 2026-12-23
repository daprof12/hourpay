import { createHmac, createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** Problem+JSON style error carried through Fastify's error handler. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
export const notFound = (what: string) => new ApiError(404, "not_found", `${what} not found`);
export const forbidden = (msg = "You can't do that") => new ApiError(403, "forbidden", msg);
export const conflict = (code: string, msg: string, extra = {}) => new ApiError(409, code, msg, extra);
export const bad = (msg: string, extra = {}) => new ApiError(400, "bad_request", msg, extra);

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const hmacHex = (secret: string, body: string, algo = "sha256") => createHmac(algo, secret).update(body).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const randomDigits = (n: number) => Array.from({ length: n }, () => randomInt(0, 10)).join("");

/** Constant-time string compare (for signatures). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Short human-friendly reference without ambiguous characters. */
export function shortRef(prefix: string): string {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let s = "";
  for (let i = 0; i < 6; i++) s += alphabet[randomInt(0, alphabet.length)];
  return `${prefix}-${s}`;
}

/** Normalise Nigerian phone input to E.164 (+234XXXXXXXXXX). Throws on invalid. */
export function normalizeNgPhone(input: string): string {
  const d = input.replace(/\D/g, "");
  let local: string;
  if (d.startsWith("234") && d.length === 13) local = d.slice(3);
  else if (d.startsWith("0") && d.length === 11) local = d.slice(1);
  else if (d.length === 10) local = d;
  else throw bad("Enter a valid Nigerian phone number, e.g. 0803 123 4567");
  if (!/^[789][01]\d{8}$/.test(local)) throw bad("Enter a valid Nigerian mobile number");
  return `+234${local}`;
}

/** Great-circle distance in metres. */
export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Basis-point percentage of a kobo amount, rounded half-up to the kobo. */
/** A Nigerian or Ghanaian mobile number in text people write (jobs, gigs, reviews). */
export const PHONE_TEXT = /(?:\+?234[\s-]?|0)[789][01](?:[\s-]?\d){8}|(?:\+?233[\s-]?|0)[25]\d(?:[\s-]?\d){7}(?!\d)/g;
export const hasPhone = (text: string) => text.search(PHONE_TEXT) >= 0;

export const bps = (kobo: number, basisPoints: number) => Math.round((kobo * basisPoints) / 10_000);

/** Rotating 6-digit code (TOTP-style, 30 s steps) for the hirer's on-site QR. */
export function rotatingCode(secret: string, at = Date.now(), stepOffset = 0): string {
  const step = Math.floor(at / 30_000) + stepOffset;
  const h = createHmac("sha1", secret).update(String(step)).digest();
  const off = h[h.length - 1] & 0xf;
  const n = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 1_000_000).padStart(6, "0");
}
export function verifyRotatingCode(secret: string, code: string, at = Date.now()): boolean {
  return [-1, 0, 1].some((o) => safeEqual(rotatingCode(secret, at, o), code));
}
