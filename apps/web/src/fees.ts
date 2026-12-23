import { useEffect, useState } from "react";
import { api } from "./api";

/** Today's fees, as staff set them in Admin → Settings. A posted job carries its own rates (job.cost). */
export interface PublicFees { employerPct: number; workerPct: number; trainingCommissionPct: number; centreSharePct: number }

// Shown until the server answers (and if it can't): the built-in rates.
const FALLBACK: PublicFees = { employerPct: 10, workerPct: 5, trainingCommissionPct: 15, centreSharePct: 70 };
let cache: PublicFees | null = null;
let country = "NG";
/** Fees can differ by country: use this person's. */
export function setFeeCountry(code: string) { if (code !== country) { country = code; refreshFees(); } }
let inflight: Promise<PublicFees> | null = null;
const listeners = new Set<(f: PublicFees) => void>();

function fetchFees() {
  inflight ??= api("GET", `/v1/public/fees?country=${country}`)
    .then((f: PublicFees) => { cache = f; listeners.forEach((l) => l(f)); return f; })
    .catch(() => { inflight = null; return cache ?? FALLBACK; });
  return inflight;
}

/** After staff change fees: fetch again, and update every screen showing them. */
export function refreshFees() { inflight = null; return fetchFees(); }

export function useFees(): PublicFees {
  const [fees, setFees] = useState<PublicFees>(cache ?? FALLBACK);
  useEffect(() => {
    listeners.add(setFees);
    if (!cache) fetchFees();
    return () => { listeners.delete(setFees); };
  }, []);
  return fees;
}

/** "10%" from a percent; up to two decimals, no trailing zeros. */
export const pctText = (p: number) => `${Math.round(p * 100) / 100}%`;
/** A share as a percent label, from the amounts actually charged. */
export const shareText = (part: number, whole: number) => pctText(whole ? (part / whole) * 100 : 0);
