import { readFile, stat } from "node:fs/promises";
import { config } from "../../config.js";
import type { Platform } from "./content.js";

/**
 * One publisher per platform. Each reads its token from config (env) and is "configured" only when it has one; without
 * it the post is manual (copy the caption, download the card, mark it as posted). WhatsApp Channels have no API.
 */
export interface PublishInput { id: string; caption: string; link: string | null; imageUrl: string; imageBytes: () => Promise<Buffer>; videoUrl?: string; videoPath?: string; title: string }
export interface Published { externalId: string; url?: string }
export interface Publisher { name: Platform; needs: "image" | "video" | "text"; configured(): boolean; publish(i: PublishInput): Promise<Published> }

type F = typeof fetch;
let fx: F = (...a) => fetch(...a);
/** Tests replace the network. */
export const setSocialFetch = (f: F | null) => { fx = f ?? ((...a) => fetch(...a)); };

class PlatformError extends Error {}
async function call(url: string, init: RequestInit & { json?: unknown; form?: Record<string, string> } = {}) {
  const headers = new Headers(init.headers);
  let body = init.body;
  if (init.json !== undefined) { headers.set("content-type", "application/json"); body = JSON.stringify(init.json); }
  if (init.form) { headers.set("content-type", "application/x-www-form-urlencoded"); body = new URLSearchParams(init.form).toString(); }
  const res = await fx(url, { ...init, headers, body, signal: AbortSignal.timeout(60_000) });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 300) }; }
  if (!res.ok) {
    const msg = data?.error?.message ?? data?.error?.error_user_msg ?? data?.detail ?? data?.message ?? data?.description ?? data?.title ?? text.slice(0, 200);
    throw new PlatformError(`${new URL(url).hostname} ${res.status}: ${msg}`);
  }
  return { data, headers: res.headers };
}
const s = config.social;
const graph = (path: string) => `https://graph.facebook.com/${s.graphVersion}/${path}`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const facebook: Publisher = {
  name: "facebook", needs: "image",
  configured: () => !!(s.facebookPageId && s.facebookPageToken),
  async publish(i) {
    const { data } = await call(graph(`${s.facebookPageId}/photos`), { method: "POST", form: { url: i.imageUrl, caption: i.caption, access_token: s.facebookPageToken } });
    const id = data.post_id ?? data.id;
    return { externalId: id, url: `https://www.facebook.com/${id}` };
  },
};

/** Instagram: create a media container, wait until it's ready, publish it. Images must be JPEG. */
const instagram: Publisher = {
  name: "instagram", needs: "image",
  configured: () => !!(s.instagramUserId && s.instagramToken),
  async publish(i) {
    const fields: Record<string, string> = i.videoUrl
      ? { media_type: "REELS", video_url: i.videoUrl, caption: i.caption, access_token: s.instagramToken }
      : { image_url: i.imageUrl, caption: i.caption, access_token: s.instagramToken };
    const c = await call(graph(`${s.instagramUserId}/media`), { method: "POST", form: fields });
    for (let n = 0; n < (i.videoUrl ? 20 : 5); n++) {
      const st = await call(graph(`${c.data.id}?fields=status_code&access_token=${encodeURIComponent(s.instagramToken)}`));
      if (st.data.status_code === "FINISHED") break;
      if (st.data.status_code === "ERROR") throw new PlatformError("Instagram couldn't process the media");
      await wait(i.videoUrl ? 5000 : 1500);
    }
    const p = await call(graph(`${s.instagramUserId}/media_publish`), { method: "POST", form: { creation_id: c.data.id, access_token: s.instagramToken } });
    const link = await call(graph(`${p.data.id}?fields=permalink&access_token=${encodeURIComponent(s.instagramToken)}`)).catch(() => null);
    return { externalId: p.data.id, url: link?.data?.permalink };
  },
};

const threads: Publisher = {
  name: "threads", needs: "image",
  configured: () => !!(s.threadsUserId && s.threadsToken),
  async publish(i) {
    const base = `https://graph.threads.net/v1.0/${s.threadsUserId}`;
    const c = await call(`${base}/threads`, { method: "POST", form: { media_type: "IMAGE", image_url: i.imageUrl, text: i.caption, access_token: s.threadsToken } });
    await wait(3000); // Threads asks for a short pause before publishing a container
    const p = await call(`${base}/threads_publish`, { method: "POST", form: { creation_id: c.data.id, access_token: s.threadsToken } });
    return { externalId: p.data.id };
  },
};

/** LinkedIn "little text": reserved characters are escaped; hashtags become real hashtags. */
export const linkedinText = (t: string) =>
  t.replace(/[\\|{}@[\]()<>*_~#]/g, (c) => `\\${c}`).replace(/\\#(\w+)/g, (_, tag) => `{hashtag|\\#|${tag}}`);
const linkedin: Publisher = {
  name: "linkedin", needs: "image",
  configured: () => !!(s.linkedinOrgUrn && s.linkedinToken),
  async publish(i) {
    const h = { authorization: `Bearer ${s.linkedinToken}`, "linkedin-version": s.linkedinVersion, "x-restli-protocol-version": "2.0.0" };
    const up = await call("https://api.linkedin.com/rest/images?action=initializeUpload", { method: "POST", headers: h, json: { initializeUploadRequest: { owner: s.linkedinOrgUrn } } });
    const bytes = await i.imageBytes();
    await call(up.data.value.uploadUrl, { method: "PUT", headers: { authorization: `Bearer ${s.linkedinToken}`, "content-type": "image/jpeg" }, body: new Uint8Array(bytes) });
    const r = await call("https://api.linkedin.com/rest/posts", {
      method: "POST", headers: h,
      json: {
        author: s.linkedinOrgUrn, commentary: linkedinText(i.caption), visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        content: { media: { id: up.data.value.image, title: i.title } }, lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false,
      },
    });
    const id = r.headers.get("x-restli-id") ?? r.data?.id ?? "";
    return { externalId: id, url: id ? `https://www.linkedin.com/feed/update/${id}` : undefined };
  },
};

/** X: text with the link (X shows the preview). Needs an OAuth 2.0 user token with tweet.write. */
const x: Publisher = {
  name: "x", needs: "text",
  configured: () => !!s.xToken,
  async publish(i) {
    const { data } = await call("https://api.x.com/2/tweets", { method: "POST", headers: { authorization: `Bearer ${s.xToken}` }, json: { text: i.caption } });
    return { externalId: data.data.id, url: `https://x.com/i/web/status/${data.data.id}` };
  },
};

const telegram: Publisher = {
  name: "telegram", needs: "image",
  configured: () => !!(s.telegramBotToken && s.telegramChatId),
  async publish(i) {
    const { data } = await call(`https://api.telegram.org/bot${s.telegramBotToken}/sendPhoto`, { method: "POST", json: { chat_id: s.telegramChatId, photo: i.imageUrl, caption: i.caption.slice(0, 1024) } });
    const id = String(data.result.message_id);
    return { externalId: id, url: s.telegramChatId.startsWith("@") ? `https://t.me/${s.telegramChatId.slice(1)}/${id}` : undefined };
  },
};

let googleToken: { refresh: string; token: string; until: number } | null = null;
async function googleAccess(refresh: string) {
  if (googleToken?.refresh === refresh && googleToken.until > Date.now() + 60_000) return googleToken.token;
  const { data } = await call("https://oauth2.googleapis.com/token", { method: "POST", form: { client_id: s.googleClientId, client_secret: s.googleClientSecret, refresh_token: refresh, grant_type: "refresh_token" } });
  googleToken = { refresh, token: data.access_token, until: Date.now() + Number(data.expires_in ?? 3600) * 1000 };
  return googleToken.token;
}

const googleBusiness: Publisher = {
  name: "google_business", needs: "image",
  configured: () => !!(s.googleClientId && s.googleClientSecret && s.gbpRefreshToken && s.gbpLocation),
  async publish(i) {
    const token = await googleAccess(s.gbpRefreshToken);
    const { data } = await call(`https://mybusiness.googleapis.com/v4/${s.gbpLocation}/localPosts`, {
      method: "POST", headers: { authorization: `Bearer ${token}` },
      json: {
        languageCode: "en", topicType: "STANDARD", summary: i.caption.slice(0, 1500),
        media: [{ mediaFormat: "PHOTO", sourceUrl: i.imageUrl }],
        ...(i.link ? { callToAction: { actionType: "LEARN_MORE", url: i.link } } : {}),
      },
    });
    return { externalId: data.name, url: data.searchUrl };
  },
};

/** YouTube Shorts: resumable upload of the 9:16 video. */
const youtube: Publisher = {
  name: "youtube", needs: "video",
  configured: () => !!(s.googleClientId && s.googleClientSecret && s.youtubeRefreshToken),
  async publish(i) {
    if (!i.videoPath) throw new PlatformError("YouTube needs a video");
    const token = await googleAccess(s.youtubeRefreshToken);
    const size = (await stat(i.videoPath)).size;
    const init = await call("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-upload-content-type": "video/mp4", "x-upload-content-length": String(size) },
      json: {
        snippet: { title: `${i.title} #Shorts`.slice(0, 100), description: i.caption.slice(0, 4900), tags: ["Hourpay", "EverySkillPays", "LagosJobs"], categoryId: "22" },
        status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
      },
    });
    const where = init.headers.get("location");
    if (!where) throw new PlatformError("YouTube didn't return an upload address");
    const { data } = await call(where, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "video/mp4" }, body: new Uint8Array(await readFile(i.videoPath)) });
    return { externalId: data.id, url: `https://www.youtube.com/shorts/${data.id}` };
  },
};

/**
 * TikTok Content Posting API (pull from URL: the media domain must be verified with TikTok). Until the app passes
 * TikTok's audit, posts can only be private (TIKTOK_PRIVACY=SELF_ONLY).
 */
const tiktok: Publisher = {
  name: "tiktok", needs: "video",
  configured: () => !!s.tiktokToken,
  async publish(i) {
    if (!i.videoUrl) throw new PlatformError("TikTok needs a video");
    const { data } = await call("https://open.tiktokapis.com/v2/post/publish/video/init/", {
      method: "POST", headers: { authorization: `Bearer ${s.tiktokToken}` },
      json: { post_info: { title: i.caption.slice(0, 2200), privacy_level: process.env.TIKTOK_PRIVACY ?? "SELF_ONLY", disable_comment: false }, source_info: { source: "PULL_FROM_URL", video_url: i.videoUrl } },
    });
    return { externalId: data.data.publish_id };
  },
};

const whatsapp: Publisher = { name: "whatsapp", needs: "image", configured: () => false, publish: async () => { throw new PlatformError("WhatsApp Channels can only be posted by hand"); } };

const ALL: Record<Platform, Publisher> = { facebook, instagram, threads, linkedin, x, youtube, tiktok, telegram, google_business: googleBusiness, whatsapp };
export const publisher = (p: Platform) => ALL[p];
