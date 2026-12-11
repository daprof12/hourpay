import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { setSocialFetch } from "../src/modules/social/publishers.js";
import { seal, unseal } from "../src/modules/social/accounts.js";

let db: Db;
let app: FastifyInstance;
type S = { token: string; device: string };
let admin: S;
const saved = { ...config.social };

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  let body: any = null;
  try { body = res.body ? JSON.parse(res.body) : null; } catch { body = res.body; }
  return { status: res.statusCode, body, headers: res.headers };
}
const channel = async (p: string) => (await call(admin, "GET", "/v1/admin/social")).body.channels.find((c: any) => c.platform === p);
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
/** A fake network: the first route whose key the URL contains answers. Every call is recorded. */
function net(routes: Record<string, (url: URL, init: any) => Response>) {
  const seen: { url: string; body: string }[] = [];
  setSocialFetch(async (u: any, init: any) => {
    const url = new URL(String(u));
    seen.push({ url: url.toString(), body: String(init?.body ?? "") });
    for (const [k, f] of Object.entries(routes)) if (url.toString().includes(k)) return f(url, init);
    return json({ error: { message: "not mocked" } }, 404);
  });
  return seen;
}

beforeAll(async () => {
  Object.assign(config.social, { facebookPageId: "", facebookPageToken: "", instagramToken: "", xToken: "", telegramBotToken: "", telegramChatId: "", publicUrl: "http://web.test", oauthRedirectUrl: "http://api.test/v1/social/oauth/callback" });
  db = await openDb({ memory: true });
  app = await buildApp(db);
  await app.ready();
  const phone = config.adminPhones[0];
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": "acc-admin" } })).body);
  admin = { token: r2.accessToken, device: "acc-admin" };
});
afterEach(() => setSocialFetch(null));
afterAll(async () => {
  Object.assign(config.social, saved);
  await app.close();
  await db.close();
});

describe("connect a social account with a token", () => {
  it("checks the token with the platform, stores it encrypted, and posts with it", async () => {
    const fb = await channel("facebook");
    expect(fb).toMatchObject({ connected: false, account: null, canSignIn: false });
    expect(fb.tokenFields.map((f: any) => f.key)).toEqual(["id", "token"]);

    net({ "graph.facebook.com/v21.0/555?fields=name": (u) => u.searchParams.get("access_token") === "good-token" ? json({ name: "Hourpay NG" }) : json({ error: { message: "Invalid OAuth access token." } }, 400) });
    const bad = await call(admin, "POST", "/v1/admin/social/channels/facebook/token", { id: "555", token: "wrong" });
    expect(bad.status).toBe(400);
    expect(bad.body.title).toContain("Invalid OAuth access token");
    expect((await channel("facebook")).account).toBeNull();

    const ok = await call(admin, "POST", "/v1/admin/social/channels/facebook/token", { id: " 555 ", token: "good-token" });
    expect(ok.body).toMatchObject({ name: "Hourpay NG", account: { name: "Hourpay NG", id: "555", method: "token", source: "app" } });
    expect(JSON.stringify(ok.body)).not.toContain("good-token");
    const row = await db.one(`SELECT * FROM social_accounts WHERE platform='facebook'`);
    expect(row.secret).not.toContain("good-token");
    expect(unseal<any>(row.secret).token).toBe("good-token");
    expect(await channel("facebook")).toMatchObject({ connected: true });

    // The publisher now posts with the stored token.
    const seen = net({ "/555/photos": () => json({ id: "1", post_id: "555_1" }) });
    const [post] = (await call(admin, "POST", "/v1/admin/social/posts", { kind: "custom", caption: "Every skill pays. #EverySkillPays", platforms: ["facebook"] })).body;
    expect(post.manual).toBe(false);
    const sent = await call(admin, "POST", `/v1/admin/social/posts/${post.id}/publish`);
    expect(sent.body).toMatchObject({ status: "published", externalUrl: "https://www.facebook.com/555_1" });
    expect(new URLSearchParams(seen[0].body).get("access_token")).toBe("good-token");
  });

  it("asks for what's missing, and a Telegram bot must be a channel admin", async () => {
    expect((await call(admin, "POST", "/v1/admin/social/channels/telegram/token", { token: "123:abc" })).body.title).toContain("Channel");
    net({
      "/getChat?": () => json({ ok: true, result: { title: "Hourpay Jobs" } }),
      "/getMe": () => json({ ok: true, result: { id: 9, username: "hourpay_bot" } }),
      "/getChatAdministrators": () => json({ ok: true, result: [{ user: { id: 1 } }] }),
    });
    expect((await call(admin, "POST", "/v1/admin/social/channels/telegram/token", { token: "123:abc", id: "@hourpayjobs" })).body.title).toContain("Make @hourpay_bot an admin of Hourpay Jobs");
    expect((await call(admin, "POST", "/v1/admin/social/channels/whatsapp/token", { id: "x" })).status).toBe(400);
  });

  it("tests a connection and records a failure", async () => {
    net({ "fields=name": () => json({ error: { message: "Error validating access token: Session has expired" } }, 400) });
    const t = await call(admin, "POST", "/v1/admin/social/channels/facebook/test");
    expect(t.status).toBe(400);
    expect((await channel("facebook")).account.lastError).toContain("Session has expired");
    net({ "fields=name": () => json({ name: "Hourpay Nigeria" }) });
    expect((await call(admin, "POST", "/v1/admin/social/channels/facebook/test")).body).toEqual({ ok: true, name: "Hourpay Nigeria" });
    expect((await channel("facebook")).account).toMatchObject({ lastError: null, name: "Hourpay Nigeria" });
  });

  it("disconnecting forgets the token, turns off auto-publish and makes posts manual", async () => {
    await call(admin, "PUT", "/v1/admin/social/channels/facebook", { autoPublish: true });
    expect(await channel("facebook")).toMatchObject({ autoPublish: true, connected: true });
    const d = await call(admin, "DELETE", "/v1/admin/social/channels/facebook/account");
    expect(d.body).toMatchObject({ ok: true, account: null });
    expect(await channel("facebook")).toMatchObject({ connected: false, autoPublish: false, account: null });
    expect(await db.one(`SELECT 1 FROM social_accounts WHERE platform='facebook'`)).toBeFalsy();
    const [post] = (await call(admin, "POST", "/v1/admin/social/posts", { kind: "custom", caption: "Hello. #EverySkillPays", platforms: ["facebook"] })).body;
    expect(post.manual).toBe(true);
    const audit = await db.query(`SELECT action FROM audit_log WHERE target='facebook' AND action LIKE 'social.%connect' ORDER BY id`);
    expect(audit.map((a) => a.action)).toEqual(["social.connect", "social.disconnect"]);
  });

  it("an account set in .env shows as connected but is disconnected there", async () => {
    config.social.xToken = "env-x";
    expect((await channel("x")).account).toMatchObject({ source: "env", method: "env" });
    expect((await call(admin, "DELETE", "/v1/admin/social/channels/x/account")).body.code).toBe("from_env");
    config.social.xToken = "";
  });

  it("is admin-only", async () => {
    expect((await call(null, "POST", "/v1/admin/social/channels/facebook/token", { id: "1", token: "t" })).status).toBe(401);
  });
});

describe("connect by signing in with the platform", () => {
  it("is offered only when the platform's app keys are set", async () => {
    expect((await call(admin, "POST", "/v1/admin/social/channels/facebook/connect")).status).toBe(400);
    Object.assign(config.social, { metaAppId: "meta-app", metaAppSecret: "meta-secret" });
    expect((await channel("facebook")).canSignIn).toBe(true);
    expect((await channel("instagram")).canSignIn).toBe(true);
    expect((await channel("x")).canSignIn).toBe(false);
  });

  it("Facebook: several Pages, the admin picks one; the link works once", async () => {
    const url = new URL((await call(admin, "POST", "/v1/admin/social/channels/facebook/connect")).body.url);
    expect(url.origin + url.pathname).toBe("https://www.facebook.com/v21.0/dialog/oauth");
    expect(url.searchParams.get("redirect_uri")).toBe("http://api.test/v1/social/oauth/callback");
    expect(url.searchParams.get("scope")).toContain("pages_manage_posts");
    const state = url.searchParams.get("state")!;

    net({
      "oauth/access_token?grant_type=fb_exchange_token": () => json({ access_token: "long-user" }),
      "oauth/access_token?": () => json({ access_token: "short-user" }),
      "me/accounts": (u) => u.searchParams.get("access_token") === "long-user"
        ? json({ data: [{ id: "111", name: "Hourpay NG", access_token: "page-111" }, { id: "222", name: "Hourpay Lagos", access_token: "page-222" }] }) : json({}, 400),
    });
    const cb = await call(null, "GET", `/v1/social/oauth/callback?code=abc&state=${state}`);
    expect(cb.status).toBe(302);
    const back = new URL(String(cb.headers.location));
    expect(back.origin + back.pathname).toBe("http://web.test/admin/social");
    const pick = back.searchParams.get("pick")!;
    expect(pick).toBeTruthy();

    const choices = (await call(admin, "GET", `/v1/admin/social/connect/pick/${pick}`)).body;
    expect(choices).toEqual({ platform: "facebook", accounts: [{ id: "111", name: "Hourpay NG" }, { id: "222", name: "Hourpay Lagos" }] });
    expect(JSON.stringify(choices)).not.toContain("page-");
    expect((await call(admin, "POST", `/v1/admin/social/connect/pick/${pick}`, { accountId: "222" })).body).toMatchObject({ platform: "facebook", name: "Hourpay Lagos" });
    expect((await channel("facebook")).account).toMatchObject({ id: "222", name: "Hourpay Lagos", method: "oauth" });
    expect(unseal<any>((await db.one(`SELECT secret FROM social_accounts WHERE platform='facebook'`)).secret).token).toBe("page-222");

    // the same state can't be used again
    const again = await call(null, "GET", `/v1/social/oauth/callback?code=abc&state=${state}`);
    expect(new URL(String(again.headers.location)).searchParams.get("error")).toMatch(/expired/);
    expect((await call(admin, "POST", `/v1/admin/social/connect/pick/${pick}`, { accountId: "111" })).status).toBe(400);
  });

  it("a cancelled sign-in comes back with a message", async () => {
    const state = new URL((await call(admin, "POST", "/v1/admin/social/channels/instagram/connect")).body.url).searchParams.get("state");
    const cb = await call(null, "GET", `/v1/social/oauth/callback?error=access_denied&state=${state}`);
    const back = new URL(String(cb.headers.location));
    expect([back.searchParams.get("platform"), back.searchParams.get("error")]).toEqual(["instagram", "You cancelled the sign-in"]);
  });

  it("X: PKCE sign-in, and the 2-hour token is refreshed before it's used", async () => {
    Object.assign(config.social, { xClientId: "x-client", xClientSecret: "" });
    const url = new URL((await call(admin, "POST", "/v1/admin/social/channels/x/connect")).body.url);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toContain("offline.access");
    let n = 0;
    const seen = net({
      "api.x.com/2/oauth2/token": (_u, init) => {
        const f = new URLSearchParams(init.body);
        if (f.get("grant_type") === "authorization_code") { expect(f.get("code_verifier")).toBeTruthy(); return json({ access_token: "x-1", refresh_token: "r-1", expires_in: 60 }); }
        n++; expect(f.get("refresh_token")).toBe("r-1");
        return json({ access_token: "x-2", refresh_token: "r-2", expires_in: 7200 });
      },
      "api.x.com/2/users/me": (_u, init) => json({ data: { id: "42", username: "hourpayng" } }),
      "api.x.com/2/tweets": () => json({ data: { id: "777" } }),
    });
    const cb = await call(null, "GET", `/v1/social/oauth/callback?code=xyz&state=${url.searchParams.get("state")}`);
    expect(new URL(String(cb.headers.location)).searchParams.get("connected")).toBe("x");
    expect((await channel("x")).account).toMatchObject({ name: "@hourpayng", method: "oauth", expiresAt: null }); // refreshable: no expiry warning
    const [post] = (await call(admin, "POST", "/v1/admin/social/posts", { kind: "custom", caption: "Every skill pays. #EverySkillPays", platforms: ["x"] })).body;
    expect((await call(admin, "POST", `/v1/admin/social/posts/${post.id}/publish`)).body.status).toBe("published");
    expect(n).toBe(1);
    const tweet = seen.find((s) => s.url.includes("/2/tweets"))!;
    expect(tweet).toBeTruthy();
    expect(unseal<any>((await db.one(`SELECT secret FROM social_accounts WHERE platform='x'`)).secret)).toMatchObject({ token: "x-2", refresh: "r-2" });
    // Disconnecting revokes the token with X.
    await call(admin, "DELETE", "/v1/admin/social/channels/x/account");
    expect(seen.some((s) => s.url.includes("oauth2/revoke"))).toBe(true);
  });
});

describe("token storage", () => {
  it("is encrypted and tamper-evident", () => {
    const s = seal({ token: "secret" });
    expect(s).toMatch(/^v1:/);
    expect(s).not.toContain("secret");
    expect(unseal(s)).toEqual({ token: "secret" });
    const b = Buffer.from(s.slice(3), "base64"); b[b.length - 1] ^= 1;
    expect(() => unseal(`v1:${b.toString("base64")}`)).toThrow();
  });
});
