import type { FastifyInstance } from "fastify";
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
import { hasFfmpeg, renderCard, renderVideo } from "./cards.js";
import { publisher } from "./publishers.js";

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
  return q.one(
    `INSERT INTO social_posts (kind, platform, status, caption, link, card, media, video, batch, scheduled_at, created_by, approved_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::timestamptz, now()),$11::uuid, CASE WHEN $3::text='scheduled' THEN $11::uuid END)
     ON CONFLICT (batch, platform) WHERE batch IS NOT NULL DO NOTHING RETURNING *`,
    [p.kind, p.platform, p.status, p.caption, p.link ?? null, p.card ? JSON.stringify(p.card) : null, media, p.video ? JSON.stringify(p.video) : null,
      p.batch ?? null, p.scheduledAt ?? null, p.createdBy ?? null]);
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
      if (!post.video?.frames?.length) throw new Error(`${PLATFORMS[post.platform as Platform].label} needs a video, and this post has no storyboard`);
      videoPath = await renderVideo(post.id, post.video.frames);
    }
    const out = await pub.publish({
      id: post.id, caption: post.caption, link: post.link, title: titleOf(post),
      imageUrl: mediaUrl(post.id, "jpg"), imageBytes: () => renderCard(post.card ?? { template: "statement", headline: titleOf(post) }, "jpg"),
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
  id: p.id, kind: p.kind, platform: p.platform, platformLabel: PLATFORMS[p.platform as Platform]?.label ?? p.platform, status: p.status,
  caption: p.caption, link: p.link, media: p.media, hasVideo: !!p.video, video: p.video, batch: p.batch,
  imageUrl: p.card ? `/v1/social/cards/${p.id}.jpg` : null, videoUrl: p.video ? `/v1/social/media/${p.id}.mp4` : null,
  scheduledAt: p.scheduled_at, publishedAt: p.published_at, externalUrl: p.external_url, error: p.error, attempts: p.attempts,
  manual: !publisher(p.platform).configured(), createdAt: p.created_at,
});

const PlatformZ = z.enum(PLATFORM_KEYS as [Platform, ...Platform[]]);

export function socialRoutes(app: FastifyInstance, db: Db) {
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
    const p = await db.one(`SELECT card FROM social_posts WHERE id=$1`, [m[1]]);
    if (!p?.card) throw notFound("Card");
    const format = (req.query as any)?.format === "story" ? "story" : "square";
    const type = m[2] as "jpg" | "png" | "svg";
    reply.header("cache-control", "public, max-age=300").type(type === "svg" ? "image/svg+xml" : type === "png" ? "image/png" : "image/jpeg");
    return reply.send(await renderCard(p.card, type, format));
  });
  app.get("/v1/social/media/:file", async (req, reply) => {
    const m = /^([0-9a-f-]{36})\.mp4$/.exec((req.params as any).file);
    if (!m) throw notFound("Video");
    const p = await db.one(`SELECT id, video FROM social_posts WHERE id=$1`, [m[1]]);
    if (!p?.video?.frames?.length) throw notFound("Video");
    const path = await renderVideo(p.id, p.video.frames);
    if (!existsSync(path)) throw notFound("Video");
    reply.header("cache-control", "public, max-age=3600").type("video/mp4");
    return reply.send(createReadStream(path));
  });
  // Preview of a library card or a countdown day, before anything is queued.
  app.get("/v1/social/preview/:kind/:key", async (req, reply) => {
    const { kind, key } = req.params as { kind: string; key: string };
    const card = kind === "library" ? LIBRARY[key]?.card : kind === "countdown" ? countdownPost("facebook", Number(key))?.card : null;
    if (!card) throw notFound("Preview");
    reply.type("image/svg+xml");
    return reply.send(await renderCard(card as any, "svg"));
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
          connected: publisher(k).configured(), manualOnly: k === "whatsapp",
          enabled: !!c?.enabled, autoPublish: !!c?.auto_publish, dailyJobs: !!c?.daily_jobs, countdown: !!c?.countdown, postTime: c?.post_time ?? "08:00",
        };
      }),
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      library: Object.entries(LIBRARY).map(([key, l]) => ({ key, title: l.title })),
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

  app.get("/v1/admin/social/posts", { preHandler: requireAdmin }, async (req) => {
    const f = z.object({ status: z.string().max(20).optional(), platform: z.string().max(20).optional(), kind: z.string().max(20).optional() }).parse(req.query ?? {});
    const rows = await db.query(
      `SELECT * FROM social_posts WHERE ($1::text IS NULL OR status=$1) AND ($2::text IS NULL OR platform=$2) AND ($3::text IS NULL OR kind=$3)
        ORDER BY CASE status WHEN 'draft' THEN 0 WHEN 'failed' THEN 1 WHEN 'scheduled' THEN 2 WHEN 'publishing' THEN 3 ELSE 4 END, scheduled_at DESC LIMIT 150`,
      [f.status ?? null, f.platform ?? null, f.kind ?? null]);
    return rows.map(view);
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
    if (b.kind === "library" && !LIBRARY[b.key ?? ""]) throw notFound("Library post");
    if (b.kind === "custom" && !b.caption) throw bad("Write the caption");
    const out = [];
    for (const p of b.platforms) {
      const d =
        b.kind === "daily_jobs" ? dailyJobsPost(p, jobs)
        : b.kind === "job" ? jobPost(p, jobs[0])
        : b.kind === "skill" ? await skillPost(db, p, b.category ?? "")
        : b.kind === "library" ? libraryPost(p, b.key!)
        : b.kind === "countdown" ? countdownPost(p, b.days ?? 0)
        : customPost(p, b.caption!, b.link);
      if (!d) throw notFound(b.kind === "skill" ? "Skill" : "Content");
      const row = await insertPost(db, {
        kind: b.kind, platform: p, ...d, status: b.approve ? "scheduled" : "draft",
        scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : undefined, createdBy: req.user!.id,
      });
      out.push(view(row));
    }
    await audit(db, req.user!.id, "social.create", b.kind, { platforms: b.platforms });
    return out;
  });

  app.patch("/v1/admin/social/posts/:id", { preHandler: requireAdmin }, async (req) => {
    const id = z.string().uuid().parse((req.params as any).id);
    const b = z.object({ caption: z.string().min(3).max(5000).optional(), scheduledAt: z.string().datetime({ offset: true }).optional(), action: z.enum(["approve", "unapprove", "skip", "retry"]).optional() }).parse(req.body);
    const p = await db.one(`SELECT * FROM social_posts WHERE id=$1`, [id]);
    if (!p) throw notFound("Post");
    if (["published", "publishing"].includes(p.status)) throw conflict("already_published", "This post has already gone out");
    if (b.caption) {
      const plat = p.platform as Platform;
      const len = plat === "x" ? b.caption.replace(/https?:\/\/\S+/g, "x".repeat(23)).length : [...b.caption].length;
      if (len > PLATFORMS[plat].limit) throw bad(`${PLATFORMS[plat].label} allows ${PLATFORMS[plat].limit} characters; this is ${len}`);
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
