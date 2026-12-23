import { useEffect, useState } from "react";
import { Loading } from "./Loading";
import { api, ApiError, naira } from "./api";
import { useApp } from "./App";
import { Logo } from "./Logo";

export interface ReceiptData {
  id: string; ref: string; kind: string; title: string; direction: "in" | "out"; amountKobo: number; at: string;
  status: { label: string; tone: "ok" | "pending" | "danger" }; memo: string | null;
  details: { label: string; value: string; mono?: boolean }[];
  breakdown: { label: string; amountKobo: number; total?: boolean }[];
  note: string | null;
}

let supportCache: Promise<{ supportNumber: string }> | null = null;
const fullDate = (iso: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Receipt for one wallet transaction: amount, status, what it was for, how it was worked out, and the reference. */
export function ReceiptSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { toast, me } = useApp();
  const [r, setR] = useState<ReceiptData | null>(null);
  const [err, setErr] = useState("");
  const [support, setSupport] = useState<string | null>(null);
  useEffect(() => {
    api<ReceiptData>("GET", `/v1/wallet/transactions/${id}`).then(setR).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't load this receipt"));
    (supportCache ??= api("GET", "/v1/support/public-contact")).then((s) => setSupport(s.supportNumber.replace(/\D/g, ""))).catch(() => (supportCache = null));
  }, [id]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  const sign = r?.direction === "in" ? "+" : "−";
  const asText = () => r && [
    `Hourpay receipt ${r.ref}`, `${r.title}: ${sign}${naira(r.amountKobo)} (${r.status.label})`, fullDate(r.at),
    ...r.details.map((d) => `${d.label}: ${d.value}`), ...r.breakdown.map((b) => `${b.label}: ${naira(b.amountKobo)}`),
  ].join("\n");
  async function share() {
    const text = asText()!;
    try {
      if (navigator.share) await navigator.share({ title: `Hourpay receipt ${r!.ref}`, text });
      else { await navigator.clipboard.writeText(text); toast("Receipt copied"); }
    } catch { /* share sheet closed */ }
  }
  const copyRef = () => navigator.clipboard.writeText(r!.ref).then(() => toast("Reference copied"), () => {});

  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet receipt-sheet" role="dialog" aria-modal="true" aria-label="Transaction receipt">
        <div className="handle" />
        {err && <p className="err" role="alert">{err}</p>}
        {!r && !err && <Loading as="lines" n={3} />}
        {r && (
          <>
            <article className="receipt" aria-labelledby="receipt-title">
              <header className="receipt-head">
                <span className="logo"><Logo height={22} tone="paper" /></span>
                <span className="overline">Transaction receipt</span>
              </header>
              <div className="receipt-hero">
                <span className={`receipt-icon ${r.direction}`} aria-hidden="true">{r.direction === "in" ? "↓" : "↑"}</span>
                <h2 id="receipt-title">{r.title}</h2>
                <div className={`receipt-amount mono ${r.direction === "in" ? "ok-text" : ""}`}>{sign}{naira(r.amountKobo)}</div>
                <span className={`stamp ${r.status.tone === "ok" ? "approved" : r.status.tone === "danger" ? "danger" : "pending"}`}>{r.status.label}</span>
                <span className="small muted">{fullDate(r.at)}</span>
              </div>
              <div className="receipt-tear" aria-hidden="true" />
              <dl className="receipt-rows">
                {r.details.map((d) => <div key={d.label}><dt>{d.label}</dt><dd className={d.mono ? "mono" : ""}>{d.value}</dd></div>)}
                {me?.name && <div><dt>{r.direction === "in" ? "To" : "From"}</dt><dd>{me.name} · Hourpay wallet</dd></div>}
              </dl>
              {r.breakdown.length > 0 && (
                <table className="receipt-sum">
                  <caption className="overline">How it adds up</caption>
                  <tbody>
                    {r.breakdown.map((b) => (
                      <tr key={b.label} className={b.total ? "total" : ""}>
                        <th scope="row">{b.label}</th>
                        <td className="mono">{b.amountKobo < 0 ? "−" : ""}{naira(Math.abs(b.amountKobo))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {r.note && <p className="receipt-note small">{r.note}</p>}
              <div className="receipt-ref">
                <span><span className="small muted">Reference</span><b className="mono">{r.ref}</b></span>
                <button className="linklike small no-print" onClick={copyRef}>Copy</button>
              </div>
              <p className="receipt-foot">Hourpay · money is held in escrow and released only for approved work. Quote the reference if you contact support.</p>
            </article>
            <div className="receipt-actions no-print">
              <button className="btn secondary" onClick={share}>Share</button>
              <button className="btn secondary" onClick={() => window.print()}>Save PDF</button>
              {support && <a className="btn ghost" href={`https://wa.me/${support}?text=${encodeURIComponent(`Hello Hourpay support, I need help with transaction ${r.ref}.`)}`} target="_blank" rel="noopener noreferrer">Get help</a>}
              <button className="btn primary grow" onClick={onClose}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
