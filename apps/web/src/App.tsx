import { createContext, lazy, useCallback, useContext, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Loading } from "./Loading";
import { api, isLoggedIn, saveTokens, setAdminCountry, setHomeCountry, setOnLoggedOut } from "./api";
import { LivenessHost } from "./Liveness";
import { PinHost } from "./Pin";
import { OfflineBanner } from "./Offline";
import { Login } from "./pages/Login";
import { Onboarding } from "./pages/Onboarding";
import { Feed, JobDetail } from "./pages/Worker";
import { HireNearby, MyJobs, PostJob } from "./pages/Hire";
import { GigDetail } from "./pages/Gigs";
import { ImpactPage } from "./pages/Performance";
import { Work, HandshakePage } from "./pages/Work";
import { ShiftPage } from "./pages/Shift";
import { TrackPage } from "./Safety";
import { GuarantorPage } from "./Verification";
import { Statement } from "./pages/Statement";
import { Wallet } from "./pages/Wallet";
import { WalletAdded } from "./PayIn";
import { Me, Support } from "./pages/Me";
import { AdminShell } from "./AdminShell";
import { Landing } from "./pages/Landing";
import { AssessmentPage, Grow, ReviewPage, TestPage } from "./pages/Grow";
import { AdminBusinesses, BusinessConsole } from "./pages/Business";
import { PublicBusiness, PublicProfile } from "./pages/Profile";
import { PrivacyPage, TermsPage } from "./pages/Legal";
import { CertificatePage } from "./pages/Certificate";
import { Logo } from "./Logo";
import { WhatsAppAsk } from "./WhatsAppAsk";
import { NotOpenHere, setViewCountry } from "./Country";
import { setFeeCountry } from "./fees";
import { Messages, ThreadPage } from "./pages/Messages";
import { Notifications } from "./pages/Alerts";
import { hasPushSubscription, registerServiceWorker, showSystemNotification } from "./push";
import { captureAcquisition, sendAcquisition } from "./acquisition";

captureAcquisition();

/** Load one named export of a page module on first use (its own download chunk). */
function page<M>(load: () => Promise<M>, name: keyof M) {
  return lazy(async () => ({ default: (await load())[name] as unknown as ComponentType }));
}
const adminOps = () => import("./pages/AdminOps");
const adminCore = () => import("./pages/Admin");
const adminCrm = () => import("./pages/AdminCrm");
const adminDetail = () => import("./pages/AdminDetail");
const AdminCountries = page(() => import("./pages/AdminCountries"), "AdminCountries");
const AdminLocations = page(() => import("./pages/AdminLocations"), "AdminLocations");
const AdminJobDetail = page(adminDetail, "AdminJobDetail");
const AdminShiftDetail = page(adminDetail, "AdminShiftDetail");
const AdminPayoutDetail = page(adminDetail, "AdminPayoutDetail");
const AdminLedgerEntry = page(adminDetail, "AdminLedgerEntry");
const AdminSafetyDetail = page(adminDetail, "AdminSafetyDetail");
const AdminOverview = page(adminCore, "AdminOverview");
const AdminQuestions = page(adminCore, "AdminQuestions");
const AdminSkills = page(adminCore, "AdminSkills");
const AdminTraining = page(adminCore, "AdminTraining");
const AdminVetting = page(adminCore, "AdminVetting");
const AdminAudit = page(adminOps, "AdminAudit");
const AdminCustomRequests = page(adminOps, "AdminCustomRequests");
const AdminDisputes = page(adminOps, "AdminDisputes");
const AdminJobs = page(adminOps, "AdminJobs");
const AdminPayouts = page(adminOps, "AdminPayouts");
const AdminSafety = page(adminOps, "AdminSafety");
const AdminSettings = page(adminOps, "AdminSettings");
const AdminUserDetail = page(adminOps, "AdminUserDetail");
const AdminUsers = page(adminOps, "AdminUsers");
const AdminCentres = page(adminOps, "AdminCentres");
const AdminSupport = page(() => import("./pages/AdminSupport"), "AdminSupport");
const AdminSocial = page(() => import("./pages/AdminSocial"), "AdminSocial");
const CanvaReturn = page(() => import("./pages/DesignEditor"), "CanvaReturn");
const AdminChatReports = page(() => import("./pages/AdminChatReports"), "AdminChatReports");
const CrmAutomations = page(adminCrm, "CrmAutomations");
const CrmCampaigns = page(adminCrm, "CrmCampaigns");
const CrmContact = page(adminCrm, "CrmContact");
const CrmContacts = page(adminCrm, "CrmContacts");
const CrmDashboard = page(adminCrm, "CrmDashboard");
const CrmPipeline = page(adminCrm, "CrmPipeline");
const CrmSequences = page(adminCrm, "CrmSequences");
const CrmSettings = page(adminCrm, "CrmSettings");
const CrmTasks = page(adminCrm, "CrmTasks");
const CrmTemplates = page(adminCrm, "CrmTemplates");

export interface MeData {
  id: string;
  phone: string;
  name: string | null;
  role: string;
  kycLevel: number;
  ninVerified: boolean;
  shieldKobo: number;
  extraSafety: boolean;
  skills: { category: string; name: string; rateKobo: number; radiusKm: number; lat: number; lng: number; vetted: boolean; vettedUntil: string | null; reassessAfter?: string | null; badgePaused?: boolean }[];
  lastFaceCheckAt: string | null;
  avatarUrl?: string | null;
  /** Home country: where they work, hire and get paid. workOpen false: they can only look around for now. */
  country: { code: string; name: string; workOpen: boolean; hasPlaces: boolean; idName: string; timeZone: string };
  maxShieldKobo: number;
  minShieldKobo: number;
  /** Smallest top-up and withdrawal, and the most a cash or transfer job may pay one worker a day. */
  limits: { minDepositKobo: number; minWithdrawKobo: number; cashDailyCapKobo: number };
  canChangeCountry: boolean;
}
type Mode = "work" | "hire";
interface Ctx {
  me: MeData | null;
  reload: () => Promise<void>;
  mode: Mode;
  setMode: (m: Mode) => void;
  toast: (msg: string) => void;
  logout: () => void;
}
const AppCtx = createContext<Ctx>(null!);
export const useApp = () => useContext(AppCtx);

export type GeoStatus = "pending" | "on" | "off";
/**
 * Current position. `status` says whether we really know it: "off" means the browser denied or timed out,
 * and lat/lng is then only a Lagos placeholder (callers must not treat it as the user's location).
 */
export function usePosition(enabled = true) {
  const [pos, setPos] = useState<{ lat: number; lng: number; accuracy: number; real: boolean; status: GeoStatus }>(
    { lat: 6.4474, lng: 3.4723, accuracy: 50, real: false, status: navigator.geolocation ? "pending" : "off" },
  );
  const detect = useCallback(() => {
    if (!navigator.geolocation) return;
    setPos((p) => ({ ...p, status: "pending" }));
    navigator.geolocation.getCurrentPosition(
      (p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, real: true, status: "on" }),
      () => setPos((p) => ({ ...p, real: false, status: "off" })),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 },
    );
  }, []);
  useEffect(() => { if (enabled) detect(); }, [detect, enabled]);
  return { ...pos, detect };
}

function Shell({ children }: { children: ReactNode }) {
  const { mode, setMode, me } = useApp();
  const loc = useLocation();
  // Offers waiting for the hirer's answer, shown on "My jobs". Refreshed on every page change and each minute.
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    if (mode !== "hire" || !me) { setWaiting(0); return; }
    let live = true;
    const get = () => api<{ count: number }>("GET", "/v1/offers/waiting").then((r) => live && setWaiting(r.count)).catch(() => {});
    get();
    const t = setInterval(get, 60_000);
    window.addEventListener("hp:offers", get);
    return () => { live = false; clearInterval(t); window.removeEventListener("hp:offers", get); };
  }, [mode, me?.id, loc.pathname]);
  const workNav = [
    { to: "/jobs", label: "Jobs", icon: "M3 7h18v13H3zM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" },
    { to: "/work", label: "Work", icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2" },
    { to: "/grow", label: "Grow", icon: "M12 20V10M12 10c0-4 3-6 7-6 0 4-3 6-7 6zM12 13c0-3-2-5-6-5 0 3 2 5 6 5" },
    { to: "/wallet", label: "Wallet", icon: "M3 6h18v13H3zM16 12h2" },
    { to: "/me", label: "My Profile", icon: "M5 4h14v16H5zM12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM8 17c1-2 7-2 8 0" },
  ];
  const hireNav = [
    { to: "/hire", label: "My jobs", icon: "M3 7h18v13H3zM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" },
    { to: "/hire/workers", label: "Nearby", icon: "M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21zM12 7.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z" },
    { to: "/work", label: "Visits", icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2" },
    { to: "/wallet", label: "Wallet", icon: "M3 6h18v13H3zM16 12h2" },
  ];
  const nav = mode === "work" ? workNav : hireNav;
  return (
    <div className="shell">
      <header className="topbar">
        <NavLink to={mode === "hire" ? "/hire" : "/jobs"} end className="logo logo-link" aria-label={mode === "hire" ? "Home: My jobs" : "Home: Jobs"}><Logo height={28} /></NavLink>
        <div className="topbar-right">
          <div className="seg" role="group" aria-label="Mode">
            <button aria-pressed={mode === "work"} onClick={() => setMode("work")}>Find work</button>
            <button aria-pressed={mode === "hire"} onClick={() => setMode("hire")}>Hire</button>
          </div>
          <InboxButtons />
        </div>
      </header>
      <nav className="sidenav" aria-label="Main">
        {nav.map((n) => (
          <NavLink key={n.to} to={n.to} end>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={n.icon} /></svg>
            <span>{n.label}</span>
            {n.to === "/hire" && waiting > 0 && <b className="nav-badge" aria-label={`${waiting} offer${waiting === 1 ? "" : "s"} to answer`}>{waiting > 9 ? "9+" : waiting}</b>}
          </NavLink>
        ))}
        {mode === "hire" && <NavLink to="/me"><svg viewBox="0 0 24 24" aria-hidden="true"><path d={workNav[4].icon} /></svg><span>My Profile</span></NavLink>}
      </nav>
      <main className="content">
        {(loc.pathname === "/jobs" || loc.pathname === "/hire") && me?.country.workOpen && <WhatsAppAsk />}
        {children}
      </main>
    </div>
  );
}

/**
 * Messages and Notifications in the top bar, with unread counts. Checks every 20 s and on each page change. New notices pop up
 * as a toast while the app is in view, or as a system notification in a background tab (unless this browser gets real push).
 */
function InboxButtons() {
  const { me, toast } = useApp();
  const loc = useLocation();
  const nav = useNavigate();
  const [n, setN] = useState({ notifications: 0, messages: 0 });
  useEffect(() => { registerServiceWorker(); }, []);
  useEffect(() => {
    const go = (e: MessageEvent) => { if (e.data?.type === "hp:navigate") nav(new URL(e.data.url).pathname); };
    navigator.serviceWorker?.addEventListener("message", go);
    return () => navigator.serviceWorker?.removeEventListener("message", go);
  }, [nav]);
  useEffect(() => {
    if (!me) return;
    let live = true;
    const get = async () => {
      try {
        const r = await api<{ notifications: number; messages: number; latest: { id: string; title: string; body: string; link: string | null }[] }>("GET", "/v1/inbox/summary");
        if (!live) return;
        setN({ notifications: r.notifications, messages: r.messages });
        const seen = new Set<string>(JSON.parse(sessionStorage.getItem("hp.seen") ?? "null") ?? r.latest.map((x) => x.id));
        const fresh = r.latest.filter((x) => !seen.has(x.id) && !(x.link && location.pathname === x.link));
        if (fresh.length) {
          if (document.hidden) { if (!(await hasPushSubscription())) for (const f of fresh) showSystemNotification({ ...f, tag: f.id }); }
          else toast(fresh[0].title);
        }
        sessionStorage.setItem("hp.seen", JSON.stringify([...new Set([...seen, ...r.latest.map((x) => x.id)])].slice(-100)));
      } catch { /* offline: try again next time */ }
    };
    get();
    const t = setInterval(get, 20_000);
    window.addEventListener("hp:inbox", get);
    return () => { live = false; clearInterval(t); window.removeEventListener("hp:inbox", get); };
  }, [me?.id, loc.pathname]);
  const badge = (k: number, what: string) => k > 0 && <b className="nav-badge top" aria-label={`${k} unread ${what}`}>{k > 9 ? "9+" : k}</b>;
  return (
    <div className="topbar-icons">
      <NavLink to="/messages" className="icon-btn" aria-label="Messages" title="Messages">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>{badge(n.messages, "messages")}
      </NavLink>
      <NavLink to="/notifications" className="icon-btn" aria-label="Notifications" title="Notifications">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0" /></svg>{badge(n.notifications, "notifications")}
      </NavLink>
    </div>
  );
}

const LOOK_ONLY = /^\/(jobs(\/[^/]+)?|hire\/workers|gigs\/(?!mine)[^/]+|notifications)$/;
function Gate({ children }: { children: ReactNode }) {
  const { me } = useApp();
  const { pathname } = useLocation();
  if (!isLoggedIn()) return <Navigate to="/login" replace />;
  if (!me) return <Loading as="page" />;
  if (me.kycLevel < 1) {
    if (me.country.workOpen) return <Navigate to="/onboarding" replace />;
    // Their country isn't open yet, so there's no ID check to do: they can look around, and nothing else.
    if (!LOOK_ONLY.test(pathname)) return <Shell><NotOpenHere profile={pathname === "/me"} /></Shell>;
  }
  return <Shell>{children}</Shell>;
}

/** Gigs now live in Hire → Nearby (Workers | Gigs). Old /gigs links keep their filters. */
function GigsRedirect() {
  const { search } = useLocation();
  const q = new URLSearchParams(search);
  q.set("view", "gigs");
  return <Navigate to={`/hire/workers?${q}`} replace />;
}

function Root() {
  const [me, setMe] = useState<MeData | null>(null);
  const [mode, setModeState] = useState<Mode>((localStorage.getItem("hp.mode") as Mode) ?? "work");
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const navigate = useNavigate();

  const reload = useCallback(async () => {
    if (!isLoggedIn()) return setMe(null);
    try {
      const m = await api<MeData>("GET", "/v1/me");
      setHomeCountry(m.country.code);
      setFeeCountry(m.country.code);
      setMe(m);
      sendAcquisition();
    } catch {
      setMe(null);
    }
  }, []);
  const logout = useCallback(() => {
    api("POST", "/v1/auth/logout").catch(() => {});
    saveTokens(null);
    setViewCountry(null);
    setAdminCountry("");
    setHomeCountry("NG");
    setMe(null);
    navigate("/login");
  }, [navigate]);

  useEffect(() => {
    setOnLoggedOut(() => navigate("/login"));
    reload();
  }, [reload, navigate]);

  // Keep the Find work / Hire toggle in step with deep links and back/forward.
  const { pathname } = useLocation();
  useEffect(() => {
    const m: Mode | null = pathname.startsWith("/hire") ? "hire" : pathname.startsWith("/jobs") || pathname.startsWith("/grow") ? "work" : null;
    if (m) {
      localStorage.setItem("hp.mode", m);
      setModeState(m);
    }
  }, [pathname]);

  const ctx: Ctx = {
    me, reload, mode, logout,
    setMode: (m) => {
      localStorage.setItem("hp.mode", m);
      setModeState(m);
      navigate(m === "work" ? "/jobs" : "/hire");
    },
    toast: (m) => {
      setToastMsg(m);
      setTimeout(() => setToastMsg(null), 3500);
    },
  };

  return (
    <AppCtx.Provider value={ctx}>
      <Routes>
        <Route path="/" element={isLoggedIn() ? <Navigate to={mode === "hire" ? "/hire" : "/jobs"} replace /> : <Landing />} />
        <Route path="/welcome" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="/onboarding" element={isLoggedIn() ? <Onboarding /> : <Navigate to="/login" />} />
        <Route path="/jobs" element={<Gate><Feed /></Gate>} />
        <Route path="/jobs/:id" element={<Gate><JobDetail /></Gate>} />
        <Route path="/hire" element={<Gate><MyJobs /></Gate>} />
        <Route path="/hire/new" element={<Gate><PostJob /></Gate>} />
        <Route path="/hire/workers" element={<Gate><HireNearby /></Gate>} />
        <Route path="/gigs" element={<GigsRedirect />} />
        <Route path="/gigs/mine" element={<Navigate to="/me?tab=gigs" replace />} />
        <Route path="/gigs/:id" element={<Gate><GigDetail /></Gate>} />
        <Route path="/me/performance" element={<Navigate to="/me?tab=performance" replace />} />
        <Route path="/impact" element={<ImpactPage />} />
        <Route path="/work" element={<Gate><Work /></Gate>} />
        <Route path="/messages" element={<Gate><Messages /></Gate>} />
        <Route path="/messages/:id" element={<Gate><ThreadPage /></Gate>} />
        <Route path="/notifications" element={<Gate><Notifications /></Gate>} />
        <Route path="/me/alerts" element={<Navigate to="/me?tab=notifications" replace />} />
        <Route path="/handshake/:id" element={<Gate><HandshakePage /></Gate>} />
        <Route path="/shift/:id" element={<Gate><ShiftPage /></Gate>} />
        <Route path="/wallet" element={<Gate><Wallet /></Gate>} />
        <Route path="/wallet/statement" element={<Gate><Statement /></Gate>} />
        <Route path="/wallet/added" element={<Gate><WalletAdded /></Gate>} />
        <Route path="/me" element={<Gate><Me /></Gate>} />
        <Route path="/support" element={<Gate><Support /></Gate>} />
        <Route path="/grow" element={<Gate><Grow /></Gate>} />
        <Route path="/grow/assessments/:id" element={<Gate><AssessmentPage /></Gate>} />
        <Route path="/grow/assessments/:id/test" element={<Gate><TestPage /></Gate>} />
        <Route path="/grow/assessments/:id/review" element={<Gate><ReviewPage /></Gate>} />
        <Route path="/business" element={<Gate><BusinessConsole /></Gate>} />
        {/* Admin: its own area and layout, outside the worker/hirer app. */}
        <Route path="/admin" element={<AdminShell><AdminOverview /></AdminShell>} />
        <Route path="/admin/users" element={<AdminShell><AdminUsers /></AdminShell>} />
        <Route path="/admin/users/:id" element={<AdminShell><AdminUserDetail /></AdminShell>} />
        <Route path="/admin/businesses" element={<AdminShell><AdminBusinesses /></AdminShell>} />
        <Route path="/admin/jobs" element={<AdminShell><AdminJobs /></AdminShell>} />
        <Route path="/admin/jobs/:id" element={<AdminShell><AdminJobDetail /></AdminShell>} />
        <Route path="/admin/shifts/:id" element={<AdminShell><AdminShiftDetail /></AdminShell>} />
        <Route path="/admin/safety/:id" element={<AdminShell><AdminSafetyDetail /></AdminShell>} />
        <Route path="/admin/payouts/:id" element={<AdminShell><AdminPayoutDetail /></AdminShell>} />
        <Route path="/admin/ledger/:id" element={<AdminShell><AdminLedgerEntry /></AdminShell>} />
        <Route path="/admin/custom-requests" element={<AdminShell><AdminCustomRequests /></AdminShell>} />
        <Route path="/admin/disputes" element={<AdminShell><AdminDisputes /></AdminShell>} />
        <Route path="/admin/safety" element={<AdminShell><AdminSafety /></AdminShell>} />
        <Route path="/admin/chat-reports" element={<AdminShell><AdminChatReports /></AdminShell>} />
        <Route path="/admin/support" element={<AdminShell><AdminSupport /></AdminShell>} />
        <Route path="/admin/vetting" element={<AdminShell><AdminVetting /></AdminShell>} />
        <Route path="/admin/centres" element={<AdminShell><AdminCentres /></AdminShell>} />
        <Route path="/admin/skills" element={<AdminShell><AdminSkills /></AdminShell>} />
        <Route path="/admin/questions" element={<AdminShell><AdminQuestions /></AdminShell>} />
        <Route path="/admin/training" element={<AdminShell><AdminTraining /></AdminShell>} />
        <Route path="/admin/payouts" element={<AdminShell><AdminPayouts /></AdminShell>} />
        <Route path="/admin/social" element={<AdminShell><AdminSocial /></AdminShell>} />
        <Route path="/admin/social/canva-return" element={<AdminShell><CanvaReturn /></AdminShell>} />
        <Route path="/admin/crm" element={<AdminShell><CrmDashboard /></AdminShell>} />
        <Route path="/admin/countries" element={<AdminShell><AdminCountries /></AdminShell>} />
        <Route path="/admin/locations" element={<AdminShell><AdminLocations /></AdminShell>} />
        <Route path="/admin/crm/contacts" element={<AdminShell><CrmContacts /></AdminShell>} />
        <Route path="/admin/crm/contacts/:id" element={<AdminShell><CrmContact /></AdminShell>} />
        <Route path="/admin/crm/pipeline" element={<AdminShell><CrmPipeline /></AdminShell>} />
        <Route path="/admin/crm/tasks" element={<AdminShell><CrmTasks /></AdminShell>} />
        <Route path="/admin/crm/campaigns" element={<AdminShell><CrmCampaigns /></AdminShell>} />
        <Route path="/admin/crm/sequences" element={<AdminShell><CrmSequences /></AdminShell>} />
        <Route path="/admin/crm/automations" element={<AdminShell><CrmAutomations /></AdminShell>} />
        <Route path="/admin/crm/templates" element={<AdminShell><CrmTemplates /></AdminShell>} />
        <Route path="/admin/crm/settings" element={<AdminShell><CrmSettings /></AdminShell>} />
        <Route path="/admin/audit" element={<AdminShell><AdminAudit /></AdminShell>} />
        <Route path="/admin/settings" element={<AdminShell><AdminSettings /></AdminShell>} />
        <Route path="/admin/*" element={<Navigate to="/admin" replace />} />
        <Route path="/p/:handle" element={<PublicProfile />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/v/:number" element={<CertificatePage />} />
        <Route path="/b/:id" element={<PublicBusiness />} />
        <Route path="/t/:token" element={<TrackPage />} />
        <Route path="/g/:token" element={<GuarantorPage />} />
        <Route path="*" element={<Navigate to={mode === "hire" ? "/hire" : "/jobs"} replace />} />
      </Routes>
      <LivenessHost />
      <PinHost />
      <OfflineBanner />
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </AppCtx.Provider>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  );
}
