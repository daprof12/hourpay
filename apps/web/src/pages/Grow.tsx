import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BackButton } from "../Back";
import { api, ApiError, naira, when } from "../api";
import { useApp } from "../App";
import { SkillPicker } from "../Skills";
import { WalletCheck } from "../PayIn";

interface CatalogItem { category: string; name: string; group: string; mode: "online" | "physical" | "both"; feeKobo: number; passMark: number; validityMonths: number; onlineQuestions?: number; onlineMinutes?: number; aiWritten?: boolean }
export interface Assessment {
  id: string; category: string; categoryName: string; mode: "online" | "physical" | "both"; feeKobo: number; status: string;
  onlineScore: number | null; practicalScore: number | null; assessorNotes: string | null; passMark: number;
  centre: { id: string; name: string; address: string; city: string; state: string } | null;
  slotAt: string | null; decidedAt: string | null; createdAt: string; next: "start_online" | "continue_online" | "book" | "check_in" | "finish" | null;
  finished?: boolean; questionsSource?: "ai" | "bank" | null; certificate?: string | null;
  booking?: { missed: boolean; reschedulesLeft: number; canReschedule: boolean; canCancel: boolean; cancelRefunds: boolean; canCheckIn: boolean } | null;
}
interface Program {
  id: string; category: string; categoryName: string; title: string; description: string; mode: string; durationWeeks: number;
  priceKobo: number; seatsLeft: number | null; business: { name: string; city: string; state: string; verified: boolean };
  /** Paid hours the provider pledges to each graduate on Hourpay (0 = none). */
  placementHours?: number;
}
interface Enrollment {
  id: string; status: string; priceKobo: number; programTitle: string; category: string; categoryName: string; mode: string;
  durationWeeks: number; business: { id: string; name: string; city: string; state: string }; createdAt: string; canCancel: boolean;
  completedAt: string | null; endsAt: string | null; overdue: boolean; issue: string | null; issueAt: string | null; resolution: string | null;
}
const ENROL_STATUS: Record<string, string> = { enrolled: "Learning", completed: "Completed", cancelled: "Cancelled · refunded", refunded: "Refunded by Hourpay" };

const slotDay = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { weekday: "long", day: "numeric", month: "long" });
/** Trades assessed both ways need both parts passed before the badge and certificate. */
export const BOTH_NOTE = "You need to pass both the online test and the practical to be Vetted and get your certificate.";
export const MODE_LABEL = { online: "Online test", physical: "Practical at a centre", both: "Online test + practical" } as const;
const PROGRAM_MODE: Record<string, string> = { in_person: "In person", online: "Online", hybrid: "Hybrid" };
const STATUS: Record<string, string> = {
  paid: "Paid · ready", online_in_progress: "Test in progress", online_passed: "Online passed · book practical", online_failed: "Not passed",
  booked: "Practical booked", checked_in: "At the centre", passed: "Passed", failed: "Not passed", cancelled: "Refunded",
};

let catalogCache: Promise<CatalogItem[]> | null = null;
const useCatalog = () => {
  const [c, setC] = useState<CatalogItem[]>([]);
  useEffect(() => { (catalogCache ??= api<CatalogItem[]>("GET", "/v1/vetting/catalog")).then(setC); }, []);
  return c;
};

export function Grow() {
  // The tab lives in the URL, so links like "Get vetted in Painter →" (/grow?tab=vetted) switch it.
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "learn" ? "learn" : "vetted";
  const setTab = (t: "vetted" | "learn") => setParams(t === "learn" ? { tab: t } : {}, { replace: true });
  return (
    <section>
      <div className="page-head"><h1>Grow</h1></div>
      <div className="seg block" role="tablist">
        <button role="tab" aria-pressed={tab === "vetted"} onClick={() => setTab("vetted")}>Get vetted</button>
        <button role="tab" aria-pressed={tab === "learn"} onClick={() => setTab("learn")}>Learn a skill</button>
      </div>
      {tab === "vetted" ? <Vetting /> : <Learn />}
    </section>
  );
}

function Vetting() {
  const { me, reload, toast } = useApp();
  const nav = useNavigate();
  const catalog = useCatalog();
  const [list, setList] = useState<Assessment[] | null>(null);
  const [pay, setPay] = useState<CatalogItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [params, setParams] = useSearchParams();
  const load = () => api<Assessment[]>("GET", "/v1/assessments").then(setList);
  // Back from adding money for a fee: open the same pay sheet again (once).
  const reopen = params.get("pay");
  useEffect(() => {
    if (!reopen || !catalog.length) return;
    setPay(catalog.find((c) => c.category === reopen) ?? null);
    setParams({}, { replace: true });
  }, [reopen, catalog.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, []);
  if (!me) return null;

  async function buy() {
    setBusy(true);
    setErr("");
    try {
      const a = await api<Assessment>("POST", "/v1/assessments", { category: pay!.category }, { idempotent: true });
      toast(`Paid ${naira(a.feeKobo)}. Let's get you vetted`);
      reload();
      nav(`/grow/assessments/${a.id}`);
    } catch (e) {
      setErr((e as ApiError).problem?.title ?? "Payment failed");
    } finally {
      setBusy(false);
    }
  }

  const openFor = (cat: string) => list?.find((a) => a.category === cat && a.next);
  return (
    <div className="stack">
      <div className="card vetted-hero">
        <span className="stamp vetted big">Vetted</span>
        <p>Hirers trust a <b>Vetted</b> badge: it means Hourpay confirmed your identity with a live face check and you passed a skills test{""}
          {" "}online, in person at an approved centre, or both. Vetted workers show first and can take "vetted only" jobs.</p>
      </div>
      {me.skills.length === 0 && <p className="banner info">Add your trades in <Link to="/me">Me</Link> first. You can get vetted in each one.</p>}
      <ul className="vet-list">
        {me.skills.map((s) => {
          const info = catalog.find((c) => c.category === s.category);
          const open = openFor(s.category);
          return (
            <li key={s.category} className="card">
              <div className="row-between">
                <div>
                  <h3>{s.name}</h3>
                  {info && <p className="muted small">{MODE_LABEL[info.mode]} · pass mark {info.passMark}% · {naira(info.feeKobo)}</p>}
                  {info?.mode === "both" && !s.vetted && <p className="small">Pass both parts to be Vetted and get your certificate.</p>}
                </div>
                {s.vetted ? <span className="stamp vetted">Vetted</span> : open ? <span className={`stamp ${open.booking?.missed ? "danger" : "pending"}`}>{open.booking?.missed ? "Missed · reschedule" : STATUS[open.status]}</span> : null}
              </div>
              {s.vetted && s.vettedUntil && <p className="small">Valid until {new Date(s.vettedUntil).toLocaleDateString("en-NG", { month: "long", year: "numeric" })}</p>}
              {open ? <Link className="btn primary" to={`/grow/assessments/${open.id}`}>Continue</Link>
                : !s.vetted && info && <button className="btn primary" onClick={() => setPay(info)}>Get vetted · {naira(info.feeKobo)}</button>}
            </li>
          );
        })}
      </ul>
      {list && list.some((a) => !a.next) && (
        <details>
          <summary>Past assessments</summary>
          <ul className="ledger">{list.filter((a) => !a.next).map((a) => (
            <li key={a.id}><Link to={`/grow/assessments/${a.id}`}>{a.categoryName}</Link><span className="small muted">{STATUS[a.status]} · {when(a.createdAt)}</span></li>
          ))}</ul>
        </details>
      )}

      {pay && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setPay(null)}>
          <div className="sheet stack" role="dialog" aria-label="Pay for assessment">
            <div className="handle" />
            <p className="overline">Get vetted</p>
            <h2>{pay.name}</h2>
            <ol className="how">
              <li><b>Face check</b> so we know it's really you taking it.</li>
              {pay.mode !== "physical" && <li><b>{pay.mode === "both" ? "Theory test online" : "Online test"}</b>: {pay.onlineQuestions ?? 10} multiple-choice questions in {pay.onlineMinutes ?? 15} minutes, pass mark {pay.passMark}%.{pay.aiWritten ? " Your questions are written just for you, so no one else gets the same test." : ""}{pay.mode === "both" ? " Pass it to book your practical." : ""}</li>}
              {pay.mode !== "online" && <li><b>Practical</b> at an approved centre near you. Show a check-in code, then do the task in front of an assessor.</li>}
              <li><b>Vetted badge</b> and certificate on {pay.name} for {pay.validityMonths} months.</li>
            </ol>
            {pay.mode === "both" && <p className="banner info small">{BOTH_NOTE} Passing only the online test doesn't make you Vetted.</p>}
            <div className="sum"><span>Assessment fee</span><span className="mono">{naira(pay.feeKobo)}</span></div>
            <p className="muted small">Full refund if you cancel before you start. If you don't pass, you can retake after 7 days (new fee).</p>
            {err && <p className="err" role="alert">{err}</p>}
            <WalletCheck priceKobo={pay.feeKobo} returnTo={`/grow?pay=${pay.category}`}>
              <button className="btn primary block lg" disabled={busy} onClick={buy}>{busy ? "Paying…" : <>Pay <span className="mono">{naira(pay.feeKobo)}</span> from wallet</>}</button>
            </WalletCheck>
          </div>
        </div>
      )}
    </div>
  );
}

/** One assessment: the steps, and whatever action comes next. */
export function AssessmentPage() {
  const { id } = useParams();
  const { toast, reload } = useApp();
  const nav = useNavigate();
  const [a, setA] = useState<Assessment | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string; trades?: { name: string }[] } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const load = () => api<Assessment[]>("GET", "/v1/assessments").then((l) => setA(l.find((x) => x.id === id) ?? null));
  useEffect(() => { load(); }, [id]);
  if (!a) return <p className="muted">Loading…</p>;

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr("");
    try { await fn(); } catch (e) { setErr((e as ApiError).problem?.title ?? "Something went wrong"); } finally { setBusy(false); }
  };
  const onlineDone = a.onlineScore !== null;
  const steps = [
    { label: "Paid", done: true },
    ...(a.mode !== "physical" ? [{ label: "Online test", done: onlineDone && a.status !== "online_failed", now: a.next === "start_online" || a.next === "continue_online" }] : []),
    ...(a.mode !== "online" ? [{ label: "Practical", done: a.status === "passed" && a.practicalScore !== null, now: a.next === "book" || a.next === "check_in" || a.status === "checked_in" }] : []),
    { label: "Vetted", done: a.status === "passed" },
  ];

  return (
    <section className="stack">
      <BackButton to="/grow" label="Grow" />
      <p className="overline">{MODE_LABEL[a.mode]}</p>
      <h1>{a.categoryName}</h1>
      <ol className="steps">{steps.map((s) => <li key={s.label} className={s.done ? "done" : s.now ? "now" : ""}>{s.label}</li>)}</ol>

      {a.status === "passed" && <div className="card center-text stack"><span className="stamp vetted big">Vetted</span><p>You're vetted in {a.categoryName}. Hirers now see your badge, and you can take "vetted only" jobs.</p>
        {a.practicalScore !== null && <p className="small">Practical: <b className="mono">{a.practicalScore}%</b> · pass mark {a.passMark}%</p>}
        {a.certificate && <Link className="btn primary" to={`/v/${a.certificate}`}>See your certificate · <span className="mono">{a.certificate}</span></Link>}</div>}
      {(a.status === "failed" || a.status === "online_failed") && <p className="banner warn">Not passed this time{a.onlineScore !== null ? ` (online ${a.onlineScore}% · pass mark ${a.passMark}%)` : ""}{a.practicalScore !== null ? ` (practical ${a.practicalScore}%)` : ""}. You can retake after 7 days. Training providers in the Learn tab can help you prepare.</p>}
      {a.assessorNotes && <div className="card"><p className="overline">Assessor's notes</p><p>{a.assessorNotes}</p></div>}
      {a.onlineScore !== null && a.status !== "online_failed" && <p className="small">Online test: <b className="mono">{a.onlineScore}%</b></p>}
      {a.mode === "both" && a.status !== "passed" && a.status !== "failed" && a.status !== "online_failed" && a.status !== "cancelled" && (
        <p className="banner info small">{a.status === "online_passed" || onlineDone ? <><b>Online part passed.</b> You're not Vetted yet: pass the practical too to get your badge and certificate.</> : BOTH_NOTE}</p>
      )}

      {(a.next === "start_online" || a.next === "continue_online") && (
        <div className="card stack">
          <h2>Online test</h2>
          <p className="muted">Multiple-choice questions on the work {a.categoryName.toLowerCase()}s do, 15 minutes, pass mark {a.passMark}%. A retake gets different questions. If you haven't done a face check on this phone in the last few minutes, we'll ask for one first. Stay on this screen until you submit.</p>
          <Link className="btn primary lg" to={`/grow/assessments/${a.id}/test`}>{a.next === "continue_online" ? "Continue test" : "Start test"}</Link>
        </div>
      )}
      {a.next === "book" && <BookCentre a={a} onBooked={load} />}
      {a.next === "check_in" && a.centre && moving && <BookCentre a={a} onBooked={() => { setMoving(false); setCode(null); toast("Practical moved"); load(); }} onCancel={() => setMoving(false)} />}
      {a.next === "check_in" && a.centre && !moving && (
        <div className="card stack">
          <h2>Your practical</h2>
          <p><b>{a.centre.name}</b><br />{a.centre.address}, {a.centre.city}<br /><span className="mono">{a.slotAt && when(a.slotAt)}</span></p>
          {a.booking?.missed && <p className="banner warn small">You missed this practical on {slotDay(a.slotAt!)}. Reschedule it to a new time.{a.booking.reschedulesLeft === 0 && " You've used all your changes, so contact Hourpay support."}</p>}
          {a.booking && !a.booking.canCheckIn && !a.booking.missed && !code && <p className="muted small">Check in on {slotDay(a.slotAt!)} when you get to the centre. A live face check proves it's you, then you get a code for the assessor.</p>}
          {code ? (
            <div className="qr-box"><span className="lbl">Show this to the assessor</span><span className="mono huge">{code.code}</span><span className="muted small">Valid until {new Date(code.expiresAt).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}</span>{code.trades && code.trades.length > 1 && <span className="small">Checks you in for {code.trades.map((t) => t.name).join(", ")}</span>}</div>
          ) : (
            <>
              {(!a.booking || a.booking.canCheckIn) && <>
                <p className="muted small">When you arrive, tap below. A live face check proves it's you, then you'll get a code for the assessor.</p>
                <button className="btn primary lg" disabled={busy} onClick={() => act(async () => setCode(await api("POST", `/v1/assessments/${a.id}/checkin`)))}>I'm at the centre · check in</button>
              </>}
            </>
          )}
          {a.booking && !code && (a.booking.canReschedule || a.booking.canCancel) && (
            <div className="row wrap">
              {a.booking.canReschedule && <button className="btn" onClick={() => setMoving(true)}>Reschedule{a.booking.reschedulesLeft < 2 ? ` (${a.booking.reschedulesLeft} left)` : ""}</button>}
              {a.booking.canCancel && <button className="btn ghost danger-text" disabled={busy} onClick={() => act(async () => {
                if (!window.confirm(a.booking!.cancelRefunds ? `Cancel this practical? ${naira(a.feeKobo)} goes back to your wallet.` : "Cancel this booking? Your online result is kept, and you can book the practical again later.")) return;
                await api("POST", `/v1/assessments/${a.id}/cancel`);
                toast(a.booking!.cancelRefunds ? `${naira(a.feeKobo)} refunded to your wallet` : "Booking cancelled. Book again when you're ready");
                reload();
                if (a.booking!.cancelRefunds) nav("/grow"); else load();
              })}>{a.booking.cancelRefunds ? `Cancel and refund ${naira(a.feeKobo)}` : "Cancel booking"}</button>}
            </div>
          )}
          {a.booking && !a.booking.missed && <p className="muted small">You can move it up to 2 hours before, and cancel up to 24 hours before{a.booking.cancelRefunds ? " for a full refund" : ""}.</p>}
          <button className="btn ghost sm" onClick={() => act(async () => { await load(); })}>Refresh status</button>
        </div>
      )}
      {a.status === "checked_in" && (
        <div className="card stack">
          <h2>Practical in progress</h2>
          <p className="muted small">{a.centre?.name}. {a.finished
            ? "Finished. The assessor is recording your result; you'll see it here."
            : "When the assessor says you're done, tap Finish on your own phone. A quick face check confirms it was you who did the practical."}</p>
          {a.finished
            ? <p className="banner ok small">✓ Finish face check done</p>
            : <button className="btn primary lg" disabled={busy} onClick={() => act(async () => { await api("POST", `/v1/assessments/${a.id}/finish`); await load(); })}>Finish · face check</button>}
          <button className="btn ghost sm" onClick={() => act(async () => { await load(); })}>Refresh status</button>
        </div>
      )}
      {a.status === "paid" && (
        <button className="btn ghost danger-text" disabled={busy} onClick={() => act(async () => { await api("POST", `/v1/assessments/${a.id}/cancel`); toast(`${naira(a.feeKobo)} refunded to your wallet`); reload(); nav("/grow"); })}>Cancel and refund {naira(a.feeKobo)}</button>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </section>
  );
}

function BookCentre({ a, onBooked, onCancel }: { a: Assessment; onBooked: () => void; onCancel?: () => void }) {
  const rescheduling = a.status === "booked";
  const [centres, setCentres] = useState<{ id: string; name: string; address: string; city: string; state: string; about: string | null; distanceKm: number | null; alsoAssesses: { assessmentId: string; category: string; name: string }[] }[] | null>(null);
  const [pick, setPick] = useState(rescheduling ? a.centre?.id ?? "" : "");
  const [also, setAlso] = useState<Set<string>>(new Set());
  const picked = centres?.find((c) => c.id === pick);
  const choose = (id: string) => { setPick(id); setAlso(new Set(centres?.find((c) => c.id === id)?.alsoAssesses.map((x) => x.assessmentId) ?? [])); };
  const [slot, setSlot] = useState(() => {
    const d = rescheduling && a.slotAt && new Date(a.slotAt).getTime() > Date.now() ? new Date(a.slotAt) : (() => { const x = new Date(Date.now() + 2 * 86_400_000); x.setHours(10, 0, 0, 0); return x; })();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); // local time for the input
  });
  const [err, setErr] = useState("");
  useEffect(() => { api("GET", `/v1/assessment-centres?category=${a.category}`).then(setCentres); }, [a.category]);
  async function book() {
    setErr("");
    try {
      const slotAt = new Date(slot).toISOString();
      await api("POST", `/v1/assessments/${a.id}/book`, { centreId: pick, slotAt });
      // Same centre, same time: one visit for several trades.
      if (!rescheduling) for (const id of also) await api("POST", `/v1/assessments/${id}/book`, { centreId: pick, slotAt });
      onBooked();
    } catch (e) { setErr((e as ApiError).problem?.title ?? "Couldn't book"); }
  }
  return (
    <div className="card stack">
      <h2>{rescheduling ? "Reschedule your practical" : "Book your practical"}</h2>
      {rescheduling && a.booking && <p className="small">Pick a new time or centre. You can change it {a.booking.reschedulesLeft} more time{a.booking.reschedulesLeft === 1 ? "" : "s"}.</p>}
      <p className="muted small">Approved centres that assess {a.categoryName}, nearest first. Bring your own phone: you'll do a face check when you arrive and again when you finish.</p>
      {centres?.length === 0 && <p className="banner warn small">No approved centre assesses {a.categoryName} yet. We'll notify you when one opens near you.{a.status === "paid" ? " You can also cancel for a full refund." : " Your online result is saved."}</p>}
      <div className="stack">
        {centres?.map((c) => (
          <label key={c.id} className={`centre ${pick === c.id ? "on" : ""}`}>
            <input type="radio" name="centre" aria-label={c.name} value={c.id} checked={pick === c.id} onChange={() => choose(c.id)} />
            <span><b>{c.name}</b> <span className="stamp verified">Verified</span><br /><span className="small muted">{c.address}, {c.city}, {c.state}{c.distanceKm != null && <> · <span className="mono">{c.distanceKm < 1 ? "under 1" : `about ${c.distanceKm}`} km</span></>}</span>
              {c.alsoAssesses.length > 0 && <><br /><span className="small ok-text">Also assesses your {c.alsoAssesses.map((x) => x.name).join(" and ")} practical</span></>}</span>
          </label>
        ))}
      </div>
      {!!centres?.length && (
        <>
          {!rescheduling && picked && picked.alsoAssesses.length > 0 && (
            <div className="stack-sm">
              <span className="field-label">Do more than one trade in the same visit</span>
              {picked.alsoAssesses.map((x) => (
                <label key={x.assessmentId} className="check">
                  <input type="checkbox" checked={also.has(x.assessmentId)} onChange={(e) => setAlso((s) => { const n = new Set(s); e.target.checked ? n.add(x.assessmentId) : n.delete(x.assessmentId); return n; })} />
                  <span>Also book my <b>{x.name}</b> practical here, same time</span>
                </label>
              ))}
              <p className="muted small">One check-in covers every trade on the visit. Each trade is assessed by someone at the centre who's qualified in it.</p>
            </div>
          )}
          <label className="field"><span>Preferred date and time</span><input className="input" type="datetime-local" value={slot} onChange={(e) => setSlot(e.target.value)} /></label>
          {err && <p className="err">{err}</p>}
          <button className="btn primary" disabled={!pick} onClick={book}>{rescheduling ? "Move practical" : "Book"}</button>
          {onCancel && <button className="btn ghost" onClick={onCancel}>Keep my booking</button>}
        </>
      )}
    </div>
  );
}

/** Timed online test. The face check runs automatically via the 428 step-up when it starts. */
export function TestPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { reload } = useApp();
  const [t, setT] = useState<{ deadline: string; questions: { id: string; question: string; options: string[] }[] } | null>(null);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<{ score: number; passed: boolean; passMark: number; next: string | null; correct: number; total: number } | null>(null);
  const [err, setErr] = useState("");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    api("POST", `/v1/assessments/${id}/online/start`).then(setT).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't start"));
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [id]);
  const left = t ? Math.max(0, new Date(t.deadline).getTime() - now) : 0;
  const answered = useMemo(() => Object.keys(answers).length, [answers]);

  async function submit() {
    try {
      setResult(await api("POST", `/v1/assessments/${id}/online/submit`, { answers }));
      reload();
    } catch (e) { setErr((e as ApiError).problem?.title ?? "Couldn't submit"); }
  }
  useEffect(() => { if (t && left === 0 && !result) submit(); }, [left === 0]);

  if (result) {
    return (
      <section className="stack center-text">
        <span className={`stamp big ${result.passed ? "approved" : "danger"}`}>{result.passed ? "Passed" : "Not passed"}</span>
        <p className="mono huge">{result.score}%</p>
        <p>{result.correct} of {result.total} correct · pass mark {result.passMark}%</p>
        {result.next === "book" && <p className="banner info small"><b>Online part passed.</b> You're not Vetted yet: book and pass the practical at an approved centre to get your badge and certificate.</p>}
        <button className="btn primary" onClick={() => nav(`/grow/assessments/${id}`)}>{result.next === "book" ? "Book practical" : "Done"}</button>
      </section>
    );
  }
  if (err) return <section className="stack"><p className="err">{err}</p><button className="btn ghost" onClick={() => nav(`/grow/assessments/${id}`)}>Back</button></section>;
  if (!t) return <p className="muted">Starting your test… a face check will open first.</p>;
  return (
    <section className="stack">
      <div className="test-bar">
        <span>{answered}/{t.questions.length} answered</span>
        <span className={`mono ${left < 120_000 ? "danger-text" : ""}`}>{Math.floor(left / 60000)}:{String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}</span>
      </div>
      <ol className="questions">
        {t.questions.map((q, i) => (
          <li key={q.id} className="card">
            <p className="strong">{i + 1}. {q.question}</p>
            <div className="stack">
              {q.options.map((o, j) => (
                <label key={j} className={`opt ${answers[q.id] === j ? "on" : ""}`}>
                  <input type="radio" name={q.id} value={j} checked={answers[q.id] === j} onChange={() => setAnswers((a) => ({ ...a, [q.id]: j }))} /> {o}
                </label>
              ))}
            </div>
          </li>
        ))}
      </ol>
      <button className="btn primary lg block" onClick={submit} disabled={answered === 0}>Submit test</button>
    </section>
  );
}

function Learn() {
  const { toast, me } = useApp();
  const catalog = useCatalog();
  const [category, setCategory] = useState(useSearchParams()[0].get("category") ?? "");
  const [programs, setPrograms] = useState<Program[] | null>(null);
  const [mine, setMine] = useState<Enrollment[]>([]);
  const [enrol, setEnrol] = useState<Program | null>(null);
  const [sp, setSp] = useSearchParams();
  const reopenEnrol = sp.get("enrol");
  useEffect(() => {
    if (!reopenEnrol || !programs) return;
    setEnrol(programs.find((p) => p.id === reopenEnrol) ?? null);
    setSp({ tab: "learn" }, { replace: true });
  }, [reopenEnrol, !!programs]); // eslint-disable-line react-hooks/exhaustive-deps
  const [report, setReport] = useState<Enrollment | null>(null);
  const [problem, setProblem] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const loadPrograms = () => api<Program[]>("GET", `/v1/training${category ? `?category=${category}` : ""}`).then(setPrograms);
  // Seats left change when you enrol or cancel, so both lists reload together.
  const loadMine = () => Promise.all([api<Enrollment[]>("GET", "/v1/enrollments").then(setMine), loadPrograms()]);
  useEffect(() => { api<Enrollment[]>("GET", "/v1/enrollments").then(setMine); }, []);
  useEffect(() => { setPrograms(null); loadPrograms(); }, [category]);
  const groups = catalog.reduce<Record<string, CatalogItem[]>>((acc, c) => ((acc[c.group] ??= []).push(c), acc), {});

  async function doEnrol() {
    setBusy(true);
    setErr("");
    try {
      await api("POST", `/v1/training/${enrol!.id}/enroll`);
      toast("Enrolled. The provider will contact you with start details");
      setEnrol(null);
      loadMine();
    } catch (e) { setErr((e as ApiError).problem?.title ?? "Couldn't enrol"); } finally { setBusy(false); }
  }

  async function sendReport() {
    setBusy(true);
    setErr("");
    try {
      await api("POST", `/v1/enrollments/${report!.id}/issue`, { text: problem.trim() });
      toast("Reported. Hourpay will contact you and the provider. Your fee stays held");
      setReport(null);
      setProblem("");
      loadMine();
    } catch (e) { setErr((e as ApiError).problem?.title ?? "Couldn't send"); } finally { setBusy(false); }
  }
  const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });

  return (
    <div className="stack">
      <p className="muted">Learn an in-demand skill from verified Nigerian training providers, then get vetted and start earning.</p>
      {mine.length > 0 && (
        <div className="card stack">
          <h2>My training</h2>
          <ul className="ledger">
            {mine.map((e) => (
              <li key={e.id}>
                <div>
                  <b>{e.programTitle}</b>
                  <span className="small muted"><Link to={`/b/${e.business.id}`}>{e.business.name}</Link> · {PROGRAM_MODE[e.mode]} · {e.durationWeeks} weeks · {e.priceKobo ? naira(e.priceKobo) : "Free"}</span>
                  {e.status === "enrolled" && e.endsAt && <span className="small muted">Enrolled {fmtDay(e.createdAt)} · should end around {fmtDay(e.endsAt)}. Your fee is held by Hourpay until the provider marks you complete.</span>}
                  {e.status === "completed" && e.completedAt && <span className="small muted">Completed {fmtDay(e.completedAt)}. It shows on your public profile.</span>}
                  {e.status === "enrolled" && e.issue && <span className="small">You reported: "{e.issue}". Hourpay is looking into it.</span>}
                  {e.status === "enrolled" && e.overdue && !e.issue && <span className="small">Finished, but the provider hasn't marked it yet? Tell us and we'll sort it.</span>}
                  {e.status === "refunded" && e.resolution && <span className="small muted">{e.resolution}</span>}
                </div>
                <div className="stack right-align">
                  <span className={`stamp ${e.status === "completed" ? "approved" : ["cancelled", "refunded"].includes(e.status) ? "danger" : "pending"}`}>{ENROL_STATUS[e.status] ?? e.status}</span>
                  {e.status === "completed" && (me?.skills.some((s) => s.category === e.category)
                    ? <Link className="small" to="/grow?tab=vetted">Get vetted in {e.categoryName} →</Link>
                    : <Link className="small" to={`/me?tab=skills&add=${e.category}`}>Add {e.categoryName} to your skills →</Link>)}
                  {e.canCancel && <button className="linklike small" onClick={() => api("POST", `/v1/enrollments/${e.id}/cancel`).then(() => { toast("Cancelled and refunded"); loadMine(); })}>Cancel (full refund)</button>}
                  {e.status === "enrolled" && !e.canCancel && !e.issue && <button className="linklike small" onClick={() => { setErr(""); setReport(e); }}>Report a problem</button>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <SkillPicker options={catalog.map((c) => ({ slug: c.category, name: c.name, group: c.group }))} value={category} onChange={setCategory} allLabel="All skills" placeholder="What do you want to learn?" />
      {programs?.length === 0 && <div className="empty"><h3>No courses for this skill yet</h3><p className="muted">Training providers are joining every week. Run a training business? <Link to="/business">List your courses</Link>.</p></div>}
      <div className="list">
        {programs?.map((p) => (
          <article key={p.id} className="card stack program">
            <div className="row-between">
              <div><p className="overline">{p.categoryName}</p><h3>{p.title}</h3></div>
              <div className="mono strong">{p.priceKobo ? naira(p.priceKobo) : "Free"}</div>
            </div>
            <p className="small">{p.business.name} {p.business.verified && <span className="stamp verified">Verified business</span>}</p>
            <p className="small muted">{PROGRAM_MODE[p.mode]} · {p.durationWeeks} weeks · {p.mode === "online" ? "anywhere" : `${p.business.city}, ${p.business.state}`}{p.seatsLeft !== null ? ` · ${p.seatsLeft} seats left` : ""}</p>
            {!!p.placementHours && <p className="small"><span className="chip creator">Paid work after</span> {p.business.name} pledges {p.placementHours} paid hours to each graduate, and its jobs reach graduates first.</p>}
            <p className="clamp3">{p.description}</p>
            <button className="btn primary" disabled={p.seatsLeft === 0 || mine.some((m) => m.programTitle === p.title && !["cancelled", "refunded"].includes(m.status))} onClick={() => setEnrol(p)}>
              {mine.some((m) => m.programTitle === p.title && !["cancelled", "refunded"].includes(m.status)) ? "Enrolled" : p.seatsLeft === 0 ? "Full" : "Enrol"}
            </button>
          </article>
        ))}
      </div>
      <p className="fine">Run a training school or assessment centre? <Link to="/business">Register your business</Link>.</p>

      {report && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setReport(null)}>
          <div className="sheet stack" role="dialog" aria-label="Report a problem">
            <div className="handle" />
            <h2>Problem with "{report.programTitle}"?</h2>
            <p className="small">Tell us what happened: the class didn't start, it's not what was promised, or you finished but weren't marked complete. Hourpay staff contact you and {report.business.name}, then either refund you or pay the provider. Your <b className="mono">{naira(report.priceKobo)}</b> stays held until then.</p>
            <label className="field"><span>What went wrong?</span>
              <textarea className="input" rows={4} maxLength={1000} value={problem} onChange={(e) => setProblem(e.target.value)} autoFocus placeholder="e.g. The centre cancelled the first two classes and stopped answering calls" />
            </label>
            {err && <p className="err" role="alert">{err}</p>}
            <div className="row"><button className="btn ghost" onClick={() => setReport(null)}>Cancel</button><button className="btn primary grow" disabled={busy || problem.trim().length < 10} onClick={sendReport}>{busy ? "Sending…" : "Send to Hourpay"}</button></div>
          </div>
        </div>
      )}
      {enrol && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setEnrol(null)}>
          <div className="sheet stack" role="dialog" aria-label="Enrol">
            <div className="handle" />
            <p className="overline">Enrol</p>
            <h2>{enrol.title}</h2>
            <p className="small">{enrol.business.name} · {PROGRAM_MODE[enrol.mode]} · {enrol.durationWeeks} weeks</p>
            <div className="sum"><span>Course fee</span><span className="mono">{naira(enrol.priceKobo)}</span></div>
            <p className="muted small">Your money is held safely and only paid to the provider when they mark you as completed. Change your mind within 48 hours for a full refund.</p>
            {err && <p className="err" role="alert">{err}</p>}
            <WalletCheck priceKobo={enrol.priceKobo} returnTo={`/grow?tab=learn&enrol=${enrol.id}`}>
              <button className="btn primary block lg" disabled={busy} onClick={doEnrol}>{busy ? "Paying…" : <>Pay & enrol · <span className="mono">{naira(enrol.priceKobo)}</span></>}</button>
            </WalletCheck>
          </div>
        </div>
      )}
    </div>
  );
}
