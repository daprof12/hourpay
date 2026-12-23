import { config } from "../config.js";
import { currencyOf, HOME } from "./countries.js";
import { overridesFor } from "./rules.js";

/**
 * Money by country. Amounts everywhere are whole numbers of the smallest unit of the person's own currency (kobo,
 * pesewas), in fields still called *Kobo. This file says how to show them and what the fixed limits are in each country.
 */
const SYMBOL: Record<string, string> = { NGN: "₦", GHS: "GH₵" };
export const symbolOf = (country: string) => SYMBOL[currencyOf(country)] ?? `${currencyOf(country)} `;

/** "₦2,500", "GH₵25.04". */
export const money = (kobo: number, country: string = HOME) =>
  `${symbolOf(country)}${(kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: Math.round(kobo) % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

export interface Amounts {
  minDepositKobo: number; maxDepositKobo: number; minWithdrawKobo: number;
  /** Withdrawals at or above this need a fresh face check (Large Transaction Shield). */
  defaultShieldKobo: number; maxShieldKobo: number; minShieldKobo: number;
  /** Cash and transfer jobs: the most one worker can be paid in a day, and how much commission may build up. */
  cashDailyCapKobo: number; debtLimitKobo: number;
  /** Rate guides are rounded to this. */
  roundToKobo: number;
  /** One legal minimum for every skill, and one fee for every skill test. null: each skill has its own (Nigeria). */
  minHourlyKobo: number | null; assessmentFeeKobo: number | null;
}

/**
 * Ghana, in pesewas. The minimum is the national daily minimum wage from 1 January 2027 (GH₵25.04) over 8 hours
 * (GH₵3.13), rounded up. The rest are starting points in the same spirit as Nigeria's, for staff to review: they can
 * change the ones in AMOUNT_KEYS under Admin → Settings with Ghana chosen.
 */
const GHANA: Amounts = {
  minDepositKobo: 1_00, maxDepositKobo: 50_000_00, minWithdrawKobo: 5_00, defaultShieldKobo: 500_00, maxShieldKobo: 2_000_00, minShieldKobo: 10_00,
  cashDailyCapKobo: 500_00, debtLimitKobo: 50_00, roundToKobo: 1_00, minHourlyKobo: 3_20, assessmentFeeKobo: 50_00,
};
/** What staff can change for a country other than Nigeria, in whole cedis (or that country's unit). */
export const AMOUNT_KEYS = {
  "amounts.minHourly": "minHourlyKobo", "amounts.assessmentFee": "assessmentFeeKobo", "amounts.defaultShield": "defaultShieldKobo",
  "amounts.maxShield": "maxShieldKobo", "amounts.cashDailyCap": "cashDailyCapKobo", "amounts.debtLimit": "debtLimitKobo",
} as const satisfies Record<string, keyof Amounts>;
const BUILT_IN: Record<string, Amounts> = { GH: GHANA };
/** Built-in amounts for a country that has its own, else null (Nigeria's live in config and Admin → Settings). */
export const builtInAmounts = (country: string): Amounts | null => BUILT_IN[country] ?? null;

export function amountsFor(country: string): Amounts {
  const own = BUILT_IN[country];
  if (!own) {
    return {
      minDepositKobo: config.payments.minDepositKobo, maxDepositKobo: config.payments.maxDepositKobo, minWithdrawKobo: 100_00,
      defaultShieldKobo: config.liveness.defaultShieldKobo, maxShieldKobo: config.liveness.maxShieldKobo, minShieldKobo: 1_000_00,
      cashDailyCapKobo: 50_000_00, debtLimitKobo: 5_000_00, roundToKobo: 100_00, minHourlyKobo: null, assessmentFeeKobo: null,
    };
  }
  const o = overridesFor(country), out = { ...own };
  for (const [key, field] of Object.entries(AMOUNT_KEYS)) if (typeof o[key] === "number") out[field] = Math.round((o[key] as number) * 100);
  return out;
}

/** Lowest hourly rate for a skill: the country's minimum, else the skill's own floor. */
export const floorFor = (skillFloorKobo: unknown, country: string) => amountsFor(country).minHourlyKobo ?? Number(skillFloorKobo);
/** Price of a skill test: the country's fee, else the skill's own. */
export const testFeeFor = (skillFeeKobo: unknown, country: string) => amountsFor(country).assessmentFeeKobo ?? Number(skillFeeKobo);
