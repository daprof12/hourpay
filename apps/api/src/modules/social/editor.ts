import type { FastifyInstance } from "fastify";
import { existsSync, createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import type { Db, Q } from "../../db.js";
import { config } from "../../config.js";
import { bad, notFound } from "../../lib/util.js";
import { requireAdmin } from "../auth.js";
import { ELEMENTS, FORMATS, cardSvg, elementsIn, frameJpg, groundsFor, renderCard, renderVideo, uploadPath, type Format, type VideoFrame } from "./cards.js";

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
}).strict();
const FrameZ = z.object({
  text: z.string().max(200).optional(), card: z.record(z.string(), z.any()).optional(), slide: z.number().int().min(0).max(20).optional(),
  use: z.literal("design").optional(), seconds: z.number().min(0.5, "Each frame shows for at least half a second").max(15, "Each frame shows for 15 seconds at most"),
}).refine((f) => f.text !== undefined || !!f.card || f.use === "design", "Each frame needs text or a design");
export const VideoZ = z.object({
  frames: z.array(FrameZ).min(1, "A video needs at least one frame").max(20, "20 frames at most"),
  voiceover: z.string().max(3000).nullable().optional(), seconds: z.number().optional(),
  transition: z.enum(["cut", "fade"]).optional(), audio: z.string().uuid().nullable().optional(),
}).refine((v) => v.frames.reduce((t, f) => t + f.seconds, 0) <= 90, "Keep the video to 90 seconds or less");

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
  if (card.video !== undefined && card.video !== null) card = { ...card, video: await checkVideo(q, card.video) };
  return card;
}
export async function checkVideo(q: Pick<Q, "one">, video: unknown) {
  const v = VideoZ.parse(video);
  if (v.audio && !(await q.one(`SELECT 1 FROM social_uploads WHERE id=$1 AND kind='audio'`, [v.audio]))) throw bad("That soundtrack isn't uploaded");
  return { ...v, seconds: v.frames.reduce((t, f) => t + f.seconds, 0) };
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
  return renderVideo(id, video.frames as VideoFrame[], { transition: video.transition, audio: video.audio ?? null, design: card });
}

// ---------------------------------------------------------------------------------------------- uploads and preview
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
    return { id: row.id, kind: b.kind, url: `/v1/social/uploads/${row.id}.${ext}` };
  });
  // Public by unguessable id: photos end up in public posts anyway; the editor plays soundtracks from here.
  app.get("/v1/social/uploads/:file", async (req, reply) => {
    // By id (the editor plays a soundtrack without knowing its type) or id.ext.
    const m = /^([0-9a-f-]{36})(?:\.(jpg|mp3|m4a|wav))?$/.exec((req.params as any).file);
    if (m && !m[2]) m[2] = ["jpg", "mp3", "m4a", "wav"].find((e) => existsSync(uploadPath(m[1], e))) ?? "";
    if (!m || !m[2] || !existsSync(uploadPath(m[1], m[2]))) throw notFound("File");
    reply.header("cache-control", "public, max-age=86400").type({ jpg: "image/jpeg", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" }[m[2]]!);
    return reply.send(createReadStream(uploadPath(m[1], m[2])));
  });

  // Live preview of an unsaved design (or one video frame of it), exactly as it will be posted.
  app.post("/v1/admin/social/render", { preHandler: requireAdmin }, async (req, reply) => {
    const b = z.object({ card: z.record(z.string(), z.any()), slide: z.number().int().min(0).max(20).optional(), frame: z.record(z.string(), z.any()).optional(), i: z.number().int().min(0).max(20).optional() }).parse(req.body);
    const card = await checkCard(db, b.card);
    if (b.frame) {
      const f = z.object({ text: z.string().max(200).optional(), card: z.record(z.string(), z.any()).optional(), slide: z.number().int().min(0).max(20).optional(), use: z.literal("design").optional(), seconds: z.number() }).parse(b.frame);
      return reply.type("image/jpeg").send(await frameJpg(f as VideoFrame, b.i ?? 1, card));
    }
    const fmt: Format = card.format && card.format in FORMATS ? card.format : card.template === "carousel" ? "portrait" : "square";
    return reply.type("image/png").send(await sharp(await renderCard(card, "png", fmt, b.slide ?? 0)).resize({ width: 720, withoutEnlargement: true }).png().toBuffer());
  });
}
