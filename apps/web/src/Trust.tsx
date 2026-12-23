import { useEffect, useState } from "react";

export interface TrustChipData { score: number; rehired: number; level: number }

/** "Trust 87 · Rehired 11×", with Verified+ for Level 3. The score is earned on Hourpay (see My Profile → Verification). */
export function TrustChip({ t, rating, reviews }: { t: TrustChipData | null | undefined; rating?: number | null; reviews?: number }) {
  if (!t) return null;
  const tone = t.score >= 80 ? "high" : t.score >= 60 ? "mid" : "low";
  return (
    <span className={`trust-chip ${tone}`} title="Trust score: identity checks, reviews, reliability and repeat bookings on Hourpay">
      <b>Trust {t.score}</b>
      {rating != null && <> · ★{rating.toFixed(1)}{reviews != null && ` (${reviews})`}</>}
      {t.rehired > 0 && <> · Rehired {t.rehired}×</>}
    </span>
  );
}

/** Verification stamp: "Verified+" at Level 3, "Verified" at 1–2. */
export function LevelStamp({ level }: { level: number }) {
  if (level < 1) return null;
  return level >= 3
    ? <span className="stamp verified-plus" title="ID, face, address, own bank account and two guarantors checked">Verified+</span>
    : <span className="stamp verified" title="ID (NIN) and live face checked">Verified</span>;
}

/** Live "23:41:07" until a time; "expired" after. Updates every second. */
export function useCountdown(iso: string | null | undefined) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!iso) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [iso]);
  if (!iso) return null;
  const left = Math.max(0, new Date(iso).getTime() - now);
  const h = Math.floor(left / 3_600_000), m = Math.floor((left % 3_600_000) / 60_000), s = Math.floor((left % 60_000) / 1000);
  return { left, text: left ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : "expired", urgent: left < 3_600_000 };
}

export function Countdown({ to, label = "Offer expires in" }: { to: string; label?: string }) {
  const c = useCountdown(to);
  if (!c) return null;
  return (
    <span className={`countdown ${c.urgent ? "urgent" : ""}`} role="timer" aria-label={c.left ? `${label} ${c.text}` : "Offer expired"}>
      {c.left ? <>{label} <span className="mono">{c.text}</span></> : "Offer expired"}
    </span>
  );
}
