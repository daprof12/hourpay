import { existsSync } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import "./fonts.js"; // before sharp: it reads the font setup once, when it loads
import sharp from "sharp";
import { config } from "../../config.js";
import { captionSvg, frameJpg, hasFfmpeg, uploadPath, type CaptionStyle, type VideoFrame } from "./cards.js";

/**
 * The video timeline, rendered with ffmpeg the way an editing app exports it:
 *  - a video track of clips (the design or one of its slides, big text, an uploaded b-roll video or photo), each
 *    with its length, a trim into the source, an animation (zoom, pan, pop) and a transition into the next clip;
 *  - a caption track of timed captions in the brand style;
 *  - voice and music tracks placed on the timeline, with trim, volume and fades, and the music lowered under the
 *    voice (ducking) when asked.
 * Output: 1080×1920, 30 fps, H.264 + AAC, cached by content so every edit makes a new file.
 */

export const ANIMATIONS = ["none", "zoom-in", "zoom-out", "pan-left", "pan-right", "pop"] as const;
export const TRANSITIONS = ["cut", "fade", "dissolve", "slide-left", "slide-up", "wipe", "zoom", "circle"] as const;
export type Animation = (typeof ANIMATIONS)[number];
export type Transition = (typeof TRANSITIONS)[number];
export type Clip = VideoFrame & { trimStart?: number; animation?: Animation; transition?: Transition; transitionSeconds?: number; muted?: boolean; volume?: number };
export type Caption = { start: number; end: number; text: string; style?: CaptionStyle; position?: "top" | "middle" | "bottom" };
export type Track = { media: string; kind: "voice" | "music"; start: number; trimStart?: number; seconds?: number; volume?: number; fadeIn?: number; fadeOut?: number };
export type Timeline = { frames: Clip[]; captions?: Caption[]; tracks?: Track[]; duck?: boolean; transition?: "cut" | "fade"; audio?: string | null };

const XFADE: Record<Exclude<Transition, "cut">, string> = { fade: "fade", dissolve: "dissolve", "slide-left": "slideleft", "slide-up": "slideup", wipe: "wipeleft", zoom: "zoomin", circle: "circleopen" };
const FPS = 30, W = 1080, H = 1920;
const exec = promisify(execFile);
const FF = () => process.env.FFMPEG_PATH || "ffmpeg";
const ff = (args: string[], timeout = 300_000) => exec(FF(), ["-y", "-hide_banner", "-loglevel", "error", ...args], { timeout, maxBuffer: 8 * 1024 * 1024 });
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** An uploaded file by id and the kinds it may be (b-roll is mp4, photos jpg, sound mp3/m4a/wav). */
export function mediaFile(id: string | undefined | null, kind: "video" | "photo" | "audio"): string | null {
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return null;
  const exts = kind === "video" ? ["mp4"] : kind === "photo" ? ["jpg"] : ["m4a", "mp3", "wav"];
  return exts.map((e) => uploadPath(id, e)).find((p) => existsSync(p)) ?? null;
}

/** Length, size and streams of a media file, from ffmpeg's own report. */
export async function probe(file: string): Promise<{ seconds: number; width: number | null; height: number | null; hasVideo: boolean; hasAudio: boolean }> {
  const out: string = await exec(FF(), ["-hide_banner", "-i", file], { timeout: 30_000 }).then((r) => r.stderr, (e) => String(e.stderr ?? ""));
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(out);
  const v = /Stream #[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(out);
  return {
    seconds: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0,
    width: v ? Number(v[1]) : null, height: v ? Number(v[2]) : null,
    hasVideo: /Stream #[^\n]*Video:/.test(out) && !/Video: (mjpeg|png)/.test(out), hasAudio: /Stream #[^\n]*Audio:/.test(out),
  };
}

/** Make an upload ready for the timeline: b-roll as H.264 MP4 (at most 1080 on its short side, 3 minutes), plus a poster. */
export async function prepareVideo(src: string, id: string) {
  const info = await probe(src);
  if (!info.hasVideo || !info.seconds) throw Object.assign(new Error("That file isn't a video we can read. Use an MP4, MOV or WEBM"), { statusCode: 400 });
  const out = uploadPath(id, "mp4");
  await ff(["-i", src, "-t", "180", "-vf", "scale='if(gt(iw,ih),-2,min(1080,iw))':'if(gt(iw,ih),min(1080,ih),-2)',fps=30,format=yuv420p",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", ...(info.hasAudio ? ["-c:a", "aac", "-b:a", "160k"] : ["-an"]), "-movflags", "+faststart", out], 600_000);
  await ff(["-ss", String(Math.min(0.5, info.seconds / 2)), "-i", out, "-frames:v", "1", "-vf", "scale=360:-2", uploadPath(id, "thumb.jpg")]);
  const done = await probe(out);
  return { seconds: Math.min(180, done.seconds), width: done.width, height: done.height, hasAudio: done.hasAudio, bytes: (await stat(out)).size };
}
/** Recorded voice (WEBM/OGG from the browser) becomes M4A; other sound is kept as uploaded. */
export async function prepareAudio(src: string, id: string) {
  const info = await probe(src);
  if (!info.hasAudio || !info.seconds) throw Object.assign(new Error("That file has no sound we can read. Use an MP3, M4A or WAV"), { statusCode: 400 });
  const out = uploadPath(id, "m4a");
  await ff(["-i", src, "-vn", "-t", "600", "-c:a", "aac", "-b:a", "160k", out]);
  return { seconds: Math.min(600, (await probe(out)).seconds), bytes: (await stat(out)).size };
}

/** A still of a clip for the editor: the design or text frame, a photo cover-fitted, or a b-roll frame at its trim. */
export async function clipJpg(f: Clip, i: number, design?: any): Promise<Buffer> {
  const photo = mediaFile(f.media, "photo"), video = mediaFile(f.media, "video");
  if (photo) return sharp(photo).resize(W, H, { fit: "cover" }).jpeg({ quality: 88 }).toBuffer();
  if (video) {
    const r = await exec(FF(), ["-hide_banner", "-loglevel", "error", "-ss", String(f.trimStart ?? 0), "-i", video, "-frames:v", "1",
      "-vf", `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`, "-f", "image2pipe", "-c:v", "mjpeg", "-"], { encoding: "buffer", timeout: 30_000, maxBuffer: 20 * 1024 * 1024 });
    return r.stdout as unknown as Buffer;
  }
  return frameJpg(f, i, design);
}

/** zoompan expressions for each animation, over N output frames (on = output frame number). */
function motion(a: Animation | undefined, n: number): string | null {
  const c = "x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'";
  switch (a) {
    case "zoom-in": return `z='1+0.12*on/${n}':${c}`;
    case "zoom-out": return `z='1.12-0.12*on/${n}':${c}`;
    case "pan-left": return `z='1.15':x='(iw-iw/zoom)*(1-on/${n})':y='ih/2-(ih/zoom/2)'`;
    case "pan-right": return `z='1.15':x='(iw-iw/zoom)*on/${n}':y='ih/2-(ih/zoom/2)'`;
    case "pop": return `z='if(lt(on,9),1.1-0.1*on/9,1)':${c}`;
    default: return null;
  }
}

/** Timeline in seconds: where each clip starts and how long its transition into the next one lasts. */
export function layout(t: Timeline) {
  const clips = t.frames;
  let at = 0;
  const rows = clips.map((c, i) => {
    const tr: Transition = c.transition ?? (t.transition === "fade" ? "fade" : "cut");
    const next = clips[i + 1];
    const out = next && tr !== "cut" ? Math.min(c.transitionSeconds ?? 0.5, c.seconds / 2, next.seconds / 2, 2) : 0;
    const row = { start: at, seconds: c.seconds, transition: out ? tr : ("cut" as Transition), out };
    at += c.seconds;
    return row;
  });
  return { rows, total: r3(at) };
}

type Part = { file: string; start: number; trim: number; seconds: number; volume: number; fadeIn: number; fadeOut: number; kind: "voice" | "music" | "clip" };
/** Every sound on the timeline: voice and music tracks, b-roll with its own sound, and the older single soundtrack. */
async function soundParts(t: Timeline): Promise<Part[]> {
  const { rows, total } = layout(t), parts: Part[] = [];
  const tracks: Track[] = [...(t.tracks ?? [])];
  if (t.audio) tracks.push({ media: t.audio, kind: "music", start: 0, fadeOut: 1 });
  for (const tk of tracks) {
    const file = mediaFile(tk.media, "audio");
    if (!file || tk.start >= total) continue;
    const len = (await probe(file)).seconds - (tk.trimStart ?? 0);
    const seconds = Math.min(tk.seconds ?? len, len, total - tk.start);
    if (seconds > 0.05) parts.push({ file, start: tk.start, trim: tk.trimStart ?? 0, seconds, volume: tk.volume ?? 1, fadeIn: tk.fadeIn ?? 0, fadeOut: tk.fadeOut ?? 0, kind: tk.kind });
  }
  for (const [i, c] of t.frames.entries()) {
    const file = mediaFile(c.media, "video");
    if (file && !c.muted && (await probe(file)).hasAudio) parts.push({ file, start: rows[i].start, trim: c.trimStart ?? 0, seconds: rows[i].seconds, volume: c.volume ?? 1, fadeIn: 0.05, fadeOut: 0.1, kind: "clip" });
  }
  return parts;
}
const mix = (ls: string[], name: string, graph: string[]) => (ls.length === 1 ? ls[0] : (graph.push(`${ls.join("")}amix=inputs=${ls.length}:normalize=0:duration=longest[${name}]`), `[${name}]`));
/** Place the sounds on the timeline: one label for the voice, one for the music (lowered under the voice), one per clip. */
function soundGraph(parts: Part[], duck: boolean, inputs: string[], graph: string[], idx: number) {
  const labels: Record<Part["kind"], string[]> = { voice: [], music: [], clip: [] };
  for (const [j, p] of parts.entries()) {
    inputs.push("-i", p.file);
    const ms = Math.round(p.start * 1000), sec = r3(p.seconds);
    const fades = [p.fadeIn > 0 ? `afade=t=in:d=${r3(Math.min(p.fadeIn, sec / 2))}` : "", p.fadeOut > 0 ? `afade=t=out:st=${r3(Math.max(0, sec - p.fadeOut))}:d=${r3(Math.min(p.fadeOut, sec))}` : ""].filter(Boolean).join(",");
    graph.push(`[${idx + j}:a]atrim=start=${r3(p.trim)}:duration=${sec},asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo${fades ? `,${fades}` : ""},volume=${r3(p.volume)},adelay=${ms}|${ms}[a${j}]`);
    labels[p.kind].push(`[a${j}]`);
  }
  let voice = labels.voice.length ? mix(labels.voice, "vox", graph) : null;
  let music = labels.music.length ? mix(labels.music, "mus", graph) : null;
  if (voice && music && duck) {
    graph.push(`${voice}asplit=2[voxa][voxkey]`, `${music}[voxkey]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[musd]`);
    voice = "[voxa]"; music = "[musd]";
  }
  return { voice, music, clips: labels.clip };
}

/** The voice and the music as separate sound files as long as the video, with when each is heard (for Canva). */
export async function renderStems(t: Timeline, dir: string): Promise<{ kind: "voice" | "music"; file: string; spans: [number, number][] }[]> {
  const parts = (await soundParts(t)).filter((p) => p.kind !== "clip"), { total } = layout(t);
  if (!parts.length) return [];
  const inputs: string[] = [], graph: string[] = [], maps: string[] = [];
  const s = soundGraph(parts, !!t.duck, inputs, graph, 0);
  const stems = (["voice", "music"] as const).filter((k) => s[k]).map((kind) => {
    const file = join(dir, `${kind}.wav`);
    graph.push(`${s[kind]}apad,atrim=0:${total}[${kind}]`); maps.push("-map", `[${kind}]`, "-c:a", "pcm_s16le", file);
    return { kind, file, spans: parts.filter((p) => p.kind === kind).map((p): [number, number] => [p.start, p.start + p.seconds]) };
  });
  await ff([...inputs, "-filter_complex", graph.join(";"), ...maps]);
  return stems;
}

export async function renderTimeline(postId: string, t: Timeline, design?: any): Promise<string> {
  const dir = resolve(config.social.mediaDir);
  const usesDesign = t.frames.some((f) => f.use === "design");
  const hash = createHash("sha1").update(JSON.stringify({ v: 2, f: t.frames, c: t.captions ?? [], k: t.tracks ?? [], d: !!t.duck, t: t.transition ?? "cut", a: t.audio ?? null, g: usesDesign ? design ?? null : null })).digest("hex").slice(0, 10);
  const out = join(dir, `${postId}-${hash}.mp4`);
  if (existsSync(out)) return out;
  if (!(await hasFfmpeg())) throw Object.assign(new Error("ffmpeg isn't installed on the server, so videos can't be made. Install it or set FFMPEG_PATH."), { statusCode: 503 });
  const work = join(dir, `tmp-${postId}-${hash}`);
  await mkdir(work, { recursive: true });
  try {
    const { rows, total } = layout(t);
    // 1. Each clip as a uniform segment, long enough to cover its transition into the next one.
    const segs: string[] = [];
    for (const [i, c] of t.frames.entries()) {
      const d = r3(rows[i].seconds + rows[i].out), n = Math.max(1, Math.round(d * FPS)), seg = join(work, `s${i}.mp4`);
      const video = mediaFile(c.media, "video");
      const mo = motion(c.animation, n);
      if (video) {
        const fit = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS}`;
        await ff(["-ss", String(c.trimStart ?? 0), "-t", String(d), "-i", video, "-vf",
          `${fit}${mo ? `,scale=${W * 2}:${H * 2},zoompan=${mo}:d=1:s=${W}x${H}:fps=${FPS}` : ""},tpad=stop_mode=clone:stop_duration=${d},format=yuv420p`,
          "-t", String(d), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", seg]);
      } else {
        const img = join(work, `s${i}.jpg`);
        await writeFile(img, await clipJpg(c, i, design));
        await ff(mo
          ? ["-i", img, "-vf", `scale=${W * 2}:${H * 2},zoompan=${mo}:d=${n}:s=${W}x${H}:fps=${FPS},format=yuv420p`, "-frames:v", String(n), "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", seg]
          : ["-loop", "1", "-t", String(d), "-i", img, "-vf", `scale=${W}:${H},fps=${FPS},format=yuv420p`, "-frames:v", String(n), "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", seg]);
      }
      segs.push(seg);
    }

    // 2. One graph: clips joined with their transitions, captions laid over, sound placed and mixed.
    const inputs: string[] = [];
    const graph: string[] = [];
    segs.forEach((s) => inputs.push("-i", s));
    let v = "[0:v]";
    for (let i = 1; i < segs.length; i++) {
      const p = rows[i - 1];
      graph.push(p.out
        ? `${v}[${i}:v]xfade=transition=${XFADE[p.transition as Exclude<Transition, "cut">]}:duration=${p.out}:offset=${r3(rows[i].start)}[v${i}]`
        : `${v}[${i}:v]concat=n=2:v=1:a=0[v${i}]`);
      v = `[v${i}]`;
    }
    let idx = segs.length;
    for (const [k, cap] of (t.captions ?? []).entries()) {
      const s = r3(Math.max(0, cap.start)), e = r3(Math.min(total, cap.end));
      if (!(e > s) || !cap.text.trim()) continue;
      const png = join(work, `c${k}.png`);
      await writeFile(png, await sharp(Buffer.from(captionSvg(cap.text, cap.style, cap.position))).png().toBuffer());
      inputs.push("-loop", "1", "-t", String(total), "-i", png);
      const fd = Math.min(0.15, (e - s) / 3);
      graph.push(`[${idx}:v]format=rgba,fade=t=in:st=${s}:d=${r3(fd)}:alpha=1,fade=t=out:st=${r3(e - fd)}:d=${r3(fd)}:alpha=1[k${k}]`,
        `${v}[k${k}]overlay=0:0:enable='between(t,${s},${e})'[vc${k}]`);
      v = `[vc${k}]`;
      idx++;
    }
    graph.push(`${v}format=yuv420p[vout]`);

    const { voice, music, clips } = soundGraph(await soundParts(t), !!t.duck, inputs, graph, idx);
    idx = inputs.filter((x) => x === "-i").length;
    const finals: string[] = [];
    for (const l of [voice, music, ...clips]) if (l) finals.push(l);
    if (finals.length) {
      graph.push(`${mix(finals, "mixall", graph)}apad,atrim=0:${total}[aout]`);
    } else {
      inputs.push("-f", "lavfi", "-t", String(total), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
      graph.push(`[${idx}:a]anull[aout]`);
    }
    await ff([...inputs, "-filter_complex", graph.join(";"), "-map", "[vout]", "-map", "[aout]",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-r", String(FPS), "-c:a", "aac", "-b:a", "160k", "-t", String(total), "-movflags", "+faststart", out], 900_000);

    // Older renders of this post are out of date now.
    if (/^[0-9a-f-]{36}$/.test(postId)) for (const f of await readdir(dir)) {
      if ((f === `${postId}.mp4` || (f.startsWith(`${postId}-`) && f.endsWith(".mp4"))) && f !== `${postId}-${hash}.mp4`) await rm(join(dir, f), { force: true });
    }
    return out;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
