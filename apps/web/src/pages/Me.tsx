import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { BackButton } from "../Back";
import { AvatarEditor } from "../Avatar";
import { SkillPicker, catOptions } from "../Skills";
import { ProfileEditor } from "./Profile";
import { SafetyContactsCard } from "../Safety";
import { VerificationCard } from "../Verification";
import { MyCertificates } from "./Certificate";
import { LevelStamp } from "../Trust";
import { fmtPhone } from "./Login";
import { amountText, api, ApiError, koboOf, naira, symbolOf, when } from "../api";
import { PinSettings } from "../Pin";
import { AlertSettings } from "./Alerts";
import { MyGigs } from "./Gigs";
import { Performance } from "./Performance";
import { useApp, usePosition } from "../App";
import { pctText, useFees } from "../fees";

/** Me is split into tabs so nothing is a long scroll. Old deep links (/me#verification) still land on the right tab. */
const TABS = [
  { id: "profile", label: "Profile" }, { id: "skills", label: "Skills" },
  { id: "gigs", label: "My gigs" }, { id: "performance", label: "Performance" }, { id: "trust", label: "Trust & pay" },
  { id: "safety", label: "Safety" }, { id: "notifications", label: "Notifications" }, { id: "settings", label: "Settings" },
] as const;
type Tab = (typeof TABS)[number]["id"];
const HASH_TAB: Record<string, Tab> = { "#verification": "trust", "#payments": "trust", "#safety-contacts": "safety", "#certificates": "skills", "#skills": "skills", "#security": "settings", "#notifications": "notifications" };

interface Category { slug: string; name: string; group: string; highSafety: boolean; rateFloorKobo: number }

export function Me() {
  const { me, reload, toast, logout } = useApp();
  const pos = usePosition();
  const [cats, setCats] = useState<Category[]>([]);
  const [shield, setShield] = useState(String((me?.shieldKobo ?? 5_000_000) / 100));
  const [skill, setSkill] = useState({ category: new URLSearchParams(location.search).get("add") ?? "", rate: "" });
  const [theme, setTheme] = useState(localStorage.getItem("hp.theme") ?? "system");
  const [activity, setActivity] = useState<{ action: string; result: string; createdAt: string }[]>([]);
  const [params, setParams] = useSearchParams();
  const { hash } = useLocation();
  const asked = params.get("tab") as Tab | null;
  const tab: Tab = TABS.some((t) => t.id === asked) ? asked! : HASH_TAB[hash] ?? "profile";
  const go = (t: Tab) => setParams(t === "profile" ? {} : { tab: t }, { replace: true });
  const adding = params.get("add");
  // On a phone the tabs scroll sideways: keep the open one in view, also when a link lands on it.
  const tabBar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = tabBar.current, on = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (bar && on) bar.scrollLeft += on.getBoundingClientRect().left - bar.getBoundingClientRect().left - (bar.clientWidth - on.offsetWidth) / 2;
  }, [tab, !me]);
  useEffect(() => {
    api<Category[]>("GET", "/v1/categories").then(setCats);
    api("GET", "/v1/me/verification-activity").then((a) => setActivity(Array.isArray(a) ? a : a.items ?? [])).catch(() => {});
  }, []);
  if (!me) return null;

  async function save(body: object, ok: string) {
    try {
      await api("PUT", "/v1/me", body);
      await reload();
      toast(ok);
    } catch (e) {
      toast((e as ApiError).problem?.title ?? "Couldn't save");
    }
  }
  async function addSkill() {
    const c = cats.find((x) => x.slug === skill.category);
    if (!c) return;
    try {
      await api("PUT", `/v1/me/skills/${c.slug}`, { rateKobo: koboOf(skill.rate), ...(pos.real ? { lat: pos.lat, lng: pos.lng } : {}) });
      await reload();
      setSkill({ category: "", rate: "" });
      toast(`${c.name} added`);
    } catch (e) {
      toast((e as ApiError).problem?.title ?? "Couldn't add skill");
    }
  }
  function applyTheme(t: string) {
    setTheme(t);
    localStorage.setItem("hp.theme", t);
    if (t === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", t);
  }

  return (
    <section className="stack">
      <div className="card me-head">
        <AvatarEditor name={me.name} url={me.avatarUrl} onChange={reload} toast={toast} />
        <div className="grow stack-tight">
          <h1 className="me-name">{me.name ?? "Your name"}</h1>
          <span className="small muted mono">{fmtPhone(me.phone)}</span>
          <button className="plain me-level" onClick={() => go("trust")} aria-label="Verification level: open Trust & pay"><LevelStamp level={me.kycLevel} /></button>
        </div>
      </div>
      {!me.avatarUrl && <p className="small muted">Add a clear photo of your face so people you work with recognise you at the door. It's shown on your profile and offers; your ID checks use the live face check, not this photo.</p>}

      <div className="me-tabs" ref={tabBar} role="tablist" aria-label="My Profile">
        {TABS.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => go(t.id)}>{t.label}</button>)}
      </div>

      {tab === "profile" && <ProfileEditor />}

      {tab === "skills" && <>

      <div className="card stack">
        <h2>Skills & rates</h2>
        <p className="muted small">You set your own price. Jobs in these trades come first in your feed, then other jobs around you, filtered by the location you pick on the Jobs screen (near you, or the states and cities you choose).</p>
        <Link className="banner info plain row-between" to="/me?tab=notifications"><span><b>Job alerts & auto-apply</b><br /><span className="small">Get new jobs in these skills by push, chat or WhatsApp, or let Hourpay apply for you.</span></span><span aria-hidden="true">›</span></Link>
        <ul className="skills">
          {me.skills.map((s) => (
            <li key={s.category}>
              <span><b>{s.name}</b> {s.vetted ? <span className="stamp vetted" title={s.vettedUntil ? `Valid until ${new Date(s.vettedUntil).toLocaleDateString("en-NG")}` : undefined}>Vetted</span> : <Link className="small" to="/grow">Get vetted</Link>}</span>
              <span className="mono">{naira(s.rateKobo, { perHour: true })}</span>
              <button className="btn ghost sm" aria-label={`Remove ${s.name}`} onClick={() => api("DELETE", `/v1/me/skills/${s.category}`).then(reload)}>✕</button>
            </li>
          ))}
        </ul>
        {adding && skill.category === adding && <p className="banner info">Add your hourly rate for this skill, then get vetted in Grow.</p>}
        <div className="grid2">
          <SkillPicker options={catOptions(cats, true)} value={skill.category} onChange={(category) => setSkill({ ...skill, category })} exclude={me.skills.map((s) => s.category)} placeholder="Add a skill: type plumber, figma, tailor…" />
          <input className="input mono" inputMode="decimal" placeholder={`Your rate ${symbolOf()}/h`} value={skill.rate} onChange={(e) => setSkill({ ...skill, rate: amountText(e.target.value) })} aria-label="Rate per hour" />
        </div>
        <button className="btn primary" disabled={!skill.category || !skill.rate} onClick={addSkill}>Add trade</button>
      </div>

      <MyCertificates />
      </>}

      {tab === "gigs" && <MyGigs />}

      {tab === "performance" && <Performance />}

      {tab === "trust" && <>
      <VerificationCard onChange={reload} />
      <PaymentsCard />
      </>}

      {tab === "safety" && <>
      <SafetyContactsCard />

      <div className="card stack">
        <h2>Safety & security</h2>
        <label className="field"><span>Large Transaction Shield ({symbolOf()})</span>
          <input className="input mono" inputMode="numeric" value={shield} onChange={(e) => setShield(amountText(e.target.value))} />
          <small className="muted">Withdrawals and payments at or above this need a face check. Lowering is instant; raising needs a face check now (max {naira(me.maxShieldKobo)}).</small>
        </label>
        <button className="btn secondary" onClick={() => save({ shieldKobo: koboOf(shield) }, "Shield updated")}>Update shield</button>
        <label className="check">
          <input type="checkbox" checked={me.extraSafety} onChange={(e) => save({ extraSafety: e.target.checked }, e.target.checked ? "Door Handshake on every visit" : "Extra safety off")} />
          Always use a Door Handshake on my visits (recommended for women working alone)
        </label>
        <p className="small muted">Last face check: {me.lastFaceCheckAt ? when(me.lastFaceCheckAt) : "never"}</p>
        {activity.length > 0 && (
          <details><summary>Verification activity</summary>
            <ul className="ledger">{activity.slice(0, 10).map((a, i) => <li key={i}><span>{a.action.replace(/_/g, " ")}</span><span className="small muted">{a.result} · {when(a.createdAt)}</span></li>)}</ul>
          </details>
        )}
      </div>

      </>}

      {tab === "notifications" && <AlertSettings inline />}

      {tab === "settings" && <>
      <PinSettings toast={toast} />
      <div className="card stack">
        <h2>Appearance</h2>
        <div className="seg" role="group" aria-label="Theme">
          {["system", "light", "dark"].map((t) => <button key={t} aria-pressed={theme === t} onClick={() => applyTheme(t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}
        </div>
      </div>

      <div className="card stack">
        <h2>Business</h2>
        <p className="muted small">Run a training school, or a workshop that can assess artisans? Register your business to list courses and earn from assessments.</p>
        <Link className="btn secondary" to="/business">Business console</Link>
        {me.role === "admin" && <Link className="btn ghost" to="/admin">Admin console</Link>}
      </div>
      <Support inline />
      <button className="btn ghost" onClick={logout}>Log out</button>
      </>}
    </section>
  );
}

export function Support({ inline }: { inline?: boolean }) {
  const [c, setC] = useState<{ whatsappUrl: string; supportNumber: string; emergency: string } | null>(null);
  useEffect(() => { api("GET", "/v1/support/contact").then(setC); }, []);
  return (
    <div className={inline ? "card stack" : "stack"}>
      {!inline && <BackButton to="/me" />}
      {inline ? <h2>Help</h2> : <div className="page-head"><h1>Help & support</h1></div>}
      <a className="btn whatsapp lg" href={c?.whatsappUrl ?? "#"} target="_blank" rel="noopener noreferrer">
        <svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .1-1.2c0-.1-.2-.2-.4-.3z" /></svg>
        Chat with us on WhatsApp
      </a>
      <p className="muted small">Our support team replies on WhatsApp ({c ? fmtPhone(c.supportNumber) : "…"}). Your account reference is included so we can help faster. We will never ask for your OTP, PIN or card details.</p>
      <a className="btn danger" href="tel:112">Emergency? Call {c?.emergency ?? "112"}</a>
    </div>
  );
}

/** Cash and transfer jobs: opt in, and see what's owed to Hourpay from them. */
function PaymentsCard() {
  const { toast, me } = useApp();
  const gh = me?.country.code === "GH";
  const fees = useFees();
  const [c, setC] = useState<{ acceptsCash: boolean; owedKobo: number; limitKobo: number; blocked: boolean; dueBy: string | null } | null>(null);
  const load = () => api("GET", "/v1/me/commission").then(setC).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!c) return null;
  async function toggle(on: boolean) {
    try { setC(await api("PUT", "/v1/me/payment-prefs", { acceptsCash: on })); toast(on ? "You'll see cash and transfer jobs you can take" : "Cash and transfer jobs turned off"); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); }
  }
  return (
    <div className="card stack" id="payments">
      <h2>Payments</h2>
      <label className="check">
        <input type="checkbox" checked={c.acceptsCash} onChange={(e) => toggle(e.target.checked)} />
        Take jobs paid in cash or by bank transfer
      </label>
      <p className="small muted">The hirer pays you directly at the end of each day, so there's no escrow: get paid before you leave. You then owe Hourpay its {pctText(fees.workerPct)} commission: pay it {gh ? "from your wallet" : "by transfer to your Hourpay account (bank app, USSD or cash at a POS agent)"} within 7 days. Over {naira(c.limitKobo)} or 7 days and cash jobs pause until it's paid.</p>
      {c.owedKobo > 0 && <p className={`banner ${c.blocked ? "warn" : "info"} small`}>You owe Hourpay <b className="mono">{naira(c.owedKobo)}</b>{c.dueBy ? ` · due ${when(c.dueBy)}` : ""}. <Link to="/wallet">Pay from your wallet</Link></p>}
    </div>
  );
}
