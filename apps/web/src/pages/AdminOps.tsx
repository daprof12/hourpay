import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Loading } from "../Loading";
import { Avatar } from "../Avatar";
import { BackButton } from "../Back";
import { api, ApiError, getAdminCountry, moneyIn, naira, symbolOf, when } from "../api";
import { useCountries } from "../Country";
import { useApp } from "../App";
import { useAdminCounts } from "../AdminShell";
import { fmtPhone } from "./Login";
import { StarRow } from "../Stars";
import { SkillPicker, refreshCategories, useCategories } from "../Skills";
import { refreshFees } from "../fees";
import { BeforeAfter, MediaGrid, type MediaItem } from "../Media";
import { AssessmentSheet } from "./AdminAssessment";
import { auditLink, entryLabel, HistoryList, LedgerList, PLACE_SOURCE, PlaceFilter, placeText, RowLink, SAFETY_LABEL, SHIFT_LABEL } from "./adminLinks";

const errOf = (e: unknown, d: string) => (e as ApiError).problem?.title ?? d;
const date = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });
const hrs = (m: number) => `${(m / 60).toFixed(2).replace(/\.00$/, "")} h`;

export function AdminPage({ title, sub, actions, back, children }: { title: string; sub?: string; actions?: ReactNode; back?: { to: string; label: string }; children: ReactNode }) {
  return (
    <section className="stack admin-page">
      {back && <BackButton to={back.to} label={back.label} />}
      <div className="page-head"><div><h1>{title}</h1>{sub && <p className="muted small">{sub}</p>}</div>{actions}</div>
      {children}
    </section>
  );
}

export function UserLink({ id, name, phone }: { id?: string | null; name?: string | null; phone?: string | null }) {
  const label = name ?? (phone ? fmtPhone(phone) : "Unknown");
  return id ? <Link to={`/admin/users/${id}`} className="strong">{label}</Link> : <b>{label}</b>;
}

/**
 * Confirmation sheet for any admin action that needs a written reason (kept in the audit log).
 * `extra` renders above the reason box (e.g. a minutes field).
 */
export function ReasonSheet({ title, body, cta, danger, placeholder, extra, minLen = 10, onClose, onConfirm }: {
  title: string; body?: ReactNode; cta: string; danger?: boolean; placeholder?: string; extra?: ReactNode; minLen?: number;
  onClose: () => void; onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    setErr("");
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (e) { setErr(errOf(e, "Couldn't save")); } finally { setBusy(false); }
  }
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet stack" role="dialog" aria-label={title}>
        <div className="handle" />
        <h2>{title}</h2>
        {body}
        {extra}
        <label className="field"><span>Reason (kept in the audit log)</span>
          <textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={placeholder} autoFocus />
        </label>
        {err && <p className="err" role="alert">{err}</p>}
        <div className="row">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className={`btn grow ${danger ? "danger" : "primary"}`} disabled={busy || reason.trim().length < minLen} onClick={go}>{busy ? "Saving…" : cta}</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Users
interface UserRow { id: string; name: string | null; phone: string; role: string; kycLevel: number; status: string; handle: string | null; createdAt: string; skills: number; jobsPosted: number; shiftsPaid: number; availableKobo: number; country: { code: string; name: string }; place: { state: string; city: string | null; source: string } | null }

export function AdminUsers() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const status = params.get("status") ?? "";
  const state = params.get("state") ?? "";
  const city = params.get("city") ?? "";
  const unplaced = params.get("unplaced") ?? "";
  const setParam = (pairs: Record<string, string>) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(pairs)) v ? n.set(k, v) : n.delete(k); return n; });
  const [term, setTerm] = useState(q);
  const [list, setList] = useState<UserRow[] | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setParams((p) => { const n = new URLSearchParams(p); term ? n.set("q", term) : n.delete("q"); return n; }, { replace: true }), 300);
    return () => clearTimeout(t);
  }, [term]);
  useEffect(() => {
    const s = new URLSearchParams(Object.entries({ q, status, state, city, unplaced }).filter(([, v]) => v));
    setList(null);
    api<UserRow[]>("GET", `/v1/admin/users?${s}`).then(setList);
  }, [q, status, state, city, unplaced]);

  return (
    <AdminPage title="Users" sub={state ? `Everyone in ${city ? `${city}, ` : ""}${state}: workers, hirers and staff.` : "Everyone on Hourpay: workers, hirers and staff."}>
      <div className="row wrap">
        <input className="input grow" type="search" placeholder="Search by name, phone or profile link" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Search users" />
        <div className="seg nocap" role="group" aria-label="Status">
          {[["", "All"], ["active", "Active"], ["suspended", "Suspended"]].map(([v, l]) => (
            <button key={v} aria-pressed={status === v} onClick={() => setParam({ status: v })}>{l}</button>
          ))}
        </div>
        <PlaceFilter state={state} city={city} onChange={(st, c) => setParam({ state: st, city: c, unplaced: "" })} />
      </div>
      {unplaced && <p className="banner info small">Showing people we can't place yet: no location, skill, on-site job or chosen area. <button className="link-btn" onClick={() => setParam({ unplaced: "" })}>Show everyone</button></p>}
      {list === null ? <Loading as="list" /> : list.length === 0 ? <p className="muted">No users match.</p> : (
        <div className="table-wrap card flush">
          <table className="admin-table">
            <thead><tr><th>User</th><th>ID</th><th>Location</th><th className="num">Skills</th><th className="num">Jobs posted</th><th className="num">Shifts paid</th><th className="num">Wallet</th><th>Joined</th></tr></thead>
            <tbody>
              {list.map((u) => (
                <tr key={u.id} className={u.status === "suspended" ? "retired" : ""}>
                  <td>
                    <UserLink id={u.id} name={u.name ?? "(no name yet)"} />
                    {u.role === "admin" && <span className="admin-tag sm">Staff</span>}
                    {u.status === "suspended" && <span className="stamp danger sm-stamp">Suspended</span>}
                    <div className="small muted mono">{fmtPhone(u.phone)}</div>
                  </td>
                  <td>{u.kycLevel >= 1 ? <span className="stamp verified sm-stamp">Verified</span> : <span className="small muted">Phone only</span>}</td>
                  <td className="small">{u.place ? placeText(u.place) : u.country.code === "NG" ? <span className="muted">Unknown</span> : null}<div className="muted">{u.country.name}</div></td>
                  <td className="num mono">{u.skills}</td>
                  <td className="num mono">{u.jobsPosted}</td>
                  <td className="num mono">{u.shiftsPaid}</td>
                  <td className="num mono">{naira(u.availableKobo, { country: u.country.code })}</td>
                  <td className="small muted">{date(u.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AdminPage>
  );
}

export function AdminUserDetail() {
  const { id } = useParams();
  const { me, toast } = useApp();
  const { refresh } = useAdminCounts();
  const [u, setU] = useState<any>(null);
  const naira = moneyIn(u?.country.code);
  const [err, setErr] = useState("");
  const [sheet, setSheet] = useState<null | "suspend" | "reinstate" | "make-admin" | "remove-admin" | "remove-photo">(null);
  const [reviews, setReviews] = useState<any[]>([]);
  const [moderate, setModerate] = useState<any>(null);
  const [wallet, setWallet] = useState<any[] | null>(null);
  const load = () => {
    api("GET", `/v1/admin/users/${id}`).then(setU).catch((e) => setErr(errOf(e, "Not found")));
    api("GET", `/v1/admin/users/${id}/reviews`).then(setReviews).catch(() => {});
    api<any[]>("GET", `/v1/admin/users/${id}/ledger`).then(setWallet).catch(() => setWallet([]));
  };
  useEffect(() => { load(); }, [id]);
  if (err) return <AdminPage title="User"><p className="err">{err}</p></AdminPage>;
  if (!u) return <Loading as="detail" />;
  const self = me?.id === u.id;

  return (
    <AdminPage
      back={{ to: "/admin/users", label: "Users" }}
      title={u.name ?? "(no name yet)"}
      sub={`${fmtPhone(u.phone)} · joined ${date(u.createdAt)}`}
    >
      <div className="row wrap admin-user-head">
        <Avatar name={u.name} url={u.avatarUrl} size="lg" />
        {u.status === "suspended" ? <span className="stamp danger">Suspended</span> : <span className="stamp approved">Active</span>}
        {u.kycLevel >= 1 ? <span className="stamp verified">{u.kycLevel >= 3 ? "Verified+" : `Level ${u.kycLevel}`}{u.ninLast4 ? ` · NIN ••${u.ninLast4}` : ""}</span> : <span className="stamp pending">Phone only</span>}
        {u.role === "admin" && <span className="stamp">Staff{u.protectedAdmin ? " · founding" : ""}</span>}
        {u.handle && u.profilePublic && <a className="small" href={`/p/${u.handle}`} target="_blank" rel="noopener noreferrer">Public profile ↗</a>}
      </div>
      {u.status === "suspended" && <p className="banner danger small">Suspended {u.suspendedAt && when(u.suspendedAt)}: {u.suspendedReason}</p>}

      <div className="admin-cols">
        <div className="stack">
          <div className="card stack">
            <h2>Account</h2>
            <dl className="kv">
              <dt>Location</dt><dd>{u.place
                ? <><Link to={`/admin/users?state=${encodeURIComponent(u.place.state)}${u.place.city ? `&city=${encodeURIComponent(u.place.city)}` : ""}`}>{placeText(u.place)}</Link> <span className="small muted">· {PLACE_SOURCE[u.place.source] ?? u.place.source}</span></>
                : <span className="muted">Unknown: no location, skill, on-site job or chosen area yet</span>}</dd>
              <dt>Wallet</dt><dd className="mono">{naira(u.availableKobo)}</dd>
              <dt>Owes Hourpay</dt><dd>{u.commission.owedKobo > 0
                ? <><b className={`mono ${u.commission.blocked ? "danger-text" : ""}`}>{naira(u.commission.owedKobo)}</b>{u.commission.dueBy && <span className="small muted"> · due {date(u.commission.dueBy)}</span>}{u.commission.blocked && <span className="small danger-text"> · {u.commission.reason === "overdue" ? "overdue, " : "over the limit, "}can't take cash/transfer jobs</span>}</>
                : <span className="muted">Nothing</span>}{" "}<span className="small muted">· {u.commission.acceptsCash ? "takes" : "doesn't take"} cash/transfer jobs</span></dd>
              {u.cashRecord.of > 0 && <><dt>Pays workers</dt><dd>On time {u.cashRecord.paid} of {u.cashRecord.of} cash/transfer days{u.cashRecord.unpaid > 0 && <span className="danger-text"> · {u.cashRecord.unpaid} confirmed unpaid{u.cashRecord.blocked ? ", wallet-only now" : ""}</span>}</dd></>}
              <dt>Skills</dt><dd>{u.skills.length ? u.skills.map((s: any) => <span key={s.category} className="chip">{s.name} · {naira(s.rateKobo, { perHour: true })}{s.vettedUntil ? " · Vetted" : ""}</span>) : <span className="muted">None</span>}</dd>
              <dt>Businesses</dt><dd>{u.businesses.length ? u.businesses.map((b: any) => <Link key={b.id} to="/admin/businesses" className="chip">{b.name} · {b.status}</Link>) : <span className="muted">None</span>}</dd>
            </dl>
            {!self && (
              <div className="row wrap">
                {u.status === "suspended"
                  ? <button className="btn primary sm" onClick={() => setSheet("reinstate")}>Reinstate account</button>
                  : !u.protectedAdmin && <button className="btn danger sm" onClick={() => setSheet("suspend")}>Suspend account</button>}
                {u.role === "admin"
                  ? !u.protectedAdmin && <button className="btn ghost sm" onClick={() => setSheet("remove-admin")}>Remove staff access</button>
                  : u.kycLevel >= 1 && u.status === "active" && <button className="btn ghost sm" onClick={() => setSheet("make-admin")}>Make staff (admin)</button>}
                {u.avatarUrl && <button className="btn ghost sm" onClick={() => setSheet("remove-photo")}>Remove photo</button>}
              </div>
            )}
            {self && <p className="muted small">This is you. Another admin has to change your account.</p>}
          </div>

          <div className="card stack">
            <h2>Work as a worker <span className="muted small">(last 20 shifts)</span></h2>
            {u.shifts.length === 0 ? <p className="muted small">No shifts.</p> : (
              <ul className="ledger">
                {u.shifts.map((s: any) => (
                  <RowLink key={s.id} to={`/admin/shifts/${s.id}`}><div><b>{s.title}</b><span className="small muted">Day {s.day} · {when(s.scheduledStart)}{s.minutes != null ? ` · ${hrs(s.minutes)}` : ""}</span></div>
                    {s.status === "disputed" ? <span className="stamp danger">Disputed</span> : <span className="small">{SHIFT_LABEL[s.status] ?? s.status}</span>}</RowLink>
                ))}
              </ul>
            )}
          </div>

          <div className="card stack">
            <h2>Jobs posted <span className="muted small">(last 20)</span></h2>
            {u.jobs.length === 0 ? <p className="muted small">None.</p> : (
              <ul className="ledger">
                {u.jobs.map((j: any) => <RowLink key={j.id} to={`/admin/jobs/${j.id}`}><div><b>{j.title}</b><span className="small muted">{j.area} · {naira(j.rateKobo, { perHour: true })} · {j.filled}/{j.headcount} filled · {date(j.createdAt)}</span></div><span className="small">{j.status}</span></RowLink>)}
              </ul>
            )}
          </div>
        </div>

        <div className="stack">
          <div className="card stack">
            <h2>Safety & support</h2>
            {u.safety.length + u.tickets.length === 0 && <p className="muted small">Nothing recorded.</p>}
            <ul className="ledger">
              {u.safety.map((s: any) => <RowLink key={s.id} to={`/admin/safety/${s.id}`}><div><b>{SAFETY_LABEL[s.kind] ?? s.kind}</b><span className="small muted">{when(s.createdAt)}{s.note ? ` · ${s.note}` : ""}</span></div><span className="small">{s.status}</span></RowLink>)}
              {u.tickets.map((t: any) => <RowLink key={t.id} to={`/admin/support?ticket=${t.id}`}><div><b className="mono">{t.ref}</b><span className="small muted">WhatsApp ticket · {when(t.updated_at)}</span></div><span className="small">{t.status}</span></RowLink>)}
            </ul>
          </div>
          <div className="card stack">
            <h2>Payouts</h2>
            {u.withdrawals.length === 0 ? <p className="muted small">No withdrawals.</p> : (
              <ul className="ledger">{u.withdrawals.map((w: any) => <RowLink key={w.id} to={`/admin/payouts/${w.id}`}><div><b className="mono">{naira(w.amountKobo)}</b><span className="small muted">{w.bank} · {when(w.createdAt)}</span></div><span className="small">{w.status}</span></RowLink>)}</ul>
            )}
          </div>
          <div className="card stack">
            <h2>Wallet history <span className="muted small">(last 30)</span></h2>
            {wallet === null ? <Loading as="lines" /> : <LedgerList entries={wallet} country={u.country.code} signed empty="No money in or out yet." />}
          </div>
          <div className="card stack">
            <h2>Ratings & reviews</h2>
            {reviews.length === 0 ? <p className="muted small">None yet.</p> : (
              <ul className="ledger">
                {reviews.map((r) => (
                  <li key={r.id} className={r.hidden ? "retired" : ""}>
                    <div>
                      <span className="small"><StarRow rating={r.rating} /> {r.received ? <>from <UserLink {...r.reviewer} /></> : "given"} · {r.direction === "hirer_to_worker" ? "as worker" : "as hirer"}{r.received ? "" : " (by this user)"}</span>
                      {r.comment && <span className="small">"{r.comment}"</span>}
                      <span className="small muted">{r.jobId ? <Link to={`/admin/jobs/${r.jobId}`}>{r.job}</Link> : r.job} · {date(r.createdAt)}{r.hidden ? ` · hidden: ${r.hiddenReason}` : ""}</span>
                    </div>
                    <button className="linklike small" onClick={() => setModerate(r)}>{r.hidden ? "Restore" : "Hide"}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="card stack">
            <h2>History</h2>
            <HistoryList items={u.history} empty="No recorded actions." />
          </div>
        </div>
      </div>

      {moderate && (
        <ReasonSheet title={moderate.hidden ? "Restore this review?" : "Hide this review?"} danger={!moderate.hidden} cta={moderate.hidden ? "Restore" : "Hide review"}
          placeholder={moderate.hidden ? "e.g. Appeal reviewed; the review is fair" : "e.g. Insulting language / about something other than the work"}
          body={<p className="small">{moderate.hidden ? "It will count towards the rating and show on the profile again." : "It stops counting towards the rating and disappears from the public profile. It's kept for the record. Only hide reviews that are abusive, false or not about the work, never because they're negative."}</p>}
          onClose={() => setModerate(null)}
          onConfirm={async (reason) => { await api("POST", `/v1/admin/reviews/${moderate.id}`, { hidden: !moderate.hidden, reason }); toast(moderate.hidden ? "Review restored" : "Review hidden"); load(); }} />
      )}
      {sheet === "suspend" && (
        <ReasonSheet title={`Suspend ${u.name ?? "this user"}?`} danger cta="Suspend now" placeholder="e.g. Fake NIN reported by two hirers; confirmed with NIMC"
          body={<p className="small">They're signed out at once and can't log in. Their live jobs are hidden from workers. They get an SMS with the support WhatsApp number so they can appeal.</p>}
          onClose={() => setSheet(null)}
          onConfirm={async (reason) => { await api("POST", `/v1/admin/users/${u.id}/status`, { action: "suspend", reason }); toast("Account suspended"); load(); refresh(); }} />
      )}
      {sheet === "reinstate" && (
        <ReasonSheet title={`Reinstate ${u.name ?? "this user"}?`} cta="Reinstate" placeholder="e.g. Appeal reviewed; ID re-checked and genuine"
          onClose={() => setSheet(null)}
          onConfirm={async (reason) => { await api("POST", `/v1/admin/users/${u.id}/status`, { action: "reinstate", reason }); toast("Account active again"); load(); refresh(); }} />
      )}
      {sheet === "make-admin" && (
        <ReasonSheet title="Give staff access?" cta="Make admin" placeholder="e.g. New support agent, Lagos office"
          body={<p className="small">They'll be able to see personal data, move money through dispute decisions and suspend accounts. Only do this for Hourpay employees.</p>}
          onClose={() => setSheet(null)}
          onConfirm={async (reason) => { await api("POST", `/v1/admin/users/${u.id}/role`, { role: "admin", reason }); toast("Staff access given"); load(); }} />
      )}
      {sheet === "remove-photo" && (
        <ReasonSheet title="Remove this profile photo?" danger cta="Remove photo" placeholder="e.g. Not a photo of the person; shows a phone number"
          body={<div className="row"><Avatar name={u.name} url={u.avatarUrl} size="xl" /><p className="small">For photos that are offensive, aren't of the person, or show contact details. They get an SMS and can add another.</p></div>}
          onClose={() => setSheet(null)}
          onConfirm={async (reason) => { await api("POST", `/v1/admin/users/${u.id}/avatar/remove`, { reason }); toast("Photo removed"); load(); }} />
      )}
      {sheet === "remove-admin" && (
        <ReasonSheet title="Remove staff access?" danger cta="Remove access" placeholder="e.g. Left the company"
          onClose={() => setSheet(null)}
          onConfirm={async (reason) => { await api("POST", `/v1/admin/users/${u.id}/role`, { role: "user", reason }); toast("Staff access removed"); load(); }} />
      )}
    </AdminPage>
  );
}

// ------------------------------------------------------------------ Jobs
const JOB_STATUS: [string, string][] = [["live", "Live"], ["draft", "Not funded"], ["filled", "Filled"], ["completed", "Completed"], ["cancelled", "Removed / cancelled"], ["", "All"]];

export function AdminJobs() {
  const { toast } = useApp();
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState(params.get("status") ?? "live");
  const [q, setQ] = useState("");
  const state = params.get("state") ?? "";
  const city = params.get("city") ?? "";
  const mode = params.get("mode") ?? "";
  const category = params.get("category") ?? "";
  const setParam = (pairs: Record<string, string>) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(pairs)) v ? n.set(k, v) : n.delete(k); return n; }, { replace: true });
  const [list, setList] = useState<any[] | null>(null);
  const [remove, setRemove] = useState<any>(null);
  const load = () => {
    const s = new URLSearchParams(Object.entries({ status, q: q.trim().length >= 2 ? q.trim() : "", state, city, mode, category }).filter(([, v]) => v));
    api("GET", `/v1/admin/jobs?${s}`).then(setList);
  };
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [status, q, state, city, mode, category]);

  return (
    <AdminPage title="Jobs" sub="Every posted job. Take down anything unsafe, fake or against the rules.">
      <div className="row wrap">
        <input className="input grow" type="search" placeholder="Search title, hirer or area" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search jobs" />
        <select className="input auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          {JOB_STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select className="input auto" value={mode} onChange={(e) => setParam({ mode: e.target.value, ...(e.target.value === "remote" ? { state: "", city: "" } : {}) })} aria-label="On-site or remote">
          <option value="">On-site and remote</option><option value="onsite">On-site only</option><option value="remote">Remote only</option>
        </select>
        {mode !== "remote" && <PlaceFilter state={state} city={city} onChange={(st, c) => setParam({ state: st, city: c })} />}
      </div>
      {category && <p className="small">Skill: <b>{category}</b> <button className="link-btn" onClick={() => setParam({ category: "" })}>Clear</button></p>}
      {list === null ? <Loading as="list" /> : list.length === 0 ? <p className="muted">No jobs.</p> : (
        <div className="stack">
          {list.map((j) => (
            <div key={j.id} className="card stack">
              <div className="row-between">
                <div><Link to={`/admin/jobs/${j.id}`} className="strong">{j.title}</Link><div className="small muted">{j.categoryName}{j.custom ? " (custom)" : ""} · {j.place}{j.country.code !== "NG" ? `, ${j.country.name}` : ""} · {moneyIn(j.country.code)(j.rateKobo, { perHour: true })} × {j.hoursPerDay} h × {j.days} day{j.days > 1 ? "s" : ""}</div></div>
                <span className={`stamp ${j.status === "live" ? "approved" : j.status === "cancelled" ? "danger" : "pending"}`}>{j.status}</span>
              </div>
              <div className="small">
                Hirer <UserLink id={j.hirer.id} name={j.hirer.name} phone={j.hirer.phone} /> {j.hirer.status === "suspended" && <span className="danger-text">(suspended)</span>}
                {" · "}{j.filled}/{j.headcount} filled · {j.pendingOffers} offer{j.pendingOffers === 1 ? "" : "s"} waiting {j.directHire ? <> · <span className="stamp vetted">Direct hire</span></> : null} · {j.paymentMethod && j.paymentMethod !== "wallet" ? <span className="stamp cash">{j.paymentMethod === "cash" ? "Cash" : "Transfer"} · no escrow</span> : <>escrow <span className="mono">{moneyIn(j.country.code)(j.escrowKobo)}</span></>} · posted {date(j.createdAt)}
              </div>
              {j.removedReason && <p className="small muted">Removed: {j.removedReason}</p>}
              <div className="row wrap"><Link className="btn secondary sm" to={`/admin/jobs/${j.id}`}>Open job</Link>{["live", "draft"].includes(j.status) && <button className="btn ghost sm danger-text" onClick={() => setRemove(j)}>Take down</button>}</div>
            </div>
          ))}
        </div>
      )}
      {remove && (
        <ReasonSheet title={`Take down "${remove.title}"?`} danger cta="Take down and refund" placeholder="e.g. Asks workers to pay a registration fee (scam)"
          body={<p className="small">The job disappears from the feed and waiting offers expire. {remove.escrowKobo > 0 ? <><b className="mono">{naira(remove.escrowKobo)}</b> of unfilled escrow goes back to the hirer's wallet. </> : ""}Workers already confirmed keep their shifts: handle those in Disputes. The hirer gets an SMS.</p>}
          onClose={() => setRemove(null)}
          onConfirm={async (reason) => { const r = await api<{ refundedKobo: number }>("POST", `/v1/admin/jobs/${remove.id}/remove`, { reason }); toast(`Job removed${r.refundedKobo ? `, ${naira(r.refundedKobo)} refunded` : ""}`); load(); }} />
      )}
    </AdminPage>
  );
}

// ------------------------------------------------------------------ Disputes
/**
 * Skills hirers asked for that aren't on the list, grouped by wording. Staff map them to a listed skill (so workers with
 * that skill see the jobs) or add the skill to the list first. Repeated requests are the signal to add it.
 */
export function AdminCustomRequests() {
  const { toast } = useApp();
  const { refresh } = useAdminCounts();
  const cats = useCategories();
  const [list, setList] = useState<any[] | null>(null);
  const [groups, setGroups] = useState<string[]>([]);
  const [target, setTarget] = useState<Record<string, string>>({});
  const [add, setAdd] = useState<null | { skill: string; name: string; group: string; floor: string }>(null);
  const [err, setErr] = useState("");
  const load = () => api<any[]>("GET", "/v1/admin/custom-requests").then(setList);
  useEffect(() => { load(); api<{ groups: string[] }>("GET", "/v1/admin/categories").then((r) => setGroups(r.groups)); }, []);

  async function map(skill: string, category: string) {
    const r = await api<{ moved: number; name: string }>("POST", "/v1/admin/custom-requests/map", { skill, category });
    toast(`${r.moved} job${r.moved === 1 ? "" : "s"} moved to ${r.name}`);
    load(); refresh();
  }
  async function create() {
    setErr("");
    try {
      const c = await api<{ slug: string }>("POST", "/v1/admin/categories", {
        name: add!.name.trim(), group: add!.group, rateFloorKobo: Math.round(Number(add!.floor) * 100), highSafety: false,
        assessmentMode: "both", assessmentFeeKobo: 5000_00, passMark: 70, active: true,
      });
      refreshCategories();
      await map(add!.skill, c.slug);
      setAdd(null);
    } catch (e) { setErr(errOf(e, "Couldn't add the skill")); }
  }

  return (
    <AdminPage title="Custom requests" sub="Skills hirers asked for that aren't on the list. They go to every nearby worker. When a skill keeps coming up, add it so workers can list it, get matched and get vetted.">
      {list === null ? <Loading as="list" /> : list.length === 0 ? <p className="muted">No custom requests waiting.</p> : (
        <div className="stack">
          {list.map((r) => (
            <div key={r.key} className="card stack">
              <div className="row-between">
                <div><b>{r.skill}</b><div className="small muted">{r.places.join(", ") || "–"} · last asked {date(r.latest)}</div></div>
                <span className="stamp pending">{r.jobs} job{r.jobs === 1 ? "" : "s"}</span>
              </div>
              <div className="small">{r.live} live · {r.hirers} hirer{r.hirers === 1 ? "" : "s"} · {r.offers} offer{r.offers === 1 ? "" : "s"} from workers · avg <span className="mono">{r.avgRateKobo === null ? "–" : naira(r.avgRateKobo)}</span>/h, top <span className="mono">{r.topRateKobo === null ? "–" : naira(r.topRateKobo)}</span>/h</div>
              <div className="row wrap">
                <div className="grow"><SkillPicker options={cats.map((c) => ({ slug: c.slug, name: c.name, group: c.group }))} value={target[r.key] ?? ""} onChange={(s) => setTarget((t) => ({ ...t, [r.key]: s }))} allLabel="Map to a listed skill…" /></div>
                <button className="btn secondary sm" disabled={!target[r.key]} onClick={() => map(r.skill, target[r.key]).catch((e) => toast(errOf(e, "Couldn't move")))}>Move jobs</button>
                <button className="btn primary sm" onClick={() => { setErr(""); setAdd({ skill: r.skill, name: r.skill, group: groups.includes("Construction & trades") ? "Construction & trades" : groups[0] ?? "Other", floor: "1000" }); }}>Add as new skill</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {add && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setAdd(null)}>
          <div className="sheet stack" role="dialog" aria-label="Add skill"><div className="handle" />
            <h2>Add "{add.skill}" to the skills list</h2>
            <label className="field"><span>Skill name</span><input className="input" value={add.name} maxLength={60} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></label>
            <label className="field"><span>Group</span>
              <select className="input" value={add.group} onChange={(e) => setAdd({ ...add, group: e.target.value })}>{groups.map((g) => <option key={g}>{g}</option>)}</select>
            </label>
            <label className="field"><span>Minimum hourly rate (₦)</span><input className="input mono" inputMode="numeric" value={add.floor} onChange={(e) => setAdd({ ...add, floor: e.target.value.replace(/[^\d]/g, "") })} /></label>
            <p className="muted small">Its {list?.find((r) => r.skill === add.skill)?.jobs ?? ""} waiting job(s) move to the new skill. Workers can then add it to their profile. Set its skills test, fee and safety flag on the Skills page.</p>
            {err && <p className="err" role="alert">{err}</p>}
            <div className="row"><button className="btn ghost" onClick={() => setAdd(null)}>Cancel</button><button className="btn primary grow" disabled={add.name.trim().length < 2 || Number(add.floor) < 100} onClick={create}>Add skill and move jobs</button></div>
          </div>
        </div>
      )}
    </AdminPage>
  );
}

const OUTCOME: Record<string, string> = { pay_full: "Paid in full", pay_partial: "Part-paid", refund: "Refunded to hirer", cash_paid: "Worker was paid", cash_unpaid: "Hirer didn't pay" };
type Outcome = "pay_full" | "pay_partial" | "refund" | "cash_paid" | "cash_unpaid";

/**
 * Everything that shows how the work went, in order: what the job asked for, how it was before, how the worker left it,
 * and each side's evidence of the problem. Files can't be removed once a dispute is raised.
 */
function DisputeEvidence({ e }: { e: { job: MediaItem[]; description: string; proofRequired: boolean; before: MediaItem[]; after: MediaItem[]; issue: MediaItem[]; workLog: string | null; workLinks: string[] } }) {
  const none = !e.job.length && !e.before.length && !e.after.length && !e.issue.length && !e.workLog;
  const side = (r: string) => e.issue.filter((m) => m.by.role === r);
  return (
    <details className="evidence" open={!none}>
      <summary><b>Evidence</b> <span className="muted small">{none ? "· no photos or videos" : `· ${e.job.length} from the job · ${e.before.length} before · ${e.after.length} after · ${e.issue.length} on the issue`}</span></summary>
      <div className="stack">
        <div className="stack-sm">
          <span className="lbl">What the job asked for</span>
          <p className="small prewrap clamp">{e.description}</p>
          <MediaGrid items={e.job} showWho />
          {e.proofRequired && <p className="small muted">The hirer asked for after photos before clock-out.{!e.after.length ? " None were added." : ""}</p>}
        </div>
        <BeforeAfter before={e.before} after={e.after} showWho />
        {e.issue.length > 0 && (
          <div className="before-after">
            <div><b className="small">The hirer's evidence</b><MediaGrid items={side("hirer")} showWho empty="None" /></div>
            <div><b className="small">The worker's evidence</b><MediaGrid items={side("worker")} showWho empty="None" /></div>
          </div>
        )}
        {e.workLog && (
          <div className="worklog small"><b>Work log (remote)</b>{"\n"}{e.workLog}
            {e.workLinks.map((l) => <span key={l}>{"\n"}<a href={l} target="_blank" rel="noopener noreferrer nofollow">{l}</a></span>)}</div>
        )}
      </div>
    </details>
  );
}

export function AdminDisputes() {
  const { toast } = useApp();
  const { refresh } = useAdminCounts();
  const [tab, setTab] = useState<"open" | "decided">("open");
  const [list, setList] = useState<any[] | null>(null);
  const [decide, setDecide] = useState<{ d: any; outcome: Outcome } | null>(null);
  const [minutes, setMinutes] = useState("");
  const load = () => api("GET", `/v1/admin/disputes?status=${tab}`).then(setList);
  useEffect(() => { setList(null); load(); }, [tab]);

  const open = (d: any, outcome: Outcome) => { setMinutes(String(Math.round(d.billableMinutes / 2 / 15) * 15 || 60)); setDecide({ d, outcome }); };
  const partialKobo = (d: any, m: number) => Math.round(((d.rateKobo * m) / 60) * (1 - (d.workerFeeBps ?? 500) / 10_000));

  return (
    <AdminPage title="Disputes" sub="Shifts where the worker or hirer disagreed. Payment is frozen until you decide. Promise: a call to both sides within 4 hours.">
      <div className="seg nocap" role="group" aria-label="Show">
        <button aria-pressed={tab === "open"} onClick={() => setTab("open")}>Waiting for a decision</button>
        <button aria-pressed={tab === "decided"} onClick={() => setTab("decided")}>Decided</button>
      </div>
      {list === null ? <Loading as="cards" /> : list.length === 0 ? <div className="empty"><h3>{tab === "open" ? "No open disputes" : "No decisions yet"}</h3></div> : list.map((d) => (
        <div key={d.shiftId} className="card stack">
          <div className="row-between">
            <div><Link to={`/admin/shifts/${d.shiftId}`} className="strong">{d.title}</Link> <span className="muted small">· day {d.day} · {d.area}</span></div>
            {d.decision ? <span className="stamp approved">{OUTCOME[d.decision.outcome]}</span> : <span className="stamp danger">On hold</span>}
          </div>
          <div className="grid2 small">
            <div><span className="lbl">Worker</span><UserLink {...d.worker} /> <a className="mono muted" href={`tel:${d.worker.phone}`}>{fmtPhone(d.worker.phone)}</a></div>
            <div><span className="lbl">Hirer</span><UserLink {...d.hirer} /> <a className="mono muted" href={`tel:${d.hirer.phone}`}>{fmtPhone(d.hirer.phone)}</a></div>
          </div>
          {d.reason && <p className="quote small">"{d.reason}" <span className="muted">· raised by the {d.raisedBy ?? "user"}{d.raisedAt ? `, ${when(d.raisedAt)}` : ""}</span></p>}
          {d.evidence && <DisputeEvidence e={d.evidence} />}
          <dl className="kv">
            <dt>Clocked</dt><dd>{d.clockInAt ? when(d.clockInAt) : "–"} → {d.clockOutAt ? when(d.clockOutAt) : "–"} ({d.clockInProof === "qr" ? "hirer's QR" : "face check"})</dd>
            <dt>Billable</dt><dd className="mono">{hrs(d.billableMinutes)} of {hrs(d.maxMinutes)} agreed · {moneyIn(d.country)(d.rateKobo, { perHour: true })}</dd>
            {d.paymentMethod && d.paymentMethod !== "wallet"
              ? <><dt>Paid by</dt><dd>{d.paymentMethod === "cash" ? "Cash" : "Bank transfer"}, outside Hourpay (no escrow){d.notPaid ? <b className="danger-text"> · worker says they weren't paid</b> : ""}</dd></>
              : <><dt>At stake</dt><dd className="mono">{moneyIn(d.country)(d.amounts.workerNet)} to the worker ({moneyIn(d.country)(d.amounts.releaseTotal)} from escrow)</dd></>}
            {d.decision && <><dt>Decision</dt><dd>{hrs(d.decision.minutes)} paid · {d.decision.by} · {when(d.decision.at)}<br /><span className="muted">"{d.decision.note}"</span></dd></>}
          </dl>
          {!d.decision && d.notPaid && (
            <div className="row wrap">
              <button className="btn primary sm" onClick={() => open(d, "cash_paid")}>The worker was paid</button>
              <button className="btn ghost sm danger-text" onClick={() => open(d, "cash_unpaid")}>The hirer didn't pay</button>
            </div>
          )}
          {!d.decision && !d.notPaid && (
            <div className="row wrap">
              <button className="btn primary sm" disabled={d.billableMinutes <= 0} onClick={() => open(d, "pay_full")}>Pay in full</button>
              <button className="btn secondary sm" onClick={() => open(d, "pay_partial")}>Pay part</button>
              <button className="btn ghost sm danger-text" onClick={() => open(d, "refund")}>Refund hirer</button>
            </div>
          )}
        </div>
      ))}
      {decide && (
        <ReasonSheet
          title={decide.outcome === "cash_paid" ? "Close the day as paid?" : decide.outcome === "cash_unpaid" ? "Record that the hirer didn't pay?" : decide.outcome === "pay_full" ? "Pay the worker in full?" : decide.outcome === "pay_partial" ? "Pay part of the shift" : "Refund the hirer?"}
          cta={decide.outcome === "cash_paid" ? "Close as paid" : decide.outcome === "cash_unpaid" ? "Record non-payment" : decide.outcome === "refund" ? "Refund hirer" : "Release payment"} danger={decide.outcome === "refund" || decide.outcome === "cash_unpaid"}
          placeholder="What both sides said, and why you decided this way"
          body={<p className="small">{decide.outcome === "cash_paid"
            ? <>Hourpay's commission is added to what {decide.d.worker.name} owes, as for any paid day.</>
            : decide.outcome === "cash_unpaid"
              ? <>The day is voided: {decide.d.worker.name} owes no commission for it. It counts against {decide.d.hirer.name}; after two, they can only pay through the wallet. Help the worker recover the money directly.</>
            : decide.outcome === "pay_full"
            ? <>Releases <b className="mono">{moneyIn(decide.d.country)(decide.d.amounts.workerNet)}</b> to {decide.d.worker.name} for {hrs(decide.d.billableMinutes)}.</>
            : decide.outcome === "refund"
              ? <>{decide.d.worker.name} isn't paid for this shift. The money goes back to {decide.d.hirer.name} when the booking ends.</>
              : <>Pays only the time you set; the rest returns to the hirer when the booking ends.</>} Both sides get an SMS. This can't be undone.</p>}
          extra={decide.outcome === "pay_partial" ? (
            <label className="field"><span>Minutes to pay (max {decide.d.maxMinutes})</span>
              <input className="input mono" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))} />
              <small className="muted">{hrs(Number(minutes) || 0)} → about <b className="mono">{moneyIn(decide.d.country)(partialKobo(decide.d, Number(minutes) || 0))}</b> to the worker after the {(decide.d.workerFeeBps ?? 500) / 100}% fee.</small>
            </label>
          ) : undefined}
          onClose={() => setDecide(null)}
          onConfirm={async (note) => {
            await api("POST", `/v1/admin/disputes/${decide.d.shiftId}/resolve`, { outcome: decide.outcome, note, ...(decide.outcome === "pay_partial" ? { minutes: Number(minutes) } : {}) });
            toast("Decision saved. Both sides have been told");
            load();
            refresh();
          }} />
      )}
    </AdminPage>
  );
}

// ------------------------------------------------------------------ Safety
export function AdminSafety() {
  const { toast } = useApp();
  const { refresh } = useAdminCounts();
  const [status, setStatus] = useState("active");
  const [list, setList] = useState<any[] | null>(null);
  const [resolve, setResolve] = useState<any>(null);
  const load = () => api("GET", `/v1/admin/safety-events?status=${status}`).then(setList);
  useEffect(() => { load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, [status]);
  const ack = async (id: string) => { await api("POST", `/v1/admin/safety-events/${id}`, { status: "acknowledged" }); toast("Marked as being handled"); load(); refresh(); };
  const urgent = (k: string) => ["sos", "whatsapp_sos", "handshake_mismatch", "checkin_missed"].includes(k);

  return (
    <AdminPage title="Safety alerts" sub="SOS presses, safety words on WhatsApp, wrong person at the door, and people who left a job early. Call the person first.">
      <div className="seg nocap" role="group" aria-label="Show">
        {[["active", "Needs action"], ["acknowledged", "Being handled"], ["resolved", "Resolved"]].map(([v, l]) => <button key={v} aria-pressed={status === v} onClick={() => setStatus(v)}>{l}</button>)}
      </div>
      {list === null ? <Loading as="cards" /> : list.length === 0 ? <div className="empty"><h3>All clear</h3><p className="muted small">Nothing here.</p></div> : list.map((e) => (
        <div key={e.id} className={`card stack ${urgent(e.kind) && e.status === "open" ? "alert-card" : ""}`}>
          <div className="row-between">
            <div><Link to={`/admin/safety/${e.id}`} className="strong">{SAFETY_LABEL[e.kind] ?? e.kind}</Link><div className="small muted">{when(e.createdAt)}</div></div>
            <span className={`stamp ${e.status === "resolved" ? "approved" : e.status === "open" ? "danger" : "pending"}`}>{e.status === "open" ? "New" : e.status}</span>
          </div>
          {e.user && <p className="small">From <UserLink {...e.user} /> · <a className="mono" href={`tel:${e.user.phone}`}>Call {fmtPhone(e.user.phone)}</a></p>}
          {e.job && <p className="small">At "{e.job.title}", {e.job.area}. Other party: {e.job.otherParty ?? "–"} {e.job.otherPhone && <a className="mono" href={`tel:${e.job.otherPhone}`}>{fmtPhone(e.job.otherPhone)}</a>}</p>}
          <div className="row wrap small">
            {e.lat != null && <a href={`https://maps.google.com/?q=${e.lat},${e.lng}`} target="_blank" rel="noopener noreferrer">Where it was pressed ↗</a>}
            {e.lastSeen && <a href={`https://maps.google.com/?q=${e.lastSeen.lat},${e.lastSeen.lng}`} target="_blank" rel="noopener noreferrer">Last phone location{e.lastSeen.at ? ` (${when(e.lastSeen.at)})` : ""} ↗</a>}
            {e.lastSeen && ["in_progress", "arrived"].includes(e.lastSeen.shiftStatus) && <span className="stamp pending">Shift still running · updates every minute</span>}
          </div>
          {e.note && <p className="quote small">"{e.note}"</p>}
          {e.handledBy && <p className="small muted">{e.status === "resolved" ? "Resolved" : "Picked up"} by {e.handledBy} · {when(e.handledAt)}{e.resolution ? ` · ${e.resolution}` : ""}</p>}
          {e.status !== "resolved" && (
            <div className="row wrap">
              {e.status === "open" && <button className="btn primary sm" onClick={() => ack(e.id)}>I'm handling this</button>}
              <button className="btn secondary sm" onClick={() => setResolve(e)}>Resolve</button>
              <Link className="btn ghost sm" to={`/admin/safety/${e.id}`}>Details</Link>
              {e.user && <Link className="btn ghost sm" to={`/admin/users/${e.user.id}`}>Open account</Link>}
            </div>
          )}
        </div>
      ))}
      {resolve && (
        <ReasonSheet title="Resolve safety alert" cta="Mark resolved" placeholder="Who you spoke to, what happened and what was done (e.g. police contacted, account suspended)"
          onClose={() => setResolve(null)}
          onConfirm={async (note) => { await api("POST", `/v1/admin/safety-events/${resolve.id}`, { status: "resolved", note }); toast("Resolved"); load(); refresh(); }} />
      )}
    </AdminPage>
  );
}

// ------------------------------------------------------------------ Payouts & ledger

export function AdminPayouts() {
  const { toast } = useApp();
  const { refresh } = useAdminCounts();
  const [status, setStatus] = useState("processing");
  const [list, setList] = useState<any[] | null>(null);
  const [fin, setFin] = useState<any>(null);
  const [act, setAct] = useState<{ w: any; action: "settle" | "fail" } | null>(null);
  const load = () => {
    api("GET", `/v1/admin/withdrawals${status ? `?status=${status}` : ""}`).then(setList);
    api("GET", "/v1/admin/finance").then(setFin);
  };
  useEffect(() => { load(); }, [status]);
  const b = fin?.balances;

  return (
    <AdminPage title="Payouts & ledger" sub="Withdrawals to banks and mobile money, money held in escrow, revenue, and the ledger health check.">
      {fin && (
        <>
          {fin.ledgerHealthy
            ? <p className="banner ok small"><b>Ledger balanced.</b> Every account's balance matches the sum of its entries.</p>
            : <p className="banner danger small"><b>{fin.mismatches.length} account(s) don't match their entries.</b> Stop payouts and escalate to engineering.</p>}
          <p className="small muted">Totals in {fin.currency}. Money in different currencies is never added together.{fin.others.map((o: any) => ` Also held in ${o.currency}: ${o.country === "GH" || o.country === "NG" ? naira(o.userWalletsKobo, { country: o.country }) : o.userWalletsKobo / 100} in wallets.`).join("")}{fin.others.length > 0 && " Choose that country above to see its totals."}</p>
          <div className="tile-grid">
            {[["Users' wallets", b.userWallets], ["Escrow: open jobs", b.jobEscrow], ["Escrow: booked work", b.engagementEscrow], ["Escrow: tests & courses", b.assessmentEscrow + b.trainingEscrow],
              ["Payouts in transit", b.payoutsInTransit], ["Job fee revenue", b.feeRevenue], ["Assessment revenue", b.assessmentRevenue], ["Training revenue", b.trainingRevenue]].map(([l, v]) => (
              <div key={l} className="tile card"><span className="mono tile-v sm">{naira(Math.abs(v))}</span><span className="small muted">{l}</span></div>
            ))}
          </div>
        </>
      )}
      <div className="card stack">
        <div className="row-between"><h2>Withdrawals</h2>
          <select className="input auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="processing">Processing</option><option value="failed">Failed</option><option value="settled">Settled</option><option value="">All</option>
          </select>
        </div>
        {status === "processing" && <p className="muted small">In the sandbox payouts settle at once. In production a payout waits here until the bank confirms it. If one is stuck for over 24 hours, check with the payment provider, then settle it or fail it (failing returns the money to the user's wallet).</p>}
        {list?.length === 0 && <p className="muted small">None.</p>}
        <ul className="ledger">
          {list?.map((w) => (
            <li key={w.id}>
              <div>
                <Link to={`/admin/payouts/${w.id}`} className="mono strong">{naira(w.amountKobo, { country: w.country })}</Link>
                <span className="small"><UserLink {...w.user} /> → {w.bankName} {w.accountNo} ({w.accountName})</span>
                <span className="small muted">{when(w.createdAt)}{w.failureReason ? ` · ${w.failureReason}` : ""}</span>
              </div>
              {w.status === "processing" ? (
                <div className="row">
                  <button className="btn secondary sm" onClick={() => setAct({ w, action: "settle" })}>Settled</button>
                  <button className="btn ghost sm danger-text" onClick={() => setAct({ w, action: "fail" })}>Failed</button>
                </div>
              ) : <span className={`stamp ${w.status === "settled" ? "approved" : "danger"}`}>{w.status}</span>}
            </li>
          ))}
        </ul>
      </div>
      <CommissionDebts />
      {fin && (
        <div className="card stack">
          <h2>Latest money movements</h2>
          <LedgerList entries={fin.entries} />
        </div>
      )}
      {act && (
        <ReasonSheet title={act.action === "settle" ? "Mark payout as settled?" : "Mark payout as failed?"} danger={act.action === "fail"}
          cta={act.action === "settle" ? "Mark settled" : "Fail and return money"}
          placeholder={act.action === "settle" ? "e.g. Provider confirmed session ID 0000…" : "e.g. Bank returned: account dormant"}
          body={<p className="small">{naira(act.w.amountKobo, { country: act.w.country })} to {act.w.accountName}. {act.action === "fail" ? "The money goes back to their Hourpay wallet and they get an SMS." : ""}</p>}
          onClose={() => setAct(null)}
          onConfirm={async (reason) => { await api("POST", `/v1/admin/withdrawals/${act.w.id}`, { action: act.action, reason }); toast(act.action === "settle" ? "Marked settled" : "Payout failed; money returned"); load(); refresh(); }} />
      )}
    </AdminPage>
  );
}

/** Commission workers owe from cash/transfer jobs. Paid from their next wallet money; past ₦5,000 or 7 days, cash jobs pause. */
function CommissionDebts() {
  const [d, setD] = useState<any>(null);
  useEffect(() => { api("GET", "/v1/admin/commission-debts").then(setD).catch(() => {}); }, []);
  if (!d) return null;
  return (
    <div className="card stack">
      <div className="row-between"><h2>Commission owed (cash & transfer jobs)</h2><span className="mono strong">{naira(d.totalKobo)}</span></div>
      <p className="muted small">Taken automatically from the worker's next wallet money. Over {naira(d.limitKobo)} or {d.days} days old, they can't take new cash or transfer jobs.</p>
      {d.users.length === 0 ? <p className="muted small">Nobody owes anything.</p> : (
        <ul className="ledger">
          {d.users.map((u: any) => (
            <li key={u.id}>
              <div><UserLink id={u.id} name={u.name} phone={u.phone} /><span className="small muted">since {when(u.since)} · due {when(u.dueBy)}</span></div>
              <span className="row"><b className="mono">{naira(u.owedKobo, { country: u.country })}</b>{u.blocked && <span className="stamp danger">Paused</span>}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Audit log
export function AdminAudit() {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<any[] | null>(null);
  const [more, setMore] = useState(true);
  const fetchPage = async (before?: number) => {
    const s = new URLSearchParams(Object.entries({ q: q.trim(), before: before ? String(before) : "" }).filter(([, v]) => v));
    const r = await api<any[]>("GET", `/v1/admin/audit?${s}`);
    setMore(r.length === 100);
    return r;
  };
  useEffect(() => { const t = setTimeout(() => fetchPage().then(setRows), 250); return () => clearTimeout(t); }, [q]);

  return (
    <AdminPage title="Audit log" sub="Every staff action and sensitive user action, newest first. It can't be edited.">
      <input className="input" type="search" placeholder="Filter by action (e.g. vetting, user.suspend, dispute), target id or person" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter audit log" />
      {rows === null ? <Loading as="list" /> : rows.length === 0 ? <p className="muted">Nothing matches.</p> : (
        <div className="table-wrap card flush">
          <table className="admin-table">
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="small nowrap">{when(r.at)}</td>
                  <td className="small">{r.actorId ? <UserLink id={r.actorId} name={r.actor} /> : "System"}{r.byStaff && <span className="admin-tag sm">Staff</span>}</td>
                  <td className="mono small">{r.action}</td>
                  <td className="mono small clip-sm">{(() => { const to = auditLink(r.action, r.target); return to ? <Link to={to}>{r.target}</Link> : r.target; })()}</td>
                  <td className="small">{r.detail ? (r.detail.reason ?? r.detail.note ?? JSON.stringify(r.detail)) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows && more && rows.length > 0 && <button className="btn ghost" onClick={async () => { const r = await fetchPage(rows[rows.length - 1].id); setRows([...rows, ...r]); }}>Load older</button>}
    </AdminPage>
  );
}

// ------------------------------------------------------------------ Settings
type SettingKind = "phone" | "pct" | "naira" | "number";
interface SettingSpec { key: string; label: string; kind: SettingKind; unit?: string; step?: string; hint?: string; show?: (v: any, all: Record<string, any>) => ReactNode }
interface SettingsEdit { values: Record<string, any>; defaults: Record<string, any>; changed: Record<string, { by: string; at: string }> }

const showSetting = (f: SettingSpec, v: any, all: Record<string, any>): ReactNode => {
  if (f.show) return f.show(v, all);
  if (f.kind === "phone") return fmtPhone(`+${v}`);
  if (f.kind === "pct") return `${v}%`;
  if (f.kind === "naira") return naira(Number(v) * 100);
  return f.unit ? `${v} ${f.unit}` : String(v);
};
const toInput = (f: SettingSpec, v: any) => (f.kind === "phone" ? `+${v}` : String(v));
const fromInput = (f: SettingSpec, s: string) => (f.kind === "phone" ? s : s.trim() === "" ? NaN : Number(s.replace(/,/g, "")));

/** One section of settings: shows the values; Edit opens a form for just this section. */
function SettingsCard({ title, fields, edit, onSaved, note, children }: {
  title: string; fields: SettingSpec[]; edit: SettingsEdit; onSaved: () => Promise<void>; note?: ReactNode; children?: ReactNode;
}) {
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const open = () => { setForm(Object.fromEntries(fields.map((f) => [f.key, toInput(f, edit.values[f.key])]))); setWhy(""); setErr(""); setSaved(false); };
  const changes = form ? Object.fromEntries(fields.filter((f) => form[f.key] !== toInput(f, edit.values[f.key])).map((f) => [f.key, fromInput(f, form[f.key])])) : {};
  const n = Object.keys(changes).length;

  async function save(body: Record<string, unknown>) {
    setBusy(true); setErr("");
    try {
      await api("PUT", "/v1/admin/settings", { changes: body, ...(getAdminCountry() ? { country: getAdminCountry() } : {}), ...(why.trim() ? { note: why.trim() } : {}) });
      await onSaved();
      setForm(null); setSaved(true);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't save. Check your connection and try again.");
    } finally { setBusy(false); }
  }

  return (
    <div className="card stack">
      <div className="row-between settings-head">
        <h2>{title}</h2>
        {!form && <button type="button" className="btn ghost sm" onClick={open}>Edit</button>}
      </div>
      {form ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (n) save(changes); }}>
          {fields.map((f) => {
            const isDefault = edit.values[f.key] === edit.defaults[f.key];
            return (
              <label key={f.key} className="field">
                <span>{f.label}{f.unit && f.kind === "number" ? ` (${f.unit})` : f.kind === "pct" ? " (%)" : f.kind === "naira" ? ` (${symbolOf()})` : ""}</span>
                <input className="input mono" inputMode={f.kind === "phone" ? "tel" : "decimal"} value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
                {f.hint && <small className="muted">{f.hint}</small>}
                {!isDefault && (
                  <small className="muted">{getAdminCountry() ? "General rule" : "Default"} {showSetting(f, edit.defaults[f.key], edit.defaults)}.{" "}
                    <button type="button" className="link-btn" disabled={busy} onClick={() => save({ [f.key]: null })}>{getAdminCountry() ? "Use the general rule" : "Reset to default"}</button>
                  </small>
                )}
              </label>
            );
          })}
          {note}
          <label className="field"><span>Note for the audit log (optional)</span>
            <input className="input" value={why} maxLength={500} placeholder="Why this changed" onChange={(e) => setWhy(e.target.value)} />
          </label>
          {err && <p className="err" role="alert">{err}</p>}
          <div className="row wrap-row">
            <button className="btn primary sm" disabled={busy || !n}>{busy ? "Saving…" : n ? `Save ${n} change${n > 1 ? "s" : ""}` : "Save"}</button>
            <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setForm(null)}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <dl className="kv">
            {fields.map((f) => {
              const c = edit.changed[f.key];
              return (
                <Fragment key={f.key}>
                  <dt>{f.label}</dt>
                  <dd><span className="mono">{showSetting(f, edit.values[f.key], edit.values)}</span>
                    {c && <span className="small muted"> · changed by {c.by}, {when(c.at)}</span>}</dd>
                </Fragment>
              );
            })}
          </dl>
          {saved && <p className="small ok-text" role="status">Saved. It applies straight away.</p>}
        </>
      )}
      {children}
    </div>
  );
}

const SUPPORT_FIELDS: SettingSpec[] = [
  { key: "support.whatsappNumber", label: "WhatsApp number", kind: "phone", hint: "Shown under My Profile → Help, on the login screen and in SMS about suspensions, disputes and removed jobs." },
];
const FEE_FIELDS: SettingSpec[] = [
  { key: "fees.employerPct", label: "Hirer fee", kind: "pct", show: (v) => `${v}% on top of pay` },
  { key: "fees.workerPct", label: "Worker fee", kind: "pct", show: (v) => `${v}% of pay` },
  { key: "fees.trainingCommissionPct", label: "Training commission", kind: "pct" },
  { key: "fees.centreSharePct", label: "Practical test, centre's share", kind: "pct", show: (v) => `${v}% to the centre, ${Math.round((100 - v) * 100) / 100}% Hourpay` },
];
const SAFETY_FIELDS: SettingSpec[] = [
  { key: "safety.matchThreshold", label: "Face match threshold", kind: "number", hint: "0.50 to 0.99. Higher is stricter: fewer impostors, more retries." },
  { key: "safety.geofenceM", label: "Clock-in geofence", kind: "number", unit: "m", hint: "How close to the job a worker must be to clock in." },
  { key: "safety.defaultShieldNaira", label: "Transaction Shield default", kind: "naira", hint: "Withdrawals at or above this need a fresh face check." },
  { key: "safety.maxShieldNaira", label: "Transaction Shield highest", kind: "naira", hint: "Users can lower their shield but not raise it above this." },
];
const VETTING_FIELDS: SettingSpec[] = [
  { key: "vetting.validityMonths", label: "Badge lasts", kind: "number", unit: "months" },
  { key: "vetting.retakeCooldownDays", label: "Retake after fail", kind: "number", unit: "days" },
  { key: "vetting.onlineQuestions", label: "Online test questions", kind: "number", unit: "questions" },
  { key: "vetting.onlineMinutes", label: "Online test time", kind: "number", unit: "min" },
  { key: "vetting.minBankSize", label: "Smallest question bank", kind: "number", unit: "questions", hint: "Only matters when AI is off: below this many reviewed questions, the online stage is skipped and it's practical only." },
];
const MARKET_FIELDS: SettingSpec[] = [
  { key: "marketplace.offerTtlHours", label: "Offers expire after", kind: "number", unit: "h" },
  { key: "marketplace.maxCounterRounds", label: "Counter-offer rounds", kind: "number" },
  { key: "marketplace.newcomerAlertSlots", label: "Alert places kept for new workers", kind: "number" },
  { key: "marketplace.travelBufferMin", label: "Travel time between on-site bookings", kind: "number", unit: "min" },
  { key: "marketplace.firstJobBoost", label: "Ranking lift for a worker's first job (points of 100)", kind: "number" },
];

const MATCH_FIELDS: SettingSpec[] = [
  { key: "matching.distancePct", label: "Distance", kind: "pct", hint: "How much being close counts. 100 is normal, 0 ignores it, 200 counts double." },
  { key: "matching.trustPct", label: "Trust Score", kind: "pct", hint: "How much a worker's or hirer's Trust Score counts." },
  { key: "matching.vettedPct", label: "Vetted badge", kind: "pct", hint: "How much passing Hourpay's skills test counts, in job alerts and offers." },
  { key: "matching.payPct", label: "Pay", kind: "pct", hint: "How much pay at or above the worker's rate counts, and how far a counter above the posted rate drops." },
  { key: "matching.alertsPerJob", label: "Workers alerted about each new job", kind: "number" },
  { key: "matching.alertsPerHour", label: "Most job alerts a worker gets in an hour", kind: "number" },
];
const COUNTRY_SAFETY = SAFETY_FIELDS.filter((f) => f.key === "safety.geofenceM"), COUNTRY_FEES = FEE_FIELDS.slice(0, 2);


/** One country's own fees and rules. Anything it doesn't set follows the general rule. */
/** A country with its own money has its own amounts, in whole units of it (cedis). */
const AMOUNT_FIELDS: SettingSpec[] = [
  { key: "amounts.minHourly", label: "Minimum hourly pay, every skill", kind: "naira", hint: "Never set this below the legal minimum wage." },
  { key: "amounts.assessmentFee", label: "Skill test fee", kind: "naira" },
  { key: "amounts.defaultShield", label: "Withdrawals needing a face check, for new accounts", kind: "naira", hint: "At or above this amount. Each person can change their own." },
  { key: "amounts.maxShield", label: "Highest a person can set that to", kind: "naira" },
  { key: "amounts.cashDailyCap", label: "Most a cash or transfer job can pay a worker in a day", kind: "naira" },
  { key: "amounts.debtLimit", label: "Unpaid commission that pauses cash jobs", kind: "naira" },
];

function CountrySettings({ edit, load }: { edit: SettingsEdit; load: () => Promise<void> }) {
  const code = getAdminCountry(), name = useCountries()?.countries.find((c) => c.code === code)?.name ?? code;
  const own = Object.keys(edit.changed).length;
  return (
    <AdminPage title={`Rules for ${name}`} sub="These apply to jobs, workers and offers in this country. Anything not changed here follows the general rule. For vetting, support and staff, show all countries.">
      <p className="small muted">{own ? `${own} rule${own === 1 ? "" : "s"} of its own.` : "No rules of its own yet: everything follows the general settings."} <Link to="/admin/countries">Open or close sign-up and paid work →</Link></p>
      <div className="admin-cols">
        <div className="stack">
          <SettingsCard title="How jobs and workers are matched" fields={MATCH_FIELDS} edit={edit} onSaved={load} />
          <SettingsCard title="Fees" fields={COUNTRY_FEES} edit={edit} onSaved={load} note={<p className="banner warn small">New fees apply to jobs posted from now on.</p>} />
        </div>
        <div className="stack">
          {"amounts.minHourly" in edit.values && <SettingsCard title="Pay and limits" fields={AMOUNT_FIELDS} edit={edit} onSaved={load} note={<p className="banner warn small">A new minimum applies to jobs, gigs and rates saved from now on.</p>} />}
          <SettingsCard title="Marketplace" fields={MARKET_FIELDS} edit={edit} onSaved={load} />
          <SettingsCard title="Safety" fields={COUNTRY_SAFETY} edit={edit} onSaved={load} />
        </div>
      </div>
    </AdminPage>
  );
}

/** Which outside services are set up and accept their keys (set by engineering, never shown here). */
function LaunchReadiness() {
  type Check = { key: string; label: string; ok: boolean; required: boolean; help: string; problem?: string; note?: string };
  const [r, setR] = useState<{ ready: boolean; checks: Check[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(true);
  const { toast } = useApp();
  const load = (fresh = false) => {
    setBusy(true);
    return api<any>("GET", `/v1/admin/readiness${fresh ? "?fresh=1" : ""}`).then((x) => { setR(x); if (!x.ready) setOpen(true); })
      .catch(() => { if (fresh) toast("Couldn't check the services. Try again"); }).finally(() => setBusy(false));
  };
  useEffect(() => { load(); }, []);
  if (!r) return busy ? <div className="card stack"><h2>Launch readiness</h2><p className="small muted">Testing each service…</p></div> : null;
  const need = r.checks.filter((c) => c.required && !c.ok), broken = need.filter((c) => c.problem).length, missing = need.length - broken;
  const parts = [missing && `${missing} not set up`, broken && `${broken} set up but not working`].filter(Boolean).join(", ");
  return (
    <div className={`card stack ${r.ready ? "" : "alert-card"}`}>
      <div className="row-between">
        <div><h2>Launch readiness</h2><p className="small muted">{r.ready ? "Every required service is set up and working." : `Required services: ${parts}. Real users can't use those parts until they're fixed.`}</p></div>
        <div className="row wrap-row">
          <button className="btn ghost sm" disabled={busy} onClick={() => load(true)}>{busy ? "Testing…" : "Test again"}</button>
          <button className="btn ghost sm" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show all"}</button>
        </div>
      </div>
      {open && (
        <ul className="ledger">
          {r.checks.map((c) => (
            <li key={c.key}>
              <div><b>{c.label}</b>{!c.required && <span className="small muted"> (optional)</span>}
                {c.problem && <span className="small warn-text">{c.problem}</span>}
                {c.note && <span className="small warn-text">{c.note}</span>}
                <span className="small muted">{c.help}</span></div>
              <span className={`stamp ${c.ok ? "approved" : c.required ? "danger" : "pending"}`}>{c.ok ? "Ready" : c.problem ? "Not working" : "Missing"}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AdminSettings() {
  const [s, setS] = useState<any>(null);
  const load = () => api("GET", "/v1/admin/settings").then(setS).then(() => { refreshFees(); });
  useEffect(() => { load(); }, []);
  if (!s) return <Loading as="form" />;
  const edit: SettingsEdit = s.edit;
  if (getAdminCountry()) return <CountrySettings edit={edit} load={load} />;
  const wa = String(edit.values["support.whatsappNumber"]);
  return (
    <AdminPage title="Settings" sub="Changes apply straight away and are recorded in the audit log. Keys, integrations and staff are managed elsewhere.">
      <LaunchReadiness />
      <div className="admin-cols">
        <div className="stack">
          <SettingsCard title="Support on WhatsApp" fields={SUPPORT_FIELDS} edit={edit} onSaved={load}>
            <dl className="kv">
              <dt>Inbox</dt><dd>{s.support.whatsappConnected ? <span className="ok-text">Connected to the WhatsApp Cloud API: replies go out from the console</span> : <span className="warn-text">Not connected yet: replies are logged only. Engineering sets WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID.</span>}</dd>
            </dl>
            <div className="row wrap-row">
              <a className="btn secondary sm" href={`https://wa.me/${wa.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer">Open in WhatsApp</a>
              <Link className="btn secondary sm" to="/admin/support">Open support inbox</Link>
            </div>
          </SettingsCard>
          <SettingsCard title="Fees" fields={FEE_FIELDS} edit={edit} onSaved={load}
            note={<p className="banner warn small">New fees apply to jobs posted, courses paid out and tests settled from now on. Jobs already posted keep the fees they were posted with, so money already in escrow is never short.</p>} />
          <div className="card stack">
            <h2>Staff</h2>
            <ul className="ledger">{s.admins.map((a: any) => <li key={a.id}><div><UserLink id={a.id} name={a.name} phone={a.phone} /><span className="small muted mono">{fmtPhone(a.phone)}</span></div><span className="small muted">{a.founding ? "Founding (ADMIN_PHONES)" : "Added in console"}</span></li>)}</ul>
            <p className="muted small">To add staff, open their account under Users and choose "Make staff". They must be ID-verified. Founding staff are set by engineering.</p>
            <Link className="btn secondary sm" to="/admin/users">Open users</Link>
          </div>
        </div>
        <div className="stack">
          <SettingsCard title="Safety & identity" fields={SAFETY_FIELDS} edit={edit} onSaved={load}>
            <dl className="kv"><dt>Face check provider</dt><dd className="mono">{s.safety.livenessProvider} <span className="small muted">(set by engineering)</span></dd></dl>
          </SettingsCard>
          <SettingsCard title="Vetting" fields={VETTING_FIELDS} edit={edit} onSaved={load}>
            <dl className="kv"><dt>Online tests</dt><dd>{s.ai.enabled
              ? <span className="ok-text">Written by Claude (<span className="mono">{s.ai.model}</span>) for each candidate and attempt. No two candidates get the same question.</span>
              : <span className="warn-text">AI is off on this server, so tests come from the shared question bank. Engineering sets ANTHROPIC_API_KEY to turn it on.</span>}</dd></dl>
          </SettingsCard>
          <SettingsCard title="How jobs and workers are matched" fields={MATCH_FIELDS} edit={edit} onSaved={load}>
            <p className="small muted">These are the general rules. To give one country its own, choose it at the top of the console.</p>
          </SettingsCard>
          <SettingsCard title="Marketplace" fields={MARKET_FIELDS} edit={edit} onSaved={load}>
            <dl className="kv"><dt>AI job drafts</dt><dd>{s.ai.enabled ? <span className="mono">On · {s.ai.model}</span> : "Off (template fallback)"} <span className="small muted">(set by engineering)</span></dd></dl>
          </SettingsCard>
        </div>
      </div>
    </AdminPage>
  );
}

// ------------------------------------------------------------------ Assessment centres: quality and audits
interface CentreQ {
  country: string;
  id: string; name: string; city: string; state: string; status: string; results: number; passes: number; passPct: number | null; assessors: number;
  auditsPending: number; voided: number; heldKobo: number; laterRating: number | null; laterProblems: number; flags: string[];
}
const CENTRE_FLAG: Record<string, string> = {
  pass_rate_high: "Pass rate far above the network",
  vetted_workers_disputed: "Workers it vetted have disputes or no-shows",
  vetted_workers_low_rated: "Workers it vetted are rated low",
  results_voided: "Has voided results",
};

/** How each centre's passes hold up, and the audit queue: sampled or flagged practicals waiting for a decision. */
interface CentreDetail {
  country: string;
  id: string; name: string; city: string; state: string; status: string; reviewNote: string | null; suspendedAt: string | null;
  owner: { id: string; name: string | null; phone: string };
  conditions: { id: string; text: string; met: boolean; metAt?: string | null; staffNote?: string | null; ownerNote?: string | null; ownerAt?: string | null }[];
  probationLeft: number; owedKobo: number; heldFeesKobo: number; heldShareKobo: number;
  people: { userId: string; name: string; phone: string; role: string; status: string; results: number; passes: number; voided: number; banned: { reason: string; at: string } | null }[];
}

/**
 * One centre's standing and the tools for it: suspend (with conditions to come back), re-check the passes it gave,
 * bar an assessor everywhere, and reinstate once every condition is met and any money taken back is repaid.
 */
function CentreSheet({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { toast } = useApp();
  const [c, setC] = useState<CentreDetail | null>(null);
  const [mode, setMode] = useState<"" | "suspend" | "recheck">("");
  const [note, setNote] = useState("");
  const [conds, setConds] = useState("");
  const today = new Date().toISOString().slice(0, 10);
  const [rc, setRc] = useState({ from: new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10), to: today, assessorId: "", action: "review" as "review" | "void", freeRetake: true });
  const [preview, setPreview] = useState<{ count: number; paidOutKobo: number } | null>(null);
  const [act, setAct] = useState<{ kind: "ban" | "unban" | "met" | "unmet" | "reinstate"; userId?: string; name?: string; cid?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api<CentreDetail>("GET", `/v1/admin/centres/${id}`).then(setC);
  const naira = moneyIn(c?.country);
  useEffect(() => { load(); }, [id]);
  useEffect(() => {
    if (mode !== "recheck") return;
    const qs = new URLSearchParams({ from: rc.from, to: rc.to, ...(rc.assessorId ? { assessorId: rc.assessorId } : {}) });
    api<any>("GET", `/v1/admin/centres/${id}/recheck?${qs}`).then(setPreview).catch(() => setPreview(null));
  }, [mode, rc.from, rc.to, rc.assessorId]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = (msg: string) => { toast(msg); setMode(""); setNote(""); load(); onChanged(); };
  async function run(fn: () => Promise<string>) {
    setBusy(true);
    try { done(await fn()); } catch (e) { toast(errOf(e, "Couldn't save")); } finally { setBusy(false); }
  }
  if (!c) return null;
  const suspended = c.status === "suspended";
  const openConds = c.conditions.filter((x) => !x.met).length;
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet stack wide" role="dialog" aria-label={`Centre: ${c.name}`}>
        <div className="handle" />
        <div className="row-between">
          <div><p className="overline">Assessment centre</p><h2>{c.name}</h2><p className="small muted">{c.city}, {c.state} · owner <UserLink id={c.owner.id} name={c.owner.name} /></p></div>
          <span className={`stamp ${suspended ? "danger" : c.status === "approved" ? "approved" : "pending"}`}>{c.status}</span>
        </div>
        <div className="sum"><span>Shares held{suspended ? " (frozen while suspended)" : ""}</span><span className="mono">{naira(c.heldShareKobo)}</span></div>
        {c.owedKobo > 0 && <div className="sum"><span>Owed to Hourpay (shares taken back)</span><span className="mono danger-text">{naira(c.owedKobo)}</span></div>}
        {c.probationLeft > 0 && <p className="banner info small">On probation: the next <b>{c.probationLeft}</b> results are all audited before the centre is paid.</p>}

        {suspended && (
          <div className="card stack">
            <h3>To be reinstated</h3>
            {c.conditions.length === 0 && <p className="muted small">No conditions set.</p>}
            <ul className="ledger">
              {c.conditions.map((x) => (
                <li key={x.id}>
                  <div>
                    <span><b>{x.text}</b> {x.met ? <span className="stamp approved">Met</span> : <span className="stamp pending">Open</span>}</span>
                    {x.ownerNote && <span className="small">Centre: "{x.ownerNote}"</span>}
                    {x.staffNote && <span className="small muted">Hourpay: {x.staffNote}</span>}
                  </div>
                  <button className="btn ghost sm" onClick={() => setAct({ kind: x.met ? "unmet" : "met", cid: x.id, name: x.text })}>{x.met ? "Reopen" : "Mark met"}</button>
                </li>
              ))}
            </ul>
            <div className="row">
              <input className="input grow" placeholder="Add a condition, e.g. Replace the assessor" value={conds} onChange={(e) => setConds(e.target.value)} />
              <button className="btn secondary sm" disabled={conds.trim().length < 5} onClick={() => run(async () => { await api("POST", `/v1/admin/centres/${id}/conditions`, { text: conds.trim() }); setConds(""); return "Condition added; the centre was told"; })}>Add</button>
            </div>
            <button className="btn primary block" disabled={openConds > 0 || c.owedKobo > 0} onClick={() => setAct({ kind: "reinstate" })}>Reinstate</button>
            {(openConds > 0 || c.owedKobo > 0) && <p className="muted small">Reinstating needs every condition met{c.owedKobo > 0 ? ` and the ${naira(c.owedKobo)} owed repaid (the centre repays from its Business page)` : ""}.</p>}
          </div>
        )}

        <div className="card stack">
          <h3>People who assess here</h3>
          <ul className="ledger">
            {c.people.map((p) => (
              <li key={p.userId}>
                <div>
                  <span><UserLink id={p.userId} name={p.name} /> <span className="small muted">{p.role}{p.status !== "active" ? ` · ${p.status}` : ""}</span> {p.banned && <span className="stamp danger">Barred</span>}</span>
                  <span className="small muted">{p.results} results · {p.passes} passes · {p.voided} voided{p.banned ? ` · barred: ${p.banned.reason}` : ""}</span>
                </div>
                {p.banned
                  ? <button className="btn ghost sm" onClick={() => setAct({ kind: "unban", userId: p.userId, name: p.name })}>Lift bar</button>
                  : <button className="btn ghost sm danger-text" onClick={() => setAct({ kind: "ban", userId: p.userId, name: p.name })}>Bar from assessing</button>}
              </li>
            ))}
          </ul>
        </div>

        <div className="row">
          {!suspended && <button className={`btn ${mode === "suspend" ? "secondary" : "ghost"} danger-text`} onClick={() => setMode(mode === "suspend" ? "" : "suspend")}>Suspend centre</button>}
          <button className={`btn ${mode === "recheck" ? "secondary" : "ghost"}`} onClick={() => setMode(mode === "recheck" ? "" : "recheck")}>Re-check its passes</button>
        </div>

        {mode === "suspend" && (
          <div className="card stack">
            <p className="small">The centre stops taking candidates and its held shares freeze. Candidates booked here are told and can book another centre (or cancel for a refund).</p>
            <label className="field"><span>Reason (the owner sees it)</span><textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. False accreditation found in audit" /></label>
            <label className="field"><span>Conditions to be reinstated, one per line</span><textarea className="input" rows={3} value={conds} onChange={(e) => setConds(e.target.value)} placeholder={"Replace or retrain the assessor\nRepay the shares taken back"} /></label>
            <button className="btn danger" disabled={busy || note.trim().length < 10} onClick={() => run(async () => {
              const list = conds.split("\n").map((x) => x.trim()).filter((x) => x.length >= 5);
              await api("POST", `/v1/admin/businesses/${id}/review`, { decision: "suspend", note: note.trim(), conditions: list.length ? list : undefined });
              setConds("");
              return "Centre suspended";
            })}>Suspend</button>
          </div>
        )}

        {mode === "recheck" && (
          <div className="card stack">
            <p className="small">For false accreditation: look again at every pass this centre gave in a window. <b>Review</b> puts each still-vetted worker in the badge queue for a decision one by one. <b>Void all</b> removes every badge now: held shares are forfeited, paid ones taken back.</p>
            <div className="grid2">
              <label className="field"><span>From</span><input className="input" type="date" value={rc.from} max={rc.to} onChange={(e) => setRc({ ...rc, from: e.target.value })} /></label>
              <label className="field"><span>To</span><input className="input" type="date" value={rc.to} max={today} onChange={(e) => setRc({ ...rc, to: e.target.value })} /></label>
            </div>
            <select className="input" aria-label="Assessor" value={rc.assessorId} onChange={(e) => setRc({ ...rc, assessorId: e.target.value })}>
              <option value="">Any assessor</option>
              {c.people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}
            </select>
            <div className="seg" role="group" aria-label="Re-check action">
              <button type="button" aria-pressed={rc.action === "review"} onClick={() => setRc({ ...rc, action: "review" })}>Review each</button>
              <button type="button" aria-pressed={rc.action === "void"} onClick={() => setRc({ ...rc, action: "void" })}>Void all</button>
            </div>
            {rc.action === "void" && <label className="row"><input type="checkbox" checked={rc.freeRetake} onChange={(e) => setRc({ ...rc, freeRetake: e.target.checked })} /><span className="small">Each worker gets a free retake at another centre, paid by Hourpay</span></label>}
            {preview && <p className="small"><b>{preview.count}</b> pass{preview.count === 1 ? "" : "es"} in this window{preview.paidOutKobo ? ` · ${naira(preview.paidOutKobo)} already paid to the centre` : ""}.</p>}
            <label className="field"><span>Reason (workers and the centre see it)</span><textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Mystery visits show this centre passed people who couldn't do the basics" /></label>
            <button className={`btn ${rc.action === "void" ? "danger" : "primary"}`} disabled={busy || !preview?.count || note.trim().length < 10} onClick={() => run(async () => {
              const r = await api<any>("POST", `/v1/admin/centres/${id}/recheck`, { from: rc.from, to: rc.to, assessorId: rc.assessorId || undefined, action: rc.action, note: note.trim(), freeRetake: rc.freeRetake });
              return rc.action === "void" ? `${r.count} voided${r.clawedKobo ? ` · ${naira(r.clawedKobo)} taken back` : ""}` : `${r.count} worker${r.count === 1 ? "" : "s"} added to the badge review queue`;
            })}>{rc.action === "void" ? `Void ${preview?.count ?? 0}` : "Add to review queue"}</button>
          </div>
        )}
        <button className="btn ghost" onClick={onClose}>Close</button>
      </div>
      {act && (
        <ReasonSheet
          title={{ ban: `Bar ${act.name} from assessing`, unban: `Let ${act.name} assess again`, met: "Mark condition met", unmet: "Reopen condition", reinstate: `Reinstate ${c.name}` }[act.kind]}
          body={<p className="muted small">{{
            ban: "They can't check candidates in or record results at any centre, and centres can't add them. They and their centres are told.",
            unban: "They can assess again where a centre names them.", met: act.name, unmet: act.name,
            reinstate: `The centre takes candidates again and frozen shares are released. Its next 20 results are all audited.`,
          }[act.kind]}</p>}
          cta={{ ban: "Bar", unban: "Lift bar", met: "Mark met", unmet: "Reopen", reinstate: "Reinstate" }[act.kind]}
          danger={act.kind === "ban"} minLen={act.kind === "met" || act.kind === "unmet" ? 5 : 10}
          onClose={() => setAct(null)}
          onConfirm={async (reason) => {
            if (act.kind === "ban") await api("POST", `/v1/admin/assessors/${act.userId}/ban`, { reason });
            if (act.kind === "unban") await api("POST", `/v1/admin/assessors/${act.userId}/unban`, { note: reason });
            if (act.kind === "met" || act.kind === "unmet") await api("POST", `/v1/admin/centres/${id}/conditions/${act.cid}`, { met: act.kind === "met", note: reason });
            if (act.kind === "reinstate") await api("POST", `/v1/admin/businesses/${id}/review`, { decision: "approve", note: reason });
            toast({ ban: "Assessor barred", unban: "Bar lifted", met: "Condition met", unmet: "Condition reopened", reinstate: "Centre reinstated" }[act.kind]);
            load(); onChanged();
          }}
        />
      )}
    </div>
  );
}

export function AdminCentres() {
  const { toast } = useApp();
  const [q, setQ] = useState<{ networkPassPct: number; centres: CentreQ[] } | null>(null);
  const [audits, setAudits] = useState<any[] | null>(null);
  const [act, setAct] = useState<{ id: string; name: string; decision: "clear" | "void" } | null>(null);
  const [see, setSee] = useState<string | null>(null); // assessment whose answers and evidence are open
  const [freeRetake, setFreeRetake] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => {
    api<typeof q>("GET", "/v1/admin/centres/quality").then(setQ);
    api<any[]>("GET", "/v1/admin/assessments/audits").then(setAudits);
  };
  useEffect(() => { load(); }, []);

  return (
    <AdminPage title="Centres & audits" sub="Assessment centres' records, and practicals picked for a Hourpay audit before the centre is paid.">
      {see && <AssessmentSheet id={see} onClose={() => setSee(null)} />}
      <div className="card stack">
        <h3>Audit queue {audits && <span className="muted">({audits.length})</span>}</h3>
        <p className="muted small">About 1 in 10 practical passes is picked at random, plus any you flag. Re-test the worker (a call, a short online check or a mystery visit). <b>Clear</b> pays the centre when its 14-day hold ends. <b>Void</b> removes the Vetted badge and the centre loses its share.</p>
        {audits?.length === 0 && <p className="muted small">Nothing waiting.</p>}
        <ul className="ledger">
          {audits?.map((a) => (
            <li key={a.id}>
              <span><b>{a.candidate.name}</b> · {a.categoryName}<br />
                <span className="small muted">{a.centre?.name} · assessed by {a.assessor ?? "?"} · {a.decidedAt && when(a.decidedAt)} · practical {a.practicalScore}%</span>
                {a.assessorNotes && <><br /><span className="small">"{a.assessorNotes}"</span></>}</span>
              <span className="row">
                <button className="btn ghost sm" onClick={() => setSee(a.id)}>Answers & evidence</button>
                <button className="btn secondary sm" onClick={() => setAct({ id: a.id, name: a.candidate.name, decision: "clear" })}>Clear</button>
                <button className="btn ghost sm danger-text" onClick={() => setAct({ id: a.id, name: a.candidate.name, decision: "void" })}>Void</button>
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="card stack">
        <h3>Centres</h3>
        {q && <p className="muted small">Network pass rate for practicals: <b>{q.networkPassPct}%</b>. A centre is flagged when it's {20} points above that over 10+ results, or when the workers it vetted later do badly.</p>}
        <div className="table-wrap">
          <table className="statement-table">
            <thead><tr><th>Centre</th><th className="num">Results</th><th className="num">Pass rate</th><th className="num">Assessors</th><th className="num">Later rating</th><th className="num">Later problems</th><th className="num">Held</th><th>Flags</th></tr></thead>
            <tbody>
              {q?.centres.map((c) => (
                <tr key={c.id}>
                  <td><button className="linklike" onClick={() => setOpen(c.id)}><b>{c.name}</b></button><br /><span className="small muted">{c.city}, {c.state}{c.status !== "approved" ? ` · ${c.status}` : ""}</span></td>
                  <td className="num mono">{c.results}</td>
                  <td className="num mono">{c.passPct == null ? "–" : `${c.passPct}%`}</td>
                  <td className="num mono">{c.assessors}</td>
                  <td className="num mono">{c.laterRating ?? "–"}</td>
                  <td className="num mono">{c.laterProblems}</td>
                  <td className="num mono">{naira(c.heldKobo, { country: c.country })}</td>
                  <td>{c.flags.length ? c.flags.map((f) => <span key={f} className="stamp danger small">{CENTRE_FLAG[f] ?? f}</span>) : <span className="muted small">None</span>}{c.auditsPending > 0 && <span className="small"> · {c.auditsPending} in audit</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">Open a centre to suspend it with conditions for reinstatement, re-check the passes it gave, or bar an assessor. To audit one practical, use <b>Flag for audit</b> on it in <Link to="/admin/vetting">Vetting</Link>.</p>
      </div>

      {open && <CentreSheet id={open} onClose={() => setOpen(null)} onChanged={load} />}
      {act && (
        <ReasonSheet
          title={act.decision === "clear" ? `Clear ${act.name}'s result` : `Void ${act.name}'s result`}
          body={<p className="muted small">{act.decision === "clear" ? "The centre is paid when its hold ends." : "The Vetted badge comes off now and the centre's share stays with Hourpay. The retake must be at another centre."}</p>}
          extra={act.decision === "void" ? <label className="row"><input type="checkbox" checked={freeRetake} onChange={(e) => setFreeRetake(e.target.checked)} /><span className="small">Free retake for the candidate, paid by Hourpay</span></label> : undefined}
          cta={act.decision === "clear" ? "Clear result" : "Void result"} danger={act.decision === "void"}
          placeholder={act.decision === "clear" ? "e.g. Called and asked 5 trade questions: answered well" : "e.g. Mystery visit: couldn't do the basics"}
          minLen={5}
          onClose={() => setAct(null)}
          onConfirm={async (note) => {
            await api("POST", `/v1/admin/assessments/${act.id}/audit`, { decision: act.decision, note, freeRetake: act.decision === "void" && freeRetake });
            setFreeRetake(false);
            toast(act.decision === "clear" ? "Result cleared" : "Result voided and badge removed");
            load();
          }}
        />
      )}
    </AdminPage>
  );
}
