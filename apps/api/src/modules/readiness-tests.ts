import Anthropic from "@anthropic-ai/sdk";
import { createECDH } from "node:crypto";
import { config } from "../config.js";
import { storageOn } from "../lib/storage.js";
import { smsProviders } from "./messaging.js";

/**
 * Does each service accept its key? A setting can be filled in and still be wrong or expired, so Launch readiness asks
 * each provider with a call that changes nothing and costs nothing. Messages are our own words: a provider's reply can
 * repeat part of a key. A provider that can't be reached is "unknown", not broken.
 */
export type Result = { state: "ok" | "bad" | "unknown"; say?: string };

let testFetch: typeof fetch = (...a) => fetch(...a);
/** Tests only: replace the network call. */
export function setReadinessFetch(f: typeof fetch | null) { testFetch = f ?? ((...a) => fetch(...a)); cache = null; }

const TIMEOUT = 8_000;
const unknown = (who: string): Result => ({ state: "unknown", say: `${who} didn't answer, so the key couldn't be tested just now.` });
/** Ask with a key: refused (400-404) is "bad", an outage or a rate limit is "unknown". */
async function ask(who: string, refused: string, url: string, init: RequestInit = {}, read?: (body: any, status: number) => Result | null): Promise<Result> {
  try {
    const r = await testFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
    const said = read?.(await r.json().catch(() => null), r.status);
    if (said) return said;
    if (r.ok) return { state: "ok" };
    return r.status >= 400 && r.status <= 404 ? { state: "bad", say: refused } : unknown(who);
  } catch { return unknown(who); }
}
const testMode = (who: string): Result => ({ state: "ok", say: `Using ${who} test keys: switch to live keys before launch.` });
const empty = (n: unknown) => n !== undefined && n !== null && n !== "" && Number(n) <= 0;

/** Several providers for one job: it works if any does, and says which don't. */
function any(rs: Result[]): Result {
  const say = rs.map((r) => r.say).filter(Boolean).join(" ") || undefined;
  const state = rs.some((r) => r.state === "ok") ? "ok" : rs.some((r) => r.state === "unknown") ? "unknown" : "bad";
  return { state, say };
}

const africasTalking = (what: string, user: string, key: string) =>
  ask("Africa's Talking", `Africa's Talking refused the ${what} key. Copy it and the username again from its dashboard.`,
    `https://api.${user === "sandbox" ? "sandbox." : ""}africastalking.com/version1/user?username=${encodeURIComponent(user)}`, { headers: { apiKey: key, Accept: "application/json" } });

function sms(): Promise<Result> {
  const e = process.env;
  return Promise.all(smsProviders().map((p) => p === "termii"
    ? ask("Termii", "Termii refused the key. Copy it and the base URL again from the Termii dashboard.",
      `${e.TERMII_BASE_URL!.replace(/\/+$/, "")}/api/get-balance?api_key=${encodeURIComponent(e.TERMII_API_KEY!)}`, {},
      (b, s) => (s === 200 && empty(b?.balance) ? { state: "bad", say: "The Termii wallet is empty, so no codes can be sent. Top it up." } : null))
    : africasTalking("SMS", e.AT_USERNAME ?? e.VOICE_USERNAME ?? "", e.AT_SMS_API_KEY ?? e.VOICE_PROVIDER_KEY ?? ""))).then(any);
}
const dojah = () => ask("Dojah", "Dojah refused the secret key. Copy the App ID and secret key again from the Dojah dashboard.",
  `${config.kyc.dojahBaseUrl.replace(/\/+$/, "")}/api/v1/balance`, { headers: { AppId: config.kyc.dojahAppId, Authorization: config.kyc.dojahSecret, Accept: "application/json" } },
  (b, s) => (s !== 200 ? null : /sandbox/.test(config.kyc.dojahBaseUrl) ? testMode("Dojah")
    : empty(b?.entity?.wallet_balance) ? { state: "bad", say: "The Dojah wallet is empty, so checks are paused. Top it up." } : null));
const paystack = () => ask("Paystack", "Paystack refused the secret key. Copy it again from the Paystack dashboard.", "https://api.paystack.co/balance",
  { headers: { Authorization: `Bearer ${config.payments.paystackSecret}` } }, (_b, s) => (s === 200 && config.payments.paystackSecret.startsWith("sk_test_") ? testMode("Paystack") : null));
const flutterwave = () => ask("Flutterwave", "Flutterwave refused the secret key. Copy it again from the Flutterwave dashboard.", "https://api.flutterwave.com/v3/balances/NGN",
  { headers: { Authorization: `Bearer ${config.payments.flutterwaveSecret}` } }, (_b, s) => (s === 200 && /_TEST/.test(config.payments.flutterwaveSecret) ? testMode("Flutterwave") : null));

async function claude(): Promise<Result> {
  try {
    await new Anthropic({ maxRetries: 0, timeout: TIMEOUT, fetch: testFetch }).models.retrieve(config.ai.model);
    return { state: "ok" };
  } catch (e) {
    const s = (e as { status?: number }).status;
    return s && s >= 400 && s <= 404 ? { state: "bad", say: "Anthropic refused the key. Make a new one at console.anthropic.com." } : unknown("Anthropic");
  }
}
/** The two push keys must be a pair: with a mismatch every notification is refused. */
function push(): Result {
  try {
    const c = createECDH("prime256v1");
    c.setPrivateKey(Buffer.from(process.env.VAPID_PRIVATE_KEY!, "base64url"));
    if (c.getPublicKey("base64url") === process.env.VAPID_PUBLIC_KEY!.replace(/=+$/, "")) return { state: "ok" };
  } catch { /* not a key */ }
  return { state: "bad", say: "The two push keys don't belong together. Make a new pair (command in .env.example)." };
}

function run(): Record<string, () => Promise<Result> | Result> {
  const e = process.env, pay = config.payments, wa = config.whatsapp, social = config.social;
  // One question to Paystack and one to Dojah, though each is behind two items.
  let ps: Promise<Result> | undefined, dj: Promise<Result> | undefined;
  const askPaystack = () => (ps ??= paystack()), askDojah = () => (dj ??= dojah());
  return {
    ...(storageOn() && { files: () => ask("Supabase", "Supabase refused the secret key. Copy it again from Project settings → API keys.", `${config.storage.url.replace(/\/+$/, "")}/storage/v1/bucket`,
      { headers: { apikey: config.storage.key, ...(config.storage.key.startsWith("sb_") ? {} : { authorization: `Bearer ${config.storage.key}` }) } }) }),
    sms,
    ...(config.kyc.provider === "dojah" && { identity: askDojah }),
    ...(config.liveness.provider === "dojah" && { face: askDojah }),
    payments: () => Promise.all([...(pay.paystackSecret ? [askPaystack()] : []), ...(pay.flutterwaveSecret ? [flutterwave()] : [])]).then(any),
    ...(pay.paystackSecret && { payin: askPaystack }),
    whatsapp: () => ask("Meta", "Meta refused the WhatsApp token: it's wrong or has expired. Make a permanent one (a system user token) in Meta Business settings.",
      `https://graph.facebook.com/${wa.graphVersion}/${encodeURIComponent(wa.phoneNumberId)}?fields=id`, { headers: { Authorization: `Bearer ${wa.token}` } }),
    push,
    ai: claude,
    email: () => ask("Resend", "Resend refused the key. Make a new one in the Resend dashboard.", "https://api.resend.com/domains", { headers: { Authorization: `Bearer ${e.RESEND_API_KEY}` } },
      (b) => (b?.name === "restricted_api_key" ? { state: "ok" } : null)), // a key that may only send, which is all we need
    voice: () => africasTalking("voice", e.VOICE_USERNAME!, e.VOICE_PROVIDER_KEY!),
    // A made-up code: Canva answers "invalid_client" for a wrong key and refuses only the code for a right one.
    canva: () => ask("Canva", "Canva refused the client secret. Make a new one in the Canva Developer Portal.", "https://api.canva.com/rest/v1/oauth/token", {
      method: "POST", headers: { authorization: `Basic ${Buffer.from(`${social.canvaClientId}:${social.canvaClientSecret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: "readiness-test", code_verifier: "x".repeat(43), redirect_uri: social.canvaRedirectUrl }).toString(),
    }, (b) => (/invalid_grant/.test(JSON.stringify(b)) ? { state: "ok" } : null)),
  };
}

let cache: { at: number; results: Promise<Record<string, Result>> } | null = null;
/** Test the services that are set up. Answers are kept for 10 minutes unless `fresh`. */
export function testServices(set: string[], fresh = false): Promise<Record<string, Result>> {
  if (!cache || Date.now() - cache.at > (fresh ? 5_000 : 600_000)) {
    const tests = run();
    cache = { at: Date.now(), results: Promise.all(set.filter((k) => tests[k]).map(async (k) => [k, await tests[k]()] as const)).then(Object.fromEntries) };
  }
  return cache.results;
}
