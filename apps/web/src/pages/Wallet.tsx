import { useEffect, useState } from "react";
import { api, ApiError, naira, when } from "../api";
import { useApp } from "../App";
import { Link } from "react-router-dom";
import { ReceiptSheet } from "../Receipt";
import { AddMoney } from "../PayIn";

interface WalletData {
  availableKobo: number; inEscrowKobo: number; pendingApprovalKobo: number; upcomingKobo: number; upcomingShifts: number; shieldKobo: number;
  entries: { id: string; kind: string; memo: string | null; ref: string; at: string; amountKobo: number }[];
  commission: Commission;
  payoutAccount: { bankCode: string; bankName: string; accountNo: string; accountName: string } | null;
  withdrawingKobo: number; withdrawingCount: number;
}
interface Bank { code: string; name: string }
interface Withdrawal { id: string; status: "processing" | "settled" | "failed"; amountKobo: number; bankName: string; accountNo: string; failureReason: string | null; at: string }
/** What the user owes Hourpay from cash/transfer jobs. */
export interface Commission { owedKobo: number; since: string | null; dueBy: string | null; limitKobo: number; acceptsCash: boolean; blocked: boolean; reason: "limit" | "overdue" | null }
const KIND: Record<string, string> = {
  funding: "Money added", job_funding: "Job funded", engagement_escrow: "Rate agreed with worker", shift_release: "Shift paid",
  escrow_refund: "Unused job money returned", withdrawal: "Withdrawal to bank", payout_reversed: "Withdrawal returned",
  training_payment: "Training fee", training_refund: "Training refunded", training_payout: "Training payout",
  commission_payment: "Commission paid to Hourpay", direct_settlement: "Cash/transfer day settled",
  assessment_fee: "Skill assessment fee", assessment_refund: "Assessment refunded", assessment_settled: "Assessment centre share",
};
const dayLabel = (iso: string) => {
  const d = new Date(iso), t = new Date();
  const y = new Date(t); y.setDate(t.getDate() - 1);
  return d.toDateString() === t.toDateString() ? "Today" : d.toDateString() === y.toDateString() ? "Yesterday"
    : d.toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === t.getFullYear() ? undefined : "numeric" });
};

export function Wallet() {
  const { me, toast } = useApp();
  const [w, setW] = useState<WalletData | null>(null);
  const [sheet, setSheet] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [f, setF] = useState({ amount: "", bankCode: "", accountNo: "" });
  const [banks, setBanks] = useState<Bank[] | null>(null);
  const [resolved, setResolved] = useState<{ key: string; accountName: string; matchesYou: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [addAmount, setAddAmount] = useState("");
  const [outs, setOuts] = useState<Withdrawal[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const load = () => {
    setVersion((v) => v + 1);
    api<Withdrawal[]>("GET", "/v1/wallet/withdrawals").then(setOuts).catch(() => {});
    return api<WalletData>("GET", "/v1/wallet").then((x) => {
      setW(x);
      if (x.payoutAccount) setF((cur) => (cur.accountNo ? cur : { ...cur, bankCode: x.payoutAccount!.bankCode, accountNo: x.payoutAccount!.accountNo }));
    });
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { if (sheet && !banks) api<Bank[]>("GET", "/v1/wallet/banks").then(setBanks).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't load banks")); }, [sheet]); // eslint-disable-line react-hooks/exhaustive-deps
  // Look the account up with the bank as soon as it's complete, so the user sees whose account it is.
  const acctKey = `${f.bankCode}:${f.accountNo}`;
  useEffect(() => {
    if (!f.bankCode || f.accountNo.length !== 10 || resolved?.key === acctKey) return;
    setResolved(null);
    api<{ accountName: string; matchesYou: boolean }>("POST", "/v1/wallet/resolve-account", { bankCode: f.bankCode, accountNo: f.accountNo })
      .then((r) => setResolved({ key: acctKey, ...r }))
      .catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't find that account"));
  }, [acctKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!w) return <p className="muted">Loading…</p>;
  const amountKobo = Math.round(Number(f.amount.replace(/[^\d.]/g, "")) * 100) || 0;
  const addKobo = Math.round(Number(addAmount.replace(/[^\d.]/g, "")) * 100) || 0;
  const accountOk = resolved?.key === acctKey && resolved.matchesYou;

  async function withdraw() {
    setErr("");
    setBusy(true);
    try {
      // idempotent: one key for this tap, reused across the face-check retry so it can't pay twice
      const r = await api<Withdrawal>("POST", "/v1/wallet/withdrawals", { amountKobo, bankCode: f.bankCode, accountNo: f.accountNo }, { idempotent: true });
      toast(r.status === "settled" ? `${naira(amountKobo)} sent to your bank` : `${naira(amountKobo)} is on its way to your bank`);
      setSheet(false);
      setF((x) => ({ ...x, amount: "" }));
      load();
    } catch (e) {
      setErr((e as ApiError).problem?.title ?? "Withdrawal failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <div className="page-head"><h1>Wallet</h1></div>
      <div className="balance-card">
        <span className="lbl">Withdrawable</span>
        <div className="mono amount">{naira(w.availableKobo)}</div>
        {(w.pendingApprovalKobo > 0 || w.upcomingKobo > 0) && (() => {
          const total = w.availableKobo + w.pendingApprovalKobo + w.upcomingKobo || 1;
          return (
            <>
              <div className="split" aria-hidden="true"><i style={{ flex: w.availableKobo / total, background: "var(--brand)" }} /><i style={{ flex: w.pendingApprovalKobo / total, background: "var(--accent)" }} /><i style={{ flex: w.upcomingKobo / total, background: "var(--line-strong)" }} /></div>
              <div className="legend small">
                <span><span className="sq" style={{ background: "var(--brand)" }} />Withdrawable <b className="mono">{naira(w.availableKobo)}</b></span>
                <span><span className="sq" style={{ background: "var(--accent)" }} />Pending approval <b className="mono">{naira(w.pendingApprovalKobo)}</b></span>
                <span><span className="sq" style={{ background: "var(--line-strong)" }} />Upcoming (funded) <b className="mono">{naira(w.upcomingKobo)}</b></span>
              </div>
            </>
          );
        })()}
        <div className="row wrap">
          <button className="btn accent" onClick={() => setAdding(true)}>Add money</button>
          <button className="btn ghost on-dark" onClick={() => setSheet(true)} disabled={w.availableKobo < 100_00}>Withdraw</button>
          <Link className="btn ghost on-dark" to="/wallet/statement">Statement</Link>
        </div>
      </div>
      {w.commission.owedKobo > 0 && (
        <div className={`card stack-sm owed ${w.commission.blocked ? "blocked" : ""}`}>
          <div className="row-between"><b>You owe Hourpay</b><span className="mono strong">{naira(w.commission.owedKobo)}</span></div>
          <p className="small muted">Commission on days you were paid in cash or by transfer.{" "}
            {w.commission.blocked
              ? <b className="warn-text">{w.commission.reason === "limit" ? `It's over ${naira(w.commission.limitKobo)}, so` : "It's more than 7 days old, so"} you can't take new cash or transfer jobs until it's paid. Escrow jobs are still open to you.</b>
              : <>Pay by {when(w.commission.dueBy!)} or before it reaches {naira(w.commission.limitKobo)} to keep taking cash and transfer jobs.</>}</p>
          <AddMoney amountKobo={w.commission.owedKobo} what="to pay it off (it's applied as soon as it lands)" returnTo="/wallet" />
          {w.availableKobo > 0 && <button className="btn secondary" disabled={busy} onClick={async () => {
            setBusy(true);
            try { const r = await api<{ paidKobo: number }>("POST", "/v1/me/commission/pay"); toast(`Paid ${naira(r.paidKobo)}. Thank you`); load(); }
            catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't pay"); } finally { setBusy(false); }
          }}>{w.availableKobo >= w.commission.owedKobo ? `Or pay ${naira(w.commission.owedKobo)} from your wallet balance` : `Or pay ${naira(w.availableKobo)} from your wallet balance now`}</button>}
        </div>
      )}
      {outs.filter((o) => o.status !== "settled").slice(0, 3).map((o) => (
        <p key={o.id} className={`banner small ${o.status === "failed" ? "warn" : "info"}`}>
          {o.status === "processing"
            ? <><b className="mono">{naira(o.amountKobo)}</b> is on its way to {o.bankName} {o.accountNo}. Most transfers land within minutes.</>
            : <>Withdrawal of <b className="mono">{naira(o.amountKobo)}</b> to {o.bankName} didn't go through{o.failureReason ? ` (${o.failureReason})` : ""}. The money is back in your wallet.</>}
        </p>
      ))}

      <Activity version={version} onOpen={setReceipt} />
      {receipt && <ReceiptSheet id={receipt} onClose={() => setReceipt(null)} />}

      {adding && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setAdding(false)}>
          <div className="sheet stack" role="dialog" aria-label="Add money">
            <div className="handle" />
            <h2>Add money</h2>
            <label className="field"><span>Amount (₦)</span><input className="input mono" inputMode="decimal" autoFocus value={addAmount} onChange={(e) => setAddAmount(e.target.value)} placeholder="e.g. 20000" /></label>
            <div className="row wrap">{[5_000, 10_000, 20_000, 50_000].map((n) => <button key={n} className="chip" onClick={() => setAddAmount(String(n))}>{naira(n * 100)}</button>)}</div>
            {addKobo >= 100_00 ? <AddMoney amountKobo={addKobo} returnTo="/wallet" /> : <p className="muted small">₦100 or more.</p>}
          </div>
        </div>
      )}

      {sheet && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setSheet(false)}>
          <div className="sheet stack" role="dialog" aria-label="Withdraw">
            <div className="handle" />
            <h2>Withdraw to your bank</h2>
            <label className="field"><span>Amount (₦)</span><input className="input mono" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder={String(w.availableKobo / 100)} /></label>
            <label className="field"><span>Bank</span>
              <select className="input" value={f.bankCode} onChange={(e) => { setErr(""); setF({ ...f, bankCode: e.target.value }); }}>
                <option value="">{banks ? "Choose your bank" : "Loading banks…"}</option>
                {banks?.map((b) => <option key={b.code + b.name} value={b.code}>{b.name}</option>)}
              </select>
            </label>
            <label className="field"><span>Account number (10 digits)</span><input className="input mono" inputMode="numeric" maxLength={10} value={f.accountNo} onChange={(e) => { setErr(""); setF({ ...f, accountNo: e.target.value.replace(/\D/g, "") }); }} /></label>
            {f.bankCode && f.accountNo.length === 10 && (resolved?.key === acctKey
              ? <p className={`banner small ${resolved.matchesYou ? "ok" : "warn"}`}>{resolved.matchesYou ? "✓ " : ""}<b>{resolved.accountName}</b>{resolved.matchesYou ? "" : `. This isn't in your verified name (${me?.name}). You can only withdraw to your own account.`}</p>
              : !err && <p className="muted small">Checking the account with your bank…</p>)}
            {amountKobo >= w.shieldKobo && <p className="banner warn small">This is above your shield. We'll ask for a quick face check.</p>}
            {err && <p className="err" role="alert">{err}</p>}
            <button className="btn primary block lg" disabled={busy || amountKobo < 100_00 || amountKobo > w.availableKobo || !accountOk} onClick={withdraw}>
              {busy ? "Sending…" : <>Withdraw <span className="mono">{naira(amountKobo)}</span></>}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

type Entry = WalletData["entries"][number];
/** Groups for the type filter; each maps to ledger kinds. */
const CATEGORY: { key: string; label: string; kinds: string[] }[] = [
  { key: "", label: "All types", kinds: [] },
  { key: "added", label: "Money added", kinds: ["funding"] },
  { key: "withdrawals", label: "Withdrawals", kinds: ["withdrawal", "payout_reversed"] },
  { key: "jobs", label: "Jobs and shifts", kinds: ["job_funding", "engagement_escrow", "shift_release", "escrow_refund", "direct_settlement"] },
  { key: "learning", label: "Training and assessments", kinds: ["training_payment", "training_refund", "training_payout", "assessment_fee", "assessment_refund", "assessment_settled"] },
  { key: "commission", label: "Commission", kinds: ["commission_payment"] },
];
const RANGES: { key: string; label: string; days: number | null }[] = [
  { key: "", label: "Any time", days: null }, { key: "7", label: "Last 7 days", days: 7 }, { key: "30", label: "Last 30 days", days: 30 },
  { key: "90", label: "Last 3 months", days: 90 }, { key: "custom", label: "Pick dates", days: null },
];
/** YYYY-MM-DD for a day in Lagos (UTC+1). */
const lagosDay = (d: Date) => new Date(d.getTime() + 3_600_000).toISOString().slice(0, 10);

/** Wallet activity with search, money in/out, type and date range. Filtering runs on the server, so it covers all history. */
function Activity({ version, onOpen }: { version: number; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState(""); // q, debounced
  const [dir, setDir] = useState<"" | "in" | "out">("");
  const [cat, setCat] = useState("");
  const [range, setRange] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [totals, setTotals] = useState({ in: 0, out: 0 });
  const [more, setMore] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 300); return () => clearTimeout(t); }, [q]);

  const today = lagosDay(new Date());
  const dates = (() => {
    const r = RANGES.find((x) => x.key === range);
    if (r?.days) return { from: lagosDay(new Date(Date.now() - (r.days - 1) * 86_400_000)), to: today };
    if (range === "custom") return { from: from || undefined, to: to || undefined };
    return {};
  })();
  const badRange = !!(dates.from && dates.to && dates.from > dates.to);
  const params = (before?: string) => {
    const p = new URLSearchParams();
    if (query) {
      p.set("q", query);
      const ql = query.toLowerCase();
      const k = Object.entries(KIND).filter(([, label]) => label.toLowerCase().includes(ql)).map(([kind]) => kind);
      if (k.length) p.set("qKinds", k.join(","));
    }
    const kinds = CATEGORY.find((c) => c.key === cat)?.kinds ?? [];
    if (kinds.length) p.set("kinds", kinds.join(","));
    if (dir) p.set("dir", dir);
    if (dates.from) p.set("from", dates.from);
    if (dates.to) p.set("to", dates.to);
    if (before) p.set("before", before);
    return p.toString();
  };
  const key = params();
  useEffect(() => {
    if (badRange) return;
    let stop = false;
    setErr("");
    api<{ entries: Entry[]; next: string | null; pageInKobo: number; pageOutKobo: number }>("GET", `/v1/wallet/activity?${key}`)
      .then((r) => { if (stop) return; setRows(r.entries); setNext(r.next); setTotals({ in: r.pageInKobo, out: r.pageOutKobo }); })
      .catch((e) => !stop && setErr((e as ApiError).problem?.title ?? "Couldn't load activity"));
    return () => { stop = true; };
  }, [key, version, badRange]);
  async function loadMore() {
    if (!next) return;
    setMore(true);
    try {
      const r = await api<{ entries: Entry[]; next: string | null; pageInKobo: number; pageOutKobo: number }>("GET", `/v1/wallet/activity?${params(next)}`);
      setRows((cur) => [...(cur ?? []), ...r.entries]);
      setNext(r.next);
      setTotals((t) => ({ in: t.in + r.pageInKobo, out: t.out + r.pageOutKobo }));
    } catch (e) { setErr((e as ApiError).problem?.title ?? "Couldn't load more"); } finally { setMore(false); }
  }
  const filtered = !!(query || dir || cat || range);
  const clear = () => { setQ(""); setQuery(""); setDir(""); setCat(""); setRange(""); setFrom(""); setTo(""); };

  return (
    <>
      <div className="row-between"><h2>Activity</h2>{filtered && <button className="btn ghost sm" onClick={clear}>Clear filters</button>}</div>
      <div className="activity-filters">
        <input className="input" type="search" placeholder="Search activity or receipt no. (HP-…)" aria-label="Search activity" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="activity-filter-row">
          <div className="seg" role="group" aria-label="Money in or out">
            {([["", "All"], ["in", "Money in"], ["out", "Money out"]] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={dir === k} onClick={() => setDir(k)}>{l}</button>
            ))}
          </div>
          <select className="input" aria-label="Type" value={cat} onChange={(e) => setCat(e.target.value)}>
            {CATEGORY.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
          <select className="input" aria-label="Date range" value={range} onChange={(e) => setRange(e.target.value)}>
            {RANGES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </div>
        {range === "custom" && (
          <div className="activity-filter-row">
            <label className="field"><span>From</span><input className="input" type="date" max={to || today} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="field"><span>To</span><input className="input" type="date" min={from || undefined} max={today} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
        )}
      </div>
      {badRange && <p className="err small" role="alert">The start date is after the end date.</p>}
      {err && <p className="err small" role="alert">{err}</p>}
      {rows === null && !err && <p className="muted">Loading activity…</p>}
      {rows && rows.length === 0 && <p className="muted">{filtered ? "Nothing matches these filters." : "No activity yet."}</p>}
      {rows && rows.length > 0 && filtered && (
        <p className="small muted" aria-live="polite">
          {rows.length}{next ? "+" : ""} result{rows.length === 1 ? "" : "s"}{totals.in > 0 && <> · in <b className="mono ok-text">+{naira(totals.in)}</b></>}{totals.out > 0 && <> · out <b className="mono">−{naira(totals.out)}</b></>}{next ? " (so far)" : ""}
        </p>
      )}
      <ul className="activity" aria-label="Wallet activity">
        {rows?.map((e, i) => (
          <li key={e.id}>
            {(i === 0 || dayLabel(rows[i - 1].at) !== dayLabel(e.at)) && <div className="activity-day overline">{dayLabel(e.at)}</div>}
            <button className="activity-row" onClick={() => onOpen(e.id)} aria-label={`${KIND[e.kind] ?? e.kind}, ${e.amountKobo > 0 ? "plus" : "minus"} ${naira(Math.abs(e.amountKobo))}. Open receipt`}>
              <span className={`activity-icon ${e.amountKobo > 0 ? "in" : "out"}`} aria-hidden="true">{e.amountKobo > 0 ? "↓" : "↑"}</span>
              <span className="activity-text"><b>{KIND[e.kind] ?? e.kind}</b><span className="muted small">{e.memo ? `${e.memo} · ` : ""}{new Date(e.at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })} · {e.ref}</span></span>
              <span className={`mono activity-amt ${e.amountKobo > 0 ? "ok-text" : ""}`}>{e.amountKobo > 0 ? "+" : "−"}{naira(Math.abs(e.amountKobo))}</span>
              <span className="activity-chev" aria-hidden="true">›</span>
            </button>
          </li>
        ))}
      </ul>
      {next && <button className="btn secondary block" disabled={more} onClick={loadMore}>{more ? "Loading…" : "Show more"}</button>}
    </>
  );
}
