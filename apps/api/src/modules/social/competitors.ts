import { config } from "../../config.js";
import type { Db } from "../../db.js";
import { ConnectError, accessToken, cred, platformRequest as req } from "./accounts.js";
import { setCompetitorNames } from "./kit.js";

/**
 * Competitors' public numbers, for Claude to compare with ours. Read only through official APIs with our own connected
 * accounts (Instagram Business Discovery, YouTube Data API, X user lookup, a Facebook Page's public fields), never by
 * scraping; anything else staff note by hand. Their names are added to the brand guard, so no post ever names them.
 */
export interface CompetitorStats {
  followers?: number; posts?: number; views?: number; postsPerWeek?: number; avgLikes?: number; avgComments?: number; engagementRate?: number;
  recent?: { at: string; likes?: number; comments?: number; type?: string; caption?: string }[];
}
export const COMPETITOR_PLATFORMS = ["instagram", "youtube", "x", "facebook", "tiktok", "linkedin", "other"] as const;

const handleOf = (h: string) => h.trim().replace(/^@/, "").replace(/^https?:\/\/[^/]+\//, "").split(/[/?#]/)[0];
const perWeek = (dates: string[]) => {
  const t = dates.map((d) => Date.parse(d)).filter(Number.isFinite).sort((a, b) => a - b);
  if (t.length < 2) return undefined;
  const weeks = Math.max(1, (t[t.length - 1] - t[0]) / (7 * 86_400_000));
  return Math.round((t.length / weeks) * 10) / 10;
};
const avg = (xs: (number | undefined)[]) => { const v = xs.filter((x): x is number => typeof x === "number"); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : undefined; };

/** Read a competitor's public numbers through the matching official API. Throws ConnectError with what to do if it can't. */
export async function fetchCompetitor(platform: string, handle: string): Promise<CompetitorStats> {
  const h = handleOf(handle);
  if (!h) throw new ConnectError("Add their handle first");
  const need = (p: "instagram" | "youtube" | "x" | "facebook") => { if (!cred(p)) throw new ConnectError(`Connect your own ${p === "x" ? "X" : p[0].toUpperCase() + p.slice(1)} account in Channels to read public ${p === "x" ? "X" : p} numbers, or enter them by hand`); return cred(p)!; };
  switch (platform) {
    case "instagram": {
      const c = need("instagram");
      const f = `business_discovery.username(${h}){username,followers_count,media_count,media.limit(12){timestamp,like_count,comments_count,media_type,caption}}`;
      const d = (await req(`https://graph.facebook.com/${config.social.graphVersion}/${c.id}?fields=${encodeURIComponent(f)}&access_token=${encodeURIComponent(c.token!)}`)).data.business_discovery;
      const media = (d.media?.data ?? []) as any[];
      const avgLikes = avg(media.map((m) => m.like_count)), avgComments = avg(media.map((m) => m.comments_count));
      return {
        followers: d.followers_count, posts: d.media_count, postsPerWeek: perWeek(media.map((m) => m.timestamp)), avgLikes, avgComments,
        engagementRate: d.followers_count && avgLikes !== undefined ? Math.round((((avgLikes ?? 0) + (avgComments ?? 0)) / d.followers_count) * 10000) / 100 : undefined,
        recent: media.slice(0, 8).map((m) => ({ at: m.timestamp, likes: m.like_count, comments: m.comments_count, type: m.media_type, caption: String(m.caption ?? "").slice(0, 160) })),
      };
    }
    case "youtube": {
      need("youtube");
      const t = await accessToken("youtube");
      const ch = (await req(`https://www.googleapis.com/youtube/v3/channels?part=statistics&forHandle=${encodeURIComponent(h.startsWith("@") ? h : `@${h}`)}`, { headers: { authorization: `Bearer ${t}` } })).data.items?.[0];
      if (!ch) throw new ConnectError("No YouTube channel with that handle");
      return { followers: Number(ch.statistics.subscriberCount ?? 0), posts: Number(ch.statistics.videoCount ?? 0), views: Number(ch.statistics.viewCount ?? 0) };
    }
    case "x": {
      need("x");
      const u = (await req(`https://api.x.com/2/users/by/username/${encodeURIComponent(h)}?user.fields=public_metrics`, { headers: { authorization: `Bearer ${await accessToken("x")}` } })).data.data;
      if (!u) throw new ConnectError("No X account with that handle");
      return { followers: u.public_metrics?.followers_count, posts: u.public_metrics?.tweet_count };
    }
    case "facebook": {
      const c = need("facebook");
      const d = (await req(`https://graph.facebook.com/${config.social.graphVersion}/${encodeURIComponent(h)}?fields=followers_count,fan_count&access_token=${encodeURIComponent(c.token!)}`)).data;
      return { followers: d.followers_count ?? d.fan_count };
    }
    default: throw new ConnectError("There's no official API for this platform's public numbers: enter them by hand");
  }
}

export const competitorView = (r: any) => ({
  id: r.id, name: r.name, platform: r.platform, handle: r.handle, url: r.url, notes: r.notes, stats: r.stats ?? null,
  statsAt: r.stats_at, statsSource: r.stats_source, statsError: r.stats_error, canFetch: ["instagram", "youtube", "x", "facebook"].includes(r.platform), createdAt: r.created_at,
});

/** Keep the brand guard's competitor list in step with this table. */
export async function loadCompetitorNames(db: Db) {
  const rows = await db.query(`SELECT DISTINCT name, handle FROM social_competitors`);
  setCompetitorNames(rows.flatMap((r) => [r.name, r.handle ? handleOf(r.handle) : null]).filter((x): x is string => !!x && x.length >= 3));
}

/** Refresh every competitor that has an API, at most daily (called from the metrics sweep). */
export async function refreshCompetitors(db: Db, opts: { force?: boolean } = {}) {
  const rows = await db.query(`SELECT * FROM social_competitors WHERE platform IN ('instagram','youtube','x','facebook') AND handle IS NOT NULL
    AND ($1 OR stats_at IS NULL OR stats_at < now() - interval '24 hours') AND COALESCE(stats_source,'api') <> 'manual' LIMIT 30`, [!!opts.force]);
  for (const r of rows) {
    try {
      const s = await fetchCompetitor(r.platform, r.handle);
      await db.query(`UPDATE social_competitors SET stats=$2, stats_at=now(), stats_source='api', stats_error=NULL WHERE id=$1`, [r.id, JSON.stringify(s)]);
    } catch (e) {
      await db.query(`UPDATE social_competitors SET stats_at=now(), stats_error=$2 WHERE id=$1`, [r.id, (e as Error).message.slice(0, 300)]);
    }
  }
}
