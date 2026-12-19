import type { FastifyInstance } from "fastify";
import { existsSync, createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import "./fonts.js"; // before sharp: it reads the font setup once, when it loads
import sharp from "sharp";
import { z } from "zod";
import type { Db, Q } from "../../db.js";
import { config } from "../../config.js";
import { keepFile } from "../../lib/storage.js";
import { bad, notFound } from "../../lib/util.js";
import { requireAdmin } from "../auth.js";
import { ELEMENTS, FORMATS, cardSvg, elementsIn, groundsFor, renderCard, uploadPath, type Format } from "./cards.js";
import { ANIMATIONS, TRANSITIONS, clipJpg, layout, prepareAudio, prepareVideo, renderTimeline, type Clip, type Timeline } from "./video.js";
import { createHash, randomBytes } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";

/**
 * The guided editor (Admin → Social): change a design's words, format, background, elements and photo, and a video's
 * frames, timing, fades and soundtrack, with a live preview. Designs stay on the brand templates; only these choices
 * change. A design edited in Canva comes back as files (custom_media) that are posted instead, until staff switch back.
 */

// ------------------------------------------------------------------------------------------------------ validation
export const POST_FORMATS = ["square", "portrait", "story"] as const;
const StyleZ = z.object({
  ground: z.enum(["paper", "kola", "ink", "ochre"]).optional(),
  hide: z.array(z.enum(ELEMENTS)).max(ELEMENTS.length).optional(),
  photo: z.object({ id: z.string().uuid(), strength: z.enum(["light", "medium", "strong"]).optional() }).nullable().optional(),
  tagline: z.string().trim().max(32, "Keep the tag line to 32 characters").optional(),
  logo: z.enum(["light", "dark"]).optional(),
  // Moves and resizes from the canvas editor, by field path ("headline", "steps.2", "slides.1.stamps.0").
  nudge: z.record(z.string().max(80).regex(/^[\w.]+$/, "Unknown field"), z.object({
    dx: z.number().min(-4000).max(4000).optional(), dy: z.number().min(-4000).max(4000).optional(),
    s: z.number().min(0.3, "That's too small to read").max(3, "That's too big for the design").optional(),
  }).strict()).refine((n) => Object.keys(n).length <= 80, "Too many moved elements").optional(),
}).strict();
// A clip on the video track: the design (a slide of it), big text, or an uploaded b-roll video or photo.
const FrameZ = z.object({
  text: z.string().max(200).optional(), card: z.record(z.string(), z.any()).optional(), slide: z.number().int().min(0).max(20).optional(),
  use: z.literal("design").optional(), media: z.string().uuid().optional(),
  seconds: z.number().min(0.3, "Each clip shows for at least 0.3 seconds").max(60, "Each clip shows for a minute at most"),
  trimStart: z.number().min(0).max(600).optional(), animation: z.enum(ANIMATIONS).optional(),
  transition: z.enum(TRANSITIONS).optional(), transitionSeconds: z.number().min(0.1).max(2).optional(),
  muted: z.boolean().optional(), volume: z.number().min(0).max(2).optional(),
}).refine((f) => f.text !== undefined || !!f.card || f.use === "design" || !!f.media, "Each clip needs text, a design or a video or photo");
const CaptionZ = z.object({
  start: z.number().min(0).max(600), end: z.number().min(0).max(600), text: z.string().max(160, "Keep a caption to 160 characters"),
  style: z.enum(["bar", "highlight", "plain"]).optional(), position: z.enum(["top", "middle", "bottom"]).optional(),
}).refine((c) => c.end > c.start, "A caption must end after it starts");
const TrackZ = z.object({
  media: z.string().uuid(), kind: z.enum(["voice", "music"]), start: z.number().min(0).max(600),
  trimStart: z.number().min(0).max(600).optional(), seconds: z.number().min(0.1).max(600).optional(),
  volume: z.number().min(0).max(2).optional(), fadeIn: z.number().min(0).max(10).optional(), fadeOut: z.number().min(0).max(10).optional(),
});
export const VideoZ = z.object({
  frames: z.array(FrameZ).min(1, "A video needs at least one clip").max(40, "40 clips at most"),
  captions: z.array(CaptionZ).max(200, "200 captions at most").optional(), tracks: z.array(TrackZ).max(12, "12 sound tracks at most").optional(),
  duck: z.boolean().optional(),
  voiceover: z.string().max(3000).nullable().optional(), seconds: z.number().optional(),
  transition: z.enum(["cut", "fade"]).optional(), audio: z.string().uuid().nullable().optional(),
}).refine((v) => v.frames.reduce((t, f) => t + f.seconds, 0) <= 180, "Keep the video to 3 minutes or less");

/**
 * Check an edited design before it's saved or previewed: the template can't change, the style and format must be ones
 * the template supports, and uploads must exist.
 */
export async function checkCard(q: Pick<Q, "one">, card: any, was?: any): Promise<any> {
  if (!card || typeof card !== "object" || typeof card.template !== "string") throw bad("That design isn't valid");
  if (JSON.stringify(card).length > 60_000) throw bad("That design is too big");
  if (was && was.template !== card.template) throw bad("The template of a design can't change. Make a new one instead");
  if (card.style !== undefined && card.style !== null) {
    const st = StyleZ.parse(card.style);
    if (st.ground && !groundsFor(card.template).includes(st.ground)) throw bad(`This design can't use the ${st.ground} background`);
    if (st.photo && !(await q.one(`SELECT 1 FROM social_uploads WHERE id=$1 AND kind='photo'`, [st.photo.id]))) throw bad("That photo isn't uploaded");
    card = { ...card, style: st };
  }
  if (card.format !== undefined && card.format !== (was?.format ?? card.format)) {
    // Posts move between square, portrait and story; headers and banners keep their own shape.
    const from = was?.format ?? "square";
    if (!(POST_FORMATS as readonly string[]).includes(from) || !(POST_FORMATS as readonly string[]).includes(card.format)) throw bad("This design keeps its own size");
  }
  if (card.format !== undefined && !(card.format in FORMATS)) throw bad("Unknown format");
  // The layout's own texts, changed for this design (see copyKey in cards.ts).
  if (card.copy !== undefined && card.copy !== null) {
    const copy = z.record(z.string().regex(/^t[0-9a-f]{8}$/, "Unknown text"), z.string().max(200, "Keep a text to 200 characters")).parse(card.copy);
    if (Object.keys(copy).length > 80) throw bad("Too many changed texts");
    card = { ...card, copy };
  }
  if (card.video !== undefined && card.video !== null) card = { ...card, video: await checkVideo(q, card.video) };
  return card;
}
export async function checkVideo(q: Pick<Q, "one">, video: unknown) {
  const v = VideoZ.parse(video);
  const has = async (id: string, kinds: string[]) => !!(await q.one(`SELECT 1 FROM social_uploads WHERE id=$1 AND kind = ANY($2)`, [id, kinds]));
  if (v.audio && !(await has(v.audio, ["audio"]))) throw bad("That soundtrack isn't uploaded");
  for (const f of v.frames) if (f.media && !(await has(f.media, ["video", "photo"]))) throw bad("A clip's video or photo isn't uploaded");
  for (const t of v.tracks ?? []) if (!(await has(t.media, ["audio"]))) throw bad("A voice or music track isn't uploaded");
  return { ...v, seconds: layout(v as Timeline).total };
}

/** What the editor offers for a design: backgrounds, formats and which elements it has. */
export function editorInfo(card: any) {
  if (!card?.template) return null;
  const fmt: Format = card.format && card.format in FORMATS ? card.format : card.template === "carousel" ? "portrait" : "square";
  let elements: string[] = [];
  try { elements = elementsIn(cardSvg({ ...card, style: { ...card.style, hide: [] } }, fmt, 0)); } catch { /* a broken card has no elements */ }
  return {
    grounds: groundsFor(card.template),
    formats: (POST_FORMATS as readonly string[]).includes(fmt) ? [...POST_FORMATS] : [fmt],
    elements,
  };
}

// ----------------------------------------------------------------------------------------------------- media lookup
/** Files a design edited in Canva came back as: images per page, or one video. Kept in mediaDir/canva. */
export type CustomMedia = { source: "canva"; designId: string; kind: "image" | "video"; images?: string[]; video?: string; at: string };
export const canvaFile = (name: string) => join(resolve(config.social.mediaDir), "canva", name);
const safeName = (n: unknown) => typeof n === "string" && /^[\w.-]+$/.test(n);

/** A post or library design as an image: the Canva file for that page if there is one, else the template rendered. */
export async function designImage(row: { card: any; custom_media?: CustomMedia | null }, type: "jpg" | "png" | "svg", format: Format = "square", slide = 0): Promise<Buffer> {
  const cm = row.custom_media;
  const file = cm?.images?.[Math.min(slide, (cm.images?.length ?? 1) - 1)];
  if (cm && file && safeName(file) && existsSync(canvaFile(file))) {
    const img = sharp(await readFile(canvaFile(file)));
    if (type === "svg") type = "png"; // a Canva export has no SVG
    return type === "png" ? img.png().toBuffer() : img.flatten({ background: "#ffffff" }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  }
  return renderCard(row.card, type, format, slide);
}
/** How many images a design has (Canva pages or carousel slides). */
export const imageCount = (row: { card: any; custom_media?: CustomMedia | null }) =>
  row.custom_media?.images?.length ?? (row.card?.template === "carousel" ? row.card.slides?.length ?? 1 : 1);
export const isCanvaVideo = (cm?: CustomMedia | null) => !!cm?.video && safeName(cm.video) && existsSync(canvaFile(cm.video));

/** A post's video file: the Canva export if there is one, else the storyboard rendered (frames can use the design). */
export async function designVideo(id: string, video: any, card: any, cm?: CustomMedia | null): Promise<string | null> {
  if (cm?.video && isCanvaVideo(cm)) return canvaFile(cm.video);
  if (!video?.frames?.length) return null;
  return renderTimeline(id, video as Timeline, card);
}

// ---------------------------------------------------------------------------------------------- uploads and preview
const createHashHex = (s: string) => createHash("sha256").update(s).update(PREVIEW_SALT).digest("hex").slice(0, 24);
const PREVIEW_SALT = randomBytes(16);
const MAX_PHOTO = 12 * 1024 * 1024, MAX_AUDIO = 10 * 1024 * 1024;
function audioType(b: Buffer): "mp3" | "m4a" | "wav" | null {
  if (b.subarray(0, 3).toString("latin1") === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "mp3";
  if (b.subarray(4, 8).toString("latin1") === "ftyp") return "m4a";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WAVE") return "wav";
  return null;
}

export function editorRoutes(app: FastifyInstance, db: Db) {
  // A photo (any common image, made into a JPEG of at most 2160 px) or a soundtrack (MP3, M4A or WAV), as a data URL.
  app.post("/v1/admin/social/uploads", { preHandler: requireAdmin, bodyLimit: 15_000_000 }, async (req) => {
    const b = z.object({ kind: z.enum(["photo", "audio"]), dataUrl: z.string().max(14_500_000), name: z.string().max(120).optional() }).parse(req.body);
    const m = /^data:([\w/+.-]+);base64,(.+)$/s.exec(b.dataUrl);
    if (!m) throw bad("Send the file as a data URL");
    const raw = Buffer.from(m[2], "base64");
    let ext: string, out: Buffer;
    if (b.kind === "photo") {
      if (raw.length > MAX_PHOTO) throw bad("Photos up to 12 MB");
      try { out = await sharp(raw).rotate().resize({ width: 2160, height: 2160, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85, mozjpeg: true }).toBuffer(); }
      catch { throw bad("That file isn't a photo we can read. Use a JPG, PNG or WEBP"); }
      ext = "jpg";
    } else {
      if (raw.length > MAX_AUDIO) throw bad("Soundtracks up to 10 MB");
      const t = audioType(raw);
      if (!t) throw bad("Use an MP3, M4A or WAV file for the soundtrack");
      out = raw; ext = t;
    }
    const row = await db.one(`INSERT INTO social_uploads (kind, ext, bytes, name, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [b.kind, ext, out.length, b.name ?? null, req.user!.id]);
    const path = uploadPath(row.id, ext);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, out);
    await keepFile("hourpay-social", `uploads/${row.id}.${ext}`);
    return { id: row.id, kind: b.kind, url: `/v1/social/uploads/${row.id}.${ext}` };
  });
  // B-roll videos and sound as the file itself (too big for a data URL): video becomes H.264 MP4 with a poster,
  // recorded voice (WEBM/OGG) becomes M4A. Lengths are kept for the timeline.
  app.addContentTypeParser(["application/octet-stream", "video/mp4", "video/quicktime", "video/webm", "audio/webm", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/wav", "audio/x-m4a"],
    { parseAs: "buffer", bodyLimit: 120_000_000 }, (_req, body, done) => done(null, body));
  app.post("/v1/admin/social/uploads/file", { preHandler: requireAdmin, bodyLimit: 120_000_000 }, async (req) => {
    const qy = z.object({ kind: z.enum(["video", "audio"]), name: z.string().max(120).optional() }).parse(req.query);
    const raw = req.body as Buffer;
    if (!Buffer.isBuffer(raw) || raw.length < 64) throw bad("Send the file itself");
    if (qy.kind === "video" && raw.length > 100 * 1024 * 1024) throw bad("Videos up to 100 MB");
    if (qy.kind === "audio" && raw.length > 40 * 1024 * 1024) throw bad("Sound up to 40 MB");
    const tmp = join(tmpdir(), `hp-up-${randomBytes(8).toString("hex")}`);
    await writeFile(tmp, raw);
    try {
      const row = await db.one(`INSERT INTO social_uploads (kind, ext, bytes, name, created_by) VALUES ($1,$2,0,$3,$4) RETURNING id`, [qy.kind, qy.kind === "video" ? "mp4" : "m4a", qy.name ?? null, req.user!.id]);
      await mkdir(dirname(uploadPath(row.id, "mp4")), { recursive: true });
      try {
        if (qy.kind === "video") {
          const v = await prepareVideo(tmp, row.id);
          for (const ext of ["mp4", "thumb.jpg"]) await keepFile("hourpay-social", `uploads/${row.id}.${ext}`);
          await db.query(`UPDATE social_uploads SET bytes=$2, seconds=$3, width=$4, height=$5, has_audio=$6 WHERE id=$1`, [row.id, v.bytes, v.seconds, v.width, v.height, v.hasAudio]);
          return { id: row.id, kind: "video", seconds: v.seconds, width: v.width, height: v.height, hasAudio: v.hasAudio, url: `/v1/social/uploads/${row.id}.mp4`, thumbUrl: `/v1/social/uploads/${row.id}.thumb.jpg`, name: qy.name ?? null };
        }
        const a = await prepareAudio(tmp, row.id);
        await keepFile("hourpay-social", `uploads/${row.id}.m4a`);
        await db.query(`UPDATE social_uploads SET bytes=$2, seconds=$3, has_audio=true WHERE id=$1`, [row.id, a.bytes, a.seconds]);
        return { id: row.id, kind: "audio", seconds: a.seconds, url: `/v1/social/uploads/${row.id}.m4a`, name: qy.name ?? null };
      } catch (e) {
        await db.query(`DELETE FROM social_uploads WHERE id=$1`, [row.id]);
        for (const ext of ["mp4", "m4a", "thumb.jpg"]) await rm(uploadPath(row.id, ext), { force: true });
        throw (e as any).statusCode ? bad((e as Error).message) : bad(qy.kind === "video" ? "That file isn't a video we can read. Use an MP4, MOV or WEBM" : "That file has no sound we can read");
      }
    } finally { await rm(tmp, { force: true }); }
  });
  // The media library: recent uploads to reuse on the timeline.
  app.get("/v1/admin/social/uploads", { preHandler: requireAdmin }, async (req) => {
    const qy = z.object({ kind: z.enum(["photo", "audio", "video"]).optional() }).parse(req.query);
    const rows = await db.query(`SELECT id, kind, ext, name, seconds, width, height, has_audio, created_at FROM social_uploads ${qy.kind ? "WHERE kind=$1" : ""} ORDER BY created_at DESC LIMIT 60`, qy.kind ? [qy.kind] : []);
    return { items: rows.map((r: any) => ({ id: r.id, kind: r.kind, name: r.name, seconds: r.seconds, width: r.width, height: r.height, hasAudio: r.has_audio, at: r.created_at,
      url: `/v1/social/uploads/${r.id}.${r.ext}`, thumbUrl: r.kind === "video" ? `/v1/social/uploads/${r.id}.thumb.jpg` : r.kind === "photo" ? `/v1/social/uploads/${r.id}.jpg` : null })) };
  });
  // Public by unguessable id: photos end up in public posts anyway; the editor plays soundtracks from here.
  app.get("/v1/social/uploads/:file", async (req, reply) => {
    // By id (the editor plays a soundtrack without knowing its type) or id.ext.
    const m = /^([0-9a-f-]{36})(?:\.(jpg|mp3|m4a|wav|mp4|thumb\.jpg))?$/.exec((req.params as any).file);
    if (m && !m[2]) m[2] = ["jpg", "mp3", "m4a", "wav", "mp4"].find((e) => existsSync(uploadPath(m[1], e))) ?? "";
    if (!m || !m[2] || !existsSync(uploadPath(m[1], m[2]))) throw notFound("File");
    const file = uploadPath(m[1], m[2]);
    reply.header("cache-control", "public, max-age=86400").header("accept-ranges", "bytes")
      .type({ jpg: "image/jpeg", "thumb.jpg": "image/jpeg", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", mp4: "video/mp4" }[m[2]]!);
    // Byte ranges, so the editor can seek in b-roll and sound.
    const size = (await stat(file)).size, range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2])), end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) return reply.code(416).header("content-range", `bytes */${size}`).send();
      reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`).header("content-length", end - start + 1);
      return reply.send(createReadStream(file, { start, end }));
    }
    reply.header("content-length", size);
    return reply.send(createReadStream(file));
  });

  // The whole unsaved timeline as an MP4, to play in the editor. Previews are kept an hour.
  app.post("/v1/admin/social/render-video", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ card: z.record(z.string(), z.any()), video: z.any() }).parse(req.body);
    const card = await checkCard(db, b.card);
    const video = await checkVideo(db, b.video);
    const dir = join(resolve(config.social.mediaDir), "previews");
    await mkdir(dir, { recursive: true });
    for (const f of await readdir(dir)) if (Date.now() - (await stat(join(dir, f))).mtimeMs > 3600_000) await rm(join(dir, f), { force: true, recursive: true });
    const key = createHashHex(JSON.stringify({ card, video }));
    const path = await renderTimeline(`previews/p${key}`, video as Timeline, card);
    return { url: `/v1/social/previews/${path.split(/[\\/]/).pop()}`, seconds: video.seconds };
  });
  app.get("/v1/social/previews/:file", async (req, reply) => {
    const f = (req.params as any).file;
    if (!/^p[0-9a-f]{24}-[0-9a-f]{10}\.mp4$/.test(f)) throw notFound("Preview");
    const path = join(resolve(config.social.mediaDir), "previews", f);
    if (!existsSync(path)) throw notFound("Preview");
    reply.header("cache-control", "private, max-age=3600").type("video/mp4");
    return reply.send(createReadStream(path));
  });

  // Live preview of an unsaved design (or one video frame of it), exactly as it will be posted.
  app.post("/v1/admin/social/render", { preHandler: requireAdmin }, async (req, reply) => {
    const b = z.object({ card: z.record(z.string(), z.any()), slide: z.number().int().min(0).max(20).optional(), frame: z.record(z.string(), z.any()).optional(), i: z.number().int().min(0).max(40).optional(), as: z.enum(["png", "svg"]).optional(), width: z.number().int().min(90).max(1080).optional() }).parse(req.body);
    const card = await checkCard(db, b.card);
    if (b.frame) {
      const f = FrameZ.parse(b.frame);
      return reply.type("image/jpeg").send(await sharp(await clipJpg(f as Clip, b.i ?? 1, card)).resize({ width: Math.min(1080, b.width ?? 1080) }).jpeg({ quality: 85 }).toBuffer());
    }
    const fmt: Format = card.format && card.format in FORMATS ? card.format : card.template === "carousel" ? "portrait" : "square";
    if (b.as === "svg") {
      // The canvas editor draws the design itself, with every field tagged so it can be selected and moved.
      const svg = cardSvg(card, fmt, b.slide ?? 0, true);
      const [, w, h] = /width="(\d+)" height="(\d+)"/.exec(svg) ?? [];
      return { svg, width: Number(w), height: Number(h), elements: elementsIn(svg) };
    }
    return reply.type("image/png").send(await sharp(await renderCard(card, "png", fmt, b.slide ?? 0)).resize({ width: 720, withoutEnlargement: true }).png().toBuffer());
  });
}
