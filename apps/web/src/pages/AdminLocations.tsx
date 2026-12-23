import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Loading } from "../Loading";
import { api, ApiError, getAdminCountry, naira, RegionWord, regionWord } from "../api";
import { useCategories } from "../Skills";
import { AdminPage } from "./AdminOps";
import { PlaceFilter } from "./adminLinks";

/**
 * Admin → Locations: people, jobs and money by state, or by city inside a state. For reports (download as CSV),
 * and for decisions: where to recruit workers, where to bring hirers, where to open a test centre or advertise.
 */
interface Row {
  key: string | null; users: number; newUsers: number; workers: number; vetted: number; hirers: number; jobs: number; live: number;
  headcount: number; filled: number; avgRateKobo: number | null; paidKobo: number; safety: number; disputes: number;
  fillPct: number | null; workersPerLiveJob: number | null;
}
interface Skill { category: string; name: string; group: string; workers: number; vetted: number; jobs: number; live: number; fillPct: number | null; askKobo: number | null; offerKobo: number | null; signal: "shortage" | "idle" | null }
interface Report { level: "state" | "city" | "city-only"; rows: Row[]; unknown: Row | null; totals: Row; skills: Skill[]; coverage: { placed: number; total: number } }

const REMOTE = "Remote (online)";
const PERIODS: [string, string][] = [["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["365", "1 year"], ["all", "All time"]];
const pct = (v: number | null) => (v == null ? "–" : `${v}%`);

export function AdminLocations() {
  const [params, setParams] = useSearchParams();
  const state = params.get("state") ?? "";
  const city = params.get("city") ?? "";
  const category = params.get("category") ?? "";
  const period = params.get("period") ?? "30";
  const set = (pairs: Record<string, string>) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(pairs)) v ? n.set(k, v) : n.delete(k); return n; });
  const cats = useCategories();
  const [r, setR] = useState<Report | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    setR(null); setErr("");
    const s = new URLSearchParams(Object.entries({ state, city, category, period }).filter(([, v]) => v));
    api<Report>("GET", `/v1/admin/locations?${s}`).then(setR).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't load the report"));
  }, [state, city, category, period]);

  // Links into the Users and Jobs lists, already filtered to the place (and skill).
  const where = (key: string | null) => {
    const st = state || key || "";
    const c = state ? (city || key || "") : "";
    return { st, c };
  };
  const usersLink = (key: string | null) => {
    if (key === null) return "/admin/users?unplaced=1";
    const { st, c } = where(key);
    return `/admin/users?${new URLSearchParams(Object.entries({ state: st, city: c }).filter(([, v]) => v))}`;
  };
  const jobsLink = (key: string | null, status = "") => {
    if (key === REMOTE) return `/admin/jobs?mode=remote&status=${status}${category ? `&category=${category}` : ""}`;
    const { st, c } = where(key);
    return `/admin/jobs?${new URLSearchParams(Object.entries({ state: st, city: c, status, category, mode: st ? "onsite" : "" }).filter(([k, v]) => v || k === "status"))}`; // status="" = all jobs, not just live
  };

  function downloadCsv() {
    if (!r) return;
    const head = ["Place", "Users", "New users", "Workers", "Vetted workers", "Hirers", "Jobs posted", "Open jobs", "Places", "Filled", "Fill %", "Workers per open job", "Avg hourly rate (NGN)", "Work paid (NGN)", "Safety alerts", "Open disputes"];
    const line = (x: Row, name: string) => [name, x.users, x.newUsers, x.workers, x.vetted, x.hirers, x.jobs, x.live, x.headcount, x.filled, x.fillPct ?? "", x.workersPerLiveJob ?? "",
      x.avgRateKobo != null ? Math.round(x.avgRateKobo / 100) : "", Math.round(x.paidKobo / 100), x.safety, x.disputes];
    const rows = [head, ...r.rows.map((x) => line(x, x.key ?? "")), ...(r.unknown ? [line(r.unknown, "Unknown")] : []), line(r.totals, "Total")];
    const csv = rows.map((cols) => cols.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `hourpay-locations-${[state, city, category].filter(Boolean).join("-") || (getAdminCountry() || "all")}-${period === "all" ? "all-time" : `${period}d`}.csv`.toLowerCase().replace(/\s+/g, "-");
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const t = r?.totals;
  const placeLabel = city ? `${city}, ${state}` : state || (getAdminCountry() ? "this country" : "all countries");
  const hard = r?.rows.filter((x) => x.key !== REMOTE && x.live > 0 && (x.workersPerLiveJob ?? 0) < 2) ?? [];
  const idle = r?.rows.filter((x) => x.key !== REMOTE && x.workers >= 5 && x.jobs === 0) ?? [];

  return (
    <AdminPage title="Locations" sub={state ? `People, jobs and money in ${placeLabel}.` : `People, jobs and money by ${regionWord()}. Pick a ${regionWord()} to see its cities.`}
      back={state ? { to: city ? `/admin/locations?state=${encodeURIComponent(state)}&period=${period}` : `/admin/locations?period=${period}`, label: city ? state : `All ${regionWord()}s` } : undefined}
      actions={<button className="btn secondary sm" onClick={downloadCsv} disabled={!r}>Download CSV</button>}>
      <div className="row wrap">
        <div className="seg nocap" role="group" aria-label="Period">
          {PERIODS.map(([v, l]) => <button key={v} aria-pressed={period === v} onClick={() => set({ period: v })}>{l}</button>)}
        </div>
        <PlaceFilter state={state} city={city} onChange={(st, c) => set({ state: st, city: c })} />
        <select className="input auto" value={category} onChange={(e) => set({ category: e.target.value })} aria-label="Skill">
          <option value="">All skills</option>
          {cats.filter((c) => c.slug !== "custom").map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
        </select>
      </div>

      {err && <p className="err" role="alert">{err}</p>}
      {!r && !err && <Loading as="list" />}
      {r && t && (
        <>
          <div className="tile-grid">
            <Tile v={t.users} l={`users · ${t.newUsers} new`} to={state ? usersLink(city || null) : "/admin/users"} />
            <Tile v={t.workers} l={`workers · ${t.vetted} vetted`} />
            <Tile v={t.hirers} l="hirers who posted" />
            <Tile v={t.jobs} l={`jobs posted · ${t.live} open now`} to={jobsLink(city || null)} />
            <Tile v={pct(t.fillPct)} l={`places filled (${t.filled} of ${t.headcount})`} />
            <Tile v={naira(t.paidKobo)} l="work paid" sm />
            <Tile v={t.safety} l="safety alerts" to="/admin/safety" />
            <Tile v={t.disputes} l="open disputes" to="/admin/disputes" />
          </div>
          <p className="small muted">
            Figures cover the period chosen, except workers, vetted and open jobs, which are as of now. A user's place comes from their phone's location,
            where they offer work, where they post jobs or the areas they chose: {r.coverage.placed} of {r.coverage.total} users placed
            {r.coverage.total > r.coverage.placed && <> (<Link to="/admin/users?unplaced=1">see who isn't</Link>)</>}.
          </p>

          {(hard.length > 0 || idle.length > 0 || r.skills.some((s) => s.signal)) && (
            <div className="card stack">
              <h2>Worth acting on</h2>
              <ul className="stack-sm small">
                {hard.map((x) => <li key={`h${x.key}`}><b>{x.key}</b>: {x.live} open job{x.live === 1 ? "" : "s"} and {x.workers} worker{x.workers === 1 ? "" : "s"}. Hard to fill: recruit or test workers here.</li>)}
                {idle.map((x) => <li key={`i${x.key}`}><b>{x.key}</b>: {x.workers} workers and no jobs in this period. Bring hirers here (ads, CRM outreach).</li>)}
                {r.skills.filter((s) => s.signal === "shortage").slice(0, 6).map((s) => <li key={`s${s.category}`}><b>{s.name}</b> in {placeLabel}: {s.live} open job{s.live === 1 ? "" : "s"}, {s.workers} worker{s.workers === 1 ? "" : "s"}. Short of workers.</li>)}
                {r.skills.filter((s) => s.signal === "idle").slice(0, 6).map((s) => <li key={`d${s.category}`}><b>{s.name}</b> in {placeLabel}: {s.workers} workers, no jobs. Short of hirers.</li>)}
              </ul>
            </div>
          )}

          <div className="table-wrap card flush">
            <table className="admin-table">
              <thead><tr>
                <th>{r.level === "state" ? RegionWord() : "City"}</th><th className="num">Users</th><th className="num">New</th><th className="num">Workers</th><th className="num">Vetted</th>
                <th className="num">Hirers</th><th className="num">Jobs</th><th className="num">Open</th><th className="num">Filled</th><th className="num" title="Workers for each open job">Workers / open job</th>
                <th className="num">Avg rate</th><th className="num">Work paid</th><th className="num">Safety</th><th className="num">Disputes</th>
              </tr></thead>
              <tbody>
                {r.rows.length === 0 && <tr><td colSpan={14} className="muted">Nothing here for this period.</td></tr>}
                {[...r.rows, ...(r.unknown ? [r.unknown] : [])].map((x) => (
                  <tr key={x.key ?? "unknown"} className={x.key ? "" : "retired"}>
                    <td>{x.key === null ? <span className="muted">Unknown</span>
                      : r.level === "state" && x.key !== REMOTE ? <button className="link-btn strong" onClick={() => set({ state: x.key!, city: "" })}>{x.key}</button>
                      : r.level === "city" ? <button className="link-btn strong" onClick={() => set({ city: x.key! })}>{x.key}</button>
                      : <b>{x.key}</b>}</td>
                    <td className="num mono">{x.users ? <Link to={usersLink(x.key)}>{x.users}</Link> : 0}</td>
                    <td className="num mono">{x.newUsers}</td>
                    <td className="num mono">{x.workers}</td>
                    <td className="num mono">{x.vetted}</td>
                    <td className="num mono">{x.hirers}</td>
                    <td className="num mono">{x.jobs && x.key !== null ? <Link to={jobsLink(x.key)}>{x.jobs}</Link> : x.jobs}</td>
                    <td className="num mono">{x.live && x.key !== null ? <Link to={jobsLink(x.key, "live")}>{x.live}</Link> : x.live}</td>
                    <td className="num mono">{pct(x.fillPct)}</td>
                    <td className={`num mono ${x.live > 0 && (x.workersPerLiveJob ?? 0) < 2 ? "danger-text" : ""}`}>{x.workersPerLiveJob ?? "–"}</td>
                    <td className="num mono">{x.avgRateKobo != null ? naira(x.avgRateKobo, { perHour: true }) : "–"}</td>
                    <td className="num mono">{naira(x.paidKobo)}</td>
                    <td className="num mono">{x.safety}</td>
                    <td className="num mono">{x.disputes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card stack">
            <h2>Skills in {placeLabel}</h2>
            <p className="small muted">Workers who offer each skill here against the jobs hirers posted. "Ask" is the average rate workers set; "Offer" is the average hourly rate in jobs.</p>
            {r.skills.length === 0 ? <p className="muted small">No workers or jobs here yet.</p> : (
              <div className="table-wrap">
                <table className="admin-table">
                  <thead><tr><th>Skill</th><th className="num">Workers</th><th className="num">Vetted</th><th className="num">Jobs</th><th className="num">Open</th><th className="num">Filled</th><th className="num">Ask</th><th className="num">Offer</th><th></th></tr></thead>
                  <tbody>
                    {r.skills.map((s) => (
                      <tr key={s.category}>
                        <td><button className="link-btn strong" onClick={() => set({ category: s.category })}>{s.name}</button><div className="small muted">{s.group}</div></td>
                        <td className="num mono">{s.workers}</td>
                        <td className="num mono">{s.vetted}</td>
                        <td className="num mono">{s.jobs}</td>
                        <td className="num mono">{s.live}</td>
                        <td className="num mono">{pct(s.fillPct)}</td>
                        <td className="num mono">{s.askKobo != null ? naira(s.askKobo, { perHour: true }) : "–"}</td>
                        <td className="num mono">{s.offerKobo != null ? naira(s.offerKobo, { perHour: true }) : "–"}</td>
                        <td>{s.signal === "shortage" ? <span className="stamp danger">Short of workers</span> : s.signal === "idle" ? <span className="stamp pending">Short of hirers</span> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </AdminPage>
  );
}

function Tile({ v, l, to, sm }: { v: string | number; l: string; to?: string; sm?: boolean }) {
  const body = <><span className={`mono tile-v ${sm ? "sm" : ""}`}>{v}</span><span className="small muted">{l}</span></>;
  return to ? <Link to={to} className="tile card">{body}</Link> : <div className="tile card">{body}</div>;
}
