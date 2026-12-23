import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Loading } from "./Loading";
import { api, ApiError, cachedGet, naira } from "./api";
import { useApp } from "./App";

/** Kept for older API responses; the app now adds money through the payment provider's checkout instead. */
export interface PayInAccount { bankName: string; accountNo: string; accountName: string; sandbox: boolean }

interface Options { providers: { name: "paystack" | "flutterwave" | "sandbox"; label: string }[]; sandbox: boolean; payout: string | null }
const useOptions = () => {
  const [o, setO] = useState<Options | null>(null);
  useEffect(() => { cachedGet<Options>("/v1/payments/options").then(setO).catch(() => {}); }, []);
  return o;
};

/** The user's withdrawable balance, for "pay from wallet" sheets. */
export function useBalance(deps: unknown[] = []) {
  const [kobo, setKobo] = useState<number | null>(null);
  const load = () => api<{ availableKobo: number }>("GET", "/v1/wallet").then((w) => setKobo(w.availableKobo)).catch(() => {});
  useEffect(() => { load(); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { kobo, reload: load };
}

/**
 * Add money with Paystack or Flutterwave: their checkout takes a bank transfer (a one-time account number), USSD or
 * card, then sends the user back to `returnTo`. With no keys set (dev), the sandbox "pays" at once.
 */
export function AddMoney({ amountKobo, what, returnTo, purpose, label }: {
  amountKobo: number; what?: string; returnTo?: string; purpose?: string; label?: string;
}) {
  const opts = useOptions();
  const here = useLocation();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const { me } = useApp();
  const least = me?.limits.minDepositKobo ?? 100_00, tooSmall = amountKobo < least;
  const amount = Math.max(amountKobo, least);
  async function start(provider: string) {
    setBusy(provider);
    setErr("");
    try {
      const r = await api<{ checkoutUrl: string }>("POST", "/v1/wallet/deposits", { amountKobo: amount, provider, returnTo: returnTo ?? here.pathname + here.search, purpose });
      window.location.assign(r.checkoutUrl);
    } catch (e) {
      setErr((e as ApiError).problem?.title ?? "Couldn't start the payment");
      setBusy(null);
    }
  }
  if (!opts) return <Loading as="lines" />;
  if (opts.providers.length === 0) return <p className="banner warn small">Payments aren't set up yet. Contact Hourpay support.</p>;
  return (
    <div className="payin stack-sm">
      <span className="small">Add <b className="mono">{naira(amount)}</b>{what ? <> {what}</> : null} by {me?.country.code === "GH" ? "mobile money, card or bank transfer" : "bank transfer, USSD or card"}.{tooSmall && ` (${naira(least)} is the smallest top-up.)`}</span>
      {opts.providers.map((p) => (
        <button key={p.name} className="btn primary" disabled={!!busy} onClick={() => start(p.name)}>
          {busy === p.name ? "Opening…" : label ?? <>Add <span className="mono">{naira(amount)}</span>{opts.providers.length > 1 ? ` with ${p.label}` : p.name === "sandbox" ? " (sandbox)" : ""}</>}
        </button>
      ))}
      <span className="small muted">{opts.sandbox ? "Sandbox: no real money moves. The payment succeeds straight away." : "You'll finish on a secure payment page, then come straight back here. It lands in your wallet as soon as your bank confirms it."}</span>
      {err && <p className="err small" role="alert">{err}</p>}
    </div>
  );
}

/** Older name, same thing: pay a fee or shortfall by adding money. */
export function PayByTransfer({ amountKobo, what, returnTo }: { amountKobo: number; what: string; returnTo?: string; account?: PayInAccount; toast?: (m: string) => void; onArrived?: () => void }) {
  return <AddMoney amountKobo={amountKobo} what={what} returnTo={returnTo} />;
}

/** Shown before a wallet payment: the balance, and the top-up for any shortfall. */
export function WalletCheck({ priceKobo, returnTo, children }: { priceKobo: number; returnTo?: string; children?: React.ReactNode }) {
  const { kobo } = useBalance([priceKobo]);
  if (kobo === null) return <p className="muted small">Checking your wallet…</p>;
  const short = priceKobo - kobo;
  return (
    <div className="stack-sm">
      <div className="sum"><span>Your wallet</span><span className="mono">{naira(kobo)}</span></div>
      {short > 0 ? (
        <>
          <p className="banner warn small">Your wallet is <b className="mono">{naira(short)}</b> short. Add it, then pay.</p>
          <AddMoney amountKobo={short} returnTo={returnTo} />
        </>
      ) : children}
    </div>
  );
}

/** /wallet/added: where Paystack / Flutterwave checkout sends the user back. We confirm with the provider, then go on. */
export function WalletAdded() {
  const [q] = useSearchParams();
  const nav = useNavigate();
  const { reload, toast } = useApp();
  const ref = q.get("reference") ?? q.get("trxref") ?? q.get("tx_ref") ?? "";
  const cancelled = q.get("status") === "cancelled";
  const [r, setR] = useState<{ status: string; creditedKobo: number | null; amountKobo: number; returnTo: string } | null>(null);
  const [err, setErr] = useState("");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!ref) { setErr("No payment to check."); return; }
    let stop = false;
    api<{ status: string; creditedKobo: number | null; amountKobo: number; returnTo: string }>("POST", `/v1/wallet/deposits/${encodeURIComponent(ref)}/verify`)
      .then((x) => {
        if (stop) return;
        setR(x);
        if (x.status === "success") {
          reload();
          toast(`${naira(x.creditedKobo ?? x.amountKobo)} added to your wallet`);
          setTimeout(() => nav(x.returnTo, { replace: true }), 1200);
        } else if (x.status === "pending" && !cancelled && tries < 30) setTimeout(() => !stop && setTries((t) => t + 1), 4000);
      })
      .catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't check the payment"));
    return () => { stop = true; };
  }, [ref, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="stack center-text">
      <h1>Adding money</h1>
      {err && <p className="err">{err}</p>}
      {!r && !err && <p className="muted">Checking the payment…</p>}
      {r?.status === "success" && <p className="banner ok"><b className="mono">{naira(r.creditedKobo ?? r.amountKobo)}</b> is in your wallet. Taking you back…</p>}
      {r?.status === "pending" && (cancelled
        ? <p className="banner warn">The payment was cancelled. Nothing was taken.</p>
        : <p className="banner info">Waiting for confirmation of <b className="mono">{naira(r.amountKobo)}</b>. It can take a minute or two. You can leave this page: it lands in your wallet as soon as it's confirmed.</p>)}
      {r?.status === "failed" && <p className="banner warn">This payment didn't go through, and nothing was added. You can try again.</p>}
      {r && r.status !== "success" && <button className="btn" onClick={() => nav(r.returnTo, { replace: true })}>Back</button>}
    </section>
  );
}
