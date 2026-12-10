import { config } from "../../config.js";
import { ApiError, hmacHex, randomToken, safeEqual } from "../../lib/util.js";

/**
 * Liveness vendor adapter.
 *
 * OPay runs its own in-house Face ID, which is not sold to third parties, so Hourpay reproduces the same
 * pattern ("Large Transaction Shield": a fresh face check before large money-out) on a swappable vendor.
 * Shortlist for the bake-off (docs/13 §2): FaceTec, Smile ID, Dojah, Prembly/IdentityPass, Youverify.
 *
 * Contract every vendor must meet:
 *  1. startSession(): server creates a vendor session bound to our single-use `nonce`.
 *  2. The app captures with the vendor's native/web SDK (no gallery uploads).
 *  3. The vendor calls OUR callback server-to-server; we verify the signature. The client never reports "pass".
 */
export interface ProviderResult {
  nonce: string;
  providerRef: string;
  isLive: boolean;
  matchScore: number; // 0..1 vs the NIN-anchored reference
  injectionDetected: boolean;
}

export interface LivenessProvider {
  name: string;
  startSession(input: { nonce: string; userId: string; mode: "passive" | "active"; referenceRef: string | null }): Promise<{
    sessionToken: string;
    sdk: Record<string, unknown>;
  }>;
  /** Verify an incoming vendor callback and normalise it. Throws on bad signature. */
  parseCallback(headers: Record<string, unknown>, rawBody: string): ProviderResult;
}

/** Signature scheme used for our callback endpoint (vendors that sign differently get their own parseCallback). */
export function signCallback(rawBody: string, ts = Math.floor(Date.now() / 1000)): Record<string, string> {
  return { "x-liveness-timestamp": String(ts), "x-liveness-signature": hmacHex(config.liveness.callbackSecret, `${ts}.${rawBody}`) };
}
function verifyCallbackSignature(headers: Record<string, unknown>, rawBody: string) {
  const ts = Number(headers["x-liveness-timestamp"]);
  const sig = String(headers["x-liveness-signature"] ?? "");
  if (!ts || Math.abs(Date.now() / 1000 - ts) > 300) throw new ApiError(401, "bad_signature", "Stale or missing timestamp");
  if (!safeEqual(sig, hmacHex(config.liveness.callbackSecret, `${ts}.${rawBody}`))) {
    throw new ApiError(401, "bad_signature", "Invalid liveness callback signature");
  }
}

/**
 * Development provider. The app sends a real camera frame to /v1/liveness/mock/capture; this "vendor"
 * applies simple checks and then delivers a *signed callback* through the same path a real vendor uses.
 * It does NOT detect spoofs; never enable it in production.
 */
export class MockProvider implements LivenessProvider {
  name = "mock";
  async startSession({ nonce }: { nonce: string }) {
    return { sessionToken: `mock_${nonce}_${randomToken(8)}`, sdk: { type: "mock-camera", captureUrl: "/v1/liveness/mock/capture" } };
  }
  /** Simulated vendor decision for a captured frame. */
  decide(nonce: string, imageBase64: string, hints: { forceFail?: boolean }): ProviderResult {
    const bytes = Buffer.from(imageBase64.replace(/^data:image\/\w+;base64,/, ""), "base64").length;
    const isLive = !hints.forceFail && bytes > 2_000; // a real frame, not an empty canvas
    return { nonce, providerRef: `mock_${randomToken(6)}`, isLive, matchScore: isLive ? 0.96 : 0.2, injectionDetected: false };
  }
  parseCallback(headers: Record<string, unknown>, rawBody: string): ProviderResult {
    verifyCallbackSignature(headers, rawBody);
    const b = JSON.parse(rawBody);
    return { nonce: b.nonce, providerRef: b.providerRef, isLive: !!b.isLive, matchScore: Number(b.matchScore), injectionDetected: !!b.injectionDetected };
  }
}

/**
 * Production vendor placeholder. Fill in after the vendor bake-off, following that vendor's API docs:
 * create the session in startSession() and map its signed webhook in parseCallback().
 */
export class VendorProvider implements LivenessProvider {
  name = process.env.LIVENESS_VENDOR_NAME ?? "vendor";
  async startSession(): Promise<never> {
    throw new ApiError(503, "liveness_unconfigured", "Face check provider is not configured yet");
  }
  parseCallback(headers: Record<string, unknown>, rawBody: string): ProviderResult {
    verifyCallbackSignature(headers, rawBody);
    const b = JSON.parse(rawBody);
    return { nonce: b.nonce, providerRef: b.providerRef, isLive: !!b.isLive, matchScore: Number(b.matchScore), injectionDetected: !!b.injectionDetected };
  }
}

export function makeProvider(): LivenessProvider {
  if (config.liveness.provider === "mock") {
    if (config.isProd) throw new Error("Mock liveness provider must not run in production");
    return new MockProvider();
  }
  return new VendorProvider();
}
