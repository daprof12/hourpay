import { config } from "../../config.js";
import type { Db } from "../../db.js";
import { accessToken, cred, platformRequest as req } from "./accounts.js";
import { lagosDay, type Platform } from "./content.js";

/**
 * Reads how our published posts did, and follower counts, from each connected account (read-only calls with the
 * tokens connected in Channels). Telegram, Google Business Profile and WhatsApp report nothing per post: for those
 * (and for every platform) our own tracked-link clicks are counted in tracking.ts.
 */
export interface PostMetrics { impressions?: number; reach?: number; views?: number; likes?: number; comments?: number; shares?: number; saves?: number; clicks?: number; videoId?: string }

const graph = (p: string) => `https://graph.facebook.com/${config.social.graphVersion}/${p}`;
const n = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));
/** Graph-style insights: [{name, values:[{value}]}] or [{name, total_value:{value}}]. */
const insight = (rows: any[] | undefined, name: string) => n(rows?.find((r) => r.name === name)?.values?.[0]?.value ?? rows?.find((r) => r.name === name)?.total_value?.value);
const li = (token: string) => ({ authorization: `Bearer ${token}`, "linkedin-version": config.social.linkedinVersion, "x-restli-protocol-version": "2.0.0" });
const clean = (m: PostMetrics) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined && !(typeof v === "number" && Number.isNaN(v)))) as PostMetrics;

/** Metrics for one published post, or null where the platform has none. */
export async function fetchPostMetrics(platform: Platform, externalId: string, prev?: PostMetrics | null): Promise<PostMetrics | null> {
  const c = cred(platform);
  if (!c || !externalId) return null;
  switch (platform) {
    case "facebook": {
      const d = (await req(graph(`${externalId}?fields=shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),insights.metric(post_impressions,post_impressions_unique,post_clicks)&access_token=${encodeURIComponent(c.token!)}`))).data;
      const ins = d.insights?.data;
      return clean({ impressions: insight(ins, "post_impressions"), reach: insight(ins, "post_impressions_unique"), clicks: insight(ins, "post_clicks"),
        likes: n(d.reactions?.summary?.total_count), comments: n(d.comments?.summary?.total_count), shares: n(d.shares?.count ?? 0) });
    }
    case "instagram": {
      const d = (await req(graph(`${externalId}/insights?metric=reach,likes,comments,shares,saved,views&access_token=${encodeURIComponent(c.token!)}`))).data.data;
      return clean({ reach: insight(d, "reach"), views: insight(d, "views"), likes: insight(d, "likes"), comments: insight(d, "comments"), shares: insight(d, "shares"), saves: insight(d, "saved") });
    }
    case "threads": {
      const d = (await req(`https://graph.threads.net/v1.0/${externalId}/insights?metric=views,likes,replies,reposts,quotes,shares&access_token=${encodeURIComponent(c.token!)}`)).data.data;
      return clean({ views: insight(d, "views"), likes: insight(d, "likes"), comments: insight(d, "replies"), shares: (insight(d, "reposts") ?? 0) + (insight(d, "quotes") ?? 0) + (insight(d, "shares") ?? 0) });
    }
    case "linkedin": {
      const kind = externalId.includes(":ugcPost:") ? "ugcPosts" : "shares";
      const url = `https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(c.id!)}&${kind}=List(${encodeURIComponent(externalId)})`;
      const t = (await req(url, { headers: li(c.token!) })).data.elements?.[0]?.totalShareStatistics ?? {};
      return clean({ impressions: n(t.impressionCount), reach: n(t.uniqueImpressionsCount), clicks: n(t.clickCount), likes: n(t.likeCount), comments: n(t.commentCount), shares: n(t.shareCount) });
    }
    case "x": {
      const m = (await req(`https://api.x.com/2/tweets/${externalId}?tweet.fields=public_metrics`, { headers: { authorization: `Bearer ${await accessToken("x")}` } })).data.data.public_metrics ?? {};
      return clean({ impressions: n(m.impression_count), likes: n(m.like_count), comments: n(m.reply_count), shares: (n(m.retweet_count) ?? 0) + (n(m.quote_count) ?? 0), saves: n(m.bookmark_count) });
    }
    case "youtube": {
      const s = (await req(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(externalId)}`, { headers: { authorization: `Bearer ${await accessToken("youtube")}` } })).data.items?.[0]?.statistics ?? {};
      return clean({ views: n(s.viewCount), likes: n(s.likeCount), comments: n(s.commentCount) });
    }
    case "tiktok": {
      const h = { authorization: `Bearer ${await accessToken("tiktok")}` };
      let videoId = prev?.videoId;
      if (!videoId) {
        const st = (await req("https://open.tiktokapis.com/v2/post/publish/status/fetch/", { method: "POST", headers: h, json: { publish_id: externalId } })).data.data;
        videoId = st?.publicaly_available_post_id?.[0] ? String(st.publicaly_available_post_id[0]) : undefined;
        if (!videoId) return null; // still processing, or posted privately
      }
      const v = (await req("https://open.tiktokapis.com/v2/video/query/?fields=id,view_count,like_count,comment_count,share_count", { method: "POST", headers: h, json: { filters: { video_ids: [videoId] } } })).data.data?.videos?.[0] ?? {};
      return clean({ videoId, views: n(v.view_count), likes: n(v.like_count), comments: n(v.comment_count), shares: n(v.share_count) });
    }
    default: return null;
  }
}

/** Follower count for a connected account, or null. */
export async function fetchFollowers(platform: Platform): Promise<number | null> {
  const c = cred(platform);
  if (!c) return null;
  switch (platform) {
    case "facebook": return n((await req(graph(`${c.id}?fields=followers_count&access_token=${encodeURIComponent(c.token!)}`))).data.followers_count) ?? null;
    case "instagram": return n((await req(graph(`${c.id}?fields=followers_count&access_token=${encodeURIComponent(c.token!)}`))).data.followers_count) ?? null;
    case "threads": return insight((await req(`https://graph.threads.net/v1.0/${c.id}/threads_insights?metric=followers_count&access_token=${encodeURIComponent(c.token!)}`)).data.data, "followers_count") ?? null;
    case "linkedin": return n((await req(`https://api.linkedin.com/rest/networkSizes/${encodeURIComponent(c.id!)}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`, { headers: li(c.token!) })).data.firstDegreeSize) ?? null;
    case "x": return n((await req("https://api.x.com/2/users/me?user.fields=public_metrics", { headers: { authorization: `Bearer ${await accessToken("x")}` } })).data.data.public_metrics?.followers_count) ?? null;
    case "youtube": return n((await req("https://www.googleapis.com/youtube/v3/channels?part=statistics&mine=true", { headers: { authorization: `Bearer ${await accessToken("youtube")}` } })).data.items?.[0]?.statistics?.subscriberCount) ?? null;
    case "tiktok": return n((await req("https://open.tiktokapis.com/v2/user/info/?fields=follower_count", { headers: { authorization: `Bearer ${await accessToken("tiktok")}` } })).data.data?.user?.follower_count) ?? null;
    case "telegram": return n((await req(`https://api.telegram.org/bot${c.token}/getChatMemberCount?chat_id=${encodeURIComponent(c.id!)}`)).data.result) ?? null;
    default: return null;
  }
}

let lastSync = 0;
/**
 * Refresh results for posts published in the last 30 days (each at most every 6 hours; older than a week, daily) and
 * today's follower counts. Runs with the social sweep, at most hourly unless forced.
 */
export async function syncMetrics(db: Db, opts: { force?: boolean; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  if (!opts.force && now.getTime() - lastSync < 60 * 60_000) return { ran: false, posts: 0, failed: 0, followers: 0 };
  lastSync = now.getTime();
  const due = await db.query(
    `SELECT id, platform, external_id, metrics FROM social_posts
      WHERE status='published' AND external_id IS NOT NULL AND published_at > $1::timestamptz - interval '30 days'
        AND platform NOT IN ('telegram','google_business','whatsapp')
        AND (metrics_at IS NULL OR metrics_at < $1::timestamptz - CASE WHEN published_at > $1::timestamptz - interval '7 days' THEN interval '6 hours' ELSE interval '24 hours' END)
      ORDER BY metrics_at NULLS FIRST LIMIT 60`, [now.toISOString()]);
  let posts = 0, failed = 0, followers = 0;
  for (const p of due) {
    try {
      const m = await fetchPostMetrics(p.platform, p.external_id, p.metrics);
      if (!m) continue;
      await db.query(`UPDATE social_posts SET metrics=$2, metrics_at=now(), metrics_error=NULL WHERE id=$1`, [p.id, JSON.stringify(m)]);
      posts++;
    } catch (e) {
      failed++;
      await db.query(`UPDATE social_posts SET metrics_at=now(), metrics_error=$2 WHERE id=$1`, [p.id, (e as Error).message.slice(0, 300)]);
    }
  }
  const day = lagosDay(now);
  const have = new Set((await db.query(`SELECT platform FROM social_account_stats WHERE day=$1`, [day])).map((r) => r.platform));
  for (const platform of ["facebook", "instagram", "threads", "linkedin", "x", "youtube", "tiktok", "telegram"] as Platform[]) {
    if (have.has(platform) || !cred(platform)) continue;
    try {
      const f = await fetchFollowers(platform);
      if (f === null) continue;
      await db.query(`INSERT INTO social_account_stats (platform, day, followers) VALUES ($1,$2,$3) ON CONFLICT (platform, day) DO UPDATE SET followers=$3`, [platform, day, f]);
      followers++;
    } catch { /* missing read permission: shown on the Insights page as "no data" */ }
  }
  return { ran: true, posts, failed, followers };
}
export const resetMetricsThrottle = () => { lastSync = 0; };
