import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Loading } from "../Loading";
import { BackButton } from "../Back";
import { api, ApiError, naira, price, runFaceCheck, when, type PayType } from "../api";
import { useApp, usePosition } from "../App";
import { StarInput, StarRow } from "../Stars";
import { contactsLine, HoldSos } from "../Safety";
import { RescheduleNotice, type RescheduleInfo } from "../Reschedule";
import { SettleCash, type DirectPay } from "../SettleCash";
import { CallButton, MessageButton } from "./Messages";
import { Avatar } from "../Avatar";

interface Shift {
  id: string; dayIndex: number; scheduledStart: string; status: string; clockInAt: string | null; clockOutAt: string | null;
  billableMinutes: number | null; autoApproveAt: string | null; handshakeId: string | null; handshakeStatus: string | null;
  reschedule?: RescheduleInfo | null;
  /** Remote work: what the worker did and links to it, sent at clock-out. */
  workLog?: string | null; workLinks?: string[];
  // Cash/transfer days only
  hirerPaidAt?: string | null; workerReceivedAt?: string | null; payProblemAt?: string | null; due?: DirectPay["due"] | null;
}
interface Engagement {
  id: string; role: "worker" | "hirer"; status: string; title: string; categoryName: string; highSafety: boolean;
  area: string; address: string | null; lat: number; lng: number; workMode?: "onsite" | "remote"; paymentRule: string; rateKobo: number; hoursPerDay: number; days: number; payType?: PayType;
  counterparty: { name: string }; shifts: Shift[]; jobId: string; workerId: string;
  paymentMethod?: "wallet" | "cash" | "transfer";
  canReview: boolean; reviewAfter?: "job_end" | null; clockInOpensMin?: number; myReview: { rating: number; comment: string | null } | null; reviewOfMe: { rating: number; comment: string | null } | null;
}

const STATUS_LABEL: Record<string, string> = {
  scheduled: "Scheduled", arrived: "At the door", in_progress: "On shift", awaiting_approval: "Awaiting approval",
  disputed: "On hold", approved: "Paid", left_safely: "Left safely", handshake_failed: "Not admitted", voided: "Not paid (support decision)", cancelled: "Cancelled", no_show: "No-show",
};
const isDev = import.meta.env.DEV;


// ---- Search and filters ----
const OPEN = ["scheduled", "arrived", "in_progress", "awaiting_approval", "disputed"];
const NO_SHOW_MIN = 30; // a hirer can report a no-show this long after the start (matches the API)
const opensAt = (s: Shift, e: Engagement) => new Date(s.scheduledStart).getTime() - (e.clockInOpensMin ?? 60) * 60_000;
const sameDay = (iso: string, now: number) => new Date(iso).toDateString() === new Date(now).toDateString();

type Show = "all" | "needs" | "live" | "today" | "upcoming" | "awaiting" | "hold" | "finished";
const SHOW: { id: Show; label: string }[] = [
  { id: "all", label: "All" }, { id: "needs", label: "Needs you" }, { id: "live", label: "Live" }, { id: "today", label: "Today" },
  { id: "upcoming", label: "Upcoming" }, { id: "awaiting", label: "Awaiting approval" }, { id: "hold", label: "On hold" }, { id: "finished", label: "Finished" },
];

/** What a booking needs from me right now (empty: nothing). */
function needsYou(e: Engagement, now: number): string[] {
  const out: string[] = [];
  for (const s of e.shifts) {
    if (s.status === "scheduled" && s.reschedule?.status === "pending" && !s.reschedule.byMe) out.push("Answer new time");
    if (s.status === "arrived") out.push(e.role === "hirer" ? "Someone's at your door" : "Waiting at the door");
    const direct = e.paymentMethod && e.paymentMethod !== "wallet";
    if (e.role === "hirer" && s.status === "awaiting_approval") out.push(direct ? (s.hirerPaidAt ? "" : "Pay the worker") : "Approve hours");
    if (e.role === "worker" && direct && s.status === "awaiting_approval") out.push("Confirm you were paid");
    if (e.role === "hirer" && s.status === "scheduled" && s.reschedule?.status !== "pending" && now > new Date(s.scheduledStart).getTime() + NO_SHOW_MIN * 60_000) out.push("Worker is late");
    if (e.role === "worker" && s.status === "scheduled" && now >= opensAt(s, e) && sameDay(s.scheduledStart, now)) out.push("Clock in");
  }
  if (e.canReview && !e.myReview) out.push("Leave a review");
  return [...new Set(out)].filter(Boolean);
}
function matches(e: Engagement, show: Show, now: number) {
  const st = e.shifts.map((s) => s.status);
  const finished = !st.some((x) => OPEN.includes(x));
  switch (show) {
    case "all": return true;
    case "needs": return needsYou(e, now).length > 0;
    case "live": return st.some((x) => x === "arrived" || x === "in_progress");
    case "today": return e.shifts.some((s) => OPEN.includes(s.status) && sameDay(s.scheduledStart, now));
    case "upcoming": return e.shifts.some((s) => s.status === "scheduled" && new Date(s.scheduledStart).getTime() > now);
    case "awaiting": return st.includes("awaiting_approval");
    case "hold": return st.includes("disputed");
    case "finished": return finished;
  }
}
/** Live first, then what needs you, then by the next day to come; finished bookings last. */
function rank(e: Engagement, now: number): [number, number] {
  const st = e.shifts.map((s) => s.status);
  const next = e.shifts.filter((s) => OPEN.includes(s.status)).map((s) => new Date(s.scheduledStart).getTime());
  if (st.some((x) => x === "arrived" || x === "in_progress")) return [0, 0];
  if (needsYou(e, now).length) return [1, Math.min(...next, now)];
  if (next.length) return [2, Math.min(...next)];
  return [3, -Math.max(...e.shifts.map((s) => new Date(s.scheduledStart).getTime()))];
}

export function Work() {
  const [list, setList] = useState<Engagement[] | null>(null);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const show = (params.get("show") as Show) || "all";
  // Find Work mode shows the jobs I'm doing; Hire mode shows the visits to me.
  const { mode } = useApp();
  const role = mode === "hire" ? "hirer" : "worker";
  const [now, setNow] = useState(Date.now());
  const load = () => api<Engagement[]>("GET", "/v1/engagements").then(setList);
  useEffect(() => { load(); const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const set = (k: string, v: string, dflt: string) => setParams((p) => { const n = new URLSearchParams(p); if (v === dflt) n.delete(k); else n.set(k, v); return n; }, { replace: true });
  useEffect(() => { const t = setTimeout(() => set("q", q.trim(), ""), 250); return () => clearTimeout(t); }, [q]);

  const byRole = (list ?? []).filter((e) => e.role === role);
  const term = q.trim().toLowerCase();
  const searched = byRole.filter((e) => !term || [e.title, e.counterparty.name, e.categoryName, e.address, e.area].join(" ").toLowerCase().includes(term));
  const counts = useMemo(() => Object.fromEntries(SHOW.map((s) => [s.id, searched.filter((e) => matches(e, s.id, now)).length])), [searched, now]);
  const shown = searched.filter((e) => matches(e, show, now)).sort((a, b) => { const x = rank(a, now), y = rank(b, now); return x[0] - y[0] || x[1] - y[1]; });
  const filtered = show !== "all" || !!term;

  const liveShift = byRole.flatMap((e) => e.shifts).find((s) => ["arrived", "in_progress"].includes(s.status));
  return (
    <section>
      <div className="page-head"><h1>Visits & shifts</h1></div>
      {byRole.length > 0 && (
        <div className="stack-tight work-filters">
          <input className="input" type="search" placeholder="Search job, person, trade or address" value={q} onChange={(x) => setQ(x.target.value)} aria-label="Search visits and shifts" />
          <div className="filter-chips" role="group" aria-label="Filter by status">
            {SHOW.filter((s) => s.id === "all" || s.id === show || counts[s.id] > 0).map((s) => (
              <button key={s.id} className="fchip" aria-pressed={show === s.id} onClick={() => set("show", s.id, "all")}>
                {s.label}{s.id !== "all" ? ` · ${counts[s.id]}` : ""}
              </button>
            ))}
          </div>
        </div>
      )}
      {liveShift && (
        <div className="card live-strip">
          <span><span className="stamp approved">{liveShift.status === "arrived" ? "At the door" : "On shift"}</span> You have a shift running.</span>
          <Link className="btn primary sm" to={`/shift/${liveShift.id}`}>Open shift</Link>
        </div>
      )}
      {list && byRole.length === 0 && (
        <div className="empty">{role === "worker"
          ? <><h3>No confirmed work yet</h3><p className="muted">Once a hirer accepts your offer, your shifts show up here with clock-in, earnings and safety tools.</p></>
          : <><h3>No visits booked yet</h3><p className="muted">Once you accept a worker, their visits show up here with the door check, live shift and approvals.</p></>}</div>
      )}
      {byRole.length > 0 && filtered && shown.length === 0 && (
        <div className="empty"><h3>Nothing matches</h3><p className="muted">Try another word or filter.</p>
          <button className="btn secondary" onClick={() => { setQ(""); setParams(new URLSearchParams(), { replace: true }); }}>Clear search and filters</button></div>
      )}
      {filtered && shown.length > 0 && <p className="small muted" aria-live="polite">{shown.length} of {byRole.length} booking{byRole.length === 1 ? "" : "s"}</p>}
      <div className="list">{shown.map((e) => <EngagementCard key={e.id} e={e} onChange={load} now={now} />)}</div>
    </section>
  );
}

function EngagementCard({ e, onChange, now }: { e: Engagement; onChange: () => void; now: number }) {
  const needs = needsYou(e, now);
  const [qr, setQr] = useState<{ code: string; expiresInSec: number } | null>(null);
  useEffect(() => {
    if (!qr) return;
    const t = setTimeout(() => api("GET", `/v1/engagements/${e.id}/qr`).then(setQr), qr.expiresInSec * 1000);
    return () => clearTimeout(t);
  }, [qr, e.id]);
  return (
    <div className="card stack">
      <div className="eng-head">
        <p className="overline">{e.role === "worker" ? `For ${e.counterparty.name}` : `Worker: ${e.counterparty.name}`}</p>
        <span className="eng-actions">
          <MessageButton jobId={e.jobId} workerId={e.role === "hirer" ? e.workerId : undefined} name={e.counterparty.name.split(" ")[0]} compact />
          {e.status !== "cancelled" && <CallButton engagementId={e.id} name={e.counterparty.name.split(" ")[0]} compact />}
        </span>
        <div className="eng-body">
          <h3>{e.title}</h3>
          {(needs.length > 0 || (e.paymentMethod && e.paymentMethod !== "wallet") || e.highSafety) && (
            <p className="chips">
              {needs.map((n) => <span key={n} className="stamp pending">{n}</span>)}
              {e.paymentMethod && e.paymentMethod !== "wallet" && <span className="stamp cash">{e.paymentMethod === "cash" ? "Cash" : "Transfer"}</span>}
              {e.highSafety && <span className="chip">Safety-checked</span>}
            </p>
          )}
          <p className="muted small">{e.categoryName} · <span className="mono">{price(e.rateKobo, e.payType)}</span> · {e.hoursPerDay} h/day</p>
        </div>
      </div>
      <p className="small">{e.workMode === "remote" ? "💻 Remote · done online. Share files and links in Messages" : <>📍 {e.address}</>}</p>
      {e.role === "hirer" && e.workMode !== "remote" && (
        <div className="qr-box">
          {qr ? <><span className="lbl">Clock-in code</span><span className="mono big">{qr.code}</span><span className="muted small">changes in {qr.expiresInSec}s</span></>
            : <button className="btn ghost" onClick={() => api("GET", `/v1/engagements/${e.id}/qr`).then(setQr)}>Show clock-in code for the worker</button>}
        </div>
      )}
      <ol className="shifts">{e.shifts.map((s) => <ShiftRow key={s.id} s={s} e={e} onChange={onChange} now={now} />)}</ol>
      <ReviewBox e={e} onChange={onChange} />
    </div>
  );
}

/**
 * After a paid shift, each side rates the other. A worker's ratings and the jobs behind them become their public
 * portfolio, so this is how good work gets seen.
 */
function ReviewBox({ e, onChange }: { e: Engagement; onChange: () => void }) {
  const { toast } = useApp();
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState(e.myReview?.rating ?? 0);
  const [comment, setComment] = useState(e.myReview?.comment ?? "");
  const [busy, setBusy] = useState(false);
  const who = e.counterparty.name.split(" ")[0];
  if (!e.canReview && !e.myReview && !e.reviewOfMe) {
    return e.reviewAfter === "job_end" ? <p className="small muted">You can rate {who} after the last day of this job.</p> : null;
  }

  async function save() {
    setBusy(true);
    try {
      await api("POST", `/v1/engagements/${e.id}/review`, { rating, comment: comment.trim() || undefined });
      toast(e.role === "hirer" ? `Thanks. Your review now shows on ${who}'s profile` : "Thanks for your review");
      setEditing(false);
      onChange();
    } catch (x) { toast((x as ApiError).problem?.title ?? "Couldn't save"); } finally { setBusy(false); }
  }

  const form = (
    <div className="review-box stack">
      <b>{e.role === "hirer" ? `How did ${who} do?` : `How was working for ${who}?`}</b>
      <StarInput value={rating} onChange={setRating} label={`Rate ${who}`} />
      <textarea className="input" rows={2} maxLength={500} value={comment} onChange={(x) => setComment(x.target.value)}
        placeholder={e.role === "hirer" ? "What went well? Quality, punctuality, tidiness…" : "Were you paid on time? Was the place safe and ready?"} />
      <p className="muted small">{e.role === "hirer" ? `Shown on ${who}'s public profile next to this job.` : `Helps other workers decide. Shown on ${who}'s profile.`} You can change it for 7 days.</p>
      <div className="row">
        {editing && <button className="btn ghost" onClick={() => setEditing(false)}>Cancel</button>}
        <button className="btn primary grow" disabled={!rating || busy} onClick={save}>{busy ? "Saving…" : "Post review"}</button>
      </div>
    </div>
  );

  return (
    <div className="stack">
      {e.myReview && !editing ? (
        <div className="review-done small">
          <span>Your review: <StarRow rating={e.myReview.rating} /></span>
          {e.myReview.comment && <span className="muted">"{e.myReview.comment}"</span>}
          {e.canReview && <button className="linklike small" onClick={() => setEditing(true)}>Change</button>}
        </div>
      ) : e.canReview ? form : null}
      {e.reviewOfMe && (
        <div className="review-done small">
          <span>{who} rated you: <StarRow rating={e.reviewOfMe.rating} /></span>
          {e.reviewOfMe.comment && <span className="muted">"{e.reviewOfMe.comment}"</span>}
        </div>
      )}
    </div>
  );
}

function ShiftRow({ s, e, onChange, now }: { s: Shift; e: Engagement; onChange: () => void; now: number }) {
  const { toast } = useApp();
  const nav = useNavigate();
  const pos = usePosition();
  const [qrCode, setQrCode] = useState("");
  const [atJob, setAtJob] = useState(!pos.real && isDev);
  const [devMin, setDevMin] = useState(240);
  const remote = e.workMode === "remote";
  const [log, setLog] = useState("");
  const [disputing, setDisputing] = useState(false);
  // Remote work is usually disputed over what was delivered; on-site over hours or how the job was done.
  const DISPUTE_REASONS = remote
    ? ["Work not delivered", "Work not what we agreed", "Hours not as agreed"]
    : ["Hours not as agreed", "Work not done properly", "Worker left early"];
  const [links, setLinks] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const here = atJob ? { lat: e.lat, lng: e.lng, accuracyM: 10 } : { lat: pos.lat, lng: pos.lng, accuracyM: Math.round(pos.accuracy) };

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setErr("");
    setBusy(true);
    try {
      await fn();
      if (ok) toast(ok);
      onChange();
    } catch (x) {
      setErr((x as ApiError).problem?.title ?? "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const arrive = () => act(async () => {
    const r = await api<{ status: string; handshake?: { id: string } }>("POST", `/v1/shifts/${s.id}/arrive`, remote ? {} : { ...here, qrCode: qrCode || undefined });
    if (remote) { toast("Clocked in. Your hirer can see you've started"); return; }
    if (r.handshake) nav(`/handshake/${r.handshake.id}`);
    else { toast("Clocked in. Have a good shift"); nav(`/shift/${s.id}`); }
  });

  return (
    <li className={`shift ${s.status}`}>
      <div className="row-between">
        <div><b>Day {s.dayIndex + 1}</b> <span className="muted small">{when(s.scheduledStart)}</span></div>
        <span className={`stamp ${s.status === "approved" ? "approved" : ["disputed", "handshake_failed", "cancelled", "no_show"].includes(s.status) ? "danger" : "pending"}`}>{STATUS_LABEL[s.status] ?? s.status}</span>
      </div>
      {s.status === "scheduled" && s.reschedule && <RescheduleNotice r={s.reschedule} other={e.counterparty.name.split(" ")[0]} onChange={onChange} toast={toast} compact />}
      {s.status !== "approved" && <Link className="small" to={`/shift/${s.id}`}>{s.status === "in_progress" ? "Open live shift: timer, earnings, safety →" : s.status === "scheduled" ? (e.role === "hirer" ? "Details, change time, cancel or report a no-show →" : "Details, change time or cancel →") : ["awaiting_approval", "disputed"].includes(s.status) ? "Before and after photos, report a problem with evidence →" : "Shift details →"}</Link>}
      {s.billableMinutes != null && <p className="small mono">{(s.billableMinutes / 60).toFixed(2)} h billable{s.autoApproveAt && s.status === "awaiting_approval" ? (e.paymentMethod && e.paymentMethod !== "wallet" ? ` · closes as paid ${when(s.autoApproveAt)}` : ` · auto-pays ${when(s.autoApproveAt)}`) : ""}</p>}

      {e.role === "worker" && s.status === "scheduled" && now < opensAt(s, e) && (
        <p className="small muted">Clock-in opens {when(new Date(opensAt(s, e)).toISOString())}, an hour before the start.</p>
      )}
      {e.role === "worker" && s.status === "scheduled" && now >= opensAt(s, e) && (
        <div className="stack">
          {remote ? <p className="small muted">Remote work: no location or door check. Clock in when you start, and say what you did when you clock out.</p> : <>
          {isDev && <label className="check"><input type="checkbox" checked={atJob} onChange={(x) => setAtJob(x.target.checked)} /> Demo: pretend I'm at the job location</label>}
          {!e.highSafety && <input className="input mono" inputMode="numeric" maxLength={6} placeholder="Hirer's 6-digit code (optional)" value={qrCode} onChange={(x) => setQrCode(x.target.value.replace(/\D/g, ""))} />}
          </>}
          <button className="btn primary lg" disabled={busy} onClick={arrive}>{remote ? "Start work · clock in" : "I've arrived · clock in"}</button>
        </div>
      )}
      {s.status === "arrived" && s.handshakeId && <Link className="btn accent" to={`/handshake/${s.handshakeId}`}>{e.role === "hirer" ? "Confirm who's at your door" : "Waiting at the door: open handshake"}</Link>}
      {e.role === "worker" && ["arrived", "in_progress"].includes(s.status) && (
        <div className="stack">
          {s.status === "in_progress" && (
            <>
              {isDev && <label className="field small"><span>Demo: minutes worked</span><input className="input mono" type="number" value={devMin} onChange={(x) => setDevMin(Number(x.target.value))} /></label>}
              {remote && <>
                <label className="field"><span>What did you do today?</span>
                  <textarea className="input" rows={3} maxLength={2000} value={log} onChange={(x) => setLog(x.target.value)} placeholder="e.g. Finished the login and home screens; started the wallet screen. Next: settings." /></label>
                <label className="field"><span>Links to the work (optional, one per line, https://)</span>
                  <textarea className="input mono small" rows={2} value={links} onChange={(x) => setLinks(x.target.value)} placeholder="https://…" /></label>
              </>}
              <button className="btn primary" disabled={busy || (remote && log.trim().length < 20)} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/clock-out`, remote
                ? { workLog: log.trim(), workLinks: links.split(/\s+/).filter(Boolean), devWorkedMinutes: isDev ? devMin : undefined }
                : { lat: here.lat, lng: here.lng, devWorkedMinutes: isDev ? devMin : undefined }), "Clocked out. Waiting for the hirer to approve")}>{remote ? "Send work log · clock out" : "Clock out"}</button>
            </>
          )}
          {!remote && <button className="btn ghost danger-text" disabled={busy} onClick={() => window.confirm("Leave this job now? There's no penalty. Your safety contacts get a text and our Safety team will call you.") && act(() => api("POST", `/v1/shifts/${s.id}/leave-safely`, { lat: here.lat, lng: here.lng }), "You're out. No penalty. Our Safety team will check in")}>I feel unsafe · leave now</button>}
        </div>
      )}
      {remote && s.workLog && (
        <div className="worklog small">
          <b>{e.role === "hirer" ? "Work log" : "Your work log"}</b>{"\n"}{s.workLog}
          {!!s.workLinks?.length && <>{"\n"}{s.workLinks.map((l) => <span key={l}><a href={l} target="_blank" rel="noopener noreferrer nofollow">{l}</a>{"\n"}</span>)}</>}
        </div>
      )}
      {e.paymentMethod && e.paymentMethod !== "wallet" && s.due && ["awaiting_approval", "disputed"].includes(s.status) && (
        <SettleCash s={{ id: s.id, role: e.role, status: s.status, billableMinutes: s.billableMinutes, clockInAt: s.clockInAt, clockOutAt: s.clockOutAt, other: { name: e.counterparty.name.split(" ")[0] } }}
          p={{ method: e.paymentMethod, confirmHours: 24, hirerPaidAt: s.hirerPaidAt ?? null, workerReceivedAt: s.workerReceivedAt ?? null, payProblemAt: s.payProblemAt ?? null, payProblemUpheld: null, due: s.due }}
          busy={busy} act={(fn, ok) => act(fn, ok)} />
      )}
      {(!e.paymentMethod || e.paymentMethod === "wallet") && e.role === "hirer" && s.status === "awaiting_approval" && (
        <div className="row wrap">
          <button className="btn primary" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/approve`), "Approved. The worker has been paid")}>Approve & pay</button>
          <button className="btn ghost" disabled={busy} aria-expanded={disputing} onClick={() => setDisputing((d) => !d)}>Dispute</button>
        </div>
      )}
      {disputing && e.role === "hirer" && s.status === "awaiting_approval" && (
        <div className="stack-sm">
          <span className="small">What's wrong? Payment is held while support looks into it. <Link to={`/shift/${s.id}`}>Add photos or a video of the problem</Link> so support can see it.</span>
          <div className="row wrap">{DISPUTE_REASONS.map((r) => <button key={r} className="btn ghost sm" disabled={busy} onClick={() => act(() => api("POST", `/v1/shifts/${s.id}/dispute`, { reason: r }), "Payment on hold. Support will contact you").then(() => setDisputing(false))}>{r}</button>)}</div>
        </div>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </li>
  );
}

interface Handshake {
  id: string; shiftId: string; role: "worker" | "hirer"; status: string; expiresAt: string; code: string | null;
  job: { title: string; area: string }; contacts: { name: string; relation: string | null }[];
  worker: { name: string; avatarUrl?: string | null; kycLevel: number; faceCheckedAt: string | null; matchScore: number | null };
  hirer: { name: string; faceCheckedAt: string | null };
}

export function HandshakePage() {
  const { id } = useParams();
  const { toast } = useApp();
  const nav = useNavigate();
  const [h, setH] = useState<Handshake | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const pos = usePosition();
  const load = () => api<Handshake>("GET", `/v1/handshakes/${id}`).then(setH);
  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [id]);
  if (!h) return <Loading as="detail" />;

  async function confirm() {
    setBusy(true);
    try {
      await api("POST", `/v1/handshakes/${h!.id}/confirm`);
      toast("Confirmed. Shift started");
      load();
    } catch (e) {
      setMsg((e as ApiError).problem?.title ?? "Couldn't confirm");
    } finally {
      setBusy(false);
    }
  }
  async function leave() {
    if (!window.confirm("Leave now? There's no penalty and no rating. Our Safety team will call you.")) return;
    setBusy(true);
    try {
      await api("POST", `/v1/shifts/${h!.shiftId}/leave-safely`, { lat: pos.lat, lng: pos.lng });
      toast("You're out. No penalty. Our Safety team will call you");
      nav("/work");
    } finally {
      setBusy(false);
    }
  }
  async function reject() {
    setBusy(true);
    try {
      const r = await api<{ guidance: string }>("POST", `/v1/handshakes/${h!.id}/reject`);
      setMsg(r.guidance);
      load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="handshake">
      <BackButton to="/work" />
      <p className="overline">Door Handshake · {h.job.title}{h.job.area ? `, ${h.job.area}` : ""}</p>
      <h1>{h.status === "verified" ? (h.role === "worker" ? "You're verified. Safe to go in" : "Handshake complete") : h.role === "hirer" ? "Is this the person at your door?" : "Waiting for the hirer to confirm you"}</h1>
      <div className="card id-card">
        <Avatar name={h.worker.name} url={h.worker.avatarUrl} size="xl" />
        <div>
          <h2>{h.worker.name}</h2>
          {h.worker.faceCheckedAt && <p className="small"><span className="stamp approved">Face checked</span> {when(h.worker.faceCheckedAt)}{h.worker.matchScore ? ` · match ${(h.worker.matchScore * 100).toFixed(0)}%` : ""}</p>}
          <p className="small muted">ID verified · Level {h.worker.kycLevel}</p>
        </div>
      </div>

      {h.role === "worker" && (
        <div className="card hirer-check">
          <span className="small muted">Hirer</span>
          <b>{h.hirer.name}</b>
          {h.hirer.faceCheckedAt
            ? <span className="small"><span className="stamp approved">Face verified</span> {new Date(h.hirer.faceCheckedAt).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}</span>
            : <span className="small muted">Hasn't done their face check yet. Don't go in until they have.</span>}
        </div>
      )}

      {h.code && h.status === "waiting_hirer" && (
        <div className="door-code" aria-live="polite">
          <span className="small">{h.role === "worker" ? "Say this code at the door" : "Ask them to say their code. It should be"}</span>
          <span className="mono huge" aria-label={`Code ${h.code.split("").join(" ")}`}>{h.code}</span>
          <span className="fine">Expires {new Date(h.expiresAt).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}</span>
        </div>
      )}

      {h.status === "waiting_hirer" && h.role === "hirer" && (
        <div className="stack">
          <p className="muted">Look at their face and compare it to the photo above. You'll do a quick face check too, so we know it's really you letting them in.</p>
          <button className="btn primary lg block" disabled={busy} onClick={confirm}>Yes, it's them · let them in</button>
          <button className="btn danger block" disabled={busy} onClick={reject}>No, that's not them</button>
        </div>
      )}
      {h.status === "waiting_hirer" && h.role === "worker" && (
        <>
          <p className="banner info">Stay outside until the hirer confirms you on their phone. If anything feels wrong, leave. There's no penalty.</p>
          <button className="btn ghost danger-text" disabled={busy} onClick={leave}>Leave safely</button>
        </>
      )}
      {h.status === "verified" && (
        <div className="stack center-text">
          <span className="stamp approved big">Verified</span>
          <p className="small">Both of you passed a face check and the code matched <span className="mono">{h.code}</span>.</p>
          {h.role === "worker" && h.contacts.length > 0 && <p className="banner info"><span aria-hidden="true">◎</span> {contactsLine(h.contacts)} knows you've started.</p>}
          {h.role === "worker" && h.contacts.length === 0 && <p className="banner warn small">No safety contact is following this shift. <Link to="/me#safety-contacts">Add one</Link></p>}
          <button className="btn primary lg block" onClick={() => nav(`/shift/${h.shiftId}`)}>{h.role === "worker" ? "Start work" : "Go to shift"}</button>
          {h.role === "worker" && <button className="btn ghost danger-text block" disabled={busy} onClick={leave}>Leave safely · no penalty</button>}
        </div>
      )}
      {(h.status === "mismatch" || h.status === "timeout") && <p className="banner danger">{msg || (h.status === "timeout" ? "This handshake expired. The shift wasn't started." : "Not admitted. Our Safety team has been alerted.")}</p>}
      {msg && h.status === "waiting_hirer" && <p className="err">{msg}</p>}
      {["waiting_hirer", "verified"].includes(h.status) && <HoldSos shiftId={h.shiftId} compact />}
      {h.role === "hirer" && h.status === "waiting_hirer" && <p className="fine">Can't do a face check right now? <button className="linklike" onClick={() => runFaceCheck("handshake_hirer", "Confirm it's you letting someone into your home.")}>Try again</button></p>}
    </section>
  );
}
