import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { config } from "../../config.js";

/** Brand: "The Time Card" (design-system/tokens.css). */
const C = { paper: "#f5f1e8", paper2: "#ece6d8", ink: "#111412", ink6: "#4a514c", kola9: "#0b2f25", kola8: "#0f4a3b", kola7: "#155e4b", kola3: "#4fbf97", kola1: "#dcebe4", ochre: "#d99a1e", ochre3: "#e8b04a", ochre1: "#f8e9c6", white: "#ffffff" };
const SANS = "Inter, 'Segoe UI', Roboto, Arial, sans-serif";
const MONO = "'JetBrains Mono', Consolas, 'Courier New', monospace";

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Greedy word wrap by an average character width; good enough for display type. */
function wrap(text: string, maxChars: number, maxLines = 4) {
  const out: string[] = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if ((line + " " + word).trim().length > maxChars && line) { out.push(line); line = word; } else line = (line + " " + word).trim();
    }
    out.push(line);
  }
  if (out.length > maxLines) { const kept = out.slice(0, maxLines); kept[maxLines - 1] = kept[maxLines - 1].replace(/.{0,2}$/, "…"); return kept; }
  return out;
}
const lines = (arr: string[], x: number, y: number, size: number, lh: number, attrs: string) =>
  arr.map((l, i) => `<text x="${x}" y="${y + i * lh}" font-size="${size}" ${attrs}>${esc(l)}</text>`).join("");

let logos: { light?: string; dark?: string } | null = null;
function logo(onDark: boolean) {
  if (!logos) {
    logos = {};
    for (const [k, f] of [["light", "logo.png"], ["dark", "logo-dark.png"]] as const) {
      const p = resolve(process.cwd(), "../web/public", f);
      if (existsSync(p)) logos[k] = `data:image/png;base64,${readFileSync(p).toString("base64")}`;
    }
  }
  return onDark ? logos.dark ?? logos.light : logos.light;
}
/** Marks an element so the editor can hide it (style.hide) and list what a design has. */
const el = (name: string, svg: string) => (svg ? `<!--el:${name}-->${svg}<!--/el:${name}-->` : "");
const brand = (x: number, y: number, onDark: boolean, h = 64) => el("logo", brandRaw(x, y, onDark, h));
function brandRaw(x: number, y: number, onDark: boolean, h = 64) {
  const src = logo(onDark);
  return src
    ? `<image href="${src}" x="${x}" y="${y}" height="${h}" width="${h * 3.6}" preserveAspectRatio="xMinYMid meet"/>`
    : `<text x="${x}" y="${y + h * 0.75}" font-size="${h * 0.8}" font-family="${SANS}" font-weight="800" fill="${onDark ? C.white : C.kola8}">Hour<tspan fill="${C.ochre}">Pay</tspan></text>`;
}
const footerTag = (y: number, onDark: boolean, w: number) => el("tag",
  `<text x="${w - 72}" y="${y}" text-anchor="end" font-size="30" font-family="${SANS}" font-weight="700" fill="${onDark ? C.ochre3 : C.kola7}">#EverySkillPays</text>`);
/** The "time card" punch holes along the top edge. */
const punches = (w: number, fill: string) => el("punches", Array.from({ length: 9 }, (_, i) => `<circle cx="${(w / 10) * (i + 1)}" cy="0" r="12" fill="${fill}"/>`).join(""));

type Card = Record<string, any> & { template: string };

function baseSvg(card: Card, format: Format = "square", slide = 0): string {
  if (card.template === "carousel") { // Carousel / GettingStarted: one board per slide, a pager on each, "Swipe →" on all but the last
    const slides = (card.slides ?? []) as Card[];
    const i = Math.max(0, Math.min(slide, slides.length - 1));
    const fmt: Format = card.format ?? "portrait";
    const [w, h] = FORMATS[fmt];
    const s = slides[i] ?? { template: "statement", headline: "" };
    return kitSvg(s, w, h, { pager: `${i + 1}/${slides.length}`, foot: i < slides.length - 1 ? "Swipe →" : s.foot }) ?? baseSvg({ ...s, format: fmt }, fmt);
  }
  const fmt: Format = card.format && card.format in FORMATS ? card.format : format;
  format = fmt; // the layouts below follow the design's own format
  const [W, H] = FORMATS[fmt] ?? FORMATS.square;
  const kit = kitSvg(card, W, H, {});
  if (kit) return kit;
  const svg = (bg: string, body: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${bg}"/>${body}</svg>`;
  const t = card.template;

  if (t === "jobs") {
    const rows = (card.jobs as any[]).slice(0, format === "story" ? 7 : 5);
    const top = format === "story" ? 520 : 322, rowH = format === "story" ? 170 : 126;
    const body = rows.map((j, i) => {
      const y = top + i * rowH;
      return `<rect x="72" y="${y}" width="${W - 144}" height="${rowH - 18}" rx="18" fill="${C.white}" stroke="${C.paper2}" stroke-width="2"/>
        <text x="104" y="${y + 52}" font-size="36" font-family="${SANS}" font-weight="700" fill="${C.ink}">${esc(String(j.title).slice(0, 34))}${String(j.title).length > 34 ? "…" : ""}</text>
        <text x="104" y="${y + 94}" font-size="27" font-family="${SANS}" fill="${C.ink6}">${esc(`${j.area} · ${j.hours} · ${j.when}`)}</text>
        <text x="${W - 104}" y="${y + 74}" text-anchor="end" font-size="38" font-family="${MONO}" font-weight="700" fill="${C.kola7}">${esc(j.pay)}</text>`;
    }).join("");
    const more = Number(card.total) - rows.length;
    const bottom = top + rows.length * rowH + 40;
    return svg(C.paper, `${punches(W, C.paper2)}
      ${brand(72, 64, false)}
      <text x="${W - 72}" y="112" text-anchor="end" font-size="30" font-family="${MONO}" fill="${C.ink6}">${esc(dayLabel(card.day))}</text>
      <text x="72" y="${format === "story" ? 330 : 230}" font-size="${format === "story" ? 96 : 76}" font-family="${SANS}" font-weight="800" fill="${C.ink}"><tspan fill="${C.ochre}">${esc(card.total)}</tspan> paid job${card.total === 1 ? "" : "s"} near you</text>
      <text x="72" y="${format === "story" ? 420 : 290}" font-size="32" font-family="${SANS}" fill="${C.ink6}">Today on Hourpay · No CV · Paid by the hour</text>
      ${body}
      ${card.sample ? stampSvg(W - 440, H - 210, "Sample content", "new", false, 4, 26) : ""}
      ${more > 0 ? `<text x="72" y="${bottom}" font-size="32" font-family="${SANS}" font-weight="700" fill="${C.kola7}">+${more} more in the app</text>` : ""}
      <!--el:button--><rect x="0" y="${H - 110}" width="${W}" height="110" fill="${C.kola8}"/>
      <text x="72" y="${H - 42}" font-size="34" font-family="${SANS}" font-weight="700" fill="${C.white}">Apply on the Hourpay app</text><!--/el:button-->
      ${footerTag(H - 42, true, W)}`);
  }

  if (t === "job") {
    return svg(C.kola8, `${punches(W, C.kola9)}
      ${brand(72, 64, true)}
      <rect x="72" y="200" width="${String(card.skill).length * 20 + 64}" height="60" rx="30" fill="${C.kola7}"/>
      <text x="104" y="242" font-size="30" font-family="${SANS}" font-weight="700" fill="${C.kola1}">${esc(card.skill)}</text>
      ${lines(wrap(card.title, 22, 3), 72, format === "story" ? 520 : 380, 76, 90, `font-family="${SANS}" font-weight="800" fill="${C.white}"`)}
      <text x="72" y="${H - 360}" font-size="110" font-family="${MONO}" font-weight="700" fill="${C.ochre}">${esc(card.pay)}</text>
      <text x="72" y="${H - 270}" font-size="38" font-family="${SANS}" fill="${C.kola1}">${esc(`${card.area}  ·  ${card.when}  ·  ${card.hours}`)}</text>
      <!--el:button--><rect x="72" y="${H - 200}" width="420" height="88" rx="44" fill="${C.ochre}"/>
      <text x="282" y="${H - 143}" text-anchor="middle" font-size="36" font-family="${SANS}" font-weight="800" fill="${C.ink}">Apply on Hourpay</text><!--/el:button-->
      ${footerTag(H - 143, true, W)}`);
  }

  if (t === "skill") {
    return svg(C.paper, `${punches(W, C.paper2)}
      ${brand(72, 64, false)}
      <text x="72" y="250" font-size="34" font-family="${MONO}" font-weight="700" fill="${C.ochre}" letter-spacing="4">SKILL SPOTLIGHT</text>
      ${lines(wrap(card.skill, 14, 2), 72, format === "story" ? 520 : 380, 120, 130, `font-family="${SANS}" font-weight="800" fill="${C.kola8}"`)}
      <text x="72" y="${H - 420}" font-size="44" font-family="${SANS}" fill="${C.ink}">Your skill is your CV.</text>
      ${card.range ? `<text x="72" y="${H - 330}" font-size="64" font-family="${MONO}" font-weight="700" fill="${C.kola7}">${esc(card.range)}</text>` : ""}
      <text x="72" y="${H - 250}" font-size="34" font-family="${SANS}" fill="${C.ink6}">${esc([card.jobs ? `${card.jobs} open job${card.jobs === 1 ? "" : "s"} now` : "Jobs posted daily", card.vetted ? `${card.vetted} vetted` : "Get vetted, get trusted"].join(" · "))}</text>
      <!--el:button--><rect x="0" y="${H - 150}" width="${W}" height="150" fill="${C.kola8}"/>
      <text x="72" y="${H - 60}" font-size="38" font-family="${SANS}" font-weight="700" fill="${C.white}">Add this skill on Hourpay</text><!--/el:button-->
      ${footerTag(H - 60, true, W)}`);
  }

  if (t === "countdown") {
    const live = Number(card.days) === 0;
    return svg(C.ink, `${punches(W, "#000")}
      ${brand(72, 64, true)}
      <text x="${W / 2}" y="${H / 2 + (live ? 40 : 60)}" text-anchor="middle" font-size="${live ? 260 : 420}" font-family="${MONO}" font-weight="800" fill="${C.ochre}">${live ? "LIVE" : esc(card.days)}</text>
      ${live ? "" : `<text x="${W / 2}" y="${H / 2 + 150}" text-anchor="middle" font-size="48" font-family="${MONO}" font-weight="700" fill="${C.white}" letter-spacing="10">${Number(card.days) === 1 ? "DAY TO GO" : "DAYS TO GO"}</text>`}
      ${lines(wrap(card.sub, 34, 2), W / 2, H - 250, 42, 54, `text-anchor="middle" font-family="${SANS}" fill="${C.paper2}"`)}
      ${footerTag(H - 80, true, W)}`);
  }

  if (t === "stat") {
    return svg(C.paper, `${punches(W, C.paper2)}
      ${brand(72, 64, false)}
      <text x="72" y="${H / 2 - 20}" font-size="230" font-family="${MONO}" font-weight="800" fill="${C.ochre}">${esc(card.value)}</text>
      ${lines(wrap(card.label, 26, 3), 72, H / 2 + 80, 60, 72, `font-family="${SANS}" font-weight="700" fill="${C.ink}"`)}
      <text x="72" y="${H - 120}" font-size="28" font-family="${SANS}" fill="${C.ink6}">Source: ${esc(card.source)}</text>
      ${footerTag(H - 120, false, W)}`);
  }

  if (t === "frame") {
    // Video frame (9:16): big centred text.
    const ls = wrap(card.text, 18, 6);
    const y0 = H / 2 - ((ls.length - 1) * 100) / 2;
    return svg(card.dark ? C.ink : C.kola8, `${brand(W / 2 - 115, 140, true)}
      ${lines(ls, W / 2, y0, 88, 100, `text-anchor="middle" font-family="${SANS}" font-weight="800" fill="${C.white}"`)}
      <text x="${W / 2}" y="${H - 160}" text-anchor="middle" font-size="40" font-family="${SANS}" font-weight="700" fill="${C.ochre}">#EverySkillPays</text>`);
  }

  // statement (default): headline and sub as one block, centred in the space under the logo.
  const head = wrap(card.headline ?? "", 21, 5);
  const size = head.length > 3 ? 80 : 92, lh = Math.round(size * 1.15);
  const sub = card.sub ? wrap(card.sub, 40, 3) : [];
  const blockH = head.length * lh + (sub.length ? 50 + sub.length * 52 : 0);
  const y0 = Math.max(260, 200 + (H - 200 - 200 - blockH) / 2) + size;
  return svg(C.kola8, `${punches(W, C.kola9)}
    ${brand(72, 64, true)}
    ${lines(head, 72, y0, size, lh, `font-family="${SANS}" font-weight="800" fill="${C.white}"`)}
    ${sub.length ? lines(sub, 72, y0 + (head.length - 1) * lh + 80, 40, 52, `font-family="${SANS}" fill="${C.kola1}"`) : ""}
    <rect x="72" y="${H - 150}" width="160" height="10" rx="5" fill="${C.ochre}"/>
    ${footerTag(H - 80, true, W)}`);
}

// ============================================================================================ Guided editor styling
// card.style = { ground?, hide?: element names, photo?: { id, strength } } and card.format, applied on top of any template:
// kit templates take the ground directly; the older templates swap their background; a photo goes behind everything
// under a tint of the ground; hidden elements are cut out by their markers (el()).

/** Templates drawn by the older renderer above (everything else is a kit template). */
const OLDER = ["jobs", "job", "skill", "countdown", "stat", "frame", "statement"];
const OLDER_DARK = ["job", "statement", "countdown", "frame"];
export const ELEMENTS = ["logo", "tag", "stamps", "button", "punches"] as const;
export type Element = (typeof ELEMENTS)[number];
export const PHOTO_TINT = { light: 0.45, medium: 0.62, strong: 0.8 } as const;
export type CardStyle = { ground?: keyof typeof GROUND; hide?: Element[]; photo?: { id: string; strength?: keyof typeof PHOTO_TINT } };

/** Backgrounds a template can take while keeping its text readable. */
export function groundsFor(template: string): (keyof typeof GROUND)[] {
  if (template === "carousel" || !OLDER.includes(template)) return ["paper", "kola", "ink", "ochre"];
  return OLDER_DARK.includes(template) ? ["kola", "ink"] : ["paper", "ochre"];
}
/** Which removable elements a rendered design actually has. */
export const elementsIn = (svg: string): Element[] => ELEMENTS.filter((e) => svg.includes(`<!--el:${e}-->`));
/** Uploaded photos and audio for the editor (social_uploads). */
export const uploadPath = (id: string, ext: string) => join(resolve(config.social.mediaDir), "uploads", `${id}.${ext}`);
const photoCache = new Map<string, string>();
function photoData(id: string): string | null {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  if (photoCache.has(id)) return photoCache.get(id)!;
  const p = uploadPath(id, "jpg");
  if (!existsSync(p)) return null;
  const d = `data:image/jpeg;base64,${readFileSync(p).toString("base64")}`;
  if (photoCache.size > 50) photoCache.delete(photoCache.keys().next().value!);
  photoCache.set(id, d);
  return d;
}

export function cardSvg(card: Card, format: Format = "square", slide = 0): string {
  const st = (card.style ?? {}) as CardStyle;
  const ground = st.ground && groundsFor(card.template).includes(st.ground) ? st.ground : undefined;
  let c = card;
  if (ground && !OLDER.includes(card.template)) {
    c = card.template === "carousel" ? { ...card, slides: (card.slides ?? []).map((x: Card) => ({ ...x, ground })) } : { ...card, ground };
  }
  let svg = baseSvg(c, format, slide);
  const bgRe = /^(<svg[^>]*>\s*<rect width="\d+" height="\d+" fill=")(#[0-9a-fA-F]{3,6})("\/>)/;
  if (ground && OLDER.includes(card.template)) {
    const g = GROUND[ground];
    svg = svg.replace(bgRe, (_m, a, _old, b) => a + g.bg + b)
      .replace(/<!--el:punches-->[\s\S]*?<!--\/el:punches-->/, (m) => m.replace(/fill="[^"]+"/g, `fill="${g.punch}"`));
    // Ochre accents would vanish on an ochre background: they turn green (the background itself is kept).
    if (ground === "ochre") {
      const sep = `fill="${g.bg}"/>`, at = svg.indexOf(sep);
      if (at >= 0) svg = svg.slice(0, at + sep.length) + svg.slice(at + sep.length).replace(new RegExp(`(fill|stroke)="(${C.ochre}|${C.ochre3})"`, "gi"), `$1="${C.kola8}"`);
    }
  }
  const photo = st.photo?.id ? photoData(st.photo.id) : null;
  if (photo) {
    const m = bgRe.exec(svg), dims = /width="(\d+)" height="(\d+)"/.exec(svg);
    if (m && dims) {
      const [, w, h] = dims, tint = PHOTO_TINT[st.photo!.strength ?? "medium"];
      svg = svg.replace(bgRe, (all) => `${all}<image href="${photo}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/><rect width="${w}" height="${h}" fill="${m[2]}" opacity="${tint}"/>`);
    }
  }
  for (const e of st.hide ?? []) if ((ELEMENTS as readonly string[]).includes(e)) svg = svg.replace(new RegExp(`<!--el:${e}-->[\\s\\S]*?<!--\\/el:${e}-->`, "g"), "");
  return svg;
}

const dayLabel = (d?: string) => {
  const dt = d ? new Date(`${d}T12:00:00Z`) : new Date();
  return dt.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).toUpperCase();
};

export async function renderCard(card: Card, type: "svg" | "png" | "jpg", format: Format = "square", slide = 0): Promise<Buffer> {
  const svg = cardSvg(card, format, slide);
  if (type === "svg") return Buffer.from(svg);
  const img = sharp(Buffer.from(svg));
  return type === "png" ? img.png().toBuffer() : img.jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}

const exec = promisify(execFile);
let ffmpegOk: boolean | null = null;
export async function hasFfmpeg() {
  if (ffmpegOk === null) ffmpegOk = await exec(process.env.FFMPEG_PATH || "ffmpeg", ["-version"]).then(() => true, () => false);
  return ffmpegOk;
}

/**
 * One storyboard frame: big text, a kit card, or { use: "design" } for the post's own design (a carousel slide by
 * number), so a design edited in the editor shows up in its video too.
 */
export type VideoFrame = { text?: string; card?: Card; slide?: number; use?: "design"; seconds: number };
export type VideoOpts = { transition?: "cut" | "fade"; audio?: string | null; design?: Card | null };
/** One 1080×1920 video frame: a text frame, or any kit card fitted onto its own ground. */
export async function frameJpg(f: VideoFrame, i: number, design?: Card | null): Promise<Buffer> {
  const card = f.use === "design" ? design ?? undefined : f.card;
  if (!card) return sharp(Buffer.from(cardSvg({ template: "frame", text: f.text ?? "", dark: i === 0 }, "story"))).jpeg({ quality: 90 }).toBuffer();
  const fmt: Format = card.format ?? (card.template === "carousel" ? "portrait" : "story");
  const svg = cardSvg(card, fmt, f.slide ?? 0);
  const bg = /<rect width="\d+" height="\d+" fill="(#[0-9a-fA-F]{6})"/.exec(svg)?.[1] ?? C.ink;
  return sharp(Buffer.from(svg)).resize(1080, 1920, { fit: "contain", background: bg }).jpeg({ quality: 90 }).toBuffer();
}

const FADE = 0.35;
/**
 * 9:16 MP4 from the storyboard frames (1080×1920, 30fps). Fades between frames when opts.transition is "fade"; the
 * uploaded soundtrack (opts.audio, faded out at the end) or a silent track. Cached by content, so any edit makes a new
 * file and the old one for this post is removed.
 */
export async function renderVideo(postId: string, frames: VideoFrame[], opts: VideoOpts = {}): Promise<string> {
  const dir = resolve(config.social.mediaDir);
  const usesDesign = frames.some((f) => f.use === "design");
  const hash = createHash("sha1").update(JSON.stringify({ frames, t: opts.transition ?? "cut", a: opts.audio ?? null, d: usesDesign ? opts.design ?? null : null })).digest("hex").slice(0, 10);
  const out = join(dir, `${postId}-${hash}.mp4`);
  if (existsSync(out)) return out;
  if (!(await hasFfmpeg())) throw Object.assign(new Error("ffmpeg isn't installed on the server, so videos can't be made. Install it or set FFMPEG_PATH."), { statusCode: 503 });
  const audio = opts.audio && /^[0-9a-f-]{36}$/.test(opts.audio) ? ["mp3", "m4a", "wav"].map((e) => uploadPath(opts.audio!, e)).find((p) => existsSync(p)) : undefined;
  const work = join(dir, `tmp-${postId}-${hash}`);
  await mkdir(work, { recursive: true });
  const ff = (args: string[]) => exec(process.env.FFMPEG_PATH || "ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { timeout: 180_000 });
  try {
    const total = frames.reduce((t, f) => t + f.seconds, 0);
    const silent = join(work, "video.mp4");
    if (opts.transition === "fade") {
      // Each frame its own clip, fading in and out, then joined without re-encoding.
      const list: string[] = [];
      for (const [i, f] of frames.entries()) {
        const img = join(work, `f${i}.jpg`), clip = join(work, `c${i}.mp4`);
        await writeFile(img, await frameJpg(f, i, opts.design));
        const fade = Math.min(FADE, f.seconds / 3);
        await ff(["-loop", "1", "-t", String(f.seconds), "-i", img, "-vf",
          `scale=1080:1920,format=yuv420p,fps=30,fade=t=in:st=0:d=${fade},fade=t=out:st=${Math.max(0, f.seconds - fade)}:d=${fade}`,
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", clip]);
        list.push(`file '${clip.replace(/\\/g, "/")}'`);
      }
      await writeFile(join(work, "list.txt"), list.join("\n"));
      await ff(["-f", "concat", "-safe", "0", "-i", join(work, "list.txt"), "-c", "copy", silent]);
    } else {
      const list: string[] = [];
      for (const [i, f] of frames.entries()) {
        const file = join(work, `f${i}.jpg`);
        await writeFile(file, await frameJpg(f, i, opts.design));
        list.push(`file '${file.replace(/\\/g, "/")}'`, `duration ${f.seconds}`);
      }
      list.push(list[list.length - 2]); // concat demuxer needs the last file repeated
      await writeFile(join(work, "list.txt"), list.join("\n"));
      await ff(["-f", "concat", "-safe", "0", "-i", join(work, "list.txt"), "-vf", "scale=1080:1920,format=yuv420p,fps=30",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-t", String(total), silent]);
    }
    await ff(["-i", silent, ...(audio ? ["-i", audio] : ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"]),
      "-map", "0:v", "-map", "1:a", "-c:v", "copy", ...(audio ? ["-af", `afade=t=out:st=${Math.max(0, total - 1)}:d=1`] : []),
      "-c:a", "aac", "-shortest", "-t", String(total), "-movflags", "+faststart", out]);
    // Older renders of this post are out of date now.
    if (/^[0-9a-f-]{36}$/.test(postId)) for (const f of await readdir(dir)) {
      if ((f === `${postId}.mp4` || (f.startsWith(`${postId}-`) && f.endsWith(".mp4"))) && f !== `${postId}-${hash}.mp4`) await rm(join(dir, f), { force: true });
    }
    return out;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// ============================================================================================ Social kit templates
// The rest of the kit's components (PostFrame grounds, Stamp, AdPost/PitchCard, StatFigure, ChartDonut, BarGraph,
// HoursChart, Infographic, Comparison, Manifesto, PledgeCard, PolicyCard, BannerImage, BuildLog, ShiftDiariesCover,
// SkillSpotlight, VettedCertificate, Carousel/GettingStarted, JobPostCard samples and EmailKit headers).

export const FORMATS = {
  square: [1080, 1080], portrait: [1080, 1350], story: [1080, 1920], banner: [1500, 500], linkedin: [1584, 396], fbcover: [851, 315], link: [1200, 628], email: [1200, 400],
} as const;
export type Format = keyof typeof FORMATS;

type Ground = { bg: string; fg: string; sub: string; hi: string; punch: string; dark: boolean; rule: string };
const GROUND: Record<string, Ground> = {
  paper: { bg: C.paper, fg: C.ink, sub: C.ink6, hi: "#a86f0a", punch: C.paper2, dark: false, rule: "#cdc4b0" },
  kola: { bg: C.kola8, fg: C.paper, sub: C.kola1, hi: C.ochre3, punch: C.kola9, dark: true, rule: C.kola7 },
  ink: { bg: C.ink, fg: C.paper, sub: C.paper2, hi: C.ochre3, punch: "#000000", dark: true, rule: "#2c322e" },
  ochre: { bg: C.ochre, fg: C.ink, sub: "#3b2b06", hi: C.kola8, punch: "#c4870f", dark: false, rule: "#b98314" },
};
const STAMP_C = { ok: ["#1f7a4d", C.kola3], paid: ["#a86f0a", C.ochre3], id: [C.kola7, C.kola1], new: ["#b5482a", "#ef9a7c"] } as const;
const CLAY = "#b5482a";

/** Text with *highlighted* phrases (the kit's one highlighted phrase per hook), wrapped to the width. */
function rich(text: string, x: number, y: number, size: number, maxW: number, g: Ground, o: { lh?: number; max?: number; weight?: number; anchor?: string; color?: string; font?: string } = {}) {
  const per = Math.max(6, Math.floor(maxW / (size * (o.font === MONO ? 0.62 : 0.54))));
  const ls = wrap(text, per, o.max ?? 5);
  const lh = o.lh ?? Math.round(size * 1.14);
  let on = false;
  const svg = ls.map((l, i) => {
    const parts = l.split("*");
    const spans = parts.map((p, j) => { if (j > 0) on = !on; return p ? `<tspan fill="${on ? g.hi : o.color ?? g.fg}">${esc(p)}</tspan>` : ""; }).join("");
    return `<text xml:space="preserve" x="${x}" y="${y + i * lh}" font-size="${size}" font-family="${o.font ?? SANS}" font-weight="${o.weight ?? 800}"${o.anchor ? ` text-anchor="${o.anchor}"` : ""}>${spans}</text>`;
  }).join("");
  return { svg, h: ls.length * lh, n: ls.length };
}
const stampSvg = (...a: Parameters<typeof stampRaw>) => el("stamps", stampRaw(...a));
function stampRaw(x: number, y: number, text: string, kind: keyof typeof STAMP_C = "ok", onDark = false, rot = -4, size = 28) {
  const color = STAMP_C[kind]?.[onDark ? 1 : 0] ?? STAMP_C.ok[0];
  const w = Math.round(text.length * size * 0.66 + size * 1.6), h = Math.round(size * 2);
  return `<g transform="rotate(${rot} ${x + w / 2} ${y + h / 2})"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="none" stroke="${color}" stroke-width="4"/><rect x="${x + 6}" y="${y + 6}" width="${w - 12}" height="${h - 12}" rx="5" fill="none" stroke="${color}" stroke-width="1.5" opacity=".6"/><text x="${x + w / 2}" y="${y + h / 2 + size * 0.36}" text-anchor="middle" font-size="${size}" font-family="${MONO}" font-weight="700" fill="${color}" letter-spacing="2">${esc(text.toUpperCase())}</text></g>`;
}
const stampW = (text: string, size = 28) => Math.round(text.length * size * 0.66 + size * 1.6);
/** Up to two stamps, right-aligned to `right`. */
function stampsAt(list: any[] | undefined, right: number, y: number, g: Ground, size = 28) {
  let x = right;
  return (list ?? []).slice(0, 2).reverse().map((s, i) => { x -= stampW(s.text, size) + (i ? 24 : 0); return stampSvg(x, y, s.text, s.kind, g.dark, i % 2 ? -4 : 3, size); }).join("");
}
const button = (...a: Parameters<typeof buttonRaw>) => el("button", buttonRaw(...a));
function buttonRaw(x: number, y: number, text: string, g: Ground, size = 34) {
  const w = Math.round(text.length * size * 0.56 + 96), h = Math.round(size * 2.4);
  const bg = g.bg === C.ochre ? C.ink : g.dark ? C.ochre : C.kola8, fg = g.bg === C.ochre ? C.paper : g.dark ? C.ink : C.white;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${bg}"/><text x="${x + w / 2}" y="${y + h / 2 + size * 0.36}" text-anchor="middle" font-size="${size}" font-family="${SANS}" font-weight="800" fill="${fg}">${esc(text)} →</text>`;
}
function ticket(x: number, y: number, w: number, t: { code?: string; title: string; meta?: string; pay?: string; stamp?: { text: string; kind: any } ; hot?: boolean }, h = 120) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${C.white}" stroke="${t.hot ? C.ochre : C.paper2}" stroke-width="${t.hot ? 4 : 2}" stroke-dasharray="${t.hot ? "" : "10 6"}"/>
    <rect x="${x + 24}" y="${y + h / 2 - 34}" width="68" height="68" rx="12" fill="${C.kola1}"/><text x="${x + 58}" y="${y + h / 2 + 11}" text-anchor="middle" font-size="28" font-family="${MONO}" font-weight="700" fill="${C.kola8}">${esc(t.code ?? "")}</text>
    <text x="${x + 116}" y="${y + h / 2 - 6}" font-size="32" font-family="${SANS}" font-weight="700" fill="${C.ink}">${esc(String(t.title).slice(0, 30))}</text>
    ${t.meta ? `<text x="${x + 116}" y="${y + h / 2 + 34}" font-size="24" font-family="${SANS}" fill="${C.ink6}">${esc(t.meta)}</text>` : ""}
    ${t.pay ? `<text x="${x + w - 28}" y="${y + h / 2 + 12}" text-anchor="end" font-size="32" font-family="${MONO}" font-weight="700" fill="${C.kola7}">${esc(t.pay)}</text>` : ""}
    ${t.stamp ? stampSvg(x + w - 40 - (t.stamp.text.length * 15 + 38), y + h / 2 - 24, t.stamp.text, t.stamp.kind, false, -3, 22) : ""}`;
}

/** PostFrame: ground, punch holes, logo (on a paper plate when ochre), content, dashed footer rule, tag. */
function board(W: number, H: number, g: Ground, body: string, o: { foot?: string; pager?: string; noPunch?: boolean; logoH?: number; footY?: number; tag?: boolean } = {}) {
  const lh = o.logoH ?? (H < 700 ? 44 : 64), pad = H < 700 ? 48 : 72;
  const logoSvg = g.bg === C.ochre
    ? `<!--el:logo--><rect x="${pad - 16}" y="${pad - 12}" width="${lh * 3.6 + 32}" height="${lh + 24}" rx="12" fill="${C.paper}"/><!--/el:logo-->${brand(pad, pad, false, lh)}`
    : brand(pad, pad, g.dark, lh);
  const footY = o.footY ?? H - (H < 700 ? 40 : 70);
  const pager = o.pager ? (() => {
    const [a, b] = o.pager.split("/").map((n) => Number(n.trim()));
    return `<text x="${W - pad}" y="${pad + lh * 0.7}" text-anchor="end" font-size="28" font-family="${MONO}" font-weight="700" fill="${g.sub}">${a} / ${b}</text>
      <rect x="${W - pad - 160}" y="${pad + lh + 6}" width="160" height="6" rx="3" fill="${g.rule}"/><rect x="${W - pad - 160}" y="${pad + lh + 6}" width="${(160 * a) / b}" height="6" rx="3" fill="${g.hi}"/>`;
  })() : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${g.bg}"/>
    ${o.noPunch ? "" : punches(W, g.punch)}${logoSvg}${pager}${body}
    <line x1="${pad}" y1="${footY - (H < 700 ? 34 : 50)}" x2="${W - pad}" y2="${footY - (H < 700 ? 34 : 50)}" stroke="${g.rule}" stroke-width="2" stroke-dasharray="12 10"/>
    ${o.foot ? `<text x="${pad}" y="${footY}" font-size="${H < 700 ? 22 : 30}" font-family="${SANS}" font-weight="700" fill="${g.sub}">${esc(o.foot)}</text>` : ""}
    ${o.tag === false ? "" : `<!--el:tag--><text x="${W - pad}" y="${footY}" text-anchor="end" font-size="${H < 700 ? 22 : 30}" font-family="${SANS}" font-weight="700" fill="${g.dark ? C.ochre3 : g.bg === C.ochre ? C.ink : C.kola7}">#EverySkillPays</text><!--/el:tag-->`}</svg>`;
}

/** The kit templates. Returns null for templates handled by the older renderer above. */
function kitSvg(card: Card, W: number, H: number, opts: { pager?: string; foot?: string }): string | null {
  const g = GROUND[card.ground ?? ""] ?? GROUND[{ ad: "kola", manifesto: "ink", certificate: "ochre", banner: "kola", emailhead: "kola", diaries: "ink", myth: "kola", quote: "ink" }[card.template as string] ?? "paper"];
  const pad = 72, inner = W - pad * 2;
  const foot = opts.foot ?? card.foot;
  const t = card.template;

  const eyebrowAt = (y: number, text?: string) => text ? `<text x="${pad}" y="${y}" font-size="30" font-family="${MONO}" font-weight="700" fill="${g.hi}" letter-spacing="4">${esc(String(text).toUpperCase())}</text>` : "";
  const label = (x: number, y: number, text: string, color: string) => {
    const w = Math.round(text.length * 19 + 56);
    return `<rect x="${x}" y="${y - 38}" width="${w}" height="52" rx="26" fill="none" stroke="${color}" stroke-width="3"/><text x="${x + w / 2}" y="${y - 3}" text-anchor="middle" font-size="26" font-family="${MONO}" font-weight="800" fill="${color}" letter-spacing="3">${esc(text.toUpperCase())}</text>`;
  };
  const tall = H > 1500;

  if (t === "myth") { // MythFact: the myth struck out, the fact underneath
    const bad = g.dark ? "#e07a5f" : CLAY, good = g.dark ? C.kola3 : C.kola7;
    let y = tall ? H * 0.3 : H * 0.27;
    const mythSize = tall ? 72 : 60, per = Math.max(6, Math.floor(inner / (mythSize * 0.54)));
    const mythLines = wrap(String(card.myth ?? ""), per, 3);
    const myth = mythLines.map((l, i) => {
      const ly = y + 30 + mythSize + i * Math.round(mythSize * 1.18), w = Math.min(inner, l.replace(/\*/g, "").length * mythSize * 0.52);
      return `<text xml:space="preserve" x="${pad}" y="${ly}" font-size="${mythSize}" font-family="${SANS}" font-weight="800" fill="${g.sub}">${esc(l.replace(/\*/g, ""))}</text><line x1="${pad - 6}" y1="${ly - mythSize * 0.32}" x2="${pad + w + 6}" y2="${ly - mythSize * 0.32}" stroke="${bad}" stroke-width="7" stroke-linecap="round"/>`;
    }).join("");
    y += 30 + mythSize + mythLines.length * Math.round(mythSize * 1.18) + 40;
    const factSize = tall ? 104 : String(card.fact ?? "").length > 40 ? 76 : 92;
    const fact = rich(String(card.fact ?? ""), pad, y + 40 + factSize, factSize, inner, g, { max: 4 });
    const body = card.body ? rich(card.body, pad, y + 40 + factSize + fact.h + 10, 38, inner, g, { weight: 400, color: g.sub, max: 4, lh: 52 }) : { svg: "" };
    return board(W, H, g, `${eyebrowAt(tall ? 260 : 210, card.eyebrow ?? "Myth vs fact")}${label(pad, (tall ? H * 0.3 : H * 0.27), "Myth", bad)}${myth}${label(pad, y, "Fact", good)}${fact.svg}${body.svg}`, { pager: opts.pager, foot });
  }

  if (t === "quote") { // QuoteCard: the emotional truth, in someone's own words
    const qy = tall ? Math.round(H * 0.3) : 400; // under the eyebrow
    const size = tall ? 96 : String(card.quote ?? "").length > 50 ? 72 : 86;
    const mark = `<text x="${pad - 10}" y="${qy}" font-size="${tall ? 300 : 240}" font-family="Georgia, serif" font-weight="700" fill="${g.hi}">&#8220;</text>`;
    const quote = rich(String(card.quote ?? ""), pad, qy + 20 + size, size, inner, g, { max: 6 });
    const sub = card.sub ? rich(card.sub, pad, qy + 20 + size + quote.h + 30, 40, inner, g, { weight: 500, color: g.sub, max: 3, lh: 54 }) : { svg: "" };
    return board(W, H, g, `${eyebrowAt(tall ? 260 : 210, card.eyebrow)}${mark}${quote.svg}${sub.svg}`, { pager: opts.pager, foot });
  }

  if (t === "problem") { // ProblemSolution: what people live, then what the product does
    const top = tall ? 330 : 270, gap = 30, bottom = H - 210;
    const ph = Math.round((bottom - top - gap) * 0.42), ah = bottom - top - gap - ph;
    const panelBg = g.dark ? C.kola9 : C.white, edge = g.dark ? C.kola7 : C.paper2;
    const p = rich(String(card.problem ?? ""), pad + 44, top + 140, tall ? 64 : 54, inner - 88, g, { max: 3, color: g.fg });
    const ay = top + ph + gap;
    const ans = rich(String(card.answer ?? ""), pad + 44, ay + 140, tall ? 60 : 50, inner - 88, { ...g, fg: C.white, hi: C.ochre3 }, { max: 3, color: C.white });
    const body = card.body ? rich(card.body, pad + 44, ay + 140 + ans.h + 14, tall ? 36 : 30, inner - 88, g, { weight: 400, color: C.kola1, max: 3, lh: tall ? 48 : 40 }) : { svg: "" };
    return board(W, H, g, `${eyebrowAt(top - 50, card.eyebrow ?? "Problem → Solution")}
      <rect x="${pad}" y="${top}" width="${inner}" height="${ph}" rx="22" fill="${panelBg}" stroke="${edge}" stroke-width="3" stroke-dasharray="12 8"/>${label(pad + 44, top + 70, "The problem", g.dark ? "#e07a5f" : CLAY)}${p.svg}
      <rect x="${pad}" y="${ay}" width="${inner}" height="${ah}" rx="22" fill="${C.kola7}"/>${label(pad + 44, ay + 70, card.answerLabel ?? "Hourpay's answer", C.ochre3)}${ans.svg}${body.svg}`, { pager: opts.pager, foot });
  }

  if (t === "points") { // BestPerson: a headline, then the few reasons, each a bold word and a line
    const ey = tall ? 300 : 250;
    const size = tall ? 88 : 72;
    const title = rich(String(card.title ?? ""), pad, ey + 40 + size, size, inner, g, { max: 3 });
    const pts = (card.points ?? []) as { label: string; text: string }[];
    const fs2 = tall ? 44 : 36;
    const y0 = ey + 40 + size + title.h + 50, step = Math.max(fs2 * 1.6, Math.min(tall ? 130 : 84, (H - y0 - 250) / Math.max(1, pts.length)));
    const rows = pts.map((pt, i) => {
      const y = y0 + i * step;
      return `<circle cx="${pad + 14}" cy="${y - fs2 * 0.34}" r="12" fill="${C.ochre}"/><text xml:space="preserve" x="${pad + 50}" y="${y}" font-size="${fs2}" font-family="${SANS}"><tspan font-weight="800" fill="${g.fg}">${esc(pt.label)}</tspan><tspan font-weight="400" fill="${g.sub}"> · ${esc(pt.text ?? "")}</tspan></text>`;
    }).join("");
    const stamp = card.stamp ? stampSvg(W - pad - stampW(card.stamp.text, 28), 120, card.stamp.text, card.stamp.kind, g.dark, 3, 28) : "";
    return board(W, H, g, `${eyebrowAt(ey, card.eyebrow)}${title.svg}${rows}${stamp}${card.button ? button(pad, H - 300, card.button, g) : ""}`, { pager: opts.pager, foot });
  }

  if (t === "ad") { // AdPost / PitchCard hook / carousel hook and call-to-action slides
    const eyebrow = card.eyebrow ? `<text x="${pad}" y="${H * 0.24}" font-size="30" font-family="${MONO}" font-weight="700" fill="${g.hi}" letter-spacing="4">${esc(String(card.eyebrow).toUpperCase())}</text>` : "";
    const size = H > 1500 ? 104 : String(card.headline).length > 60 ? 76 : 92;
    const head = rich(card.headline, pad, H * 0.24 + 40 + size, size, inner, g, { max: 6 });
    const bodyY = H * 0.24 + 40 + size + head.h + 10;
    const body = card.body ? rich(card.body, pad, bodyY, 40, inner - 40, g, { weight: 400, color: g.sub, max: 4, lh: 54 }) : { svg: "", h: 0 };
    const btnY = bodyY + body.h + 40;
    return board(W, H, g, `${eyebrow}${head.svg}${body.svg}${card.button ? button(pad, btnY, card.button, g) : ""}${stampsAt(card.stamps, W - pad, H - 260, g)}`, { pager: opts.pager, foot });
  }

  if (t === "bigstep") { // GettingStarted slide: a big step number, one step, one line
    const ny = H > 1500 ? H * 0.46 : H * 0.42;
    const num = `<text x="${pad - 8}" y="${ny}" font-size="${H > 1500 ? 420 : 330}" font-family="${MONO}" font-weight="800" fill="${g.hi}" opacity=".95">${esc(card.n)}</text>`;
    const head = rich(card.headline, pad, ny + 130, 78, inner, g, { max: 3 });
    const body = card.body ? rich(card.body, pad, ny + 130 + head.h + 10, 38, inner, g, { weight: 400, color: g.sub, max: 3, lh: 52 }) : { svg: "" };
    return board(W, H, g, `${num}${head.svg}${body.svg}${card.button ? button(pad, H - 290, card.button, g) : ""}`, { pager: opts.pager, foot });
  }

  if (t === "stat" && card.ground) { // StatFigure on any ground, with the source on the image
    const num = rich(String(card.value), pad, H * 0.5 - 20, String(card.value).length > 5 ? 170 : 230, inner, { ...g, fg: g.hi }, { font: MONO, max: 1 });
    const label = rich(card.label, pad, H * 0.5 + 80, 58, inner, g, { max: 3, weight: 700, lh: 70 });
    return board(W, H, g, `${num.svg}${label.svg}<text x="${pad}" y="${H * 0.5 + 100 + label.h}" font-size="28" font-family="${SANS}" fill="${g.sub}">Source: ${esc(card.source)}</text>`, { pager: opts.pager, foot });
  }

  if (t === "donut") { // ChartDonut: a share of a whole, from 12 o'clock, clockwise
    const titleR = card.title ? rich(card.title, pad, 230, 54, inner, g, { max: 2 }) : { svg: "", h: 0 };
    const r = Math.min(W, H) * 0.19, sw = r * 0.42, cx = W * 0.5, cy = 230 + titleR.h + 20 + r + sw / 2;
    const circ = 2 * Math.PI * r;
    let acc = 0;
    const colors = [C.ochre, g.dark ? C.kola3 : "#d8cfbd", g.dark ? C.kola1 : "#b9ae97"];
    const arcs = (card.slices as any[]).map((s, i) => {
      const len = (Number(s.value) / 100) * circ;
      const a = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${colors[i]}" stroke-width="${sw}" stroke-dasharray="${len} ${circ - len}" stroke-dashoffset="${-acc}" transform="rotate(-90 ${cx} ${cy})"/>`;
      acc += len; return a;
    }).join("");
    const title = titleR.svg;
    const legend = (card.slices as any[]).map((s, i) => `<rect x="${pad + i * 420}" y="${cy + r + sw / 2 + 60}" width="34" height="34" rx="6" fill="${colors[i]}"/><text x="${pad + 50 + i * 420}" y="${cy + r + sw / 2 + 88}" font-size="32" font-family="${SANS}" font-weight="700" fill="${g.fg}">${esc(s.label)} · ${esc(s.value)}%</text>`).join("");
    return board(W, H, g, `${title}${arcs}<text x="${cx}" y="${cy + 36}" text-anchor="middle" font-size="${Math.round(r * 0.55)}" font-family="${MONO}" font-weight="800" fill="${g.fg}">${esc(card.value)}</text>
      ${legend}<text x="${pad}" y="${cy + r + sw / 2 + 150}" font-size="26" font-family="${SANS}" fill="${g.sub}">Source: ${esc(card.source)}</text>`, { pager: opts.pager, foot });
  }

  if (t === "bars") { // BarGraph: vertical bars from zero against a dashed reference line
    const bars = card.bars as { label: string; value: number; display: string }[];
    const max = Math.max(...bars.map((b) => b.value), card.ref?.value ?? 0) * 1.12;
    const top = 320, base = H - 300, ch = base - top, bw = (inner - 40) / bars.length;
    const y = (v: number) => base - (v / max) * ch;
    const title = rich(card.title, pad, 220, 52, inner, g, { max: 2 }).svg;
    const cols = bars.map((b, i) => {
      const x = pad + 20 + i * bw + bw * 0.15, w = bw * 0.7;
      return `<rect x="${x}" y="${y(b.value)}" width="${w}" height="${base - y(b.value)}" rx="8" fill="${i === bars.length - 1 ? C.kola7 : C.kola3}"/>
        <text x="${x + w / 2}" y="${y(b.value) - 16}" text-anchor="middle" font-size="30" font-family="${MONO}" font-weight="700" fill="${g.fg}">${esc(b.display)}</text>
        <text x="${x + w / 2}" y="${base + 44}" text-anchor="middle" font-size="28" font-family="${SANS}" font-weight="700" fill="${g.sub}">${esc(b.label)}</text>`;
    }).join("");
    const ref = card.ref ? `<line x1="${pad}" y1="${y(card.ref.value)}" x2="${W - pad}" y2="${y(card.ref.value)}" stroke="${CLAY}" stroke-width="4" stroke-dasharray="14 10"/>
      <text x="${pad}" y="${y(card.ref.value) - 14}" font-size="26" font-family="${SANS}" font-weight="700" fill="${CLAY}">${esc(card.ref.label)}</text>` : "";
    return board(W, H, g, `${title}<line x1="${pad}" y1="${base}" x2="${W - pad}" y2="${base}" stroke="${g.rule}" stroke-width="3"/>${cols}${ref}
      ${card.example ? stampSvg(W - pad - 290, 250, "Example only", "new", g.dark, 3, 24) : ""}
      ${rich(card.note ?? "", pad, H - 175, 24, inner, g, { weight: 400, color: g.sub, max: 2, lh: 32 }).svg}`, { pager: opts.pager, foot });
  }

  if (t === "hbars") { // HoursChart: horizontal sourced bars on one scale from zero
    const bars = card.bars as { label: string; value: number; display: string; strong?: boolean }[];
    const max = Math.max(...bars.map((b) => b.value)) * 1.15;
    const title = rich(card.title, pad, 230, 58, inner, g, { max: 3 });
    const y0 = 230 + title.h + 50, rowH = Math.min(190, (H - y0 - 300) / bars.length);
    const rows = bars.map((b, i) => {
      const y = y0 + i * rowH, w = (b.value / max) * (inner - 160);
      return `<text x="${pad}" y="${y + 30}" font-size="30" font-family="${SANS}" font-weight="700" fill="${g.fg}">${esc(b.label)}</text>
        <rect x="${pad}" y="${y + 50}" width="${w}" height="64" rx="10" fill="${b.strong ? C.kola7 : g.dark ? C.kola3 : "#d8cfbd"}"/>
        <text x="${pad + w + 20}" y="${y + 96}" font-size="44" font-family="${MONO}" font-weight="800" fill="${b.strong ? g.hi : g.fg}">${esc(b.display)}</text>`;
    }).join("");
    return board(W, H, g, `${title.svg}${rows}${rich(card.note ?? "", pad, H - 210, 28, inner, g, { weight: 600, color: g.fg, max: 2, lh: 36 }).svg}
      <text x="${pad}" y="${H - 140}" font-size="24" font-family="${SANS}" fill="${g.sub}">Source: ${esc(card.source)}</text>`, { pager: opts.pager, foot });
  }

  if (t === "steps") { // Infographic / how-it-works / reasons: numbered steps; story = one ochre line, square = tickets
    const tSize = H > 1500 ? 84 : 64, tY = (card.eyebrow ? 250 : 190) + Math.round(tSize * 0.9);
    const title = rich(card.title, pad, tY, tSize, inner, g, { max: 3 });
    const eyebrow = card.eyebrow ? `<text x="${pad}" y="215" font-size="28" font-family="${MONO}" font-weight="700" fill="${g.hi}" letter-spacing="4">${esc(String(card.eyebrow).toUpperCase())}</text>` : "";
    const steps = card.steps as string[];
    const top = tY + title.h + 20;
    const tickets = card.tickets ? (card.tickets as any[]).map((tk, i) => ticket(pad, top + i * 140, inner, tk)).join("") : "";
    const sTop = top + (card.tickets ? (card.tickets as any[]).length * 140 + 30 : 0);
    let body = "";
    if (H >= 1300 || steps.length > 3) {
      const gap = Math.min(H > 1500 ? 230 : 150, (H - sTop - 330) / steps.length);
      body = `<line x1="${pad + 40}" y1="${sTop + 40}" x2="${pad + 40}" y2="${sTop + 40 + (steps.length - 1) * gap}" stroke="${C.ochre}" stroke-width="6"/>` + steps.map((s, i) => {
        const y = sTop + 40 + i * gap, mark = card.money === i ? "₦" : String(i + 1);
        return `<circle cx="${pad + 40}" cy="${y}" r="38" fill="${card.money === i ? C.ochre : g.dark ? C.kola7 : C.kola8}"/><text x="${pad + 40}" y="${y + 14}" text-anchor="middle" font-size="38" font-family="${MONO}" font-weight="800" fill="${card.money === i ? C.ink : C.white}">${mark}</text>
          ${rich(s, pad + 110, y + 14, gap < 120 ? 34 : gap > 180 ? 48 : 40, inner - 110, g, { weight: 700, max: 2, lh: gap > 180 ? 56 : 44 }).svg}`;
      }).join("");
    } else {
      const w = (inner - 40) / 3;
      body = steps.map((s, i) => `<rect x="${pad + i * (w + 20)}" y="${sTop}" width="${w}" height="330" rx="18" fill="${g.dark ? C.kola9 : C.white}" stroke="${g.dark ? C.kola7 : C.paper2}" stroke-width="3" stroke-dasharray="12 8"/>
        <text x="${pad + i * (w + 20) + 30}" y="${sTop + 100}" font-size="80" font-family="${MONO}" font-weight="800" fill="${card.money === i ? C.ochre : g.hi}">${card.money === i ? "₦" : i + 1}</text>
        ${rich(s, pad + i * (w + 20) + 30, sTop + 170, 34, w - 60, g, { weight: 700, max: 4, lh: 42 }).svg}`).join("");
    }
    const what = card.whatIf ? rich(card.whatIf, pad, H - 200, 30, inner, g, { weight: 600, color: g.sub, max: 2, lh: 38 }).svg : "";
    return board(W, H, g, `${eyebrow}${title.svg}${tickets}${body}${what}${card.button ? button(W - pad - 380, H - 300, card.button, g, 30) : ""}`, { pager: opts.pager, foot });
  }

  if (t === "compare") { // Comparison: categories, never brands; Hourpay last, in kola
    const cols = card.columns as string[], rows = card.rows as { label: string; cells: string[] }[];
    const title = rich(card.title, pad, 220, 56, inner, g, { max: 2 });
    const labelW = 230, cw = (inner - labelW) / cols.length, top = 220 + title.h + 30, rh = Math.min(150, (H - top - 220) / (rows.length + 1));
    const hy = top + rh;
    const head = cols.map((c, i) => `${i === cols.length - 1 ? `<rect x="${pad + labelW + i * cw}" y="${top}" width="${cw}" height="${rh * (rows.length + 1)}" rx="16" fill="${C.kola7}"/>` : ""}
      <text x="${pad + labelW + i * cw + cw / 2}" y="${top + rh * 0.62}" text-anchor="middle" font-size="28" font-family="${SANS}" font-weight="800" fill="${i === cols.length - 1 ? C.white : g.sub}">${esc(c)}</text>`).join("");
    const body = rows.map((r, ri) => {
      const y = hy + ri * rh;
      return `<line x1="${pad}" y1="${y}" x2="${W - pad}" y2="${y}" stroke="${g.rule}" stroke-width="2" stroke-dasharray="8 8"/>
        <text x="${pad}" y="${y + rh * 0.58}" font-size="26" font-family="${MONO}" font-weight="700" fill="${g.sub}">${esc(r.label.toUpperCase())}</text>` +
        r.cells.map((c, ci) => rich(c, pad + labelW + ci * cw + cw / 2, y + rh * 0.45, 26, cw - 24, g, { anchor: "middle", weight: ci === cols.length - 1 ? 800 : 500, color: ci === cols.length - 1 ? C.white : g.fg, max: 2, lh: 32 }).svg).join("");
    }).join("");
    return board(W, H, g, `${title.svg}${head}${body}`, { pager: opts.pager, foot });
  }

  if (t === "manifesto") {
    const belief = rich(card.belief, pad, H * 0.3, 104, inner, g, { max: 3 });
    const ls = (card.lines as string[]).map((l, i) => rich(l, pad, H * 0.3 + belief.h + 50 + i * 120, 40, inner, g, { weight: 500, color: g.sub, max: 2, lh: 50 }).svg).join("");
    const mission = rich(card.mission, pad, H - 330, 30, inner, g, { font: MONO, weight: 700, color: C.ochre3, max: 4, lh: 42 });
    return board(W, H, g, `${belief.svg}${ls}${mission.svg}`, { pager: opts.pager, foot });
  }

  if (t === "pledge") {
    const id = rich(card.identity, pad, 290, 84, inner, g, { max: 3 });
    const y = 290 + id.h + 30, ch = 120 * (card.fields as string[]).length + 60;
    const fields = (card.fields as string[]).map((f, i) => `<text x="${pad + 40}" y="${y + 80 + i * 120}" font-size="26" font-family="${MONO}" font-weight="700" fill="${C.ink6}">${esc(f.toUpperCase())}</text>
      <line x1="${pad + 40}" y1="${y + 130 + i * 120}" x2="${W - pad - 40}" y2="${y + 130 + i * 120}" stroke="${C.paper2}" stroke-width="3"/>`).join("");
    const pledge = rich(card.pledge, pad, y + ch + 90, 38, inner, g, { weight: 700, max: 3, lh: 50 });
    return board(W, H, g, `${id.svg}<rect x="${pad}" y="${y}" width="${inner}" height="${ch}" rx="20" fill="${C.paper}"/>${fields}
      ${stampSvg(W - pad - 360, y + ch - 70, "#EverySkillPays", "paid", false, -6, 26)}${pledge.svg}
      ${rich(card.ask ?? "", pad, y + ch + 100 + pledge.h, 32, inner, g, { weight: 500, color: g.sub, max: 2 }).svg}`, { pager: opts.pager, foot: foot ?? "Na we dey build am" });
  }

  if (t === "policy") { // PolicyCard (1200 × 628): the argument left, one sourced figure right
    const lw = W * 0.58;
    const eyebrow = `<text x="56" y="150" font-size="22" font-family="${MONO}" font-weight="700" fill="${g.hi}" letter-spacing="3">${esc(String(card.eyebrow ?? "").toUpperCase())}</text>`;
    const claim = rich(card.claim, 56, 210, 48, lw - 80, g, { max: 4, lh: 56 });
    const body = rich(card.body ?? "", 56, 210 + claim.h + 20, 24, lw - 80, g, { weight: 400, color: g.sub, max: 3, lh: 32 });
    const s = card.stat;
    return board(W, H, g, `${eyebrow}${claim.svg}${body.svg}<rect x="${lw}" y="120" width="${W - lw - 48}" height="${H - 230}" rx="18" fill="${C.white}" stroke="${C.paper2}" stroke-width="2"/>
      <text x="${lw + 32}" y="270" font-size="110" font-family="${MONO}" font-weight="800" fill="${C.ochre}">${esc(s.value)}</text>
      ${rich(s.label, lw + 32, 330, 26, W - lw - 110, g, { weight: 700, max: 3, lh: 32 }).svg}
      ${rich(`Source: ${s.source}`, lw + 32, H - 140, 18, W - lw - 110, g, { weight: 400, color: g.sub, max: 2, lh: 22 }).svg}`, { foot, noPunch: true, logoH: 40 });
  }

  if (t === "banner" || t === "emailhead") { // BannerImage (X, LinkedIn, Facebook) and the EmailKit header
    const small = H < 420, left = W > 1400 && t === "banner" ? 72 : 48;
    const hook = rich(card.headline, left, H * (small ? 0.52 : 0.5), small ? Math.round(H * 0.13) : Math.round(H * 0.15), W * 0.55, g, { max: 2, lh: Math.round(H * (small ? 0.15 : 0.17)) });
    const eyebrow = card.eyebrow ? `<text x="${left}" y="${H * 0.36}" font-size="${Math.round(H * 0.055)}" font-family="${MONO}" font-weight="700" fill="${g.hi}" letter-spacing="3">${esc(String(card.eyebrow).toUpperCase())}</text>` : "";
    const body = card.body ? rich(card.body, left, H * 0.5 + hook.h + 4, Math.round(H * 0.06), W * 0.55, g, { weight: 400, color: g.sub, max: 1 }).svg : "";
    const tks = t === "banner" ? (card.tickets as any[] ?? []).slice(0, 2).map((tk, i) => ticket(W * 0.64, H * 0.22 + i * (H * 0.3), W * 0.3, tk, Math.round(H * 0.24))).join("") : "";
    const st = t === "banner" ? stampsAt(card.stamps, W - left, H * 0.8, g, Math.round(H * 0.045)) : "";
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${g.bg}"/>${punches(W, g.punch)}
      ${brand(left, Math.round(H * 0.08), g.dark, Math.round(H * 0.12))}${eyebrow}${hook.svg}${body}${tks}${st}</svg>`;
  }

  if (t === "buildlog") {
    const KIND: Record<string, [string, string]> = { shipped: ["Shipped", "#1f7a4d"], broke: ["Broke", CLAY], learnt: ["Learnt", "#a86f0a"], next: ["Next", C.ink6] };
    const title = rich(card.title ?? "Build log", pad, 260, 84, inner - 300, g, { max: 2 });
    const rows = (card.rows as { kind: string; text: string }[]).map((r, i) => {
      const y = 260 + title.h + 40 + i * 190;
      const [label, col] = KIND[r.kind] ?? KIND.next;
      return `<rect x="${pad}" y="${y}" width="${inner}" height="160" rx="16" fill="${C.white}" stroke="${C.paper2}" stroke-width="2"/>
        <text x="${pad + 30}" y="${y + 50}" font-size="26" font-family="${MONO}" font-weight="700" fill="${col}" letter-spacing="2">${label.toUpperCase()}</text>
        ${rich(r.text, pad + 30, y + 100, 34, inner - 60, g, { weight: 600, max: 2, lh: 42 }).svg}`;
    }).join("");
    return board(W, H, g, `${stampSvg(W - pad - 220, 200, card.stamp ?? "Friday", "new", false, 5, 32)}${title.svg}${rows}`, { pager: opts.pager, foot: foot ?? "#BuildInPublic" });
  }

  if (t === "diaries") { // ShiftDiariesCover (story): episode, "A day as a … in …", time-stamped moments
    const ep = `<text x="${pad}" y="300" font-size="34" font-family="${MONO}" font-weight="700" fill="${g.hi}" letter-spacing="4">SHIFT DIARIES · ${esc(String(card.episode ?? "").toUpperCase())}</text>`;
    const title = rich(card.title, pad, 420, 96, inner, g, { max: 3 });
    const ms = (card.moments as { time: string; text: string }[]).map((m, i, a) =>
      ticket(pad, 420 + title.h + 60 + i * 160, inner, { code: m.time.slice(0, 5), title: m.text, hot: i === a.length - 1 }, 130)).join("");
    return board(W, H, g, `${ep}${title.svg}${ms}${button(pad, H - 330, card.button ?? "Watch the shift", g)}`, { foot });
  }

  if (t === "spotlight") { // SkillSpotlight (kit version, before platform data): the work, how to get vetted, a way in
    const code = `<rect x="${pad}" y="200" width="120" height="120" rx="20" fill="${g.dark ? C.kola7 : C.kola1}"/><text x="${pad + 60}" y="280" text-anchor="middle" font-size="56" font-family="${MONO}" font-weight="800" fill="${g.dark ? C.white : C.kola8}">${esc(card.code)}</text>
      <text x="${pad + 150}" y="250" font-size="28" font-family="${MONO}" font-weight="700" fill="${g.hi}" letter-spacing="4">SKILL SPOTLIGHT</text>`;
    const name = rich(card.skill, pad, 460, 120, inner, g, { max: 2 });
    let y = 460 + name.h;
    const work = `<text x="${pad}" y="${y}" font-size="26" font-family="${MONO}" font-weight="700" fill="${g.sub}">THE WORK</text>` +
      (card.work as string[]).map((w, i) => `<text x="${pad}" y="${y + 56 + i * 52}" font-size="38" font-family="${SANS}" font-weight="600" fill="${g.fg}">· ${esc(w)}</text>`).join("");
    y += 56 + (card.work as string[]).length * 52 + 40;
    const vet = `<text x="${pad}" y="${y}" font-size="26" font-family="${MONO}" font-weight="700" fill="${g.sub}">GET VETTED</text>${rich(card.vetted, pad, y + 54, 34, inner, g, { weight: 500, max: 3, lh: 44 }).svg}`;
    return board(W, H, g, `${code}${name.svg}${work}${vet}${card.stamp ? stampSvg(W - pad - 300, 210, card.stamp.text, card.stamp.kind, g.dark, 4) : ""}${button(pad, H - 290, card.button ?? "See jobs", g, 30)}`, { pager: opts.pager, foot });
  }

  if (t === "certificate") { // VettedCertificate: always a sample
    const px = 130, py = 210, pw = W - 260, ph = H - 420;
    return board(W, H, g, `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="14" fill="${C.paper}" stroke="${C.ink}" stroke-width="3"/>
      <rect x="${px + 14}" y="${py + 14}" width="${pw - 28}" height="${ph - 28}" rx="8" fill="none" stroke="#a86f0a" stroke-width="2" stroke-dasharray="6 6"/>
      <text x="${W / 2}" y="${py + 90}" text-anchor="middle" font-size="26" font-family="${MONO}" font-weight="700" fill="${C.ink6}" letter-spacing="6">HOURPAY · CERTIFICATE OF SKILL</text>
      <text x="${W / 2}" y="${py + 200}" text-anchor="middle" font-size="76" font-family="${SANS}" font-weight="800" fill="${C.kola8}">${esc(card.trade)}</text>
      <text x="${W / 2}" y="${py + 290}" text-anchor="middle" font-size="40" font-family="${SANS}" font-weight="600" fill="${C.ink}">${esc(card.name ?? "[Worker's name]")}</text>
      <text x="${W / 2}" y="${py + 360}" text-anchor="middle" font-size="30" font-family="${MONO}" fill="${C.ink6}">No. ${esc(card.number ?? "HP-V-000000")}</text>
      ${stampSvg(W / 2 - 110, py + 400, "Vetted", "ok", false, -6, 40)}
      <text x="${W / 2}" y="${py + ph - 50}" text-anchor="middle" font-size="24" font-family="${SANS}" fill="${C.ink6}">${esc(card.validity ?? "Valid 24 months · check the number on Hourpay")}</text>
      ${stampSvg(px + pw - 330, py - 30, "Sample certificate", "new", false, 4, 22)}`, { pager: opts.pager, foot });
  }

  return null;
}
