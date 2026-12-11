import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BackButton } from "../Back";
import { api, naira } from "../api";
import { Logo } from "../Logo";

type Sum = { hours: number; earnedKobo: number; shifts: number; hirers: number; remoteHours: number };
type Tier = { level: string; hours: number; workers: number };
interface Perf {
  worker: {
    last90: Sum; allTime: Sum; completionRate: number | null; onTimeRate: number | null; offersSent: number; offersWon: number; winRate: number | null;
    rehiredBy: number; rating: number | null; reviews: number; trust: { score: number; level: string } | null;
    skills: { category: string; name: string; vetted: boolean; remoteOk: boolean }[]; training: { completed: number; inProgress: number }; gigsLive: number;
    next: { id: string; text: string; link: string }[];
  };
  hirer: null | {
    jobsFunded: number; jobsFilled: number; fillRate: number | null; remoteJobs: number; hoursPaid: number; paidKobo: number;
    workersHired: number; workersRehired: number; firstJobsGiven: number; rating: number | null; reviews: number; trust: number | null;
    creator: { level: "gold" | "silver" | "bronze" | null; hours90: number; workers90: number; next: Tier | null; tiers: Tier[] };
  };
}

const Stat = ({ n, l }: { n: React.ReactNode; l: string }) => <div className="stat"><span className="n">{n}</span><span className="l">{l}</span></div>;
const rate = (p: number | null) => (p === null ? "—" : `${p}%`);
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Your own numbers, as a worker and (if you hire) as a hirer. Only from paid, approved work. */
export function Performance() {
  const [p, setP] = useState<Perf | null>(null);
  useEffect(() => { api<Perf>("GET", "/v1/me/performance").then(setP); }, []);
  if (!p) return <section><BackButton to="/me" label="Me" /><p className="muted">Loading…</p></section>;
  const w = p.worker, h = p.hirer;
  const c = h?.creator;
  return (
    <section className="stack">
      <BackButton to="/me" label="Me" />
      <div className="page-head"><h1>Your performance</h1></div>
      <p className="muted">From approved, paid work only. Hirers see your Trust Score, rating and jobs done, not these private totals.</p>

      <h2>As a worker <span className="muted small">· last 90 days</span></h2>
      <div className="stat-grid">
        <Stat n={naira(w.last90.earnedKobo)} l="Earned (after fees)" />
        <Stat n={w.last90.hours} l={`Hours paid${w.last90.remoteHours ? ` · ${w.last90.remoteHours} remote` : ""}`} />
        <Stat n={w.last90.shifts} l="Days worked" />
        <Stat n={w.last90.hirers} l="Hirers" />
      </div>
      <div className="stat-grid">
        <Stat n={rate(w.completionRate)} l="Days completed (not missed or cancelled)" />
        <Stat n={rate(w.onTimeRate)} l="On time (within 15 min)" />
        <Stat n={rate(w.winRate)} l={`Offers won · ${w.offersWon} of ${w.offersSent}`} />
        <Stat n={w.rehiredBy} l="Hirers who booked you again" />
        <Stat n={w.rating ?? "—"} l={`Rating · ${w.reviews} review${w.reviews === 1 ? "" : "s"}`} />
        <Stat n={w.trust?.score ?? "—"} l="Trust Score" />
      </div>
      <p className="small muted">All time: {naira(w.allTime.earnedKobo)} earned over {w.allTime.hours} h for {w.allTime.hirers} hirer{w.allTime.hirers === 1 ? "" : "s"}. {w.skills.filter((s) => s.vetted).length} of {w.skills.length} skills vetted · {w.training.completed} course{w.training.completed === 1 ? "" : "s"} finished · {w.gigsLive} gig{w.gigsLive === 1 ? "" : "s"} live.</p>
      {!!w.next.length && (
        <div className="card stack">
          <b>Your next steps</b>
          {w.next.map((n) => <Link key={n.id} to={n.link}>{n.text} →</Link>)}
        </div>
      )}

      {h && c && <>
        <h2>As a hirer</h2>
        <div className="card stack">
          <div className="row-between">
            <b>{c.level ? `${cap(c.level)} job creator` : "Job creator level"}</b>
            {c.level && <span className={`chip creator ${c.level}`}>{cap(c.level)}</span>}
          </div>
          <p className="small muted">From paid work in the last 90 days: <b>{c.hours90} h</b> paid to <b>{c.workers90}</b> different worker{c.workers90 === 1 ? "" : "s"}. Job creators get a badge on their jobs, and their jobs rank higher with workers.</p>
          {c.next && <>
            <div className="meter" aria-label={`Progress to ${c.next.level}`}><i style={{ width: `${Math.min(100, Math.round(Math.min(c.hours90 / c.next.hours, c.workers90 / c.next.workers) * 100))}%` }} /></div>
            <p className="small">{cap(c.next.level)}: {c.next.hours} h paid to {c.next.workers} different workers in 90 days.</p>
          </>}
        </div>
        <div className="stat-grid">
          <Stat n={h.jobsFunded} l={`Jobs funded · ${h.remoteJobs} remote`} />
          <Stat n={rate(h.fillRate)} l="Filled" />
          <Stat n={h.hoursPaid} l="Hours paid" />
          <Stat n={naira(h.paidKobo)} l="Paid to workers" />
          <Stat n={h.workersHired} l={`Workers hired · ${h.workersRehired} rehired`} />
          <Stat n={h.firstJobsGiven} l="First Hourpay job you gave someone" />
        </div>
      </>}
    </section>
  );
}

interface Impact {
  ready: boolean; asOf: string; minWorkers: number; message?: string; method?: string;
  allTime?: { workersPaid: number; hirers: number; hoursPaid: number; paidToWorkersKobo: number; remoteSharePct: number | null };
  last30Days?: { workersPaid: number; hirers: number; hoursPaid: number; paidToWorkersKobo: number; remoteSharePct: number | null };
  workersRehired?: number; rehireRatePct?: number | null; medianHourlyKobo?: number | null; minimumFloorKobo?: number;
  vettedCertificates?: number; trainingCompleted?: number; states?: { state: string; workersPaid: number }[];
}

/** Public: what work on Hourpay has paid, from the ledger. Nothing shows until enough people were paid. */
export function ImpactPage() {
  const [d, setD] = useState<Impact | null>(null);
  useEffect(() => { api<Impact>("GET", "/v1/impact").then(setD); }, []);
  return (
    <main className="auth" style={{ alignItems: "start" }}>
      <section className="stack" style={{ maxWidth: 760, width: "100%", paddingBlock: "var(--space-6)" }}>
        <Link to="/welcome" aria-label="Hourpay home"><Logo /></Link>
        <h1>Hourpay impact</h1>
        <p className="muted">Real totals from paid, approved work on Hourpay. Updated every 10 minutes. 93% of employment in Nigeria is informal (NBS Labour Force Survey, Q2 2024): this is what pay-per-hour work with escrow and reviews adds to that.</p>
        {!d && <p className="muted">Loading…</p>}
        {d && !d.ready && <div className="card"><b>Not enough data yet</b><p className="muted small">{d.message} We publish once at least {d.minWorkers} different people have been paid.</p></div>}
        {d?.ready && d.allTime && d.last30Days && <>
          <div className="stat-grid">
            <div className="stat"><span className="n">{d.allTime.workersPaid.toLocaleString("en-NG")}</span><span className="l">People paid for work</span></div>
            <div className="stat"><span className="n">{d.allTime.hoursPaid.toLocaleString("en-NG")}</span><span className="l">Hours paid</span></div>
            <div className="stat"><span className="n">{naira(d.allTime.paidToWorkersKobo)}</span><span className="l">Paid to workers</span></div>
            <div className="stat"><span className="n">{d.allTime.hirers.toLocaleString("en-NG")}</span><span className="l">Hirers</span></div>
            <div className="stat"><span className="n">{rate(d.rehireRatePct ?? null)}</span><span className="l">Workers booked again by a hirer</span></div>
            <div className="stat"><span className="n">{rate(d.allTime.remoteSharePct)}</span><span className="l">Hours done remotely</span></div>
            {d.medianHourlyKobo != null && <div className="stat"><span className="n">{naira(d.medianHourlyKobo)}</span><span className="l">Median hourly rate (floor {naira(d.minimumFloorKobo ?? 0)})</span></div>}
            <div className="stat"><span className="n">{(d.vettedCertificates ?? 0).toLocaleString("en-NG")}</span><span className="l">Skills certificates in force</span></div>
            <div className="stat"><span className="n">{(d.trainingCompleted ?? 0).toLocaleString("en-NG")}</span><span className="l">Training courses completed</span></div>
          </div>
          <p className="small">Last 30 days: {d.last30Days.workersPaid.toLocaleString("en-NG")} people paid {naira(d.last30Days.paidToWorkersKobo)} for {d.last30Days.hoursPaid.toLocaleString("en-NG")} hours.</p>
          {!!d.states?.length && <div className="card stack"><b>Where people were paid</b>{d.states.map((s) => <div key={s.state} className="row-between small"><span>{s.state}</span><span className="mono">{s.workersPaid.toLocaleString("en-NG")}</span></div>)}</div>}
          <p className="fine">{d.method} As of {new Date(d.asOf).toLocaleString("en-NG")}.</p>
        </>}
      </section>
    </main>
  );
}
