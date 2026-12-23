import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/mobile";
import type { Q } from "../db.js";
import { config } from "../config.js";
import { ApiError, bad, normalizeNgPhone } from "./util.js";

/**
 * The countries Hourpay knows, and how open each one is:
 *  - Sign-up open: people there can register and look around. On everywhere unless staff turn it off.
 *  - Work open: ID checks, posting, applying, booking and the wallet. Only where everything in `missingFor` is ready;
 *    Nigeria, and Ghana once its Paystack account and the live ID check are set up.
 * Staff change both in Admin → Countries (table `countries`), read into memory by loadCountries.
 */
export const HOME = "NG";

const CURRENCY: Record<string, string> = Object.fromEntries(Object.entries({
  EUR: "AD AT AX BE BL CY DE EE ES FI FR GF GP GR HR IE IT LT LU LV MC ME MF MQ MT NL PM PT RE SI SK SM VA XK YT BG",
  USD: "AS BQ EC FM GU IO MH MP PR PW SV TC TL US VG VI", GBP: "GB GG IM JE", XOF: "BF BJ CI GW ML NE SN TG", XAF: "CF CG CM GA GQ TD",
  XCD: "AG AI DM GD KN LC MS VC", AUD: "AU CC CX KI NF NR TV", NZD: "CK NU NZ PN TK", CHF: "CH LI", NOK: "NO SJ", DKK: "DK FO GL", XPF: "NC PF WF",
  MAD: "MA EH", ILS: "IL PS", XCG: "CW SX", SHP: "AC SH TA",
  NGN: "NG", GHS: "GH", KES: "KE", ZAR: "ZA", UGX: "UG", TZS: "TZ", RWF: "RW", ETB: "ET", EGP: "EG", DZD: "DZ", TND: "TN", LYD: "LY", SDG: "SD", SSP: "SS",
  AOA: "AO", BIF: "BI", BWP: "BW", CDF: "CD", CVE: "CV", DJF: "DJ", ERN: "ER", GMD: "GM", GNF: "GN", KMF: "KM", LRD: "LR", LSL: "LS", MGA: "MG", MRU: "MR",
  MUR: "MU", MWK: "MW", MZN: "MZ", NAD: "NA", SCR: "SC", SLE: "SL", SOS: "SO", STN: "ST", SZL: "SZ", ZMW: "ZM", ZWG: "ZW",
  AED: "AE", AFN: "AF", ALL: "AL", AMD: "AM", ARS: "AR", AWG: "AW", AZN: "AZ", BAM: "BA", BBD: "BB", BDT: "BD", BHD: "BH", BMD: "BM", BND: "BN", BOB: "BO",
  BRL: "BR", BSD: "BS", BTN: "BT", BYN: "BY", BZD: "BZ", CAD: "CA", CLP: "CL", CNY: "CN", COP: "CO", CRC: "CR", CUP: "CU", CZK: "CZ", DOP: "DO", FJD: "FJ",
  FKP: "FK", GEL: "GE", GIP: "GI", GTQ: "GT", GYD: "GY", HKD: "HK", HNL: "HN", HTG: "HT", HUF: "HU", IDR: "ID", INR: "IN", IQD: "IQ", IRR: "IR", ISK: "IS",
  JMD: "JM", JOD: "JO", JPY: "JP", KGS: "KG", KHR: "KH", KPW: "KP", KRW: "KR", KWD: "KW", KYD: "KY", KZT: "KZ", LAK: "LA", LBP: "LB", LKR: "LK", MDL: "MD",
  MKD: "MK", MMK: "MM", MNT: "MN", MOP: "MO", MVR: "MV", MXN: "MX", MYR: "MY", NIO: "NI", NPR: "NP", OMR: "OM", PAB: "PA", PEN: "PE", PGK: "PG", PHP: "PH",
  PKR: "PK", PLN: "PL", PYG: "PY", QAR: "QA", RON: "RO", RSD: "RS", RUB: "RU", SAR: "SA", SBD: "SB", SEK: "SE", SGD: "SG", SRD: "SR", SYP: "SY", THB: "TH",
  TJS: "TJ", TMT: "TM", TOP: "TO", TRY: "TR", TTD: "TT", TWD: "TW", UAH: "UA", UYU: "UY", UZS: "UZ", VES: "VE", VND: "VN", VUV: "VU", WST: "WS", YER: "YE",
}).flatMap(([cur, codes]) => codes.split(" ").map((c) => [c, cur])));

// Countries with several time zones: the one most people live in. The rest have one, taken from the runtime's data.
const MAIN_ZONE: Record<string, string> = {
  US: "America/New_York", CA: "America/Toronto", BR: "America/Sao_Paulo", MX: "America/Mexico_City", AR: "America/Argentina/Buenos_Aires", CL: "America/Santiago",
  EC: "America/Guayaquil", RU: "Europe/Moscow", UA: "Europe/Kiev", PT: "Europe/Lisbon", ES: "Europe/Madrid", DE: "Europe/Berlin", AU: "Australia/Sydney",
  NZ: "Pacific/Auckland", ID: "Asia/Jakarta", KZ: "Asia/Almaty", CN: "Asia/Shanghai", MY: "Asia/Kuala_Lumpur", UZ: "Asia/Tashkent", MN: "Asia/Ulaanbaatar",
  CD: "Africa/Kinshasa", CY: "Asia/Nicosia", PG: "Pacific/Port_Moresby", PF: "Pacific/Tahiti", GL: "America/Godthab",
};
const zonesOf = (code: string): string[] => {
  const l = new Intl.Locale(`und-${code}`) as any;
  return l.getTimeZones?.() ?? l.timeZones ?? [];
};
const canonical = (tz: string) => { try { return new Intl.DateTimeFormat("en", { timeZone: tz }).resolvedOptions().timeZone; } catch { return ""; } };

export interface Country { code: string; name: string; dial: string; currency: string | null; timeZone: string }
const names = new Intl.DisplayNames("en", { type: "region" });
const byZone = new Map<string, string>();
export const COUNTRIES: Country[] = getCountries().map((code) => {
  const zones = zonesOf(code);
  for (const z of zones) byZone.set(canonical(z), code);
  return { code, name: names.of(code) ?? code, dial: `+${getCountryCallingCode(code)}`, currency: CURRENCY[code] ?? null, timeZone: MAIN_ZONE[code] ?? zones[0] ?? "UTC" };
}).sort((a, b) => a.name.localeCompare(b.name));
const byCode = new Map(COUNTRIES.map((c) => [c.code, c]));
export const isCountry = (code: string) => byCode.has(code);
export const countryName = (code: string) => byCode.get(code)?.name ?? code;
export const currencyOf = (code: string) => byCode.get(code)?.currency ?? "NGN";
export const timeZoneOf = (code: string) => byCode.get(code)?.timeZone ?? "Africa/Lagos";
/** How far a country's clock is ahead of UTC: Nigeria an hour, Ghana not at all, all year. (Only countries open for work matter.) */
export const aheadOfUtc = (code: string) => (code === "GH" ? 0 : 3_600_000);
export const countryOfZone = (tz: string) => byZone.get(canonical(tz)) ?? null;

/** Hour of the day (0–23) in a country's main time zone. */
export const localHour = (code: string, at = new Date()) =>
  Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: timeZoneOf(code) }).format(at));

// ---------------------------------------------------------------- how open each country is
/** What Hourpay has for each country. Add a part here when it's really built and set up for that country. */
interface Ready { money: boolean; id: boolean; places: boolean; rates: boolean; setup?: () => string[] }
const READY: Record<string, Ready> = {
  NG: { money: true, id: true, places: true, rates: true },
  // Built; on a real server it also needs its own accounts. (Nigeria's are in Admin → Settings → Launch readiness.)
  GH: {
    money: true, id: true, places: true, rates: true,
    setup: () => (config.isProd ? [
      !config.payments.paystackSecretGh && "Paystack keys for your Ghana business (PAYSTACK_SECRET_KEY_GH)",
      config.kyc.provider !== "dojah" && "Dojah keys, with the Ghana Card check turned on",
    ].filter((x): x is string => !!x) : []),
  },
};
/** The national ID a country's check uses. */
export const idKindOf = (code: string) => (code === "GH" ? { kind: "ghana_card", name: "Ghana Card" } : { kind: "nin", name: "NIN" });
/** What still has to be built before paid work can start in a country. Empty = it can be turned on. */
export function missingFor(code: string): string[] {
  const r = READY[code], cur = byCode.get(code)?.currency ?? "the local currency";
  return [
    !r?.money && `Payments, payouts and prices in ${cur}`,
    !r?.id && "ID checks for that country's documents",
    !r?.places && "Its regions and cities, for searches near people",
    !r?.rates && "Minimum pay for each skill",
    ...(r?.setup?.() ?? []),
  ].filter((x): x is string => !!x);
}
/** Whether we know this country's states and cities, so "near me" and area searches work there. */
export const hasPlaces = (code: string) => !!READY[code]?.places;

export interface CountryState { signupOpen: boolean; workOpen: boolean; codesPerHour: number | null }
const DEFAULT_CODES_PER_HOUR = Number(process.env.OTP_LIMIT_COUNTRY_HOUR ?? 60);
const states = new Map<string, CountryState>();
export const countryState = (code: string): CountryState => states.get(code) ?? { signupOpen: true, workOpen: code === HOME, codesPerHour: null };
export const signupOpen = (code: string) => isCountry(code) && countryState(code).signupOpen;
export const workOpen = (code: string) => countryState(code).workOpen && missingFor(code).length === 0;
/** Most sign-in codes an hour to one country: texts abroad cost more and are what SMS-pumping fraud goes for. Nigeria has only the platform-wide limit. */
export const codesPerHour = (code: string) => countryState(code).codesPerHour ?? (code === HOME ? null : DEFAULT_CODES_PER_HOUR);

export async function loadCountries(q: Pick<Q, "query">) {
  const rows = await q.query(`SELECT code, signup_open, work_open, codes_per_hour FROM countries`);
  states.clear();
  for (const r of rows) states.set(r.code, { signupOpen: r.signup_open, workOpen: r.work_open, codesPerHour: r.codes_per_hour });
}

export const publicCountry = (code: string) => ({ code, name: countryName(code), workOpen: workOpen(code), hasPlaces: hasPlaces(code), currency: currencyOf(code), idName: idKindOf(code).name, timeZone: timeZoneOf(code) });
export const countryClosed = (code: string) => new ApiError(403, "country_closed",
  `Hourpay isn't open for paid work in ${countryName(code)} yet. You can look around; this turns on once payments and ID checks are ready there`, { country: code });
export async function countryOf(q: Pick<Q, "one">, userId: string): Promise<string> {
  return (await q.one(`SELECT country FROM users WHERE id=$1`, [userId]))?.country ?? HOME;
}
/** Stops anything to do with money, ID or bookings for someone whose country isn't open yet. Returns their country. */
export async function requireWorkOpen(q: Pick<Q, "one">, userId: string) {
  const c = await countryOf(q, userId);
  if (!workOpen(c)) throw countryClosed(c);
  return c;
}
/** People work and hire in their own country: one ID check, one wallet, one currency. */
export function assertSameCountry(mine: string, theirs: string, what: string) {
  if (mine !== theirs) throw new ApiError(403, "other_country", `${what} is in ${countryName(theirs)}. You can look at other countries, but you work and hire in your own (${countryName(mine)})`, { country: theirs });
}
/** ?country= on a browse request: that country, or the person's own when it's missing or unknown. */
export async function browseCountry(q: Pick<Q, "one">, userId: string, asked: unknown) {
  const home = await countryOf(q, userId);
  const code = typeof asked === "string" && isCountry(asked.toUpperCase()) ? asked.toUpperCase() : home;
  return { country: code, home, abroad: code !== home };
}

// ---------------------------------------------------------------- phone numbers
/**
 * A mobile number as E.164, and the country it stands for. `chosen` is the country picked next to the number (so +1
 * can be the US or Canada). A number typed with its own + code wins over it. With neither, it's a Nigerian number.
 */
export function readPhone(input: string, chosen?: string | null): { phone: string; country: string } {
  if (chosen && !isCountry(chosen)) throw bad("Choose your country");
  const raw = input.trim().replace(/^00(?=[1-9])/, "+");
  const pick = chosen ?? HOME;
  if (/^\+\s*234/.test(raw) || (!raw.startsWith("+") && pick === HOME)) return { phone: normalizeNgPhone(raw), country: HOME };
  const p = parsePhoneNumberFromString(raw, pick as CountryCode);
  if (!p || !p.isValid()) throw bad(raw.startsWith("+") ? "Enter a valid mobile number, with its country code" : `Enter a valid mobile number for ${countryName(pick)}`);
  const sameDial = byCode.get(pick)?.dial === `+${p.countryCallingCode}`;
  return { phone: p.number, country: sameDial ? pick : p.country ?? pick };
}
