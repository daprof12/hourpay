import { config } from "../config.js";

/**
 * The fees and matching rules in force in one country: what staff set for it in Admin → Settings with that country
 * chosen, else the general setting. Kept in memory by loadSettings (modules/settings.ts), in the console's units.
 * A country with its own money also keeps its amounts here (minimum pay, shield…): lib/money.ts.
 */
export type Overrides = Record<string, unknown>;
const byCountry = new Map<string, Overrides>();
export const overridesFor = (country: string): Overrides => byCountry.get(country) ?? {};
export function setOverrides(all: Map<string, Overrides>) { byCountry.clear(); for (const [k, v] of all) byCountry.set(k, v); }

/** The settings a country can have its own value for. The others (vetting, face match, support) are the same everywhere. */
export const COUNTRY_KEYS = [
  "fees.employerPct", "fees.workerPct", "safety.geofenceM", "marketplace.offerTtlHours", "marketplace.maxCounterRounds", "marketplace.newcomerAlertSlots",
  "marketplace.travelBufferMin", "marketplace.firstJobBoost", "matching.alertsPerJob", "matching.alertsPerHour",
  "matching.distancePct", "matching.trustPct", "matching.vettedPct", "matching.payPct",
] as const;

export type Weights = Pick<typeof config.matching, "distancePct" | "trustPct" | "vettedPct" | "payPct">;

export function rulesFor(country: string) {
  const o = overridesFor(country), m = config.matching;
  const v = (key: (typeof COUNTRY_KEYS)[number], general: number) => (typeof o[key] === "number" ? (o[key] as number) : general);
  return {
    fees: { employerBps: Math.round(v("fees.employerPct", config.fees.employerBps / 100) * 100), workerBps: Math.round(v("fees.workerPct", config.fees.workerBps / 100) * 100) },
    geofenceM: v("safety.geofenceM", config.geofenceM),
    offerTtlMin: v("marketplace.offerTtlHours", config.offerTtlMin / 60) * 60,
    maxCounterRounds: v("marketplace.maxCounterRounds", config.maxCounterRounds),
    matching: {
      newcomerAlertSlots: v("marketplace.newcomerAlertSlots", m.newcomerAlertSlots), travelBufferMin: v("marketplace.travelBufferMin", m.travelBufferMin),
      firstJobBoost: v("marketplace.firstJobBoost", m.firstJobBoost), alertsPerJob: v("matching.alertsPerJob", m.alertsPerJob), alertsPerHour: v("matching.alertsPerHour", m.alertsPerHour),
      distancePct: v("matching.distancePct", m.distancePct), trustPct: v("matching.trustPct", m.trustPct), vettedPct: v("matching.vettedPct", m.vettedPct), payPct: v("matching.payPct", m.payPct),
    },
  };
}
