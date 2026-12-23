import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loading } from "./Loading";
import { api, moneyIn } from "./api";
import { useApp } from "./App";
import { useLocationPrefs } from "./Location";
import { useViewCountry } from "./Country";

interface Trade { category: string; name: string }
export interface Insights {
  scope: { country: string; state: string | null };
  generatedAt: string;
  trending: (Trade & { jobs: number; prevJobs: number; changePct: number | null })[];
  demanding: (Trade & { openings: number; workers: number; perWorker: number })[];
  highestPaying: (Trade & { avgRateKobo: number; topRateKobo: number; jobs: number })[];
  topHirers: { name: string; type: "business" | "individual"; jobs: number; workersWanted: number; hours: number; avgRateKobo: number; trades: string[]; city: string; businessId: string | null; handle: string | null }[];
  employerOfWeek: { name: string; type: "business" | "individual"; hours: number; workers: number; avgRateKobo: number; approvedPromptlyPct: number; city: string; state: string; businessId: string | null; handle: string | null } | null;
  employeeOfWeek: { name: string; categoryName: string; hours: number; shifts: number; employers: number; vetted: boolean; city: string; state: string; handle: string | null } | null;
}

const profileLink = (x: { handle?: string | null; businessId?: string | null }) => (x.businessId ? `/b/${x.businessId}` : x.handle ? `/p/${x.handle}` : null);
const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

/** "Market pulse" on the home screens: trends, demand, pay, top hirers, and the people of the week. */
export function MarketPulse() {
  const { mode } = useApp();
  const { prefs } = useLocationPrefs();
  const view = useViewCountry();
  const myState = !view.local ? null : prefs?.here?.state ?? prefs?.areas[0]?.state ?? null;
  const [scope, setScope] = useState<"ng" | "state">("ng");
  const [open, setOpen] = useState(() => localStorage.getItem("hp.pulse") !== "closed");
  const [data, setData] = useState<Insights | null>(null);
  const naira = moneyIn(data?.scope.country);
  const [failed, setFailed] = useState(false);
  const state = scope === "state" ? myState : null;
  const qs = [view.query, state && `state=${encodeURIComponent(state)}`].filter(Boolean).join("&");

  useEffect(() => {
    if (!open) return;
    setFailed(false);
    api<Insights>("GET", `/v1/insights${qs ? `?${qs}` : ""}`).then(setData).catch(() => setFailed(true));
  }, [open, qs]);
  const toggle = () => setOpen((o) => (localStorage.setItem("hp.pulse", o ? "closed" : "open"), !o));
  const hire = mode === "hire";
  const empty = data && !data.trending.length && !data.topHirers.length && !data.employeeOfWeek && !data.employerOfWeek;

  return (
    <section className="pulse" aria-labelledby="pulse-h">
      <div className="pulse-head">
        <button className="pulse-toggle" aria-expanded={open} onClick={toggle}>
          <h2 id="pulse-h">Market pulse</h2>
          <span className="muted small">{state ?? view.name} · last 7–30 days</span>
          <span aria-hidden="true" className="chev">{open ? "▴" : "▾"}</span>
        </button>
        {open && myState && (
          <div className="seg" role="group" aria-label="Area">
            <button aria-pressed={scope === "ng"} onClick={() => setScope("ng")}>{view.name}</button>
            <button aria-pressed={scope === "state"} onClick={() => setScope("state")}>{myState}</button>
          </div>
        )}
      </div>

      {open && failed && <p className="muted small">Insights aren't available right now.</p>}
      {open && !data && !failed && <Loading as="lines" n={3} />}
      {open && empty && <p className="muted small">Not enough activity {state ? `in ${state}` : ""} yet. Check back as jobs come in.</p>}
      {open && data && !empty && (
        <div className="pulse-grid">
          <Award
            kind="Employee of the week"
            who={data.employeeOfWeek && { name: data.employeeOfWeek.name, badge: data.employeeOfWeek.vetted ? "Vetted" : null, to: profileLink(data.employeeOfWeek) }}
            lines={data.employeeOfWeek ? [
              `${data.employeeOfWeek.categoryName} · ${data.employeeOfWeek.city}`,
              `${data.employeeOfWeek.hours} h paid · ${data.employeeOfWeek.shifts} ${data.employeeOfWeek.shifts === 1 ? "shift" : "shifts"} · ${data.employeeOfWeek.employers} ${data.employeeOfWeek.employers === 1 ? "hirer" : "hirers"}`,
            ] : []}
            none="No paid shifts this week yet."
          />
          <Award
            kind="Employer of the week"
            who={data.employerOfWeek && { name: data.employerOfWeek.name, badge: data.employerOfWeek.type === "business" ? "Business" : null, to: profileLink(data.employerOfWeek) }}
            lines={data.employerOfWeek ? [
              `${data.employerOfWeek.city} · ${data.employerOfWeek.workers} ${data.employerOfWeek.workers === 1 ? "worker" : "workers"} · ${data.employerOfWeek.hours} h`,
              `Pays ${naira(data.employerOfWeek.avgRateKobo, { perHour: true })} · ${data.employerOfWeek.approvedPromptlyPct}% approved promptly`,
            ] : []}
            none="No paid shifts this week yet."
          />

          <Panel title="Trending jobs" note="Jobs posted this week">
            {data.trending.map((t, i) => (
              <li key={t.category}>
                <span className="rank mono">{i + 1}</span>
                <span className="grow">{t.name}</span>
                <span className="mono">{t.jobs}</span>
                <span className={`delta mono ${t.changePct === null ? "new" : t.changePct >= 0 ? "up" : "down"}`}>
                  {t.changePct === null ? "new" : `${t.changePct >= 0 ? "▲" : "▼"}${Math.abs(t.changePct)}%`}
                </span>
              </li>
            ))}
          </Panel>

          <Panel title="Skills in demand" note="Open places per available worker">
            {data.demanding.map((d) => (
              <li key={d.category}>
                <span className="grow">
                  {d.name}
                  <span className="bar" aria-hidden="true"><i style={{ width: `${Math.min(100, (d.perWorker / Math.max(...data.demanding.map((x) => x.perWorker))) * 100)}%` }} /></span>
                  <span className="muted small">{d.openings} open · {d.workers} {d.workers === 1 ? "worker" : "workers"}</span>
                </span>
                {!hire && <Link className="small" to={`/grow?tab=learn&category=${d.category}`}>Learn</Link>}
              </li>
            ))}
          </Panel>

          <Panel title="Highest paying" note="Average hourly rate offered">
            {data.highestPaying.map((p, i) => (
              <li key={p.category}>
                <span className="rank mono">{i + 1}</span>
                <span className="grow">{p.name}<span className="muted small">up to {naira(p.topRateKobo, { perHour: true })} · {p.jobs} {p.jobs === 1 ? "job" : "jobs"}</span></span>
                <span className="mono strong">{naira(p.avgRateKobo, { perHour: true })}</span>
              </li>
            ))}
          </Panel>

          <Panel title="Top hiring" note="Companies and people hiring most, and what they pay">
            {data.topHirers.map((h) => (
              <li key={h.name + h.city}>
                <span className="avatar sm" aria-hidden="true">{initials(h.name)}</span>
                <span className="grow">
                  {profileLink(h) ? <Link to={profileLink(h)!}><b>{h.name}</b></Link> : <b>{h.name}</b>} {h.type === "business" && <span className="stamp verified">Business</span>}
                  <span className="muted small">{h.trades.join(", ")} · {h.city} · {h.workersWanted} {h.workersWanted === 1 ? "worker" : "workers"}</span>
                </span>
                <span className="mono strong">{naira(h.avgRateKobo, { perHour: true })}</span>
              </li>
            ))}
          </Panel>
        </div>
      )}
      {open && <p className="fine">Individuals are shown by first name and initial. Businesses appear by name once Hourpay has verified them.</p>}
    </section>
  );
}

function Award({ kind, who, lines, none }: { kind: string; who: { name: string; badge: string | null; to: string | null } | null; lines: string[]; none: string }) {
  return (
    <div className="card award">
      <p className="overline">★ {kind}</p>
      {who ? (
        <div className="row">
          <span className="avatar" aria-hidden="true">{initials(who.name)}</span>
          <div className="grow">
            <div className="strong">{who.to ? <Link to={who.to}>{who.name}</Link> : who.name} {who.badge && <span className={`stamp ${who.badge === "Vetted" ? "vetted" : "verified"}`}>{who.badge}</span>}</div>
            {lines.map((l) => <div key={l} className="small muted">{l}</div>)}
          </div>
        </div>
      ) : <p className="muted small">{none}</p>}
    </div>
  );
}

function Panel({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  const items = Array.isArray(children) ? children : [children];
  return (
    <div className="card panel">
      <h3>{title}</h3>
      <p className="muted small">{note}</p>
      {items.length ? <ol className="rank-list">{children}</ol> : <p className="muted small">Nothing yet.</p>}
    </div>
  );
}
