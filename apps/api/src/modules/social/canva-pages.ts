import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import "./fonts.js"; // before sharp: it reads the font setup once, when it loads
import sharp from "sharp";
import { captionSvg, cardSvg, frameSvg, type Format } from "./cards.js";
import type { Page, PageClip } from "./pptx.js";
import { layout, mediaFile, probe, renderStems, type Timeline } from "./video.js";

/**
 * A design as pages for Canva, with every element separate (pptx.ts writes the file Canva imports).
 *  - Images: one page per slide.
 *  - Videos: one page per clip, and a new page where a caption comes or goes, because an imported page shows all its
 *    elements for its whole length. Text, shapes and captions are elements, b-roll is a video, a photo a picture.
 *    Canva gives a page the length of the longest clip on it, so each page has a tiny clip parked just off its left
 *    edge, which also carries that page's voice or music (one clip each, to mute, change or delete in Canva).
 * Not carried over: zooms and pans inside a clip, shadows, and caption outlines. Every transition arrives as a fade.
 */

export const imagePages = (card: any, format: Format): Page[] =>
  Array.from({ length: card.template === "carousel" ? Math.max(1, card.slides?.length ?? 1) : 1 }, (_, i) => ({ svg: cardSvg(card, format, i) }));

const W = 1080, H = 1920;
const exec = promisify(execFile);
const ff = (args: string[]) => exec(process.env.FFMPEG_PATH || "ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { timeout: 300_000, maxBuffer: 8 * 1024 * 1024 });
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const inner = (svg: string) => svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const SHORTEST = 0.25; // seconds: a caption this close to a cut starts or ends on the cut
const FADE = 0.5; // seconds Canva fades between two pages, overlapping them

export type Segment = { clip: number; start: number; seconds: number; captions: number[] };
/** The pages of a video: where each starts, how long it shows, its clip and its captions. */
export function segments(t: Timeline): Segment[] {
  const { rows, total } = layout(t);
  const cuts = [...rows.map((r) => r3(r.start)), total];
  for (const c of t.captions ?? []) if (c.text.trim()) for (const at of [c.start, c.end])
    if (at > 0 && at < total && !cuts.some((x) => Math.abs(x - at) < SHORTEST)) cuts.push(r3(at));
  cuts.sort((a, b) => a - b);
  return cuts.slice(0, -1).map((start, i) => {
    const end = cuts[i + 1], mid = (start + end) / 2;
    return {
      start, seconds: r3(end - start), clip: rows.findLastIndex((r) => r.start <= mid),
      captions: (t.captions ?? []).flatMap((c, k) => (c.text.trim() && c.start <= mid && c.end > mid ? [k] : [])),
    };
  }).filter((s) => s.seconds > 0);
}

export async function videoPages(t: Timeline, design?: any): Promise<Page[]> {
  const { rows } = layout(t), segs = segments(t);
  const work = await mkdtemp(join(tmpdir(), "hp-canva-"));
  try {
    const stems = await renderStems(t, work);
    const dot = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#111412" } }).jpeg().toBuffer();
    const pages: Page[] = new Array(segs.length);
    const one = async (s: Segment, n: number) => {
      const f = t.frames[s.clip], into = s.start - rows[s.clip].start, clips: PageClip[] = [];
      const video = mediaFile(f.media, "video"), photo = mediaFile(f.media, "photo");
      const next = segs[n + 1], fades = !!next && next.clip !== s.clip && rows[s.clip].out > 0;
      const shows = r3(s.seconds + (fades ? FADE : 0)); // held under the fade, so the next page still starts on time
      let svg: string;
      if (video) {
        const out = join(work, `v${n}.mp4`), from = (f.trimStart ?? 0) + into;
        const sound = !f.muted && (await probe(video)).hasAudio;
        await ff(["-ss", String(r3(from)), "-t", String(shows), "-i", video,
          "-vf", `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=${shows},format=yuv420p`,
          ...(sound ? ["-af", `volume=${f.volume ?? 1},apad`, "-c:a", "aac", "-b:a", "160k"] : ["-an"]),
          "-t", String(shows), "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-movflags", "+faststart", out]);
        await ff(["-i", out, "-frames:v", "1", "-q:v", "3", `${out}.jpg`]);
        clips.push({ mp4: await readFile(out), poster: await readFile(`${out}.jpg`), x: 0, y: 0, w: W, h: H, name: "Video" });
        svg = blank("");
      } else if (photo) {
        const jpg = await sharp(photo).resize(2160, 2160, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
        svg = blank(`<image href="data:image/jpeg;base64,${jpg.toString("base64")}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>`);
      } else svg = frameSvg(f, s.clip, design);
      const caps = s.captions.map((k) => inner(captionSvg(t.captions![k].text, t.captions![k].style, t.captions![k].position))).join("");
      if (caps) svg = svg.replace(/<\/svg>\s*$/, `${caps}</svg>`);

      const heard = stems.filter((x) => x.spans.some(([a, b]) => a < s.start + s.seconds && b > s.start));
      for (const [i, stem] of (heard.length ? heard : [null]).entries()) {
        const out = join(work, `t${n}-${i}.mp4`);
        await ff(["-f", "lavfi", "-t", String(shows), "-i", "color=c=0x111412:s=64x64:r=30", ...(stem ? ["-ss", String(s.start), "-t", String(s.seconds), "-i", stem.file, "-af", "apad", "-c:a", "aac", "-b:a", "160k"] : []),
          "-t", String(shows), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out]);
        clips.push({ mp4: await readFile(out), poster: dot, x: -160, y: i * 80, w: 64, h: 64, name: stem ? (stem.kind === "voice" ? "Voice" : "Music") : "Page length" });
      }
      pages[n] = { svg, clips, fade: s.clip > 0 && into === 0 && rows[s.clip - 1].out > 0 };
    };
    // A few at a time: each one starts ffmpeg.
    const queue = segs.map((s, n) => [s, n] as const);
    await Promise.all(Array.from({ length: 3 }, async () => { for (let q; (q = queue.shift()); ) await one(...q); }));
    return pages;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
const blank = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#111412"/>${body}</svg>`;
