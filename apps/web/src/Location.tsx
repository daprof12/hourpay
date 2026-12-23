import { useEffect, useState } from "react";
import { api, ApiError, cachedGet, RegionWord, regionWord } from "./api";
import { useApp, usePosition, type GeoStatus } from "./App";
import { CountryChip, useViewCountry } from "./Country";

export interface Area { state: string; city: string | null }
export interface LocationPrefs { mode: "nearby" | "areas"; radiusKm: number; areas: Area[]; here?: { state: string; city: string } | null }
type StateList = { state: string; cities: string[] }[];

export const useStates = () => {
  const [s, setS] = useState<StateList>([]);
  useEffect(() => {
    cachedGet<StateList>("/v1/locations").then(setS).catch(() => {});
  }, []);
  return s;
};

/** The user's saved location filter (server-side so it follows them across devices). */
export function useLocationPrefs() {
  const [prefs, setPrefs] = useState<LocationPrefs | null>(null);
  useEffect(() => { api<LocationPrefs>("GET", "/v1/me/location-prefs").then(setPrefs).catch(() => setPrefs({ mode: "nearby", radiusKm: 10, areas: [] })); }, []);
  const save = async (p: LocationPrefs) => {
    const saved = await api<LocationPrefs>("PUT", "/v1/me/location-prefs", { mode: p.mode, radiusKm: p.radiusKm, areas: p.areas });
    setPrefs((old) => ({ ...saved, here: old?.here ?? null }));
    return saved;
  };
  return { prefs, save };
}

export const areaLabel = (a: Area) => (a.city ? `${a.city}, ${a.state}` : `All of ${a.state}`);

export function summary(p: LocationPrefs, status: GeoStatus, here?: { city: string; state: string } | null) {
  if (p.mode === "areas") {
    const [first, ...rest] = p.areas;
    return first ? `${first.city ?? first.state}${rest.length ? ` +${rest.length}` : ""}` : "Choose areas";
  }
  if (status === "off" && !here) return "Near me · location off";
  return `Near me · ${p.radiusKm} km${here ? ` · ${here.city}` : ""}`;
}

/** Query string for the current filter: GPS point only when we really have one. */
export const searchQuery = (pos: { lat: number; lng: number; real: boolean }) =>
  pos.real ? `lat=${pos.lat.toFixed(5)}&lng=${pos.lng.toFixed(5)}` : "";

const RADII = [2, 5, 10, 25, 50];

/** Chip that opens the location sheet: "Near me" (recommended) or any number of states/cities. */
export function LocationBar({
  prefs, status, here, onDetect, onSave, open: openProp, onOpenChange,
}: {
  prefs: LocationPrefs; status: GeoStatus; here?: { state: string; city: string } | null; onDetect: () => void; onSave: (p: LocationPrefs) => Promise<unknown>;
  open?: boolean | "areas"; onOpenChange?: (o: boolean | "areas") => void;
}) {
  const [openInt, setOpenInt] = useState<boolean | "areas">(false);
  const open = openProp ?? openInt;
  const setOpen = onOpenChange ?? setOpenInt;
  return (
    <>
      <button className="loc-chip" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
        <span>{summary(prefs, status, here)}</span>
        <span className="caret" aria-hidden="true">▾</span>
      </button>
      {open && <LocationSheet initial={open === "areas" ? { ...prefs, mode: "areas" } : prefs} status={status} here={here} onDetect={onDetect} onClose={() => setOpen(false)} onSave={onSave} />}
    </>
  );
}

function LocationSheet({
  initial, status, here, onDetect, onClose, onSave,
}: {
  initial: LocationPrefs; status: GeoStatus; here?: { state: string; city: string } | null; onDetect: () => void; onClose: () => void; onSave: (p: LocationPrefs) => Promise<unknown>;
}) {
  const { toast } = useApp();
  const states = useStates();
  const [p, setP] = useState<LocationPrefs>(initial);
  const [st, setSt] = useState("");
  const [city, setCity] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const cities = states.find((s) => s.state === st)?.cities ?? [];

  function add() {
    if (!st) return;
    const a: Area = { state: st, city: city || null };
    // Adding "All of Lagos" replaces individual Lagos cities; a city already covered by its whole state is skipped.
    const covered = p.areas.some((x) => x.state === a.state && (!x.city || x.city === a.city));
    if (covered) return setErr(`${areaLabel(a)} is already included`);
    if (p.areas.length >= 10) return setErr("You can choose up to 10 areas");
    setErr("");
    setP({ ...p, areas: [...p.areas.filter((x) => !(a.city === null && x.state === a.state)), a] });
    setCity("");
  }

  async function save() {
    setBusy(true);
    setErr("");
    try {
      await onSave(p);
      toast(p.mode === "nearby" ? `Showing within ${p.radiusKm} km of you` : `Showing ${p.areas.map(areaLabel).join(" · ")}`);
      onClose();
    } catch (e) {
      setErr((e as ApiError).problem?.title ?? "Couldn't save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet stack" role="dialog" aria-label="Location">
        <div className="handle" />
        <h2>Where should we look?</h2>
        <div className="seg block" role="group" aria-label="Location mode">
          <button aria-pressed={p.mode === "nearby"} onClick={() => setP({ ...p, mode: "nearby" })}>Near me</button>
          <button aria-pressed={p.mode === "areas"} onClick={() => setP({ ...p, mode: "areas" })}>Choose states & cities</button>
        </div>

        {p.mode === "nearby" ? (
          <div className="stack">
            <p className="small"><span className="chip ok">Recommended</span> Uses your phone's location so you see the closest work and the shortest trips.</p>
            {status === "on" && <p className="banner ok small">📍 Location on{here ? <>: near <b>{here.city}, {here.state}</b></> : ""}</p>}
            {status === "pending" && <p className="banner info small">Finding your location…</p>}
            {status === "off" && (
              <div className="banner warn small stack">
                <span>Location is off{here ? <>. Using your last known area: <b>{here.city}</b></> : ""}. Allow location for this site in your browser settings, then try again.</span>
                <button className="btn secondary sm" onClick={onDetect}>Try again</button>
              </div>
            )}
            <span className="field-label">Distance</span>
            <div className="chips" role="radiogroup" aria-label="Distance">
              {RADII.map((r) => (
                <button key={r} role="radio" aria-checked={p.radiusKm === r} className={`pick ${p.radiusKm === r ? "on" : ""}`} onClick={() => setP({ ...p, radiusKm: r })}>{r} km</button>
              ))}
            </div>
          </div>
        ) : (
          <div className="stack">
            <p className="muted small">Add as many {regionWord()}s and cities as you like (up to 10). Pick "All cities" to cover a whole {regionWord()}.</p>
            <div className="grid2">
              <select className="input" aria-label={RegionWord()} value={st} onChange={(e) => { setSt(e.target.value); setCity(""); }}>
                <option value="">State…</option>
                {states.map((s) => <option key={s.state} value={s.state}>{s.state}</option>)}
              </select>
              <select className="input" aria-label="City" value={city} disabled={!st} onChange={(e) => setCity(e.target.value)}>
                <option value="">All cities</option>
                {cities.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <button className="btn secondary" disabled={!st} onClick={add}>+ Add {st ? (city ? `${city}, ${st}` : `all of ${st}`) : "area"}</button>
            {p.areas.length > 0 ? (
              <ul className="area-chips" aria-label="Chosen areas">
                {p.areas.map((a) => (
                  <li key={`${a.state}|${a.city}`}>
                    {areaLabel(a)}
                    <button aria-label={`Remove ${areaLabel(a)}`} onClick={() => setP({ ...p, areas: p.areas.filter((x) => x !== a) })}>✕</button>
                  </li>
                ))}
              </ul>
            ) : <p className="muted small">No areas yet.</p>}
          </div>
        )}
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn primary block lg" disabled={busy || (p.mode === "areas" && p.areas.length === 0)} onClick={save}>{busy ? "Saving…" : "Show results"}</button>
      </div>
    </div>
  );
}

/** Empty-state guidance when the server can't search yet (no location, or no areas picked). */
export function LocationNeeded({ code, onDetect, onOpen }: { code: string; onDetect: () => void; onOpen: () => void }) {
  return (
    <div className="empty">
      <h3>{code === "areas_needed" ? "Pick where you want to look" : "Where are you?"}</h3>
      <p className="muted">{code === "areas_needed" ? `Add at least one ${regionWord()} or city.` : "Turn on location to see what's nearby (recommended), or choose states and cities instead."}</p>
      <div className="row wrap" style={{ justifyContent: "center" }}>
        {code !== "areas_needed" && <button className="btn primary" onClick={onDetect}>Use my location</button>}
        <button className="btn secondary" onClick={onOpen}>Choose states & cities</button>
      </div>
    </div>
  );
}

/**
 * Everything a "search by location" page needs: GPS, saved filter, a human label for where you are,
 * and the results of `path` (re-fetched whenever the location or filter changes).
 */
export function useLocationSearch<T>(path: string, extraQuery = "") {
  const view = useViewCountry();
  const local = view.local; // another country, or one whose cities we don't know yet: the whole country, no location needed
  const pos = usePosition(local);
  const { prefs, save } = useLocationPrefs();
  const [here, setHere] = useState<{ state: string; city: string } | null>(null);
  const [data, setData] = useState<T | null>(null);
  const [problem, setProblem] = useState<{ code: string; title: string } | null>(null);
  const [open, setOpen] = useState<boolean | "areas">(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (pos.real) api("GET", `/v1/locations/resolve?lat=${pos.lat}&lng=${pos.lng}`).then(setHere).catch(() => {});
    else if (prefs?.here) setHere(prefs.here);
  }, [pos.real, pos.lat, pos.lng, prefs?.here]);

  useEffect(() => {
    if (!prefs || (local && prefs.mode === "nearby" && pos.status === "pending")) return; // wait for GPS before deciding
    setProblem(null);
    setData(null);
    const qs = [local && searchQuery(pos), view.query, extraQuery].filter(Boolean).join("&");
    let live = true; // a slow answer for the last filter or country mustn't replace this one's
    api<T>("GET", `${path}${qs ? "?" + qs : ""}`)
      .then((d) => live && setData(d))
      .catch((e) => { if (!live) return; setData(null); setProblem((e as ApiError).problem ?? { code: "network", title: "Couldn't load" }); });
    return () => { live = false; };
  }, [prefs, pos.status, pos.real, pos.lat, pos.lng, path, extraQuery, tick, local, view.query]);

  const bar = prefs && (
    <div className="row wrap loc-bar">
      <CountryChip />
      {local && <LocationBar prefs={prefs} status={pos.status} here={here} onDetect={pos.detect} onSave={save} open={open} onOpenChange={setOpen} />}
    </div>
  );
  const needed = problem && (problem.code === "location_needed" || problem.code === "areas_needed")
    ? <LocationNeeded code={problem.code} onDetect={pos.detect} onOpen={() => setOpen("areas")} />
    : null;
  return { pos, view, prefs, here, data, problem, bar, needed, reload: () => setTick((t) => t + 1) };
}
