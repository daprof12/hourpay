import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
import { useApp } from "./App";

/** A worker's availability: pause work, weekly working hours, most hours a day (API: /v1/me/availability). */
export interface AvailabilityView {
  paused: boolean; pausedNow: boolean; pausedFrom: string | null; resumeAt: string | null;
  weekly: (null | [number, number])[] | null; maxHoursPerDay: number | null;
  booked: { date: string; label: string; hours: number; jobs: { title: string; when: string }[] }[];
  travelBufferMin: number;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first
const HOURS = Array.from({ length: 25 }, (_, h) => h);
const hh = (h: number) => (h === 0 ? "12 am" : h === 24 ? "midnight" : h === 12 ? "12 pm" : h < 12 ? `${h} am` : `${h - 12} pm`);
const DEFAULT_WEEK: (null | [number, number])[] = [null, [8, 18], [8, 18], [8, 18], [8, 18], [8, 18], [8, 18]];
const lagosToday = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
/** "Thu 18 Dec" in Lagos time. */
const dayLabel = (t: number) => new Date(t).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone: "Africa/Lagos" });

/** One line saying where the pause stands, or null when taking work. */
export function pauseText(a: Pick<AvailabilityView, "paused" | "pausedNow" | "pausedFrom" | "resumeAt">): string | null {
  if (!a.paused) return null;
  const last = a.resumeAt ? dayLabel(new Date(a.resumeAt).getTime() - 1) : null;
  if (!a.pausedNow && a.pausedFrom) return `Pause planned: ${dayLabel(new Date(a.pausedFrom).getTime())} to ${last}`;
  return last ? `Paused until the end of ${last}` : "Paused until you turn it back on";
}

export function useAvailability() {
  const [a, setA] = useState<AvailabilityView | null>(null);
  useEffect(() => { api<AvailabilityView>("GET", "/v1/me/availability").then(setA).catch(() => {}); }, []);
  return [a, setA] as const;
}

/** Shown on Find work while paused: one tap to start taking work again. */
export function PausedBanner() {
  const { me, toast } = useApp();
  const [a, setA] = useAvailability();
  if (!a || !me?.skills.length || !a.paused) return null;
  async function resume() {
    try { setA(await api<AvailabilityView>("PUT", "/v1/me/availability", { pause: { mode: "off" } })); toast("You're taking work again"); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't resume"); }
  }
  return (
    <p className="banner info small row-between">
      <span><b>{pauseText(a)}.</b> {a.pausedNow ? "No job alerts and no automatic offers until then. You can still apply yourself." : "Job alerts and auto-apply skip those days."}</span>
      <button className="linklike" onClick={resume}>{a.pausedNow ? "Resume now" : "Cancel pause"}</button>
    </p>
  );
}

/** The full editor, at the top of My Profile → Notifications. */
export function AvailabilityCard() {
  const { toast } = useApp();
  const [a, setA] = useAvailability();
  const [dates, setDates] = useState<{ from: string; until: string } | null>(null);
  const [week, setWeek] = useState<(null | [number, number])[] | null>(null);
  const [maxH, setMaxH] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (a) { setWeek(a.weekly); setMaxH(a.maxHoursPerDay); } }, [a?.weekly, a?.maxHoursPerDay]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!a) return null;
  const dirty = JSON.stringify(week) !== JSON.stringify(a.weekly) || maxH !== a.maxHoursPerDay;

  async function put(body: object, done: string) {
    setBusy(true);
    try { const r = await api<AvailabilityView>("PUT", "/v1/me/availability", body); setA(r); setDates(null); toast(done); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); } finally { setBusy(false); }
  }
  const setDay = (d: number, v: null | [number, number]) => setWeek((w) => (w ?? DEFAULT_WEEK).map((x, i) => (i === d ? v : x)));

  return (
    <div className="card stack">
      <div className="row-between"><h2>Availability</h2><span className={`stamp ${a.pausedNow ? "pending" : "approved"}`}>{a.pausedNow ? "Paused" : "Taking work"}</span></div>
      <p className="muted small">Pause when you don't want new work, for a day or longer. While paused you get no job alerts and nothing is applied for you. You can still apply yourself, and jobs you're already booked for go ahead.</p>

      {a.paused ? (
        <div className="banner info stack-sm">
          <b>{pauseText(a)}</b>
          <div className="row wrap"><button className="btn secondary sm" disabled={busy} onClick={() => put({ pause: { mode: "off" } }, "You're taking work again")}>{a.pausedNow ? "Resume now" : "Cancel pause"}</button></div>
        </div>
      ) : dates ? (
        <div className="stack-sm">
          <div className="row wrap">
            <label className="stack-sm"><span className="field-label">From</span><input type="date" className="input" min={lagosToday()} value={dates.from} onChange={(e) => setDates({ ...dates, from: e.target.value })} /></label>
            <label className="stack-sm"><span className="field-label">To (last day)</span><input type="date" className="input" min={dates.from} value={dates.until} onChange={(e) => setDates({ ...dates, until: e.target.value })} /></label>
          </div>
          <div className="row wrap">
            <button className="btn primary sm" disabled={busy || !dates.from || !dates.until} onClick={() => put({ pause: { mode: "dates", ...dates } }, "Pause saved")}>Pause these days</button>
            <button className="btn ghost sm" onClick={() => setDates(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="row wrap">
          <button className="btn secondary sm" disabled={busy} onClick={() => put({ pause: { mode: "today" } }, "Paused for today")}>Pause today</button>
          <button className="btn secondary sm" disabled={busy} onClick={() => setDates({ from: lagosToday(), until: lagosToday() })}>Pause for some days…</button>
          <button className="btn ghost sm" disabled={busy} onClick={() => put({ pause: { mode: "indefinite" } }, "Paused until you turn it back on")}>Pause until I turn it back on</button>
        </div>
      )}

      <label className="toggle-row">
        <span className="grow"><b>Only on certain days and hours</b><span className="muted small">Alerts and automatic offers only for jobs that fit inside these hours.</span></span>
        <input type="checkbox" role="switch" className="switch" checked={!!week} onChange={(e) => setWeek(e.target.checked ? DEFAULT_WEEK : null)} />
      </label>
      {week && (
        <div className="week-grid">
          {WEEK_ORDER.map((d) => {
            const w = week[d];
            return (
              <div key={d} className="week-row">
                <label className="row"><input type="checkbox" checked={!!w} onChange={(e) => setDay(d, e.target.checked ? [8, 18] : null)} /> <span>{DAY_NAMES[d]}</span></label>
                {w ? (
                  <span className="row">
                    <select className="input sm" aria-label={`${DAY_NAMES[d]} from`} value={w[0]} onChange={(e) => setDay(d, [Number(e.target.value), Math.max(Number(e.target.value) + 1, w[1])])}>
                      {HOURS.slice(0, 24).map((h) => <option key={h} value={h}>{hh(h)}</option>)}
                    </select>
                    <span className="muted">to</span>
                    <select className="input sm" aria-label={`${DAY_NAMES[d]} until`} value={w[1]} onChange={(e) => setDay(d, [w[0], Number(e.target.value)])}>
                      {HOURS.filter((h) => h > w[0]).map((h) => <option key={h} value={h}>{hh(h)}</option>)}
                    </select>
                  </span>
                ) : <span className="muted small">Not working</span>}
              </div>
            );
          })}
        </div>
      )}
      <label className="stack-sm">
        <span className="field-label">Most hours of work a day</span>
        <select className="input" value={maxH ?? ""} onChange={(e) => setMaxH(e.target.value ? Number(e.target.value) : null)}>
          <option value="">No limit</option>
          {[4, 5, 6, 7, 8, 9, 10, 11, 12, 14].map((h) => <option key={h} value={h}>{h} hours</option>)}
        </select>
        <span className="muted small">We stop alerts and automatic offers for a day once your bookings would go past this.</span>
      </label>
      {dirty && <button className="btn primary sm" disabled={busy} onClick={() => put({ weekly: week, maxHoursPerDay: maxH }, "Working hours saved")}>Save working hours</button>}

      <div className="stack-sm">
        <span className="field-label">Already booked</span>
        {a.booked.length === 0 ? <span className="muted small">Nothing booked yet.</span> : (
          <ul className="plain-list small">
            {a.booked.map((d) => <li key={d.date}><b>{d.label}</b> · {d.hours} h: {d.jobs.map((j) => `${j.title} (${j.when})`).join(", ")}</li>)}
          </ul>
        )}
        <span className="muted small">You can't be booked for two jobs at the same time. Between two on-site jobs we keep {a.travelBufferMin} minutes to travel.</span>
      </div>
    </div>
  );
}
