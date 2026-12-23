import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { Loading } from "./Loading";
import { api, ApiError, when } from "./api";
import { useApp, usePosition } from "./App";
import { fmtPhone } from "./pages/Login";
import { queueSos } from "./Offline";
import { Logo } from "./Logo";

const HOLD_MS = 1500;

/**
 * Hold-for-SOS. Holding for 1.5 s (pointer, or Space/Enter held down) calls 112, alerts the Safety team and texts the
 * user's safety contacts with their location. Holding avoids pocket-dials; a plain "Call 112" link is always beside it.
 * Never gated by face checks or payment.
 */
export function HoldSos({ shiftId, compact }: { shiftId?: string; compact?: boolean }) {
  const pos = usePosition();
  const { toast } = useApp();
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | null>(null);

  function fire() {
    setHolding(false);
    navigator.vibrate?.(200);
    const alert = { shiftId, lat: pos.lat, lng: pos.lng, pressedAt: new Date().toISOString() };
    // No data? 112 still dials. Keep the alert and send it the moment the phone is back online.
    if (!navigator.onLine) { queueSos(alert); toast("No connection: calling 112. We'll alert your contacts once you're back online"); }
    else api<{ contactsNotified: number }>("POST", "/v1/sos", alert)
      .then((r) => toast(r.contactsNotified ? `Safety team and ${r.contactsNotified} contact${r.contactsNotified > 1 ? "s" : ""} alerted` : "Safety team alerted"))
      .catch(() => { queueSos(alert); toast("Couldn't reach Hourpay: calling 112. We'll send the alert when the connection is back"); });
    window.location.href = "tel:112";
  }
  function start() {
    if (timer.current) return;
    setHolding(true);
    timer.current = window.setTimeout(() => { timer.current = null; fire(); }, HOLD_MS);
  }
  function cancel() {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setHolding(false);
  }
  useEffect(() => cancel, []);

  return (
    <div className={`hold-sos ${compact ? "compact" : ""}`} role="region" aria-label="Emergency">
      <button
        className={`sos-hold ${holding ? "holding" : ""}`}
        aria-describedby="sos-hint"
        onPointerDown={(e) => { e.preventDefault(); start(); }}
        onPointerUp={cancel} onPointerLeave={cancel} onPointerCancel={cancel}
        onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); start(); } }}
        onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") cancel(); }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <span className="fill" aria-hidden="true" />
        <span className="sos-lbl">● {holding ? "Keep holding…" : "Hold for SOS · 112"}</span>
      </button>
      <p className="sos-hint" id="sos-hint">
        Hold 1.5 s to call 112 and alert your safety contacts. <a href="tel:112">Call 112 directly</a>
      </p>
    </div>
  );
}

interface Contact { id: string; name: string; phone: string; relation: string | null }

/** My Profile → Safety contacts: up to 3 people who get a text when a shift starts and ends, and straight away on SOS. */
export function SafetyContactsCard() {
  const { toast } = useApp();
  const [list, setList] = useState<Contact[] | null>(null);
  const [max, setMax] = useState(3);
  const [f, setF] = useState({ name: "", phone: "", relation: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api<{ contacts: Contact[]; max: number }>("GET", "/v1/me/safety-contacts").then((r) => { setList(r.contacts); setMax(r.max); });
  useEffect(() => { load(); }, []);
  useEffect(() => {
    // Wait a moment: the profile card above loads separately and would push this one down after we scrolled.
    if (!list || window.location.hash !== "#safety-contacts") return;
    const t = setTimeout(() => document.getElementById("safety-contacts")?.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
    return () => clearTimeout(t);
  }, [!!list]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      await api("POST", "/v1/me/safety-contacts", { name: f.name, phone: f.phone, relation: f.relation || undefined });
      toast(`${f.name.split(" ")[0]} added. We've texted them to let them know`);
      setF({ name: "", phone: "", relation: "" });
      load();
    } catch (x) {
      setErr((x as ApiError).problem?.title ?? "Couldn't add this contact");
    } finally {
      setBusy(false);
    }
  }
  async function remove(c: Contact) {
    if (!confirm(`Remove ${c.name} as a safety contact?`)) return;
    await api("DELETE", `/v1/me/safety-contacts/${c.id}`);
    toast(`${c.name} removed`);
    load();
  }

  return (
    <div className="card stack" id="safety-contacts">
      <div className="row-between"><h2>Safety contacts</h2>{list && <span className="small muted">{list.length} of {max}</span>}</div>
      <p className="muted small">People you trust. When you start a shift they get a text with a private link that shows where you are until you clock out. If you press SOS or Leave safely, they're texted straight away with your location. They don't need the app.</p>
      {list && list.length === 0 && <p className="banner info">Add at least one person, like a sister, friend or partner. It's the fastest way to get help if something goes wrong.</p>}
      {list && list.length > 0 && (
        <ul className="ledger contacts">
          {list.map((c) => (
            <li key={c.id}>
              <span><b>{c.name}</b>{c.relation && <span className="muted"> ({c.relation})</span>}<br /><span className="small mono muted">{fmtPhone(c.phone)}</span></span>
              <button className="btn ghost sm" aria-label={`Remove ${c.name}`} onClick={() => remove(c)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {list && list.length < max && (
        <form className="stack" onSubmit={add}>
          <div className="grid2">
            <label className="field"><span>Name</span><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="off" required /></label>
            <label className="field"><span>Phone</span><input className="input mono" inputMode="tel" placeholder="0803 123 4567" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required /></label>
          </div>
          <label className="field"><span>Who are they to you? <span className="muted">(optional)</span></span><input className="input" placeholder="Sister, friend, husband…" value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })} maxLength={30} /></label>
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn secondary" disabled={busy || f.name.trim().length < 2 || f.phone.replace(/\D/g, "").length < 10}>Add contact</button>
        </form>
      )}
    </div>
  );
}

/** "Name (relation)" for the first contact, plus "and N others". */
export function contactsLine(cs: { name: string; relation: string | null }[]) {
  if (!cs.length) return "";
  const first = `${cs[0].name.split(" ")[0]}${cs[0].relation ? ` (${cs[0].relation})` : ""}`;
  return cs.length === 1 ? first : `${first} and ${cs.length - 1} other${cs.length > 2 ? "s" : ""}`;
}

interface Track {
  worker: string; hirer: string; skill: string; area: string; state: "working" | "finished" | "left_safely" | "over";
  startedAt: string | null; endedAt: string | null;
  location: { lat: number; lng: number; seenAt: string | null; approximate: boolean; mapUrl: string } | null;
  alert: { kind: "sos" | "leave_safely"; at: string } | null;
}

/** Public page a safety contact opens from the SMS. No sign-in. Refreshes every 30 s. */
export function TrackPage() {
  const { token } = useParams();
  const [t, setT] = useState<Track | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    const load = () => api<Track>("GET", `/v1/public/track/${token}`).then(setT).catch((e) => setErr((e as ApiError).problem?.title ?? "This link isn't working"));
    load();
    const i = setInterval(load, 30_000);
    return () => clearInterval(i);
  }, [token]);

  const STATE = {
    working: { label: "On shift now", tone: "approved" },
    finished: { label: "Finished · clocked out", tone: "approved" },
    left_safely: { label: "Left the job early", tone: "danger" },
    over: { label: "Shift over", tone: "pending" },
  } as const;

  return (
    <div className="public">
      <header className="topbar"><span className="logo"><Logo height={26} /></span><span className="overline">Safety link</span></header>
      <main className="public-main track">
      {err && <div className="empty"><h3>Link not found</h3><p className="muted">It may have been mistyped. If you're worried about someone, call them, or call 112.</p></div>}
      {!t && !err && <Loading as="lines" n={3} />}
      {t && (
        <div className="stack">
          {t.alert && (
            <div className="banner danger" role="alert">
              <b>{t.alert.kind === "sos" ? `${t.worker} pressed SOS` : `${t.worker} used Leave safely`}</b> {when(t.alert.at)}. Please call them now. If you can't reach them, call <a href="tel:112">112</a>.
            </div>
          )}
          <div className="card stack">
            <p className="overline">You're {t.worker}'s safety contact</p>
            <h1>{t.worker}</h1>
            <span className={`stamp ${STATE[t.state].tone}`}>{STATE[t.state].label}</span>
            <dl className="receipt-rows">
              <div><dt>Work</dt><dd>{t.skill} for {t.hirer}</dd></div>
              <div><dt>Area</dt><dd>{t.area}</dd></div>
              {t.startedAt && <div><dt>Started</dt><dd>{when(t.startedAt)}</dd></div>}
              {t.endedAt && <div><dt>Ended</dt><dd>{when(t.endedAt)}</dd></div>}
            </dl>
          </div>
          {t.location && (
            <div className="card stack">
              <h2>Where they are</h2>
              <p className="small muted">{t.location.approximate ? "The job's area (their phone hasn't shared a live position yet)." : `Last seen ${t.location.seenAt ? when(t.location.seenAt) : "recently"}.`}</p>
              <a className="btn primary" href={t.location.mapUrl} target="_blank" rel="noopener noreferrer">Open in Maps</a>
            </div>
          )}
          {t.state === "over" && <p className="muted small">Location is hidden once a shift has been over for a while.</p>}
          <p className="fine">Hourpay verifies every worker and hirer with a face check. In an emergency call <a href="tel:112">112</a>; it's free from any phone.</p>
        </div>
      )}
      </main>
    </div>
  );
}
