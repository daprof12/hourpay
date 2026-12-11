import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { config } from "../../config.js";
import type { Db } from "../../db.js";
import type { Platform } from "./content.js";

/**
 * Connected social accounts (Admin → Social → Channels). An admin connects an account by signing in to the platform
 * (OAuth, when the platform's app keys are in .env) or by pasting a token; the token is checked with the platform,
 * encrypted (AES-256-GCM, SOCIAL_TOKEN_KEY) and stored in social_accounts. Disconnecting deletes it and, where the
 * platform allows, revokes it. Tokens set in .env still work as a fallback, shown as "From .env".
 */

/** What a publisher needs: the account (page, user, organisation, location or chat) and its token(s). */
export interface Cred { id?: string; name?: string; token?: string; refresh?: string; expiresAt?: number }
type Field = { key: keyof Cred; label: string; placeholder?: string; secret?: boolean };
type Provider = "meta" | "threads" | "linkedin" | "x" | "google" | "tiktok";

export const ACCOUNT_SPECS: Record<Platform, { provider?: Provider; fields: Field[]; help: string }> = {
  facebook: { provider: "meta", help: "A Facebook Page you manage. Pasting a token: a Page access token with pages_manage_posts.",
    fields: [{ key: "id", label: "Page ID", placeholder: "1234567890" }, { key: "token", label: "Page access token", secret: true }] },
  instagram: { provider: "meta", help: "An Instagram professional account linked to a Facebook Page. Pasting a token: the Page token with instagram_content_publish.",
    fields: [{ key: "id", label: "Instagram user ID", placeholder: "1784…" }, { key: "token", label: "Access token", secret: true }] },
  threads: { provider: "threads", help: "The Threads profile. Pasting a token: a long-lived Threads token with threads_content_publish.",
    fields: [{ key: "id", label: "Threads user ID" }, { key: "token", label: "Access token", secret: true }] },
  linkedin: { provider: "linkedin", help: "A LinkedIn Page you administer. Pasting a token: a token with w_organization_social.",
    fields: [{ key: "id", label: "Organisation URN", placeholder: "urn:li:organization:123" }, { key: "token", label: "Access token", secret: true }] },
  x: { provider: "x", help: "The X account. Pasting a token: an OAuth 2.0 user token with tweet.write (it lasts 2 hours unless you sign in instead).",
    fields: [{ key: "token", label: "User access token", secret: true }] },
  youtube: { provider: "google", help: "A YouTube channel, for Shorts. Pasting a token: a Google refresh token with youtube.upload (needs GOOGLE_CLIENT_ID/SECRET).",
    fields: [{ key: "refresh", label: "Refresh token", secret: true }] },
  google_business: { provider: "google", help: "A Google Business Profile location. Pasting a token: a refresh token with business.manage (needs GOOGLE_CLIENT_ID/SECRET).",
    fields: [{ key: "id", label: "Location", placeholder: "accounts/123/locations/456" }, { key: "refresh", label: "Refresh token", secret: true }] },
  tiktok: { provider: "tiktok", help: "The TikTok account. Pasting a token: a user token with video.publish (it lasts 24 hours unless you sign in instead).",
    fields: [{ key: "token", label: "User access token", secret: true }] },
  telegram: { help: "A Telegram channel. Make your bot an admin of the channel, then paste the bot token and the channel (@name or ID).",
    fields: [{ key: "token", label: "Bot token", secret: true, placeholder: "123456:ABC…" }, { key: "id", label: "Channel", placeholder: "@hourpay" }] },
  whatsapp: { help: "WhatsApp Channels have no posting API: post by hand from the queue.", fields: [] },
};
const REQUIRED: Record<Platform, (keyof Cred)[]> = {
  facebook: ["id", "token"], instagram: ["id", "token"], threads: ["id", "token"], linkedin: ["id", "token"], x: ["token"],
  youtube: ["refresh"], google_business: ["id", "refresh"], tiktok: ["token"], telegram: ["id", "token"], whatsapp: ["id"],
};

// ---------------------------------------------------------------------------------------------------------------- vault
const key = () => createHash("sha256").update(config.social.tokenKey).digest();
export function seal(v: unknown): string {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(v), "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}
export function unseal<T>(s: string): T {
  const b = Buffer.from(s.slice(3), "base64");
  const d = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
}

// ---------------------------------------------------------------------------------------------------------------- store
let db: Db | null = null;
const cache = new Map<Platform, Cred & { method: string; connectedAt: string; checkedAt: string | null; lastError: string | null }>();

/** Load connected accounts into memory (publishers read them synchronously). */
export async function initAccounts(d: Db) {
  db = d;
  cache.clear();
  for (const r of await d.query(`SELECT * FROM social_accounts`)) {
    try { cache.set(r.platform, { ...unseal<Cred>(r.secret), id: r.account_id ?? undefined, name: r.account_name ?? undefined, method: r.method, connectedAt: r.connected_at, checkedAt: r.checked_at, lastError: r.last_error }); }
    catch { console.error(`[social] can't read the stored ${r.platform} token (SOCIAL_TOKEN_KEY changed?): reconnect it`); }
  }
}

function envCred(p: Platform): Cred | null {
  const s = config.social;
  const c: Cred | null =
    p === "facebook" ? { id: s.facebookPageId, token: s.facebookPageToken }
    : p === "instagram" ? { id: s.instagramUserId, token: s.instagramToken }
    : p === "threads" ? { id: s.threadsUserId, token: s.threadsToken }
    : p === "linkedin" ? { id: s.linkedinOrgUrn, token: s.linkedinToken }
    : p === "x" ? { token: s.xToken }
    : p === "youtube" ? { refresh: s.youtubeRefreshToken }
    : p === "google_business" ? { id: s.gbpLocation, refresh: s.gbpRefreshToken }
    : p === "tiktok" ? { token: s.tiktokToken }
    : p === "telegram" ? { id: s.telegramChatId, token: s.telegramBotToken }
    : null;
  return c && complete(p, c) ? c : null;
}
const complete = (p: Platform, c: Cred) => REQUIRED[p].every((k) => !!c[k]) && (ACCOUNT_SPECS[p].provider !== "google" || !!(config.social.googleClientId && config.social.googleClientSecret));

/** The credentials a publisher uses: the connected account, else .env. */
export function cred(p: Platform): Cred | null {
  const c = cache.get(p);
  return c && complete(p, c) ? c : envCred(p);
}

export function accountStatus(p: Platform) {
  const c = cache.get(p);
  const spec = ACCOUNT_SPECS[p];
  return {
    account: c ? { id: c.id ?? null, name: c.name ?? null, method: c.method, connectedAt: c.connectedAt, expiresAt: c.expiresAt && !c.refresh ? new Date(c.expiresAt).toISOString() : null, checkedAt: c.checkedAt, lastError: c.lastError, source: "app" as const }
      : envCred(p) ? { id: envCred(p)!.id ?? null, name: null, method: "env", connectedAt: null, expiresAt: null, checkedAt: null, lastError: null, source: "env" as const } : null,
    canSignIn: !!spec.provider && providerReady(spec.provider),
    tokenFields: spec.fields.map(({ key, label, placeholder, secret }) => ({ key, label, placeholder: placeholder ?? "", secret: !!secret })),
    help: spec.help,
    needsGoogleApp: spec.provider === "google" && !(config.social.googleClientId && config.social.googleClientSecret),
  };
}

async function save(p: Platform, c: Cred, method: "oauth" | "token", by: string) {
  if (!db) throw new Error("accounts not initialised");
  const { id, name, ...secret } = c;
  const r = await db.one(
    `INSERT INTO social_accounts (platform, account_id, account_name, method, secret, expires_at, connected_by, checked_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,now())
     ON CONFLICT (platform) DO UPDATE SET account_id=$2, account_name=$3, method=$4, secret=$5, expires_at=$6, connected_by=$7, connected_at=now(), checked_at=now(), last_error=NULL
     RETURNING *`,
    [p, id ?? null, name ?? null, method, seal(secret), c.expiresAt ? new Date(c.expiresAt) : null, by]);
  cache.set(p, { ...c, method, connectedAt: r.connected_at, checkedAt: r.checked_at, lastError: null });
}

/** Keep a refreshed token (X and TikTok tokens are short-lived). */
async function update(p: Platform, c: Cred) {
  const cur = cache.get(p);
  if (!cur || !db) return;
  const next = { ...cur, ...c };
  cache.set(p, next);
  const { id: _i, name: _n, method: _m, connectedAt: _c, checkedAt: _k, lastError: _l, ...secret } = next;
  await db.query(`UPDATE social_accounts SET secret=$2, expires_at=$3 WHERE platform=$1`, [p, seal(secret), next.expiresAt ? new Date(next.expiresAt) : null]);
}

// ---------------------------------------------------------------------------------------------------------------- network
type F = typeof fetch;
let fx: F = (...a) => fetch(...a);
/** Tests replace the network (the publishers' setSocialFetch sets this too). */
export const setAccountsFetch = (f: F | null) => { fx = f ?? ((...a) => fetch(...a)); };

export class ConnectError extends Error {}
/** A request to a platform API (through the test-replaceable fetch). Throws ConnectError with the platform message. */
export const platformRequest = (url: string, init: RequestInit & { form?: Record<string, string>; json?: unknown } = {}) => req(url, init);
async function req(url: string, init: RequestInit & { form?: Record<string, string>; json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  let body = init.body;
  if (init.form) { headers.set("content-type", "application/x-www-form-urlencoded"); body = new URLSearchParams(init.form).toString(); }
  if (init.json !== undefined) { headers.set("content-type", "application/json"); body = JSON.stringify(init.json); }
  const res = await fx(url, { ...init, headers, body, signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 200) }; }
  const err = data?.error?.message ?? data?.error_description ?? (typeof data?.error === "string" ? data.error : null) ?? data?.description ?? data?.detail ?? data?.message;
  if (!res.ok || data?.ok === false || (data?.error && typeof data.error === "object" && data.error.code && data.error.code !== "ok")) {
    throw new ConnectError(`${new URL(url).hostname}: ${err ?? `HTTP ${res.status}`}`);
  }
  return { data, headers: res.headers };
}
const s = () => config.social;
const graph = (path: string) => `https://graph.facebook.com/${s().graphVersion}/${path}`;
const li = (token: string) => ({ authorization: `Bearer ${token}`, "linkedin-version": s().linkedinVersion, "x-restli-protocol-version": "2.0.0" });
const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;

let googleCache: { refresh: string; token: string; until: number } | null = null;
export async function googleAccess(refresh: string) {
  if (googleCache?.refresh === refresh && googleCache.until > Date.now() + 60_000) return googleCache.token;
  const { data } = await req("https://oauth2.googleapis.com/token", { method: "POST", form: { client_id: s().googleClientId, client_secret: s().googleClientSecret, refresh_token: refresh, grant_type: "refresh_token" } });
  googleCache = { refresh, token: data.access_token, until: Date.now() + Number(data.expires_in ?? 3600) * 1000 };
  return googleCache.token;
}

/** A usable access token: refreshes X and TikTok tokens that are about to expire, and swaps Google refresh tokens for access tokens. */
export async function accessToken(p: Platform): Promise<string> {
  const c = cred(p);
  if (!c) throw new ConnectError(`${p} isn't connected`);
  if (ACCOUNT_SPECS[p].provider === "google") return googleAccess(c.refresh!);
  if (c.refresh && c.expiresAt && c.expiresAt < Date.now() + 5 * 60_000) {
    if (p === "x") {
      const { data } = await req("https://api.x.com/2/oauth2/token", { method: "POST", headers: xAuth(), form: { grant_type: "refresh_token", refresh_token: c.refresh, client_id: s().xClientId } });
      await update(p, { token: data.access_token, refresh: data.refresh_token ?? c.refresh, expiresAt: Date.now() + Number(data.expires_in ?? 7200) * 1000 });
      return data.access_token;
    }
    if (p === "tiktok") {
      const { data } = await req("https://open.tiktokapis.com/v2/oauth/token/", { method: "POST", form: { client_key: s().tiktokClientKey, client_secret: s().tiktokClientSecret, grant_type: "refresh_token", refresh_token: c.refresh } });
      await update(p, { token: data.access_token, refresh: data.refresh_token ?? c.refresh, expiresAt: Date.now() + Number(data.expires_in ?? 86400) * 1000 });
      return data.access_token;
    }
  }
  return c.token!;
}
const xAuth = (): Record<string, string> => (s().xClientSecret ? { authorization: basic(s().xClientId, s().xClientSecret) } : {});

/** Ask the platform who this token belongs to. Returns the account's display name; throws if the token doesn't work. */
export async function whoAmI(p: Platform, c: Cred): Promise<string> {
  switch (p) {
    case "facebook": return (await req(graph(`${c.id}?fields=name&access_token=${encodeURIComponent(c.token!)}`))).data.name;
    case "instagram": return `@${(await req(graph(`${c.id}?fields=username&access_token=${encodeURIComponent(c.token!)}`))).data.username}`;
    case "threads": return `@${(await req(`https://graph.threads.net/v1.0/${c.id}?fields=username&access_token=${encodeURIComponent(c.token!)}`)).data.username}`;
    case "linkedin": return (await req(`https://api.linkedin.com/rest/organizations/${c.id!.split(":").pop()}`, { headers: li(c.token!) })).data.localizedName;
    case "x": return `@${(await req("https://api.x.com/2/users/me", { headers: { authorization: `Bearer ${c.token}` } })).data.data.username}`;
    case "youtube": {
      const t = await googleAccess(c.refresh!);
      const ch = (await req("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { authorization: `Bearer ${t}` } })).data.items?.[0];
      if (!ch) throw new ConnectError("This Google account has no YouTube channel");
      return ch.snippet.title;
    }
    case "google_business": {
      const t = await googleAccess(c.refresh!);
      const loc = c.id!.replace(/^accounts\/[^/]+\//, "");
      return (await req(`https://mybusinessbusinessinformation.googleapis.com/v1/${loc}?readMask=title`, { headers: { authorization: `Bearer ${t}` } })).data.title;
    }
    case "tiktok": return (await req("https://open.tiktokapis.com/v2/user/info/?fields=display_name", { headers: { authorization: `Bearer ${c.token}` } })).data.data.user.display_name;
    case "telegram": {
      const chat = (await req(`https://api.telegram.org/bot${c.token}/getChat?chat_id=${encodeURIComponent(c.id!)}`)).data.result;
      const me = (await req(`https://api.telegram.org/bot${c.token}/getMe`)).data.result;
      const admins = (await req(`https://api.telegram.org/bot${c.token}/getChatAdministrators?chat_id=${encodeURIComponent(c.id!)}`)).data.result as any[];
      if (!admins.some((a) => a.user?.id === me.id)) throw new ConnectError(`Make @${me.username} an admin of ${chat.title}, then try again`);
      return chat.title;
    }
    default: throw new ConnectError("This platform can't be connected");
  }
}

/** Connect by pasting a token: check it with the platform, then store it. */
export async function connectWithToken(p: Platform, fields: Cred, by: string) {
  const c: Cred = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]).filter(([, v]) => v));
  const missing = REQUIRED[p].filter((k) => !c[k]);
  if (p === "whatsapp") throw new ConnectError("WhatsApp Channels have no posting API");
  if (missing.length) throw new ConnectError(`Fill in ${missing.map((k) => ACCOUNT_SPECS[p].fields.find((f) => f.key === k)?.label ?? k).join(" and ")}`);
  if (ACCOUNT_SPECS[p].provider === "google" && !(s().googleClientId && s().googleClientSecret)) throw new ConnectError("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET first: Google tokens are refreshed with them");
  const name = await whoAmI(p, c);
  await save(p, { ...c, name }, "token", by);
  return name;
}

/** Check a connection still works (and record the result). */
export async function testAccount(p: Platform) {
  const c = cred(p);
  if (!c) throw new ConnectError("Not connected");
  try {
    const token = ACCOUNT_SPECS[p].provider === "google" ? undefined : await accessToken(p);
    const name = await whoAmI(p, { ...c, ...(token ? { token } : {}) });
    if (cache.has(p) && db) { await db.query(`UPDATE social_accounts SET checked_at=now(), last_error=NULL, account_name=$2 WHERE platform=$1`, [p, name]); cache.set(p, { ...cache.get(p)!, name, checkedAt: new Date().toISOString(), lastError: null }); }
    return name;
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300);
    if (cache.has(p) && db) { await db.query(`UPDATE social_accounts SET checked_at=now(), last_error=$2 WHERE platform=$1`, [p, msg]); cache.set(p, { ...cache.get(p)!, checkedAt: new Date().toISOString(), lastError: msg }); }
    throw new ConnectError(msg);
  }
}

/** Disconnect: forget the token and, where the platform has a revoke call, revoke it. Returns whether it was revoked. */
export async function disconnect(p: Platform): Promise<boolean> {
  const c = cache.get(p);
  if (!c || !db) return false;
  await db.query(`DELETE FROM social_accounts WHERE platform=$1`, [p]);
  cache.delete(p);
  if (ACCOUNT_SPECS[p].provider === "google" && googleCache?.refresh === c.refresh) googleCache = null;
  try {
    if (p === "x" && s().xClientId) { await req("https://api.x.com/2/oauth2/revoke", { method: "POST", headers: xAuth(), form: { token: c.refresh ?? c.token!, client_id: s().xClientId } }); return true; }
    if (ACCOUNT_SPECS[p].provider === "google") { await req("https://oauth2.googleapis.com/revoke", { method: "POST", form: { token: c.refresh! } }); return true; }
    if (p === "tiktok" && s().tiktokClientKey) { await req("https://open.tiktokapis.com/v2/oauth/revoke/", { method: "POST", form: { client_key: s().tiktokClientKey, client_secret: s().tiktokClientSecret, token: c.token! } }); return true; }
    if (p === "linkedin" && s().linkedinClientId) { await req("https://www.linkedin.com/oauth/v2/revoke", { method: "POST", form: { client_id: s().linkedinClientId, client_secret: s().linkedinClientSecret, token: c.token! } }); return true; }
  } catch { /* already gone on their side: forgetting it is enough */ }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------- sign in (OAuth)
function providerReady(p: Provider) {
  const c = s();
  return p === "meta" ? !!(c.metaAppId && c.metaAppSecret) : p === "threads" ? !!(c.threadsAppId && c.threadsAppSecret)
    : p === "linkedin" ? !!(c.linkedinClientId && c.linkedinClientSecret) : p === "x" ? !!c.xClientId
    : p === "google" ? !!(c.googleClientId && c.googleClientSecret) : !!(c.tiktokClientKey && c.tiktokClientSecret);
}
const b64url = (b: Buffer) => b.toString("base64url");
const redirect = () => s().oauthRedirectUrl;

/** Start signing in: returns the platform's sign-in page. `state` ties the answer to this admin (single use, 15 minutes). */
export async function startSignIn(p: Platform, by: string): Promise<string> {
  const provider = ACCOUNT_SPECS[p].provider;
  if (!provider) throw new ConnectError("This platform has no sign-in: paste a token instead");
  if (!providerReady(provider)) throw new ConnectError("Sign-in isn't set up for this platform (app keys missing in .env): paste a token instead");
  const state = b64url(randomBytes(24)), verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  await db!.query(`DELETE FROM social_oauth_states WHERE created_at < now() - interval '15 minutes'`);
  await db!.query(`INSERT INTO social_oauth_states (state, platform, user_id, verifier) VALUES ($1,$2,$3,$4)`, [state, p, by, verifier]);
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const c = s();
  switch (provider) {
    case "meta": return `https://www.facebook.com/${c.graphVersion}/dialog/oauth?${q({ client_id: c.metaAppId, redirect_uri: redirect(), state, response_type: "code",
      scope: p === "instagram" ? "pages_show_list,pages_read_engagement,business_management,instagram_basic,instagram_content_publish,instagram_manage_insights" : "pages_show_list,pages_read_engagement,pages_manage_posts,read_insights" })}`;
    case "threads": return `https://threads.net/oauth/authorize?${q({ client_id: c.threadsAppId, redirect_uri: redirect(), state, response_type: "code", scope: "threads_basic,threads_content_publish,threads_manage_insights" })}`;
    case "linkedin": return `https://www.linkedin.com/oauth/v2/authorization?${q({ response_type: "code", client_id: c.linkedinClientId, redirect_uri: redirect(), state, scope: "r_organization_admin r_organization_social w_organization_social" })}`;
    case "x": return `https://x.com/i/oauth2/authorize?${q({ response_type: "code", client_id: c.xClientId, redirect_uri: redirect(), state, scope: "tweet.read tweet.write users.read offline.access", code_challenge: challenge, code_challenge_method: "S256" })}`;
    case "google": return `https://accounts.google.com/o/oauth2/v2/auth?${q({ client_id: c.googleClientId, redirect_uri: redirect(), state, response_type: "code", access_type: "offline", prompt: "consent", include_granted_scopes: "true",
      scope: p === "youtube" ? "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly" : "https://www.googleapis.com/auth/business.manage" })}`;
    case "tiktok": return `https://www.tiktok.com/v2/auth/authorize/?${q({ client_key: c.tiktokClientKey, redirect_uri: redirect(), state, response_type: "code", scope: "user.info.basic,user.info.stats,video.publish,video.list" })}`;
  }
}

/** The accounts this sign-in can post as (a person may manage several Pages, organisations or locations). */
async function exchange(p: Platform, code: string, verifier: string): Promise<Cred[]> {
  const c = s();
  switch (ACCOUNT_SPECS[p].provider) {
    case "meta": {
      const short = (await req(graph(`oauth/access_token?${new URLSearchParams({ client_id: c.metaAppId, client_secret: c.metaAppSecret, redirect_uri: redirect(), code })}`))).data.access_token;
      const long = (await req(graph(`oauth/access_token?${new URLSearchParams({ grant_type: "fb_exchange_token", client_id: c.metaAppId, client_secret: c.metaAppSecret, fb_exchange_token: short })}`))).data.access_token;
      const pages = (await req(graph(`me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=100&access_token=${encodeURIComponent(long)}`))).data.data as any[];
      return p === "instagram"
        ? pages.filter((x) => x.instagram_business_account).map((x) => ({ id: x.instagram_business_account.id, name: `@${x.instagram_business_account.username} (${x.name})`, token: x.access_token }))
        : pages.map((x) => ({ id: x.id, name: x.name, token: x.access_token })); // page tokens from a long-lived user token don't expire
    }
    case "threads": {
      const t = (await req("https://graph.threads.net/oauth/access_token", { method: "POST", form: { client_id: c.threadsAppId, client_secret: c.threadsAppSecret, grant_type: "authorization_code", redirect_uri: redirect(), code } })).data;
      const long = (await req(`https://graph.threads.net/access_token?${new URLSearchParams({ grant_type: "th_exchange_token", client_secret: c.threadsAppSecret, access_token: t.access_token })}`)).data;
      const me = (await req(`https://graph.threads.net/v1.0/me?fields=id,username&access_token=${encodeURIComponent(long.access_token)}`)).data;
      return [{ id: String(me.id ?? t.user_id), name: `@${me.username}`, token: long.access_token, expiresAt: Date.now() + Number(long.expires_in ?? 5_184_000) * 1000 }];
    }
    case "linkedin": {
      const t = (await req("https://www.linkedin.com/oauth/v2/accessToken", { method: "POST", form: { grant_type: "authorization_code", code, redirect_uri: redirect(), client_id: c.linkedinClientId, client_secret: c.linkedinClientSecret } })).data;
      const acls = (await req("https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED", { headers: li(t.access_token) })).data.elements as any[];
      const out: Cred[] = [];
      for (const a of acls.slice(0, 20)) {
        const org = await req(`https://api.linkedin.com/rest/organizations/${String(a.organization).split(":").pop()}`, { headers: li(t.access_token) }).catch(() => null);
        out.push({ id: a.organization, name: org?.data?.localizedName ?? a.organization, token: t.access_token, expiresAt: Date.now() + Number(t.expires_in ?? 5_184_000) * 1000 });
      }
      return out;
    }
    case "x": {
      const t = (await req("https://api.x.com/2/oauth2/token", { method: "POST", headers: xAuth(), form: { grant_type: "authorization_code", code, redirect_uri: redirect(), code_verifier: verifier, client_id: c.xClientId } })).data;
      const me = (await req("https://api.x.com/2/users/me", { headers: { authorization: `Bearer ${t.access_token}` } })).data.data;
      return [{ id: me.id, name: `@${me.username}`, token: t.access_token, refresh: t.refresh_token, expiresAt: Date.now() + Number(t.expires_in ?? 7200) * 1000 }];
    }
    case "google": {
      const t = (await req("https://oauth2.googleapis.com/token", { method: "POST", form: { grant_type: "authorization_code", code, redirect_uri: redirect(), client_id: c.googleClientId, client_secret: c.googleClientSecret } })).data;
      if (!t.refresh_token) throw new ConnectError("Google didn't return a refresh token: remove Hourpay's access in your Google account, then connect again");
      const h = { authorization: `Bearer ${t.access_token}` };
      if (p === "youtube") {
        const ch = (await req("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: h })).data.items?.[0];
        if (!ch) throw new ConnectError("This Google account has no YouTube channel");
        return [{ id: ch.id, name: ch.snippet.title, refresh: t.refresh_token }];
      }
      const accounts = ((await req("https://mybusinessaccountmanagement.googleapis.com/v1/accounts", { headers: h })).data.accounts ?? []) as any[];
      const out: Cred[] = [];
      for (const a of accounts.slice(0, 10)) {
        const locs = ((await req(`https://mybusinessbusinessinformation.googleapis.com/v1/${a.name}/locations?readMask=name,title&pageSize=100`, { headers: h })).data.locations ?? []) as any[];
        for (const l of locs) out.push({ id: `${a.name}/${l.name}`, name: l.title, refresh: t.refresh_token });
      }
      return out;
    }
    case "tiktok": {
      const t = (await req("https://open.tiktokapis.com/v2/oauth/token/", { method: "POST", form: { client_key: c.tiktokClientKey, client_secret: c.tiktokClientSecret, code, grant_type: "authorization_code", redirect_uri: redirect() } })).data;
      const me = await req("https://open.tiktokapis.com/v2/user/info/?fields=display_name", { headers: { authorization: `Bearer ${t.access_token}` } }).catch(() => null);
      return [{ id: t.open_id, name: me?.data?.data?.user?.display_name ?? "TikTok account", token: t.access_token, refresh: t.refresh_token, expiresAt: Date.now() + Number(t.expires_in ?? 86400) * 1000 }];
    }
    default: throw new ConnectError("This platform has no sign-in");
  }
}

/**
 * The platform sent the admin back. One account: connected. Several: kept (encrypted) for the admin to pick from.
 * Returns where to send the browser in the admin app.
 */
export async function finishSignIn(q: { state?: string; code?: string; error?: string; error_description?: string }): Promise<{ to: string; connected?: { platform: Platform; by: string; name: string } }> {
  const back = (o: Record<string, string>) => ({ to: `${config.social.publicUrl.replace(/\/$/, "")}/admin/social?${new URLSearchParams({ tab: "channels", ...o })}` });
  const row = q.state ? await db!.one(`DELETE FROM social_oauth_states WHERE state=$1 AND choices IS NULL AND created_at > now() - interval '15 minutes' RETURNING *`, [q.state]) : null;
  if (!row) return back({ error: "That sign-in link has expired. Try connecting again." });
  const p = row.platform as Platform;
  if (q.error || !q.code) return back({ platform: p, error: q.error_description ?? (q.error === "access_denied" ? "You cancelled the sign-in" : "The platform didn't sign you in") });
  try {
    const found = await exchange(p, q.code, row.verifier);
    if (!found.length) return back({ platform: p, error: p === "instagram" ? "No Instagram professional account is linked to a Page you manage" : "No account you manage was found for this sign-in" });
    if (found.length === 1) { await save(p, found[0], "oauth", row.user_id); return { ...back({ connected: p }), connected: { platform: p, by: row.user_id, name: found[0].name ?? "" } }; }
    const pick = b64url(randomBytes(24));
    await db!.query(`INSERT INTO social_oauth_states (state, platform, user_id, choices) VALUES ($1,$2,$3,$4)`, [pick, p, row.user_id, seal(found)]);
    return back({ platform: p, pick });
  } catch (e) {
    return back({ platform: p, error: (e as Error).message.slice(0, 200) });
  }
}

/** The accounts to pick from (names only). */
export async function pickChoices(pick: string, by: string) {
  const row = await db!.one(`SELECT * FROM social_oauth_states WHERE state=$1 AND user_id=$2 AND choices IS NOT NULL AND created_at > now() - interval '15 minutes'`, [pick, by]);
  if (!row) return null;
  return { platform: row.platform as Platform, accounts: unseal<Cred[]>(row.choices).map((c) => ({ id: c.id!, name: c.name ?? c.id! })) };
}
export async function pickAccount(pick: string, accountId: string, by: string) {
  const row = await db!.one(`DELETE FROM social_oauth_states WHERE state=$1 AND user_id=$2 AND choices IS NOT NULL AND created_at > now() - interval '15 minutes' RETURNING *`, [pick, by]);
  if (!row) throw new ConnectError("That choice has expired. Connect again.");
  const c = unseal<Cred[]>(row.choices).find((x) => x.id === accountId);
  if (!c) throw new ConnectError("That account wasn't in the list");
  await save(row.platform, c, "oauth", by);
  return { platform: row.platform as Platform, name: c.name ?? accountId };
}
