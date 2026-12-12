import { useState } from "react";
import { Link } from "react-router-dom";
import { api, naira } from "./api";
import { shareText } from "./fees";

/** A cash/transfer day: the hirer pays the worker directly, then both confirm. */
export interface DirectPay {
  method: "cash" | "transfer"; confirmHours: number;
  hirerPaidAt: string | null; workerReceivedAt: string | null; payProblemAt: string | null; payProblemUpheld: boolean | null;
  due: { hirerPaysKobo: number; prepaidFeeKobo: number; workerOwesKobo: number; workerKeepsKobo: number };
}

const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" }) : "—");
const hours = (min: number | null) => (Number(min ?? 0) / 60).toFixed(2).replace(/\.?0+$/, "");

/** After clock-out on a cash/transfer day: "I've paid" for the hirer, "I received it / I wasn't paid" for the worker. */
export function SettleCash({ s, p, busy, act }: {
  s: { id: string; role: "worker" | "hirer"; status: string; billableMinutes: number | null; clockInAt: string | null; clockOutAt: string | null; other: { name: string } };
  p: DirectPay; busy: boolean; act: (fn: () => Promise<unknown>, ok: string) => void;
}) {
  const worker = s.role === "worker";
  const by = p.method === "cash" ? "in cash" : "by bank transfer";
  const amount = <b className="mono">{naira(p.due.hirerPaysKobo)}</b>;
  const [note, setNote] = useState("");
  const [reporting, setReporting] = useState(false);
  const other = s.other.name;

  if (s.status === "approved") {
    return (
      <p className="banner ok">{worker
        ? <>You received {amount} {by}. Hourpay's commission of <span className="mono">{naira(p.due.workerOwesKobo)}</span> was added to what you owe. <Link to="/wallet">See your wallet</Link></>
        : <>Settled: {other} received {amount} {by}.</>}</p>
    );
  }
  if (s.status === "voided" && p.payProblemUpheld) {
    return <p className="banner warn">{worker ? "Support found you weren't paid for this day. You owe Hourpay nothing for it." : "Support found the worker wasn't paid for this day. This counts against your record."}</p>;
  }
  if (s.status === "disputed" && p.payProblemAt) {
    return (
      <div className="card stack">
        <b>{worker ? "You reported you weren't paid" : `${other} says they weren't paid`}</b>
        <p className="small muted">{worker ? "Support will call you and the hirer within 4 hours." : <>Please pay {amount} {by} now. Support will call you both within 4 hours.</>}</p>
        {worker && <button className="btn primary" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/received`), "Thanks. This day is settled")}>I've been paid now · {naira(p.due.hirerPaysKobo)}</button>}
      </div>
    );
  }
  if (s.status !== "awaiting_approval") return null;

  if (!worker) {
    return (
      <div className="card stack">
        <b>Pay {other} {amount} {by}</b>
        <p className="small muted">For {hours(s.billableMinutes)} h · {time(s.clockInAt)} → {time(s.clockOutAt)}
. Your {shareText(p.due.prepaidFeeKobo, p.due.hirerPaysKobo)} service fee to Hourpay is already paid.
          {p.method === "transfer" ? " Send it to the worker's own account: ask for it in chat." : ""}</p>
        {p.hirerPaidAt
          ? <p className="banner info small">You said you paid at {time(p.hirerPaidAt)}. Waiting for {other} to confirm. If they don't answer within {p.confirmHours} hours, the day closes as paid.</p>
          : (
            <div className="row">
              <button className="btn primary grow" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/paid`), `We've asked ${other} to confirm`)}>I've paid {naira(p.due.hirerPaysKobo)}</button>
              <button className="btn ghost" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/dispute`, { reason: "Hours not as agreed" }), "On hold. Support will contact you")}>Dispute hours</button>
            </div>
          )}
      </div>
    );
  }

  return (
    <div className="card stack">
      <b>{p.hirerPaidAt ? <>{other} says they paid you {amount} {by}</> : <>{other} owes you {amount} {by}</>}</b>
      <p className="small muted">You keep <span className="mono">{naira(p.due.workerKeepsKobo)}</span>. Hourpay's commission is <span className="mono">{naira(p.due.workerOwesKobo)}</span>
 ({shareText(p.due.workerOwesKobo, p.due.hirerPaysKobo)}). Pay it by transfer to your Hourpay account within 7 days (see Wallet); money already in your wallet pays it first.
        {p.hirerPaidAt ? ` If you don't answer within ${p.confirmHours} hours, the day closes as paid.` : " Get paid before you leave."}</p>
      {reporting ? (
        <div className="stack-tight">
          <input className="input" placeholder="Optional: what happened" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} aria-label="What happened" />
          <div className="row">
            <button className="btn danger grow" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/not-paid`, { note: note.trim() || undefined }), "Reported. Support will call you within 4 hours")}>Report: I wasn't paid</button>
            <button className="btn ghost" onClick={() => setReporting(false)}>Back</button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button className="btn primary grow" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/received`), "Confirmed. Thanks")}>I received {naira(p.due.hirerPaysKobo)}</button>
          <button className="btn ghost danger-text" onClick={() => setReporting(true)}>I wasn't paid</button>
        </div>
      )}
    </div>
  );
}
