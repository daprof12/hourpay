import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { readAcquisition } from "../acquisition";
import { Link, useNavigate } from "react-router-dom";
import { naira } from "../api";
import { Logo } from "../Logo";
import { pctText, useFees, type PublicFees } from "../fees";
import "./landing.css";

/** Skills the certificate on the "Get vetted" section cycles through, so it doesn't read as electricians only. */
const CERT_SKILLS: [string, string][] = [
  ["Electrician", "Online test + practical passed"],
  ["Graphic designer", "Online test passed"],
  ["Hairstylist", "Online test + practical passed"],
  ["Elderly caregiver", "Online test + practical passed"],
  ["Software engineer", "Online test passed"],
  ["Plumber", "Online test + practical passed"],
  ["Chef / cook", "Online test + practical passed"],
  ["Data analyst", "Online test passed"],
  ["Fashion designer / tailor", "Online test + practical passed"],
  ["Solar installer", "Online test + practical passed"],
];

/** The skill on the certificate: a new one every few seconds, sliding in. Holds on the first under reduced motion. */
function CertSkill() {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setI((n) => (n + 1) % CERT_SKILLS.length), 2600);
    return () => clearInterval(t);
  }, []);
  const [name, how] = CERT_SKILLS[i];
  return (
    <>
      <b className="lp-cert-skill"><span key={name}>{name}</span></b>
      <span className="lp-muted lp-cert-how" key={how + i}>{how}</span>
    </>
  );
}

/**
 * Public landing page (logged out). Same "Time Card" brand as the app: paper, ink, kola green, ochre, stamps and
 * punch holes. Motion is CSS only, and is switched off under prefers-reduced-motion. Copy and figures follow
 * docs/19 (every statistic carries its source; earnings are examples, never promises).
 */
interface PublicJob { title: string; skill: string; area: string; pay: string; hours: string; startsAt: string }
interface Place { area: string; city?: string; count: number; lat: number; lng: number }
interface PublicJobs { total: number; skills: number; areas: number; places?: Place[]; jobs: PublicJob[] }
interface Category { slug: string; name: string; group: string }

const EXAMPLE_JOBS: PublicJob[] = [
  { title: "Tile kitchen floor and walls", skill: "Tiler", area: "Yaba", pay: "₦2,000/hr", hours: "6h/day · 2 days", startsAt: "" },
  { title: "Event ushers for a wedding", skill: "Usher", area: "Lekki Phase 1", pay: "₦1,500/hr", hours: "8h/day", startsAt: "" },
  { title: "Caregiver for an elderly mother", skill: "Caregiver", area: "Surulere", pay: "₦1,800/hr", hours: "6h/day · 5 days", startsAt: "" },
  { title: "Rewire two bedrooms", skill: "Electrician", area: "Ikeja GRA", pay: "₦3,000/hr", hours: "4h/day · 2 days", startsAt: "" },
];
const FALLBACK_SKILLS = ["Bricklayer", "Caregiver", "Electrician", "Nanny", "Event usher", "Driver", "Tiler", "Nurse", "Cleaner", "Chef", "Plumber", "Painter", "Barber", "Graphic designer", "Tutor", "Market runner", "Labourer", "Carpenter", "Solar installer", "Personal assistant"];

/** Adds .in to [data-reveal] elements as they scroll into view. */
function useReveal(root: React.RefObject<HTMLElement | null>, deps: unknown[] = []) {
  useEffect(() => {
    const els = root.current?.querySelectorAll<HTMLElement>("[data-reveal]:not(.in)") ?? [];
    if (!("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in")); return; }
    const io = new IntersectionObserver((entries) => entries.forEach((en) => {
      if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
    }), { rootMargin: "0px 0px -8% 0px", threshold: 0.12 });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Counts up to `to` once it's on screen. */
function CountUp({ to, prefix = "", suffix = "", ms = 1400 }: { to: number; prefix?: string; suffix?: string; ms?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [v, setV] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setV(to); return; }
    let raf = 0;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      const t0 = performance.now();
      const tick = (t: number) => {
        const p = Math.min(1, (t - t0) / ms);
        setV(Math.round(to * (1 - Math.pow(1 - p, 3))));
        if (p < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }, { threshold: 0.4 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [to, ms]);
  return <span ref={ref}>{prefix}{v.toLocaleString("en-NG")}{suffix}</span>;
}

/** The live shift in the hero phone: a clock that runs and money that adds up, like the real shift screen. */
function LiveShift() {
  const [s, setS] = useState(2 * 3600 + 14 * 60 + 5);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setS((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const hh = String(Math.floor(s / 3600)).padStart(2, "0"), mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0"), ss = String(s % 60).padStart(2, "0");
  const earned = Math.floor((s / 3600) * 2000 * 100);
  const pct = (s % 3600) / 3600;
  const C = 2 * Math.PI * 30;
  return (
    <div className="lp-live">
      <svg viewBox="0 0 72 72" className="lp-ring" aria-hidden="true">
        <circle cx="36" cy="36" r="30" className="lp-ring-bg" />
        <circle cx="36" cy="36" r="30" className="lp-ring-fg" style={{ strokeDasharray: C, strokeDashoffset: C * (1 - pct) }} />
      </svg>
      <div className="lp-live-text">
        <span className="lp-overline">On shift · Tiler · Yaba</span>
        <b className="mono">{hh}:{mm}:{ss}</b>
        <span className="mono lp-earned">{naira(earned)} earned</span>
      </div>
    </div>
  );
}

function HeroPhone({ jobs }: { jobs: PublicJob[] }) {
  const list = (jobs.length ? jobs : EXAMPLE_JOBS).slice(0, 4);
  const [hi, setHi] = useState(0);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setHi((i) => (i + 1) % list.length), 2600);
    return () => clearInterval(t);
  }, [list.length]);
  return (
    <div className="lp-phone-wrap" aria-hidden="true">
      <div className="lp-glow" />
      <div className="lp-phone">
        <div className="lp-notch" />
        <div className="lp-phone-head">
          <span className="lp-overline">Jobs near you</span>
          <span className="lp-pin">● Live</span>
        </div>
        <ul className="lp-tickets">
          {list.map((j, i) => (
            <li key={j.title + i} className={`lp-ticket ${i === hi ? "hot" : ""}`} style={{ ["--i" as string]: i }}>
              <span className="lp-cat mono">{j.skill.slice(0, 2).toUpperCase()}</span>
              <span className="lp-ticket-text"><b>{j.title}</b><span>{j.area} · {j.hours}</span></span>
              <span className="mono lp-pay">{j.pay}</span>
            </li>
          ))}
        </ul>
        <LiveShift />
      </div>
      <span className="lp-float stamp-ok" style={{ ["--d" as string]: "0s" }}>✓ Vetted</span>
      <span className="lp-float stamp-paid" style={{ ["--d" as string]: "1.2s" }}>Paid hourly</span>
      <span className="lp-float stamp-id" style={{ ["--d" as string]: "2.1s" }}>NIN verified</span>
    </div>
  );
}

const PARTNER_TYPES: [string, string][] = [["employer", "A business that needs people"], ["government", "Government / public agency"], ["ngo", "Non-profit or development partner"], ["university", "University or polytechnic"], ["training", "Training centre"], ["community", "Community, church or mosque, market or trade group"], ["media", "Media"]];

/** "Work with us": employers and partners leave their details; it lands in the CRM (docs/21), and someone calls within a working day. */
function PartnerForm() {
  const [f, setF] = useState({ name: "", organisation: "", title: "", email: "", phone: "", interest: "employer", state: "", message: "", consent: false, website: "" });
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<boolean | null>(null); // null: not opened yet
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  async function send(e: FormEvent) {
    e.preventDefault();
    setErr(""); setState("sending");
    const acquisition = readAcquisition() ?? undefined;
    const utm = acquisition?.source;
    try {
      const r = await fetch("/v1/public/partner-enquiry", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...f, title: f.title || undefined, state: f.state || undefined, message: f.message || undefined, utm, acquisition }) });
      if (!r.ok) { const p = await r.json().catch(() => null); setErr(p?.title ?? "Something went wrong. Please try again."); setState("idle"); return; }
      setState("done");
    } catch { setErr("Network error. Check your connection."); setState("idle"); }
  }
  if (state === "done") return <div className="lp-partner-done" role="status"><b>Thank you, {f.name.split(" ")[0]}.</b><p>We've got your details. Someone from the team will reach you within one working day{f.email ? ", and we've sent a note to your email" : ""}.</p></div>;
  if (!open) return <div className="lp-partner-open" data-reveal={open === null || undefined}><button type="button" autoFocus={open === false} className="btn primary lg" onClick={() => setOpen(true)}>Talk to us <span aria-hidden="true">→</span></button></div>;
  // No data-reveal on the form, the thank-you or the button after a close: useReveal only watches what was on the page at first, so they would stay invisible.
  return (
    <form className="lp-partner" onSubmit={send}>
      <div className="lp-partner-grid">
        <label className="field"><span>Your name</span><input className="input" autoFocus required minLength={2} value={f.name} onChange={(e) => set("name", e.target.value)} autoComplete="name" /></label>
        <label className="field"><span>Organisation</span><input className="input" required minLength={2} value={f.organisation} onChange={(e) => set("organisation", e.target.value)} autoComplete="organization" /></label>
        <label className="field"><span>Your role (optional)</span><input className="input" value={f.title} onChange={(e) => set("title", e.target.value)} autoComplete="organization-title" /></label>
        <label className="field"><span>You are</span><select className="input" value={f.interest} onChange={(e) => set("interest", e.target.value)}>{PARTNER_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="field"><span>Work email</span><input className="input" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} autoComplete="email" /></label>
        <label className="field"><span>Phone / WhatsApp</span><input className="input" inputMode="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} autoComplete="tel" placeholder="0803 123 4567" /></label>
        <label className="field"><span>State (optional)</span><input className="input" value={f.state} onChange={(e) => set("state", e.target.value)} /></label>
      </div>
      <label className="field"><span>How can we help? (optional)</span><textarea className="input" rows={3} value={f.message} onChange={(e) => set("message", e.target.value)} placeholder="e.g. We need 20 ushers most weekends; or: we'd like our students to earn while they study." /></label>
      <input type="text" name="website" tabIndex={-1} autoComplete="off" className="lp-hp" aria-hidden="true" value={f.website} onChange={(e) => set("website", e.target.value)} />
      <label className="check"><input type="checkbox" checked={f.consent} onChange={(e) => set("consent", e.target.checked)} /><span>Hourpay may contact me about this by email, phone or WhatsApp. I can opt out at any time.</span></label>
      {err && <p className="banner danger small">{err}</p>}
      <div className="lp-partner-actions">
        <button className="btn primary" disabled={state === "sending" || !f.consent || (!f.email && !f.phone)}>{state === "sending" ? "Sending…" : "Talk to us"}</button>
        <button type="button" className="btn secondary" disabled={state === "sending"} onClick={() => setOpen(false)}>Close</button>
      </div>
      {!f.email && !f.phone && <span className="small muted">Leave an email or a phone number so we can reply.</span>}
    </form>
  );
}

function Section({ id, eyebrow, title, sub, children, tone = "paper" }: { id?: string; eyebrow?: string; title: ReactNode; sub?: ReactNode; children: ReactNode; tone?: "paper" | "sunken" | "ink" | "kola" }) {
  return (
    <section id={id} className={`lp-section tone-${tone}`}>
      <div className="lp-wrap">
        <header className="lp-head" data-reveal>
          {eyebrow && <span className="lp-eyebrow">{eyebrow}</span>}
          <h2>{title}</h2>
          {sub && <p className="lp-sub">{sub}</p>}
        </header>
        {children}
      </div>
    </section>
  );
}

const STEPS = {
  work: [
    { n: "01", t: "Add your skills", d: "Set your hourly rate for each skill. No CV, no cover letter. Your portfolio and ratings speak for you." },
    { n: "02", t: "Pick shifts near you", d: "See paid jobs on a map. Tap “I can do this”, agree the rate, and stack 2–3 shifts a day around school or family." },
    { n: "03", t: "Clock in, do great work", d: "Check in on the job. The hirer has already put the money aside before you start." },
    { n: "04", t: "Get paid for every hour", d: "Approved hours land in your wallet. Withdraw to your own bank in minutes." },
  ],
  hire: [
    { n: "01", t: "Post in two minutes", d: "Say what you need. Our AI helps you write a clear job, and you set the rate per hour or a fixed price." },
    { n: "02", t: "See vetted people nearby", d: "NIN-verified workers with ratings, portfolios and Vetted badges. Invite someone directly or take offers." },
    { n: "03", t: "Fund it, safely", d: "Pay from your wallet. The money is held until you approve the hours, never before." },
    { n: "04", t: "Approve and rehire", d: "Approve the hours, rate the work, and rehire the people you love in one tap." },
  ],
};

const COMPARE: [string, string, string][] = [
  ["How you apply", "CV, cover letter, wait weeks", "Tap “I can do this”, start today"],
  ["Proof of skill", "Whatever the CV says", "Vetted test + practical, portfolio, ratings"],
  ["Pay", "Monthly, after you're hired", "Every approved hour, held safely first"],
  ["Who it's for", "Mostly office roles", "Every skill, every industry"],
  ["Where", "Often far away", "Near you, on a map"],
  ["Learning", "Not their job", "Learn a skill → get vetted → get hired"],
];

const faq = (fees: PublicFees) => [
  { q: "Do I need a CV?", a: "No. On Hourpay a CV is optional. Your skills, portfolio, ratings and Vetted badge are what hirers look at." },
  { q: "How much does it cost?", a: `Joining is free. When you work, Hourpay keeps a small platform fee (${pctText(fees.workerPct)}) from your pay. Hirers pay a service fee (${pctText(fees.employerPct)}) on top of the worker's pay. The worker's rate is always shown as theirs.` },
  { q: "How do I get paid?", a: "For wallet jobs the hirer funds the job before it starts. When the hours are approved, the money moves into your Hourpay wallet, and you can withdraw to your own bank account. Some hirers pay in cash or by transfer; the app tells you before you take the job." },
  { q: "What is the Vetted badge?", a: "Proof that you can do what you say. You pass an online test and, for practical trades, a hands-on test at a partner centre. Trades that have both parts need both passed for the badge and certificate." },
  { q: "Is it safe to work with strangers?", a: "Everyone verifies their NIN. Home and family jobs only go to workers with extra checks. Every job has check-in, ratings, reports and a team that steps in when something goes wrong. If something looks unusual, we ask for a quick face check." },
  { q: "Can students use Hourpay?", a: "Yes. Shifts are by the hour, so you can work around lectures and build a real work record before you graduate." },
  { q: "What kinds of skills can I list?", a: "Almost anything people pay for: trades, domestic and care work, hospitality, health, driving, digital skills, errands and more. If your skill isn't on the list, ask for it and we'll add it." },
];

const SWEEP_S = 4;
const LAGOS = { lat: 6.52, lng: 3.38 };

/**
 * Puts each area on a radar around where most of the jobs are. The distance is square-rooted so the busy middle
 * spreads out and far areas tuck in at the edge; directions stay true. Positions come from area centres only.
 * A name that would sit on top of a busier one is hidden (its count still shows, and the list names it).
 */
function project(places: Place[]) {
  const n = places.reduce((a, p) => a + p.count, 0) || 1;
  const c = places.length ? { lat: places.reduce((a, p) => a + p.lat * p.count, 0) / n, lng: places.reduce((a, p) => a + p.lng * p.count, 0) / n } : LAGOS;
  const k = Math.cos((c.lat * Math.PI) / 180);
  const far = Math.max(0.02, ...places.map((p) => Math.hypot(p.lat - c.lat, (p.lng - c.lng) * k)));
  const out: (Place & { x: number; y: number; delay: number; named: boolean })[] = [];
  for (const p of places) {
    const dx = (p.lng - c.lng) * k, dy = -(p.lat - c.lat);
    const d = Math.hypot(dx, dy);
    const r = d === 0 ? 0 : 38 * Math.sqrt(d / far);
    const x = d === 0 ? 0 : (dx / d) * r, y = d === 0 ? 0 : (dy / d) * r;
    const angle = (Math.atan2(x, -y) * 180) / Math.PI;
    const px = 50 + x, py = 50 + y;
    const named = !out.some((q) => q.named && Math.abs(q.x - px) < 24 && Math.abs(q.y - py) < 8);
    out.push({ ...p, x: px, y: py, delay: (((angle + 360) % 360) / 360) * SWEEP_S, named });
  }
  return out;
}

/**
 * A number that counts up from 0 when it comes on screen, and counts on from where it was whenever the value
 * changes (new jobs found), with a little bump so the change is noticed.
 */
function Tally({ value, ms = 1600, className = "mono" }: { value: number; ms?: number; className?: string }) {
  const ref = useRef<HTMLElement>(null);
  const shown = useRef(0);
  const [v, setV] = useState(0);
  const [seen, setSeen] = useState(false);
  const [bump, setBump] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!("IntersectionObserver" in window)) { setSeen(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect(); } }, { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!seen) return;
    const from = shown.current, to = value;
    if (from === to) { setV(to); return; }
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { shown.current = to; setV(to); return; }
    const t0 = performance.now(), dur = from === 0 ? ms : 900;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / dur);
      const n = Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3)));
      shown.current = n;
      setV(n);
      if (p < 1) raf = requestAnimationFrame(tick);
      else if (from > 0) { setBump(true); setTimeout(() => setBump(false), 700); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [seen, value, ms]);
  return <b ref={ref} className={`${className} lp-tally${bump ? " bump" : ""}`}>{v.toLocaleString("en-NG")}</b>;
}

function JobRadar({ data, onFind, onHire }: { data: PublicJobs | null; onFind: () => void; onHire: () => void }) {
  const all = data?.places ?? [];
  const { here, cityName, others } = useMemo(() => {
    const byCity = new Map<string, Place[]>();
    for (const p of all) {
      const near = [...byCity.keys()].find((k) => { const q = byCity.get(k)![0]; return Math.hypot(q.lat - p.lat, q.lng - p.lng) < 0.6; });
      const key = near ?? p.area;
      byCity.set(key, [...(byCity.get(key) ?? []), p]);
    }
    const groups = [...byCity.values()].map((ps) => ({ ps, n: ps.reduce((a, p) => a + p.count, 0) })).sort((a, b) => b.n - a.n);
    const main = groups[0]?.ps ?? [];
    const label = (ps: Place[]) => {
      const c = new Map<string, number>();
      ps.forEach((p) => p.city && c.set(p.city, (c.get(p.city) ?? 0) + p.count));
      return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ps[0]?.area ?? "";
    };
    return { here: main, cityName: label(main), others: groups.slice(1).map((g) => ({ name: label(g.ps), n: g.n })) };
  }, [all]);
  const places = useMemo(() => project(here), [here]);
  const top = places.slice(0, 6);
  const max = Math.max(1, ...top.map((p) => p.count));
  const total = data?.total ?? 0;
  return (
    <section className="lp-final" id="map">
      <div className="lp-wrap lp-radar-grid">
        <div className="lp-radar-copy" data-reveal>
          <span className="lp-eyebrow">Live job map</span>
          <h2>Your next shift is closer than you think.</h2>
          {total > 0 ? (
            <p><Tally value={total} /> open job{total === 1 ? "" : "s"} in <Tally value={all.length} /> area{all.length === 1 ? "" : "s"} right now. New ones land on the map the moment they're posted.</p>
          ) : (
            <p>No open jobs on the map this minute. We're still searching, and new jobs appear here the moment they're posted.</p>
          )}
          {top.length > 0 && (
            <ul className="lp-areas">
              {top.map((p, i) => (
                <li key={p.area} style={{ ["--d" as string]: `${i * 80}ms` }}>
                  <span>{p.area}</span>
                  <span className="lp-area-bar"><i style={{ width: `${(p.count / max) * 100}%` }} /></span>
                  <Tally value={p.count} />
                </li>
              ))}
            </ul>
          )}
          <div className="lp-cta">
            <button className="btn accent lg" onClick={onFind}>Find work near me</button>
            <button className="btn ghost on-dark lg" onClick={onHire}>Post a job</button>
          </div>
        </div>

        <div className="lp-radar-wrap" data-reveal style={{ ["--d" as string]: "150ms" }}>
          <div className="lp-radar" role="img" aria-label={total ? `Map of open jobs: ${places.map((p) => `${p.area} ${p.count}`).join(", ")}` : "Map searching for open jobs"}>
            <svg viewBox="0 0 100 100" aria-hidden="true" className="lp-radar-map">
              <defs>
                <pattern id="lp-grid" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M5 0H0V5" fill="none" stroke="rgba(255,255,255,.05)" strokeWidth=".3" /></pattern>
                <clipPath id="lp-disc"><circle cx="50" cy="50" r="48" /></clipPath>
              </defs>
              <g clipPath="url(#lp-disc)">
                <rect width="100" height="100" fill="url(#lp-grid)" />
                <path className="lp-water" d="M-5 70 C 15 62, 30 72, 48 64 S 80 58, 105 66 L105 105 L-5 105 Z" />
                <path className="lp-road" d="M10 20 C 30 35, 40 40, 52 52 S 75 70, 95 88" />
                <path className="lp-road" d="M-2 48 C 25 46, 60 50, 102 44" />
                <path className="lp-road" d="M40 -2 C 44 25, 46 40, 50 60 S 52 85, 56 102" />
                <path className="lp-road thin" d="M70 0 C 66 20, 72 34, 64 50" />
                <path className="lp-road thin" d="M0 30 C 18 32, 28 26, 40 30" />
              </g>
              {[16, 32, 48].map((r) => <circle key={r} cx="50" cy="50" r={r} className="lp-ring-line" />)}
              <path d="M50 2V98M2 50H98" className="lp-cross" />
            </svg>
            <div className="lp-sweep" style={{ animationDuration: `${SWEEP_S}s` }} aria-hidden="true" />
            <span className="lp-ping" aria-hidden="true" />
            <span className="lp-ping two" aria-hidden="true" />
            <span className="lp-you" aria-hidden="true" />
            {places.map((p) => (
              <div key={p.area} className="lp-place" style={{ left: `${p.x}%`, top: `${p.y}%`, ["--hit" as string]: `${p.delay}s`, ["--sweep" as string]: `${SWEEP_S}s` }}>
                <span className="lp-place-dot" />
                <Tally value={p.count} />
                {p.named && <small>{p.area}</small>}
              </div>
            ))}
          </div>
          <p className="lp-searching" aria-live="polite">
            <span className="lp-searching-dot" />Searching {cityName || "near you"} for more jobs<span className="lp-ellipsis"><i>.</i><i>.</i><i>.</i></span>
          </p>
          {others.length > 0 && (
            <p className="lp-elsewhere">Also open: {others.map((o, i) => <span key={o.name}>{i > 0 && " · "}{o.name} <Tally value={o.n} /></span>)}</p>
          )}
        </div>
      </div>
    </section>
  );
}

export function Landing() {
  const root = useRef<HTMLDivElement>(null);
  const fees = useFees();
  const nav = useNavigate();
  const [data, setData] = useState<PublicJobs | null>(null);
  const [cats, setCats] = useState<Category[]>([]);
  const [who, setWho] = useState<"work" | "hire">("work");
  const [scrolled, setScrolled] = useState(false);
  const [menu, setMenu] = useState(false);
  const [calc, setCalc] = useState({ rate: 1500, hours: 6, days: 20 });

  useEffect(() => {
    const pull = () => fetch("/v1/public/jobs").then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {});
    pull();
    const poll = setInterval(pull, 60_000);
    fetch("/v1/categories").then((r) => (r.ok ? r.json() : [])).then(setCats).catch(() => {});
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    document.title = "Hourpay · Every skill pays";
    return () => { window.removeEventListener("scroll", onScroll); clearInterval(poll); };
  }, []);
  useReveal(root, [data, cats.length, who]);

  const skills = useMemo(() => (cats.length ? cats.filter((c) => c.slug !== "custom").map((c) => c.name) : FALLBACK_SKILLS), [cats]);
  const groups = useMemo(() => {
    const m = new Map<string, string[]>();
    cats.filter((c) => c.slug !== "custom").forEach((c) => m.set(c.group, [...(m.get(c.group) ?? []), c.name]));
    return [...m.entries()];
  }, [cats]);
  const jobs = data?.jobs?.length ? data.jobs : [];
  const monthly = calc.rate * calc.hours * calc.days;
  const go = (mode: "work" | "hire") => { localStorage.setItem("hp.mode", mode); nav("/login"); };
  const links = [["#how", "How it works"], ["#different", "Why Hourpay"], ["#vetted", "Get vetted"], ["#safety", "Safety"], ["#faq", "FAQ"], ["#partner", "Partners"]];

  return (
    <div className="lp" ref={root}>
      <a className="lp-skip" href="#main">Skip to content</a>
      <header className={`lp-nav ${scrolled ? "scrolled" : ""}`}>
        <div className="lp-wrap lp-nav-in">
          <Link to="/welcome" className="lp-logo" aria-label="Hourpay home"><Logo height={30} /></Link>
          <nav className={`lp-links ${menu ? "open" : ""}`} aria-label="Sections">
            {links.map(([h, l]) => <a key={h} href={h} onClick={() => setMenu(false)}>{l}</a>)}
            <Link className="lp-login-m" to="/login">Log in</Link>
          </nav>
          <div className="lp-nav-cta">
            <Link className="lp-login" to="/login">Log in</Link>
            <button className="btn primary" onClick={() => go("work")}>Get started</button>
            <button className="lp-burger" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}><span /><span /><span /></button>
          </div>
        </div>
      </header>

      <main id="main">
        {/* HERO */}
        <section className="lp-hero">
          <div className="lp-punches" aria-hidden="true" />
          <div className="lp-wrap lp-hero-in">
            <div className="lp-hero-copy">
              <span className="lp-eyebrow lp-in" style={{ ["--d" as string]: "0ms" }}>#EverySkillPays</span>
              <h1>
                <span className="lp-in" style={{ ["--d" as string]: "80ms" }}>Your skill is your CV.</span>{" "}
                <span className="lp-in lp-pays" style={{ ["--d" as string]: "220ms" }}>
                  Every hour pays.
                  <svg viewBox="0 0 300 18" preserveAspectRatio="none" aria-hidden="true"><path d="M4 13 C 70 3, 150 3, 296 10" /></svg>
                </span>
              </h1>
              <p className="lp-lead lp-in" style={{ ["--d" as string]: "380ms" }}>
                Find paid work near you by the hour, or hire verified, vetted people in minutes. The money is held safely before the work starts, and paid for every approved hour.
              </p>
              <div className="lp-cta lp-in" style={{ ["--d" as string]: "500ms" }}>
                <button className="btn primary lg" onClick={() => go("work")}>Find work near me <span aria-hidden="true">→</span></button>
                <button className="btn secondary lg" onClick={() => go("hire")}>Hire someone</button>
              </div>
              <ul className="lp-proof lp-in" style={{ ["--d" as string]: "640ms" }}>
                {data && data.total > 0
                  ? <li><b className="mono">{data.total}</b> open job{data.total === 1 ? "" : "s"} right now</li>
                  : <li><b>No CV</b> needed</li>}
                <li><b className="mono">{data?.skills ?? skills.length}</b> skills you can list</li>
                <li><b>NIN</b> verified people</li>
              </ul>
            </div>
            <HeroPhone jobs={jobs} />
          </div>
        </section>

        {/* SKILLS MARQUEE */}
        <div className="lp-marquee" aria-label="Some of the skills on Hourpay">
          <div className="lp-marquee-track">
            {[0, 1].map((k) => (
              <ul key={k} aria-hidden={k === 1}>
                {skills.map((s) => <li key={s + k}>{s}</li>)}
              </ul>
            ))}
          </div>
        </div>

        {/* THE TRUTH */}
        <Section id="truth" eyebrow="The truth" title={<>Having a job isn't the whole problem.<br /><em>Not enough paid hours is.</em></>}
          sub="Millions of us can do real work. Jobs still travel through who you know, WhatsApp groups and roadside waiting, and pay comes late, short or not at all.">
          <div className="lp-stats">
            {[
              { v: <CountUp to={93} suffix="%" />, l: "of employment in Nigeria is informal: no contract, no record", s: "NBS Labour Force Survey, Q2 2024" },
              { v: <>1 hour</>, l: "of work a week is enough to count as “employed”", s: "NBS Labour Force Survey method" },
              { v: <CountUp to={60} suffix="%+" />, l: "of Nigerians are under 30: the most energetic workforce on earth", s: "National Population Commission" },
              { v: <CountUp to={70000} prefix="₦" />, l: "a month is the national minimum wage", s: "Minimum Wage (Amendment) Act 2024" },
            ].map((x, i) => (
              <figure key={i} className="lp-stat" data-reveal style={{ ["--d" as string]: `${i * 90}ms` }}>
                <b className="mono">{x.v}</b>
                <figcaption>{x.l}<small>Source: {x.s}</small></figcaption>
              </figure>
            ))}
          </div>
          <div className="lp-quotes" data-reveal>
            {["“I have a skill. Nobody can find me.”", "“They asked for a CV. I asked for a chance.”", "“I worked all day. They paid me next month. Or never.”", "“I need someone I can trust at home with my mother.”"].map((q, i) => (
              <blockquote key={i} style={{ ["--d" as string]: `${i * 120}ms` }}>{q}</blockquote>
            ))}
          </div>
        </Section>

        {/* HOW IT WORKS */}
        <Section id="how" tone="sunken" eyebrow="How it works" title="Four steps. No paperwork." sub="The same app for people who work and people who hire.">
          <div className="seg lp-seg" role="tablist" aria-label="I want to" data-reveal>
            <button role="tab" aria-pressed={who === "work"} aria-selected={who === "work"} onClick={() => setWho("work")}>I want to work</button>
            <button role="tab" aria-pressed={who === "hire"} aria-selected={who === "hire"} onClick={() => setWho("hire")}>I want to hire</button>
          </div>
          <ol className="lp-steps" key={who}>
            {STEPS[who].map((s, i) => (
              <li key={s.n} className="lp-step" data-reveal style={{ ["--d" as string]: `${i * 110}ms` }}>
                <span className="lp-step-n mono">{s.n}</span>
                <h3>{s.t}</h3>
                <p>{s.d}</p>
              </li>
            ))}
          </ol>
          <div className="lp-center" data-reveal>
            <button className="btn primary lg" onClick={() => go(who)}>{who === "work" ? "Start earning" : "Post a job"} <span aria-hidden="true">→</span></button>
          </div>
        </Section>

        {/* LIVE JOBS */}
        <Section id="jobs" eyebrow={jobs.length ? "Live right now" : "What jobs look like"} title={jobs.length ? <>Paid jobs open <em>today</em></> : "Real work, paid by the hour"}
          sub={jobs.length ? `${data!.total} open job${data!.total === 1 ? "" : "s"} across ${data!.areas} area${data!.areas === 1 ? "" : "s"}. Log in to see the ones near you and apply.` : "Examples of the kind of work posted on Hourpay every day."}>
          <div className="lp-jobs">
            {(jobs.length ? jobs : EXAMPLE_JOBS).map((j, i) => (
              <article key={j.title + i} className="lp-job" data-reveal style={{ ["--d" as string]: `${(i % 3) * 90}ms` }}>
                <div className="lp-job-top"><span className="lp-chip">{j.skill}</span>{j.startsAt && <span className="lp-when mono">{new Date(j.startsAt).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short" })}</span>}</div>
                <h3>{j.title}</h3>
                <p className="lp-muted">{j.area} · {j.hours}</p>
                <div className="lp-job-foot"><b className="mono">{j.pay}</b><button className="lp-link" onClick={() => go("work")}>Apply →</button></div>
              </article>
            ))}
          </div>
        </Section>

        {/* EARNINGS */}
        <Section id="earn" tone="kola" eyebrow="Your hours, your money" title="What could your skill earn?" sub="Move the sliders. Stack shifts on the days that suit you.">
          <div className="lp-calc" data-reveal>
            <div className="lp-calc-in">
              {([
                ["rate", "Your hourly rate", 500, 10000, 100, (v: number) => naira(v * 100)],
                ["hours", "Hours a day", 1, 12, 1, (v: number) => `${v} h`],
                ["days", "Days a month", 1, 26, 1, (v: number) => `${v} days`],
              ] as const).map(([k, label, min, max, step, fmt]) => (
                <label key={k} className="lp-range">
                  <span>{label}<b className="mono">{fmt(calc[k])}</b></span>
                  <input type="range" min={min} max={max} step={step} value={calc[k]} onChange={(e) => setCalc({ ...calc, [k]: Number(e.target.value) })} style={{ ["--p" as string]: `${((calc[k] - min) / (max - min)) * 100}%` }} />
                </label>
              ))}
            </div>
            <div className="lp-calc-out">
              <span className="lp-overline">A month like this pays</span>
              <b className="mono lp-big">{naira(monthly * 100)}</b>
              <div className="lp-bar"><span style={{ width: `${Math.min(100, (70000 / Math.max(monthly, 70000)) * 100)}%` }} /><em style={{ left: `${Math.min(100, (70000 / Math.max(monthly, 70000)) * 100)}%` }}>₦70k minimum wage</em></div>
              <small>Example only, before Hourpay's {pctText(fees.workerPct)} fee. Not a promise of work or income: what you earn depends on the jobs you take.</small>
            </div>
          </div>
        </Section>

        {/* DIFFERENT */}
        <Section id="different" eyebrow="Why Hourpay" title={<>Not another job board.</>} sub="Job boards are built for CVs. Hourpay is built for skills, hours and trust.">
          <div className="lp-compare" data-reveal role="table" aria-label="Job boards compared with Hourpay">
            <div className="lp-row lp-row-head" role="row"><span role="columnheader" /><span role="columnheader">Job boards</span><span role="columnheader">Hourpay</span></div>
            {COMPARE.map(([k, a, b], i) => (
              <div key={k} className="lp-row" role="row" style={{ ["--d" as string]: `${i * 70}ms` }}>
                <span role="rowheader">{k}</span><span role="cell" className="lp-no">{a}</span><span role="cell" className="lp-yes">{b}</span>
              </div>
            ))}
          </div>
        </Section>

        {/* VETTED + LEARN */}
        <Section id="vetted" tone="sunken" eyebrow="Learn · Get vetted · Get hired" title="Prove it once. Get trusted everywhere." sub="Learn a skill that's in demand with partner training centres, pass the Vetted test, and get hired for it, all in one app.">
          <div className="lp-path">
            {[
              { t: "Learn", d: "Courses from partner training centres, for skills hirers are asking for.", tag: "Learn a skill" },
              { t: "Get vetted", d: "An online test, then a practical at a partner centre for hands-on trades.", tag: "Online + practical" },
              { t: "Get hired", d: "The Vetted badge and certificate show on your profile. Hirers can ask for vetted workers only.", tag: "Badge + certificate" },
            ].map((s, i) => (
              <div key={s.t} className="lp-path-step" data-reveal style={{ ["--d" as string]: `${i * 140}ms` }}>
                <span className="lp-path-dot mono">{i + 1}</span>
                <h3>{s.t}</h3>
                <p>{s.d}</p>
                <span className="lp-chip">{s.tag}</span>
              </div>
            ))}
            <div className="lp-cert" data-reveal style={{ ["--d" as string]: "420ms" }} aria-hidden="true">
              <span className="lp-overline">Certificate of skill</span>
              <CertSkill />
              <span className="lp-seal">VETTED</span>
            </div>
          </div>
        </Section>

        {/* SAFETY / ESCROW */}
        <Section id="safety" eyebrow="Safe for both sides" title="Trust is the whole point." sub="So a parent can hire a caregiver, a business can find its people, and a worker knows they'll be paid.">
          <div className="lp-flow" data-reveal aria-label="How the money moves">
            {["Hirer funds the job", "Held safely by Hourpay", "Hours approved", "Paid to the worker's wallet", "Withdrawn to their bank"].map((t, i) => (
              <div key={t} className="lp-flow-step" style={{ ["--d" as string]: `${i * 120}ms` }}><span className="lp-flow-n mono">{i + 1}</span><span>{t}</span></div>
            ))}
            <span className="lp-coin" aria-hidden="true">₦</span>
          </div>
          <div className="lp-trust">
            {[
              ["NIN-verified people", "Everyone confirms who they are before they work or hire."],
              ["Extra checks for home jobs", "Childcare, eldercare and driving go to workers with guarantors."],
              ["Check-in on every job", "The shift starts when both sides confirm, and the clock runs from there."],
              ["Ratings and reports", "Every job is rated both ways. Reports go straight to our safety team."],
              ["Disputes handled", "If hours are disputed, the money stays held until the team decides."],
              ["A face check only when needed", "Unusual activity? We ask for a quick selfie. Normal payments never do."],
            ].map(([t, d], i) => (
              <div key={t} className="lp-trust-item" data-reveal style={{ ["--d" as string]: `${(i % 3) * 90}ms` }}><b>{t}</b><p>{d}</p></div>
            ))}
          </div>
        </Section>

        {/* EVERY SKILL */}
        <Section id="skills" tone="sunken" eyebrow="Every skill. Every industry." title="If it helps someone, it's work." sub="Students, artisans, carers, professionals and people with more than one skill: list everything you can do and earn from all of it.">
          {groups.length > 0 ? (
            <div className="lp-groups" data-reveal>
              <div className="lp-groups-track" style={{ animationDuration: `${groups.length * 5}s` }}>
                {/* Shown twice so the loop has no gap; screen readers get it once. */}
                {[0, 1].map((copy) => (
                  <div key={copy} className="lp-groups-set" aria-hidden={copy === 1 || undefined}>
                    {groups.map(([g, names]) => (
                      <div key={g} className="lp-group">
                        <span className="lp-overline">{g}</span>
                        <div className="lp-tags">{names.map((n) => <span key={n}>{n}</span>)}</div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="lp-tags lp-tags-lg" data-reveal>{skills.map((n) => <span key={n}>{n}</span>)}</div>
          )}
          <div className="lp-split">
            <div className="lp-card" data-reveal>
              <span className="lp-eyebrow">For students</span>
              <h3>Earn between lectures.</h3>
              <p>Shifts by the hour that fit your timetable. Build a real work record before you graduate, not an empty CV.</p>
            </div>
            <div className="lp-card" data-reveal style={{ ["--d" as string]: "120ms" }}>
              <span className="lp-eyebrow">For business owners</span>
              <h3>Staff in hours, not weeks.</h3>
              <p>Vetted people near you, no agency fees, and you pay only for the hours worked. Rehire the best in one tap.</p>
            </div>
          </div>
        </Section>

        {/* MANIFESTO */}
        <section className="lp-manifesto" id="movement">
          <div className="lp-punches dark" aria-hidden="true" />
          <div className="lp-wrap">
            <span className="lp-eyebrow" data-reveal>The movement</span>
            <p className="lp-mani" data-reveal>
              We believe <em>every skill pays.</em> The hands that lay the bricks. The voice that calms a crying child. The student who fixes your laptop between lectures.
            </p>
            <p className="lp-mani sm" data-reveal style={{ ["--d" as string]: "120ms" }}>
              A CV is not a person. A rating is earned. A skill can be proven. Nobody should wait at a junction for work that never comes, or wait a month for pay they've already earned.
            </p>
            <p className="lp-mission" data-reveal style={{ ["--d" as string]: "240ms" }}>Our mission is to cut idle hours, raise professionalism and make every skill valuable, in every industry.</p>
          </div>
        </section>

        {/* PARTNERS → CRM */}
        <Section id="partner" tone="sunken" eyebrow="Work with us" title="Hire at scale, or partner with us." sub="Businesses that need people every week, and governments, non-profits, universities, training centres and community leaders who want more people earning from their skills.">
          <PartnerForm />
        </Section>

        {/* FAQ */}
        <Section id="faq" eyebrow="Questions" title="Good to know">
          <div className="lp-faq">
            {faq(fees).map((f, i) => (
              <details key={f.q} data-reveal style={{ ["--d" as string]: `${i * 50}ms` }}>
                <summary>{f.q}<span aria-hidden="true" className="lp-plus" /></summary>
                <div className="lp-ans"><p>{f.a}</p></div>
              </details>
            ))}
          </div>
        </Section>

        {/* LIVE JOB MAP + FINAL CTA */}
        <JobRadar data={data} onFind={() => go("work")} onHire={() => go("hire")} />
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-in">
          <div>
            <img src="/logo-dark.png" alt="Hourpay" height={26} />
            <p>Hourly work for every skill. Made in Lagos.</p>
          </div>
          <nav aria-label="Footer">
            {links.map(([h, l]) => <a key={h} href={h}>{l}</a>)}
            <Link to="/login">Log in</Link>
            <Link to="/terms">Terms</Link>
            <Link to="/privacy">Privacy</Link>
          </nav>
          <small>© {new Date().getFullYear()} Hourpay · #EverySkillPays</small>
        </div>
      </footer>
    </div>
  );
}
