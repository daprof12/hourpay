import { createContext, Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, NavLink, useLocation } from "react-router-dom";
import { Avatar } from "./Avatar";
import { Loading } from "./Loading";
import { api, getAdminCountry, isLoggedIn, setAdminCountry } from "./api";
import { useCountries } from "./Country";
import { useApp } from "./App";
import { Logo } from "./Logo";

/** Live counts used for the sidebar badges and the overview's "Needs attention" queue. */
export type Counts = Record<string, number>;
const CountsCtx = createContext<{ counts: Counts | null; refresh: () => void }>({ counts: null, refresh: () => {} });
export const useAdminCounts = () => useContext(CountsCtx);

const I = {
  overview: "M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z",
  users: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8",
  business: "M3 21h18M5 21V7l7-4 7 4v14M9 9h1M14 9h1M9 13h1M14 13h1M10 21v-4h4v4",
  jobs: "M3 7h18v13H3zM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
  custom: "M12 5v14M5 12h14M4 4h4M4 4v4M20 20h-4M20 20v-4",
  disputes: "M12 3v18M5 7h14M5 7l-3 7a4 4 0 0 0 6 0zM19 7l-3 7a4 4 0 0 0 6 0z",
  safety: "M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7zM12 8v5M12 16h.01",
  chat: "M4 5h16v11H9l-5 4zM12 8v3M12 13.5h.01",
  support: "M21 12a8 8 0 0 1-11.8 7L3 21l2-6A8 8 0 1 1 21 12z",
  vetting: "M12 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM8.5 14L7 22l5-3 5 3-1.5-8",
  skills: "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z",
  questions: "M9 9a3 3 0 1 1 4 2.8c-.6.3-1 .9-1 1.6V14M12 18h.01M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
  training: "M2 9l10-5 10 5-10 5zM6 11v5c3 2 9 2 12 0v-5",
  money: "M3 6h18v13H3zM16 12h2M3 10h18",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 4 5.600 4 9s-1.500 6.500-4 9c-2.500-2.500-4-5.600-4-9s1.500-6.500 4-9z",
  pin: "M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  crm: "M3 5h18M3 12h18M3 19h18M7 5v14",
  social: "M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.6 13.5l6.8 4M15.4 6.5l-6.8 4",
  audit: "M9 4h6M9 2h6v4H9zM6 4H5a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-1M8 11h8M8 15h5",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 2.9-1.2V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
};

type Item = { to: string; label: string; icon: string; badge?: (c: Counts) => number; urgent?: (c: Counts) => boolean };
export const ADMIN_NAV: { title: string; items: Item[] }[] = [
  { title: "", items: [{ to: "/admin", label: "Overview", icon: I.overview }, { to: "/admin/countries", label: "Countries", icon: I.globe }, { to: "/admin/locations", label: "Locations", icon: I.pin }] },
  { title: "People", items: [
    { to: "/admin/users", label: "Users", icon: I.users },
    { to: "/admin/businesses", label: "Businesses", icon: I.business, badge: (c) => c.businesses_pending },
  ] },
  { title: "Marketplace", items: [
    { to: "/admin/jobs", label: "Jobs", icon: I.jobs },
    { to: "/admin/custom-requests", label: "Custom requests", icon: I.custom, badge: (c) => c.custom_skills },
    { to: "/admin/disputes", label: "Disputes", icon: I.disputes, badge: (c) => c.disputes_open, urgent: (c) => c.disputes_open > 0 },
  ] },
  { title: "Trust & safety", items: [
    { to: "/admin/safety", label: "Safety alerts", icon: I.safety, badge: (c) => c.safety_open, urgent: (c) => c.safety_urgent > 0 },
    { to: "/admin/chat-reports", label: "Chat reports", icon: I.chat, badge: (c) => c.chat_reports_open, urgent: (c) => c.chat_reports_open > 0 },
    { to: "/admin/support", label: "Support inbox", icon: I.support, badge: (c) => c.tickets_open, urgent: (c) => c.tickets_urgent > 0 },
    { to: "/admin/vetting", label: "Vetting", icon: I.vetting, badge: (c) => c.vetting_reviews || c.assessments_open, urgent: (c) => c.vetting_reviews > 0 },
    { to: "/admin/centres", label: "Centres & audits", icon: I.vetting, badge: (c) => c.centre_audits + (c.centre_replies ?? 0), urgent: (c) => c.centre_audits + (c.centre_replies ?? 0) > 0 },
  ] },
  { title: "Skills & learning", items: [
    { to: "/admin/skills", label: "Skills", icon: I.skills },
    { to: "/admin/questions", label: "Test questions", icon: I.questions },
    { to: "/admin/training", label: "Training", icon: I.training, badge: (c) => c.training_attention },
  ] },
  { title: "Money", items: [{ to: "/admin/payouts", label: "Payouts & ledger", icon: I.money, badge: (c) => c.payouts_processing }] },
  { title: "Growth", items: [{ to: "/admin/social", label: "Social & ads", icon: I.social, badge: (c) => c.social_drafts },
    { to: "/admin/crm", label: "CRM & outreach", icon: I.crm, badge: (c) => c.crm_overdue, urgent: (c) => c.crm_overdue > 0 }] },
  { title: "System", items: [
    { to: "/admin/audit", label: "Audit log", icon: I.audit },
    { to: "/admin/settings", label: "Settings", icon: I.settings },
  ] },
];

/** Pages about Hourpay as a whole: the country filter doesn't change what they show. */
const EVERYWHERE = /^\/admin\/(countries|skills|questions|audit|social|crm)(\/|$)/;

/** The signed-in staff member's photo or initials. Tap for who's signed in, the app and signing out. */
function AccountMenu() {
  const { me, logout } = useApp();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("focusin", outside); document.removeEventListener("keydown", esc); };
  }, [open]);
  if (!me) return null;
  return (
    <div className="menu-wrap admin-account" ref={wrap}>
      <button ref={button} type="button" className="avatar-btn" aria-label="Your account" aria-expanded={open} aria-controls="admin-account-menu" onClick={() => setOpen(!open)}>
        <Avatar name={me.name ?? "Admin"} url={me.avatarUrl} />
      </button>
      {open && (
        <div className="menu" id="admin-account-menu">
          <p className="admin-account-who"><b>{me.name ?? "Admin"}</b><span className="small muted">{me.phone}</span></p>
          <Link to="/me">My Profile</Link>
          <Link to="/jobs">Open app</Link>
          <button type="button" onClick={logout}>Log out</button>
        </div>
      )}
    </div>
  );
}

/** The admin area: its own layout and navigation, separate from the worker/hirer app and its bottom bar. */
export function AdminShell({ children }: { children: ReactNode }) {
  const { me, logout } = useApp();
  const [counts, setCounts] = useState<Counts | null>(null);
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  // One filter for the whole console: api() adds it to every admin read, and changing it reloads the page being shown.
  const [country, setCountry] = useState(getAdminCountry);
  const [elsewhere, setElsewhere] = useState(0); // urgent safety alerts the filter is hiding
  const list = useCountries()?.countries;
  const pick = useCallback((code: string) => { setAdminCountry(code); setCountry(code); }, []);
  const refresh = useCallback(() => {
    api<{ counts: Counts; urgentElsewhere: number }>("GET", "/v1/admin/overview").then((o) => { if (getAdminCountry() !== country) return; setCounts(o.counts); setElsewhere(o.urgentElsewhere); }).catch(() => {});
  }, [country]);
  useEffect(() => {
    if (me?.role !== "admin") return;
    refresh();
    const t = setInterval(refresh, 30_000);
    return () => clearInterval(t);
  }, [me?.role, refresh]);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    document.title = "Hourpay Admin";
    return () => { document.title = "Hourpay"; };
  }, []);

  if (!isLoggedIn()) return <Navigate to="/login" replace />;
  if (!me) return <Loading as="page" />;
  if (me.role !== "admin") {
    return (
      <div className="center"><div className="stack center-text"><h1>Admins only</h1><p className="muted">This area is for Hourpay staff.</p><Link className="btn primary" to="/jobs">Go to Hourpay</Link></div></div>
    );
  }
  const urgent = counts ? counts.safety_urgent + counts.tickets_urgent + counts.disputes_open : 0;

  return (
    <CountsCtx.Provider value={{ counts, refresh }}>
      <div className="admin">
        <header className="admin-top">
          <button className="admin-menu" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            {urgent > 0 && <span className="admin-dot" aria-label={`${urgent} urgent`} />}
          </button>
          <Link to="/admin" className="logo plain" aria-label="Hourpay admin"><Logo height={24} tone="inverse" /> <span className="admin-tag">Admin</span></Link>
          <div className="admin-top-right">
            <select className="input admin-country" aria-label="Country" value={country} onChange={(e) => pick(e.target.value)}>
              <option value="">All countries</option>
              {country && !list && <option value={country}>{country}</option>}
              {list?.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
            <AccountMenu />
          </div>
        </header>
        <nav className={`admin-nav ${open ? "open" : ""}`} aria-label="Admin">
          {ADMIN_NAV.map((g) => (
            <div key={g.title || "top"} className="admin-nav-group">
              {g.title && <p className="admin-nav-title">{g.title}</p>}
              {g.items.map((it) => {
                const n = counts && it.badge ? it.badge(counts) : 0;
                return (
                  <NavLink key={it.to} to={it.to} end={it.to === "/admin"}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d={it.icon} /></svg>
                    <span className="grow">{it.label}</span>
                    {n > 0 && <span className={`admin-badge ${counts && it.urgent?.(counts) ? "urgent" : ""}`}>{n}</span>}
                  </NavLink>
                );
              })}
            </div>
          ))}
          <div className="admin-nav-group admin-nav-foot">
            <button className="btn ghost sm" onClick={logout}>Log out</button>
          </div>
        </nav>
        {open && <div className="admin-scrim" onClick={() => setOpen(false)} aria-hidden="true" />}
        <main className="admin-main">
          {country && (
            <p className="banner info small row-between admin-scope">
              <span>{EVERYWHERE.test(pathname) ? "This page covers every country." : pathname.startsWith("/admin/payouts") ? "Withdrawals and totals below are for this country, in its own currency. The ledger check covers every country." : <>Showing <b>{list?.find((c) => c.code === country)?.name ?? country}</b> only.</>}
                {elsewhere > 0 && <b className="danger-text"> {elsewhere} urgent safety alert{elsewhere === 1 ? "" : "s"} in other countries.</b>}</span>
              <button className="link-btn" onClick={() => pick("")}>Show all countries</button>
            </p>
          )}
          <Suspense key={country} fallback={<Loading as="clock" />}>{children}</Suspense></main>
      </div>
    </CountsCtx.Provider>
  );
}
