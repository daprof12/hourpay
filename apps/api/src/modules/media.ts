import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import type { Db } from "../db.js";
import { config } from "../config.js";
import { dropFiles, haveFile, keepFile } from "../lib/storage.js";
import { ApiError, bad, conflict, forbidden, hmacHex, notFound } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { hasFfmpeg } from "./social/cards.js";
import { qualifiedFor } from "./assessments.js";

/**
 * Photos, videos and documents on jobs, gigs and work days.
 *
 * - **Job** (the hirer, while it is open): what needs doing, e.g. the broken tap, the wall to paint, a plan as a PDF.
 * - **Gig** (the worker): examples of their work on their listing.
 * - **Work day** (a shift): **before** (either side, before or while the work runs), **after** (the worker, when the work
 *   is done; a job can require at least one before the worker clocks out) and **issue** (either side, once the work is
 *   handed in or in dispute). Day files are locked once a dispute is raised or the day is paid: nobody can take back
 *   evidence. Staff deciding a dispute see every file of the job and the day side by side, with who added it and when.
 *
 * Photos are re-saved (turned upright, at most 2000 px) so the phone's location and other details are not kept.
 * Videos become H.264 MP4 (at most 720 px, 2 minutes) for the same reason. Files are served from signed links that
 * expire, so only people shown them in the app can open them.
 */
export type Target = "job" | "gig" | "shift" | "assessment";
export type Stage = "brief" | "before" | "after" | "issue";
const LIMITS = { photo: 15_000_000, video: 80_000_000, file: 10_000_000 };
const PER_TARGET: Record<Target, number> = { job: 10, gig: 8, shift: 40, assessment: 12 };
const PER_STAGE = 12; // one person, one stage of one day
const exec = promisify(execFile);
const dir = () => resolve(config.media.dir);
const pathOf = (id: string, ext: string) => join(dir(), `${id}.${ext}`);
const EXT = { photo: "jpg", video: "mp4", file: "pdf" } as const;
const namesOf = (id: string, kind: keyof typeof EXT) => [`${id}.${EXT[kind]}`, ...(kind === "file" ? [] : [`${id}.thumb.jpg`])];

function kindOf(b: Buffer): "photo" | "video" | "file" | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "photo";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "photo";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "photo";
  if (b.subarray(4, 8).toString("latin1") === "ftyp") { // MP4/MOV, or HEIC photos from iPhones
    const brand = b.subarray(8, 12).toString("latin1");
    return /^(heic|heix|mif1|msf1|avif)$/.test(brand) ? "photo" : "video";
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video"; // WEBM / MKV
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "file";
  return null;
}

/** A link to a file that works for a few hours (rounded, so the same file keeps one link and stays cached). */
export function mediaUrl(id: string, variant: "full" | "thumb" = "full") {
  const exp = Math.ceil(Date.now() / 3_600_000) * 3_600 + 6 * 3_600;
  const s = hmacHex(config.jwtSecret, `media:${id}:${variant}:${exp}`).slice(0, 32);
  return `/v1/media/${id}${variant === "thumb" ? "/thumb" : ""}?e=${exp}&s=${s}`;
}

export type MediaView = {
  id: string; kind: "photo" | "video" | "file"; stage: Stage; name: string | null; caption: string | null; url: string; thumbUrl: string | null;
  seconds: number | null; width: number | null; height: number | null; bytes: number; at: string; by: { id: string; role: string | null };
};
export const mediaView = (a: any, roles: Record<string, string> = {}): MediaView => ({
  id: a.id, kind: a.kind, stage: a.stage, name: a.name, caption: a.caption, url: mediaUrl(a.id),
  thumbUrl: a.kind === "file" ? null : mediaUrl(a.id, "thumb"),
  seconds: a.seconds == null ? null : Number(a.seconds), width: a.width, height: a.height, bytes: Number(a.bytes), at: a.created_at,
  by: { id: a.owner_id, role: roles[a.owner_id] ?? null },
});

/** Files on these jobs, gigs or days, oldest first, keyed by their id. */
export async function mediaFor(db: Db, target: Target, ids: string[], roles: Record<string, string> = {}) {
  const out = new Map<string, MediaView[]>(ids.map((i) => [i, []]));
  if (!ids.length) return out;
  const rows = await db.query(`SELECT * FROM attachments WHERE target=$1 AND target_id = ANY($2::uuid[]) AND removed_at IS NULL ORDER BY created_at, id`, [target, ids]);
  for (const r of rows) out.get(r.target_id)?.push(mediaView(r, roles));
  return out;
}

/** Who may add (and remove) a file here, given the job, gig or day as it stands now. Throws with what to do instead. */
async function checkAdd(db: Db, userId: string, target: Target, id: string, stage: Stage) {
  if (target === "job") {
    if (stage !== "brief") throw bad("Job files are about the work to do");
    const j = await db.one(`SELECT hirer_id, status FROM jobs WHERE id=$1`, [id]);
    if (!j) throw notFound("Job");
    if (j.hirer_id !== userId) throw forbidden("Only the hirer can add files to a job");
    if (!["draft", "live", "filled"].includes(j.status)) throw conflict("bad_state", "This job is closed");
    return { roles: { [j.hirer_id]: "hirer" } };
  }
  if (target === "gig") {
    if (stage !== "brief") throw bad("Gig files show your work");
    const g = await db.one(`SELECT worker_id FROM gig_listings WHERE id=$1`, [id]);
    if (!g) throw notFound("Gig");
    if (g.worker_id !== userId) throw forbidden("Only the worker can add files to their gig");
    return { roles: { [g.worker_id]: "worker" } };
  }
  if (target === "assessment") {
    // The practical's evidence: an assessor qualified for this trade at the centre, while the candidate is there.
    if (stage !== "before" && stage !== "after") throw bad("Practical evidence is before or after (the finished work)");
    const a = await db.one(`SELECT user_id, center_id, category, status FROM assessments WHERE id=$1`, [id]);
    if (!a?.center_id) throw notFound("Assessment");
    if (a.user_id === userId || !(await qualifiedFor(db, userId, a.center_id, a.category))) throw forbidden("Only an assessor for this trade at the centre can add evidence");
    if (a.status !== "checked_in") throw conflict("evidence_locked", "Evidence is added during the practical. Once the result is in, it's kept for the record");
    return { roles: { [userId]: "assessor" } };
  }
  const s = await db.one(`SELECT s.status, e.worker_id, e.hirer_id FROM shifts s JOIN engagements e ON e.id=s.engagement_id WHERE s.id=$1`, [id]);
  if (!s) throw notFound("Work day");
  const role = s.worker_id === userId ? "worker" : s.hirer_id === userId ? "hirer" : null;
  if (!role) throw forbidden();
  const ok: Record<string, string[]> = {
    before: ["scheduled", "arrived", "in_progress"],
    after: role === "worker" ? ["in_progress", "awaiting_approval"] : [],
    issue: ["awaiting_approval", "disputed"],
    brief: [],
  };
  if (!ok[stage].includes(s.status)) {
    throw conflict("bad_state", stage === "after" && role === "hirer" ? "The worker adds the after photos. Add yours as an issue if something is wrong"
      : stage === "issue" ? "You can add issue evidence once the work is handed in"
      : stage === "brief" ? "Use before, after or issue for a work day" : `This day is ${s.status.replace("_", " ")}, so ${stage} files can't be added now`);
  }
  return { roles: { [s.worker_id]: "worker", [s.hirer_id]: "hirer" } };
}

/** Make an upload safe to keep and show: upright photo without its location; H.264 video; a thumbnail. */
async function store(id: string, kind: "photo" | "video" | "file", raw: Buffer) {
  await mkdir(dir(), { recursive: true });
  if (kind === "file") { await writeFile(pathOf(id, "pdf"), raw); return { width: null, height: null, seconds: null, bytes: raw.length }; }
  if (kind === "photo") {
    const img = sharp(raw, { failOn: "none" }).rotate(); // .rotate() applies the phone's orientation; metadata isn't copied
    const full = await img.clone().resize(2000, 2000, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    await writeFile(pathOf(id, "jpg"), full.data);
    await writeFile(pathOf(id, "thumb.jpg"), await img.resize(480, 480, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer());
    return { width: full.info.width, height: full.info.height, seconds: null, bytes: full.data.length };
  }
  if (!(await hasFfmpeg())) throw new ApiError(503, "video_unavailable", "Videos can't be added right now. Add photos instead");
  const ff = process.env.FFMPEG_PATH || "ffmpeg";
  const src = pathOf(id, "upload");
  await writeFile(src, raw);
  try {
    await exec(ff, ["-y", "-hide_banner", "-loglevel", "error", "-i", src, "-t", "120", "-map_metadata", "-1",
      "-vf", "scale='if(gt(iw,ih),min(1280,iw),-2)':'if(gt(iw,ih),-2,min(1280,ih))',format=yuv420p",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", pathOf(id, "mp4")], { timeout: 600_000 });
    await exec(ff, ["-y", "-hide_banner", "-loglevel", "error", "-ss", "0.5", "-i", pathOf(id, "mp4"), "-frames:v", "1", "-vf", "scale=480:-2", pathOf(id, "thumb.jpg")], { timeout: 60_000 })
      .catch(() => exec(ff, ["-y", "-hide_banner", "-loglevel", "error", "-i", pathOf(id, "mp4"), "-frames:v", "1", "-vf", "scale=480:-2", pathOf(id, "thumb.jpg")], { timeout: 60_000 }));
  } catch {
    await rm(pathOf(id, "mp4"), { force: true });
    throw bad("That video couldn't be read. Use an MP4, MOV or WEBM from your phone's camera");
  } finally { await rm(src, { force: true }); }
  const info = await exec(ff, ["-hide_banner", "-i", pathOf(id, "mp4")]).then((r) => r.stderr, (e) => String(e.stderr ?? ""));
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(info);
  const v = /Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(info);
  return { width: v ? Number(v[1]) : null, height: v ? Number(v[2]) : null, seconds: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null, bytes: (await stat(pathOf(id, "mp4"))).size };
}

async function send(reply: FastifyReply, file: string, type: string, range: string | undefined, name?: string | null) {
  const size = (await stat(file)).size;
  reply.header("content-type", type).header("cache-control", "private, max-age=3600").header("x-content-type-options", "nosniff").header("accept-ranges", "bytes");
  if (name) reply.header("content-disposition", `inline; filename="${name.replace(/[^\w. -]/g, "_")}"`);
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (start >= size || start > end) return reply.status(416).header("content-range", `bytes */${size}`).send();
    reply.status(206).header("content-range", `bytes ${start}-${end}/${size}`).header("content-length", end - start + 1);
    return reply.send(createReadStream(file, { start, end }));
  }
  return reply.header("content-length", size).send(createReadStream(file));
}

export function mediaRoutes(app: FastifyInstance, db: Db) {
  if (!app.hasContentTypeParser("application/octet-stream")) {
    app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: 90_000_000 }, (_req, body, done) => done(null, body));
  }

  // The file is the request body (application/octet-stream); what it is comes from its first bytes, not its name.
  app.post("/v1/media", { preHandler: requireUser, bodyLimit: 90_000_000 }, async (req) => {
    const q = z.object({
      target: z.enum(["job", "gig", "shift", "assessment"]), id: z.string().uuid(), stage: z.enum(["brief", "before", "after", "issue"]).default("brief"),
      name: z.string().trim().max(120).optional(), caption: z.string().trim().max(300).optional(),
    }).parse(req.query);
    const raw = req.body as Buffer;
    if (!Buffer.isBuffer(raw) || raw.length < 100) throw bad("Choose a photo, video or PDF to add");
    const kind = kindOf(raw);
    if (!kind) throw bad("Add a photo (JPG, PNG, WebP, HEIC), a video (MP4, MOV, WEBM) or a PDF");
    if (raw.length > LIMITS[kind]) throw bad(`That ${kind === "file" ? "PDF" : kind} is too big (at most ${LIMITS[kind] / 1_000_000} MB)`);
    const uid = req.user!.id;
    const { roles } = await checkAdd(db, uid, q.target, q.id, q.stage);
    const n = await db.one(
      `SELECT count(*)::int AS all, count(*) FILTER (WHERE stage=$3 AND owner_id=$4)::int AS mine FROM attachments WHERE target=$1 AND target_id=$2 AND removed_at IS NULL`,
      [q.target, q.id, q.stage, uid]);
    if (n.all >= PER_TARGET[q.target]) throw conflict("too_many_files", `At most ${PER_TARGET[q.target]} files here. Remove one first`);
    if (q.target === "shift" && n.mine >= PER_STAGE) throw conflict("too_many_files", `At most ${PER_STAGE} ${q.stage} files from you for this day`);
    const row = await db.one(
      `INSERT INTO attachments (owner_id, target, target_id, stage, kind, name, caption, bytes) VALUES ($1,$2,$3,$4,$5,$6,$7,0) RETURNING id`,
      [uid, q.target, q.id, q.stage, kind, q.name || null, q.caption || null]);
    try {
      const info = await store(row.id, kind, raw);
      // Evidence counts as added only once its lasting copy is kept.
      try { await Promise.all(namesOf(row.id, kind).map((n) => keepFile("hourpay-evidence", n))); }
      catch (e) {
        req.log.error(e);
        await dropFiles("hourpay-evidence", namesOf(row.id, kind));
        throw new ApiError(503, "storage_down", "We couldn't save your file just now. Please try again");
      }
      const a = await db.one(`UPDATE attachments SET bytes=$2, width=$3, height=$4, seconds=$5 WHERE id=$1 RETURNING *`, [row.id, info.bytes, info.width, info.height, info.seconds]);
      return mediaView(a, roles);
    } catch (e) {
      await db.query(`DELETE FROM attachments WHERE id=$1`, [row.id]);
      for (const ext of ["jpg", "thumb.jpg", "mp4", "pdf"]) await rm(pathOf(row.id, ext), { force: true });
      if (e instanceof ApiError) throw e;
      throw bad(kind === "photo" ? "That photo couldn't be read. Try another, or take a screenshot of it" : "That file couldn't be read");
    }
  });

  // Remove your own file. Evidence on a day is kept once it is in dispute or paid.
  app.delete("/v1/media/:id", { preHandler: requireUser }, async (req) => {
    const a = await db.one(`SELECT * FROM attachments WHERE id=$1 AND removed_at IS NULL`, [(req.params as any).id]);
    if (!a || a.owner_id !== req.user!.id) throw notFound("File");
    if (a.target === "shift") {
      const s = await db.one(`SELECT status FROM shifts WHERE id=$1`, [a.target_id]);
      if (["disputed", "approved", "voided"].includes(s?.status)) throw conflict("evidence_locked", "This day is in dispute or paid, so its files are kept for the record");
    }
    if (a.target === "assessment") {
      const s = await db.one(`SELECT status FROM assessments WHERE id=$1`, [a.target_id]);
      if (s?.status !== "checked_in") throw conflict("evidence_locked", "The result is in, so the practical's evidence is kept for the record");
    }
    await db.query(`UPDATE attachments SET removed_at=now() WHERE id=$1`, [a.id]);
    return { removed: true };
  });

  // Signed links only (see mediaUrl): the app hands them to the people who may see the file.
  for (const variant of ["full", "thumb"] as const) {
    app.get(variant === "full" ? "/v1/media/:id" : "/v1/media/:id/thumb", async (req, reply) => {
      const id = (req.params as any).id as string;
      const { e, s } = req.query as { e?: string; s?: string };
      if (!/^[0-9a-f-]{36}$/i.test(id) || !e || !s || Number(e) * 1000 < Date.now()
        || hmacHex(config.jwtSecret, `media:${id}:${variant}:${e}`).slice(0, 32) !== s) throw new ApiError(403, "link_expired", "This link has expired. Open the page again");
      const a = await db.one(`SELECT kind, name FROM attachments WHERE id=$1 AND removed_at IS NULL`, [id]);
      if (!a) throw notFound("File");
      const ext = variant === "thumb" ? "thumb.jpg" : EXT[a.kind as keyof typeof EXT];
      const file = pathOf(id, ext);
      if (!(await haveFile("hourpay-evidence", `${id}.${ext}`))) throw notFound("File");
      const type = variant === "thumb" || a.kind === "photo" ? "image/jpeg" : a.kind === "video" ? "video/mp4" : "application/pdf";
      return send(reply, file, type, req.headers.range, variant === "full" && a.kind === "file" ? a.name : null);
    });
  }
}

/** For a practical result: is there at least one photo or video of the finished work? */
export async function hasPracticalEvidence(db: Db, assessmentId: string) {
  return !!(await db.one(`SELECT 1 FROM attachments WHERE target='assessment' AND target_id=$1 AND stage='after' AND kind IN ('photo','video') AND removed_at IS NULL LIMIT 1`, [assessmentId]));
}

/** For clock-out: has the worker added at least one after photo or video for this day? */
export async function hasAfterProof(db: Db, shiftId: string, workerId: string) {
  return !!(await db.one(`SELECT 1 FROM attachments WHERE target='shift' AND target_id=$1 AND stage='after' AND owner_id=$2 AND kind IN ('photo','video') AND removed_at IS NULL LIMIT 1`, [shiftId, workerId]));
}
