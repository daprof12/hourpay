import type { FastifyInstance } from "fastify";
import { createHash, createPublicKey, randomBytes, verify as verifySig } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import "./fonts.js"; // before sharp: it reads the font setup once, when it loads
import sharp from "sharp";
import { z } from "zod";
import type { Db } from "../../db.js";
import { config } from "../../config.js";
import { keepFile } from "../../lib/storage.js";
import { ApiError, bad, conflict, forbidden, notFound } from "../../lib/util.js";
import { requireAdmin } from "../auth.js";
import { seal, unseal } from "./accounts.js";
import { FORMATS, type Format } from "./cards.js";
import { imagePages, videoPages } from "./canva-pages.js";
import { toPptx } from "./pptx.js";
import { canvaFile, type CustomMedia } from "./editor.js";

/**
 * Edit in Canva (Canva Connect REST API, https://www.canva.dev/docs/apps/rest-apis/):
 *  1. Each staff member connects their own Canva account (OAuth 2 with PKCE; access tokens last about 4 hours and
 *     refresh tokens are single-use, so every refresh stores the new pair).
 *  2. "Edit in Canva" sends the design as a file Canva imports with every text, shape, picture and video clip as its own
 *     element (canva-pages.ts, pptx.ts), and opens it. A carousel has a page per slide, a video a page per clip.
 *  3. Back in Hourpay (Canva's Return button, or "Bring back from Canva"), the design is exported (PNG pages, or an
 *     MP4 for video) and saved; that file is posted instead of the template until staff switch back.
 * The return link carries a JWT signed by Canva (Ed25519); it's checked against Canva's public keys and our client id.
 */

const API = "https://api.canva.com/rest/v1";
const AUTHORIZE = "https://www.canva.com/api/oauth/authorize";
const SCOPES = "asset:read asset:write design:content:read design:content:write design:meta:read";
let fetchImpl: typeof fetch = (...a) => fetch(...a);
/** Tests answer Canva's API with a stand-in. */
export function setCanvaFetch(f: typeof fetch | null) { fetchImpl = f ?? ((...a) => fetch(...a)); jwks = null; }

export const canvaConfigured = () => !!(config.social.canvaClientId && config.social.canvaClientSecret);
export const canvaReturnUrl = () => `${config.webOrigin}/admin/social/canva-return`;
const b64url = (b: Buffer) => b.toString("base64url");
const basic = () => `Basic ${Buffer.from(`${config.social.canvaClientId}:${config.social.canvaClientSecret}`).toString("base64")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Polling waits (shortened in tests). */
export const canvaTiming = { pollMs: 1500, importTries: 120, exportTries: 120 };

class CanvaError extends ApiError {
  constructor(msg: string, code = "canva_error", status = 502) { super(status, code, msg, {}); }
}
type Tokens = { access: string; refresh: string; expiresAt: number };

async function tokenRequest(body: Record<string, string>): Promise<Tokens & { scope?: string }> {
  const r = await fetchImpl(`${API}/oauth/token`, {
    method: "POST", headers: { authorization: basic(), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString(),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    if (r.status === 400 || r.status === 401) throw new CanvaError("Canva needs you to connect your account again (Admin → Social → Channels)", "canva_reconnect", 409);
    throw new CanvaError(`Canva didn't sign you in${j.message ? `: ${j.message}` : ""}`);
  }
  return { access: j.access_token, refresh: j.refresh_token, expiresAt: Date.now() + Number(j.expires_in ?? 14_400) * 1000, scope: j.scope };
}

/** A working access token for this staff member, refreshed (and the new refresh token kept) when it is about to expire. */
async function accessToken(db: Db, userId: string): Promise<string> {
  const row = await db.one(`SELECT tokens FROM canva_connections WHERE user_id=$1`, [userId]);
  if (!row) throw new CanvaError("Connect your Canva account first (Admin → Social → Channels)", "canva_not_connected", 409);
  const t = unseal<Tokens>(row.tokens);
  if (t.expiresAt - 60_000 > Date.now()) return t.access;
  try {
    const n = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh });
    await db.query(`UPDATE canva_connections SET tokens=$2, updated_at=now() WHERE user_id=$1`, [userId, seal({ access: n.access, refresh: n.refresh, expiresAt: n.expiresAt })]);
    return n.access;
  } catch (e) {
    if (e instanceof CanvaError && e.code === "canva_reconnect") await db.query(`DELETE FROM canva_connections WHERE user_id=$1`, [userId]);
    throw e;
  }
}

async function call(db: Db, userId: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> {
  const token = await accessToken(db, userId);
  const r = await fetchImpl(`${API}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : body instanceof Uint8Array ? (body as unknown as BodyInit) : JSON.stringify(body),
  });
  const j: any = await r.json().catch(() => ({}));
  if (r.status === 401) throw new CanvaError("Canva needs you to connect your account again (Admin → Social → Channels)", "canva_reconnect", 409);
  if (r.status === 429) throw new CanvaError("Canva is busy right now. Try again in a minute", "canva_busy", 429);
  if (!r.ok) throw new CanvaError(`Canva said: ${j.message ?? `error ${r.status}`}`);
  return j;
}

const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
/** Import a file as a new Canva design (it belongs to the staff member, and only they can see it). */
async function importDesign(db: Db, userId: string, bytes: Buffer, title: string): Promise<{ id: string; editUrl: string }> {
  const meta = JSON.stringify({ title_base64: Buffer.from([...title].slice(0, 50).join("")).toString("base64"), mime_type: PPTX });
  let job = (await call(db, userId, "POST", "/imports", new Uint8Array(bytes), { "content-type": "application/octet-stream", "import-metadata": meta })).job;
  for (let i = 0; job?.status === "in_progress" && i < canvaTiming.importTries; i++) {
    await sleep(canvaTiming.pollMs);
    job = (await call(db, userId, "GET", `/imports/${encodeURIComponent(job.id)}`)).job;
  }
  if (job?.status === "in_progress") throw new CanvaError("Canva is still taking the design in. Try again in a moment");
  if (/throttled/.test(job?.error?.code ?? "")) throw new CanvaError("Canva is busy right now. Try again in a minute", "canva_busy", 429);
  const designs = job?.result?.designs ?? [];
  if (job?.status !== "success" || !designs[0]?.id || !designs[0].urls?.edit_url) throw new CanvaError(`Canva couldn't open the design${job?.error?.message ? `: ${job.error.message}` : ""}`);
  if (designs.length > 1) throw new CanvaError("This is too big for one Canva design. Make it shorter and try again");
  return { id: designs[0].id, editUrl: designs[0].urls.edit_url };
}

// ---------------------------------------------------------------------------------------------- the design to edit
type Ref = { kind: "post" | "library"; id: string };
async function loadRef(db: Db, ref: Ref) {
  const r = ref.kind === "post"
    ? await db.one(`SELECT id, card, video, media, status, custom_media, caption AS title FROM social_posts WHERE id=$1`, [ref.id])
    : await db.one(`SELECT id, card, card->'video' AS video, custom_media, title FROM social_library WHERE id=$1`, [ref.id]);
  if (!r) throw notFound(ref.kind === "post" ? "Post" : "Library design");
  if (ref.kind === "post" && ["published", "publishing"].includes(r.status)) throw conflict("already_published", "This post has already gone out");
  return r;
}
const formatOf = (card: any): Format => (card?.format && card.format in FORMATS ? card.format : card?.template === "carousel" ? "portrait" : "square");

const SENT = 1; // raise this when designs are sent to Canva differently, so older Canva designs aren't opened again
/** Open a design in Canva: the Canva version in use, or the one already made from this same design, else a new one. */
async function startEdit(db: Db, userId: string, ref: Ref, want?: "image" | "video") {
  const r = await loadRef(db, ref);
  const media: "image" | "video" = want ?? (r.media === "video" || (!r.card && r.video) ? "video" : "image");
  if (media === "video" && !r.video?.frames?.length && r.custom_media?.kind !== "video") throw bad("This design has no video to edit");
  if (media === "image" && !r.card) throw bad("This post has no design to edit");
  const format = formatOf(r.card);
  const source = createHash("sha1").update(JSON.stringify([SENT, r.card, media === "video" ? r.video : null])).digest("hex");
  let open: { id: string; editUrl: string } | undefined, from: string | null = source;
  if (media === "video" ? r.custom_media?.video : r.custom_media?.images?.length) {
    // The Canva version is the one being posted, so carry on with that. Canva gives a fresh link if this person can open it.
    const used = await db.one(`SELECT design_id, source FROM canva_designs WHERE ref_kind=$1 AND ref_id=$2 AND media=$3 AND status='done' ORDER BY updated_at DESC LIMIT 1`, [ref.kind, ref.id, media]);
    if (used) try {
      const d = (await call(db, userId, "GET", `/designs/${encodeURIComponent(used.design_id)}`)).design;
      if (d?.urls?.edit_url) { open = { id: used.design_id, editUrl: d.urls.edit_url }; from = used.source; }
    } catch (e) { if (!(e instanceof CanvaError) || e.code !== "canva_error") throw e; /* deleted, or another person's: start again from the Hourpay design */ }
  } else {
    const prev = await db.one(
      `SELECT design_id, edit_url FROM canva_designs WHERE ref_kind=$1 AND ref_id=$2 AND media=$3 AND user_id=$4 AND source=$5 AND design_id IS NOT NULL AND created_at > now() - interval '29 days'
        ORDER BY created_at DESC LIMIT 1`, [ref.kind, ref.id, media, userId, source]);
    if (prev) open = { id: prev.design_id, editUrl: prev.edit_url };
  }
  if (!open) {
    if (media === "video" && !r.video?.frames?.length) throw bad("This design has no video to edit");
    const title = `Hourpay: ${String(r.card?.headline ?? r.title ?? "design").replace(/\*/g, "")}`;
    open = await importDesign(db, userId, await toPptx(media === "video" ? await videoPages(r.video, r.card) : imagePages(r.card, format)), title);
  }
  const designId = open.id;
  const row = await db.one(`INSERT INTO canva_designs (ref_kind, ref_id, user_id, media, design_id, edit_url, source) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [ref.kind, ref.id, userId, media, designId, open.editUrl, from]);
  // correlation_state (max 50 characters) brings Canva's Return button back to this row.
  const url = new URL(open.editUrl);
  url.searchParams.set("correlation_state", String(row.id).replace(/-/g, ""));
  return { editUrl: url.toString(), designId, media };
}

/** Export the Canva design and make it the post's (or library design's) media. */
async function bringBack(db: Db, row: any) {
  await db.query(`UPDATE canva_designs SET status='exporting', updated_at=now() WHERE id=$1`, [row.id]);
  try {
    const format = row.media === "video" ? { type: "mp4", quality: "vertical_1080p" } : { type: "png" };
    let job = (await call(db, row.user_id, "POST", "/exports", { design_id: row.design_id, format })).job;
    for (let i = 0; job?.status === "in_progress" && i < canvaTiming.exportTries; i++) {
      await sleep(canvaTiming.pollMs);
      job = (await call(db, row.user_id, "GET", `/exports/${encodeURIComponent(job.id)}`)).job;
    }
    if (job?.status !== "success" || !job.urls?.length) {
      const code = job?.error?.code;
      throw new CanvaError(job?.status === "in_progress" ? "Canva is still exporting. Try \"Bring back from Canva\" in a minute"
        : code === "license_required" ? "That design uses something from Canva that needs a paid licence. Replace it in Canva and try again"
        : `Canva couldn't export the design${job?.error?.message ? `: ${job.error.message}` : ""}`);
    }
    const files: string[] = [];
    for (const [i, u] of (job.urls as string[]).slice(0, 20).entries()) {
      if (!/^https:\/\//.test(u)) throw new CanvaError("Canva sent an unexpected download link");
      const res = await fetchImpl(u);
      if (!res.ok) throw new CanvaError("Couldn't download the design from Canva");
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > (row.media === "video" ? 300 : 50) * 1024 * 1024) throw new CanvaError("The design from Canva is too big");
      const name = `${row.id}-${i + 1}.${row.media === "video" ? "mp4" : "png"}`;
      if (row.media === "image") await sharp(buf).metadata(); // it must be a real image
      else if (buf.subarray(4, 8).toString("latin1") !== "ftyp") throw new CanvaError("Canva didn't send a video");
      await mkdir(dirname(canvaFile(name)), { recursive: true });
      await writeFile(canvaFile(name), buf);
      await keepFile("hourpay-social", `canva/${name}`);
      files.push(name);
      if (row.media === "video") break;
    }
    const cm: CustomMedia = { source: "canva", designId: row.design_id, kind: row.media, ...(row.media === "video" ? { video: files[0] } : { images: files }), at: new Date().toISOString() };
    const table = row.ref_kind === "post" ? "social_posts" : "social_library";
    // A video keeps the Canva images the post may already have, and the other way round.
    const cur = await db.one(`SELECT custom_media FROM ${table} WHERE id=$1`, [row.ref_id]);
    const merged = { ...(cur?.custom_media ?? {}), ...cm, kind: cur?.custom_media && cur.custom_media.kind !== cm.kind ? "image" : cm.kind };
    await db.query(`UPDATE ${table} SET custom_media=$2 WHERE id=$1`, [row.ref_id, JSON.stringify(merged)]);
    await db.query(`UPDATE canva_designs SET status='done', error=NULL, updated_at=now() WHERE id=$1`, [row.id]);
    return { kind: row.ref_kind as "post" | "library", id: row.ref_id as string, media: row.media as string, pages: files.length };
  } catch (e) {
    await db.query(`UPDATE canva_designs SET status='failed', error=$2, updated_at=now() WHERE id=$1`, [row.id, (e as Error).message.slice(0, 300)]);
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------- the return link
let jwks: { at: number; keys: any[] } | null = null;
async function canvaKey(kid: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!jwks || Date.now() - jwks.at > 3_600_000 || attempt === 1) {
      const r = await fetchImpl(`${API}/connect/keys`);
      if (!r.ok) throw new CanvaError("Couldn't check the link from Canva");
      jwks = { at: Date.now(), keys: ((await r.json()) as any).keys ?? [] };
    }
    const k = jwks.keys.find((x) => x.kid === kid);
    if (k) return createPublicKey({ key: { kty: k.kty, crv: k.crv, x: k.x }, format: "jwk" });
  }
  throw forbidden("That link from Canva isn't valid");
}
/** Checks Canva's correlation_jwt: Ed25519 signature from Canva's keys, our client id, not expired. */
export async function verifyReturn(jwt: string): Promise<{ designId: string; correlationState: string; sub: string }> {
  const parts = jwt.split(".");
  if (parts.length !== 3) throw forbidden("That link from Canva isn't valid");
  let header: any, claims: any;
  try { header = JSON.parse(Buffer.from(parts[0], "base64url").toString()); claims = JSON.parse(Buffer.from(parts[1], "base64url").toString()); }
  catch { throw forbidden("That link from Canva isn't valid"); }
  if (header.alg !== "EdDSA" || !header.kid) throw forbidden("That link from Canva isn't valid");
  const key = await canvaKey(String(header.kid));
  if (!verifySig(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"))) throw forbidden("That link from Canva isn't valid");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(config.social.canvaClientId)) throw forbidden("That link is for another Canva integration");
  if (!claims.exp || claims.exp * 1000 < Date.now()) throw forbidden("That link from Canva has expired. Use \"Bring back from Canva\" instead");
  if (claims.type && claims.type !== "rti") throw forbidden("That link from Canva isn't valid");
  if (!claims.design_id || !claims.correlation_state) throw forbidden("That link from Canva isn't valid");
  return { designId: String(claims.design_id), correlationState: String(claims.correlation_state), sub: String(claims.sub ?? "") };
}

// ---------------------------------------------------------------------------------------------- routes
export function canvaRoutes(app: FastifyInstance, db: Db) {
  const RefZ = z.object({ kind: z.enum(["post", "library"]), id: z.string().uuid() });

  app.get("/v1/admin/social/canva", { preHandler: requireAdmin }, async (req) => {
    const c = await db.one(`SELECT connected_at FROM canva_connections WHERE user_id=$1`, [req.user!.id]);
    return { configured: canvaConfigured(), connected: !!c, connectedAt: c?.connected_at ?? null, redirectUrl: config.social.canvaRedirectUrl, returnUrl: canvaReturnUrl() };
  });

  app.post("/v1/admin/social/canva/connect", { preHandler: requireAdmin }, async (req) => {
    if (!canvaConfigured()) throw conflict("canva_not_configured", "Canva isn't set up on this server yet: add CANVA_CLIENT_ID and CANVA_CLIENT_SECRET");
    const state = b64url(randomBytes(24)), verifier = b64url(randomBytes(48));
    await db.query(`DELETE FROM canva_oauth_states WHERE created_at < now() - interval '15 minutes'`);
    await db.query(`INSERT INTO canva_oauth_states (state, user_id, verifier) VALUES ($1,$2,$3)`, [state, req.user!.id, verifier]);
    const u = new URL(AUTHORIZE);
    u.search = new URLSearchParams({
      response_type: "code", client_id: config.social.canvaClientId, redirect_uri: config.social.canvaRedirectUrl, scope: SCOPES, state,
      code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
    }).toString();
    return { url: u.toString() };
  });

  // Canva sends the browser back here after sign-in. The state ties it to the staff member who started it.
  app.get("/v1/social/canva/callback", async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const back = (r: string) => reply.redirect(`${config.webOrigin}/admin/social?tab=channels&canva=${r}`);
    const st = q.state ? await db.one(`DELETE FROM canva_oauth_states WHERE state=$1 AND created_at > now() - interval '15 minutes' RETURNING user_id, verifier`, [q.state]) : null;
    if (!st || q.error || !q.code) return back(q.error === "access_denied" ? "cancelled" : "error");
    try {
      const t = await tokenRequest({ grant_type: "authorization_code", code: q.code, code_verifier: st.verifier, redirect_uri: config.social.canvaRedirectUrl });
      await db.query(
        `INSERT INTO canva_connections (user_id, tokens, scope) VALUES ($1,$2,$3)
         ON CONFLICT (user_id) DO UPDATE SET tokens=$2, scope=$3, connected_at=now(), updated_at=now()`,
        [st.user_id, seal({ access: t.access, refresh: t.refresh, expiresAt: t.expiresAt }), t.scope ?? SCOPES]);
      await db.query(`INSERT INTO audit_log (actor_id, action, target) VALUES ($1,'canva.connect','canva')`, [st.user_id]);
      return back("connected");
    } catch {
      return back("error");
    }
  });

  app.delete("/v1/admin/social/canva", { preHandler: requireAdmin }, async (req) => {
    const row = await db.one(`DELETE FROM canva_connections WHERE user_id=$1 RETURNING tokens`, [req.user!.id]);
    if (row) {
      // Tell Canva too, so the access is really gone (best effort: it's removed here either way).
      try {
        const t = unseal<Tokens>(row.tokens);
        await fetchImpl(`${API}/oauth/revoke`, { method: "POST", headers: { authorization: basic(), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: t.refresh }).toString() });
      } catch { /* removed locally */ }
    }
    return { connected: false };
  });

  app.post("/v1/admin/social/canva/edit", { preHandler: requireAdmin }, async (req) => {
    const b = RefZ.extend({ media: z.enum(["image", "video"]).optional() }).parse(req.body);
    return startEdit(db, req.user!.id, b, b.media);
  });

  // Canva's Return button lands on the web app (/admin/social/canva-return), which posts the link here.
  app.post("/v1/admin/social/canva/return", { preHandler: requireAdmin }, async (req) => {
    const { correlationJwt } = z.object({ correlationJwt: z.string().min(20).max(4000) }).parse(req.body);
    const c = await verifyReturn(correlationJwt);
    if (!/^[0-9a-f]{32}$/.test(c.correlationState)) throw forbidden("That link from Canva isn't valid");
    const id = c.correlationState.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
    const row = await db.one(`SELECT * FROM canva_designs WHERE id=$1`, [id]);
    if (!row || row.design_id !== c.designId) throw notFound("Canva design");
    if (row.user_id !== req.user!.id) throw forbidden("This design was opened from another staff member's Canva. They can bring it back");
    return bringBack(db, row);
  });

  // Without the Return button (or later on): export the latest Canva design opened for this post or library design.
  app.post("/v1/admin/social/canva/sync", { preHandler: requireAdmin }, async (req) => {
    const b = RefZ.extend({ media: z.enum(["image", "video"]).optional() }).parse(req.body);
    const row = await db.one(
      `SELECT * FROM canva_designs WHERE ref_kind=$1 AND ref_id=$2 AND user_id=$3 AND design_id IS NOT NULL AND ($4::text IS NULL OR media=$4) ORDER BY created_at DESC LIMIT 1`,
      [b.kind, b.id, req.user!.id, b.media ?? null]);
    if (!row) throw notFound("A Canva design you opened for this");
    await loadRef(db, b);
    return bringBack(db, row);
  });
}
