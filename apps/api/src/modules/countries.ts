import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { bad, conflict } from "../lib/util.js";
import { COUNTRIES, codesPerHour, countryName, countryOfZone, countryState, currencyOf, HOME, idKindOf, isCountry, loadCountries, missingFor, publicCountry, signupOpen, workOpen } from "../lib/countries.js";
import { overridesFor } from "../lib/rules.js";
import { amountsFor, builtInAmounts, symbolOf } from "../lib/money.js";
import { locationsOf } from "../lib/ngLocations.js";
import { providers } from "./payments/providers.js";
import { identityProvider } from "./identity.js";
import { requireAdmin, requireUser } from "./auth.js";

export const CountryCode = z.string().trim().toUpperCase().refine(isCountry, "Choose a country from the list");
/** ?country= on admin lists. Missing or empty = every country. */
export const adminCountry = (query: unknown): string | null => {
  const c = (query as any)?.country;
  return c ? CountryCode.parse(c) : null;
};
/** SQL: this user id belongs to someone in the country in parameter $n (or no country is chosen). */
export const inCountry = (userIdSql: string, n: number) => `($${n}::text IS NULL OR ${userIdSql} IN (SELECT id FROM users WHERE country=$${n}))`;

/** What a country runs on, for its page in Admin → Countries. Null where nothing is built yet. */
function setupOf(code: string) {
  const places = locationsOf(code);
  if (!places.length) return null;
  const a = amountsFor(code), pay = providers(code).map((p) => p.name);
  return {
    currency: currencyOf(code), symbol: symbolOf(code), providers: pay, test: pay.includes("sandbox"),
    payIn: code === "GH" ? "Mobile money, card or bank transfer at checkout" : "Transfer to their own Hourpay account, USSD, card or bank",
    payOut: code === "GH" ? "Mobile money (MTN, Telecel, AirtelTigo) or a bank account" : "Bank account",
    webhook: code === HOME ? "/v1/webhooks/paystack" : `/v1/webhooks/paystack/${code.toLowerCase()}`,
    id: idKindOf(code).name, idProvider: identityProvider(), regions: places.length, cities: places.reduce((n, s) => n + s.cities.length, 0),
    ownAmounts: !!builtInAmounts(code), amounts: a, emergency: "112",
  };
}

export function countryRoutes(app: FastifyInstance, db: Db) {
  // The country list for sign-up and the country switcher, with a first guess at where this visitor is: the front
  // door's lookup of their address (ops/cloudflare), else their device's time zone. Only a default; they can change it.
  app.get("/v1/public/countries", async (req) => {
    const seen = String(req.headers["x-hourpay-country"] ?? "").toUpperCase();
    const tz = String((req.query as any)?.tz ?? "").slice(0, 60);
    const detected = isCountry(seen) ? seen : (tz && countryOfZone(tz)) || HOME;
    return { detected, countries: COUNTRIES.map((c) => ({ code: c.code, name: c.name, dial: c.dial, signupOpen: signupOpen(c.code), workOpen: workOpen(c.code), currency: c.currency })) };
  });

  // Picked the wrong country at sign-up, or moved: it can change until the ID check, which ties the account to one country.
  app.put("/v1/me/country", { preHandler: requireUser }, async (req) => {
    const { country } = z.object({ country: CountryCode }).parse(req.body);
    if (!signupOpen(country)) throw conflict("signup_closed", `Hourpay isn't taking sign-ups in ${countryName(country)} right now`);
    const u = await db.one(
      `UPDATE users SET country=$2, state=NULL, city=NULL, place_at=NULL, location_prefs='{}'::jsonb, shield_kobo=$3 WHERE id=$1 AND kyc_level=0 AND NOT nin_verified
          AND NOT EXISTS (SELECT 1 FROM jobs WHERE hirer_id=$1)
          -- A wallet is in one currency: once it has been used, the country stays.
          AND NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE owner_type='user' AND owner_id=$1::text)
          AND NOT EXISTS (SELECT 1 FROM deposits WHERE user_id=$1 AND status='pending' AND created_at > now() - interval '1 day') RETURNING id`,
      [req.user!.id, country, amountsFor(country).defaultShieldKobo]);
    if (!u) throw conflict("country_locked", "Your ID check or your wallet is already in your current country, so it can't be changed here. Contact support if you've moved");
    return { country: publicCountry(country) };
  });

  app.get("/v1/admin/countries", { preHandler: requireAdmin }, async () => {
    const [users, jobs, codes, edits] = await Promise.all([
      db.query(`SELECT u.country, count(*)::int AS users, count(*) FILTER (WHERE u.created_at > now() - interval '30 days')::int AS new_users, count(*) FILTER (WHERE u.kyc_level >= 1)::int AS verified,
                       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM worker_skills s WHERE s.user_id=u.id))::int AS workers FROM users u GROUP BY 1`),
      db.query(`SELECT country, count(*) FILTER (WHERE status='live')::int AS live, count(*) FILTER (WHERE status <> 'draft' AND created_at > now() - interval '30 days')::int AS month FROM jobs GROUP BY 1`),
      db.query(`SELECT country, count(*)::int AS n FROM otp_sends WHERE sent_at > now() - interval '1 day' GROUP BY 1`),
      db.query(`SELECT c.code, c.updated_at, u.name FROM countries c LEFT JOIN users u ON u.id=c.updated_by`),
    ]);
    const of = (rows: any[], k: string, code: string) => rows.find((r) => r[k] === code);
    return COUNTRIES.map((c) => {
      const u = of(users, "country", c.code), j = of(jobs, "country", c.code), e = of(edits, "code", c.code);
      return {
        code: c.code, name: c.name, dial: c.dial, currency: c.currency, timeZone: c.timeZone, signupOpen: countryState(c.code).signupOpen, workOpen: workOpen(c.code), missing: missingFor(c.code),
        codesPerHour: codesPerHour(c.code), codesToday: of(codes, "country", c.code)?.n ?? 0, ownRules: Object.keys(overridesFor(c.code)).length,
        users: u?.users ?? 0, newUsers: u?.new_users ?? 0, verified: u?.verified ?? 0, workers: u?.workers ?? 0, liveJobs: j?.live ?? 0, jobsMonth: j?.month ?? 0,
        changed: e ? { by: e.name ?? "Staff", at: e.updated_at } : null, setup: setupOf(c.code),
      };
    });
  });

  app.put("/v1/admin/countries/:code", { preHandler: requireAdmin }, async (req) => {
    const code = CountryCode.parse((req.params as any).code);
    const b = z.object({
      signupOpen: z.boolean().optional(), workOpen: z.boolean().optional(), codesPerHour: z.number().int().min(1).max(10_000).nullable().optional(),
      note: z.string().trim().max(500).optional(),
    }).parse(req.body);
    const { note, ...change } = b;
    if (!Object.keys(change).length) throw bad("Nothing to change");
    const missing = missingFor(code);
    if (b.workOpen && missing.length) throw conflict("country_not_ready", `Paid work can't start in ${countryName(code)} yet. Still to do: ${missing.join("; ")}`, { missing });
    const before = countryState(code), after = { ...before, ...change };
    await db.tx(async (q) => {
      await q.query(
        `INSERT INTO countries (code, signup_open, work_open, codes_per_hour, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,now())
         ON CONFLICT (code) DO UPDATE SET signup_open=$2, work_open=$3, codes_per_hour=$4, updated_by=$5, updated_at=now()`,
        [code, after.signupOpen, after.workOpen, after.codesPerHour, req.user!.id]);
      await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'country.update',$2,$3)`,
        [req.user!.id, code, JSON.stringify({ from: before, to: after, ...(note ? { note } : {}) })]);
    });
    await loadCountries(db);
    return { ok: true, code, ...countryState(code) };
  });
}
