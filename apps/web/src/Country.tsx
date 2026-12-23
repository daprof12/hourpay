import { useEffect, useState, useSyncExternalStore } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, ApiError } from "./api";
import { useApp } from "./App";

export interface CountryRow { code: string; name: string; dial: string; signupOpen: boolean; workOpen: boolean }
interface CountryList { detected: string; countries: CountryRow[] }
let cache: Promise<CountryList> | null = null;
/** Every country, and a first guess at this visitor's (their network, else their device's time zone). Loaded once. */
export function useCountries() {
  const [list, setList] = useState<CountryList | null>(null);
  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    (cache ??= api<CountryList>("GET", `/v1/public/countries?tz=${encodeURIComponent(tz)}`)).then(setList).catch(() => { cache = null; });
  }, []);
  return list;
}

// ---------------------------------------------------------------- the country being looked at
// Kept for this visit only, so the next one starts in the person's own country again.
const KEY = "hp.viewCountry";
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export function setViewCountry(code: string | null) {
  code ? sessionStorage.setItem(KEY, code) : sessionStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

/** Which country's jobs, gigs and workers to show: the person's own, or another they chose to look at. */
export function useViewCountry() {
  const { me } = useApp();
  const list = useCountries();
  const picked = useSyncExternalStore(subscribe, () => sessionStorage.getItem(KEY));
  const home = me?.country ?? { code: "NG", name: "Nigeria", workOpen: true, hasPlaces: true, idName: "NIN", timeZone: "Africa/Lagos" };
  const code = picked ?? home.code, abroad = code !== home.code;
  return {
    code, home, abroad, name: abroad ? list?.countries.find((c) => c.code === code)?.name ?? code : home.name,
    /** We know its states and cities, and it's their own: "near me" and area searches work. */
    local: !abroad && home.hasPlaces,
    query: abroad ? `country=${code}` : "", list: list?.countries ?? [],
  };
}

/** Chip to look at another country's jobs, gigs or workers. */
export function CountryChip() {
  const v = useViewCountry();
  return (
    <label className="loc-chip country-chip">
      <span>{v.name}</span><span className="caret" aria-hidden="true">▾</span>
      <select aria-label="Country to look at" value={v.code} onChange={(e) => setViewCountry(e.target.value === v.home.code ? null : e.target.value)}>
        <option value={v.home.code}>{v.home.name} (yours)</option>
        {v.list.filter((c) => c.code !== v.home.code).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
      </select>
    </label>
  );
}

/** Above a list: that they're looking at another country, or that their own isn't open yet. */
export function CountryNote({ what }: { what: string }) {
  const v = useViewCountry();
  if (v.abroad) {
    return (
      <p className="banner info small">
        You're looking at {what} in <b>{v.name}</b>. You work and hire in your own country, {v.home.name}.{" "}
        <button className="linklike" onClick={() => setViewCountry(null)}>Back to {v.home.name}</button>
      </p>
    );
  }
  return v.home.workOpen ? null : <ClosedNote />;
}

function ClosedNote() {
  const { home } = useViewCountry();
  const { me } = useApp();
  const { pathname } = useLocation();
  const nav = useNavigate();
  // Already verified: it was open before, and staff have paused it.
  if ((me?.kycLevel ?? 0) >= 1) return <p className="banner info"><b>New work in {home.name} is paused for now.</b> Visits already booked and withdrawals carry on as normal.</p>;
  return (
    <div className="banner info stack-sm">
      <b>Hourpay isn't open for paid work in {home.name} yet</b>
      <span>You're signed up and can look around. Jobs, payments and ID checks turn on here once they're ready.</span>
      {home.code !== "NG" && <button className="btn secondary sm" onClick={() => { setViewCountry("NG"); if (pathname !== "/hire/workers") nav("/jobs"); }}>See what's on in Nigeria</button>}
    </div>
  );
}

/** Instead of the apply or book buttons, when the job or gig isn't in a place this person can work or hire in. */
export function useCantBook(country?: string, countryName?: string) {
  const { home } = useViewCountry();
  const { me } = useApp();
  if (country && country !== home.code) return `This is in ${countryName}. You can look, but you work and hire in your own country, ${home.name}.`;
  return home.workOpen ? null : (me?.kycLevel ?? 0) >= 1 ? `New work in ${home.name} is paused for now.` : `Hourpay isn't open for paid work in ${home.name} yet.`;
}

/** Change home country. Possible until the ID check. */
export function HomeCountry({ onDone }: { onDone?: () => void }) {
  const { me, reload, toast } = useApp();
  const list = useCountries();
  const [busy, setBusy] = useState(false);
  if (!me?.canChangeCountry) return null;
  async function change(country: string) {
    setBusy(true);
    try {
      await api("PUT", "/v1/me/country", { country });
      setViewCountry(null);
      await reload();
      toast("Country changed");
      onDone?.();
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't change your country"); } finally { setBusy(false); }
  }
  return (
    <label className="field"><span>Your country</span>
      <select className="input" value={me.country.code} disabled={busy || !list} onChange={(e) => change(e.target.value)}>
        {!list && <option value={me.country.code}>{me.country.name}</option>}
        {list?.countries.filter((c) => c.signupOpen || c.code === me.country.code).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
      </select>
      <small className="muted">Where you live and will work or hire. It can't be changed after your ID check.</small>
    </label>
  );
}

/** Pages that need an open country (wallet, posting, visits), for someone whose country isn't open yet. */
export function NotOpenHere({ profile }: { profile?: boolean }) {
  const { me, logout } = useApp();
  return (
    <section className="stack">
      <div className="page-head"><h1>{profile ? "My Profile" : "Not open here yet"}</h1></div>
      <ClosedNote />
      <div className="card stack">
        {profile && <p>Signed in as <b className="mono">{me?.phone}</b></p>}
        <HomeCountry />
        <div className="row wrap">
          <Link className="btn secondary" to="/jobs">Look at jobs</Link>
          <Link className="btn secondary" to="/hire/workers">Look at workers and gigs</Link>
          {profile && <button className="btn ghost" onClick={logout}>Log out</button>}
        </div>
      </div>
    </section>
  );
}
