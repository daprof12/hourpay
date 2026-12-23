import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, ApiError } from "./api";
import { useApp } from "./App";
import { fmtPhone } from "./pages/Login";
import { LevelStamp } from "./Trust";
import { Logo } from "./Logo";

interface Trust { score: number; rating: number | null; reviews: number; rehired: number; shifts: number; parts: { identity: number; reviews: number; reliability: number; repeat: number } }
interface Guarantor { id: string; name: string; phone: string; relation: string; status: "pending" | "confirmed" | "declined"; decidedAt: string | null }
interface V {
  level: number; label: string;
  level2: { done: boolean; address: string | null; bank: string | null };
  level3: { done: boolean; needed: number; guarantors: Guarantor[] };
  trust: { asWorker: Trust | null; asHirer: Trust | null };
}

const PARTS: [keyof Trust["parts"], string, number, string][] = [
  ["identity", "Identity", 40, "Level 1 gives 30, Level 2 35, Verified+ 40"],
  ["reviews", "Reviews", 30, "Your average stars. No reviews yet counts as half"],
  ["reliability", "Reliability", 20, "Shifts completed vs no-shows and shifts you cancelled"],
  ["repeat", "Repeat work", 10, "2 points for each repeat booking with the same person, up to 5"],
];

/** My Profile → Verification & trust: the three levels, what's left to do, and how the trust score is made up. */
export function VerificationCard({ onChange }: { onChange?: () => void }) {
  const { toast, me } = useApp();
  const [v, setV] = useState<V | null>(null);
  const [l2, setL2] = useState({ address: "", bankCode: "", accountNo: "" });
  const [bankList, setBankList] = useState<{ code: string; name: string }[] | null>(null);
  const [acct, setAcct] = useState<{ key: string; accountName?: string; matchesYou?: boolean; error?: string } | null>(null);
  const acctKey = `${l2.bankCode}:${l2.accountNo}`;
  useEffect(() => { if (v?.level === 1 && !bankList) api<{ code: string; name: string }[]>("GET", "/v1/wallet/banks").then(setBankList).catch(() => setBankList([])); }, [v?.level]); // eslint-disable-line react-hooks/exhaustive-deps
  // Ask the bank whose account it is as soon as it's complete, so the user sees the name before sending.
  useEffect(() => {
    if (!l2.bankCode || l2.accountNo.length !== 10) return;
    setAcct({ key: acctKey });
    api<{ accountName: string; matchesYou: boolean }>("POST", "/v1/wallet/resolve-account", { bankCode: l2.bankCode, accountNo: l2.accountNo })
      .then((r) => setAcct({ key: acctKey, ...r }))
      .catch((e) => setAcct({ key: acctKey, error: (e as ApiError).problem?.title ?? "Couldn't find that account" }));
  }, [acctKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const looked = acct?.key === acctKey ? acct : null;
  const [g, setG] = useState({ name: "", phone: "", relation: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api<V>("GET", "/v1/me/verification").then(setV);
  useEffect(() => { load(); }, []);
  // "Get Verified+" links here as /me#verification; the card loads after the page, so scroll once it's in.
  const loaded = !!v;
  useEffect(() => {
    if (!loaded || location.hash !== "#verification") return;
    const t = setTimeout(() => document.getElementById("verification")?.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
    return () => clearTimeout(t);
  }, [loaded]);
  if (!v) return null;

  async function run(fn: () => Promise<unknown>, ok: string) {
    setErr("");
    setBusy(true);
    try {
      await fn();
      toast(ok);
      await load();
      onChange?.();
    } catch (x) {
      setErr((x as ApiError).problem?.title ?? "Something went wrong");
    } finally {
      setBusy(false);
    }
  }
  const t = v.trust.asWorker;
  const active = v.level3.guarantors.filter((x) => x.status !== "declined");

  return (
    <div className="card stack" id="verification">
      <div className="row-between"><h2>Verification & trust</h2><LevelStamp level={v.level} /></div>
      <ol className="levels">
        <li className={v.level >= 1 ? "done" : ""}><b>Level 1 · Verified</b><span className="small muted">NIN and a live face check</span></li>
        <li className={v.level >= 2 ? "done" : v.level === 1 ? "next" : ""}><b>Level 2</b><span className="small muted">{v.level2.done ? `${v.level2.address} · ${v.level2.bank}` : "Your home address and a bank account in your own name"}</span></li>
        <li className={v.level >= 3 ? "done" : v.level === 2 ? "next" : ""}><b>Level 3 · Verified+</b><span className="small muted">Two guarantors who know you confirm it by text. Needed for home cleaning, childcare, caregiving, driving, security and home tutoring jobs</span></li>
      </ol>

      {v.level === 1 && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => api("POST", "/v1/kyc/level2", l2), "Level 2 done"); }}>
          <h3>Get to Level 2</h3>
          <label className="field"><span>Home address</span><input className="input" value={l2.address} onChange={(e) => setL2({ ...l2, address: e.target.value })} placeholder="House number, street, area, city" required /></label>
          <div className="grid2">
            <label className="field"><span>Bank</span>
              <select className="input" value={l2.bankCode} onChange={(e) => setL2({ ...l2, bankCode: e.target.value })} required>
                <option value="">{bankList === null ? "Loading banks…" : "Choose your bank"}</option>
                {bankList?.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
              </select>
            </label>
            <label className="field"><span>Account number</span><input className="input mono" inputMode="numeric" maxLength={10} value={l2.accountNo} onChange={(e) => setL2({ ...l2, accountNo: e.target.value.replace(/\D/g, "") })} required /></label>
          </div>
          {looked && (looked.error ? <p className="err small" role="alert">{looked.error}</p>
            : !looked.accountName ? <p className="small muted">Checking with your bank…</p>
            : <p className={`banner small ${looked.matchesYou ? "ok" : "danger"}`}>Account name: <b>{looked.accountName}</b>{looked.matchesYou ? "" : `. This doesn't match the name on your NIN (${me?.name ?? "your name"}). Use an account in your own name.`}</p>)}
          <small className="muted">The account must be in the same name as your NIN. Your address is never shown to anyone; hirers only see your level.</small>
          <button className="btn secondary" disabled={busy || l2.accountNo.length !== 10 || !l2.bankCode || !looked?.matchesYou}>Continue</button>
        </form>
      )}

      {v.level >= 2 && (
        <div className="stack">
          <h3>{v.level >= 3 ? "Your guarantors" : `Guarantors (${v.level3.guarantors.filter((x) => x.status === "confirmed").length} of ${v.level3.needed} confirmed)`}</h3>
          {v.level3.guarantors.length > 0 && (
            <ul className="ledger contacts">
              {v.level3.guarantors.map((x) => (
                <li key={x.id}>
                  <span><b>{x.name}</b> <span className="muted">({x.relation})</span><br /><span className="small mono muted">{fmtPhone(x.phone)}</span></span>
                  <span className="row">
                    <span className={`stamp ${x.status === "confirmed" ? "approved" : x.status === "declined" ? "danger" : "pending"}`}>{x.status === "pending" ? "Waiting" : x.status}</span>
                    {x.status !== "confirmed" && <button className="btn ghost sm" onClick={() => run(() => api("DELETE", `/v1/kyc/guarantors/${x.id}`), `${x.name} removed`)}>Remove</button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {v.level === 2 && active.length < v.level3.needed && (
            <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => api("POST", "/v1/kyc/guarantors", g).then(() => setG({ name: "", phone: "", relation: "" })), "We've texted them a link to confirm"); }}>
              <p className="small muted">Pick people who've known you for a while, like a former employer, pastor or imam, community leader or teacher, not a family member. We text them a short link; they confirm with their own name.</p>
              <div className="grid2">
                <label className="field"><span>Their full name</span><input className="input" value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} required /></label>
                <label className="field"><span>Phone</span><input className="input mono" inputMode="tel" value={g.phone} onChange={(e) => setG({ ...g, phone: e.target.value })} required /></label>
              </div>
              <label className="field"><span>How do they know you?</span><input className="input" value={g.relation} onChange={(e) => setG({ ...g, relation: e.target.value })} placeholder="Former employer, pastor, landlord…" required /></label>
              <button className="btn secondary" disabled={busy}>Send request</button>
            </form>
          )}
        </div>
      )}
      {err && <p className="err" role="alert">{err}</p>}

      {t && (
        <details className="trust-breakdown">
          <summary>Your trust score: <b>{t.score}</b> of 100</summary>
          <p className="small muted">Hirers see this on your offers. It's made only from what happens on Hourpay, so the way to raise it is to verify, turn up and do good work.</p>
          <ul className="parts">
            {PARTS.map(([k, label, max, help]) => (
              <li key={k}>
                <span><b>{label}</b><br /><span className="small muted">{help}</span></span>
                <span className="meter" aria-label={`${label}: ${t.parts[k]} of ${max}`}><i style={{ width: `${(t.parts[k] / max) * 100}%` }} /></span>
                <span className="mono small">{t.parts[k]}/{max}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** "Kunle A." already ends a sentence; "Kunle" needs a full stop. */
const endStop = (t: string) => (t.endsWith(".") ? t : `${t}.`);

/** Public page a guarantor opens from the SMS. No sign-in. */
export function GuarantorPage() {
  const { token } = useParams();
  const [g, setG] = useState<{ applicant: string; relation: string; status: string; name: string } | null>(null);
  const [err, setErr] = useState("");
  const [f, setF] = useState({ fullName: "", knownYears: "" });
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<typeof g>("GET", `/v1/public/guarantor/${token}`).then(setG).catch((e) => setErr((e as ApiError).problem?.title ?? "Link not found")); }, [token]);

  async function answer(decision: "vouch" | "decline") {
    setErr("");
    setBusy(true);
    try {
      const r = await api<{ status: string }>("POST", `/v1/public/guarantor/${token}`, decision === "vouch" ? { decision, fullName: f.fullName, knownYears: Number(f.knownYears) } : { decision });
      setDone(r.status);
    } catch (x) {
      setErr((x as ApiError).problem?.title ?? "Couldn't save your answer");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="public">
      <header className="topbar"><span className="logo"><Logo height={26} /></span><span className="overline">Guarantor</span></header>
      <main className="public-main track">
        {!g && err && <div className="empty"><h3>Link not found</h3><p className="muted">{err}</p></div>}
        {g && (done || g.status !== "pending") ? (
          <div className="card stack"><h1>Thank you</h1><p>{(done ?? g.status) === "confirmed" ? `You've vouched for ${endStop(g.applicant)}` : `You didn't vouch for ${endStop(g.applicant)} That's fine; we've let them know they need someone else.`}</p></div>
        ) : g && (
          <div className="card stack">
            <p className="overline">Hourpay · guarantor check</p>
            <h1>Do you know {g.applicant}?</h1>
            <p>{g.applicant} works through Hourpay, where people hire verified workers for jobs in their homes and businesses. They named you, <b>{g.name}</b>, as someone who knows them ({g.relation}).</p>
            <p className="small muted">Vouching means you know this person and believe they're honest. It isn't a loan guarantee and you won't be asked for money. Only say yes if it's true.</p>
            <label className="field"><span>Type your full name</span><input className="input" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} autoComplete="name" /></label>
            <label className="field"><span>How many years have you known them?</span><input className="input mono" inputMode="numeric" value={f.knownYears} onChange={(e) => setF({ ...f, knownYears: e.target.value.replace(/\D/g, "").slice(0, 2) })} /></label>
            {err && <p className="err" role="alert">{err}</p>}
            <button className="btn primary lg" disabled={busy || f.fullName.trim().length < 3 || !f.knownYears} onClick={() => answer("vouch")}>Yes, I vouch for {g.applicant}</button>
            <button className="btn ghost" disabled={busy} onClick={() => answer("decline")}>I don't know them well enough</button>
          </div>
        )}
      </main>
    </div>
  );
}
