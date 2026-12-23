import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { ApiError, bad, conflict } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { assure } from "./liveness/policy.js";
import { loadPrefs } from "./locations.js";
import { HOME, idKindOf, isCountry, publicCountry, requireWorkOpen } from "../lib/countries.js";
import { amountsFor, floorFor, money } from "../lib/money.js";
import { ensureHandle } from "./profiles.js";
import { findCity, locationsOf } from "../lib/ngLocations.js";
import { avatarUrl } from "./avatars.js";
import { identityProvider, lookupNin, ninFingerprint, readIdNumber, sealNin } from "./identity.js";
import { namesMatch } from "./wallet.js";

export function profileRoutes(app: FastifyInstance, db: Db) {
  // ?country= gives that country's minimum pay (Nigeria's without it).
  app.get("/v1/categories", async (req) => {
    const asked = String((req.query as any)?.country ?? "").toUpperCase(), country = isCountry(asked) ? asked : HOME;
    return (await db.query(`SELECT slug, name, group_name AS "group", high_safety AS "highSafety", rate_floor_kobo AS "rateFloorKobo", remote_ok AS "remoteOk" FROM categories WHERE active ORDER BY group_name, name`))
      .map((c) => ({ ...c, rateFloorKobo: floorFor(c.rateFloorKobo, country) }));
  });

  app.get("/v1/me", { preHandler: requireUser }, async (req) => {
    // Every user gets a shareable profile link; created once a name exists.
    const pre = await db.one(`SELECT handle, name FROM users WHERE id=$1`, [req.user!.id]);
    if (!pre.handle && pre.name) await ensureHandle(db, req.user!.id);
    const u = await db.one(`SELECT * FROM users WHERE id=$1`, [req.user!.id]);
    const skills = await db.query(
      `SELECT s.category, c.name, s.rate_kobo AS "rateKobo", s.radius_km AS "radiusKm", s.lat, s.lng,
              s.vetted_until AS "vettedUntil", (s.vetted_until > now()) IS TRUE AS vetted,
              CASE WHEN s.reassess_after > now() THEN s.reassess_after END AS "reassessAfter",
              EXISTS (SELECT 1 FROM vetting_reviews v WHERE v.user_id=s.user_id AND v.category=s.category AND v.status='open' AND v.paused_at IS NOT NULL) AS "badgePaused"
         FROM worker_skills s JOIN categories c ON c.slug = s.category WHERE s.user_id=$1`,
      [u.id],
    );
    const lastPass = await db.one(
      `SELECT decided_at FROM liveness_checks WHERE user_id=$1 AND result='pass' ORDER BY decided_at DESC LIMIT 1`,
      [u.id],
    );
    return {
      id: u.id, phone: u.phone, name: u.name, role: u.role, kycLevel: u.kyc_level, ninVerified: u.nin_verified,
      ninLast4: u.nin_last4, idKind: u.id_kind ?? idKindOf(u.country).kind, idName: idKindOf(u.country).name,
      shieldKobo: Number(u.shield_kobo), maxShieldKobo: amountsFor(u.country).maxShieldKobo, minShieldKobo: amountsFor(u.country).minShieldKobo,
      limits: (({ minDepositKobo, minWithdrawKobo, cashDailyCapKobo }) => ({ minDepositKobo, minWithdrawKobo, cashDailyCapKobo }))(amountsFor(u.country)), extraSafety: u.extra_safety, skills,
      lastFaceCheckAt: lastPass?.decided_at ?? null, handle: u.handle, avatarUrl: avatarUrl(u.id, u.avatar_at),
      country: publicCountry(u.country), canChangeCountry: u.kyc_level === 0 && !u.nin_verified,
    };
  });

  app.put("/v1/me", { preHandler: requireUser }, async (req) => {
    const b = z
      .object({
        name: z.string().trim().min(2).max(80).optional(),
        extraSafety: z.boolean().optional(),
        shieldKobo: z.number().int().positive().optional(),
      })
      .parse(req.body);
    const u = await db.one(`SELECT shield_kobo, country FROM users WHERE id=$1`, [req.user!.id]);
    if (b.shieldKobo !== undefined) {
      const a = amountsFor(u.country);
      if (b.shieldKobo > a.maxShieldKobo) throw bad("That is above the highest shield Hourpay allows");
      if (b.shieldKobo < a.minShieldKobo) throw bad(`The shield can't be below ${money(a.minShieldKobo, u.country)}`);
    }
    // Lowering the shield (more protection) is free; raising it (less protection) needs a fresh face check.
    if (b.shieldKobo !== undefined && b.shieldKobo > Number(u.shield_kobo)) await assure(db, req.user!, "raise_shield");
    await db.query(
      `UPDATE users SET name = COALESCE($2, name), extra_safety = COALESCE($3, extra_safety), shield_kobo = COALESCE($4, shield_kobo) WHERE id=$1`,
      [req.user!.id, b.name ?? null, b.extraSafety ?? null, b.shieldKobo ?? null],
    );
    if (b.name) await ensureHandle(db, req.user!.id); // every worker gets a shareable profile link as soon as they have a name
    return { ok: true };
  });

  /**
   * National ID check through the identity provider (modules/identity.ts): a NIN in Nigeria, a Ghana Card in Ghana. The
   * number must exist and the name typed must match the name on it. It's stored encrypted (for later face matches) plus its
   * last 4 digits; the official name replaces what was typed. Dev/tests: any well-formed number except all zeros.
   * (/v1/kyc/nin with {nin} is the same thing, for older app versions.)
   */
  const checkId = async (req: any) => {
    const country = await requireWorkOpen(db, req.user!.id), id = idKindOf(country);
    const raw = z.object({ nin: z.string().max(30).optional(), idNumber: z.string().max(30).optional(), fullName: z.string().trim().min(3) }).parse(req.body);
    const b = { nin: readIdNumber(country, raw.idNumber ?? raw.nin ?? ""), fullName: raw.fullName };
    const rec = await lookupNin(b.nin, b.fullName);
    if (!namesMatch(rec.fullName, b.fullName)) {
      throw bad(`That name doesn't match the name on this ${id.name}. Type your name exactly as it is on your ${id.kind === "nin" ? "NIN slip" : "card"}`);
    }
    // One NIN, one account (not checked with the dev stand-in, where every test account uses a dummy NIN).
    const fp = ninFingerprint(b.nin);
    if (identityProvider() !== "mock" && await db.one(`SELECT 1 FROM users WHERE nin_fingerprint=$2 AND id<>$1 LIMIT 1`, [req.user!.id, fp])) {
      throw conflict("nin_in_use", `This ${id.name} is already on another Hourpay account. Contact support if that's wrong`);
    }
    await db.query(
      `UPDATE users SET nin_verified = true, nin_last4 = $2, name = $3, nin_enc = $4, nin_provider = $5, nin_checked_at = now(), nin_fingerprint = $6, id_kind = $7 WHERE id=$1`,
      [req.user!.id, b.nin.replace(/\D/g, "").slice(-4), rec.fullName, sealNin(b.nin), identityProvider(), fp, id.kind],
    );
    return { ninVerified: true, next: "Complete a face check to reach Level 1" };
  };
  app.post("/v1/kyc/id", { preHandler: requireUser }, checkId);
  app.post("/v1/kyc/nin", { preHandler: requireUser }, checkId);

  app.put("/v1/me/skills/:category", { preHandler: requireUser }, async (req) => {
    const country = await requireWorkOpen(db, req.user!.id); // rates are in the country's money, against its minimum
    const category = (req.params as any).category as string;
    const b = z
      .object({ rateKobo: z.number().int().positive(), radiusKm: z.number().int().min(1).max(100).default(10), lat: z.number().optional(), lng: z.number().optional() })
      .parse(req.body);
    const cat = await db.one(`SELECT * FROM categories WHERE slug=$1 AND active`, [category]);
    if (!cat) throw bad("Unknown or retired skill");
    const floor = floorFor(cat.rate_floor_kobo, country);
    if (b.rateKobo < floor) throw bad(`Rate can't be below ${money(floor, country)}/h`);
    // Where the worker is based: GPS if given, else their last detected location, else the first area they chose.
    let { lat, lng } = b;
    if (lat === undefined || lng === undefined) {
      const p = await loadPrefs(db, req.user!.id);
      const a = p.areas[0];
      const c = p.base ?? (a ? (a.city ? findCity(a.state, a.city) : locationsOf(country).find((x) => x.state === a.state)?.cities[0]) : undefined);
      if (!c) throw bad("Turn on location, or choose your states and cities first");
      ({ lat, lng } = c);
    }
    await db.query(
      `INSERT INTO worker_skills (user_id, category, rate_kobo, radius_km, lat, lng) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, category) DO UPDATE SET rate_kobo=$3, radius_km=$4, lat=$5, lng=$6`,
      [req.user!.id, category, b.rateKobo, b.radiusKm, lat, lng],
    );
    await db.query(`UPDATE users SET place_at=NULL WHERE id=$1 AND place_source IS DISTINCT FROM 'gps'`, [req.user!.id]);
    // Removing a skill and adding it back doesn't lose a Vetted badge that's still on a valid certificate.
    await db.query(
      `UPDATE worker_skills s SET vetted_at=c.issued_at, vetted_until=c.valid_until, vetted_assessment_id=c.assessment_id
         FROM certificates c WHERE s.user_id=$1 AND s.category=$2 AND c.user_id=s.user_id AND c.category=s.category
          AND c.revoked_at IS NULL AND c.valid_until > now() AND s.vetted_until IS NULL`,
      [req.user!.id, category],
    );
    return { ok: true };
  });

  app.delete("/v1/me/skills/:category", { preHandler: requireUser }, async (req) => {
    await db.query(`DELETE FROM worker_skills WHERE user_id=$1 AND category=$2`, [req.user!.id, (req.params as any).category]);
    return { ok: true };
  });
}
