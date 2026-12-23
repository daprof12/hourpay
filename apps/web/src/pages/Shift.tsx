import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Loading } from "../Loading";
import { BackButton } from "../Back";
import { api, ApiError, naira } from "../api";
import { useApp, usePosition } from "../App";
import { contactsLine, HoldSos } from "../Safety";
import { CantMakeIt, RescheduleNotice, type RescheduleInfo } from "../Reschedule";
import { SettleCash, type DirectPay } from "../SettleCash";
import { AddMedia, BeforeAfter, MediaGrid, removeMedia, type MediaItem } from "../Media";

interface Day { id: string; dayIndex: number; scheduledStart: string; status: string; clockInAt: string | null; clockOutAt: string | null; billableMinutes: number | null }
interface ShiftDetail {
  id: string; role: "worker" | "hirer"; status: string; dayIndex: number; days: number;
  scheduledStart: string; clockInAt: string | null; clockOutAt: string | null; billableMinutes: number | null;
  job: { title: string; skill: string; area: string; city: string; address: string | null; highSafety: boolean };
  other: { role: string; name: string }; rateKobo: number; hoursPerDay: number; payType?: string;
  fees: { workerBps: number; employerBps: number };
  handshake: { id: string; status: string } | null;
  cancelled: { by: "worker" | "hirer"; reason: string; at: string } | null;
  safetyCheck: { askedAt: string; escalated: boolean } | null;
  canCancel: boolean; canReportNoShow: boolean;
  reschedule: RescheduleInfo | null; canReschedule: boolean; reschedulesLeft: number;
  sharing: { contacts: { name: string; relation: string | null }[]; live: boolean; lastSeenAt: string | null } | null;
  timeline: Day[];
  payment: { method: "wallet" } | DirectPay;
  proofRequired: boolean;
  media: { job: MediaItem[]; day: MediaItem[]; locked: boolean; canAdd: ("before" | "after" | "issue")[] };
}

/**
 * Photos and videos of the work: what the hirer showed in the job, how it was before, how the worker left it, and any
 * problem either side wants support to see. Easy to compare, and kept for the record once there's a dispute.
 */
function WorkProof({ s, onChange, toast }: { s: ShiftDetail; onChange: () => void; toast: (t: string) => void }) {
  const worker = s.role === "worker";
  const m = s.media;
  const of = (stage: string) => m.day.filter((x) => x.stage === stage);
  const [before, after, issue] = [of("before"), of("after"), of("issue")];
  const mine = (x: MediaItem) => !m.locked && x.by.role === s.role;
  const remove = (x: MediaItem) => window.confirm("Remove this file?") && removeMedia(x).then(onChange, () => toast("Couldn't remove it"));
  const needAfter = worker && s.proofRequired && s.status === "in_progress" && !after.some((x) => x.by.role === "worker" && x.kind !== "file");
  if (!m.job.length && !m.day.length && !m.canAdd.length) return null;
  return (
    <div className="card stack" aria-label="Photos and proof">
      <div className="row-between"><b>Photos and proof</b>{m.locked && <span className="stamp pending">Kept for the record</span>}</div>
      {s.proofRequired && <p className={`banner ${needAfter ? "warn" : "info"} small`}>{worker
        ? "This hirer asked for proof: add at least one photo or video of the finished work before you clock out."
        : "You asked for proof: the worker adds photos or a video of the finished work before clocking out."}</p>}
      {m.job.length > 0 && <div className="stack-sm"><span className="small muted">From the job post</span><MediaGrid items={m.job} /></div>}
      <BeforeAfter before={before} after={after} showWho onRemove={(x) => mine(x) && remove(x)} />
      {m.canAdd.includes("before") && <AddMedia target="shift" id={s.id} stage="before" capture label={worker ? "Add before photos or video" : "Add photos of how it is now"} caption="Note (optional), e.g. Crack on the left wall" onAdded={() => { toast("Added"); onChange(); }} />}
      {m.canAdd.includes("after") && <AddMedia target="shift" id={s.id} stage="after" capture label="Add after photos or video" caption="Note (optional), e.g. New pipe fitted, no leak" onAdded={() => { toast("Added"); onChange(); }} />}
      {(issue.length > 0 || m.canAdd.includes("issue")) && (
        <div className="stack-sm">
          <b className="small">Issues</b>
          <MediaGrid items={issue} showWho onRemove={(x) => mine(x) && remove(x)} empty="Nothing reported." />
          {m.canAdd.includes("issue") && <AddMedia target="shift" id={s.id} stage="issue" capture label={s.status === "disputed" ? "Add evidence for support" : "Show a problem"} caption="What does it show? e.g. Tap still drips" onAdded={() => { toast("Added. Support sees it with the dispute"); onChange(); }} />}
          {m.canAdd.includes("issue") && <p className="small muted">{s.status === "disputed" ? "Support decides using everything here: the job post, before, after and both sides' evidence." : "If something isn't right, add photos or a video first, then dispute. Support sees all of it."}</p>}
        </div>
      )}
    </div>
  );
}

const isDev = import.meta.env.DEV;
const hm = (min: number) => `${Math.floor(min / 60)}:${String(Math.floor(min % 60)).padStart(2, "0")}`;
/**
 * Running clock for the ring. Under 10 h: h:mm:ss, so it visibly ticks from the first second (like the money does).
 * 10–24 h: hh:mm. A day or more (a shift nobody clocked out of): "2d 5h". Always short enough to fit the ring.
 */
const clock = (min: number) => {
  const s = Math.max(0, Math.floor(min * 60));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h >= 10) return `${h}:${String(m).padStart(2, "0")}`;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
};
/** Agreed hours as a duration: "3 h", "7.5 h". */
const hrs = (h: number) => `${Number.isInteger(h) ? h : h.toFixed(1)} h`;
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" }) : "—");
const day = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short" });
const DAY_STAMP: Record<string, [string, string]> = {
  scheduled: ["Upcoming", "pending"], arrived: ["At the door", "pending"], in_progress: ["Live", "live"], awaiting_approval: ["Awaiting approval", "pending"],
  approved: ["Paid", "approved"], disputed: ["On hold", "danger"], cancelled: ["Cancelled", "danger"], no_show: ["No-show", "danger"], left_safely: ["Left safely", "danger"], handshake_failed: ["Not admitted", "danger"], voided: ["Not paid", "danger"],
};

/** The hour ring: time on the clock against the agreed hours for the day. */
function HourRing({ minutes, target, live }: { minutes: number; target: number; live?: boolean }) {
  const C = 2 * Math.PI * 42;
  const frac = Math.min(1, minutes / (target * 60));
  return (
    <svg className="hour-ring" viewBox="0 0 100 100" role="img" aria-label={`${Math.floor(minutes / 60)} hours ${Math.floor(minutes % 60)} minutes of ${target} hours`}>
      <circle cx="50" cy="50" r="42" fill="none" stroke="var(--bg-sunken)" strokeWidth="9" />
      <circle cx="50" cy="50" r="42" fill="none" stroke={frac >= 1 ? "var(--accent)" : "var(--brand)"} strokeWidth="9" strokeDasharray={C} strokeDashoffset={C * (1 - frac)} transform="rotate(-90 50 50)" />
      <text x="50" y="52" textAnchor="middle" fontSize={live && minutes < 600 ? 15 : 17}>{live ? clock(minutes) : minutes >= 1440 ? clock(minutes) : hm(minutes)}</text>
      <text x="50" y="68" textAnchor="middle" fontSize="9" className={frac >= 1 ? "sub over" : "sub"}>{frac >= 1 && live ? `over ${hrs(target)}` : `of ${hrs(target)}`}</text>
    </svg>
  );
}

/** Active shift: hour ring, live earnings, who's following along, the day-by-day timeline, clock out and safety. */
export function ShiftPage() {
  const { id } = useParams();
  const { toast } = useApp();
  const nav = useNavigate();
  const pos = usePosition();
  const [s, setS] = useState<ShiftDetail | null>(null);
  const [err, setErr] = useState("");
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [devMin, setDevMin] = useState(240);
  const load = () => api<ShiftDetail>("GET", `/v1/shifts/${id}`).then(setS).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't load this shift"));

  useEffect(() => {
    load();
    const r = setInterval(load, 30_000);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(r); clearInterval(t); };
  }, [id]);

  // While on shift, share the phone's position about once a minute (only real GPS fixes, never the default).
  const live = s?.status === "in_progress" || s?.status === "arrived";
  useEffect(() => {
    if (!live || s?.role !== "worker" || !pos.real) return;
    const ping = () => api("POST", `/v1/shifts/${id}/ping`, { lat: pos.lat, lng: pos.lng }).catch(() => {});
    ping();
    const i = setInterval(() => { pos.detect(); ping(); }, 60_000);
    return () => clearInterval(i);
  }, [live, s?.role, pos.real, pos.lat, pos.lng, id]);

  if (err) return <div className="empty"><h3>Shift not found</h3><p className="muted">{err}</p><Link className="btn secondary" to="/work">Back to Work</Link></div>;
  if (!s) return <Loading as="detail" />;

  const worker = s.role === "worker";
  const elapsed = s.clockInAt ? Math.max(0, ((s.clockOutAt ? new Date(s.clockOutAt).getTime() : now) - new Date(s.clockInAt).getTime()) / 60_000) : 0;
  const billable = s.billableMinutes ?? Math.min(elapsed, s.hoursPerDay * 60);
  const gross = Math.round((s.rateKobo * billable) / 60);
  const direct = s.payment.method !== "wallet" ? (s.payment as DirectPay) : null;
  const net = worker ? gross - Math.round((gross * s.fees.workerBps) / 10_000) : gross + Math.round((gross * s.fees.employerBps) / 10_000);
  const over = elapsed > s.hoursPerDay * 60;
  const contacts = s.sharing?.contacts ?? [];
  const here = { lat: pos.lat, lng: pos.lng };

  async function act(fn: () => Promise<unknown>, ok: string, then?: () => void) {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      then ? then() : load();
    } catch (x) {
      toast((x as ApiError).problem?.title ?? "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack shift-page">
      <BackButton to="/work" />
      <div className="page-head">
        <div><p className="overline">Day {s.dayIndex + 1} of {s.days}</p><h1>{s.status === "in_progress" ? "On shift" : s.status === "awaiting_approval" ? "Shift done" : s.status === "cancelled" ? "Cancelled" : s.status === "no_show" ? "No-show" : s.status === "scheduled" ? "Upcoming shift" : s.status === "approved" ? "Shift paid" : "Shift"}</h1></div>
        {s.status === "in_progress" && <span className="stamp approved">Clocked in {time(s.clockInAt)}</span>}
      </div>

      <div className="card shift-hero">
        <HourRing minutes={s.clockOutAt && s.billableMinutes != null ? s.billableMinutes : elapsed} target={s.hoursPerDay} live={s.status === "in_progress"} />
        <div className="stack-sm">
          <b>{s.job.title}</b>
          <span className="small muted">{s.other.name} · {s.job.address ?? [...new Set([s.job.area, s.job.city].filter(Boolean))].join(", ")}</span>
          <span className="small">{s.job.skill} · <span className="mono">{s.payType === "fixed" ? `${naira(s.rateKobo)} fixed${s.days > 1 ? ` · ${naira(Math.round(s.rateKobo / s.days))} today` : ""}` : `${naira(s.rateKobo)}/h`}</span> · {s.hoursPerDay} h {s.payType === "fixed" ? "expected" : "agreed"}</span>
          {s.clockInAt && (
            <span className="earned">{worker ? (s.status === "in_progress" ? "Earned so far" : s.status === "approved" ? "You received" : "You'll receive") : (s.status === "in_progress" ? "Cost so far" : s.status === "approved" ? "Paid" : "To pay")} <b className="mono">{naira(Math.floor(net / 100) * 100)}</b></span>
          )}
          {s.clockInAt && <span className="fine">{direct ? (direct.method === "cash" ? "Paid in cash" : "Paid by transfer") + " at the end of the day · " : ""}{worker ? `After the ${s.fees.workerBps / 100}% Hourpay fee` : direct ? "Service fee already paid to Hourpay" : `Including the ${s.fees.employerBps / 100}% service fee`}{s.status === "in_progress" ? " · counted to the nearest 15 min when you clock out" : ""}</span>}
        </div>
      </div>

      {worker && s.safetyCheck && (
        <div className="card stack safety-check" role="alertdialog" aria-labelledby="sc-title">
          <b id="sc-title">Are you safe?</b>
          <p className="small">You're past the {s.hoursPerDay} hours agreed for today.{s.safetyCheck.escalated ? " We didn't hear back, so we've texted your safety contacts and our Safety team is calling you." : " If we don't hear back in 10 minutes we'll alert your safety contacts."}</p>
          <div className="row">
            <button className="btn primary grow" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/safe`), "Thanks. We'll check again in an hour if you're still here")}>I'm safe</button>
            <button className="btn ghost danger-text" onClick={() => setLeaving(true)}>I need to leave</button>
          </div>
        </div>
      )}

      {s.reschedule && s.status === "scheduled" && <RescheduleNotice r={s.reschedule} other={s.other.name} onChange={load} toast={toast} />}
      {s.cancelled && <p className="banner warn">{s.cancelled.by === s.role ? "You cancelled this day" : `Cancelled by the ${s.cancelled.by}`}: {s.cancelled.reason}</p>}
      {s.status === "no_show" && <p className="banner warn">{worker ? "You didn't clock in for this day, so it isn't paid. If that's wrong, contact support." : "The worker didn't clock in. You're not charged for this day."}</p>}

      {over && s.status === "in_progress" && <p className="banner warn">You've passed the {s.hoursPerDay} hours agreed for today. {s.payType === "fixed" ? "The price is fixed, so take the time you need to finish well." : "Extra time isn't paid unless the hirer agrees a new booking."}</p>}

      {worker && live && (contacts.length
        ? <p className="banner info"><span aria-hidden="true">◎</span> Sharing your location with <b>{contactsLine(contacts)}</b> until you clock out.{!pos.real && " Turn on location so they see where you are, not just the job's area."}</p>
        : <p className="banner warn">No one is following this shift. <Link to="/me#safety-contacts">Add a safety contact</Link> so someone you trust knows where you are.</p>)}

      {s.status === "arrived" && s.handshake && <Link className="btn accent" to={`/handshake/${s.handshake.id}`}>{worker ? "Open the Door Handshake" : "Confirm who's at your door"}</Link>}

      {s.timeline.length > 0 && (
        <div className="timeline" aria-label="Days on this booking">
          {s.timeline.map((d) => {
            const [label, tone] = DAY_STAMP[d.status] ?? [d.status, "pending"];
            return (
              <div key={d.id} className={`tl-row ${d.id === s.id ? "current" : ""}`}>
                <span>{day(d.scheduledStart)}{d.id === s.id && <span className="sr-only"> (this shift)</span>}</span>
                <span className="mono">{d.clockInAt ? `${time(d.clockInAt)} → ${time(d.clockOutAt)}` : time(d.scheduledStart)}</span>
                {d.id === s.id || d.status === "scheduled"
                  ? <span className={`stamp ${tone}`}>{label}</span>
                  : <Link className={`stamp ${tone}`} to={`/shift/${d.id}`} aria-label={`Open ${day(d.scheduledStart)}: ${label}`}>{label}</Link>}
              </div>
            );
          })}
        </div>
      )}

      <WorkProof s={s} onChange={load} toast={toast} />

      {worker && s.status === "in_progress" && (
        <div className="stack">
          {isDev && <label className="field small"><span>Demo: minutes worked</span><input className="input mono" type="number" value={devMin} onChange={(x) => setDevMin(Number(x.target.value))} /></label>}
          <button className="btn primary lg" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/clock-out`, { ...here, devWorkedMinutes: isDev ? devMin : undefined }), direct ? "Clocked out. Collect your pay before you leave" : "Clocked out. Waiting for the hirer to approve")}>Clock out</button>
        </div>
      )}
      {worker && live && (leaving
        ? (
          <div className="card stack leave-card" role="alertdialog" aria-label="Leave safely">
            <b>Leave now?</b>
            <p className="small">Walk away first, then we'll handle the rest. There's no penalty and no rating. {contacts.length ? `${contactsLine(contacts)} will get a text with your location, and o` : "O"}ur Safety team will call you.</p>
            <div className="row">
              <button className="btn danger grow" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/leave-safely`, here), "You're out. No penalty. Our Safety team will call you", () => nav("/work"))}>Yes, I'm leaving</button>
              <button className="btn ghost" onClick={() => setLeaving(false)}>Stay</button>
            </div>
          </div>
        )
        : <button className="btn ghost danger-text" onClick={() => setLeaving(true)}>I feel unsafe · leave safely</button>)}

      {direct && <SettleCash s={s} p={direct} busy={busy} act={act} />}
      {!direct && s.status === "awaiting_approval" && worker && <p className="banner info">Clocked out at {time(s.clockOutAt)}. {s.other.name} approves the hours, then the money lands in your wallet. <Link to="/work">Go to Work</Link></p>}
      {!direct && s.status === "awaiting_approval" && !worker && (
        <div className="card stack">
          <b>{(billable / 60).toFixed(2).replace(/\.?0+$/, "")} h worked · {time(s.clockInAt)} → {time(s.clockOutAt)}</b>
          <p className="small muted">Approve to pay {s.other.name.replace(/.$/, "")}. If the hours are wrong, dispute and support will call you both. Payment is held until it's settled.</p>
          <div className="row">
            <button className="btn primary grow" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/approve`), "Approved. The worker has been paid")}>Approve & pay {naira(net)}</button>
            <button className="btn ghost" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/dispute`, { reason: "Hours not as agreed" }), "Payment on hold. Support will contact you")}>Dispute</button>
          </div>
        </div>
      )}
      {s.canReportNoShow && <button className="btn secondary" disabled={busy} onClick={() => window.confirm(`Report that ${s.other.name} didn't come? You won't be charged for this day.`) && act(() => api("POST", `/v1/shifts/${s.id}/no-show`), "No-show recorded. You won't be charged for this day")}>{s.other.name} hasn't arrived</button>}
      {s.canCancel && (
        <CantMakeIt key={s.scheduledStart + String(s.canReschedule)} shiftId={s.id} dayIndex={s.dayIndex} scheduledStart={s.scheduledStart} other={s.other.name} worker={worker}
          canReschedule={s.canReschedule} reschedulesLeft={s.reschedulesLeft} onDone={load} toast={toast} />
      )}
      {!direct && s.status === "approved" && <p className="banner ok">Paid. <Link to="/wallet">See it in your wallet</Link></p>}

      {live && <HoldSos shiftId={s.id} />}
    </section>
  );
}
