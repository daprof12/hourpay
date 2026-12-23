import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { config } from "../config.js";
import { ApiError, bad } from "../lib/util.js";

/**
 * Identity provider: national ID lookup (onboarding, Level 1) and matching a selfie against the photo on that ID (face
 * checks). Nigeria: the NIN. Ghana: the Ghana Card (GHA-123456789-0); Dojah has the same two checks for both.
 *
 *  - dojah  https://docs.dojah.io  (KYC → NIN lookup, NIN with selfie). Headers: AppId + Authorization (the secret key,
 *           raw, no "Bearer"). Live https://api.dojah.io, sandbox https://sandbox.dojah.io (test NIN 70123456789).
 *  - mock   dev and tests: any 11-digit NIN except 00000000000; the name typed is taken as the NIN name.
 *
 * The NIN itself is kept only encrypted (AES-256-GCM with KYC_ENCRYPTION_KEY) so a later face check can be matched
 * against the NIN photo. The API never returns it; staff see the last 4 digits.
 */
export interface NinRecord { firstName: string; middleName: string | null; lastName: string; dateOfBirth: string | null; fullName: string }

let idFetch: typeof fetch = (...a) => fetch(...a);
/** Tests only: replace the network call. */
export function setIdentityFetch(f: typeof fetch | null) { idFetch = f ?? ((...a) => fetch(...a)); }

export const identityProvider = () => config.kyc.provider;

/** What to call the ID in messages: from the number itself, which is all a later face check has. */
const isGhanaCard = (id: string) => id.startsWith("GHA-");
const nameOf = (id: string) => (isGhanaCard(id) ? "Ghana Card" : "NIN");
const notFoundMsg = (id: string) => (isGhanaCard(id) ? "We couldn't find that Ghana Card. Check the number on the front of your card" : "We couldn't find that NIN. Check the number on your slip or card");

async function dojah(id: string, path: string, init: RequestInit = {}): Promise<any> {
  const k = config.kyc;
  let res: Response;
  try {
    res = await idFetch(`${k.dojahBaseUrl.replace(/\/+$/, "")}${path}`, {
      ...init,
      headers: { AppId: k.dojahAppId, Authorization: k.dojahSecret, Accept: "application/json", "Content-Type": "application/json", ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new ApiError(503, "kyc_unavailable", `We couldn't reach the ${nameOf(id)} service. Try again in a minute`);
  }
  const body = await res.json().catch(() => null);
  if (res.status === 404) throw bad(notFoundMsg(id));
  if (res.status === 402) {
    console.error("[identity] Dojah wallet is out of credit");
    throw new ApiError(503, "kyc_unavailable", `${nameOf(id)} checks are paused for a moment. Try again later`);
  }
  if (!res.ok) {
    console.error(`[identity] dojah ${path.split("?")[0]} ${res.status}: ${JSON.stringify(body)?.slice(0, 200)}`);
    throw new ApiError(res.status === 400 ? 400 : 503, "kyc_unavailable", res.status === 400 ? `That ${nameOf(id)} wasn't accepted. Check it and try again` : `The ${nameOf(id)} service didn't respond. Try again in a minute`);
  }
  return body;
}

/** The ID number as we store and send it, or a friendly error. Ghana Cards may be typed without the dashes or "GHA". */
export function readIdNumber(country: string, input: string): string {
  if (country !== "GH") {
    if (!/^\d{11}$/.test(input.trim())) throw bad("NIN must be 11 digits");
    return input.trim();
  }
  const m = input.toUpperCase().replace(/[\s-]/g, "").match(/^(?:GHA)?(\d{9})(\d)$/);
  if (!m) throw bad("Enter your Ghana Card number as it is on the card, e.g. GHA-123456789-0");
  return `GHA-${m[1]}-${m[2]}`;
}

/** Look an ID number up. Throws a friendly error if it doesn't exist. */
export async function lookupNin(nin: string, typedName: string): Promise<NinRecord> {
  if (identityProvider() === "mock") {
    if (config.isProd) throw new ApiError(503, "kyc_unconfigured", "ID check provider not configured");
    if (/^(GHA-)?0+(-0)?$/.test(nin)) throw bad(notFoundMsg(nin));
    const parts = typedName.trim().split(/\s+/);
    return { firstName: parts[0], middleName: parts.length > 2 ? parts.slice(1, -1).join(" ") : null, lastName: parts[parts.length - 1], dateOfBirth: null, fullName: typedName.trim() };
  }
  const r = await dojah(nin, isGhanaCard(nin) ? `/api/v1/gh/kyc/card?id=${encodeURIComponent(nin)}` : `/api/v1/kyc/nin?nin=${encodeURIComponent(nin)}`);
  const e = r?.entity ?? {};
  const firstName = String(e.first_name ?? e.firstname ?? "").trim();
  const lastName = String(e.last_name ?? e.surname ?? "").trim();
  if (!firstName && !lastName) throw bad(notFoundMsg(nin));
  const middleName = (e.middle_name ?? e.middlename ?? "").trim() || null;
  return { firstName, middleName, lastName, dateOfBirth: e.date_of_birth ?? e.birthdate ?? null, fullName: titleCase([firstName, middleName, lastName].filter(Boolean).join(" ")) };
}

/**
 * Match a camera frame against the NIN photo. Returns a 0..1 score.
 * Note: this is a face MATCH, not liveness: it can't tell a live face from a photo of one. Spoof detection needs the
 * provider's capture widget/SDK (see docs/13 §2); until then the app only accepts frames from the camera.
 */
export async function matchSelfie(nin: string, imageDataUrl: string): Promise<{ score: number; match: boolean; ref: string }> {
  const selfie = imageDataUrl.replace(/^data:image\/\w+;base64,/, "");
  const threshold = Math.round(config.liveness.matchThreshold * 100);
  // Ghana's call takes no threshold, so its own yes/no isn't at our bar: the score is what counts there.
  const gh = isGhanaCard(nin);
  const r = gh ? await dojah(nin, "/api/v1/gh/kyc/card/facial", { method: "POST", body: JSON.stringify({ id: nin, selfie_image: selfie }) })
    : await dojah(nin, "/api/v1/kyc/nin/verify", { method: "POST", body: JSON.stringify({ nin, selfie_image: selfie, threshold }) });
  const sv = r?.entity?.selfie_verification ?? {};
  const confidence = Number(sv.confidence_value ?? 0);
  return { score: Math.max(0, Math.min(1, confidence / 100)), match: gh ? !!sv.match && confidence >= threshold : !!sv.match, ref: `dojah_${r?.entity?.reference_id ?? randomBytes(4).toString("hex")}` };
}

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

// ------------------------------------------------------------------------------------------------ NIN at rest
const key = () => createHash("sha256").update(config.kyc.encryptionKey).digest();
/** Same NIN, same fingerprint; can't be turned back into the NIN without the key. */
export const ninFingerprint = (nin: string) => createHmac("sha256", key()).update(`nin:${nin}`).digest("hex");
export function sealNin(nin: string): string {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(nin, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}
export function openNin(sealed: string): string {
  const b = Buffer.from(sealed.slice(3), "base64");
  const d = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}
