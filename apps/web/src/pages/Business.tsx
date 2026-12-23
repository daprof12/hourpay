import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loading } from "../Loading";
import { BackButton } from "../Back";
import { amountText, api, ApiError, koboOf, naira, RegionWord, symbolOf, when } from "../api";
import { useApp } from "../App";
import { useStates } from "../Location";
import { SkillPicker, useCategories } from "../Skills";
import { shareLink } from "./Profile";
import { pctText, useFees } from "../fees";
import { AddMedia, MediaGrid, removeMedia, type MediaItem } from "../Media";

interface Category { slug: string; name: string; group: string }
interface Program { id: string; category: string; categoryName: string; title: string; mode: string; durationWeeks: number; priceKobo: number; seats: number | null; enrolled?: number; active: boolean; adminPaused: boolean; adminNote: string | null;
  placementHours?: number; placement?: { graduates: number; paidGraduates: number; hoursPaid: number } }
interface Biz {
  id: string; name: string; cacNumber: string; state: string; city: string; address: string; about: string | null;
  offersTraining: boolean; offersAssessment: boolean; assessmentCategories: string[]; status: "pending" | "approved" | "rejected" | "suspended";
  reviewNote: string | null; createdAt: string; website: string | null;
  suspendedAt?: string | null; probationLeft?: number; conditions?: { id: string; text: string; met: boolean }[];
  programs?: Program[];
  enrollments?: { id: string; status: string; priceKobo: number; programTitle: string; learnerName: string; createdAt: string; issue: string | null; endsAt: string | null; overdue: boolean }[];
  owner?: { id?: string; name: string; phone: string; kycLevel: number };
}
interface CentreItem {
  id: string; categoryName: string; status: string; slotAt: string | null; practicalScore: number | null; candidate: { name: string; kycLevel: number };
  finished?: boolean; centrePaidAt?: string | null; centreReleaseAt?: string | null; auditStatus?: string | null;
  /** Qualified in this trade at this centre (owner, or named for it). */
  canAssess?: boolean;
  /** Photos and videos of the practical so far (while the candidate is checked in). */
  evidence?: MediaItem[] | null; evidenceNeeded?: boolean;
}

const BIZ_STATUS = { pending: "Under review", approved: "Approved", rejected: "Not approved", suspended: "Suspended" } as const;
const BIZ_STAMP = { pending: "pending", approved: "approved", rejected: "danger", suspended: "danger" } as const;
const PROGRAM_MODE: Record<string, string> = { in_person: "In person", online: "Online", hybrid: "Hybrid" };
const groupBy = (cats: Category[]) => cats.reduce<Record<string, Category[]>>((acc, c) => ((acc[c.group] ??= []).push(c), acc), {});
const errOf = (e: unknown, d: string) => (e as ApiError).problem?.title ?? d;

interface Standing {
  status: string; suspendedAt: string | null; probationLeft: number; owedKobo: number; heldShareKobo: number; walletKobo: number;
  conditions: { id: string; text: string; met: boolean; staffNote?: string | null; ownerNote?: string | null; ownerAt?: string | null }[];
}
/**
 * After a suspension or voided results: what Hourpay needs before reinstating (tell them what you did for each),
 * money owed from shares taken back (repay from the wallet), frozen shares, and probation.
 */
function StandingCard({ b, reload }: { b: Biz; reload: () => void }) {
  const { toast } = useApp();
  const [s, setS] = useState<Standing | null>(null);
  const [say, setSay] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const load = () => api<Standing>("GET", `/v1/businesses/${b.id}/standing`).then(setS).catch(() => setS(null));
  useEffect(() => { load(); }, [b.id, b.status]);
  if (!s || (s.status !== "suspended" && s.owedKobo <= 0 && s.probationLeft <= 0)) return null;
  async function respond(cid: string) {
    setBusy(true);
    try { await api("POST", `/v1/businesses/${b.id}/conditions/${cid}`, { note: say[cid] }); toast("Sent to Hourpay"); setSay({ ...say, [cid]: "" }); load(); }
    catch (e) { toast(errOf(e, "Couldn't send")); } finally { setBusy(false); }
  }
  async function repay() {
    setBusy(true);
    try {
      const r = await api<{ paidKobo: number; owedKobo: number }>("POST", `/v1/businesses/${b.id}/repay`);
      toast(r.owedKobo ? `Repaid ${naira(r.paidKobo)}. ${naira(r.owedKobo)} still owed` : "All repaid");
      load(); reload();
    } catch (e) { toast(errOf(e, "Couldn't repay")); } finally { setBusy(false); }
  }
  return (
    <div className="card stack">
      <h3>{s.status === "suspended" ? "Getting reinstated" : "Your standing with Hourpay"}</h3>
      {s.status === "suspended" && <p className="small">Hourpay suspended {b.name}. Candidates can't book you and your held shares ({naira(s.heldShareKobo)}) are frozen until you're reinstated. Hourpay checks each condition below.</p>}
      {s.conditions.length > 0 && (
        <ul className="ledger">
          {s.conditions.map((c) => (
            <li key={c.id} className="stack" style={{ alignItems: "stretch" }}>
              <span><b>{c.text}</b> {c.met ? <span className="stamp approved">Met</span> : <span className="stamp pending">Open</span>}</span>
              {c.staffNote && <span className="small muted">Hourpay: {c.staffNote}</span>}
              {c.ownerNote && <span className="small">You said: "{c.ownerNote}"</span>}
              {!c.met && (
                <div className="row">
                  <input className="input grow" placeholder="What you did, e.g. Replaced the assessor" value={say[c.id] ?? ""} onChange={(e) => setSay({ ...say, [c.id]: e.target.value })} />
                  <button className="btn secondary sm" disabled={busy || (say[c.id] ?? "").trim().length < 10} onClick={() => respond(c.id)}>Send</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {s.owedKobo > 0 && (
        <div className="stack">
          <div className="sum"><span>Owed: shares taken back from voided results</span><span className="mono danger-text">{naira(s.owedKobo)}</span></div>
          <button className="btn primary" disabled={busy || s.walletKobo <= 0} onClick={repay}>Repay {naira(Math.min(s.owedKobo, Math.max(s.walletKobo, 0)))} from wallet</button>
          {s.walletKobo < s.owedKobo && <p className="muted small">Your wallet has {naira(Math.max(s.walletKobo, 0))}. <Link to="/wallet">Add money</Link> to repay the rest.</p>}
        </div>
      )}
      {s.probationLeft > 0 && <p className="banner info small">On probation: Hourpay audits your next <b>{s.probationLeft}</b> results before your share is paid.</p>}
    </div>
  );
}

let catsCache: Promise<Category[]> | null = null;
const useCats = () => {
  const [c, setC] = useState<Category[]>([]);
  useEffect(() => { (catsCache ??= api<Category[]>("GET", "/v1/categories")).then(setC); }, []);
  return c;
};

/** Training providers and assessment centres: register, list courses, mark learners complete, assess candidates. */
export function BusinessConsole() {
  const [list, setList] = useState<Biz[] | null>(null);
  const [memberOf, setMemberOf] = useState<{ id: string; name: string; city: string }[]>([]);
  const [registering, setRegistering] = useState(false);
  const load = () => api<Biz[]>("GET", "/v1/businesses/mine").then(setList);
  useEffect(() => { load(); api<typeof memberOf>("GET", "/v1/centre/memberships").then(setMemberOf).catch(() => {}); }, []);
  if (!list) return <Loading as="cards" />;
  const ownsCentre = list.some((b) => b.status === "approved" && b.offersAssessment);
  return (
    <section className="stack">
      <BackButton to="/me" />
      <div className="page-head"><h1>Business</h1></div>
      {memberOf.length > 0 && !ownsCentre && (
        <>
          <p className="banner info small">You're a named assessor at {memberOf.map((m) => `${m.name} (${m.city})`).join(", ")}. Check candidates in and record results here.</p>
          <Centre />
        </>
      )}
      {(list.length === 0 || registering) ? (
        <Register onDone={() => { setRegistering(false); load(); }} onCancel={list.length ? () => setRegistering(false) : undefined} />
      ) : (
        <>
          {list.map((b) => <BizCard key={b.id} b={b} reload={load} />)}
          <button className="btn ghost" onClick={() => setRegistering(true)}>+ Register another business</button>
        </>
      )}
    </section>
  );
}

function Register({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const states = useStates();
  const ng = (useApp().me?.country.code ?? "NG") === "NG";
  const fees = useFees();
  const cats = useCats();
  const { toast } = useApp();
  const [f, setF] = useState({ name: "", cacNumber: "", state: "", city: "", address: "", about: "", offersTraining: true, offersAssessment: false, assessmentCategories: [] as string[] });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const cities = states.find((s) => s.state === f.state)?.cities ?? [];
  const toggleCat = (slug: string) =>
    setF((x) => ({ ...x, assessmentCategories: x.assessmentCategories.includes(slug) ? x.assessmentCategories.filter((c) => c !== slug) : [...x.assessmentCategories, slug] }));

  async function submit() {
    setErr("");
    setBusy(true);
    try {
      await api("POST", "/v1/businesses", { ...f, about: f.about || undefined });
      toast("Submitted. We'll check your registration, usually within 2 working days");
      onDone();
    } catch (e) { setErr(errOf(e, "Couldn't register")); } finally { setBusy(false); }
  }

  return (
    <div className="card stack">
      <h2>Register your business</h2>
      <p className="muted small">For training schools, workshops and trade associations. We verify your {ng ? "CAC " : ""}registration and do a face check on you as the owner. Learners and candidates only ever see approved businesses.</p>
      <label className="field"><span>Business name (as on {ng ? "CAC" : "the registration"} certificate)</span><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="field"><span>{ng ? "CAC number" : "Business registration number"}</span><input className="input mono" placeholder={ng ? "RC 1234567 or BN 3456789" : "As on your certificate"} value={f.cacNumber} onChange={(e) => setF({ ...f, cacNumber: e.target.value })} /></label>
      <div className="grid2">
        <label className="field"><span>{RegionWord()}</span>
          <select className="input" value={f.state} onChange={(e) => setF({ ...f, state: e.target.value, city: "" })}>
            <option value="">Choose…</option>{states.map((s) => <option key={s.state}>{s.state}</option>)}
          </select>
        </label>
        <label className="field"><span>City / area</span>
          <select className="input" value={f.city} disabled={!f.state} onChange={(e) => setF({ ...f, city: e.target.value })}>
            <option value="">Choose…</option>{cities.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
      </div>
      <label className="field"><span>Address</span><input className="input" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} placeholder="Street, landmark" /></label>
      <label className="field"><span>About (optional)</span><textarea className="input" rows={3} value={f.about} onChange={(e) => setF({ ...f, about: e.target.value })} placeholder="What you teach, how long you've been running, facilities" /></label>

      <p className="field-label">What do you offer?</p>
      <label className="check"><input type="checkbox" checked={f.offersTraining} onChange={(e) => setF({ ...f, offersTraining: e.target.checked })} />
        <span><b>Training</b><br /><span className="muted small">List courses with your own prices. Learners pay through Hourpay; you're paid when you mark them complete (Hourpay keeps {pctText(fees.trainingCommissionPct)}).</span></span></label>
      <label className="check"><input type="checkbox" checked={f.offersAssessment} onChange={(e) => setF({ ...f, offersAssessment: e.target.checked })} />
        <span><b>Assessment centre</b><br /><span className="muted small">Host practical tests for Hourpay candidates. You keep {pctText(fees.centreSharePct)} of each practical fee.</span></span></label>
      {f.offersAssessment && (
        <div className="stack">
          <p className="field-label">Trades you can assess</p>
          <SkillPicker options={cats} value="" onChange={(slug) => slug && toggleCat(slug)} exclude={f.assessmentCategories} placeholder="Add a trade you can assess…" />
          <div className="chips">
            {f.assessmentCategories.map((slug) => (
              <button key={slug} type="button" className="chip ok" aria-label={`Remove ${cats.find((c) => c.slug === slug)?.name}`} onClick={() => toggleCat(slug)}>{cats.find((c) => c.slug === slug)?.name} ✕</button>
            ))}
          </div>
        </div>
      )}
      {err && <p className="err" role="alert">{err}</p>}
      <div className="row">
        {onCancel && <button className="btn ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn primary grow lg" disabled={busy || f.name.length < 3 || !f.cacNumber || !f.city || f.address.length < 5} onClick={submit}>{busy ? "Submitting…" : "Submit for review"}</button>
      </div>
    </div>
  );
}

/** The business's public page: share it, and keep its description and website current. */
function BizPage({ b, reload }: { b: Biz; reload: () => void }) {
  const { toast } = useApp();
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ about: b.about ?? "", website: b.website ?? "", address: b.address });
  const [err, setErr] = useState("");
  const url = `${location.origin}/b/${b.id}`;
  async function save() {
    setErr("");
    try {
      await api("PUT", `/v1/businesses/${b.id}/profile`, { about: f.about || null, website: f.website || null, address: f.address });
      toast("Business page updated");
      setEditing(false);
      reload();
    } catch (e) { setErr(errOf(e, "Couldn't save")); }
  }
  return (
    <div className="stack">
      <div className="share-box">
        <div className="grow"><b>Your public page</b><div className="small muted mono clip">{url}</div></div>
        <Link className="btn ghost sm" to={`/b/${b.id}`}>View</Link>
        <button className="btn primary sm" onClick={() => shareLink(url, `${b.name} on Hourpay`, toast)}>Share</button>
      </div>
      {editing ? (
        <div className="stack">
          <label className="field"><span>About the business</span><textarea className="input" rows={4} maxLength={1000} value={f.about} onChange={(e) => setF({ ...f, about: e.target.value })} placeholder="What you teach or assess, facilities, years running, certifications" /></label>
          <label className="field"><span>Website or social page</span><input className="input" inputMode="url" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value.trim() })} placeholder="https://" /></label>
          <label className="field"><span>Address</span><input className="input" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
          {err && <p className="err">{err}</p>}
          <div className="row"><button className="btn ghost" onClick={() => setEditing(false)}>Cancel</button><button className="btn primary grow" onClick={save}>Save page</button></div>
        </div>
      ) : <button className="btn ghost sm" onClick={() => setEditing(true)}>Edit business page</button>}
    </div>
  );
}

function BizCard({ b, reload }: { b: Biz; reload: () => void }) {
  const approved = b.status === "approved";
  return (
    <div className="stack">
      <div className="card stack">
        <div className="row-between">
          <div><h2>{b.name}</h2><p className="small muted mono">{b.cacNumber} · {b.city}, {b.state}</p></div>
          <span className={`stamp ${BIZ_STAMP[b.status]}`}>{BIZ_STATUS[b.status]}</span>
        </div>
        <div className="chips">
          {b.offersTraining && <span className="chip">Training</span>}
          {b.offersAssessment && <span className="chip">Assessment centre · {b.assessmentCategories.length} trades</span>}
        </div>
        {b.status === "pending" && <p className="banner info small">We're checking your business registration. You can list courses and accept candidates once approved.</p>}
        {b.reviewNote && <p className="small"><b>Note from Hourpay:</b> {b.reviewNote}</p>}
        {approved && <BizPage b={b} reload={reload} />}
      </div>
      {b.offersAssessment && <StandingCard b={b} reload={reload} />}
      {approved && b.offersTraining && <Programs b={b} reload={reload} />}
      {approved && b.offersAssessment && <Assessors b={b} reload={reload} />}
      {approved && b.offersAssessment && <Centre />}
    </div>
  );
}

/** Owner: the people allowed to run practicals and sign results for this centre. */
function Assessors({ b, reload }: { b: Biz; reload: () => void }) {
  const { toast } = useApp();
  const cats = useCategories();
  const nameOf = (slug: string) => cats.find((c) => c.slug === slug)?.name ?? slug;
  const [list, setList] = useState<{ userId: string; name: string; phone: string; results: number; passes: number; categories: string[] }[] | null>(null);
  const [phone, setPhone] = useState("");
  const [trades, setTrades] = useState<Set<string>>(new Set(b.assessmentCategories));
  const [addTrade, setAddTrade] = useState("");
  const [err, setErr] = useState("");
  const toggleIn = (s: Set<string>, v: string) => { const n = new Set(s); n.has(v) ? n.delete(v) : n.add(v); return n; };
  async function setTradesFor(userId: string, categories: string[]) {
    setErr("");
    try { await api("PUT", `/v1/businesses/${b.id}/assessors/${userId}`, { categories }); load(); }
    catch (e) { setErr(errOf(e, "Couldn't update")); }
  }
  async function saveCentreTrades(categories: string[]) {
    setErr("");
    try { await api("PUT", `/v1/businesses/${b.id}/assessment-trades`, { categories }); toast("Trades updated"); reload(); load(); }
    catch (e) { setErr(errOf(e, "Couldn't update trades")); }
  }
  const covered = (slug: string) => (list ?? []).filter((x) => x.categories.includes(slug)).length;
  const load = () => api<NonNullable<typeof list>>("GET", `/v1/businesses/${b.id}/assessors`).then(setList);
  useEffect(() => { load(); }, [b.id]);
  async function add() {
    setErr("");
    try {
      const r = await api<{ name: string }>("POST", `/v1/businesses/${b.id}/assessors`, { phone, categories: [...trades] });
      toast(`${r.name} can now assess at ${b.name}`);
      setPhone("");
      load();
    } catch (e) { setErr(errOf(e, "Couldn't add")); }
  }
  async function remove(userId: string, name: string) {
    if (!window.confirm(`Remove ${name} as an assessor?`)) return;
    await api("DELETE", `/v1/businesses/${b.id}/assessors/${userId}`);
    load();
  }
  return (
    <div className="card stack">
      <h2>Trades and assessors</h2>
      <div className="stack-sm">
        <span className="field-label">Trades you assess</span>
        <div className="chips">
          {b.assessmentCategories.map((c) => (
            <span key={c} className="chip">{nameOf(c)} · {covered(c)} assessor{covered(c) === 1 ? "" : "s"}
              {b.assessmentCategories.length > 1 && <button className="linklike small chip-x" aria-label={`Stop assessing ${nameOf(c)}`} onClick={() => saveCentreTrades(b.assessmentCategories.filter((x) => x !== c))}>×</button>}</span>
          ))}
        </div>
        <div className="row">
          <div className="grow"><SkillPicker options={cats.filter((c) => !b.assessmentCategories.includes(c.slug)).map((c) => ({ slug: c.slug, name: c.name, group: c.group }))} value={addTrade} onChange={setAddTrade} placeholder="Add a trade your staff are qualified in" /></div>
          <button className="btn secondary" disabled={!addTrade} onClick={() => { saveCentreTrades([...b.assessmentCategories, addTrade]); setAddTrade(""); }}>Add trade</button>
        </div>
        {b.assessmentCategories.some((c) => covered(c) === 0) && <p className="small warn-text">Trades with no named assessor are assessed by you as the owner. Add a qualified professional for each.</p>}
      </div>
      <p className="muted small">Name the qualified staff who run practicals, and the trades each is qualified in. Only they can sign results for those trades. Each needs their own verified Hourpay account, and signs every result with a face check, so results are traceable to a person. You're an assessor too as the owner. Nobody can assess someone they've worked with on Hourpay, shares a phone with, or who works at the centre.</p>
      {list && list.length > 0 && (
        <ul className="ledger">
          {list.map((x) => (
            <li key={x.userId}>
              <span className="grow"><b>{x.name}</b><br /><span className="small muted">{x.results} result{x.results === 1 ? "" : "s"}{x.results ? ` · ${Math.round((x.passes / x.results) * 100)}% passed` : ""}</span>
                <span className="filter-chips" role="group" aria-label={`Trades ${x.name} assesses`}>
                  {b.assessmentCategories.map((c) => (
                    <button key={c} className="fchip" aria-pressed={x.categories.includes(c)}
                      onClick={() => { const next = [...toggleIn(new Set(x.categories), c)]; if (next.length) setTradesFor(x.userId, next); }}>{nameOf(c)}</button>
                  ))}
                </span></span>
              <button className="btn ghost sm" onClick={() => remove(x.userId, x.name)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {b.assessmentCategories.length > 1 && (
        <div className="filter-chips" role="group" aria-label="Trades the new assessor is qualified in">
          {b.assessmentCategories.map((c) => <button key={c} className="fchip" aria-pressed={trades.has(c)} onClick={() => setTrades((s) => toggleIn(s, c))}>{nameOf(c)}</button>)}
        </div>
      )}
      <div className="row">
        <input className="input mono grow" inputMode="tel" placeholder="Assessor's phone number" aria-label="Assessor's phone number" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <button className="btn secondary" disabled={phone.replace(/\D/g, "").length < 10 || trades.size === 0} onClick={add}>Add</button>
      </div>
      {err && <p className="err">{err}</p>}
    </div>
  );
}

function Programs({ b, reload }: { b: Biz; reload: () => void }) {
  const cats = useCats();
  const fees = useFees();
  const { toast } = useApp();
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ category: "", title: "", description: "", mode: "in_person", durationWeeks: 4, price: "", seats: "", placementHours: "" });
  const [err, setErr] = useState("");
  async function add() {
    setErr("");
    try {
      await api("POST", `/v1/businesses/${b.id}/programs`, {
        category: f.category, title: f.title, description: f.description, mode: f.mode, durationWeeks: f.durationWeeks,
        priceKobo: koboOf(f.price), seats: f.seats ? Number(f.seats) : null, placementHours: Number(f.placementHours || 0),
      });
      toast("Course listed");
      setAdding(false);
      reload();
    } catch (e) { setErr(errOf(e, "Couldn't save")); }
  }
  async function complete(id: string) {
    try {
      const r = await api<{ paidKobo: number }>("POST", `/v1/enrollments/${id}/complete`);
      toast(`${naira(r.paidKobo)} paid to your wallet`);
      reload();
    } catch (e) { toast(errOf(e, "Couldn't mark complete")); }
  }
  const price = koboOf(f.price);
  return (
    <div className="card stack">
      <div className="row-between"><h2>Courses</h2>{!adding && <button className="btn secondary sm" onClick={() => setAdding(true)}>+ Add course</button>}</div>
      {adding && (
        <div className="stack">
          <SkillPicker label="Skill taught" options={cats} value={f.category} onChange={(category) => setF({ ...f, category })} />
          <label className="field"><span>Course title</span><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Domestic wiring for beginners" /></label>
          <label className="field"><span>What learners get</span><textarea className="input" rows={4} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Topics, practical hours, tools provided, certificate…" /></label>
          <div className="grid2">
            <label className="field"><span>Format</span><select className="input" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option value="in_person">In person</option><option value="online">Online</option><option value="hybrid">Hybrid</option></select></label>
            <label className="field"><span>Weeks</span><input className="input mono" type="number" min={1} max={104} value={f.durationWeeks} onChange={(e) => setF({ ...f, durationWeeks: Number(e.target.value) })} /></label>
            <label className="field"><span>Price ({symbolOf()})</span><input className="input mono" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: amountText(e.target.value) })} placeholder="0 for free" /></label>
            <label className="field"><span>Seats (optional)</span><input className="input mono" inputMode="numeric" value={f.seats} onChange={(e) => setF({ ...f, seats: e.target.value.replace(/\D/g, "") })} /></label>
            <label className="field"><span>Paid hours you pledge each graduate (optional)</span><input className="input mono" inputMode="numeric" value={f.placementHours} onChange={(e) => setF({ ...f, placementHours: e.target.value.replace(/\D/g, "").slice(0, 3) })} placeholder="e.g. 40" /></label>
          </div>
          <p className="small muted">Partner pledge: post paid Hourpay jobs for your graduates. Your jobs reach people who finished your course first, their offers show "Trained in your programme", and courses with a pledge are listed first.</p>
          {price > 0 && <p className="small muted">You receive <b className="mono">{naira(price - Math.round((price * fees.trainingCommissionPct) / 100))}</b> per learner on completion (Hourpay keeps {pctText(fees.trainingCommissionPct)}).</p>}
          {err && <p className="err">{err}</p>}
          <div className="row"><button className="btn ghost" onClick={() => setAdding(false)}>Cancel</button><button className="btn primary grow" disabled={!f.category || f.title.length < 5 || f.description.length < 20} onClick={add}>List course</button></div>
        </div>
      )}
      {b.programs?.length === 0 && !adding && <p className="muted small">No courses yet.</p>}
      <ul className="ledger">
        {b.programs?.map((p) => (
          <li key={p.id}>
            <div>
              <b>{p.title}</b><span className="small muted">{p.categoryName} · {PROGRAM_MODE[p.mode]} · {p.durationWeeks} wks · {p.enrolled ?? 0}{p.seats ? `/${p.seats}` : ""} enrolled</span>
              {p.placement && p.placement.graduates > 0 && <span className="small">{p.placementHours ? `Pledge ${p.placementHours} h each · ` : ""}{p.placement.paidGraduates} of {p.placement.graduates} graduate{p.placement.graduates === 1 ? "" : "s"} paid by you since · {p.placement.hoursPaid} h</span>}
              {p.adminPaused && <span className="small danger-text">Paused by Hourpay: {p.adminNote ?? "under review"}. New learners can't enrol. Contact support on WhatsApp to resume.</span>}
            </div>
            <div className="stack right-align">
              <span className="mono">{p.priceKobo ? naira(p.priceKobo) : "Free"}</span>
              {p.adminPaused ? <span className="stamp danger">Paused</span>
                : <button className="linklike small" onClick={() => api("PATCH", `/v1/programs/${p.id}`, { active: !p.active }).then(reload).catch((e) => toast(errOf(e, "Couldn't change")))}>{p.active ? "Pause" : "Resume"}</button>}
            </div>
          </li>
        ))}
      </ul>
      {!!b.enrollments?.length && (
        <>
          <h3>Learners</h3>
          <ul className="ledger">
            {b.enrollments.map((e) => (
              <li key={e.id}>
                <div>
                  <b>{e.learnerName}</b><span className="small muted">{e.programTitle} · {when(e.createdAt)}</span>
                  {e.status === "enrolled" && e.issue && <span className="small danger-text">Learner reported a problem to Hourpay. Staff will contact you.</span>}
                  {e.status === "enrolled" && e.overdue && <span className="small danger-text">Course should have ended. Mark complete if they finished, or Hourpay staff will settle it.</span>}
                </div>
                {e.status === "enrolled" ? <button className="btn secondary sm" onClick={() => complete(e.id)}>Mark complete</button>
                  : <span className={`stamp ${e.status === "completed" ? "approved" : "danger"}`}>{e.status}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Assessor console: check a candidate in with their 6-digit code, then record the practical result. */
function Centre() {
  const { toast } = useApp();
  const [items, setItems] = useState<CentreItem[]>([]);
  const [code, setCode] = useState("");
  const [checked, setChecked] = useState<{ assessmentId: string; trades?: { name: string; youCanAssess: boolean }[]; candidate: { name: string; faceCheckedAt: string | null; matchScore: number | null } } | null>(null);
  const [result, setResult] = useState<{ id: string; passed: boolean; score: string; notes: string } | null>(null);
  const [err, setErr] = useState("");
  const load = () => api<CentreItem[]>("GET", "/v1/centre/assessments").then(setItems);
  useEffect(() => { load(); }, []);

  async function checkin() {
    setErr("");
    try {
      const r = await api("POST", "/v1/centre/checkin", { code });
      setChecked(r);
      setCode("");
      load();
    } catch (e) { setErr(errOf(e, "Code not valid")); }
  }
  async function record() {
    setErr("");
    try {
      await api("POST", `/v1/centre/assessments/${result!.id}/result`, { passed: result!.passed, score: Number(result!.score), notes: result!.notes });
      toast("Result recorded. The centre's share is paid 14 days after a result, the same for a pass or a fail");
      setResult(null);
      setChecked(null);
      load();
    } catch (e) { setErr(errOf(e, "Couldn't save result")); }
  }

  return (
    <div className="card stack">
      <h2>Assessment centre</h2>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) checkin(); }}>
        <input className="input mono grow" inputMode="numeric" maxLength={6} placeholder="Candidate's 6-digit code" aria-label="Check-in code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        <button className="btn primary" type="submit" disabled={code.length !== 6}>Check in</button>
      </form>
      {checked && (
        <p className="banner info small">
          Checked in <b>{checked.candidate.name}</b>. Their live face check {checked.candidate.faceCheckedAt ? `passed at ${new Date(checked.candidate.faceCheckedAt).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}` : "is on file"}
          {checked.candidate.matchScore !== null && <> (ID match {Math.round(checked.candidate.matchScore * 100)}%)</>}. Make sure the person in front of you matches their Hourpay photo.
          {checked.trades && checked.trades.length > 0 && <> Trades on this visit: {checked.trades.map((t) => `${t.name}${t.youCanAssess ? "" : " (needs another assessor)"}`).join(", ")}.</>}
        </p>
      )}
      {items.length === 0 && <p className="muted small">No candidates booked yet. Hourpay shows your centre to candidates in the trades you assess.</p>}
      <ul className="ledger">
        {items.map((a) => (
          <li key={a.id}>
            <div><b>{a.candidate.name}</b><span className="small muted">{a.categoryName} · {a.slotAt ? when(a.slotAt) : "no slot"}</span></div>
            {a.status === "checked_in" ? (
              <span className="row">
                <span className={`stamp ${a.finished ? "approved" : "pending"}`} title="The candidate's own face check when they finish">{a.finished ? "Finished" : "Not finished"}</span>
                {a.canAssess === false
                  ? <span className="small muted">Another assessor's trade</span>
                  : <button className="btn primary sm" onClick={() => setResult({ id: a.id, passed: !!a.finished, score: "", notes: "" })}>Record result</button>}
              </span>
            ) : (
              <span className="row">
                {(a.status === "passed" || a.status === "failed") && <span className="small muted">{a.auditStatus === "voided" ? "Voided by Hourpay" : a.auditStatus === "pending" ? "Hourpay audit" : a.centrePaidAt ? "Paid" : a.centreReleaseAt ? `Paid from ${new Date(a.centreReleaseAt).toLocaleDateString("en-NG", { day: "numeric", month: "short" })}` : ""}</span>}
                <span className={`stamp ${a.status === "passed" ? "approved" : a.status === "failed" ? "danger" : "pending"}`}>{a.status === "booked" ? "Booked" : a.status}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
      {result && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setResult(null)}>
          <div className="sheet stack" role="dialog" aria-label="Record result">
            <div className="handle" />
            <h2>Practical result</h2>
            <div className="seg block">
              <button aria-pressed={result.passed} onClick={() => setResult({ ...result, passed: true })}>Passed</button>
              <button aria-pressed={!result.passed} onClick={() => setResult({ ...result, passed: false })}>Not passed</button>
            </div>
            {(() => {
              const it = items.find((x) => x.id === result.id);
              const ev = it?.evidence ?? [];
              const put = (list: MediaItem[]) => setItems((all) => all.map((x) => (x.id === result.id ? { ...x, evidence: list } : x)));
              const finished = ev.some((m) => m.stage === "after" && m.kind !== "file");
              return (
                <div className="stack-sm">
                  <span className="lbl">Evidence of the work</span>
                  <p className="small muted">Take photos or a short video of the finished piece{ev.some((m) => m.stage === "before") ? "" : " (and the starting point, if useful)"}. Hourpay checks them when it audits results. Location data is removed.</p>
                  {ev.length > 0 && <MediaGrid items={ev} onRemove={async (m) => { try { await removeMedia(m); put(ev.filter((x) => x.id !== m.id)); } catch (e) { setErr(errOf(e, "Couldn't remove it")); } }} />}
                  <div className="row wrap" style={{ alignItems: "flex-end" }}>
                    <AddMedia target="assessment" id={result.id} stage="after" label="Add finished work" capture caption="What it shows (optional)" onAdded={(m) => put([...ev, m])} />
                    <AddMedia target="assessment" id={result.id} stage="before" label="Add before" capture onAdded={(m) => put([...ev, m])} />
                  </div>
                  {it?.evidenceNeeded && !finished && <p className="small danger-text">Add at least one photo or video of the finished work to sign the result.</p>}
                </div>
              );
            })()}
            <label className="field"><span>Score (0–100)</span><input className="input mono" inputMode="numeric" value={result.score} onChange={(e) => setResult({ ...result, score: e.target.value.replace(/\D/g, "").slice(0, 3) })} /></label>
            <label className="field"><span>Notes for the candidate</span><textarea className="input" rows={4} value={result.notes} onChange={(e) => setResult({ ...result, notes: e.target.value })} placeholder="What they did well, what to improve" /></label>
            <p className="muted small">{result.passed && !items.find((x) => x.id === result.id)?.finished ? "To record a pass, the candidate first taps Finish on their own phone (a face check). " : ""}You'll do a quick face check to sign this result. It's recorded against your name, and Hourpay audits a share of passes.</p>
            {err && <p className="err">{err}</p>}
            <button className="btn primary lg" disabled={result.score === "" || Number(result.score) > 100 || result.notes.trim().length < 10
              || (() => { const it = items.find((x) => x.id === result.id); return !!it?.evidenceNeeded && !(it.evidence ?? []).some((m) => m.stage === "after" && m.kind !== "file"); })()} onClick={record}>Sign result</button>
          </div>
        </div>
      )}
      {err && !result && <p className="err">{err}</p>}
    </div>
  );
}

/** Admin: KYB review queue. Check the CAC number on the CAC public search before approving. */
export function AdminBusinesses({ embedded }: { embedded?: boolean } = {}) {
  const { me, toast } = useApp();
  const [status, setStatus] = useState<Biz["status"]>("pending");
  const [list, setList] = useState<Biz[] | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const load = () => api<Biz[]>("GET", `/v1/admin/businesses?status=${status}`).then(setList);
  useEffect(() => { load(); }, [status]);
  if (me?.role !== "admin") return <p className="err">Admins only. <Link to="/me">Back</Link></p>;

  const [busy, setBusy] = useState<string | null>(null);
  async function review(id: string, decision: "approve" | "reject" | "suspend" | "note") {
    const note = notes[id]?.trim();
    if ((decision === "reject" || decision === "suspend" || decision === "note") && !note) { toast(decision === "note" ? "Write the note first" : `Add a note telling the owner why, then ${decision}`); return; }
    setBusy(id);
    try {
      await api("POST", `/v1/admin/businesses/${id}/review`, { decision, note: note || undefined });
      toast(decision === "note" ? "Note sent to the owner" : `Business ${decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "suspended"}. The owner has been told.`);
      setNotes((n) => ({ ...n, [id]: "" }));
      load();
    } catch (e) { toast(errOf(e, "Failed")); } finally { setBusy(null); }
  }
  return (
    <section className="stack">
      {!embedded && <div className="page-head"><div><h1>Businesses</h1><p className="muted small">Training schools and assessment centres. Check the CAC number on the CAC public search before approving.</p></div></div>}
      <div className="seg block">
        {(["pending", "approved", "rejected", "suspended"] as const).map((s) => <button key={s} aria-pressed={status === s} onClick={() => setStatus(s)}>{BIZ_STATUS[s]}</button>)}
      </div>
      {list?.length === 0 && <p className="muted">Nothing here.</p>}
      {list?.map((b) => (
        <div key={b.id} className="card stack">
          <div className="row-between"><h2>{b.name}</h2><span className="mono">{b.cacNumber}</span></div>
          <p className="small">{b.address}, {b.city}, {b.state}</p>
          <p className="small muted">Owner: {b.owner?.id ? <Link to={`/admin/users/${b.owner.id}`}>{b.owner.name}</Link> : b.owner?.name} · <span className="mono">{b.owner?.phone}</span> · ID level {b.owner?.kycLevel} · {when(b.createdAt)}</p>
          <div className="chips">
            {b.offersTraining && <span className="chip">Training</span>}
            {b.offersAssessment && <span className="chip">Assesses: {b.assessmentCategories.join(", ")}</span>}
          </div>
          {b.about && <p className="small">{b.about}</p>}
          {b.reviewNote && <p className="small muted"><b>Last note sent:</b> {b.reviewNote}</p>}
          <label className="field"><span className="small">Note to the owner (required to reject or suspend; sent with any decision)</span>
            <textarea className="input" rows={2} maxLength={500} value={notes[b.id] ?? ""} onChange={(e) => setNotes({ ...notes, [b.id]: e.target.value })} placeholder="e.g. Upload a clearer CAC certificate" />
          </label>
          <div className="row wrap">
            {b.status !== "approved" && <button className="btn primary" disabled={busy === b.id} onClick={() => review(b.id, "approve")}>Approve</button>}
            {b.status === "pending" && <button className="btn ghost" disabled={busy === b.id} onClick={() => review(b.id, "reject")}>Reject</button>}
            {b.status === "approved" && <button className="btn ghost danger-text" disabled={busy === b.id} onClick={() => review(b.id, "suspend")}>Suspend</button>}
            <button className="btn ghost" disabled={busy === b.id || !notes[b.id]?.trim()} onClick={() => review(b.id, "note")}>Send note only</button>
          </div>
        </div>
      ))}
    </section>
  );
}
