import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Loading } from "../Loading";
import { BackButton } from "../Back";
import { useApp } from "../App";
import { api, ApiError, naira } from "../api";
import { Logo } from "../Logo";

interface StatementData {
  month: string; holder: { name: string; phone: string }; openingKobo: number; closingKobo: number; inKobo: number; outKobo: number;
  entries: { id: string; ref: string; kind: string; memo: string | null; at: string; amountKobo: number; balanceKobo: number }[];
}
const KIND: Record<string, string> = {
  funding: "Money added", job_funding: "Job funded", engagement_escrow: "Rate agreed with worker", shift_release: "Shift paid",
  escrow_refund: "Unused job money returned", withdrawal: "Withdrawal", payout_reversed: "Withdrawal returned",
  training_payment: "Training fee", training_refund: "Training refunded", training_payout: "Training payout",
  assessment_fee: "Skill assessment fee", assessment_refund: "Assessment refunded", assessment_settled: "Assessment centre share",
};
const thisMonth = (timeZone = "Africa/Lagos") => new Date().toLocaleDateString("en-CA", { timeZone }).slice(0, 7);
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-NG", { month: "long", year: "numeric" });
const shift = (m: string, by: number) => { const [y, mo] = m.split("-").map(Number); const d = new Date(Date.UTC(y, mo - 1 + by, 15)); return d.toISOString().slice(0, 7); };

/** Wallet → Statement: one month of the available balance, opening to closing. Print to save as PDF, or download CSV. */
export function Statement() {
  const [q, setQ] = useSearchParams();
  const { me } = useApp();
  const month = q.get("month") ?? thisMonth(me?.country.timeZone);
  const [s, setS] = useState<StatementData | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    setS(null);
    api<StatementData>("GET", `/v1/wallet/statement?month=${month}`).then(setS).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't load the statement"));
  }, [month]);

  function csv() {
    if (!s) return;
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = [["Date", "Reference", "Description", "Amount (NGN)", "Balance (NGN)"],
      ...s.entries.map((e) => [new Date(e.at).toLocaleString("en-NG"), e.ref, `${KIND[e.kind] ?? e.kind}${e.memo ? ` · ${e.memo}` : ""}`, (e.amountKobo / 100).toFixed(2), (e.balanceKobo / 100).toFixed(2)])];
    const blob = new Blob([rows.map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `hourpay-statement-${s.month}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const next = shift(month, 1);
  return (
    <section className="stack statement">
      <BackButton to="/wallet" label="Wallet" className="no-print" />
      <div className="row-between no-print">
        <button className="btn ghost sm" onClick={() => setQ({ month: shift(month, -1) })} aria-label="Previous month">‹ {monthName(shift(month, -1))}</button>
        {next <= thisMonth(me?.country.timeZone) && <button className="btn ghost sm" onClick={() => setQ({ month: next })} aria-label="Next month">{monthName(next)} ›</button>}
      </div>
      {err && <p className="err">{err}</p>}
      {!s && !err && <Loading as="list" n={5} />}
      {s && (
        <article className="card stack">
          <header className="row-between">
            <span className="logo"><Logo height={24} tone="paper" /></span>
            <span className="overline">Wallet statement</span>
          </header>
          <h1>{monthName(s.month)}</h1>
          <p className="small muted">{s.holder.name} · {s.holder.phone} · times are {me?.country.name ?? "Nigeria"} time</p>
          <div className="stat-row">
            <div><span className="lbl">Opening</span><b className="mono">{naira(s.openingKobo)}</b></div>
            <div><span className="lbl">Money in</span><b className="mono ok-text">+{naira(s.inKobo)}</b></div>
            <div><span className="lbl">Money out</span><b className="mono">−{naira(s.outKobo)}</b></div>
            <div><span className="lbl">Closing</span><b className="mono">{naira(s.closingKobo)}</b></div>
          </div>
          {s.entries.length === 0 ? <p className="muted">No money moved in {monthName(s.month)}.</p> : (
            <div className="table-wrap">
              <table className="statement-table">
                <thead><tr><th>Date</th><th>Description</th><th>Reference</th><th className="num">Amount</th><th className="num">Balance</th></tr></thead>
                <tbody>
                  {s.entries.map((e) => (
                    <tr key={e.id}>
                      <td>{new Date(e.at).toLocaleDateString("en-NG", { day: "numeric", month: "short" })}</td>
                      <td>{KIND[e.kind] ?? e.kind}{e.memo && <span className="muted small"> · {e.memo}</span>}</td>
                      <td className="mono small">{e.ref}</td>
                      <td className={`num mono ${e.amountKobo > 0 ? "ok-text" : ""}`}>{e.amountKobo > 0 ? "+" : "−"}{naira(Math.abs(e.amountKobo))}</td>
                      <td className="num mono">{naira(e.balanceKobo)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="fine">This statement covers your available balance. Money held in escrow for jobs, or waiting for approval, shows once it moves into your wallet.</p>
        </article>
      )}
      {s && (
        <div className="row no-print">
          <button className="btn secondary" onClick={() => window.print()}>Save PDF</button>
          <button className="btn secondary" onClick={csv} disabled={!s.entries.length}>Download CSV</button>
        </div>
      )}
    </section>
  );
}
