import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { config } from "../config.js";
import { ApiError, bad } from "../lib/util.js";

/**
 * Identity provider: NIN lookup (onboarding, Level 1) and matching a selfie against the NIN photo (face checks).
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

async function dojah(path: string, init: RequestInit = {}): Promise<any> {
  const k = config.kyc;
  let res: Response;
  try {
    res = await idFetch(`${k.dojahBaseUrl.replace(/\/+$/, "")}${path}`, {
      ...init,
      headers: { AppId: k.dojahAppId, Authorization: k.dojahSecret, Accept: "application/json", "Content-Type": "application/json", ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new ApiError(503, "kyc_unavailable", "We couldn't reach the NIN service. Try again in a minute");
  }
  const body = await res.json().catch(() => null);
  if (res.status === 404) throw bad("We couldn't find that NIN. Check the number on your slip or card");
  if (res.status === 402) {
    console.error("[identity] Dojah wallet is out of credit");
    throw new ApiError(503, "kyc_unavailable", "NIN checks are paused for a moment. Try again later");
  }
  if (!res.ok) {
    console.error(`[identity] dojah ${path.split("?")[0]} ${res.status}: ${JSON.stringify(body)?.slice(0, 200)}`);
    throw new ApiError(res.status === 400 ? 400 : 503, "kyc_unavailable", res.status === 400 ? "That NIN wasn't accepted. Check it and try again" : "The NIN service didn't respond. Try again in a minute");
  }
  return body;
}

/** Look a NIN up. Throws a friendly error if it doesn't exist. */
export async function lookupNin(nin: string, typedName: string): Promise<NinRecord> {
  if (identityProvider() === "mock") {
    if (config.isProd) throw new ApiError(503, "kyc_unconfigured", "NIN verification provider not configured");
    if (nin === "00000000000") throw bad("We couldn't find that NIN. Check the number on your slip or card");
    const parts = typedName.trim().split(/\s+/);
    return { firstName: parts[0], middleName: parts.length > 2 ? parts.slice(1, -1).join(" ") : null, lastName: parts[parts.length - 1], dateOfBirth: null, fullName: typedName.trim() };
  }
  const r = await dojah(`/api/v1/kyc/nin?nin=${encodeURIComponent(nin)}`);
  const e = r?.entity ?? {};
  const firstName = String(e.first_name ?? e.firstname ?? "").trim();
  const lastName = String(e.last_name ?? e.surname ?? "").trim();
  if (!firstName && !lastName) throw bad("We couldn't find that NIN. Check the number on your slip or card");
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
  const r = await dojah("/api/v1/kyc/nin/verify", { method: "POST", body: JSON.stringify({ nin, selfie_image: selfie, threshold }) });
  const sv = r?.entity?.selfie_verification ?? {};
  const confidence = Number(sv.confidence_value ?? 0);
  return { score: Math.max(0, Math.min(1, confidence / 100)), match: !!sv.match, ref: `dojah_${r?.entity?.reference_id ?? randomBytes(4).toString("hex")}` };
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
