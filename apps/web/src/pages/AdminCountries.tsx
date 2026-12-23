import { useEffect, useState } from "react";
import { Loading } from "../Loading";
import { api, ApiError, naira, setAdminCountry, when } from "../api";
import { useApp } from "../App";
import { AdminPage } from "./AdminOps";

interface Row {
  code: string; name: string; dial: string; currency: string | null; timeZone: string; signupOpen: boolean; workOpen: boolean; missing: string[];
  codesPerHour: number | null; codesToday: number; ownRules: number; users: number; newUsers: number; verified: number; workers: number; liveJobs: number; jobsMonth: number;
  changed: { by: string; at: string } | null; setup: Setup | null;
}
/** How money, ID and places work in a country Hourpay has been built for. */
interface Setup {
  currency: string; providers: string[]; test: boolean; payIn: string; payOut: string; webhook: string; id: string; idProvider: string; regions: number; cities: number; emergency: string;
  amounts: { minHourlyKobo: number | null; assessmentFeeKobo: number | null; minDepositKobo: number; maxDepositKobo: number; minWithdrawKobo: number; defaultShieldKobo: number; cashDailyCapKobo: number; debtLimitKobo: number };
}
/** Opens a console page with this country chosen in the top bar. */
const openWith = (code: string, to: string) => { setAdminCountry(code); window.location.href = to; };

/** Every country: who has signed up there, and whether sign-up and paid work are open. */
export function AdminCountries() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const load = () => api<Row[]>("GET", "/v1/admin/countries").then(setRows).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't load"));
  useEffect(() => { load(); }, []);
  const term = q.trim().toLowerCase();
  // With no search: Nigeria, then countries with people, jobs, or something staff changed.
  const shown = rows?.filter((r) => (term ? r.name.toLowerCase().includes(term) || r.code.toLowerCase() === term || r.dial === `+${term.replace(/\D/g, "")}` : r.workOpen || r.users || r.liveJobs || r.ownRules || !r.signupOpen || r.changed || r.code === "NG"))
    .sort((a, b) => Number(b.workOpen) - Number(a.workOpen) || b.users - a.users || a.name.localeCompare(b.name));
  const sel = rows?.find((r) => r.code === open);
  return (
    <AdminPage title="Countries" sub="People in any country can sign up and look around. Paid work opens country by country, once payments and ID checks are ready there.">
      <input className="input" type="search" placeholder="Search every country, e.g. Ghana or 233" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search countries" />
      {err && <p className="err" role="alert">{err}</p>}
      {!rows && !err && <Loading as="list" />}
      {shown?.length === 0 && <p className="muted">No country matches.</p>}
      {!!shown?.length && (
        <div className="table-wrap card flush">
          <table className="admin-table">
            <thead><tr><th>Country</th><th>Sign-up</th><th>Paid work</th><th className="num">Users</th><th className="num">New, 30 days</th><th className="num">Verified</th><th className="num">Workers</th><th className="num">Live jobs</th><th /></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.code}>
                  <td><b>{r.name}</b><div className="small muted mono">{r.dial} · {r.currency}</div></td>
                  <td><span className={`stamp sm-stamp ${r.signupOpen ? "approved" : "danger"}`}>{r.signupOpen ? "Open" : "Closed"}</span></td>
                  <td><span className={`stamp sm-stamp ${r.workOpen ? "approved" : "pending"}`}>{r.workOpen ? "Open" : r.missing.length ? "Not ready" : "Paused"}</span></td>
                  <td className="num mono">{r.users}</td><td className="num mono">{r.newUsers}</td><td className="num mono">{r.verified}</td><td className="num mono">{r.workers}</td><td className="num mono">{r.liveJobs}</td>
                  <td><button className="btn ghost sm" onClick={() => setOpen(r.code)}>Manage</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!term && rows && <p className="small muted">Showing countries with people or changes. Search for any other.</p>}
      {sel && <CountrySheet key={sel.code} r={sel} onClose={() => setOpen(null)} onSaved={load} />}
    </AdminPage>
  );
}

const PROVIDER: Record<string, string> = { paystack: "Paystack", flutterwave: "Flutterwave", dojah: "Dojah", sandbox: "Test mode", mock: "Test mode" };
const providerName = (p: string) => PROVIDER[p] ?? p;
function SetupList({ s, code }: { s: Setup; code: string }) {
  const m = (k: number) => naira(k, { country: code }), a = s.amounts;
  return (
    <div className="stack-sm">
      <h3>How it's set up</h3>
      <dl className="kv">
        <dt>Currency</dt><dd>{s.currency}. Wallets, prices and fees are all in it</dd>
        <dt>Payments</dt><dd>{s.providers.length ? s.providers.map(providerName).join(", ") : "No payment account connected"}{s.test && <span className="small warn-text"> · no real money moves</span>}</dd>
        <dt>Adding money</dt><dd>{s.payIn}</dd>
        <dt>Paying out</dt><dd>{s.payOut}</dd>
        <dt>Payment webhook</dt><dd className="mono small">{s.webhook}</dd>
        <dt>ID check</dt><dd>{s.id} and a face check · {providerName(s.idProvider)}</dd>
        <dt>Places</dt><dd>{s.regions} {code === "GH" ? "regions" : "states"}, {s.cities} cities and areas</dd>
        <dt>Minimum pay</dt><dd>{a.minHourlyKobo ? `${m(a.minHourlyKobo)} an hour, every skill` : "Set for each skill"}</dd>
        {a.assessmentFeeKobo !== null && <><dt>Skill test fee</dt><dd>{m(a.assessmentFeeKobo)}</dd></>}
        <dt>Top-ups</dt><dd>{m(a.minDepositKobo)} to {m(a.maxDepositKobo)}</dd>
        <dt>Withdrawals</dt><dd>From {m(a.minWithdrawKobo)}; a face check from {m(a.defaultShieldKobo)}</dd>
        <dt>Cash jobs</dt><dd>Up to {m(a.cashDailyCapKobo)} a worker a day; paused at {m(a.debtLimitKobo)} unpaid commission</dd>
        <dt>Emergency number</dt><dd>{s.emergency}</dd>
      </dl>
    </div>
  );
}

function CountrySheet({ r, onClose, onSaved }: { r: Row; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { toast } = useApp();
  const [signupOpen, setSignup] = useState(r.signupOpen);
  const [workOpen, setWork] = useState(r.workOpen);
  const [cap, setCap] = useState(r.codesPerHour === null ? "" : String(r.codesPerHour));
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const capNow = r.codesPerHour === null ? "" : String(r.codesPerHour);
  const change = {
    ...(signupOpen !== r.signupOpen ? { signupOpen } : {}), ...(workOpen !== r.workOpen ? { workOpen } : {}),
    ...(cap !== capNow ? { codesPerHour: cap ? Number(cap) : null } : {}),
  };
  const dirty = Object.keys(change).length > 0;
  async function save() {
    setBusy(true); setErr("");
    try {
      await api("PUT", `/v1/admin/countries/${r.code}`, { ...change, ...(note.trim() ? { note: note.trim() } : {}) });
      await onSaved();
      toast(`${r.name} updated`);
      onClose();
    } catch (e) { setErr((e as ApiError).problem?.title ?? "Couldn't save"); } finally { setBusy(false); }
  }
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet stack" role="dialog" aria-label={r.name}>
        <div className="handle" />
        <h2>{r.name}</h2>
        <p className="small muted">{r.dial} · {r.currency} · {r.timeZone}{r.changed ? ` · changed by ${r.changed.by}, ${when(r.changed.at)}` : ""}</p>
        <label className="check"><input type="checkbox" checked={signupOpen} onChange={(e) => setSignup(e.target.checked)} />
          <span>Sign-up open<br /><span className="small muted">Off: no new accounts from here. People already registered can still sign in.</span></span></label>
        <label className="check"><input type="checkbox" checked={workOpen} disabled={!r.workOpen && r.missing.length > 0} onChange={(e) => setWork(e.target.checked)} />
          <span>Paid work open<br /><span className="small muted">ID checks, posting, applying, booking and adding money. Off: visits already booked and withdrawals carry on.</span></span></label>
        {r.missing.length > 0 && (
          <div className="banner info small"><b>Before paid work can start in {r.name}</b><ul className="stack-sm">{r.missing.map((m) => <li key={m}>{m}</li>)}</ul></div>
        )}
        {r.setup ? <SetupList s={r.setup} code={r.code} /> : <p className="small muted">Payments, ID checks and places aren't built for {r.name} yet. People there can sign up and look around.</p>}
        <label className="field"><span>Most sign-in codes an hour</span>
          <input className="input mono" inputMode="numeric" value={cap} placeholder={r.code === "NG" ? "No limit of its own" : "Default"} onChange={(e) => setCap(e.target.value.replace(/\D/g, "").slice(0, 5))} />
          <small className="muted">Guards against fraud that runs up text-message costs. {r.codesToday} sent in the last 24 hours. Leave empty for the default.</small>
        </label>
        <label className="field"><span>Note for the audit log (optional)</span><input className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn primary block" disabled={!dirty || busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        <div className="row wrap">
          <button className="btn secondary sm" onClick={() => openWith(r.code, "/admin/users")}>Its users</button>
          <button className="btn secondary sm" onClick={() => openWith(r.code, "/admin/jobs")}>Its jobs</button>
          <button className="btn secondary sm" onClick={() => openWith(r.code, "/admin/settings")}>Fees and matching rules{r.ownRules ? ` (${r.ownRules} its own)` : ""}</button>
        </div>
      </div>
    </div>
  );
}
