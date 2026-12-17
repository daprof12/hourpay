import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { z } from "zod";
import type { Db, Q } from "../../db.js";
import { config } from "../../config.js";
import { bad, conflict, notFound } from "../../lib/util.js";
import { requireAdmin } from "../auth.js";
import {
  COUNTDOWN, LIBRARY, PLATFORMS, PLATFORM_KEYS, countdownPost, customPost, dailyJobsPost, jobPost, lagosDay, libraryPost, openJobs, payLabel, skillPost,
  type Platform,
} from "./content.js";
import { FORMATS, hasFfmpeg, renderCard, type Format } from "./cards.js";
import { clipJpg } from "./video.js";
import { checkCard, checkVideo, designImage, designVideo, editorInfo, editorRoutes, imageCount, isCanvaVideo } from "./editor.js";
import { canvaRoutes } from "./canva.js";
import { publisher } from "./publishers.js";
import { growthRoutes } from "./insights.js";
import { trackPost } from "./tracking.js";
import { ConnectError, accountStatus, connectWithToken, disconnect, finishSignIn, initAccounts, pickAccount, pickChoices, startSignIn, testAccount } from "./accounts.js";
import { AUDIENCES, BRAND_RULES, brandGuard, buildDesign, figuresFor, remixDesigns, seedKit } from "./kit.js";
import { canGenerateCopy, generateDesigns } from "../ai.js";
import { generateJobDesigns, generateLaunchDesigns, matchLabel } from "./generate-data.js";
import { CONTENT_TYPES, CONTENT_TYPE_KEYS, GENERATABLE, contentTypeLabel, contentTypeOf, hasPlaceholder } from "./content-types.js";

/** A social_library row as the API returns it. */
const libView = (r: any) => {
  const c = r.card ?? {};
  const frames = c.video?.frames ?? [];
  return {
    id: r.id, key: r.key, title: r.title, audience: r.audience, language: r.language, pillar: r.pillar, captionShort: r.caption_short, captionLong: r.caption_long,
    card: c, source: r.source, status: r.status, flags: r.flags ?? [], uses: r.uses, createdAt: r.created_at, edited: !!r.edited_at, contentType: contentTypeOf(c, r.pillar),
    format: c.format ?? (c.template === "carousel" ? "portrait" : "square"), slides: c.template === "carousel" ? (c.slides?.length ?? 1) : 1,
    frames: frames.length, seconds: frames.reduce((t: number, f: any) => t + Number(f.seconds ?? 0), 0), voiceover: c.video?.voiceover ?? null,
    use: c.use ?? "post", placeholders: hasPlaceholder(c, r.caption_short, r.caption_long),
    previewUrl: `/v1/social/preview/library/${r.key}`, videoUrl: frames.length || isCanvaVideo(r.custom_media) ? `/v1/social/preview/video/${r.key}.mp4` : null,
    video: c.video ?? null, editor: editorInfo(c), customMedia: customView(r.custom_media),
    ...(r.custom_media?.images?.length ? { slides: r.custom_media.images.length } : {}),
  };
};
/** Where a design came back from Canva: shown on the card, with "Use the Hourpay design" to switch back. */
const customView = (cm: any) => (cm ? { source: cm.source, kind: cm.kind, designId: cm.designId, at: cm.at, pages: cm.images?.length ?? 0 } : null);
const libRow = (r: any) => ({ key: r.key, short: r.caption_short, long: r.caption_long, card: { ...r.card, contentType: contentTypeOf(r.card, r.pillar) } });

const audit = (q: Q, actor: string, action: string, target: string, detail?: object) =>
  q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,$2,$3,$4)`, [actor, action, target, detail ? JSON.stringify(detail) : null]);

const mediaUrl = (id: string, ext: "jpg" | "mp4") => `${config.social.mediaBaseUrl}/v1/social/${ext === "jpg" ? "cards" : "media"}/${id}.${ext}`;

/** Days from today (Lagos) to the launch date; null if no launch date is set. */
export function daysToLaunch(now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(config.social.launchDate)) return null;
  return Math.round((Date.parse(`${config.social.launchDate}T00:00:00Z`) - Date.parse(`${lagosDay(now)}T00:00:00Z`)) / 86_400_000);
}
const lagosHHMM = (now: Date) => new Date(now.getTime() + 3_600_000).toISOString().slice(11, 16);

interface NewPost { kind: string; platform: Platform; caption: string; link?: string | null; card?: object | null; video?: object | null; batch?: string; status: "draft" | "scheduled"; scheduledAt?: Date; createdBy?: string | null }
async function insertPost(q: Q, p: NewPost) {
  // Storyboards only where video is posted: TikTok and Shorts (video only), Instagram (Reels, optional).
  if (PLATFORMS[p.platform].media !== "video" && p.platform !== "instagram") p = { ...p, video: null };
  const media = PLATFORMS[p.platform].media === "video" && p.video ? "video" : p.card ? "image" : "text";
  const row = await q.one(
    `INSERT INTO social_posts (kind, platform, status, caption, link, card, media, video, batch, scheduled_at, created_by, approved_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::timestamptz, now()),$11::uuid, CASE WHEN $3::text='scheduled' THEN $11::uuid END)
     ON CONFLICT (batch, platform) WHERE batch IS NOT NULL DO NOTHING RETURNING *`,
    [p.kind, p.platform, p.status, p.caption, p.link ?? null, p.card ? JSON.stringify(p.card) : null, media, p.video ? JSON.stringify(p.video) : null,
      p.batch ?? null, p.scheduledAt ?? null, p.createdBy ?? null]);
  return row ? trackPost(q, row) : row; // the link becomes a tracked /s/ link
}

/**
 * The daily autopilot: after each channel's post time (Lagos), queue today's jobs digest and, near launch, the countdown
 * card. One per channel per day (unique batch). Channels on auto-publish go straight to the queue; the rest wait for
 * approval in Admin → Social.
 */
export async function runAutopilot(db: Db, now = new Date(), opts: { force?: boolean; actor?: string } = {}) {
  if (!config.social.autopilot && !opts.force) return { created: 0 };
  const channels = await db.query(`SELECT * FROM social_channels WHERE enabled`);
  const day = lagosDay(now);
  const due = channels.filter((c) => opts.force || lagosHHMM(now) >= c.post_time);
  if (!due.length) return { created: 0 };
  let created = 0;
  const jobs = due.some((c) => c.daily_jobs) ? await openJobs(db) : [];
  const left = daysToLaunch(now);
  for (const c of due) {
    const p = c.platform as Platform;
    const status = c.auto_publish ? "scheduled" : "draft";
    if (c.daily_jobs && jobs.length) {
      const d = dailyJobsPost(p, jobs, day);
      if (await insertPost(db, { kind: "daily_jobs", platform: p, ...d, batch: `daily:${day}`, status, createdBy: opts.actor })) created++;
    }
    if (c.countdown && left !== null && left >= 0 && left < COUNTDOWN.length) {
      const d = countdownPost(p, left)!;
      if (await insertPost(db, { kind: "countdown", platform: p, ...d, batch: `countdown:${day}`, status, createdBy: opts.actor })) created++;
    }
  }
  return { created, jobs: jobs.length, daysToLaunch: left };
}

/** Publish approved posts that are due, on platforms that have a token. Retries 3 times, 10 minutes apart. */
export async function publishDue(db: Db, now = new Date()) {
  const ready = PLATFORM_KEYS.filter((p) => publisher(p).configured());
  if (!ready.length) return { published: 0, failed: 0 };
  const due = await db.query(
    `UPDATE social_posts SET status='publishing', updated_at=now()
      WHERE id IN (SELECT id FROM social_posts WHERE status='scheduled' AND scheduled_at <= $1 AND platform = ANY($2::text[]) ORDER BY scheduled_at LIMIT 10)
      RETURNING *`, [now, ready]);
  let published = 0, failed = 0;
  for (const post of due) {
    const r = await publishOne(db, post);
    if (r.ok) published++; else failed++;
  }
  return { published, failed };
}

async function publishOne(db: Db, post: any): Promise<{ ok: boolean; error?: string }> {
  const pub = publisher(post.platform);
  try {
    let videoPath: string | undefined;
    if (pub.needs === "video" || (post.media === "video" && post.platform === "instagram")) {
      videoPath = (await designVideo(post.id, post.video, post.card, post.custom_media)) ?? undefined;
      if (!videoPath) throw new Error(`${PLATFORMS[post.platform as Platform].label} needs a video, and this post has no storyboard`);
    }
    const out = await pub.publish({
      id: post.id, caption: post.caption, link: post.link, title: titleOf(post),
      imageUrl: mediaUrl(post.id, "jpg"), imageBytes: () => designImage({ card: post.card ?? { template: "statement", headline: titleOf(post) }, custom_media: post.custom_media }, "jpg"),
      videoPath, videoUrl: videoPath ? mediaUrl(post.id, "mp4") : undefined,
    });
    await db.query(`UPDATE social_posts SET status='published', published_at=now(), external_id=$2, external_url=$3, error=NULL, attempts=attempts+1, updated_at=now() WHERE id=$1`,
      [post.id, out.externalId, out.url ?? null]);
    return { ok: true };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await db.query(
      `UPDATE social_posts SET attempts=attempts+1, error=$2, updated_at=now(),
              status = CASE WHEN attempts+1 >= 3 THEN 'failed' ELSE 'scheduled' END,
              scheduled_at = now() + (attempts+1) * interval '10 minutes'
        WHERE id=$1`, [post.id, msg]);
    return { ok: false, error: msg };
  }
}
const titleOf = (p: any) => {
  const c = p.card ?? {};
  return String(c.headline ?? (c.template === "jobs" ? `${c.total} paid jobs near you today` : c.title ?? c.skill ?? "Hourpay")).replace(/\n/g, " ").slice(0, 90);
};

const view = (p: any) => ({
  id: p.id, kind: p.kind, platform: p.platform, platformLabel: PLATFORMS[p.platform as Platform]?.label ?? p.platform, status: p.status, contentType: contentTypeOf(p.card),
  caption: p.caption, link: p.link, media: p.media, hasVideo: !!p.video, video: p.video, batch: p.batch,
  imageUrl: p.card || p.custom_media?.images?.length ? `/v1/social/cards/${p.id}.jpg` : null, slides: imageCount(p), videoUrl: p.video || isCanvaVideo(p.custom_media) ? `/v1/social/media/${p.id}.mp4` : null,
  card: p.card, editor: editorInfo(p.card), customMedia: customView(p.custom_media),
  format: p.card?.format && p.card.format in FORMATS ? p.card.format : p.card?.template === "carousel" ? "portrait" : "square", frames: p.video?.frames?.length ?? 0,
  scheduledAt: p.scheduled_at, publishedAt: p.published_at, externalUrl: p.external_url, error: p.error, attempts: p.attempts,
  manual: !publisher(p.platform).configured(), createdAt: p.created_at,
});

const PlatformZ = z.enum(PLATFORM_KEYS as [Platform, ...Platform[]]);

export const GenerateLibraryZ = z.object({
  audience: z.enum(AUDIENCES), language: z.enum(["en", "pcm"]).default("en"), count: z.number().int().min(1).max(6).default(3),
  type: z.enum(GENERATABLE).default("promo"),
  brief: z.string().max(1000).optional(), angle: z.string().max(300).optional(), // angle: the older one-line form of brief
});
/** Generate designs into the library as "Needs approval" (the Kit library and Queue panels, and approved Claude actions). */
export async function generateLibrary(db: Db, b: z.infer<typeof GenerateLibraryZ>, by: string) {
  const brief = [b.brief, b.angle].filter(Boolean).join("\n") || undefined;
  // Jobs and the countdown come from our own data (live jobs, the countdown plan), not from Claude.
  if (b.type === "jobs" || b.type === "launch") {
    const r = b.type === "jobs" ? await generateJobDesigns(db, brief ?? "", b.count) : { made: generateLaunchDesigns(brief ?? "", daysToLaunch(), b.count), match: null };
    if (!r.made.length) {
      const m = r.match!, { skill, area } = matchLabel(m);
      throw conflict("no_matching_jobs", `There are no open ${skill ? `${skill} ` : m.words.length ? `"${m.words.join(" ")}" ` : ""}jobs${area ? ` in ${area}` : ""} on Hourpay right now, so nothing was made.${!m.skills.length && !m.areas.length && !m.words.length ? "" : " Try a nearby area or another skill."}`);
    }
    const out = [];
    for (const p of r.made) {
      const key = `gen_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      out.push(libView(await db.one(
        `INSERT INTO social_library (key, title, audience, language, pillar, caption_short, caption_long, card, source, status, flags, created_by)
         VALUES ($1,$2,$3,$4,$9,$5,$6,$7,'data','pending','{}',$8) RETURNING *`,
        [key, p.title.slice(0, 120), b.audience, b.language, p.short, p.long, JSON.stringify(p.card), by, `Generated · ${contentTypeLabel(b.type)}`])));
    }
    const m = r.match;
    await audit(db, by, "social.library_generate", b.audience, { type: b.type, count: out.length, source: "data", brief: brief?.slice(0, 200), ...(m ? { jobs: m.jobs.length } : {}) });
    return { source: "data", items: out, ...(m ? { matched: { skills: m.skills.map((s) => s.name), areas: m.areas, jobs: m.jobs.length } } : {}) };
  }
  const examples = (await db.query(
    `SELECT caption_short, card, pillar FROM social_library WHERE status='active' AND language=$2 AND (audience=$1 OR audience='everyone') ORDER BY source='kit' DESC, uses DESC LIMIT 80`,
    [b.audience, b.language])).sort((x, y) => Number(contentTypeOf(y.card, y.pillar) === b.type) - Number(contentTypeOf(x.card, x.pillar) === b.type)).slice(0, 8);
  const hint = CONTENT_TYPES.find((t) => t.key === b.type)!.hint;
  const ai = await generateDesigns({ brandRules: BRAND_RULES, audience: b.audience, language: b.language, angle: b.angle, brief, type: b.type, typeHint: hint,
    figures: figuresFor(b.type), examples: examples.map((e) => e.caption_short), count: b.count });
  const made = ai
    ? ai.flatMap((g, i) => {
        const card = buildDesign(b.type, g, i);
        // the brand check reads every word Claude wrote for the card (the figures and chart data come from the kit)
        const words = [g.eyebrow, g.headline, g.body, g.button, g.skill, g.voiceover, ...(g.items ?? []), ...(g.frames ?? []), ...(g.slides ?? []).flatMap((s) => [s.headline, s.body])].filter(Boolean).join("\n").replace(/\*/g, "");
        return card ? [{ title: g.title || contentTypeLabel(b.type), short: g.captionShort, long: g.captionLong, card, source: "ai", words }] : [];
      })
    : remixDesigns(b.type, b.audience, b.language, b.count).map((p) => ({ title: p.title, short: p.short, long: p.long, card: p.card, source: "template", words: "" }));
  if (ai && !made.length) throw conflict("nothing_usable", "Claude's drafts were missing what this content type needs. Try again, or describe it differently.");
  const out = [];
  for (const p of made) {
    const flags = [...new Set([...brandGuard(p.short, { social: true }), ...brandGuard(p.long, { social: true }), ...(p.words ? brandGuard(p.words) : [])])];
    const key = `gen_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    out.push(libView(await db.one(
      `INSERT INTO social_library (key, title, audience, language, pillar, caption_short, caption_long, card, source, status, flags, created_by)
       VALUES ($1,$2,$3,$4,$11,$5,$6,$7,$8,'pending',$9,$10) RETURNING *`,
      [key, p.title.slice(0, 120), b.audience, b.language, p.short, p.long, JSON.stringify(p.card), p.source, flags, by, `Generated · ${contentTypeLabel(b.type)}`])));
  }
  await audit(db, by, "social.library_generate", b.audience, { type: b.type, count: out.length, source: ai ? "ai" : "template", brief: brief?.slice(0, 200) });
  return { source: ai ? "ai" : "template", items: out };
}

export function socialRoutes(app: FastifyInstance, db: Db) {
  growthRoutes(app, db);
  editorRoutes(app, db);
  canvaRoutes(app, db);
  // The social kit's sample posts are always in the library (new kit posts appear on the next start).
  app.addHook("onReady", async () => { await initAccounts(db); await seedKit(db); });

  // The kit library: sample posts from the social kit, and variants Claude writes (they wait for approval).
  app.get("/v1/admin/social/library", { preHandler: requireAdmin }, async (req) => {
    const f = z.object({ status: z.enum(["active", "pending", "archived"]).optional(), audience: z.string().max(20).optional(), language: z.enum(["en", "pcm"]).optional(), type: z.enum(CONTENT_TYPE_KEYS).optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT * FROM social_library WHERE status=COALESCE($1,'active') AND ($2::text IS NULL OR audience=$2) AND ($3::text IS NULL OR language=$3)
        ORDER BY CASE source WHEN 'kit' THEN 0 ELSE 1 END, created_at DESC LIMIT 300`, [f.status ?? null, f.audience ?? null, f.language ?? null]);
    const counts = await db.query(`SELECT status, count(*)::int AS n FROM social_library GROUP BY status`);
    const items = rows.map(libView);
    const typeCounts: Record<string, number> = {};
    for (const i of items) typeCounts[i.contentType] = (typeCounts[i.contentType] ?? 0) + 1;
    return { items: f.type ? items.filter((i) => i.contentType === f.type) : items, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), typeCounts, types: CONTENT_TYPES, aiEnabled: canGenerateCopy() };
  });

  app.post("/v1/admin/social/library/generate", { preHandler: requireAdmin }, async (req) => generateLibrary(db, GenerateLibraryZ.parse(req.body), req.user!.id));

  // Edit, approve (pending → active) or archive a library post. Approving re-runs the brand check.
  app.patch("/v1/admin/social/library/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({
      title: z.string().min(2).max(120).optional(), captionShort: z.string().min(3).max(500).optional(), captionLong: z.string().min(3).max(3000).optional(),
      headline: z.string().min(1).max(90).optional(), sub: z.string().max(160).optional(), status: z.enum(["active", "archived"]).optional(),
      card: z.record(z.string(), z.any()).optional(), // any template's fields and style (the template itself can't change)
      design: z.literal("hourpay").optional(), // drop the Canva version and post the template again
    }).parse(req.body);
    if (b.card && JSON.stringify(b.card).length > 40_000) throw bad("That card is too big");
    const r = await db.one(`SELECT * FROM social_library WHERE id=$1`, [id]);
    if (!r) throw notFound("Library post");
    const card = await checkCard(db, { ...r.card, ...(b.card ?? {}), ...(b.headline !== undefined ? { headline: b.headline } : {}), ...(b.sub !== undefined ? { sub: b.sub } : {}), template: r.card.template }, r.card);
    const edited = [b.title, b.captionShort, b.captionLong, b.headline, b.sub, b.card].some((x) => x !== undefined);
    if (b.design === "hourpay") await db.query(`UPDATE social_library SET custom_media=NULL WHERE id=$1`, [id]);
    const short = b.captionShort ?? r.caption_short, long = b.captionLong ?? r.caption_long;
    const flags = r.source === "kit" ? [] : [...new Set([...brandGuard(short, { social: true }), ...brandGuard(long, { social: true })])];
    const row = await db.one(
      `UPDATE social_library SET title=$2, caption_short=$3, caption_long=$4, card=$5, status=COALESCE($6,status), flags=$7,
              approved_by = CASE WHEN $6::text='active' THEN $8::uuid ELSE approved_by END, edited_at = CASE WHEN $9 THEN now() ELSE edited_at END
       WHERE id=$1 RETURNING *`,
      [id, b.title ?? r.title, short, long, JSON.stringify(card), b.status ?? null, flags, req.user!.id, edited]);
    await audit(db, req.user!.id, `social.library_${b.status ?? "edit"}`, id);
    return libView(row);
  });
  /** Open jobs per area for the landing map: the area centre, rounded to ~1 km so no job's exact spot is shown. */
  const places = (jobs: { area: string; city: string; lat: number; lng: number }[]) => {
    const m = new Map<string, { area: string; city: string; count: number; lat: number; lng: number }>();
    for (const j of jobs) {
      const k = `${j.city}|${j.area}`.toLowerCase();
      const p = m.get(k) ?? { area: j.area, city: j.city, count: 0, lat: 0, lng: 0 };
      p.lat += j.lat; p.lng += j.lng; p.count++;
      m.set(k, p);
    }
    return [...m.values()]
      .map((p) => ({ area: p.area, city: p.city, count: p.count, lat: Math.round((p.lat / p.count) * 100) / 100, lng: Math.round((p.lng / p.count) * 100) / 100 }))
      .sort((a, b) => b.count - a.count).slice(0, 40);
  };
  // Public (landing page): open jobs right now, with the same public-only fields the social posts use. Cached briefly.
  let landing: { at: number; body: unknown } | null = null;
  app.get("/v1/public/jobs", async (_req, reply) => {
    if (!landing || Date.now() - landing.at > 60_000) {
      const jobs = await openJobs(db, 200);
      const skills = await db.one(`SELECT count(*)::int AS n FROM categories WHERE slug <> 'custom'`);
      landing = {
        at: Date.now(),
        body: {
          total: jobs.length, skills: skills.n, areas: [...new Set(jobs.map((j) => j.area))].length, places: places(jobs),
          jobs: jobs.slice(0, 6).map((j) => ({ title: j.title, skill: j.skill, area: j.area, pay: payLabel(j), hours: j.payType === "fixed" ? "Fixed price" : `${j.hoursPerDay}h/day${j.days > 1 ? ` · ${j.days} days` : ""}`, startsAt: j.startsAt })),
        },
      };
    }
    reply.header("cache-control", "public, max-age=60");
    return landing.body;
  });

  // Public: platforms fetch the card image and the video from these URLs.
  app.get("/v1/social/cards/:file", async (req, reply) => {
    const m = /^([0-9a-f-]{36})\.(jpg|png|svg)$/.exec((req.params as any).file);
    if (!m) throw notFound("Card");
    const p = await db.one(`SELECT card, custom_media FROM social_posts WHERE id=$1`, [m[1]]);
    if (!p?.card && !p?.custom_media?.images?.length) throw notFound("Card");
    const format = (req.query as any)?.format === "story" ? "story" : "square";
    const slide = Math.max(0, Number((req.query as any)?.slide ?? 0) || 0);
    const type = m[2] as "jpg" | "png" | "svg";
    if ((req.query as any)?.download) reply.header("content-disposition", `attachment; filename="hourpay-post-${m[1].slice(0, 8)}${slide ? `-${slide + 1}` : ""}.${type}"`);
    reply.header("cache-control", "public, max-age=300").type(type === "svg" ? "image/svg+xml" : type === "png" ? "image/png" : "image/jpeg");
    if (p.custom_media?.images?.length && type === "svg") reply.type("image/png");
    return reply.send(await designImage(p, type, format, slide));
  });
  app.get("/v1/social/frames/:id/:i", async (req, reply) => {
    const { id, i } = z.object({ id: z.string().uuid(), i: z.coerce.number().int().min(0).max(20) }).parse(req.params);
    const p = await db.one(`SELECT video, card FROM social_posts WHERE id=$1`, [id]);
    const f = p?.video?.frames?.[i];
    if (!f) throw notFound("Frame");
    reply.header("cache-control", "public, max-age=300");
    return reply.type("image/jpeg").send(await clipJpg(f, i, p.card));
  });
  app.get("/v1/social/media/:file", async (req, reply) => {
    const m = /^([0-9a-f-]{36})\.mp4$/.exec((req.params as any).file);
    if (!m) throw notFound("Video");
    const p = await db.one(`SELECT id, video, card, custom_media FROM social_posts WHERE id=$1`, [m[1]]);
    const path = p ? await designVideo(p.id, p.video, p.card, p.custom_media) : null;
    if (!path || !existsSync(path)) throw notFound("Video");
    reply.header("cache-control", "public, max-age=3600").type("video/mp4");
    return reply.send(createReadStream(path));
  });
  // Preview of a library card (any slide of a carousel, any frame or the whole video of a storyboard) or a countdown day.
  // ?type=png|jpg (with &download=1) gives the file to post by hand or to set as a profile header.
  app.get("/v1/social/preview/:kind/:key", async (req, reply) => {
    const { kind, key } = req.params as { kind: string; key: string };
    const qy = (req.query ?? {}) as Record<string, string>;
    if (kind === "video") {
      const k = key.replace(/\.mp4$/, "");
      const lib = await db.one(`SELECT card, custom_media FROM social_library WHERE key=$1`, [k]);
      const hash = createHash("sha1").update(JSON.stringify(lib?.card?.video ?? null)).digest("hex").slice(0, 12);
      const path = lib ? await designVideo(`lib-${k.replace(/[^\w-]/g, "")}-${hash}`, lib.card?.video, lib.card, lib.custom_media) : null;
      if (!path) throw notFound("Video");
      reply.header("cache-control", "public, max-age=3600").type("video/mp4");
      if (qy.download) reply.header("content-disposition", `attachment; filename="hourpay-${k}.mp4"`);
      return reply.send(createReadStream(path));
    }
    const lib = kind === "library" ? await db.one(`SELECT card, custom_media FROM social_library WHERE key=$1`, [key]) : null;
    const card = kind === "library" ? lib?.card ?? LIBRARY[key]?.card : kind === "countdown" ? countdownPost("facebook", Number(key))?.card : null;
    if (!card) throw notFound("Preview");
    if (qy.frame !== undefined) {
      const i = Number(qy.frame), f = (card as any).video?.frames?.[i];
      if (!f) throw notFound("Frame");
      return reply.type("image/jpeg").send(await clipJpg(f, i, card as any));
    }
    const slide = Math.max(0, Number(qy.slide ?? 0) || 0);
    const type = qy.type === "png" ? "png" : qy.type === "jpg" ? "jpg" : "svg";
    const fmt = (qy.format && qy.format in FORMATS ? qy.format : "square") as Format;
    reply.type(type === "svg" ? "image/svg+xml" : type === "png" ? "image/png" : "image/jpeg");
    if (qy.download) reply.header("content-disposition", `attachment; filename="hourpay-${key}${imageCount({ card, custom_media: lib?.custom_media }) > 1 ? `-${slide + 1}` : ""}.${type === "svg" && lib?.custom_media?.images?.length ? "png" : type}"`);
    if (lib?.custom_media?.images?.length && type === "svg") reply.type("image/png");
    return reply.send(await designImage({ card, custom_media: lib?.custom_media }, type, fmt, slide));
  });

  app.get("/v1/admin/social", { preHandler: requireAdmin }, async () => {
    const channels = await db.query(`SELECT * FROM social_channels ORDER BY platform`);
    const counts = await db.query(`SELECT status, count(*)::int AS n FROM social_posts GROUP BY status`);
    const cats = await db.query(`SELECT slug, name FROM categories WHERE slug <> 'custom' ORDER BY name`);
    return {
      autopilot: config.social.autopilot, launchDate: config.social.launchDate || null, daysToLaunch: daysToLaunch(), ffmpeg: await hasFfmpeg(),
      channels: PLATFORM_KEYS.map((k) => {
        const c = channels.find((x) => x.platform === k);
        return {
          platform: k, label: PLATFORMS[k].label, media: PLATFORMS[k].media, limit: PLATFORMS[k].limit,
          connected: publisher(k).configured(), manualOnly: k === "whatsapp", ...accountStatus(k),
          enabled: !!c?.enabled, autoPublish: !!c?.auto_publish, dailyJobs: !!c?.daily_jobs, countdown: !!c?.countdown, postTime: c?.post_time ?? "08:00",
        };
      }),
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      library: (await db.query(`SELECT key, title, audience, language FROM social_library WHERE status='active' ORDER BY source, pillar, title`))
        .map((l) => ({ key: l.key, title: l.title, audience: l.audience, language: l.language })),
      aiEnabled: canGenerateCopy(), contentTypes: CONTENT_TYPES,
      countdown: COUNTDOWN.map((c, days) => ({ days, theme: c.theme })),
      categories: cats.map((c) => ({ slug: c.slug, name: c.name })),
    };
  });

  app.put("/v1/admin/social/channels/:platform", { preHandler: requireAdmin }, async (req) => {
    const platform = PlatformZ.parse((req.params as any).platform);
    const b = z.object({ enabled: z.boolean().optional(), autoPublish: z.boolean().optional(), dailyJobs: z.boolean().optional(), countdown: z.boolean().optional(), postTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional() }).parse(req.body);
    if (b.autoPublish && platform === "whatsapp") throw bad("WhatsApp Channels can only be posted by hand");
    await db.tx(async (q) => {
      await q.query(
        `UPDATE social_channels SET enabled=COALESCE($2,enabled), auto_publish=COALESCE($3,auto_publish), daily_jobs=COALESCE($4,daily_jobs),
                countdown=COALESCE($5,countdown), post_time=COALESCE($6,post_time), updated_at=now() WHERE platform=$1`,
        [platform, b.enabled ?? null, b.autoPublish ?? null, b.dailyJobs ?? null, b.countdown ?? null, b.postTime ?? null]);
      await audit(q, req.user!.id, "social.channel", platform, b);
    });
    return { ok: true };
  });

  // ---- Connect and disconnect accounts ---------------------------------------------------------------------------
  const connectErr = (e: unknown) => (e instanceof ConnectError ? bad(e.message) : e);
  /** Sign in with the platform: returns the platform's sign-in page; it sends the admin back to /v1/social/oauth/callback. */
  app.post("/v1/admin/social/channels/:platform/connect", { preHandler: requireAdmin }, async (req) => {
    const platform = PlatformZ.parse((req.params as any).platform);
    try { return { url: await startSignIn(platform, req.user!.id) }; } catch (e) { throw connectErr(e); }
  });
  /** Connect by pasting a token: it's checked with the platform before it's saved. */
  app.post("/v1/admin/social/channels/:platform/token", { preHandler: requireAdmin }, async (req) => {
    const platform = PlatformZ.parse((req.params as any).platform);
    const b = z.object({ id: z.string().max(200).optional(), token: z.string().max(4000).optional(), refresh: z.string().max(4000).optional() }).parse(req.body);
    try {
      const name = await connectWithToken(platform, b, req.user!.id);
      await audit(db, req.user!.id, "social.connect", platform, { method: "token", account: name });
      return { platform, name, ...accountStatus(platform) };
    } catch (e) { throw connectErr(e); }
  });
  app.post("/v1/admin/social/channels/:platform/test", { preHandler: requireAdmin }, async (req) => {
    const platform = PlatformZ.parse((req.params as any).platform);
    try { return { ok: true, name: await testAccount(platform) }; } catch (e) { throw connectErr(e); }
  });
  /** Disconnect: forget (and where possible revoke) the token. Auto-publish goes off; its posts become manual. */
  app.delete("/v1/admin/social/channels/:platform/account", { preHandler: requireAdmin }, async (req) => {
    const platform = PlatformZ.parse((req.params as any).platform);
    if (accountStatus(platform).account?.source === "env") throw conflict("from_env", "This account is set in the API's .env: remove it there and restart to disconnect it");
    const revoked = await disconnect(platform);
    await db.query(`UPDATE social_channels SET auto_publish=false, updated_at=now() WHERE platform=$1`, [platform]);
    await audit(db, req.user!.id, "social.disconnect", platform, { revoked });
    return { ok: true, revoked, ...accountStatus(platform) };
  });
  // Several Pages / organisations / locations: the admin picks one.
  app.get("/v1/admin/social/connect/pick/:pick", { preHandler: requireAdmin }, async (req) => {
    const r = await pickChoices(z.string().max(64).parse((req.params as any).pick), req.user!.id);
    if (!r) throw notFound("That choice (it expires after 15 minutes)");
    return r;
  });
  app.post("/v1/admin/social/connect/pick/:pick", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ accountId: z.string().min(1).max(200) }).parse(req.body);
    try {
      const r = await pickAccount(z.string().max(64).parse((req.params as any).pick), b.accountId, req.user!.id);
      await audit(db, req.user!.id, "social.connect", r.platform, { method: "oauth", account: r.name });
      return r;
    } catch (e) { throw connectErr(e); }
  });
  // The platform sends the admin's browser here after sign-in (no session: the single-use state ties it to the admin).
  app.get("/v1/social/oauth/callback", async (req, reply) => {
    const q = z.object({ state: z.string().max(100).optional(), code: z.string().max(2000).optional(), error: z.string().max(200).optional(), error_description: z.string().max(500).optional() }).parse(req.query ?? {});
    const { to, connected } = await finishSignIn(q);
    if (connected) await audit(db, connected.by, "social.connect", connected.platform, { method: "oauth", account: connected.name });
    reply.header("cache-control", "no-store");
    return reply.redirect(to);
  });

  app.get("/v1/admin/social/posts", { preHandler: requireAdmin }, async (req) => {
    const f = z.object({ status: z.string().max(20).optional(), platform: z.string().max(20).optional(), kind: z.string().max(20).optional(), type: z.enum(CONTENT_TYPE_KEYS).optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT * FROM social_posts WHERE ($1::text IS NULL OR status=$1) AND ($2::text IS NULL OR platform=$2) AND ($3::text IS NULL OR kind=$3)
        ORDER BY CASE status WHEN 'draft' THEN 0 WHEN 'failed' THEN 1 WHEN 'scheduled' THEN 2 WHEN 'publishing' THEN 3 ELSE 4 END, scheduled_at DESC LIMIT 150`,
      [f.status ?? null, f.platform ?? null, f.kind ?? null]);
    const out = rows.map(view);
    return f.type ? out.filter((p) => p.contentType === f.type) : out;
  });

  // Make posts by hand: a job, a skill spotlight, a library post, a countdown day or a custom caption, for chosen platforms.
  app.post("/v1/admin/social/posts", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({
      kind: z.enum(["daily_jobs", "job", "skill", "library", "countdown", "custom"]),
      platforms: z.array(PlatformZ).min(1),
      jobId: z.string().uuid().optional(), category: z.string().max(60).optional(), key: z.string().max(40).optional(),
      days: z.number().int().min(0).max(30).optional(), caption: z.string().min(3).max(5000).optional(), link: z.string().url().max(300).optional(),
      scheduledAt: z.string().datetime({ offset: true }).optional(), approve: z.boolean().optional(),
    }).parse(req.body);
    const jobs = b.kind === "daily_jobs" ? await openJobs(db) : b.kind === "job" ? (await openJobs(db, 200)).filter((j) => j.id === b.jobId) : [];
    if (b.kind === "daily_jobs" && !jobs.length) throw conflict("no_jobs", "There are no open jobs to post right now");
    if (b.kind === "job" && !jobs.length) throw notFound("Open job");
    const lib = b.kind === "library" ? await db.one(`SELECT * FROM social_library WHERE key=$1 AND status='active'`, [b.key ?? ""]) : null;
    if (b.kind === "library" && !lib) throw notFound("Library post (approve it first if it's new)");
    if (lib) {
      const use = lib.card?.use ?? "post";
      if (use !== "post") throw conflict("not_a_post", use === "profile" ? "This is a profile header: download it and set it on the profile" : use === "email" ? "This is an email header, not a post" : "This is a sample layout: the daily jobs post is made from real open jobs each morning");
      if (hasPlaceholder(lib.card, lib.caption_short, lib.caption_long)) throw conflict("placeholders", "Fill in the [bracketed] parts first (Edit), then post it");
    }
    if (b.kind === "custom" && !b.caption) throw bad("Write the caption");
    const out = [];
    for (const p of b.platforms) {
      const d =
        b.kind === "daily_jobs" ? dailyJobsPost(p, jobs)
        : b.kind === "job" ? jobPost(p, jobs[0])
        : b.kind === "skill" ? await skillPost(db, p, b.category ?? "")
        : b.kind === "library" ? libraryPost(p, libRow(lib))
        : b.kind === "countdown" ? countdownPost(p, b.days ?? 0)
        : customPost(p, b.caption!, b.link);
      if (!d) throw notFound(b.kind === "skill" ? "Skill" : "Content");
      const row = await insertPost(db, {
        kind: b.kind, platform: p, ...d, status: b.approve ? "scheduled" : "draft",
        scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : undefined, createdBy: req.user!.id,
      });
      // A library design edited in Canva is posted as the Canva version.
      if (row && lib?.custom_media) { await db.query(`UPDATE social_posts SET custom_media=$2 WHERE id=$1`, [row.id, JSON.stringify(lib.custom_media)]); row.custom_media = lib.custom_media; }
      out.push(view(row));
    }
    if (lib) await db.query(`UPDATE social_library SET uses=uses+1 WHERE id=$1`, [lib.id]);
    await audit(db, req.user!.id, "social.create", b.kind, { platforms: b.platforms });
    return out;
  });

  app.patch("/v1/admin/social/posts/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({
      caption: z.string().min(3).max(5000).optional(), scheduledAt: z.string().datetime({ offset: true }).optional(), action: z.enum(["approve", "unapprove", "skip", "retry"]).optional(),
      card: z.record(z.string(), z.any()).optional(), video: z.record(z.string(), z.any()).nullable().optional(), // the guided editor
      design: z.literal("hourpay").optional(), // drop the Canva version and post the template again
    }).parse(req.body);
    const p = await db.one(`SELECT * FROM social_posts WHERE id=$1`, [id]);
    if (!p) throw notFound("Post");
    if (["published", "publishing"].includes(p.status)) throw conflict("already_published", "This post has already gone out");
    if (b.caption) {
      const plat = p.platform as Platform;
      const len = plat === "x" ? b.caption.replace(/https?:\/\/\S+/g, "x".repeat(23)).length : [...b.caption].length;
      if (len > PLATFORMS[plat].limit) throw bad(`${PLATFORMS[plat].label} allows ${PLATFORMS[plat].limit} characters; this is ${len}`);
    }
    if (b.card !== undefined || b.video !== undefined || b.design) {
      if (!p.card && b.card) throw bad("This post has no design to edit");
      const card = b.card ? await checkCard(db, { ...b.card, template: p.card.template }, p.card) : p.card;
      const video = b.video === undefined ? p.video : b.video === null ? null : await checkVideo(db, b.video);
      if (b.video && !p.video && !["video"].includes(PLATFORMS[p.platform as Platform].media) && p.platform !== "instagram") throw bad(`${PLATFORMS[p.platform as Platform].label} posts don't take a video`);
      await db.query(`UPDATE social_posts SET card=$2, video=$3, custom_media = CASE WHEN $4 THEN NULL ELSE custom_media END, updated_at=now() WHERE id=$1`,
        [id, card ? JSON.stringify(card) : null, video ? JSON.stringify(video) : null, b.design === "hourpay"]);
      await audit(db, req.user!.id, b.design ? "social.design_reset" : "social.design_edit", id);
      Object.assign(p, { card, video, custom_media: b.design === "hourpay" ? null : p.custom_media });
    }
    const status = b.action === "approve" || b.action === "retry" ? "scheduled" : b.action === "unapprove" ? "draft" : b.action === "skip" ? "skipped" : p.status;
    const row = await db.one(
      `UPDATE social_posts SET caption=COALESCE($2,caption), scheduled_at=COALESCE($3,scheduled_at), status=$4,
              approved_by = CASE WHEN $4='scheduled' THEN $5 ELSE approved_by END,
              attempts = CASE WHEN $6 THEN 0 ELSE attempts END, error = CASE WHEN $6 THEN NULL ELSE error END, updated_at=now()
        WHERE id=$1 RETURNING *`,
      [id, b.caption ?? null, b.scheduledAt ? new Date(b.scheduledAt) : null, status, req.user!.id, b.action === "retry"]);
    if (b.action) await audit(db, req.user!.id, `social.${b.action}`, id);
    return view(row);
  });

  // Approve and send now. Manual platforms can't be sent from here.
  app.post("/v1/admin/social/posts/:id/publish", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const p = await db.one(`UPDATE social_posts SET status='publishing', approved_by=$2, updated_at=now() WHERE id=$1 AND status IN ('draft','scheduled','failed') RETURNING *`, [id, req.user!.id]);
    if (!p) throw conflict("not_publishable", "This post can't be published now");
    if (!publisher(p.platform).configured()) {
      await db.query(`UPDATE social_posts SET status='scheduled' WHERE id=$1`, [id]);
      throw conflict("manual_platform", `${PLATFORMS[p.platform as Platform].label} isn't connected. Post it by hand, then mark it as posted.`);
    }
    const r = await publishOne(db, p);
    await audit(db, req.user!.id, "social.publish", id, { ok: r.ok });
    const row = await db.one(`SELECT * FROM social_posts WHERE id=$1`, [id]);
    if (!r.ok) return { ...view(row), publishError: r.error };
    return view(row);
  });

  // Posted by hand (WhatsApp, or a platform without a token).
  app.post("/v1/admin/social/posts/:id/posted", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({ url: z.string().url().max(400).optional() }).parse(req.body ?? {});
    const row = await db.one(`UPDATE social_posts SET status='published', published_at=now(), external_url=$2, approved_by=$3, updated_at=now() WHERE id=$1 AND status IN ('draft','scheduled','failed') RETURNING *`, [id, b.url ?? null, req.user!.id]);
    if (!row) throw conflict("not_open", "This post isn't waiting to be posted");
    await audit(db, req.user!.id, "social.posted_manually", id);
    return view(row);
  });

  app.post("/v1/admin/social/autopilot/run", { preHandler: requireAdmin }, async (req) => {
    const r = await runAutopilot(db, new Date(), { force: true, actor: req.user!.id });
    await audit(db, req.user!.id, "social.autopilot_run", "autopilot", r);
    return r;
  });

  // Ads: plan and track campaigns per platform. Creating the ads themselves stays in each Ads Manager for now.
  const Campaign = z.object({
    name: z.string().min(2).max(120), platform: z.enum(["meta", "tiktok", "google", "youtube", "linkedin", "x", "snapchat"]),
    objective: z.enum(["awareness", "workers", "hirers", "students", "retarget"]), status: z.enum(["draft", "active", "paused", "ended"]).optional(),
    dailyBudgetKobo: z.number().int().min(0).max(1_000_000_000).optional(), startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), audience: z.string().max(400).nullable().optional(), postId: z.string().uuid().nullable().optional(),
    spendKobo: z.number().int().min(0).optional(), impressions: z.number().int().min(0).optional(), clicks: z.number().int().min(0).optional(), results: z.number().int().min(0).optional(),
    notes: z.string().max(1000).nullable().optional(),
  });
  const campaignView = (c: any) => {
    const spend = Number(c.spend_kobo), results = Number(c.results), clicks = Number(c.clicks), imp = Number(c.impressions);
    return {
      id: c.id, name: c.name, platform: c.platform, objective: c.objective, status: c.status, dailyBudgetKobo: Number(c.daily_budget_kobo),
      startsOn: c.starts_on ? lagosDay(new Date(c.starts_on)) : null, endsOn: c.ends_on ? lagosDay(new Date(c.ends_on)) : null,
      audience: c.audience, postId: c.post_id, notes: c.notes, spendKobo: spend, impressions: imp, clicks, results,
      ctr: imp ? clicks / imp : null, costPerResultKobo: results ? Math.round(spend / results) : null, costPerClickKobo: clicks ? Math.round(spend / clicks) : null,
    };
  };
  app.get("/v1/admin/social/campaigns", { preHandler: requireAdmin }, async () =>
    (await db.query(`SELECT * FROM social_campaigns ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, created_at DESC`)).map(campaignView));
  app.post("/v1/admin/social/campaigns", { preHandler: requireAdmin }, async (req) => {
    const b = Campaign.parse(req.body);
    const row = await db.one(
      `INSERT INTO social_campaigns (name, platform, objective, status, daily_budget_kobo, starts_on, ends_on, audience, post_id, notes)
       VALUES ($1,$2,$3,COALESCE($4,'draft'),COALESCE($5,0),$6,$7,$8,$9,$10) RETURNING *`,
      [b.name, b.platform, b.objective, b.status ?? null, b.dailyBudgetKobo ?? null, b.startsOn ?? null, b.endsOn ?? null, b.audience ?? null, b.postId ?? null, b.notes ?? null]);
    await audit(db, req.user!.id, "social.campaign_create", row.id);
    return campaignView(row);
  });
  app.patch("/v1/admin/social/campaigns/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = Campaign.partial().parse(req.body);
    const cols: Record<string, unknown> = {
      name: b.name, platform: b.platform, objective: b.objective, status: b.status, daily_budget_kobo: b.dailyBudgetKobo, starts_on: b.startsOn,
      ends_on: b.endsOn, audience: b.audience, post_id: b.postId, spend_kobo: b.spendKobo, impressions: b.impressions, clicks: b.clicks, results: b.results, notes: b.notes,
    };
    const set = Object.entries(cols).filter(([, v]) => v !== undefined);
    if (!set.length) throw bad("Nothing to change");
    const row = await db.one(`UPDATE social_campaigns SET ${set.map(([k], i) => `${k}=$${i + 2}`).join(", ")}, updated_at=now() WHERE id=$1 RETURNING *`, [id, ...set.map(([, v]) => v)]);
    if (!row) throw notFound("Campaign");
    await audit(db, req.user!.id, "social.campaign_update", id, b);
    return campaignView(row);
  });
}
