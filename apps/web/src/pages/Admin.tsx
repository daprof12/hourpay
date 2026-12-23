import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Loading } from "../Loading";
import { api, ApiError, moneyIn, naira, symbolOf, when } from "../api";
import { useApp } from "../App";
import { SkillPicker, refreshCategories } from "../Skills";
import { useAdminCounts } from "../AdminShell";
import { AdminPage, ReasonSheet, UserLink } from "./AdminOps";
import { pctText, useFees } from "../fees";
import { AssessmentSheet } from "./AdminAssessment";

const MODE = { online: "Online", physical: "Practical", both: "Online + practical" } as const;
const errOf = (e: unknown, d: string) => (e as ApiError).problem?.title ?? d;

interface AdminCat {
  slug: string; name: string; group: string; rateFloorKobo: number; highSafety: boolean; assessmentMode: keyof typeof MODE; assessmentFeeKobo: number; passMark: number; active: boolean;
  workers: number; vetted: number; questions: number; programs: number;
}

/** Admin home: what needs a person now, then the numbers. */
export function AdminOverview() {
  const { counts } = useAdminCounts();
  const [rev, setRev] = useState<Record<string, number> | null>(null);
  useEffect(() => { api<{ revenueKobo: Record<string, number> }>("GET", "/v1/admin/overview").then((o) => setRev(o.revenueKobo)); }, []);
  if (!counts) return <Loading as="stats" />;
  const c = counts;
  const queue: [number, string, string, boolean?][] = [
    [c.safety_open, "safety alerts to handle", "/admin/safety", c.safety_urgent > 0],
    [c.disputes_open, "disputed shifts waiting for a decision (payment frozen)", "/admin/disputes", true],
    [c.tickets_open, `WhatsApp support tickets open${c.tickets_urgent ? ` (${c.tickets_urgent} urgent)` : ""}`, "/admin/support", c.tickets_urgent > 0],
    [c.businesses_pending, "businesses waiting for a registration check", "/admin/businesses"],
    [c.payouts_processing, "payouts not yet confirmed by the bank", "/admin/payouts"],
    [c.vetting_reviews, "vetted workers with hirer complaints waiting for a badge decision", "/admin/vetting", true],
    [c.centre_audits, "practical results waiting for a Hourpay audit (centre not paid yet)", "/admin/centres"],
    [c.centre_replies, "suspended centres that replied about a reinstatement condition", "/admin/centres", true],
    [c.assessments_open, "skill assessments in progress", "/admin/vetting"],
    [c.custom_skills, "skills hirers asked for that aren't on the list", "/admin/custom-requests"],
    [c.training_attention, "training enrolments with a learner's problem or overdue for completion (fee held)", "/admin/training?filter=attention", true],
  ];
  const todo = queue.filter(([n]) => n > 0);
  const tiles: [string, number | string, string][] = [
    ["Users", c.users, "/admin/users"], ["ID verified", c.verified, "/admin/users"], ["Workers", c.workers, "/admin/users"], ["Suspended", c.users_suspended, "/admin/users?status=suspended"],
    ["Live jobs", c.live_jobs, "/admin/jobs"], ["Jobs this week", c.jobs_week, "/admin/jobs"],
    // Big number: just the share, with the counts in the label. A dash until some workers have been verified 14+ days.
    c.new_workers_cohort
      ? [`New workers paid in 14 days (${c.new_workers_paid_14d} of ${c.new_workers_cohort})`, `${Math.round((c.new_workers_paid_14d / c.new_workers_cohort) * 100)}%`, "/admin/users"]
      : ["New workers paid in 14 days", "–", "/admin/users"], ["Shifts awaiting approval", c.shifts_awaiting, "/admin/jobs"],
    ["Vetted skills", c.vetted_skills, "/admin/vetting"], ["Passed / failed tests", `${c.assessments_passed} / ${c.assessments_failed}`, "/admin/vetting"],
    ["Learners in training", c.learners_active, "/admin/training"], ["Approved businesses", c.businesses_approved, "/admin/businesses"], ["Active skills", c.skills_active, "/admin/skills"],
  ];
  return (
    <AdminPage title="Overview" sub={new Date().toLocaleDateString("en-NG", { weekday: "long", day: "numeric", month: "long" })}>
      <div className="card stack">
        <h2>Needs attention</h2>
        {todo.length === 0 ? <p className="ok-text small">Nothing waiting. All clear.</p> : (
          <ul className="attn">
            {todo.map(([n, label, to, hot]) => (
              <li key={to}><Link to={to} className={hot ? "hot" : ""}><span className="mono attn-n">{n}</span><span className="grow">{label}</span><span aria-hidden="true">→</span></Link></li>
            ))}
          </ul>
        )}
      </div>
      <div className="tile-grid">
        {tiles.map(([label, v, to]) => <Link key={label} className="tile card" to={to}><span className="mono tile-v">{v}</span><span className="small muted">{label}</span></Link>)}
      </div>
      {rev && (
        <div className="card stack">
          <h2>Platform revenue (to date, {symbolOf()} only)</h2>
          <ul className="ledger">
            <li><span>Job fees (hirers + workers)</span><span className="mono">{naira(rev.fee_revenue)}</span></li>
            <li><span>Assessment fees</span><span className="mono">{naira(rev.assessment_revenue)}</span></li>
            <li><span>Training commission</span><span className="mono">{naira(rev.training_revenue)}</span></li>
          </ul>
          <Link className="small" to="/admin/payouts">Payouts and ledger →</Link>
        </div>
      )}
    </AdminPage>
  );
}

const BLANK = { name: "", group: "Construction & trades", rateFloor: "1000", highSafety: false, assessmentMode: "both" as AdminCat["assessmentMode"], fee: "5000", passMark: "70", active: true };

export function AdminSkills() {
  const { toast } = useApp();
  const [data, setData] = useState<{ groups: string[]; categories: AdminCat[]; minBankSize: number } | null>(null);
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<{ slug: string | null; f: typeof BLANK } | null>(null);
  const [err, setErr] = useState("");
  const load = () => api("GET", "/v1/admin/categories").then(setData);
  useEffect(() => { load(); }, []);
  if (!data) return <Loading as="list" n={5} />;
  const shown = data.categories.filter((c) => !q || `${c.name} ${c.group}`.toLowerCase().includes(q.toLowerCase()));

  const open = (c?: AdminCat) => {
    setErr("");
    setEdit(c ? { slug: c.slug, f: { name: c.name, group: c.group, rateFloor: String(c.rateFloorKobo / 100), highSafety: c.highSafety, assessmentMode: c.assessmentMode, fee: String(c.assessmentFeeKobo / 100), passMark: String(c.passMark), active: c.active } } : { slug: null, f: BLANK });
  };
  async function save() {
    const f = edit!.f;
    const body = { name: f.name, group: f.group, rateFloorKobo: Number(f.rateFloor) * 100, highSafety: f.highSafety, assessmentMode: f.assessmentMode, assessmentFeeKobo: Number(f.fee) * 100, passMark: Number(f.passMark), active: f.active };
    try {
      if (edit!.slug) await api("PATCH", `/v1/admin/categories/${edit!.slug}`, body);
      else await api("POST", "/v1/admin/categories", body);
      refreshCategories();
      toast(edit!.slug ? "Skill updated" : `${f.name} added. Workers can now pick it`);
      setEdit(null);
      load();
    } catch (e) { setErr(errOf(e, "Couldn't save")); }
  }
  const set = (k: keyof typeof BLANK, v: string | boolean) => setEdit((e) => e && { ...e, f: { ...e.f, [k]: v } });

  return (
    <AdminPage title="Skills" sub="The trades and roles people can offer, hire for, be tested on and learn.">
      <div className="row">
        <input className="input grow" placeholder="Filter skills" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter skills" />
        <button className="btn primary" onClick={() => open()}>+ Add skill</button>
      </div>
      <div className="table-wrap card flush">
        <table className="admin-table">
          <thead><tr><th>Skill</th><th>Assessment</th><th className="num">Fee</th><th className="num">Workers</th><th className="num">Vetted</th><th className="num">Qs</th><th className="num">Courses</th><th /></tr></thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.slug} className={c.active ? "" : "retired"}>
                <td><b>{c.name}</b>{c.highSafety && <span className="dot-label"> · safety</span>}<div className="small muted">{c.group}{!c.active && " · retired"}</div></td>
                <td className="small">{MODE[c.assessmentMode]} · {c.passMark}%{c.assessmentMode !== "physical" && c.questions < data.minBankSize && <div className="warn-text small">needs {data.minBankSize}+ questions</div>}</td>
                <td className="num mono">{naira(c.assessmentFeeKobo, { country: "NG" })}</td>
                <td className="num mono">{c.workers}</td>
                <td className="num mono">{c.vetted}</td>
                <td className="num mono"><Link to={`/admin/questions?category=${c.slug}`}>{c.questions}</Link></td>
                <td className="num mono">{c.programs}</td>
                <td><button className="btn ghost sm" onClick={() => open(c)}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {edit && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setEdit(null)}>
          <div className="sheet stack" role="dialog" aria-label={edit.slug ? "Edit skill" : "Add skill"}>
            <div className="handle" />
            <h2>{edit.slug ? `Edit ${edit.f.name}` : "Add a skill"}</h2>
            <label className="field"><span>Name</span><input className="input" value={edit.f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Welder" /></label>
            <label className="field"><span>Group</span>
              <input className="input" list="skill-groups" value={edit.f.group} onChange={(e) => set("group", e.target.value)} />
              <datalist id="skill-groups">{data.groups.map((g) => <option key={g} value={g} />)}</datalist>
            </label>
            <div className="grid2">
              <label className="field"><span>Minimum rate (₦/h)</span><input className="input mono" inputMode="numeric" value={edit.f.rateFloor} onChange={(e) => set("rateFloor", e.target.value.replace(/\D/g, ""))} /></label>
              <label className="field"><span>Assessment fee (₦)</span><input className="input mono" inputMode="numeric" value={edit.f.fee} onChange={(e) => set("fee", e.target.value.replace(/\D/g, ""))} /></label>
              <label className="field"><span>How it's assessed</span>
                <select className="input" value={edit.f.assessmentMode} onChange={(e) => set("assessmentMode", e.target.value)}>
                  <option value="online">Online test</option><option value="physical">Practical at a centre</option><option value="both">Online + practical</option>
                </select>
              </label>
              <label className="field"><span>Pass mark (%)</span><input className="input mono" inputMode="numeric" value={edit.f.passMark} onChange={(e) => set("passMark", e.target.value.replace(/\D/g, "").slice(0, 3))} /></label>
            </div>
            <label className="check"><input type="checkbox" checked={edit.f.highSafety} onChange={(e) => set("highSafety", e.target.checked)} /><span><b>Home / family role</b><br /><span className="muted small">Face check at every clock-in and a Door Handshake.</span></span></label>
            <label className="check"><input type="checkbox" checked={edit.f.active} onChange={(e) => set("active", e.target.checked)} /><span><b>Active</b><br /><span className="muted small">Untick to retire it: hidden from new jobs, skills and courses. History and badges are kept.</span></span></label>
            {err && <p className="err">{err}</p>}
            <button className="btn primary lg" disabled={edit.f.name.trim().length < 2} onClick={save}>{edit.slug ? "Save changes" : "Add skill"}</button>
          </div>
        </div>
      )}
    </AdminPage>
  );
}

function useAllSkills() {
  const [cats, setCats] = useState<{ slug: string; name: string; group: string }[]>([]);
  useEffect(() => { api<{ categories: AdminCat[] }>("GET", "/v1/admin/categories").then((d) => setCats(d.categories.map((c) => ({ slug: c.slug, name: c.name, group: c.group })))); }, []);
  return cats;
}

export function AdminQuestions() {
  const { toast } = useApp();
  const cats = useAllSkills();
  const [params, setParams] = useSearchParams();
  const category = params.get("category") ?? "";
  const [qs, setQs] = useState<{ id: string; question: string; options: string[]; answerIndex: number; active: boolean }[] | null>(null);
  const [f, setF] = useState({ question: "", options: ["", "", "", ""], answerIndex: 0 });
  const [err, setErr] = useState("");
  const load = () => category ? api("GET", `/v1/admin/questions?category=${category}`).then(setQs) : setQs(null);
  useEffect(() => { load(); }, [category]);

  async function add() {
    setErr("");
    try {
      const options = f.options.map((o) => o.trim()).filter(Boolean);
      const r = await api<{ bankSize: number }>("POST", "/v1/admin/questions", { category, question: f.question, options, answerIndex: f.answerIndex });
      toast(`Added. ${r.bankSize} active questions`);
      setF({ question: "", options: ["", "", "", ""], answerIndex: 0 });
      load();
    } catch (e) { setErr(errOf(e, "Couldn't add")); }
  }
  const toggle = (id: string, active: boolean) => api("PATCH", `/v1/admin/questions/${id}`, { active }).then(load);
  const active = qs?.filter((q) => q.active).length ?? 0;

  return (
    <AdminPage title="Test questions" sub="Multiple-choice question banks for the online skill tests.">
      <SkillPicker options={cats} value={category} onChange={(c) => setParams(c ? { category: c } : {})} allLabel="Choose a skill" placeholder="Which skill's question bank?" />
      {category && qs && (
        <>
          <p className="small"><b className="mono">{active}</b> active questions. Each test draws up to 10 at random; with fewer than 5 the online test is skipped.</p>
          <div className="card stack">
            <h3>Add a question</h3>
            <textarea className="input" rows={2} placeholder="Question" value={f.question} onChange={(e) => setF({ ...f, question: e.target.value })} />
            {f.options.map((o, i) => (
              <label key={i} className={`opt ${f.answerIndex === i ? "on" : ""}`}>
                <input type="radio" name="answer" checked={f.answerIndex === i} onChange={() => setF({ ...f, answerIndex: i })} aria-label={`Option ${i + 1} is correct`} />
                <input className="input grow" placeholder={`Option ${i + 1}${i > 1 ? " (optional)" : ""}`} value={o} onChange={(e) => setF({ ...f, options: f.options.map((x, j) => (j === i ? e.target.value : x)) })} />
              </label>
            ))}
            <p className="muted small">Tick the correct answer.</p>
            {err && <p className="err">{err}</p>}
            <button className="btn primary" disabled={f.question.length < 10 || f.options.filter((o) => o.trim()).length < 2 || !f.options[f.answerIndex]?.trim()} onClick={add}>Add question</button>
          </div>
          <ol className="questions">
            {qs.map((q) => (
              <li key={q.id} className={`card ${q.active ? "" : "retired"}`}>
                <p className="strong">{q.question}</p>
                <ul className="small q-opts">{q.options.map((o, i) => <li key={i} className={i === q.answerIndex ? "ok-text strong" : ""}>{i === q.answerIndex ? "✓ " : ""}{o}</li>)}</ul>
                <button className="linklike small" onClick={() => toggle(q.id, !q.active)}>{q.active ? "Retire" : "Restore"}</button>
              </li>
            ))}
          </ol>
        </>
      )}
    </AdminPage>
  );
}

const ASSESS_STATUS: Record<string, string> = {
  paid: "Paid", online_in_progress: "Online in progress", online_passed: "Online passed", online_failed: "Online failed",
  booked: "Booked", checked_in: "At centre", passed: "Passed", failed: "Failed", cancelled: "Refunded",
};

/**
 * After a fail: make the next attempt free or cheaper, open it before the wait ends, and point the candidate to a
 * course. Hourpay pays the difference, so the centre still gets its full share. The candidate sees the note.
 */
function RetakeOfferSheet({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const cur = a.retakeOffer;
  const [kind, setKind] = useState<"free" | "discount">(cur && cur.discountPct < 100 ? "discount" : "free");
  const [pct, setPct] = useState<number>(cur && cur.discountPct < 100 ? cur.discountPct : 50);
  const [openNow, setOpenNow] = useState<boolean>(cur?.openNow ?? false);
  const [programId, setProgramId] = useState<string>(cur?.programId ?? "");
  const [note, setNote] = useState<string>(cur?.note ?? "");
  const [days, setDays] = useState(60);
  const [courses, setCourses] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<any[]>("GET", `/v1/training?category=${a.category}`).then(setCourses).catch(() => setCourses([])); }, [a.category]);
  const full = a.feeKobo + (a.subsidyKobo ?? 0);
  const price = kind === "free" ? 0 : Math.round((full * (100 - pct)) / 100);
  async function send(withdraw = false) {
    setBusy(true);
    try {
      await api("POST", `/v1/admin/assessments/${a.id}/retake-offer`, withdraw
        ? { kind: "none", note: note.trim().length >= 10 ? note : "Retake offer withdrawn by staff." }
        : { kind, discountPct: kind === "discount" ? pct : undefined, openNow, programId: programId || null, note, validDays: days });
      toast(withdraw ? "Offer withdrawn" : `Offer sent to ${a.candidate.name}`);
      onDone();
    } catch (e) { toast(errOf(e, "Couldn't save the offer")); } finally { setBusy(false); }
  }
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet stack" role="dialog" aria-label="Retake offer">
        <div className="handle" />
        <p className="overline">Retake offer</p>
        <h2>{a.candidate.name} · {a.categoryName}</h2>
        <p className="muted small">Online {a.onlineScore ?? "–"}{a.onlineScore !== null ? "%" : ""} · Practical {a.practicalScore ?? "–"}{a.practicalScore !== null ? "%" : ""}{a.assessorNotes ? ` · "${a.assessorNotes}"` : ""}</p>
        <div className="seg" role="group" aria-label="Offer">
          <button type="button" aria-pressed={kind === "free"} onClick={() => setKind("free")}>Free retake</button>
          <button type="button" aria-pressed={kind === "discount"} onClick={() => setKind("discount")}>Discount</button>
        </div>
        {kind === "discount" && (
          <label className="stack">
            <span className="small">Discount: <b>{pct}%</b></span>
            <input type="range" min={5} max={95} step={5} value={pct} onChange={(e) => setPct(Number(e.target.value))} aria-label="Discount percent" />
          </label>
        )}
        <div className="sum"><span>Candidate pays</span><span className="mono">{price ? naira(price) : "Free"} <s className="muted">{naira(full)}</s></span></div>
        <div className="sum"><span>Hourpay pays (centre's share stays whole)</span><span className="mono">{naira(full - price)}</span></div>
        <label className="row"><input type="checkbox" checked={openNow} onChange={(e) => setOpenNow(e.target.checked)} /> <span className="small">Let them retake now, without waiting out the 7-day wait</span></label>
        <label className="stack">
          <span className="small">Recommend a course (optional)</span>
          <select className="input" value={programId} onChange={(e) => setProgramId(e.target.value)}>
            <option value="">No course</option>
            {courses.map((p) => <option key={p.id} value={p.id}>{p.title} · {p.business.name} · {p.priceKobo ? naira(p.priceKobo) : "Free"}</option>)}
          </select>
          {courses.length === 0 && <span className="small muted">No running courses for {a.categoryName} yet.</span>}
        </label>
        <label className="stack">
          <span className="small">Note to the candidate (they see it)</span>
          <textarea className="input" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Close to a pass. Take the wall prep course, then try again on us." />
        </label>
        <label className="row"><span className="small">Offer lasts</span>
          <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Offer lasts">
            {[14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} days</option>)}
          </select>
        </label>
        <button className="btn primary block lg" disabled={busy || note.trim().length < 10} onClick={() => send()}>{busy ? "Sending…" : cur ? "Update offer" : "Send offer"}</button>
        {cur && !cur.used && <button className="btn ghost block danger-text" disabled={busy} onClick={() => send(true)}>Withdraw offer</button>}
        <p className="muted small">Logged with your name. The candidate is notified.</p>
      </div>
    </div>
  );
}

/** Revoking for cause: how long before re-assessment, where not, and whether Hourpay pays for the retake. */
type RevokeOpts = { waitDays: number; excludeCentre: boolean; freeRetake: boolean; blameCentre: boolean };
function RevokeOptions({ o, set, centre }: { o: RevokeOpts; set: (o: RevokeOpts) => void; centre?: string | null }) {
  return (
    <div className="stack">
      <label className="row"><span className="small">Can be re-assessed</span>
        <select className="input" aria-label="Wait before re-assessment" value={o.waitDays} onChange={(e) => set({ ...o, waitDays: Number(e.target.value) })}>
          {[[0, "straight away"], [7, "after 7 days"], [30, "after 30 days"], [90, "after 90 days"], [180, "after 6 months"]].map(([d, l]) => <option key={d} value={d}>{l}</option>)}
        </select>
      </label>
      {centre && (
        <>
          <label className="row"><input type="checkbox" checked={o.blameCentre} onChange={(e) => set({ ...o, blameCentre: e.target.checked, excludeCentre: e.target.checked || o.excludeCentre })} />
            <span className="small"><b>The centre got it wrong</b> (false accreditation): void {centre}'s result too. It loses its share, or repays it if already paid.</span></label>
          <label className="row"><input type="checkbox" checked={o.excludeCentre || o.blameCentre} disabled={o.blameCentre} onChange={(e) => set({ ...o, excludeCentre: e.target.checked })} />
            <span className="small">The retake must be at a different centre</span></label>
        </>
      )}
      <label className="row"><input type="checkbox" checked={o.freeRetake} onChange={(e) => set({ ...o, freeRetake: e.target.checked })} />
        <span className="small">Free retake, paid by Hourpay{o.blameCentre ? " (fair when the centre was at fault)" : ""}</span></label>
    </div>
  );
}
const REVOKE_DEFAULT: RevokeOpts = { waitDays: 30, excludeCentre: false, freeRetake: false, blameCentre: false };

/** Vetted workers hirers keep complaining about, or put in doubt by a centre re-check: keep the badge or take it back. */
function VettingReviews({ onDecided }: { onDecided: () => void }) {
  const { toast } = useApp();
  const [list, setList] = useState<any[] | null>(null);
  const [pick, setPick] = useState<{ r: any; decision: "keep" | "revoke" | "pause" } | null>(null);
  const [see, setSee] = useState<string | null>(null); // assessment whose answers and evidence are open
  const [note, setNote] = useState("");
  const [opts, setOpts] = useState<RevokeOpts>(REVOKE_DEFAULT);
  const [busy, setBusy] = useState(false);
  const load = () => api<any[]>("GET", "/v1/admin/vetting/reviews").then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, []);
  async function decide() {
    setBusy(true);
    try {
      if (pick!.decision === "pause") {
        await api("POST", `/v1/admin/vetting/reviews/${pick!.r.id}/pause`, { note });
        toast("Badge paused; the worker was told");
        setPick(null); setNote(""); load(); onDecided();
        return;
      }
      const r = await api<any>("POST", `/v1/admin/vetting/reviews/${pick!.r.id}`, { decision: pick!.decision, note, ...(pick!.decision === "revoke" ? opts : {}) });
      toast(r.status === "kept" ? "Badge kept" : `Badge removed${r.centreResultVoided ? `, centre result voided${r.clawedBackKobo ? ` and ${naira(r.clawedBackKobo)} taken back` : ""}` : ""}`);
      setPick(null); setNote(""); setOpts(REVOKE_DEFAULT); load(); onDecided();
    } catch (e) { toast(errOf(e, "Couldn't save")); } finally { setBusy(false); }
  }
  if (!list?.length) return null;
  return (
    <div className="card stack">
      {see && <AssessmentSheet id={see} onClose={() => setSee(null)} />}
      <h3>Badges to review <span className="muted small">({list.length})</span></h3>
      <p className="muted small">Vetted workers with 2 or more upheld disputes, no-shows or 1-2 star ratings in that skill since they were vetted, and workers put in doubt by a centre re-check.</p>
      <ul className="ledger">
        {list.map((r) => (
          <li key={r.id} className="stack" style={{ alignItems: "stretch" }}>
            <div className="row-between">
              <div className="review-who">
                <span><UserLink id={r.worker.id} name={r.worker.name} /> <span className="small muted mono">{r.worker.phone}</span></span>
                <span className="small muted">{r.categoryName} · {r.vettedVia ? `vetted at ${r.vettedVia.centre} by ${r.vettedVia.assessor ?? "?"} (practical ${r.vettedVia.practicalScore ?? "–"}%)` : "badge granted by staff"} · {r.source === "complaints" ? "from complaints" : "centre re-check"}</span>
              </div>
              <span className="row">
                {r.vettedVia?.assessmentId && <button className="btn ghost sm" onClick={() => setSee(r.vettedVia.assessmentId)}>Answers & evidence</button>}
                {r.paused ? <span className="stamp pending">Paused</span> : r.stillVetted && <button className="btn ghost sm" onClick={() => setPick({ r, decision: "pause" })}>Pause badge</button>}
                <button className="btn secondary sm" onClick={() => setPick({ r, decision: "keep" })}>Keep</button>
                <button className="btn ghost sm danger-text" onClick={() => { setOpts({ ...REVOKE_DEFAULT, blameCentre: r.source === "centre_recheck" && !!r.vettedVia }); setPick({ r, decision: "revoke" }); }}>Revoke</button>
              </span>
            </div>
            <span className="small">{r.reason}</span>
            {(r.evidence.problems.length > 0 || r.evidence.ratings.length > 0) && (
              <ul className="small evidence-list">
                {r.evidence.problems.map((p: any) => <li key={p.shiftId}><b>{p.what}</b> · {p.job} for {p.hirer} · {new Date(p.at).toLocaleDateString("en-NG")}{p.note ? ` · "${p.note}"` : ""}</li>)}
                {r.evidence.ratings.map((x: any) => <li key={x.id}><b>{x.rating}★</b> from {x.hirer} · {x.job}{x.comment ? ` · "${x.comment}"` : ""}</li>)}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {pick && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setPick(null)}>
          <div className="sheet stack" role="dialog" aria-label={{ keep: "Keep badge", revoke: "Revoke badge", pause: "Pause badge" }[pick.decision]}>
            <div className="handle" />
            <h2>{{ keep: "Keep", revoke: "Revoke", pause: "Pause" }[pick.decision]} {pick.r.worker.name}'s {pick.r.categoryName} badge</h2>
            {pick.decision === "pause" && <p className="muted small">While you look into it, hirers stop seeing the badge and the certificate page says "Under review". Keep puts it back as it was; Revoke removes it.</p>}
            {pick.decision === "revoke" && <RevokeOptions o={opts} set={setOpts} centre={pick.r.vettedVia?.centre} />}
            <label className="field"><span>{pick.decision === "keep" ? "Reason (kept in the audit log)" : "Reason (the worker sees it)"}</span>
              <textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={{ keep: "e.g. Called both hirers: the jobs were mis-described", revoke: "e.g. Three hirers found the work far below a vetted painter", pause: "e.g. Two hirers complained; we're calling them this week" }[pick.decision]} /></label>
            <button className={`btn lg ${pick.decision === "revoke" ? "danger" : "primary"}`} disabled={busy || note.trim().length < 10} onClick={decide}>{busy ? "Saving…" : { keep: "Keep badge", revoke: "Revoke badge", pause: "Pause badge" }[pick.decision]}</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function AdminVetting() {
  const { toast } = useApp();
  const cats = useAllSkills();
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [see, setSee] = useState<string | null>(null); // assessment whose answers and evidence are open
  const [list, setList] = useState<any[] | null>(null);
  const [vetted, setVetted] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<any[]>([]);
  const [action, setAction] = useState<{ userId: string; name: string; category: string; categoryName: string; action: "grant" | "revoke"; via?: string } | null>(null);
  const [reason, setReason] = useState("");
  const [revokeOpts, setRevokeOpts] = useState<RevokeOpts>(REVOKE_DEFAULT);
  const [offerFor, setOfferFor] = useState<any | null>(null);
  const qs = (o: Record<string, string>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
  const load = () => {
    api("GET", `/v1/admin/assessments?${qs({ status, category })}`).then(setList);
    api("GET", `/v1/admin/vetted?${qs({ category })}`).then(setVetted);
  };
  useEffect(() => { load(); }, [category, status]);
  useEffect(() => {
    if (search.trim().length < 2) return setFound([]);
    const t = setTimeout(() => api("GET", `/v1/admin/workers?${qs({ q: search.trim(), category })}`).then(setFound), 250);
    return () => clearTimeout(t);
  }, [search, category]);

  async function confirm() {
    try {
      await api("POST", "/v1/admin/vetted", { userId: action!.userId, category: action!.category, action: action!.action, reason, ...(action!.action === "revoke" ? { waitDays: revokeOpts.waitDays, excludeCentre: revokeOpts.excludeCentre, freeRetake: revokeOpts.freeRetake } : {}) });
      setRevokeOpts(REVOKE_DEFAULT);
      toast(action!.action === "grant" ? `${action!.name} is now Vetted in ${action!.categoryName}` : `Vetted badge removed from ${action!.name}`);
      setAction(null);
      setReason("");
      setSearch("");
      load();
    } catch (e) { toast(errOf(e, "Couldn't update")); }
  }

  return (
    <AdminPage title="Vetting" sub="Skill assessments, Vetted badges, and staff grants or removals.">
      {see && <AssessmentSheet id={see} onClose={() => setSee(null)} />}
      <VettingReviews onDecided={load} />
      {offerFor && <RetakeOfferSheet a={offerFor} onClose={() => setOfferFor(null)} onDone={() => { setOfferFor(null); load(); }} />}
      <div className="grid2">
        <SkillPicker options={cats} value={category} onChange={setCategory} allLabel="All skills" />
        <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {Object.entries(ASSESS_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>

      <div className="card stack">
        <h3>Grant or remove a Vetted badge</h3>
        <p className="muted small">For a recognised certificate checked by staff, or after a complaint. Every change needs a reason and is logged.</p>
        <input className="input" placeholder="Search worker by name or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
        <ul className="ledger">
          {found.map((w) => (
            <li key={w.userId + w.category}>
              <div><UserLink id={w.userId} name={w.name} /><span className="small muted">{w.categoryName} · <span className="mono">{w.phone}</span></span></div>
              {w.vetted
                ? <button className="btn ghost sm danger-text" onClick={() => setAction({ ...w, action: "revoke" })}>Remove badge</button>
                : <button className="btn secondary sm" onClick={() => setAction({ ...w, action: "grant" })}>Grant badge</button>}
            </li>
          ))}
        </ul>
      </div>

      <div className="card stack">
        <h3>Currently vetted <span className="muted small">({vetted.length})</span></h3>
        <ul className="ledger">
          {vetted.map((v) => (
            <li key={v.userId + v.category}>
              <div><span><UserLink id={v.userId} name={v.name} /> <span className="stamp vetted">Vetted</span></span><span className="small muted">{v.categoryName} · until {new Date(v.vettedUntil).toLocaleDateString("en-NG")} · {v.via === "staff" ? "granted by staff" : "by assessment"}{v.certificate && <> · <Link className="mono" to={`/v/${v.certificate}`}>{v.certificate}</Link></>}</span></div>
              <button className="linklike small danger-text" onClick={() => setAction({ userId: v.userId, name: v.name, category: v.category, categoryName: v.categoryName, action: "revoke", via: v.via })}>Remove</button>
            </li>
          ))}
        </ul>
      </div>

      <div className="card stack">
        <h3>Assessments</h3>
        {list?.length === 0 && <p className="muted small">None match.</p>}
        <ul className="ledger">
          {list?.map((a) => (
            <li key={a.id}>
              <div>
                <UserLink {...a.candidate} /> <span className="small muted mono">{a.candidate.phone}</span>
                <span className="small muted">{a.categoryName} · {MODE[a.mode as keyof typeof MODE]} · {naira(a.feeKobo, { country: a.country })}{a.centre ? ` · ${a.centre}` : ""} · {when(a.createdAt)}</span>
                {(a.onlineScore !== null || a.practicalScore !== null) && <span className="small">Online {a.onlineScore !== null ? `${a.onlineScore}%` : "–"} · Practical {a.practicalScore !== null ? `${a.practicalScore}%` : "–"}</span>}
                {a.assessorNotes && <span className="small muted">"{a.assessorNotes}"</span>}
                {(a.onlineScore !== null || a.practicalScore !== null) && <span><button className="btn ghost sm" onClick={() => setSee(a.id)}>Answers & evidence</button></span>}
                {a.retakeOffer && (
                  <span className="small">
                    <span className="stamp approved">{a.retakeOffer.discountPct === 100 ? "Free retake" : `${a.retakeOffer.discountPct}% off retake`}</span>
                    {a.retakeOffer.openNow ? " · opened early" : ""}{a.retakeOffer.program ? ` · course: ${a.retakeOffer.program}` : ""}{a.retakeOffer.used ? " · used" : a.retakeOffer.until ? ` · until ${new Date(a.retakeOffer.until).toLocaleDateString("en-NG")}` : ""}
                  </span>
                )}
                {a.subsidyKobo > 0 && <span className="small muted">Hourpay paid {naira(a.subsidyKobo, { country: a.country })} of this attempt (retake offer)</span>}
              </div>
              <span className="row">
                {a.centre && (a.status === "passed" || a.status === "failed") && !a.auditStatus && !a.centrePaid && (
                  <button className="btn ghost sm" onClick={async () => {
                    const note = window.prompt("Why audit this practical? (kept in the audit log)");
                    if (!note || note.trim().length < 5) return;
                    try { await api("POST", `/v1/admin/assessments/${a.id}/flag`, { note }); toast("Added to the audit queue in Centres & audits"); load(); }
                    catch (e) { toast(errOf(e, "Couldn't flag")); }
                  }}>Flag for audit</button>
                )}
                {a.canOffer && <button className="btn ghost sm" onClick={() => setOfferFor(a)}>{a.retakeOffer ? "Change offer" : "Retake offer"}</button>}
                {a.auditStatus && <span className="small muted">Audit: {a.auditStatus}</span>}
                <span className={`stamp ${a.status === "passed" ? "approved" : /failed/.test(a.status) ? "danger" : "pending"}`}>{ASSESS_STATUS[a.status] ?? a.status}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      {action && (
        <div className="scrim" onClick={(e) => e.target === e.currentTarget && setAction(null)}>
          <div className="sheet stack" role="dialog" aria-label="Confirm vetting change">
            <div className="handle" />
            <h2>{action.action === "grant" ? "Grant Vetted badge" : "Remove Vetted badge"}</h2>
            <p>{action.name} · {action.categoryName}</p>
            {action.action === "revoke" && <RevokeOptions o={{ ...revokeOpts, blameCentre: false }} set={(o) => setRevokeOpts({ ...o, blameCentre: false })} centre={action.via === "assessment" ? "the centre" : null} />}
            {action.action === "revoke" && action.via === "assessment" && <p className="muted small">If the centre was at fault, void its result from the badge review queue or <Link to="/admin/centres">Centres & audits</Link> instead, so it loses its share.</p>}
            <label className="field"><span>Reason ({action.action === "revoke" ? "the worker sees it" : "kept in the audit log"})</span><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={action.action === "grant" ? "e.g. COREN certificate no. … verified by phone with the issuer" : "e.g. Two upheld complaints about unsafe wiring"} /></label>
            <button className={`btn lg ${action.action === "grant" ? "primary" : "danger"}`} disabled={reason.trim().length < 10} onClick={confirm}>{action.action === "grant" ? "Grant for 24 months" : "Remove badge"}</button>
          </div>
        </div>
      )}
    </AdminPage>
  );
}

const PROGRAM_MODE: Record<string, string> = { in_person: "In person", online: "Online", hybrid: "Hybrid" };
const ENROL_LABEL: Record<string, string> = { enrolled: "Learning", completed: "Completed", cancelled: "Cancelled (refunded)", refunded: "Refunded by Hourpay" };

interface TrainingSummary { courses: number; live: number; learning: number; completed: number; heldKobo: number; commissionKobo: number; overdue: number; issues: number; commissionPct: number; overdueGraceDays: number }
interface AdminProgram {
  id: string; country: string; title: string; description: string; mode: string; durationWeeks: number; priceKobo: number; seats: number | null; categoryName: string; createdAt: string;
  active: boolean; adminPaused: boolean; adminNote: string | null; live: boolean;
  business: { id: string; name: string; status: string; place: string; owner: { id: string; name: string | null; phone: string } };
  learning: number; completed: number; refunded: number; heldKobo: number; overdue: number; issues: number;
}
interface AdminEnrolment {
  id: string; status: string; priceKobo: number; createdAt: string; completedAt: string | null; endsAt: string | null; overdue: boolean;
  learner: { id: string; name: string | null; phone: string }; issue: string | null; issueAt: string | null; resolution: string | null; resolvedBy: string | null;
}

/**
 * Training: every course from approved businesses, the learner fees held for them, and anything stuck. A learner's fee
 * stays in escrow until the provider marks them complete; staff settle the ones that never get marked (overdue) or
 * where the learner reported a problem: refund the learner, or pay the provider. Staff can also pause a course.
 */
export function AdminTraining() {
  const { toast } = useApp();
  const { refresh } = useAdminCounts();
  const [params, setParams] = useSearchParams();
  const filter = params.get("filter") ?? "all";
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ summary: TrainingSummary; programs: AdminProgram[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [pause, setPause] = useState<AdminProgram | null>(null);
  const load = () => {
    const s = new URLSearchParams(Object.entries({ filter, q: q.trim().length >= 2 ? q.trim() : "" }).filter(([, v]) => v));
    return api<{ summary: TrainingSummary; programs: AdminProgram[] }>("GET", `/v1/admin/training?${s}`).then(setData);
  };
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [filter, q]);
  useEffect(() => { if (filter === "attention" && data?.programs.length === 1) setOpen(data.programs[0].id); }, [data, filter]);
  const s = data?.summary;

  return (
    <AdminPage title="Training" sub={`Courses from approved businesses. Learners' fees are held until the provider marks them complete; Hourpay keeps ${s?.commissionPct ?? 15}%. Settle anything stuck, and pause courses that mislead learners.`}>
      {s && (
        <div className="stat-row stat-row-6">
          <div><b className="mono">{s.live}<small className="muted">/{s.courses}</small></b><span>courses live</span></div>
          <div><b className="mono">{s.learning}</b><span>learning now</span></div>
          <div><b className="mono">{s.completed}</b><span>completed</span></div>
          <div><b className="mono">{naira(s.heldKobo)}</b><span>fees held</span></div>
          <div><b className="mono">{naira(s.commissionKobo)}</b><span>commission earned</span></div>
          <div className={s.issues + s.overdue ? "hot" : ""}><b className="mono">{s.issues + s.overdue}</b><span>need attention</span></div>
        </div>
      )}
      <div className="row wrap">
        <input className="input grow" type="search" placeholder="Search course, business or skill" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search courses" />
        <div className="seg nocap" role="group" aria-label="Show">
          {[["all", "All"], ["attention", "Needs attention"], ["live", "Live"], ["paused", "Paused"]].map(([v, l]) => (
            <button key={v} aria-pressed={filter === v} onClick={() => setParams(v === "all" ? {} : { filter: v })}>{l}</button>
          ))}
        </div>
      </div>
      {!data ? <Loading as="list" /> : data.programs.length === 0 ? (
        <div className="empty"><h3>{filter === "attention" ? "Nothing stuck" : "No courses"}</h3><p className="muted small">{filter === "attention" ? "No learner has reported a problem and no course is overdue." : "Approved training businesses list courses from their Business console."}</p></div>
      ) : data.programs.map((p) => (
        <div key={p.id} className={`card stack ${p.issues ? "alert-card" : ""}`}>
          <div className="row-between">
            <div>
              <b>{p.title}</b>
              <div className="small muted">{p.categoryName} · {PROGRAM_MODE[p.mode] ?? p.mode} · {p.durationWeeks} wk{p.durationWeeks === 1 ? "" : "s"} · {p.priceKobo ? naira(p.priceKobo, { country: p.country }) : "Free"}{p.seats ? ` · ${p.seats} seats` : ""}</div>
            </div>
            <span className={`stamp ${p.live ? "approved" : "danger"}`}>{p.adminPaused ? "Paused by Hourpay" : !p.active ? "Paused by provider" : p.business.status !== "approved" ? `Business ${p.business.status}` : "Live"}</span>
          </div>
          <div className="small">
            <Link to={`/admin/businesses`}>{p.business.name}</Link> · {p.business.place} · owner <UserLink id={p.business.owner.id} name={p.business.owner.name} phone={p.business.owner.phone} />
          </div>
          <div className="small">
            {p.learning} learning · {p.completed} completed · {p.refunded} refunded · <span className="mono">{naira(p.heldKobo, { country: p.country })}</span> held
            {p.issues > 0 && <> · <b className="danger-text">{p.issues} problem{p.issues === 1 ? "" : "s"} reported</b></>}
            {p.overdue > 0 && <> · <b className="danger-text">{p.overdue} overdue</b></>}
          </div>
          {p.adminPaused && p.adminNote && <p className="small muted">Paused: {p.adminNote}</p>}
          <div className="row wrap">
            <button className="btn secondary sm" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? "Hide learners" : `Learners (${p.learning + p.completed + p.refunded})`}</button>
            <button className={`btn sm ${p.adminPaused ? "primary" : "ghost danger-text"}`} onClick={() => setPause(p)}>{p.adminPaused ? "Resume course" : "Pause course"}</button>
          </div>
          {open === p.id && <CourseLearners p={p} onChange={() => { load(); refresh(); }} />}
        </div>
      ))}
      {pause && (
        <ReasonSheet title={pause.adminPaused ? `Resume "${pause.title}"?` : `Pause "${pause.title}"?`} danger={!pause.adminPaused} cta={pause.adminPaused ? "Resume course" : "Pause course"}
          placeholder={pause.adminPaused ? "e.g. Provider showed the new class schedule" : "e.g. Learners say the class never runs / misleading certificate claim"}
          body={<p className="small">{pause.adminPaused
            ? "Learners can find and enrol in it again. The provider gets an SMS."
            : "New learners can't find or enrol in it, and the provider can't switch it back on. Learners already enrolled keep their place and their fee stays held. The provider gets an SMS with your reason."}</p>}
          onClose={() => setPause(null)}
          onConfirm={async (reason) => { await api("POST", `/v1/admin/training/${pause.id}`, { action: pause.adminPaused ? "resume" : "pause", reason }); toast(pause.adminPaused ? "Course resumed" : "Course paused"); load(); }} />
      )}
    </AdminPage>
  );
}

function CourseLearners({ p, onChange }: { p: AdminProgram; onChange: () => void }) {
  const { toast } = useApp();
  const naira = moneyIn(p.country);
  const fees = useFees();
  const [list, setList] = useState<AdminEnrolment[] | null>(null);
  const [act, setAct] = useState<null | { e: AdminEnrolment; action: "refund" | "complete" }>(null);
  const load = () => api<AdminEnrolment[]>("GET", `/v1/admin/training/${p.id}/enrollments`).then(setList);
  useEffect(() => { load(); }, [p.id]);
  const providerGets = (k: number) => k - Math.round((k * fees.trainingCommissionPct) / 100);
  if (!list) return <Loading as="lines" />;
  if (!list.length) return <p className="muted small">Nobody has enrolled yet.</p>;
  return (
    <>
      <ul className="ledger">
        {list.map((e) => (
          <li key={e.id} className={e.status === "enrolled" ? "" : "retired"}>
            <div>
              <span><UserLink {...e.learner} /> · <span className="mono">{e.priceKobo ? naira(e.priceKobo) : "Free"}</span> · enrolled {when(e.createdAt)}</span>
              {e.status === "enrolled" && e.endsAt && <span className={`small ${e.overdue ? "danger-text" : "muted"}`}>{e.overdue ? "Overdue: should have ended" : "Should end"} {new Date(e.endsAt).toLocaleDateString("en-NG", { day: "numeric", month: "short" })}{e.overdue ? ", provider hasn't marked it complete" : ""}</span>}
              {e.issue && e.status === "enrolled" && <span className="quote small">Learner: "{e.issue}"{e.issueAt ? ` · ${when(e.issueAt)}` : ""}</span>}
              {e.resolution && <span className="small muted">{ENROL_LABEL[e.status]} by {e.resolvedBy ?? "staff"}: {e.resolution}</span>}
            </div>
            {e.status === "enrolled" ? (
              <div className="row wrap right-align">
                <button className="btn ghost sm" onClick={() => setAct({ e, action: "refund" })}>Refund learner</button>
                <button className="btn secondary sm" onClick={() => setAct({ e, action: "complete" })}>Pay provider</button>
              </div>
            ) : <span className={`stamp ${e.status === "completed" ? "approved" : "danger"}`}>{ENROL_LABEL[e.status] ?? e.status}</span>}
          </li>
        ))}
      </ul>
      {act && (
        <ReasonSheet title={act.action === "refund" ? "Refund this learner?" : "Mark complete and pay the provider?"} danger={act.action === "refund"} cta={act.action === "refund" ? `Refund ${naira(act.e.priceKobo)}` : "Pay provider"}
          placeholder={act.action === "refund" ? "e.g. Centre confirmed the class was cancelled" : "e.g. Learner confirmed by phone that they finished"}
          body={<p className="small">{act.action === "refund"
            ? <>The full <b className="mono">{naira(act.e.priceKobo)}</b> goes back to the learner's wallet and the provider is paid nothing. Use it when the course didn't happen or wasn't as described. Call both sides first.</>
            : <>The provider gets <b className="mono">{naira(providerGets(act.e.priceKobo))}</b> (Hourpay keeps {pctText(fees.trainingCommissionPct)}) and the learner's course shows as completed. Use it when the learner finished but the provider didn't mark it.</>} Both get an SMS. This can't be undone.</p>}
          onClose={() => setAct(null)}
          onConfirm={async (reason) => {
            const r = await api<{ refundedKobo?: number; paidKobo?: number }>("POST", `/v1/admin/enrollments/${act.e.id}`, { action: act.action, reason });
            toast(act.action === "refund" ? `${naira(r.refundedKobo ?? 0)} refunded to the learner` : `${naira(r.paidKobo ?? 0)} paid to the provider`);
            load(); onChange();
          }} />
      )}
    </>
  );
}
