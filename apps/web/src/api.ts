// API client: device id, token refresh, and automatic face-check step-up on HTTP 428.

export interface Problem {
  code: string;
  title: string;
  status: number;
  [k: string]: unknown;
}
export class ApiError extends Error {
  constructor(public problem: Problem) {
    super(problem.title);
  }
}

function deviceId(): string {
  let d = localStorage.getItem("hp.device");
  if (!d) {
    d = "web-" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
    localStorage.setItem("hp.device", d);
  }
  return d;
}

type Tokens = { accessToken: string; refreshToken: string };
const loadTokens = (): Tokens | null => JSON.parse(localStorage.getItem("hp.tokens") ?? "null");
export const saveTokens = (t: Tokens | null) => (t ? localStorage.setItem("hp.tokens", JSON.stringify(t)) : localStorage.removeItem("hp.tokens"));
export const isLoggedIn = () => !!loadTokens();

/** Registered by <LivenessHost/>: runs a face check for an action; resolves true when passed. */
let faceCheckHandler: ((action: string, reason: string) => Promise<boolean>) | null = null;
export const setFaceCheckHandler = (h: typeof faceCheckHandler) => (faceCheckHandler = h);
/** Start a face check explicitly (e.g. onboarding) rather than in response to a 428. */
export const runFaceCheck = (action: string, reason: string) => (faceCheckHandler ? faceCheckHandler(action, reason) : Promise.resolve(false));
/**
 * Registered by <PinHost/>: asks for the transaction PIN (or has the person set one first).
 * Resolves to what to send (the PIN, or a one-time token from a fingerprint/face check), or null if they cancelled.
 * biometric: this device has fingerprint/face unlock turned on, so offer it.
 */
export type PinAsk = { mode: "enter" | "setup"; message?: string; biometric?: boolean };
export type PinProof = { pin: string } | { token: string };
let pinHandler: ((ask: PinAsk) => Promise<PinProof | null>) | null = null;
export const setPinHandler = (h: typeof pinHandler) => (pinHandler = h);
let onLoggedOut: () => void = () => {};
export const setOnLoggedOut = (f: () => void) => (onLoggedOut = f);

async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const t = loadTokens();
  return fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Device-Id": deviceId(),
      ...(t ? { Authorization: `Bearer ${t.accessToken}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/**
 * Single-flight refresh: when several requests hit 401 together they must share ONE refresh call.
 * Sending the same refresh token twice looks like token theft to the server, which revokes the session.
 */
let refreshing: Promise<boolean> | null = null;
function refresh(): Promise<boolean> {
  refreshing ??= doRefresh().finally(() => setTimeout(() => (refreshing = null), 0));
  return refreshing;
}

async function doRefresh(): Promise<boolean> {
  const t = loadTokens();
  if (!t) return false;
  const r = await raw("POST", "/v1/auth/refresh", { refreshToken: t.refreshToken });
  if (!r.ok) {
    saveTokens(null);
    onLoggedOut();
    return false;
  }
  const n = await r.json();
  saveTokens({ accessToken: n.accessToken, refreshToken: n.refreshToken });
  return true;
}

/** A binary answer (an image preview): same sign-in as api(), errors as ApiError. */
export async function apiBlob(method: string, path: string, body?: unknown): Promise<Blob> {
  let res = await raw(method, path, body);
  if (res.status === 401 && (await refresh())) res = await raw(method, path, body);
  if (!res.ok) throw new ApiError(await res.json().catch(() => ({ title: "That didn't work", status: res.status })));
  return res.blob();
}

// Admin's country filter (the picker in the console's top bar): added to every admin read, so each list and count follows it.
let adminCountry = sessionStorage.getItem("hp.adminCountry") ?? "";
export const getAdminCountry = () => adminCountry;
export function setAdminCountry(code: string) { adminCountry = code; sessionStorage.setItem("hp.adminCountry", code); }

export async function api<T = any>(method: string, path: string, body?: unknown, opts: { idempotent?: boolean } = {}): Promise<T> {
  // Minimum pay, places and test fees differ by country: ask for this person's own.
  if (method === "GET" && BY_COUNTRY.has(path) && moneyCountry() !== "NG") path += `?country=${moneyCountry()}`;
  if (adminCountry && method === "GET" && path.startsWith("/v1/admin/")) path += `${path.includes("?") ? "&" : "?"}country=${adminCountry}`;
  // One key per logical action, reused across the face-check retry so money never moves twice.
  const headers: Record<string, string> = opts.idempotent ? { "Idempotency-Key": crypto.randomUUID() } : {};
  // Up to a face check plus a few PIN tries; the server locks after 5 wrong PINs anyway.
  let bio = false;
  for (let attempt = 0; attempt < 8; attempt++) {
    let res = await raw(method, path, body, headers);
    if (res.status === 401 && path !== "/v1/auth/otp/verify" && (await refresh())) res = await raw(method, path, body, headers);
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (res.ok) return data as T;
    if (res.status === 403 && data?.code === "account_suspended") {
      // Signed out everywhere; the login screen explains and shows the support WhatsApp number.
      sessionStorage.setItem("hp.suspended", "1");
      if (loadTokens()) {
        saveTokens(null);
        onLoggedOut();
      }
    }
    if (res.status === 428 && data?.code === "liveness_required" && faceCheckHandler) {
      const passed = await faceCheckHandler(String(data.action), String(data.reason ?? data.title));
      if (passed) continue;
      throw new ApiError({ ...data, title: "Face check cancelled" });
    }
    // Transaction PIN step-up: ask, then retry with the same Idempotency-Key. A wrong PIN asks again with the server's message.
    if (res.status === 428 && data?.code === "pin_required") bio = Boolean(data.biometric);
    const sentProof = Boolean(headers["X-Transaction-Pin"] || headers["X-Transaction-Auth"]);
    const pinAsk: PinAsk | null =
      res.status === 428 && data?.code === "pin_setup_required" ? { mode: "setup", message: data.title }
      : res.status === 428 && data?.code === "pin_required" ? { mode: "enter", biometric: bio }
      : res.status === 403 && (data?.code === "pin_invalid" || data?.code === "biometric_expired") && sentProof ? { mode: "enter", message: data.title, biometric: bio }
      : null;
    if (pinAsk && pinHandler) {
      const proof = await pinHandler(pinAsk);
      if (!proof) throw new ApiError({ ...data, code: "pin_cancelled", title: "Cancelled. Nothing was paid" });
      delete headers["X-Transaction-Pin"];
      delete headers["X-Transaction-Auth"];
      if ("pin" in proof) headers["X-Transaction-Pin"] = proof.pin;
      else headers["X-Transaction-Auth"] = proof.token;
      continue;
    }
    throw new ApiError(data ?? { code: "network", title: "Network error. Check your connection", status: res.status });
  }
  throw new ApiError({ code: "liveness_loop", title: "Please try again", status: 428 });
}

// ---------------------------------------------------------------- money, by country
// Amounts are always whole numbers of the smallest unit of that country's currency (kobo, pesewas), in fields called *Kobo.
const BY_COUNTRY = new Set(["/v1/categories", "/v1/locations", "/v1/vetting/catalog", "/v1/impact"]);
const SYMBOL: Record<string, string> = { NG: "₦", GH: "GH₵" };
let homeCountry = "NG";
/** Set when the signed-in person loads: prices are in their country's money unless a screen says otherwise. */
export function setHomeCountry(code: string) { homeCountry = code; }
/** Whose money to show by default: the person's own country; in Admin, the one chosen in the top bar (else Nigeria). */
export const moneyCountry = () => (location.pathname.startsWith("/admin") ? adminCountry || "NG" : homeCountry);
export const symbolOf = (country?: string | null) => SYMBOL[country || moneyCountry()] ?? "₦";
/** What a country calls its largest areas, and a neighbourhood people there know, for labels and examples. */
export const regionWord = () => (moneyCountry() === "GH" ? "region" : "state");
export const RegionWord = () => (moneyCountry() === "GH" ? "Region" : "State");
export const areaExample = () => (moneyCountry() === "GH" ? "e.g. East Legon" : "e.g. Lekki Phase 1");
export const currencyWord = (country?: string | null) => ((country || moneyCountry()) === "GH" ? "cedis" : "naira");

interface MoneyOpts { perHour?: boolean; country?: string | null }
/** "₦2,500" or "GH₵25.50/h", in the money of `country` (by default the person's own). */
export const naira = (kobo: number, opts: MoneyOpts = {}) =>
  `${symbolOf(opts.country)}${(kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: kobo % 100 ? 2 : 0, maximumFractionDigits: kobo % 100 ? 2 : 0 })}${opts.perHour ? "/h" : ""}`;
/** naira() fixed to one country, for a screen about a job, gig or person that may be elsewhere. */
export const moneyIn = (country?: string | null) => (kobo: number, opts: MoneyOpts = {}) => naira(kobo, { country, ...opts });

/** Sensible steps and starting amounts for price forms. */
const STEPS = {
  NG: { hour: 100_00, fixed: 1000_00, startRate: 3000_00, startGig: 20_000_00, roundFixed: 500_00, fallbackFloor: 400_00, topUps: [5_000, 10_000, 20_000, 50_000], gigExample: "₦25,000" },
  GH: { hour: 1_00, fixed: 10_00, startRate: 25_00, startGig: 200_00, roundFixed: 5_00, fallbackFloor: 3_20, topUps: [50, 100, 200, 500], gigExample: "GH₵250" },
};
export const moneySteps = () => STEPS[moneyCountry() as "NG" | "GH"] ?? STEPS.NG;
/** What someone typed as an amount: whole naira, or cedis with up to two decimals. */
export function amountText(s: string, max = 7) {
  if (moneyCountry() !== "GH") return s.replace(/\D/g, "").slice(0, max);
  const [whole, ...rest] = s.replace(/[^\d.]/g, "").split(".");
  return rest.length ? `${whole.slice(0, max)}.${rest.join("").slice(0, 2)}` : whole.slice(0, max);
}
export const koboOf = (typed: string) => Math.round(Number(typed || 0) * 100) || 0;
/** The typed amount with its symbol and commas, keeping an unfinished decimal ("GH₵1,200."). */
export function shownAmount(typed: string) {
  if (!typed) return "";
  const [whole, dec] = typed.split(".");
  return `${symbolOf()}${Number(whole || 0).toLocaleString("en-NG")}${dec === undefined ? "" : `.${dec}`}`;
}

const kept = new Map<string, Promise<unknown>>();
/** A list that rarely changes, fetched once per country. */
export function cachedGet<T>(path: string): Promise<T> {
  const key = `${moneyCountry()}:${path}`;
  if (!kept.has(key)) kept.set(key, api<T>("GET", path).catch((e) => { kept.delete(key); throw e; }));
  return kept.get(key) as Promise<T>;
}
export function dropCached(path: string) { for (const k of [...kept.keys()]) if (k.endsWith(`:${path}`)) kept.delete(k); }

export type PayType = "hourly" | "fixed";
/** "₦3,000/h", or for a fixed-price job "₦30,000 fixed". */
export const price = (kobo: number, payType?: PayType | string, country?: string | null) => (payType === "fixed" ? `${naira(kobo, { country })} fixed` : naira(kobo, { perHour: true, country }));
/** A fixed price is paid in equal daily shares; the total is the sum of those shares (matches the server). */
export const fixedGross = (kobo: number, days: number) => Math.round(kobo / Math.max(1, days)) * Math.max(1, days);

export const km = (m?: number) => (m === undefined ? "" : m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);

export function when(iso: string) {
  return new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Send a file as the request body (b-roll videos and sound for the video editor); same sign-in as api(). */
export async function apiUpload<T = any>(path: string, file: Blob, contentType?: string): Promise<T> {
  const send = () => {
    const t = loadTokens();
    return fetch(path, { method: "POST", body: file, headers: { "Content-Type": contentType || file.type || "application/octet-stream", "X-Device-Id": deviceId(), ...(t ? { Authorization: `Bearer ${t.accessToken}` } : {}) } });
  };
  let res = await send();
  if (res.status === 401 && (await refresh())) res = await send();
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(data ?? { title: "That upload didn't work", status: res.status });
  return data as T;
}
