import { Loading } from "../Loading";
import { AvailabilityCard } from "../Availability";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { amountText, api, ApiError, koboOf, naira, symbolOf } from "../api";
import { useApp } from "../App";
import { BackButton } from "../Back";
import { disablePush, enablePush, pushState, type PushState } from "../push";
import { ago } from "./Messages";

interface Notice { id: string; kind: string; title: string; body: string; link: string | null; channels: string[]; createdAt: string; read: boolean }
interface Prefs {
  push: boolean; chat: boolean; sms: boolean; whatsapp: boolean; quietStart: number; quietEnd: number;
  autoApply: boolean; autoMinRateKobo: number | null; autoMaxKm: number; autoEscrowOnly: boolean; autoDailyCap: number;
}
interface PrefsView extends Prefs { pushDevices: number; jobAlertsPerHour: number; skills: { category: string; name: string; rateKobo: number; radiusKm: number }[] }

const CHANNEL: Record<string, string> = { sms: "SMS", whatsapp: "WhatsApp", push: "push", chat: "chat" };
const ICON: Record<string, string> = { job_alert: "🔔", auto_applied: "⚡", offer: "🤝", booked: "✅", message: "💬", payment: "💳", safety: "🛡" };
const ping = () => window.dispatchEvent(new Event("hp:inbox"));

export function Notifications() {
  const nav = useNavigate();
  const [items, setItems] = useState<Notice[] | null>(null);
  const load = () => api<Notice[]>("GET", "/v1/notifications").then(setItems);
  useEffect(() => { load().catch(() => setItems([])); }, []);
  const unread = items?.filter((n) => !n.read).length ?? 0;
  async function open(n: Notice) {
    if (!n.read) { await api("POST", "/v1/notifications/read", { ids: [n.id] }).catch(() => {}); ping(); }
    if (n.link) nav(n.link); else load();
  }
  return (
    <section>
      <BackButton to="/messages" />
      <div className="page-head">
        <h1>Notifications</h1>
        <div className="row">
          {unread > 0 && <button className="btn ghost sm" onClick={async () => { await api("POST", "/v1/notifications/read", {}); ping(); load(); }}>Mark all read</button>}
          <Link className="btn secondary sm" to="/me?tab=notifications">Settings</Link>
        </div>
      </div>
      {!items && <Loading as="list" n={5} />}
      {items?.length === 0 && <div className="empty"><h3>Nothing yet</h3><p className="muted">Job alerts, offers, bookings, messages and payments show up here.</p></div>}
      <div className="notif-list">
        {items?.map((n) => (
          <button key={n.id} className={`notif-row ${n.read ? "" : "unread"}`} onClick={() => open(n)}>
            <span className={`notif-icon k-${n.kind}`} aria-hidden="true">{ICON[n.kind] ?? "•"}</span>
            <span className="grow">
              <span className="row-between"><b>{n.title}</b><span className="muted small">{ago(n.createdAt)}</span></span>
              <span className="small">{n.body}</span>
              {n.channels.length > 0 && <span className="muted small">Sent by {n.channels.map((c) => CHANNEL[c] ?? c).join(", ")}</span>}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

const hours = Array.from({ length: 24 }, (_, h) => h);
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: React.ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="toggle-row">
      <span className="grow"><b>{label}</b>{hint && <span className="muted small">{hint}</span>}</span>
      <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** inline: shown as the Notifications tab in Me (no back button or page title). */
export function AlertSettings({ inline = false }: { inline?: boolean }) {
  const { toast, me } = useApp();
  const [p, setP] = useState<PrefsView | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [push, setPush] = useState<PushState | "error" | null>(null);
  const [busy, setBusy] = useState(false);
  const [minRate, setMinRate] = useState("");

  useEffect(() => {
    api<PrefsView>("GET", "/v1/me/alert-prefs").then((r) => { setP(r); setSaved(JSON.stringify(strip(r))); setMinRate(r.autoMinRateKobo ? String(r.autoMinRateKobo / 100) : ""); });
    pushState().then(setPush);
  }, []);
  if (!p) return <section>{!inline && <BackButton to="/me" />}<Loading as="form" /></section>;
  const set = (k: Partial<Prefs>) => setP({ ...p, ...k });
  const dirty = JSON.stringify(strip(p)) !== saved;
  const lowestSkillRate = p.skills.length ? Math.min(...p.skills.map((s) => s.rateKobo)) : null;

  async function save() {
    setBusy(true);
    try {
      const body = { ...strip(p!), autoMinRateKobo: minRate ? koboOf(minRate) : null };
      const r = await api<Prefs>("PUT", "/v1/me/alert-prefs", body);
      setP({ ...p!, ...r });
      setSaved(JSON.stringify(strip({ ...p!, ...r })));
      toast("Alert settings saved");
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); } finally { setBusy(false); }
  }
  async function turnOnPush() {
    const r = await enablePush();
    setPush(r);
    if (r === "on") { set({ push: true }); await api("POST", "/v1/push/test").catch(() => {}); toast("Push is on. We sent a test notification"); }
    else if (r === "error") toast("This browser can't receive push in the background, but alerts will pop up while Hourpay is open");
    else if (r === "denied") toast("Notifications are blocked for Hourpay in your browser settings");
  }

  return (
    <section className="stack">
      {!inline && <><BackButton to="/me" />
      <div className="page-head"><h1>Job alerts & notifications</h1></div></>}

      {me && me.skills.length > 0 && <AvailabilityCard />}

      <div className="card stack">
        <h2>How we reach you</h2>
        <p className="muted small">Everything also lands in <Link to="/notifications">Notifications</Link>. New jobs alert you when they're in one of your skills and inside the distance you set on it.</p>
        <Toggle label="Push notifications" checked={p.push} onChange={(v) => set({ push: v })}
          hint={<>On this phone or computer, even when Hourpay is closed. {push === "on" ? "This browser is set up." : push === "denied" ? "Blocked in your browser settings." : push === "unsupported" ? "This browser can't do push." : ""}</>} />
        {p.push && push !== "on" && push !== "unsupported" && (
          <button className="btn secondary sm" onClick={turnOnPush} disabled={push === "denied"}>Allow notifications on this device</button>
        )}
        {push === "on" && <button className="linklike small" onClick={async () => { await disablePush(); setPush("off"); toast("This device won't get push any more"); }}>Stop push on this device</button>}
        <Toggle label="Chat" checked={p.chat} onChange={(v) => set({ chat: v })}
          hint={<>Job alerts are posted in your <Link to="/messages/hourpay">Hourpay thread in Messages</Link>, with a button to view each job.</>} />
        <Toggle label="WhatsApp" checked={p.whatsapp} onChange={(v) => set({ whatsapp: v })}
          hint={<>Job alerts and updates on WhatsApp, to {me?.phone ? me.phone.replace(/^\+234/, "0") : "your number"}. Turn it off any time. Bookings, direct-hire requests, payments and safety notices still reach you, by SMS instead.</>} />
        <Toggle label="SMS for job alerts" checked={p.sms} onChange={(v) => set({ sms: v })}
          hint={p.whatsapp ? "Not needed while WhatsApp is on: if WhatsApp can't reach you, we text you instead. Your login code always comes by SMS." : "Job alerts by text instead of WhatsApp. Your login code always comes by SMS."} />
        <div className="row wrap">
          <label className="stack-sm"><span className="field-label">Quiet from</span>
            <select className="input" value={p.quietStart} onChange={(e) => set({ quietStart: Number(e.target.value) })}>{hours.map((h) => <option key={h} value={h}>{hh(h)}</option>)}</select></label>
          <label className="stack-sm"><span className="field-label">until</span>
            <select className="input" value={p.quietEnd} onChange={(e) => set({ quietEnd: Number(e.target.value) })}>{hours.map((h) => <option key={h} value={h}>{hh(h)}</option>)}</select></label>
        </div>
        <p className="muted small">{p.quietStart === p.quietEnd ? "No quiet hours: alerts can come any time." : `No push, SMS or WhatsApp between ${hh(p.quietStart)} and ${hh(p.quietEnd)} (${me?.country.name ?? "Nigeria"} time). Payments and safety alerts still come.`} At most {p.jobAlertsPerHour} job alerts an hour.</p>
      </div>

      <div className="card stack">
        <div className="row-between"><h2>Auto-apply</h2>{p.autoApply && <span className="stamp approved">On</span>}</div>
        <p className="muted small">When a new job matches your rules, Hourpay sends an offer at the posted rate for you, then tells you. The hirer still chooses, and you can withdraw any time before they accept.</p>
        {me && me.skills.length === 0 ? (
          <p className="banner info">Add a skill and your hourly rate in <Link to="/me">My Profile</Link> first. Auto-apply only works for jobs in your skills.</p>
        ) : (
          <>
            <Toggle label="Apply for me automatically" checked={p.autoApply} onChange={(v) => set({ autoApply: v })} hint="For new jobs from now on." />
            {p.autoApply && (
              <div className="stack">
                <label className="stack-sm">
                  <span className="field-label">Only jobs paying at least ({symbolOf()} per hour)</span>
                  <input inputMode="decimal" className="input mono" placeholder={lowestSkillRate ? `Your skill rate (from ${naira(lowestSkillRate)})` : "Your skill rate"} value={minRate}
                    onChange={(e) => setMinRate(amountText(e.target.value))} />
                  <span className="muted small">Leave empty to use the rate on each skill. Fixed-price jobs are compared per expected hour.</span>
                </label>
                <label className="stack-sm">
                  <span className="field-label">Within {p.autoMaxKm} km</span>
                  <input type="range" min={1} max={50} value={p.autoMaxKm} onChange={(e) => set({ autoMaxKm: Number(e.target.value) })} />
                </label>
                <label className="stack-sm">
                  <span className="field-label">At most {p.autoDailyCap} automatic offers a day</span>
                  <input type="range" min={1} max={20} value={p.autoDailyCap} onChange={(e) => set({ autoDailyCap: Number(e.target.value) })} />
                </label>
                <Toggle label="Escrow jobs only" checked={p.autoEscrowOnly} onChange={(v) => set({ autoEscrowOnly: v })} hint="Skip jobs paid in cash or by transfer, where Hourpay doesn't hold the money." />
                <p className="banner info small">Never automatic: home and family jobs (you always decide yourself who you visit), custom requests, and jobs from anyone you blocked. Auto-apply uses your last face check, so do one at least once a month.</p>
                <div className="small">
                  <span className="field-label">Your skills</span>
                  <ul className="plain-list">{p.skills.map((s) => <li key={s.category}>{s.name}: <span className="mono">{naira(s.rateKobo)}/h</span>, alerts within {s.radiusKm} km</li>)}</ul>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="sticky-cta">
        <button className="btn primary block lg" disabled={!dirty && !(minRate !== (p.autoMinRateKobo ? String(p.autoMinRateKobo / 100) : "")) || busy} onClick={save}>{busy ? "Saving…" : "Save settings"}</button>
      </div>
    </section>
  );
}

const strip = (p: Prefs): Prefs => ({
  push: p.push, chat: p.chat, sms: p.sms, whatsapp: p.whatsapp, quietStart: p.quietStart, quietEnd: p.quietEnd, autoApply: p.autoApply,
  autoMinRateKobo: p.autoMinRateKobo, autoMaxKm: p.autoMaxKm, autoEscrowOnly: p.autoEscrowOnly, autoDailyCap: p.autoDailyCap,
});
