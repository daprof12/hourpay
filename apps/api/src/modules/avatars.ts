import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { bad, notFound } from "../lib/util.js";
import { requireUser } from "./auth.js";

/**
 * Profile photos. A photo is how the other side recognises someone, so it's shown on Me, public profiles, offers,
 * nearby workers and the Door Handshake. It is never used to verify identity: that's the live face check.
 */
export const AVATAR_MAX_BYTES = 400_000;
const TYPES: Record<string, (b: Buffer) => boolean> = {
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/webp": (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};

/** The photo's URL for a user row (needs id and avatar_at), or null. ?v changes on every upload so caches refresh. */
export const avatarUrl = (id: string, at: string | Date | null | undefined) =>
  at ? `/v1/avatars/${id}?v=${new Date(at).getTime().toString(36)}` : null;

export function avatarRoutes(app: FastifyInstance, db: Db) {
  app.put("/v1/me/avatar", { preHandler: requireUser }, async (req) => {
    const { image } = z.object({ image: z.string().max(AVATAR_MAX_BYTES * 1.4 + 100) }).parse(req.body);
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image);
    if (!m) throw bad("Upload a JPG, PNG or WebP photo");
    const bytes = Buffer.from(m[2], "base64");
    if (bytes.length > AVATAR_MAX_BYTES) throw bad("That photo is too big. Try a smaller one");
    if (bytes.length < 200 || !TYPES[m[1]](bytes)) throw bad("That file isn't a photo we can use");
    const id = req.user!.id;
    const r = await db.tx(async (q) => {
      await q.query(
        `INSERT INTO avatars (user_id, mime, data) VALUES ($1,$2,$3)
         ON CONFLICT (user_id) DO UPDATE SET mime=EXCLUDED.mime, data=EXCLUDED.data, updated_at=now()`,
        [id, m[1], bytes],
      );
      return q.one(`UPDATE users SET avatar_at=now() WHERE id=$1 RETURNING avatar_at`, [id]);
    });
    return { avatarUrl: avatarUrl(id, r.avatar_at) };
  });

  app.delete("/v1/me/avatar", { preHandler: requireUser }, async (req) => {
    await db.tx(async (q) => {
      await q.query(`DELETE FROM avatars WHERE user_id=$1`, [req.user!.id]);
      await q.query(`UPDATE users SET avatar_at=NULL WHERE id=$1`, [req.user!.id]);
    });
    return { avatarUrl: null };
  });

  // Public: the URL holds an unguessable user id. Suspended accounts' photos aren't served.
  app.get("/v1/avatars/:id", async (req, reply) => {
    const id = (req.params as any).id as string;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Photo");
    const a = await db.one(`SELECT a.mime, a.data FROM avatars a JOIN users u ON u.id=a.user_id WHERE a.user_id=$1 AND u.status='active'`, [id]);
    if (!a) throw notFound("Photo");
    reply.header("content-type", a.mime).header("cache-control", "public, max-age=604800, immutable").header("x-content-type-options", "nosniff");
    return reply.send(Buffer.from(a.data));
  });
}
