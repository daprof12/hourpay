import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { bad } from "../lib/util.js";
import { requireAdmin } from "./auth.js";

/**
 * Settings staff can change in Admin → Settings. Each one overrides a value in config.ts, in place, so the code that
 * reads config picks it up at once. Stored in platform_settings; the built-in values (env or code) are the defaults.
 * Secrets, integrations (payment, WhatsApp, face check provider, AI) and staff stay in the environment / Users.
 * Values are in the units the console shows (percent, naira, hours), not the code's (basis points, kobo, minutes).
 */
interface Field { schema: z.ZodType<any>; get: () => any; set: (v: any) => void }
const num = (min: number, max: number, label: string, int = true) => {
  let s = z.number({ error: `${label}: enter a number` }).min(min, `${label}: at least ${min}`).max(max, `${label}: at most ${max}`);
  if (int) s = s.int(`${label}: whole numbers only`);
  return s;
};
const pct = (max: number, label: string) => num(0, max, label, false).transform((v) => Math.round(v * 100) / 100);
const phone = z.string().transform((s) => {
  const d = s.replace(/\D/g, "");
  return d.length === 11 && d.startsWith("0") ? `234${d.slice(1)}` : d; // 0813… → 234813…
}).refine((d) => /^[1-9]\d{9,14}$/.test(d), "Support number: enter the full number with country code, e.g. +234 813 377 4698");

export const FIELDS: Record<string, Field> = {
  "support.whatsappNumber": { schema: phone, get: () => config.whatsapp.supportNumber, set: (v) => { config.whatsapp.supportNumber = v; } },
  "fees.employerPct": { schema: pct(30, "Hirer fee"), get: () => config.fees.employerBps / 100, set: (v) => { config.fees.employerBps = Math.round(v * 100); } },
  "fees.workerPct": { schema: pct(30, "Worker fee"), get: () => config.fees.workerBps / 100, set: (v) => { config.fees.workerBps = Math.round(v * 100); } },
  "fees.trainingCommissionPct": { schema: pct(50, "Training commission"), get: () => config.training.commissionBps / 100, set: (v) => { config.training.commissionBps = Math.round(v * 100); } },
  "fees.centreSharePct": { schema: pct(100, "Centre share"), get: () => config.vetting.centreShareBps / 100, set: (v) => { config.vetting.centreShareBps = Math.round(v * 100); } },
  "safety.matchThreshold": { schema: num(0.5, 0.99, "Match threshold", false), get: () => config.liveness.matchThreshold, set: (v) => { config.liveness.matchThreshold = v; } },
  "safety.geofenceM": { schema: num(25, 2000, "Clock-in geofence"), get: () => config.geofenceM, set: (v) => { config.geofenceM = v; } },
  "safety.defaultShieldNaira": { schema: num(1_000, 10_000_000, "Default shield"), get: () => config.liveness.defaultShieldKobo / 100, set: (v) => { config.liveness.defaultShieldKobo = v * 100; } },
  "safety.maxShieldNaira": { schema: num(1_000, 10_000_000, "Highest shield"), get: () => config.liveness.maxShieldKobo / 100, set: (v) => { config.liveness.maxShieldKobo = v * 100; } },
  "vetting.validityMonths": { schema: num(1, 60, "Badge lasts"), get: () => config.vetting.validityMonths, set: (v) => { config.vetting.validityMonths = v; } },
  "vetting.retakeCooldownDays": { schema: num(0, 90, "Retake after fail"), get: () => config.vetting.retakeCooldownDays, set: (v) => { config.vetting.retakeCooldownDays = v; } },
  "vetting.onlineQuestions": { schema: num(1, 50, "Online test questions"), get: () => config.vetting.onlineQuestions, set: (v) => { config.vetting.onlineQuestions = v; } },
  "vetting.onlineMinutes": { schema: num(1, 120, "Online test minutes"), get: () => config.vetting.onlineMinutes, set: (v) => { config.vetting.onlineMinutes = v; } },
  "vetting.minBankSize": { schema: num(1, 100, "Smallest question bank"), get: () => config.vetting.minBankSize, set: (v) => { config.vetting.minBankSize = v; } },
  "marketplace.offerTtlHours": { schema: num(1, 168, "Offers expire after"), get: () => config.offerTtlMin / 60, set: (v) => { config.offerTtlMin = v * 60; } },
  "marketplace.maxCounterRounds": { schema: num(0, 10, "Counter-offer rounds"), get: () => config.maxCounterRounds, set: (v) => { config.maxCounterRounds = v; } },
  "marketplace.newcomerAlertSlots": { schema: num(0, 50, "Alert places for new workers"), get: () => config.matching.newcomerAlertSlots, set: (v) => { config.matching.newcomerAlertSlots = v; } },
  "marketplace.travelBufferMin": { schema: num(0, 240, "Travel time between jobs"), get: () => config.matching.travelBufferMin, set: (v) => { config.matching.travelBufferMin = v; } },
  "marketplace.firstJobBoost": { schema: num(0, 20, "First-job lift"), get: () => config.matching.firstJobBoost, set: (v) => { config.matching.firstJobBoost = v; } },
};
// Captured before any override is applied: what "Reset to default" goes back to.
export const DEFAULTS: Record<string, unknown> = Object.fromEntries(Object.entries(FIELDS).map(([k, f]) => [k, f.get()]));
export const settingValues = () => Object.fromEntries(Object.entries(FIELDS).map(([k, f]) => [k, f.get()]));

/** Apply the stored overrides (and put back the default for any that were reset). Safe to run often. */
export async function loadSettings(q: Q) {
  const rows = await q.query(`SELECT key, value FROM platform_settings`);
  const stored = new Map(rows.map((r) => [r.key as string, r.value]));
  for (const [key, f] of Object.entries(FIELDS)) {
    const parsed = stored.has(key) ? f.schema.safeParse(stored.get(key)) : null;
    f.set(parsed?.success ? parsed.data : DEFAULTS[key]);
  }
}

export function settingsRoutes(app: FastifyInstance, db: Db) {
  /** Change some settings. A null value resets that setting to its built-in default. Every change is audited. */
  app.put("/v1/admin/settings", { preHandler: requireAdmin }, async (req) => {
    const b = z.object({
      changes: z.record(z.string(), z.unknown()).refine((c) => Object.keys(c).length > 0, "Nothing to change"),
      note: z.string().trim().max(500).optional(),
    }).parse(req.body);
    const next = settingValues();
    const set: Record<string, unknown> = {}, reset: string[] = [];
    for (const [key, raw] of Object.entries(b.changes)) {
      const f = FIELDS[key];
      if (!f) throw bad(`Unknown setting: ${key}`);
      if (raw === null) { reset.push(key); next[key] = DEFAULTS[key]; continue; }
      const p = f.schema.safeParse(raw);
      if (!p.success) throw bad(p.error.issues[0]?.message ?? `Invalid value for ${key}`);
      set[key] = p.data; next[key] = p.data;
    }
    if (Number(next["safety.defaultShieldNaira"]) > Number(next["safety.maxShieldNaira"])) throw bad("The default shield can't be above the highest shield");
    if (Number(next["fees.centreSharePct"]) > 100) throw bad("Centre share: at most 100%");

    const before = settingValues();
    const diff = Object.fromEntries([...Object.keys(set), ...reset].filter((k) => before[k] !== next[k]).map((k) => [k, { from: before[k], to: next[k] }]));
    await db.tx(async (q) => {
      for (const [key, value] of Object.entries(set)) {
        await q.query(
          `INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES ($1,$2,$3,now())
           ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
          [key, JSON.stringify(value), req.user!.id],
        );
      }
      if (reset.length) await q.query(`DELETE FROM platform_settings WHERE key = ANY($1)`, [reset]);
      if (Object.keys(diff).length) {
        await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'settings.update','settings',$2)`,
          [req.user!.id, JSON.stringify({ changes: diff, ...(b.note ? { note: b.note } : {}) })]);
      }
    });
    await loadSettings(db);
    return { ok: true, changed: Object.keys(diff) };
  });
}

/** For the settings page: each editable value, its default, and who last changed it. */
export async function settingsEditView(q: Q) {
  const rows = await q.query(`SELECT p.key, p.updated_at, u.name FROM platform_settings p LEFT JOIN users u ON u.id=p.updated_by`);
  return {
    values: settingValues(),
    defaults: DEFAULTS,
    changed: Object.fromEntries(rows.map((r) => [r.key, { by: r.name ?? "Staff", at: r.updated_at }])),
  };
}
