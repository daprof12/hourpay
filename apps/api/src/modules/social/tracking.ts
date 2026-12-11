import { randomBytes } from "node:crypto";
import { config } from "../../config.js";
import type { Q } from "../../db.js";

/**
 * Tracked links. Every post and ad link goes through /s/:code on the API, which counts the click and sends the person on
 * to the site with UTM tags (utm_content names the post or ad). The site keeps the first tags it saw and attaches them
 * to the sign-up or partner enquiry, so a click can be followed to an account and into the CRM. Counting works on every
 * platform, including the manual ones (WhatsApp Channels) and platforms that report no clicks.
 */
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newCode = (n = 7) => [...randomBytes(n)].map((b) => ALPHABET[b % ALPHABET.length]).join("");
export const shortUrl = (code: string) => `${config.social.mediaBaseUrl.replace(/\/$/, "")}/s/${code}`;

/** Link previews and crawlers fetch links too; they aren't people. */
export const isBot = (ua: string | undefined) => !ua || /bot|crawl|spider|preview|facebookexternalhit|facebot|whatsapp|telegram|slack|discord|embedly|vkshare|skype|quora|pinterest|curl|wget|python|headless/i.test(ua);

const withContent = (url: string, content: string) => {
  const u = new URL(url);
  u.searchParams.set("utm_content", content);
  return u.toString();
};

/** Give a post its tracked link: the caption and link use the short URL from now on. Returns the updated row. */
export async function trackPost(q: Q, post: any) {
  if (!post?.link || !/^https?:\/\//.test(post.link) || post.link.includes("/s/")) return post;
  const code = newCode();
  await q.query(`INSERT INTO track_links (code, kind, post_id, target) VALUES ($1,'post',$2,$3)`, [code, post.id, withContent(post.link, `post-${code}`)]);
  const short = shortUrl(code);
  return q.one(`UPDATE social_posts SET link=$2, caption=replace(caption, $3, $2) WHERE id=$1 RETURNING *`, [post.id, short, post.link]);
}

/** An ad campaign's tracked link (made once): use it as the ad's destination URL. */
export async function adLink(q: Q, c: { id: string; platform: string; name: string }) {
  const have = await q.one(`SELECT code FROM track_links WHERE campaign_id=$1`, [c.id]);
  if (have) return shortUrl(have.code);
  const code = newCode();
  const u = new URL("/", config.social.publicUrl);
  u.searchParams.set("utm_source", c.platform);
  u.searchParams.set("utm_medium", "paid");
  u.searchParams.set("utm_campaign", `ad-${c.id.slice(0, 8)}`);
  u.searchParams.set("utm_content", `ad-${code}`);
  await q.query(`INSERT INTO track_links (code, kind, campaign_id, target) VALUES ($1,'ad',$2,$3)`, [code, c.id, u.toString()]);
  return shortUrl(code);
}

/** Count a click (people only) and return where to send them. */
export async function followLink(q: Q, code: string, ua: string | undefined): Promise<string | null> {
  const l = await q.one(`SELECT target FROM track_links WHERE code=$1`, [code]);
  if (!l) return null;
  if (!isBot(ua)) {
    await q.query(`UPDATE track_links SET clicks=clicks+1, first_click_at=COALESCE(first_click_at, now()), last_click_at=now() WHERE code=$1`, [code]);
    await q.query(`INSERT INTO track_clicks (code) VALUES ($1)`, [code]);
  }
  return l.target;
}

/** Tag links to our own site in CRM messages, so visits and sign-ups from email, SMS and WhatsApp are attributed too. */
export function tagCrmLinks(body: string, channel: string, campaign: string) {
  const site = new URL(config.social.publicUrl).host;
  return body.replace(/https?:\/\/[^\s<)"]+/g, (raw) => {
    try {
      const u = new URL(raw);
      if (u.host !== site || u.searchParams.has("utm_source")) return raw;
      u.searchParams.set("utm_source", "crm");
      u.searchParams.set("utm_medium", channel);
      u.searchParams.set("utm_campaign", campaign);
      return u.toString();
    } catch { return raw; }
  });
}

/** First-touch tags as the site sends them (validated, short). */
export function cleanAcquisition(a: any) {
  if (!a || typeof a !== "object") return null;
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : undefined);
  const out = { source: s(a.source), medium: s(a.medium), campaign: s(a.campaign), content: s(a.content), at: s(a.at) };
  return out.source || out.campaign ? out : null;
}
