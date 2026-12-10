import { useState } from "react";
import { api, ApiError, when } from "./api";

/** A request to move a day to another time. Both sides must agree before the day moves. */
export interface RescheduleInfo {
  id: string; status: "pending" | "accepted" | "declined" | "withdrawn" | "expired"; byMe: boolean; proposedBy: "worker" | "hirer";
  oldStart: string; newStart: string; reason: string; declineNote: string | null; expiresAt: string; decidedAt: string | null;
}

/** "YYYY-MM-DDTHH:mm" in local time, for <input type="datetime-local">. */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** Shown on the shift screen and on Work/Visits cards: what's been asked, and the answer buttons for the other side. */
export function RescheduleNotice({ r, other, onChange, toast, compact }: {
  r: RescheduleInfo; other: string; onChange: () => void; toast: (m: string) => void; compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  async function go(path: string, body: unknown, ok: string) {
    setBusy(true);
    try { await api("POST", path, body); toast(ok); onChange(); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Something went wrong"); }
    finally { setBusy(false); }
  }
  const move = <><s className="muted">{when(r.oldStart)}</s> → <b>{when(r.newStart)}</b></>;

  if (r.status === "pending" && r.byMe) {
    return (
      <div className="banner info stack-tight" role="status">
        <span>You asked to move this day: {move}. Waiting for {other} to agree. Until then the original time stands.</span>
        <span className="row wrap"><span className="small muted">Expires {when(r.expiresAt)}</span>
          <button className="linklike small" disabled={busy} onClick={() => go(`/v1/reschedules/${r.id}/withdraw`, undefined, "Request withdrawn. The original time stands")}>Withdraw request</button></span>
      </div>
    );
  }
  if (r.status === "pending") {
    return (
      <div className="card stack reschedule-ask" role="alertdialog" aria-label="Request to move this day">
        <b>{other} asks to move this day</b>
        <p className="small">{move}</p>
        <p className="small">"{r.reason}"</p>
        {!compact && <p className="small muted">If you accept, the day moves and the clock-in time changes for both of you. If you keep the original time, {other} can still cancel the day. Answer by {when(r.expiresAt)}.</p>}
        {declining ? (
          <div className="stack-tight">
            <input className="input" placeholder="Optional: why the original time is better" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note for keeping the original time" />
            <div className="row"><button className="btn secondary grow" disabled={busy} onClick={() => go(`/v1/reschedules/${r.id}/respond`, { action: "decline", note: note.trim() || undefined }, "Kept the original time. We've told " + other)}>Keep original time</button>
              <button className="btn ghost" onClick={() => setDeclining(false)}>Back</button></div>
          </div>
        ) : (
          <div className="row wrap">
            <button className="btn primary grow" disabled={busy} onClick={() => go(`/v1/reschedules/${r.id}/respond`, { action: "accept" }, "Day moved to " + when(r.newStart))}>Accept new time</button>
            <button className="btn ghost" disabled={busy} onClick={() => setDeclining(true)}>Keep original</button>
          </div>
        )}
      </div>
    );
  }
  const by = r.byMe ? other : "You";
  const text = r.status === "accepted" ? <>Moved to <b>{when(r.newStart)}</b>. {r.byMe ? `${other} agreed.` : "You agreed."}</>
    : r.status === "declined" ? <>{by} kept the original time{r.declineNote ? `: "${r.declineNote}"` : "."}</>
    : r.status === "expired" ? <>The request to move to {when(r.newStart)} wasn't answered in time. The original time stands.</>
    : <>The request to move this day was withdrawn.</>;
  return <p className={`banner ${r.status === "accepted" ? "ok" : "warn"} small`}>{text}</p>;
}

/** "Can't make it?": move the day (both must agree) or cancel it. Moving is offered first. */
export function CantMakeIt({ shiftId, dayIndex, scheduledStart, other, worker, canReschedule, reschedulesLeft, onDone, toast }: {
  shiftId: string; dayIndex: number; scheduledStart: string; other: string; worker: boolean; canReschedule: boolean; reschedulesLeft: number;
  onDone: () => void; toast: (m: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"move" | "cancel">(canReschedule ? "move" : "cancel");
  const [at, setAt] = useState(() => localInput(new Date(Math.max(new Date(scheduledStart).getTime(), Date.now() + 60 * 60_000) + 2 * 3_600_000)));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) return <button className="btn ghost" onClick={() => setOpen(true)}>Can't make it? Change time or cancel</button>;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === "move") {
        await api("POST", `/v1/shifts/${shiftId}/reschedule`, { startsAt: new Date(at).toISOString(), reason });
        toast(`Request sent. ${other} needs to agree before the day moves`);
      } else {
        await api("POST", `/v1/shifts/${shiftId}/cancel`, { reason });
        toast("Day cancelled. We've told " + other);
      }
      setOpen(false);
      onDone();
    } catch (x) { toast((x as ApiError).problem?.title ?? "Something went wrong"); } finally { setBusy(false); }
  }
  const minAt = localInput(new Date(Date.now() + 65 * 60_000));
  return (
    <form className="card stack" onSubmit={submit}>
      <b>Day {dayIndex + 1} · {when(scheduledStart)}</b>
      <div className="seg" role="group" aria-label="Move or cancel">
        <button type="button" aria-pressed={mode === "move"} disabled={!canReschedule} onClick={() => setMode("move")}>Move to another time</button>
        <button type="button" aria-pressed={mode === "cancel"} onClick={() => setMode("cancel")}>Cancel this day</button>
      </div>
      {mode === "move" ? (
        <>
          <label className="field"><span>New date and time</span>
            <input className="input" type="datetime-local" value={at} min={minAt} onChange={(e) => setAt(e.target.value)} required /></label>
          <label className="field"><span>Why do you need to move it?</span>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. My child is unwell this morning" /></label>
          <p className="small muted">{other} gets a text and must accept before the day moves. Until then the original time stands. {reschedulesLeft < 3 ? `${reschedulesLeft} move${reschedulesLeft === 1 ? "" : "s"} left for this day.` : ""}</p>
        </>
      ) : (
        <>
          <label className="field"><span>Why are you cancelling day {dayIndex + 1}?</span>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></label>
          <p className="small muted">{worker ? "Cancelling less than 12 hours before the start counts against your reliability. Moving the day doesn't." : "Money for this day comes back to your wallet when the booking ends."} {other} gets a text.</p>
        </>
      )}
      {!canReschedule && <p className="small muted">This day can't be moved again{reschedulesLeft === 0 ? " (moved 3 times already)" : " while a request to move it is open"}.</p>}
      <div className="row">
        <button className={`btn ${mode === "move" ? "primary" : "danger"} grow`} disabled={busy || reason.trim().length < 5 || (mode === "move" && !at)}>{mode === "move" ? `Ask ${other} to move it` : "Cancel this day"}</button>
        <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Keep it</button>
      </div>
    </form>
  );
}
