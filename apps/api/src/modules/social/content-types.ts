/**
 * One list of content types for the library, the queue and "Generate". The type comes from the card's design
 * (and for a plain statement, from its kit component), so every post in every platform's queue gets one too.
 */
export const CONTENT_TYPES = [
  { key: "promo", label: "Ads & promos", generate: true, hint: "A hook, a line and a button: a promo for workers, hirers or partners." },
  { key: "quote", label: "Quotes & myth vs fact", generate: true, hint: "A short, shareable line: a quote, a myth and the fact, a problem and the fix." },
  { key: "stat", label: "Statistics", generate: true, hint: "One sourced figure, big, with its source on the card. Only the approved figures (docs/19 §2)." },
  { key: "chart", label: "Charts & graphs", generate: true, hint: "A donut, bar or hours chart from the approved figures, with a new headline." },
  { key: "howto", label: "Infographics & how-to", generate: true, hint: "Three to five steps: how something works on Hourpay." },
  { key: "carousel", label: "Carousels", generate: true, hint: "A swipeable story: a hook slide, one slide per point, and a closing call to action." },
  { key: "video", label: "Videos (Reels, TikTok, Shorts)", generate: true, hint: "A 12–20 second storyboard: short text frames, a card, a call to action and a voice-over." },
  { key: "story", label: "Spotlights & stories", generate: true, hint: "A skill spotlight: the trade, what the work involves and how to get vetted." },
  { key: "brand", label: "Brand & mission", generate: true, hint: "What Hourpay believes: a manifesto-style card." },
  { key: "jobs", label: "Jobs", generate: true, hint: "Real open jobs on Hourpay that match the description (a skill and a place, e.g. \"farm jobs in Ikorodu\"): a digest and single-job cards." },
  { key: "launch", label: "Launch countdown", generate: true, hint: "Countdown days: name them (\"T-10\", \"7 days\", launch day) or a theme (safety, students); otherwise the next days to launch." },
  { key: "asset", label: "Headers & email art", generate: true, hint: "A profile header (Facebook, LinkedIn, X) or an email header: a short headline and line. Downloaded, not posted." },
] as const;
export type ContentType = (typeof CONTENT_TYPES)[number]["key"];
export const CONTENT_TYPE_KEYS = CONTENT_TYPES.map((t) => t.key) as [ContentType, ...ContentType[]];
export const GENERATABLE = CONTENT_TYPES.filter((t) => t.generate).map((t) => t.key) as [ContentType, ...ContentType[]];
export const contentTypeLabel = (k: string) => CONTENT_TYPES.find((t) => t.key === k)?.label ?? k;

const QUOTE_PILLARS = new Set(["QuoteCard", "MythFact", "ProblemSolution", "VettedOrNot"]);
const BY_TEMPLATE: Record<string, ContentType> = {
  carousel: "carousel", donut: "chart", bars: "chart", hbars: "chart", stat: "stat", steps: "howto", compare: "howto", bigstep: "howto",
  spotlight: "story", certificate: "story", diaries: "story", buildlog: "story", skill: "story", manifesto: "brand", pledge: "brand", policy: "brand",
  banner: "asset", emailhead: "asset", jobs: "jobs", job: "jobs", countdown: "launch", ad: "promo",
};

/** The content type of a card. `pillar` is the kit component it came from (library rows only). */
export function contentTypeOf(card: any, pillar?: string | null): ContentType {
  const c = card ?? {};
  if (typeof c.contentType === "string" && (CONTENT_TYPE_KEYS as string[]).includes(c.contentType)) return c.contentType as ContentType;
  if (c.video?.frames?.length || pillar === "Video") return "video";
  if (c.use === "profile" || c.use === "email") return "asset";
  if (c.use === "sample") return "jobs";
  if (BY_TEMPLATE[c.template]) return BY_TEMPLATE[c.template];
  if (pillar && QUOTE_PILLARS.has(pillar)) return "quote";
  if (pillar === "Manifesto") return "brand";
  if (pillar === "StatFigure") return "stat";
  return "promo";
}

/** True if any text on the card (or in the captions) still has a [bracketed] part to fill in. Looks at text values only, not the card's lists. */
export function hasPlaceholder(card: unknown, ...texts: (string | null | undefined)[]): boolean {
  const re = /\[[^\]\n]{1,60}\]/;
  const walk = (v: unknown): boolean => typeof v === "string" ? re.test(v) : Array.isArray(v) ? v.some(walk) : v && typeof v === "object" ? Object.values(v).some(walk) : false;
  return walk(card) || texts.some((t) => !!t && re.test(t));
}
