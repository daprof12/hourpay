import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Loading } from "../Loading";
import { BackButton } from "../Back";
import { amountText, api, ApiError, currencyWord, fixedGross, km, koboOf, moneyIn, moneySteps, price as basePrice, regionWord, shownAmount, when, type PayType } from "../api";
import { useApp } from "../App";
import { useLocationSearch } from "../Location";
import { CountryNote, useCantBook } from "../Country";
import { MarketPulse } from "../Insights";
import { Stars } from "../Stars";
import { Countdown, TrustChip, type TrustChipData } from "../Trust";
import { SkillPicker, type SkillOption } from "../Skills";
import { MessageButton } from "./Messages";
import { PausedBanner } from "../Availability";
import { MediaGrid, type MediaItem } from "../Media";

export interface Job {
  id: string;
  /** The hirer's photos, videos or plans of the work; proof: after photos needed to clock out. */
  media?: MediaItem[]; proofRequired?: boolean;
  country?: string; countryName?: string;
  title: string;
  description: string;
  category: string;
  categoryName: string;
  /** A skill that isn't on Hourpay's list yet; categoryName is the hirer's wording. */
  custom?: boolean;
  highSafety: boolean;
  vettedOnly?: boolean;
  /** Home, family and driving jobs: only Verified+ (Level 3) workers can offer. */
  verifiedPlusOnly?: boolean;
  area: string;
  state: string;
  city: string;
  address: string | null;
  distanceM?: number;
  /** "remote": done online, so there is no address or distance. */
  workMode?: "onsite" | "remote";
  /** Bought from this worker's gig listing. */
  gigId?: string | null;
  /** Feed only: why this job is shown where it is. */
  rank?: { score: number; reasons: string[] };
  /** Feed only: the hirer's job-creator level from paid work in the last 90 days. */
  hirerCreator?: "gold" | "silver" | "bronze" | null;
  /** "fixed": rateKobo is one price for the whole job (per worker), paid in equal daily parts. */
  payType?: PayType;
  rateKobo: number;
  hoursPerDay: number;
  days: number;
  headcount: number;
  filled: number;
  startsAt: string;
  status: string;
  funded: boolean;
  aiDrafted: boolean;
  paymentRule: string;
  autoHours: number;
  hirer?: { name: string; kycLevel: number; rating: number | null; reviews: number; trust: TrustChipData | null; cashRecord?: { paid: number; of: number } | null };
  /** wallet: escrow through Hourpay. cash/transfer: the hirer pays the worker directly at the end of each day. */
  payment?: JobPayment;
  cost: { grossKobo: number; serviceFeeKobo: number; totalKobo: number; employerFeeBps: number; workerFeeBps: number };
  /** Sent only to you by the hirer (direct hire from Nearby workers). */
  directHire?: { workerId: string; workerName: string } | null;
  myOffer: { id: string; status: string; rate_kobo: number; last_actor: string; round: number; countersLeft: number; yourTurn: boolean; expiresAt: string } | null;
  rateGuide?: { lowKobo: number; highKobo: number; medianKobo: number; sample: number; scope: string } | null;
  /** Job page, for a worker who hasn't applied: what they're already booked for at that time. */
  scheduleClash?: string | null;
  /** Feed: already booked at that time. */
  busyThen?: boolean;
  maxCounterRounds?: number;
  /** In one of the worker's own skills (the feed lists these first). */
  matchesSkill?: boolean;
}

export interface DaySplit { hirerPaysKobo: number; prepaidFeeKobo: number; workerOwesKobo: number; workerKeepsKobo: number }
export interface JobPayment { method: "wallet" | "cash" | "transfer"; escrow: boolean; inAppKobo: number; perDay: DaySplit | null }
export const isDirect = (p?: { method: string } | null) => !!p && p.method !== "wallet";
export const methodLabel = (m?: string) => (m === "cash" ? "Cash" : m === "transfer" ? "Bank transfer" : "Hourpay wallet");

export function JobTicket({ job, footer }: { job: Job; footer?: React.ReactNode }) {
  const naira = moneyIn(job.country);
  const earn = job.payType === "fixed" ? fixedGross(job.rateKobo, job.days) : Math.round(job.rateKobo * job.hoursPerDay * job.days);
  return (
    <article className="ticket">
      <div className="main">
        <div className="top">
          <div className={`cat ${job.highSafety ? "safety" : ""}`} aria-hidden="true">{job.categoryName.slice(0, 2).toUpperCase()}</div>
          <div>
            <h3>{job.title}</h3>
            <div className="meta">
              {job.hirer?.name ?? "Hirer"} <i className="dot" /> {job.hirer && job.hirer.kycLevel >= 3 ? <b className="vplus">Verified+</b> : job.hirer && job.hirer.kycLevel >= 1 ? "Verified" : "Unverified"}
              {job.hirer && <><i className="dot" /> <Stars rating={job.hirer.rating} reviews={job.hirer.reviews} empty="New hirer" /></>}
              {job.hirer?.trust && <><i className="dot" /> <TrustChip t={job.hirer.trust} /></>}
              {job.highSafety && <><i className="dot" /> {job.verifiedPlusOnly ? <b className="vplus">Verified+ workers only</b> : "Safety-checked role"}</>}
              {job.vettedOnly && <><i className="dot" /> Vetted workers only</>}
              {isDirect(job.payment) && job.hirer?.cashRecord && <><i className="dot" /> {job.hirer.cashRecord.of ? `Paid workers on time ${job.hirer.cashRecord.paid} of ${job.hirer.cashRecord.of}` : "First cash job"}</>}
            </div>
            <div className="small">{job.categoryName}{job.custom && <> <span className="chip">Custom request</span></>}{job.workMode === "remote" && <> <span className="chip remote">Remote</span></>}{job.hirerCreator && <> <span className={`chip creator ${job.hirerCreator}`}>{CREATOR_LABEL[job.hirerCreator]}</span></>}</div>
            {!!job.rank?.reasons.length && <div className="why small" title="Why you see this job here">{job.rank.reasons.join(" · ")}</div>}
          </div>
        </div>
        <div className="facts">
          <div className="rate mono">{naira(job.rateKobo)}<small>{job.payType === "fixed" ? " fixed" : "/h"}</small></div>
          <div className="muted">{job.payType === "fixed" ? "about " : ""}{job.hoursPerDay} h/day × {job.days} day{job.days > 1 ? "s" : ""}<br />{job.workMode === "remote" ? "Remote · work online" : <>{job.distanceM !== undefined && <><span className="mono">{km(job.distanceM)}</span> · </>}{job.area}, {job.city}</>}</div>
        </div>
      </div>
      <div className="perf" aria-hidden="true" />
      <div className="stub">
        <div><span className="lbl">Total you earn</span><span className="mono strong">{naira(earn)}</span></div>
        {footer ?? (isDirect(job.payment) ? <span className="stamp cash">{job.payment!.method === "cash" ? "Cash" : "Transfer"} daily</span> : job.funded ? <span className="stamp funded">Funded</span> : <span className="stamp pending">Not funded</span>)}
      </div>
    </article>
  );
}

export const CREATOR_LABEL = { gold: "Gold job creator", silver: "Silver job creator", bronze: "Bronze job creator" } as const;
type Chip = "remote" | "onsite" | "near" | "today" | "vplus" | "trusted" | "mine" | "escrow" | "cash";
const CHIP_LABEL: Record<Chip, string> = { remote: "Remote", onsite: "On-site", near: "Within 10 km", today: "Starts today", vplus: "Verified+ hirers", trusted: "Trust 70+", mine: "My offers", escrow: "Escrow-protected", cash: "Cash or transfer" };
const startsToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString() || new Date(iso).getTime() < Date.now();

export function Feed() {
  const { me } = useApp();
  // Remote jobs need no location: a worker who hasn't shared one can still see them.
  const [remoteOnly, setRemoteOnly] = useState(false);
  const { data: all, problem, bar, needed, prefs, view } = useLocationSearch<Job[]>("/v1/feed", remoteOnly ? "work=remote" : "");
  const err = problem && !needed ? problem.title : "";
  const [on, setOn] = useState<Set<Chip>>(new Set());
  const [skill, setSkill] = useState<string | null>(null);
  const toggle = (c: Chip) => setOn((s) => { const n = new Set(s); n.has(c) ? n.delete(c) : n.add(c); return n; });
  // Search options: only the skills that have jobs in this feed, with how many.
  const skillOptions: SkillOption[] = Object.entries((all ?? []).reduce<Record<string, number>>((m, j) => ({ ...m, [j.categoryName]: (m[j.categoryName] ?? 0) + 1 }), {}))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, n]) => ({ slug: name, name, group: "Jobs in this list", hint: `${n} job${n === 1 ? "" : "s"}` }));
  const jobs = all?.filter((j) =>
    (!skill || j.categoryName === skill) &&
    (!on.has("remote") || j.workMode === "remote") &&
    (!on.has("onsite") || j.workMode !== "remote") &&
    (!on.has("near") || (j.distanceM !== undefined && j.distanceM <= 10_000)) &&
    (!on.has("today") || startsToday(j.startsAt)) &&
    (!on.has("vplus") || (j.hirer?.kycLevel ?? 0) >= 3) &&
    (!on.has("trusted") || (j.hirer?.trust?.score ?? 0) >= 70) &&
    (!on.has("mine") || !!j.myOffer) &&
    (!on.has("escrow") || !isDirect(j.payment)) &&
    (!on.has("cash") || isDirect(j.payment)));
  const chips: Chip[] = ["remote", "onsite", ...(prefs?.mode === "areas" || !view.local ? [] : (["near"] as Chip[])), "today", "escrow", "cash", "vplus", "trusted", "mine"];

  return (
    <section>
      <div className="page-head">
        <h1>Jobs {!view.local ? `in ${view.name}` : prefs?.mode === "areas" ? "in your areas" : "near you"}</h1>
        {bar}
      </div>
      <CountryNote what="jobs" />
      {me && view.local && me.country.workOpen && me.skills.length === 0 && (
        <p className="banner info">Add your skills and hourly rate in <Link to="/me">My Profile</Link> to get matched to jobs in your trade.</p>
      )}
      <PausedBanner />
      {needed}
      {needed && <p className="small center"><button className="linklike" onClick={() => setRemoteOnly(true)}>Or see remote jobs: online work needs no location →</button></p>}
      {remoteOnly && <p className="banner info small row-between"><span>Showing <b>remote jobs only</b>, from anywhere in {view.name}.</span><button className="linklike" onClick={() => setRemoteOnly(false)}>Show all jobs</button></p>}
      {err && <p className="err">{err}</p>}
      {!!all?.length && <SkillPicker options={skillOptions} value={skill ?? ""} onChange={(s) => setSkill(s || null)} allLabel="All skills" placeholder="Search jobs by skill, e.g. plumber, tailor" />}
      {!!all?.length && (
        <div className="filter-chips" role="group" aria-label="Filter jobs">
          {chips.map((c) => <button key={c} className="fchip" aria-pressed={on.has(c)} onClick={() => toggle(c)}>{CHIP_LABEL[c]}</button>)}
          {(on.size > 0 || skill) && <button className="linklike small" onClick={() => { setOn(new Set()); setSkill(null); }}>Clear · {jobs!.length} of {all.length}</button>}
        </div>
      )}
      <MarketPulse />
      {!all && !problem && <Loading as="cards" n={3} />}
      {all && all.length > 0 && jobs!.length === 0 && <div className="empty"><h3>No jobs match these filters</h3><p className="muted">Turn a filter off to see more.</p></div>}
      {all?.length === 0 && (
        <div className="empty">
          <h3>{!view.local ? `No jobs in ${view.name} right now` : `Quiet ${prefs?.mode === "areas" ? "in these areas" : "around you"} right now`}</h3>
          {view.local && <p className="muted">We'll alert you the moment a funded job lands. {prefs?.mode === "areas" ? `Try adding more ${regionWord()}s or cities.` : "Try a bigger distance, or add states and cities."}</p>}
        </div>
      )}
      {/* Jobs in your skills first (and anything sent only to you), then every other job around you. */}
      {(() => {
        const hasSkills = !!me?.skills.length;
        const mine = jobs?.filter((j) => j.matchesSkill || j.directHire) ?? [];
        const other = jobs?.filter((j) => !(j.matchesSkill || j.directHire)) ?? [];
        const list = (js: Job[]) => <div className="list">{js.map((j) => <FeedItem key={j.id} j={j} />)}</div>;
        if (!jobs?.length) return null;
        if (!hasSkills || !view.local) return list(jobs);
        return (
          <>
            <div className="feed-group">
              <h2>In your skills <span className="muted">· {mine.length}</span></h2>
              <span className="row small"><Link to="/me?tab=gigs">My gigs</Link><Link to="/me?tab=notifications">Alerts & auto-apply</Link></span>
            </div>
            {mine.length ? list(mine) : <p className="muted small">No {me!.skills.map((s) => s.name.toLowerCase()).join(" or ")} jobs here right now. We'll alert you when one is posted.</p>}
            {other.length > 0 && <>
              <div className="feed-group"><h2>Other jobs {prefs?.mode === "areas" ? "in your areas" : "near you"} <span className="muted">· {other.length}</span></h2></div>
              {list(other)}
            </>}
          </>
        );
      })()}
    </section>
  );
}

function FeedItem({ j }: { j: Job }) {
  return (
    <Link to={`/jobs/${j.id}`} className="plain">
      <JobTicket job={j} footer={j.myOffer ? (
        <span className="offer-state">
          <span className={`stamp ${j.myOffer.status === "accepted" ? "approved" : "pending"}`}>{j.myOffer.status === "pending" ? (j.myOffer.yourTurn ? (j.directHire && j.myOffer.round === 0 ? "Request for you" : "Hirer countered") : "Offer sent") : j.myOffer.status}</span>
          {j.myOffer.status === "pending" && <Countdown to={j.myOffer.expiresAt} label={j.myOffer.yourTurn ? "Reply within" : "Expires in"} />}
        </span>
      ) : undefined} />
    </Link>
  );
}

export function JobDetail() {
  const { id } = useParams();
  const { toast, me } = useApp();
  const nav = useNavigate();
  const [job, setJob] = useState<Job | null>(null);
  const [sheet, setSheet] = useState(false);
  const [cashGate, setCashGate] = useState<string | null>(null);
  const [rate, setRate] = useState(0);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [needVetting, setNeedVetting] = useState(false);

  const cantBook = useCantBook(job?.country, job?.countryName);
  const [typed, setTyped] = useState("");
  const load = () => api<Job>("GET", `/v1/jobs/${id}`).then((j) => { setJob(j); const r = j.myOffer?.rate_kobo ?? j.rateKobo; setRate(r); setTyped(String(r / 100)); });
  const setBoth = (k: number) => { setRate(k); setTyped(String(k / 100)); };
  useEffect(() => { load().catch((e) => setErr((e as ApiError).problem?.title)); }, [id]);
  if (!job) return err ? <p className="err">{err}</p> : <Loading as="detail" />;

  const hours = job.hoursPerDay * job.days;
  const fixed = job.payType === "fixed";
  const naira = moneyIn(job.country), price = (k: number, t?: string) => basePrice(k, t, job.country);
  const steps = moneySteps(), stepKobo = fixed ? steps.fixed : steps.hour;
  const gross = fixed ? fixedGross(rate, job.days) : Math.round(rate * hours);
  const fee = Math.round((gross * job.cost.workerFeeBps) / 10_000);

  async function send(counter: boolean) {
    setErr("");
    setBusy(true);
    try {
      if (job!.myOffer && job!.myOffer.last_actor === "hirer") {
        await api("POST", `/v1/offers/${job!.myOffer.id}/respond`, counter ? { action: "counter", rateKobo: rate } : { action: "accept" });
      } else {
        await api("POST", `/v1/jobs/${job!.id}/offers`, counter ? { rateKobo: rate } : {});
      }
      const booked = !counter && job!.myOffer?.last_actor === "hirer";
      toast(counter ? "Counter sent. We'll notify you when the hirer responds" : booked ? "You're booked. See Work for the schedule" : "Offer sent at the posted rate");
      setSheet(false);
      nav(booked ? "/work" : "/jobs");
    } catch (e) {
      const p = (e as ApiError).problem;
      if (p?.code === "vetting_required") setNeedVetting(true);
      if (p?.code === "verified_plus_required") setSheet(false);
      if (p?.code === "cash_opt_in" || p?.code === "commission_due") { setSheet(false); setCashGate(p.code); }
      setErr(p?.title ?? "Couldn't send offer");
    } finally {
      setBusy(false);
    }
  }

  const hirerCountered = job.myOffer?.status === "pending" && job.myOffer.last_actor === "hirer";
  // A direct hire: the hirer sent this job only to this worker, and it's their first answer.
  const invited = hirerCountered && !!job.directHire && job.myOffer!.round === 0;
  async function decline() {
    if (!window.confirm(invited ? "Decline this request? The hirer may offer it to other workers." : "Decline the hirer's counter? The offer closes.")) return;
    setBusy(true);
    try { await api("POST", `/v1/offers/${job!.myOffer!.id}/respond`, { action: "decline" }); toast("Declined"); nav("/jobs"); }
    catch (e) { setErr((e as ApiError).problem?.title ?? "Couldn't decline"); } finally { setBusy(false); }
  }
  async function withdraw() {
    if (!window.confirm("Withdraw your offer? You can apply again later while the job is open.")) return;
    setBusy(true);
    try { await api("POST", `/v1/offers/${job!.myOffer!.id}/withdraw`); toast("Offer withdrawn"); await load(); }
    catch (e) { setErr((e as ApiError).problem?.title ?? "Couldn't withdraw"); } finally { setBusy(false); }
  }
  // Counters left after this one. A first offer starts round 0; each counter uses a round.
  const max = job.maxCounterRounds ?? 2;
  const roundsAfter = job.myOffer ? job.myOffer.countersLeft - 1 : max;
  const noCounters = !!job.myOffer && job.myOffer.countersLeft <= 0;
  const g = job.rateGuide;
  const band = g && (() => {
    const lo = Math.min(g.lowKobo, rate, job.rateKobo) * 0.85, hi = Math.max(g.highKobo, rate, job.rateKobo) * 1.15;
    const pos = (k: number) => `${((k - lo) / (hi - lo)) * 100}%`;
    return { left: pos(g.lowKobo), width: `calc(${pos(g.highKobo)} - ${pos(g.lowKobo)})`, you: pos(rate), posted: pos(job.rateKobo) };
  })();
  return (
    <section>
      <BackButton to="/jobs" />
      <JobTicket job={job} />
      {!cantBook && job.verifiedPlusOnly && !job.myOffer && (me?.kycLevel ?? 0) < 3 && (
        <div className="banner warn stack-sm">
          <b>Verified+ workers only</b>
          <span>Home, family and driving jobs need Verified+: your address, a bank account in your name, and two guarantors who confirm by text. It usually takes a day or two.</span>
          <Link className="btn secondary sm" to="/me#verification">Get Verified+</Link>
        </div>
      )}
      {needVetting && <p className="banner warn">This hirer only takes vetted workers. <Link to="/grow">Get vetted in {job.categoryName}</Link> (online test and/or a practical at a centre near you), then come back.</p>}
      <div className="card stack">
        <div className="row-between"><h2>About the job</h2>{job.aiDrafted && <span className="chip">AI-assisted post</span>}</div>
        <p className="prewrap">{job.description}</p>
        {!!job.media?.length && <MediaGrid items={job.media} />}
        {job.proofRequired && <p className="small muted">The hirer asks for photos or a video of the finished work before you clock out.</p>}
        <dl className="kv">
          <dt>Starts</dt><dd>{when(job.startsAt)}</dd>
          <dt>Location</dt><dd>{job.address ?? `${job.area}. Exact address shown after you're confirmed`}</dd>
          {isDirect(job.payment) && <><dt>Paid by</dt><dd>{methodLabel(job.payment!.method)}, straight from the hirer at the end of each day: <b className="mono">{naira(job.payment!.perDay!.hirerPaysKobo)}</b> for a full day. You owe Hourpay <span className="mono">{naira(job.payment!.perDay!.workerOwesKobo)}</span> ({job.cost.workerFeeBps / 100}%), which you pay by transfer to your Hourpay account within 7 days. The hirer has already paid their {job.cost.employerFeeBps / 100}%.</dd></>}
          <dt>Payment</dt><dd>{fixed ? <>Fixed price for the whole job{job.days > 1 ? `, paid in ${job.days} equal daily parts` : ""}, however long it takes (about {job.hoursPerDay} h/day expected). </> : ""}{job.paymentRule === "auto" ? `Auto-paid ${job.autoHours} h after each shift unless disputed` : "Hirer approves each day"}</dd>
          {job.vettedOnly && <><dt>Vetted only</dt><dd>The hirer only takes workers who passed Hourpay's skills assessment for {job.categoryName}.</dd></>}
          {job.custom && <><dt>Skill</dt><dd>{job.categoryName}. A custom request: the hirer needs a skill that isn't on Hourpay's list yet. Only offer if you can really do it, and tell them about your experience in chat.</dd></>}
          {job.highSafety && <><dt>Safety</dt><dd>Home/family role: {job.verifiedPlusOnly ? "Verified+ workers only, " : ""}quick face check at each clock-in and a Door Handshake on arrival.</dd></>}
        </dl>
        {isDirect(job.payment) ? (
          <p className="banner warn">No escrow on this job: Hourpay doesn't hold the money. Get paid before you leave each day, then tap "I received it". If you're not paid, tap "I wasn't paid" and support steps in, and it counts against the hirer.{job.hirer?.cashRecord?.of ? ` This hirer paid workers on time ${job.hirer.cashRecord.paid} of ${job.hirer.cashRecord.of} days.` : ""}</p>
        ) : <p className="banner ok">✓ The hirer has already deposited this money. It's held safely until {fixed ? "each day is" : "your hours are"} approved.</p>}
        {cashGate === "cash_opt_in" && <div className="banner info stack-sm"><span>To take cash and transfer jobs, turn them on first. You'll owe Hourpay its commission on each day you're paid directly.</span>
          <button className="btn secondary sm" onClick={async () => { await api("PUT", "/v1/me/payment-prefs", { acceptsCash: true }); setCashGate(null); setErr(""); toast("Cash and transfer jobs turned on"); }}>Turn on cash & transfer jobs</button></div>}
        {cashGate === "commission_due" && <p className="banner warn">Pay what you owe Hourpay to take cash or transfer jobs again. <Link to="/wallet">Pay from your wallet</Link>. Escrow jobs are still open to you.</p>}
      </div>

      {cantBook ? <p className="banner info">{cantBook}</p> : job.verifiedPlusOnly && !job.myOffer && (me?.kycLevel ?? 0) < 3 ? null : job.myOffer && !hirerCountered ? (
        <div className="banner info stack-sm">
          <span>Your offer: <b className="mono">{price(job.myOffer.rate_kobo, job.payType)}</b> · {job.myOffer.status === "pending" ? "waiting for the hirer" : job.myOffer.status}
          {job.myOffer.status === "pending" && <> · <Countdown to={job.myOffer.expiresAt} label="expires in" /></>}</span>
          <div className="row wrap">
            <MessageButton jobId={job.id} label="Message the hirer" />
            {job.myOffer.status === "pending" && <button className="btn ghost sm" disabled={busy} onClick={withdraw}>Withdraw offer</button>}
          </div>
        </div>
      ) : (
        <div className="sticky-cta">
          {job.scheduleClash && <p className="banner warn">{job.scheduleClash}.</p>}
          {invited && <p className="banner info"><b>{job.hirer?.name ?? "The hirer"} wants to hire you</b> at <b className="mono">{price(job.myOffer!.rate_kobo, job.payType)}</b>. This job was sent only to you. <Countdown to={job.myOffer!.expiresAt} label="Reply within" /></p>}
          {hirerCountered && !invited && <p className="banner warn">The hirer countered with <b className="mono">{price(job.myOffer!.rate_kobo, job.payType)}</b>. <Countdown to={job.myOffer!.expiresAt} label="Reply within" />{noCounters && " No more counters: accept or let it lapse."}</p>}
          <div className="row">
            <button className="btn primary grow lg" onClick={() => send(false)} disabled={busy || !!job.scheduleClash}>Accept {price(hirerCountered ? job.myOffer!.rate_kobo : job.rateKobo, job.payType)}</button>
            {!noCounters && <button className="btn secondary lg" onClick={() => setSheet(true)} disabled={busy || !!job.scheduleClash}>Counter</button>}
          </div>
          {hirerCountered && <button className="btn ghost block" onClick={decline} disabled={busy}>Decline</button>}
          {job.myOffer && <MessageButton jobId={job.id} label={invited ? "Ask the hirer a question" : "Message the hirer"} className="btn ghost block" />}
          {err && <p className="err" role="alert">{err}</p>}
        </div>
      )}

      {sheet && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setSheet(false)}>
          <div className="sheet" role="dialog" aria-label="Counter offer">
            <div className="handle" />
            <p className="overline">Your counter</p>
            <h2>{job.title}</h2>
            <span className="field-label">{fixed ? "Your price for the whole job" : "Your rate per hour"}</span>
            <div className="money-field">
              <button aria-label={`Decrease ${naira(stepKobo)}`} onClick={() => setBoth(Math.max(steps.hour, rate - stepKobo))}>−</button>
              <input className="val mono" inputMode="decimal" aria-label={`${fixed ? "Your price for the whole job" : "Your rate per hour"} in ${currencyWord()}`} value={shownAmount(typed)}
                onChange={(e) => { const d = amountText(e.target.value); setTyped(d); setRate(koboOf(d)); }} />
              <button aria-label={`Increase ${naira(stepKobo)}`} onClick={() => setBoth(rate + stepKobo)}>+</button>
            </div>
            {g && band ? (
              <>
                <div className="bandbar" aria-hidden="true"><div className="band" style={{ left: band.left, width: band.width }} /><div className="posted" style={{ left: band.posted }} /><div className="you" style={{ left: band.you }} /></div>
                <p className="guide small">Most {job.categoryName.toLowerCase()}s {g.scope === "Nigeria" || g.scope === job.countryName ? "on Hourpay" : `in ${g.scope}`} charge {g.lowKobo === g.highKobo ? <>about <span className="mono">{naira(g.lowKobo)}/h</span></> : <span className="mono">{naira(g.lowKobo)}–{naira(g.highKobo)}/h</span>}. Posted rate: <span className="mono">{price(job.rateKobo, job.payType)}</span>.
                  {rate > g.highKobo * 1.25 && <> <b className="warn-text">Well above the usual range: the hirer may decline.</b></>}</p>
              </>
            ) : <p className="muted small">{fixed ? "Posted price" : "Posted rate"}: <span className="mono">{price(job.rateKobo, job.payType)}</span>{fixed && <> · about <span className="mono">{naira(Math.round(rate / hours))}/h</span> for the {hours} h expected</>}</p>}
            <div className="sum">
              <span>{job.hoursPerDay} h/day × {job.days} day{job.days === 1 ? "" : "s"}{fixed ? " (expected)" : ""}</span><span className="mono">{hours} h</span>
              <span>Gross</span><span className="mono">{naira(gross)}</span>
              <span>Platform fee ({job.cost.workerFeeBps / 100}%)</span><span className="mono">−{naira(fee)}</span>
              <span className="strong">You receive</span><span className="mono strong">{naira(gross - fee)}</span>
            </div>
            <button className="btn primary block lg" onClick={() => send(true)} disabled={busy || rate === job.rateKobo || rate < steps.hour || (!!job.myOffer && rate === job.myOffer.rate_kobo)}>
              Send counter · <span className="mono">{rate >= job.rateKobo ? "+" : "−"}{naira(Math.abs(rate - job.rateKobo))}{fixed ? "" : "/h"}</span>
            </button>
            <p className="sos-hint">{roundsAfter > 0 ? `The hirer can accept, decline or counter (${roundsAfter} counter${roundsAfter === 1 ? "" : "s"} left between you).` : "This is the last counter: the hirer can only accept or decline."} Offers lapse after 24 hours.</p>
            {err && <p className="err" role="alert">{err}</p>}
          </div>
        </div>
      )}
    </section>
  );
}
