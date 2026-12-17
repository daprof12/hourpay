import type { FastifyInstance } from "fastify";
import { randomInt } from "node:crypto";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { notFound } from "../lib/util.js";
import { requireUser } from "./auth.js";

/**
 * Vetted-skill certificates. The certificate is a page Hourpay hosts (/v/<number>), so a doctored printout or
 * screenshot still points to the truth: Valid, Expired or Revoked. One per worker per trade; renewing keeps the number.
 * The page shows the full name (it's an identity credential the worker chooses to share), never phone, NIN, address
 * or failed attempts. Scores only if the worker turns them on.
 */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O, 1/I/L
const NUMBER = /^HP-[A-Z]{3}-[0-9A-Z]{5}$/;

export const tradeCode = (category: string) => (category.replace(/[^a-z]/gi, "") + "xxx").slice(0, 3).toUpperCase();
const newNumber = (category: string) => `HP-${tradeCode(category)}-${Array.from({ length: 5 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;

export type CertStatus = "valid" | "expired" | "revoked" | "paused";
export const certStatus = (c: { revoked_at: unknown; valid_until: string | Date; paused_at?: unknown }): CertStatus =>
  c.revoked_at ? "revoked" : new Date(c.valid_until).getTime() < Date.now() ? "expired" : c.paused_at ? "paused" : "valid";

/** Issue (or renew) the certificate when a badge is given. Same number on renewal; a revoked one comes back to life. */
export async function issueCertificate(q: Q, userId: string, category: string, validUntil: string | Date, via: { assessment?: any } = {}) {
  const a = via.assessment;
  const method = !a ? "staff" : !a.center_id ? "online" : a.online_score != null ? "online_practical" : "practical";
  const existing = await q.one(`SELECT number FROM certificates WHERE user_id=$1 AND category=$2`, [userId, category]);
  let number = existing?.number as string | undefined;
  for (let i = 0; !number && i < 8; i++) {
    const n = newNumber(category);
    if (!(await q.one(`SELECT 1 FROM certificates WHERE number=$1`, [n]))) number = n;
  }
  if (!number) throw new Error("Couldn't issue a certificate number");
  {
    const r = await q.one(
      `INSERT INTO certificates (number, user_id, category, valid_until, method, assessment_id, centre_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (user_id, category) DO UPDATE SET issued_at=now(), valid_until=EXCLUDED.valid_until, method=EXCLUDED.method,
              assessment_id=EXCLUDED.assessment_id, centre_id=EXCLUDED.centre_id, revoked_at=NULL
       RETURNING number`,
      [number, userId, category, validUntil, method, a?.id ?? null, a?.center_id ?? null],
    );
    return r.number as string;
  }
}

export async function revokeCertificate(q: Q, where: { assessmentId?: string; userId?: string; category?: string }) {
  if (where.assessmentId) await q.query(`UPDATE certificates SET revoked_at=now(), paused_at=NULL WHERE assessment_id=$1 AND revoked_at IS NULL`, [where.assessmentId]);
  else await q.query(`UPDATE certificates SET revoked_at=now(), paused_at=NULL WHERE user_id=$1 AND category=$2 AND revoked_at IS NULL`, [where.userId, where.category]);
}

const SELECT = `SELECT c.*, k.name AS category_name, u.name AS holder, u.kyc_level, u.handle, u.profile_public,
                       b.name AS centre_name, b.city AS centre_city, b.state AS centre_state, a.online_score, a.practical_score
                  FROM certificates c JOIN users u ON u.id=c.user_id JOIN categories k ON k.slug=c.category
                  LEFT JOIN businesses b ON b.id=c.centre_id LEFT JOIN assessments a ON a.id=c.assessment_id`;

const METHOD: Record<string, string> = {
  online: "Online skills test", practical: "Practical assessment", online_practical: "Online test and practical assessment", staff: "Trade certificate checked by Hourpay",
};

function publicView(c: any, opts: { owner?: boolean } = {}) {
  const status = certStatus(c);
  const scores = c.show_score || opts.owner ? { onlineScore: c.online_score ?? null, practicalScore: c.practical_score ?? null } : null;
  return {
    number: c.number, holder: c.holder, category: c.category, skill: c.category_name,
    method: c.method, methodLabel: METHOD[c.method] ?? c.method,
    centre: c.centre_id ? { id: c.centre_id, name: c.centre_name, city: c.centre_city, state: c.centre_state } : null,
    firstIssuedAt: c.first_issued_at, issuedAt: c.issued_at, validUntil: c.valid_until, status,
    revokedAt: c.revoked_at ?? null,
    verifiedPlus: c.kyc_level >= 3, idVerified: c.kyc_level >= 1,
    profilePath: c.profile_public && c.handle ? `/p/${c.handle}` : null,
    scores: scores && (scores.onlineScore != null || scores.practicalScore != null) ? scores : null,
    verifyPath: `/v/${c.number}`, sharePath: `/c/${c.number}`,
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const day = (d: string | Date) => new Date(d).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });

export function certificateRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/me/certificates", { preHandler: requireUser }, async (req) => {
    const rows = await db.query(`${SELECT} WHERE c.user_id=$1 ORDER BY c.revoked_at IS NOT NULL, c.valid_until DESC`, [req.user!.id]);
    return rows.map((c) => ({ ...publicView(c, { owner: true }), showScore: c.show_score }));
  });

  app.put("/v1/me/certificates/:number", { preHandler: requireUser }, async (req) => {
    const b = z.object({ showScore: z.boolean() }).parse(req.body);
    const r = await db.one(`UPDATE certificates SET show_score=$3 WHERE number=$1 AND user_id=$2 RETURNING number`, [(req.params as any).number, req.user!.id, b.showScore]);
    if (!r) throw notFound("Certificate");
    return { ok: true };
  });

  // Anyone can check a certificate (no login): the QR code and shared links land here.
  app.get("/v1/public/certificates/:number", async (req) => {
    const number = String((req.params as any).number).toUpperCase();
    if (!NUMBER.test(number)) throw notFound("Certificate");
    const c = await db.one(`${SELECT} WHERE c.number=$1 AND u.status <> 'deleted'`, [number]);
    if (!c) throw notFound("Certificate");
    return publicView(c);
  });

  /**
   * Share link (/c/<number>): a tiny page with link-preview tags for WhatsApp and others, which sends people on to the
   * verify page in the app. In production, route /c/* on the web domain to the API.
   */
  app.get("/c/:number", async (req, reply) => {
    const number = String((req.params as any).number).toUpperCase();
    const c = NUMBER.test(number) ? await db.one(`${SELECT} WHERE c.number=$1`, [number]) : null;
    const target = `${config.webOrigin}/v/${encodeURIComponent(number)}`;
    let title = "Hourpay certificate", desc = "Check a Hourpay Vetted certificate.";
    if (c) {
      const s = certStatus(c);
      // Only a valid certificate says "Vetted" in the preview that chat apps show for the link.
      title = s === "valid" ? `${c.holder}: Vetted ${c.category_name}`
        : `${c.holder}: ${c.category_name} certificate ${{ expired: "expired", revoked: "revoked", paused: "under review" }[s]}`;
      desc = s === "valid" ? `Certificate ${c.number} · Valid until ${day(c.valid_until)}. Tap to check it on Hourpay.`
        : s === "expired" ? `Certificate ${c.number} · Expired ${day(c.valid_until)}. Not currently vetted.`
        : s === "paused" ? `Certificate ${c.number} · Paused while Hourpay reviews complaints. Don't rely on it for now.`
        : `Certificate ${c.number} · Revoked by Hourpay. Don't rely on it.`;
    }
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} | Hourpay</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta property="og:type" content="website"><meta property="og:site_name" content="Hourpay">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(target)}"><meta property="og:image" content="${esc(config.webOrigin)}/icon-512.png">
<meta property="og:image:width" content="512"><meta property="og:image:height" content="512"><meta name="twitter:card" content="summary">
<meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${esc(target)}"></head>
<body><p><a href="${esc(target)}">Check this certificate on Hourpay</a></p></body></html>`;
    return reply.type("text/html; charset=utf-8").send(html);
  });
}
