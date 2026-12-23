import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Loading } from "../Loading";
import { BackButton } from "../Back";
import { amountText, api, ApiError, areaExample, RegionWord, koboOf, moneyIn, moneySteps, naira, symbolOf } from "../api";
import { useApp, usePosition } from "../App";
import { useStates } from "../Location";
import { CountryChip, CountryNote, useCantBook, useViewCountry } from "../Country";
import { Avatar } from "../Avatar";
import { Stars } from "../Stars";
import { SkillPicker, catOptions } from "../Skills";
import { pctText, useFees } from "../fees";
import { AddMedia, MediaGrid, removeMedia, type MediaItem } from "../Media";

/**
 * Gig listings: a worker's ready-made offer ("I'll design your logo: ₦25,000 in 3 days"). Hirers browse and book in
 * one step; the booking is a funded direct hire, so escrow, clock-in, approval and reviews work as for any job.
 */
export interface Gig {
  id: string; country?: string; countryName?: string; category: string; categoryName: string; title: string; description: string;
  workMode: "onsite" | "remote"; payType: "fixed" | "hourly"; priceKobo: number; hours: number; deliveryDays: number;
  active: boolean; hidden: boolean; sold: number; distanceM?: number; trust?: number; mine?: boolean;
  rank?: { score: number; reasons: string[] };
  /** Photos and videos of the worker's own work. */
  media?: MediaItem[];
  worker?: { id: string; name: string; avatarUrl: string | null; kycLevel: number; vetted: boolean; rating: number | null; reviews: number; jobsDone: number; handle: string | null; city: string | null };
}
interface Category { slug: string; name: string; group: string; highSafety: boolean; rateFloorKobo: number; remoteOk?: boolean }

const gigPrice = (g: Pick<Gig, "payType" | "priceKobo" | "country">) => naira(g.priceKobo, { perHour: g.payType !== "fixed", country: g.country });
const gigTerms = (g: Pick<Gig, "payType" | "hours" | "deliveryDays">) => g.payType === "fixed"
  ? `About ${g.hours} h of work · delivered in ${g.deliveryDays} day${g.deliveryDays > 1 ? "s" : ""}`
  : `${g.hours} h a session · ${g.deliveryDays} session${g.deliveryDays > 1 ? "s" : ""}`;
const km = (m: number) => (m < 1000 ? "under 1 km" : `${(m / 1000).toFixed(1)} km`);

function GigCard({ g }: { g: Gig }) {
  return (
    <Link to={`/gigs/${g.id}`} className="gig-card">
      {(() => { const cover = g.media?.find((m) => m.kind !== "file"); return cover ? <img className="gig-cover" src={cover.thumbUrl!} alt="" loading="lazy" /> : null; })()}
      <div className="row wrap small">
        <span className="chip">{g.categoryName}</span>
        {g.workMode === "remote" ? <span className="chip remote">Remote</span> : <span className="chip">On-site{g.worker?.city ? ` · ${g.worker.city}` : ""}</span>}
        {g.worker?.vetted && <span className="stamp vetted">Vetted</span>}
      </div>
      <h3>{g.title}</h3>
      <div className="price">{gigPrice(g)}{g.payType === "fixed" && <small className="muted"> fixed</small>}</div>
      <p className="muted small">{gigTerms(g)}{g.distanceM !== undefined ? ` · ${km(g.distanceM)} away` : ""}</p>
      {g.worker && (
        <div className="who small">
          <Avatar name={g.worker.name} url={g.worker.avatarUrl} size="sm" />
          <span><b>{g.worker.name}</b> · <Stars rating={g.worker.rating} reviews={g.worker.reviews} empty="New" /></span>
        </div>
      )}
      {!!g.rank?.reasons.length && <p className="small why">{g.rank.reasons.join(" · ")}</p>}
    </Link>
  );
}

/** Hirers: browse gigs. Best fit first (trust, vetting, reviews); "Lowest price" only if the hirer picks it. */
export function GigsBrowse() {
  const view = useViewCountry();
  const [params, setParams] = useSearchParams();
  const mode = (params.get("mode") ?? "all") as "all" | "remote" | "onsite";
  const sort = params.get("sort") === "price" ? "price" : "best";
  const [category, setCategory] = useState(params.get("category") ?? "");
  const [cats, setCats] = useState<Category[]>([]);
  const [gigs, setGigs] = useState<Gig[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api<Category[]>("GET", "/v1/categories").then(setCats); }, []);
  useEffect(() => {
    setGigs(null);
    setErr("");
    let live = true;
    const q = new URLSearchParams({ mode, sort, ...(category ? { category } : {}), ...(view.abroad ? { country: view.code } : {}) });
    api<Gig[]>("GET", `/v1/gigs?${q}`).then((g) => live && setGigs(g)).catch((e) => live && setErr((e as ApiError).problem?.title ?? "Couldn't load gigs"));
    return () => { live = false; };
  }, [mode, sort, category, view.code, view.abroad]);
  const setQ = (k: string, v: string) => { const n = new URLSearchParams(params); v ? n.set(k, v) : n.delete(k); setParams(n, { replace: true }); };

  return (
    <section>
      <div className="page-head"><h1>Gigs{view.abroad ? ` in ${view.name}` : ""}</h1><div className="row wrap loc-bar"><CountryChip />{!view.abroad && view.home.workOpen && <Link className="btn ghost" to="/hire/new">Post a job instead</Link>}</div></div>
      <CountryNote what="gigs" />
      <p className="muted">Ready-made offers from verified workers. Book in one step: the money waits in escrow until you approve the work.</p>
      <SkillPicker options={catOptions(cats)} value={category} onChange={setCategory} allLabel="All skills" placeholder="Search: logo design, cleaning, tutoring…" />
      <div className="filter-chips" role="group" aria-label="Filter gigs">
        {(["all", "remote", "onsite"] as const).map((m) => <button key={m} className="fchip" aria-pressed={mode === m} onClick={() => setQ("mode", m === "all" ? "" : m)}>{m === "all" ? "All" : m === "remote" ? "Remote" : view.local ? "On-site near me" : "On-site"}</button>)}
        <span className="grow" />
        <div className="seg nocap" role="group" aria-label="Sort">
          <button aria-pressed={sort === "best"} onClick={() => setQ("sort", "")}>Best fit</button>
          <button aria-pressed={sort === "price"} onClick={() => setQ("sort", "price")}>Lowest price</button>
        </div>
      </div>
      {err && <p className="err">{err}</p>}
      {!gigs && !err && <Loading as="cards" n={2} />}
      {gigs?.length === 0 && <div className="empty"><h3>No gigs here yet</h3><p className="muted">Try another skill{!view.abroad && view.home.workOpen && <>, or <Link to="/hire/new">post a job</Link> and let workers come to you</>}.</p></div>}
      {!!gigs?.length && <div className="gig-grid">{gigs.map((g) => <GigCard key={g.id} g={g} />)}</div>}
      <p className="fine">Best fit ranks by Trust Score, skills vetting, reviews and finished jobs. On-site gigs show within 50 km and only the worker's city, never an address.</p>
    </section>
  );
}

const tomorrow9 = () => { const d = new Date(Date.now() + 86_400_000); d.setHours(9, 0, 0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

export function GigDetail() {
  const { id } = useParams();
  const fees = useFees();
  const { toast } = useApp();
  const nav = useNavigate();
  const pos = usePosition();
  const states = useStates();
  const [g, setG] = useState<Gig | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const cantBook = useCantBook(g?.country, g?.countryName);
  const [b, setB] = useState({ brief: "", startsAt: tomorrow9(), area: "", address: "", state: "", city: "" });
  useEffect(() => { api<Gig>("GET", `/v1/gigs/${id}`).then(setG).catch((e) => setErr((e as ApiError).problem?.title ?? "Gig not found")); }, [id]);
  if (!g) return <section><BackButton to="/hire/workers?view=gigs" label="Gigs" />{err ? <p className="err">{err}</p> : <Loading as="detail" />}</section>;
  const naira = moneyIn(g.country);
  const remote = g.workMode === "remote";
  const total = g.payType === "fixed" ? g.priceKobo : g.priceKobo * g.hours * g.deliveryDays;
  const fee = Math.round((total * fees.employerPct) / 100);
  const cities = states.find((s) => s.state === b.state)?.cities ?? [];
  const ok = b.brief.trim().length >= 20 && (remote || (b.area.trim().length >= 2 && b.address.trim().length >= 5 && (pos.real || !!b.city)));

  async function buy() {
    setErr(""); setBusy(true);
    try {
      const r = await api<{ jobId: string; status: string }>("POST", `/v1/gigs/${g!.id}/buy`, {
        brief: b.brief.trim(), startsAt: new Date(b.startsAt).toISOString(),
        ...(remote ? {} : { area: b.area.trim(), address: b.address.trim(), state: b.state || undefined, city: b.city || undefined, ...(pos.real ? { lat: pos.lat, lng: pos.lng } : {}) }),
      });
      toast(`Booked and funded. ${g!.worker?.name ?? "The worker"} has 24 hours to accept`);
      nav(`/hire?job=${r.jobId}`);
    } catch (e) {
      const p = (e as ApiError).problem as any;
      setErr(p?.title ?? "Couldn't book");
      if (p?.jobId) setTimeout(() => nav("/hire"), 2500);
    } finally { setBusy(false); }
  }

  return (
    <section>
      <BackButton to={g.mine ? "/me?tab=gigs" : "/hire/workers?view=gigs"} label={g.mine ? "My gigs" : "Gigs"} />
      <div className="card stack">
        <div className="row wrap small">
          <span className="chip">{g.categoryName}</span>
          {remote ? <span className="chip remote">Remote</span> : <span className="chip">On-site{g.worker?.city ? ` · ${g.worker.city}` : ""}</span>}
          {g.worker?.vetted && <span className="stamp vetted">Vetted</span>}
        </div>
        <h1>{g.title}</h1>
        <div className="price mono strong">{gigPrice(g)}{g.payType === "fixed" ? " fixed" : ""}</div>
        <p className="muted">{gigTerms(g)}</p>
        {!!g.media?.length && <MediaGrid items={g.media} />}
        <p style={{ whiteSpace: "pre-wrap" }}>{g.description}</p>
        {g.worker && (
          <div className="row">
            <Avatar name={g.worker.name} url={g.worker.avatarUrl} size="lg" />
            <div className="grow small">
              <b>{g.worker.handle ? <Link to={`/p/${g.worker.handle}`}>{g.worker.name}</Link> : g.worker.name}</b>{g.worker.kycLevel >= 3 ? " · Verified+" : " · Verified"}<br />
              <Stars rating={g.worker.rating} reviews={g.worker.reviews} empty="New on Hourpay" /> · {g.worker.jobsDone} job{g.worker.jobsDone === 1 ? "" : "s"} done{g.trust ? ` · Trust ${g.trust}` : ""}
            </div>
          </div>
        )}
      </div>
      {g.mine ? <p className="banner info">This is your gig. Hirers see it in Hire → Nearby → Gigs. <Link to="/me?tab=gigs">Manage your gigs</Link></p> : cantBook ? <p className="banner info">{cantBook}</p> : (
        <div className="card stack">
          <h2>Book this gig</h2>
          <label className="field"><span>What do you need? (the worker sees this)</span>
            <textarea className="input" rows={4} maxLength={2000} value={b.brief} onChange={(e) => setB({ ...b, brief: e.target.value })} placeholder={remote ? "e.g. Five screens for our savings app: login, home, wallet, send, settings. Our colours are green and gold." : "e.g. Deep-clean a 3-bedroom flat before we move in."} /></label>
          <label className="field"><span>Start</span><input className="input" type="datetime-local" value={b.startsAt} onChange={(e) => setB({ ...b, startsAt: e.target.value })} /></label>
          {!remote && <>
            <label className="field"><span>Area (shown to the worker now)</span><input className="input" value={b.area} onChange={(e) => setB({ ...b, area: e.target.value })} placeholder={areaExample()} /></label>
            <label className="field"><span>Exact address (shared once they accept)</span><input className="input" value={b.address} onChange={(e) => setB({ ...b, address: e.target.value })} placeholder="House number, street, landmark" /></label>
            {!pos.real && <div className="grid2">
              <label className="field"><span>{RegionWord()}</span><select className="input" value={b.state} onChange={(e) => setB({ ...b, state: e.target.value, city: "" })}><option value="">Choose…</option>{states.map((s) => <option key={s.state}>{s.state}</option>)}</select></label>
              <label className="field"><span>City</span><select className="input" value={b.city} disabled={!b.state} onChange={(e) => setB({ ...b, city: e.target.value })}><option value="">Choose…</option>{cities.map((c) => <option key={c}>{c}</option>)}</select></label>
            </div>}
          </>}
          <div className="sum mono small"><span>Gig</span><span>{naira(total)}</span><span>Service fee ({pctText(fees.employerPct)})</span><span>{naira(fee)}</span><b>Paid into escrow now</b><b>{naira(total + fee)}</b></div>
          <p className="muted small">The money stays in escrow. {g.worker?.name.split(" ")[0] ?? "The worker"} is paid only for work you approve; if they decline, you get it back.</p>
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn primary lg" disabled={!ok || busy} onClick={buy}>{busy ? "Booking…" : `Book and fund ${naira(total + fee)}`}</button>
        </div>
      )}
    </section>
  );
}

const empty = { category: "", title: "", description: "", workMode: "remote" as "remote" | "onsite", payType: "fixed" as "fixed" | "hourly", priceKobo: 0, hours: 8, deliveryDays: 2 };

/** Workers: their gig shelf. List up to 10, pause or edit any time. */
/** The My gigs tab in Me. */
export function MyGigs() {
  const { toast, me } = useApp();
  const fees = useFees();
  const [gigs, setGigs] = useState<Gig[] | null>(null);
  const [cats, setCats] = useState<Category[]>([]);
  const steps = moneySteps();
  const [f, setF] = useState(empty);
  const [typed, setTyped] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api<Gig[]>("GET", "/v1/gigs/mine").then(setGigs);
  useEffect(() => { load(); api<Category[]>("GET", "/v1/categories").then(setCats); }, []);
  const mySkills = new Set(me?.skills.map((s) => s.category) ?? []);
  const options = catOptions(cats.filter((c) => mySkills.has(c.slug)));
  const cat = cats.find((c) => c.slug === f.category);
  const canRemote = !!cat?.remoteOk;
  const floor = cat?.rateFloorKobo ?? steps.fallbackFloor;
  const min = f.payType === "fixed" ? Math.ceil((floor * f.hours) / 100) * 100 : floor;

  function start(g?: Gig) {
    setErr("");
    setTyped(String((g?.priceKobo ?? steps.startGig) / 100));
    if (g) { setEditing(g.id); setF({ category: g.category, title: g.title, description: g.description, workMode: g.workMode, payType: g.payType, priceKobo: g.priceKobo, hours: g.hours, deliveryDays: g.deliveryDays }); }
    else { setEditing(null); setF({ ...empty, priceKobo: steps.startGig, category: me?.skills[0]?.category ?? "" }); }
    setOpen(true);
  }
  async function save() {
    setErr(""); setBusy(true);
    try {
      await api(editing ? "PUT" : "POST", editing ? `/v1/gigs/${editing}` : "/v1/gigs", { ...f, workMode: canRemote ? f.workMode : "onsite" });
      toast(editing ? "Gig updated" : "Gig listed. Hirers can book it now");
      setOpen(false); load();
    } catch (e) { setErr((e as ApiError).problem?.title ?? "Couldn't save"); } finally { setBusy(false); }
  }
  async function toggle(g: Gig) {
    try { await api("PATCH", `/v1/gigs/${g.id}`, { active: !g.active }); load(); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't change it"); }
  }

  return (
    <section>
      <div className="page-head"><h2>My gigs</h2>{!open && !!me?.skills.length && <button className="btn primary" onClick={() => start()}>List a gig</button>}</div>
      <p className="muted">A gig is a ready-made offer hirers can book in one step, like "I'll design your logo: {steps.gigExample} in 3 days". Booked gigs arrive as direct hires, paid through escrow.</p>
      {!me?.skills.length && <p className="banner info">Add your skills in <Link to="/me?tab=skills">My Profile → Skills</Link> first. Gigs are listed under your skills.</p>}
      {open && (
        <div className="card stack">
          <SkillPicker label="Skill" options={options} value={f.category} onChange={(c) => setF({ ...f, category: c })} />
          <div className="seg block" role="group" aria-label="Where the work happens">
            <button aria-pressed={f.workMode === "remote" && canRemote} disabled={!canRemote} onClick={() => setF({ ...f, workMode: "remote" })}>Remote · online</button>
            <button aria-pressed={f.workMode === "onsite" || !canRemote} onClick={() => setF({ ...f, workMode: "onsite" })}>On-site</button>
          </div>
          {!canRemote && cat && <p className="muted small">{cat.name} is on-site work.</p>}
          <label className="field"><span>Title: what you'll do</span><input className="input" maxLength={80} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="I will design your mobile app screens" /></label>
          <label className="field"><span>What's included</span><textarea className="input" rows={5} maxLength={2000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="What the hirer gets, how many changes, what you need from them. No phone numbers or links." /></label>
          <div className="seg block" role="group" aria-label="Price type">
            <button aria-pressed={f.payType === "fixed"} onClick={() => setF({ ...f, payType: "fixed" })}>Fixed price</button>
            <button aria-pressed={f.payType === "hourly"} onClick={() => setF({ ...f, payType: "hourly" })}>Per hour</button>
          </div>
          <div className="grid2">
            <label className="field"><span>{f.payType === "fixed" ? "Price" : "Rate per hour"} ({symbolOf()})</span><input className="input mono" inputMode="decimal" value={typed} onChange={(e) => { const t = amountText(e.target.value); setTyped(t); setF({ ...f, priceKobo: koboOf(t) }); }} /></label>
            <label className="field"><span>{f.payType === "fixed" ? "Hours of work in total" : "Hours per session"}</span><input className="input mono" type="number" min={1} max={200} step={0.5} value={f.hours} onChange={(e) => setF({ ...f, hours: Number(e.target.value) })} /></label>
            <label className="field"><span>{f.payType === "fixed" ? "Days to deliver" : "Sessions"}</span><input className="input mono" type="number" min={1} max={60} value={f.deliveryDays} onChange={(e) => setF({ ...f, deliveryDays: Number(e.target.value) })} /></label>
          </div>
          <p className="muted small">Minimum {naira(min)}{f.payType === "fixed" ? ` for ${f.hours} h of work` : "/h"} (the minimum wage floor). Hourpay keeps {pctText(fees.workerPct)} of what you're paid.</p>
          {err && <p className="err" role="alert">{err}</p>}
          <div className="row"><button className="btn ghost" onClick={() => setOpen(false)}>Cancel</button><button className="btn primary grow" disabled={busy || !f.category || f.title.length < 10 || f.description.length < 40} onClick={save}>{busy ? "Saving…" : editing ? "Save changes" : "List gig"}</button></div>
        </div>
      )}
      {gigs?.length === 0 && !open && <div className="empty"><h3>No gigs yet</h3><p className="muted">List what you do best, at your price.</p></div>}
      <div className="list">
        {gigs?.map((g) => (
          <div key={g.id} className="card row-between">
            <div>
              <b>{g.title}</b>
              <p className="muted small">{g.categoryName} · {g.workMode === "remote" ? "Remote" : "On-site"} · <span className="mono">{gigPrice(g)}</span> · {g.sold} booked</p>
              {g.hidden && <p className="small err">Paused by Hourpay. Contact support on WhatsApp.</p>}
              <details className="job-files">
                <summary className="small">Photos and videos of your work ({g.media?.length ?? 0})</summary>
                <div className="stack-sm">
                  <MediaGrid items={g.media ?? []} empty="Hirers book gigs with photos far more often. Add a few of your best work." onRemove={(m) => window.confirm("Remove this file?") && removeMedia(m).then(load)} />
                  {(g.media?.length ?? 0) < 8 && <AddMedia target="gig" id={g.id} label="Add photos or a video" onAdded={() => { toast("Added to your gig"); load(); }} />}
                </div>
              </details>
            </div>
            <span className="row">
              <span className={`stamp ${g.active ? "approved" : "pending"}`}>{g.active ? "Live" : "Paused"}</span>
              <button className="btn ghost" onClick={() => start(g)}>Edit</button>
              {!g.hidden && <button className="btn ghost" onClick={() => toggle(g)}>{g.active ? "Pause" : "Resume"}</button>}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
