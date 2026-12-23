import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router-dom";
import { Loading } from "../Loading";
import { api, ApiError, moneyIn, when } from "../api";
import { useApp } from "../App";
import { AdminPage } from "./AdminOps";

// Deals are Hourpay's own business, kept in naira.
const naira = moneyIn("NG");

/**
 * Admin → CRM (docs/21-crm.md): leads and partners, the employer and partnership pipelines, calls and tasks,
 * campaigns, cadences and automations across email, SMS, WhatsApp and phone, with copy from the Hourpay social kit.
 */

const errOf = (e: unknown, d: string) => (e as ApiError).problem?.title ?? d;
const ago = (iso?: string | null) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (Math.abs(m) < 60) return m >= 0 ? `${m} min ago` : `in ${-m} min`;
  const h = Math.round(m / 60);
  if (Math.abs(h) < 48) return h >= 0 ? `${h} h ago` : `in ${-h} h`;
  const d = Math.round(h / 24);
  return d >= 0 ? `${d} days ago` : `in ${-d} days`;
};
const pct = (x: number | null | undefined) => (x === null || x === undefined ? "–" : `${Math.round(x * 100)}%`);

export const AUDIENCE: Record<string, string> = {
  employer: "Employer", government: "Government", ngo: "Non-profit", university: "University", training: "Training provider",
  community: "Community leader", campus: "Campus / creator", media: "Media", worker: "Worker", hirer: "Hirer",
};
const LIFE: Record<string, string> = { lead: "Lead", contacted: "Contacted", qualified: "Qualified", customer: "Customer", partner: "Partner", lost: "Lost" };
const CH: Record<string, string> = { email: "Email", sms: "SMS", whatsapp: "WhatsApp", call: "Call", linkedin: "LinkedIn", task: "Task", app: "App" };
const OUTCOMES: [string, string][] = [["connected", "Spoke to them"], ["no_answer", "No answer"], ["voicemail", "Left voicemail"], ["busy", "Busy"], ["callback", "Call back later"], ["wrong_number", "Wrong number"], ["not_interested", "Not interested"]];
const KIND_ICON: Record<string, string> = { note: "✎", call: "☎", email: "✉", sms: "✆", whatsapp: "◉", meeting: "◷", task: "☐", stage: "→", system: "·", form: "⇲", linkedin: "in" };

interface Contact {
  id: string; name: string; title: string | null; email: string | null; phone: string | null; orgId: string | null; orgName: string | null; audience: string; lifecycle: string;
  source: string; sourceDetail: string | null; score: number; grade: "hot" | "warm" | "cold"; ownerId: string | null; ownerName: string | null; state: string | null; city: string | null;
  tags: string[]; notes: string | null; userId: string | null; doNotContact: boolean;
  consent: { email: boolean; sms: boolean; whatsapp: boolean; calls: boolean; basis: string | null; at: string | null };
  firstContactedAt: string | null; lastContactedAt: string | null; lastActivityAt: string | null; repliedAt: string | null; createdAt: string;
}
interface Activity { id: string; contactId: string | null; contactName: string | null; dealId: string | null; kind: string; direction: string | null; subject: string | null; body: string | null; outcome: string | null; status: string; dueAt: string | null; doneAt: string | null; ownerName: string | null; templateId: string | null; automated: boolean; createdAt: string; phone: string | null }
interface Template { id: string; key: string | null; channel: string; audience: string; name: string; subject: string | null; body: string; source: string; status: string; flags: string[] }
interface Deal { id: string; pipeline: string; stage: string; title: string; orgName: string | null; contactId: string | null; contactName: string | null; valueKobo: number; expectedClose: string | null; ownerName: string | null; stageChangedAt: string; rotting: boolean; lostReason: string | null }

const Grade = ({ c }: { c: { score: number; grade: string } }) => (
  <span className={`chip ${c.grade === "hot" ? "hot" : c.grade === "warm" ? "warn" : ""}`} title="Lead score: fit + engagement">{c.grade === "hot" ? "🔥 " : ""}{c.score}</span>
);

function CrmShell({ title, sub, actions, children }: { title: string; sub?: string; actions?: ReactNode; children: ReactNode }) {
  const tabs: [string, string][] = [["/admin/crm", "Dashboard"], ["/admin/crm/contacts", "Contacts"], ["/admin/crm/pipeline", "Pipeline"], ["/admin/crm/tasks", "Tasks & calls"],
    ["/admin/crm/campaigns", "Campaigns"], ["/admin/crm/sequences", "Sequences"], ["/admin/crm/automations", "Automations"], ["/admin/crm/templates", "Templates"], ["/admin/crm/settings", "Settings"]];
  return (
    <AdminPage title={title} sub={sub} actions={actions}>
      <nav className="tabs-scroll" aria-label="CRM sections">
        {tabs.map(([to, l]) => <NavLink key={to} to={to} end={to === "/admin/crm"} className={({ isActive }) => (isActive ? "on" : "")}>{l}</NavLink>)}
      </nav>
      {children}
    </AdminPage>
  );
}

// =================================================================================================== Dashboard
export function CrmDashboard() {
  const [d, setD] = useState<any>(null);
  const [sender, setSender] = useState<string | null>(null);
  useEffect(() => { api("GET", "/v1/admin/crm/dashboard").then(setD); api("GET", "/v1/admin/crm/settings").then((s) => setSender(s.sender.senderName ?? "")); }, []);
  if (!d) return <CrmShell title="CRM"><Loading as="stats" /></CrmShell>;
  const m = d.messages30d;
  const funnel = ["lead", "contacted", "qualified", "customer", "partner"];
  const maxF = Math.max(1, ...funnel.map((k) => d.lifecycle[k] ?? 0));
  return (
    <CrmShell title="CRM" sub="Employers and partners from first contact to hiring regularly. Copy comes from the Hourpay social kit; every message respects consent and opt-outs."
      actions={<Link className="btn primary" to="/admin/crm/contacts?new=1">Add contact</Link>}>
      {sender !== null && (!sender || /hourpay team/i.test(sender)) && <p className="banner info small">Messages and call scripts are signed by each contact’s owner (their name on Hourpay). To sign everything as one person instead, <Link to="/admin/crm/settings">set a sender name</Link>.</p>}
      <div className="tile-grid">
        {d.pipelines.map((p: any) => (
          <div key={p.key} className="tile card"><span className="mono tile-v sm">{naira(p.weightedKobo)}</span><span className="small muted">{p.key === "employers" ? "Employers" : "Partnerships"}: weighted forecast · {p.openDeals} open ({naira(p.openValueKobo)})</span></div>
        ))}
        <Link to="/admin/crm/tasks" className="tile card"><span className={`mono tile-v sm ${d.tasks.overdue ? "danger-text" : ""}`}>{d.tasks.overdue}</span><span className="small muted">Overdue tasks · {d.tasks.today} due today</span></Link>
        <div className="tile card"><span className="mono tile-v sm">{d.medianFirstResponseMin === null ? "–" : d.medianFirstResponseMin < 120 ? `${d.medianFirstResponseMin} min` : `${Math.round(d.medianFirstResponseMin / 60)} h`}</span><span className="small muted">Median time to first contact (90 days)</span></div>
        <div className="tile card"><span className="mono tile-v sm">{pct(d.winRate90d)}</span><span className="small muted">Win rate · {d.won90d} won, {d.lost90d} lost (90 days)</span></div>
        <div className="tile card"><span className="mono tile-v sm">{m.sent}</span><span className="small muted">Sent (30 days) · {pct(m.sent ? m.opened / m.sent : null)} opened · {pct(m.sent ? m.replied / m.sent : null)} replied</span></div>
      </div>
      <div className="crm-two">
        <section className="card stack-sm">
          <h2 className="h3">Lifecycle</h2>
          {funnel.map((k) => (
            <div key={k} className="crm-bar"><span className="small">{LIFE[k]}</span><span className="crm-bar-track"><span style={{ width: `${((d.lifecycle[k] ?? 0) / maxF) * 100}%` }} /></span><span className="mono small">{d.lifecycle[k] ?? 0}</span></div>
          ))}
          <p className="small muted">Lost: {d.lifecycle.lost ?? 0}. New in 30 days by source: {d.sources30d.map((s: any) => `${s.source.replace("_", " ")} ${s.n}`).join(" · ") || "none yet"}.</p>
        </section>
        <section className="card stack-sm">
          <h2 className="h3">Hottest open leads</h2>
          {d.hot.length === 0 ? <p className="muted small">No open leads yet. Add contacts, import a list, or share the partner form on the landing page.</p> : (
            <ul className="crm-list">
              {d.hot.map((c: Contact) => (
                <li key={c.id}><Link to={`/admin/crm/contacts/${c.id}`} className="strong">{c.name}</Link><span className="small muted">{c.orgName ?? AUDIENCE[c.audience]} · {LIFE[c.lifecycle]}</span><Grade c={c} /></li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {d.pipelines.map((p: any) => (
        <section key={p.key} className="card stack-sm">
          <div className="row between"><h2 className="h3">{p.key === "employers" ? "Employer pipeline" : "Partnership pipeline"}</h2><Link to={`/admin/crm/pipeline?p=${p.key}`} className="small">Open board →</Link></div>
          <div className="crm-stagebar">
            {p.stages.map((s: any) => (
              <div key={s.key} className={`crm-stage-pill ${s.outcome ?? ""}`}><b className="mono">{s.deals}</b><span className="small">{s.name}</span><span className="small muted">{naira(s.valueKobo)} · {s.probability}%</span></div>
            ))}
          </div>
        </section>
      ))}
      {!d.aiEnabled && <p className="banner info small">Claude is off (no ANTHROPIC_API_KEY), so "Generate" in Templates is disabled. Kit templates, sequences and automations all work without it.</p>}
    </CrmShell>
  );
}

// =================================================================================================== Contacts
function ContactForm({ onDone, initial }: { onDone: (c?: Contact) => void; initial?: Partial<Contact> }) {
  const { toast } = useApp();
  const [f, setF] = useState({ name: initial?.name ?? "", title: initial?.title ?? "", email: initial?.email ?? "", phone: initial?.phone ?? "", orgName: initial?.orgName ?? "",
    audience: initial?.audience ?? "employer", state: initial?.state ?? "", city: initial?.city ?? "", notes: initial?.notes ?? "",
    consentWhatsapp: initial?.consent?.whatsapp ?? false, consentSms: initial?.consent?.sms ?? false, consentCalls: initial?.consent?.calls ?? true });
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  async function save() {
    setBusy(true);
    try {
      const body = { ...f, title: f.title || null, email: f.email || null, phone: f.phone || null, state: f.state || null, city: f.city || null, notes: f.notes || null,
        orgName: f.orgName || undefined, orgType: f.audience === "employer" ? "company" : ["government", "ngo", "university", "training", "community", "media"].includes(f.audience) ? f.audience : undefined };
      const c = initial?.id ? await api<Contact>("PATCH", `/v1/admin/crm/contacts/${initial.id}`, body) : await api<Contact>("POST", "/v1/admin/crm/contacts", body);
      toast(initial?.id ? "Saved" : "Contact added");
      onDone(c);
    } catch (e) {
      const p = (e as ApiError).problem as any;
      if (p?.code === "duplicate" && p.id) { toast("Already in the CRM: opening them"); onDone({ id: p.id } as Contact); }
      else toast(errOf(e, "Couldn't save"));
    } finally { setBusy(false); }
  }
  return (
    <div className="card stack">
      <div className="crm-form-grid">
        <label className="field"><span>Name</span><input className="input" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="Mrs Adaeze Okafor" /></label>
        <label className="field"><span>Job title</span><input className="input" value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="HR Manager" /></label>
        <label className="field"><span>Organisation</span><input className="input" value={f.orgName} onChange={(e) => set("orgName", e.target.value)} placeholder="Lekki Events Ltd" /></label>
        <label className="field"><span>Type</span><select className="input" value={f.audience} onChange={(e) => set("audience", e.target.value)}>{Object.entries(AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="field"><span>Email</span><input className="input" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} /></label>
        <label className="field"><span>Phone</span><input className="input" inputMode="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} placeholder="0803 123 4567" /></label>
        <label className="field"><span>State</span><input className="input" value={f.state} onChange={(e) => set("state", e.target.value)} /></label>
        <label className="field"><span>City</span><input className="input" value={f.city} onChange={(e) => set("city", e.target.value)} /></label>
      </div>
      <label className="field"><span>Notes</span><textarea className="input" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></label>
      <fieldset className="stack-sm">
        <legend className="small strong">They agreed to hear from us by</legend>
        <div className="chips">
          <label className="check"><input type="checkbox" checked={f.consentWhatsapp} onChange={(e) => set("consentWhatsapp", e.target.checked)} /><span>WhatsApp</span></label>
          <label className="check"><input type="checkbox" checked={f.consentSms} onChange={(e) => set("consentSms", e.target.checked)} /><span>SMS</span></label>
          <label className="check"><input type="checkbox" checked={f.consentCalls} onChange={(e) => set("consentCalls", e.target.checked)} /><span>Phone calls</span></label>
        </div>
        <span className="small muted">Business contacts can get a relevant email with a one-click opt-out. Only tick WhatsApp or SMS if they gave you their number for this.</span>
      </fieldset>
      <div className="row"><button className="btn primary" disabled={busy || f.name.trim().length < 2 || (!f.email && !f.phone)} onClick={save}>{busy ? "Saving…" : initial?.id ? "Save" : "Add contact"}</button>
        <button className="btn ghost" onClick={() => onDone()}>Cancel</button></div>
    </div>
  );
}

/** Minimal CSV parser (quotes, commas, new lines) for pasted or uploaded lists. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { row.push(cur); cur = ""; } else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; } else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

function ImportBox({ onDone, sequences }: { onDone: () => void; sequences: { id: string; name: string }[] }) {
  const { toast } = useApp();
  const [text, setText] = useState("");
  const [audience, setAudience] = useState("employer");
  const [tag, setTag] = useState("");
  const [seq, setSeq] = useState("");
  const [basis, setBasis] = useState("business_contact");
  const [result, setResult] = useState<any>(null);
  const rows = useMemo(() => {
    const r = parseCsv(text);
    if (r.length < 2) return [];
    const h = r[0].map((x) => x.trim().toLowerCase());
    const col = (...names: string[]) => h.findIndex((x) => names.includes(x));
    const ix = { name: col("name", "full name", "contact"), email: col("email", "e-mail"), phone: col("phone", "mobile", "phone number"), org: col("organisation", "organization", "company", "org"), title: col("title", "job title", "position"), state: col("state"), city: col("city") };
    return r.slice(1).map((c) => ({ name: c[ix.name]?.trim(), email: c[ix.email]?.trim() || null, phone: c[ix.phone]?.trim() || null, orgName: c[ix.org]?.trim() || undefined, title: c[ix.title]?.trim() || null, state: c[ix.state]?.trim() || null, city: c[ix.city]?.trim() || null }));
  }, [text]);
  async function run() {
    try {
      const r = await api("POST", "/v1/admin/crm/contacts/import", { rows, audience, tag: tag || undefined, basis, sequenceId: seq || undefined });
      setResult(r); toast(`${r.created} added, ${r.merged} already in the CRM`); onDone();
    } catch (e) { toast(errOf(e, "Import failed")); }
  }
  return (
    <div className="card stack">
      <p className="small">Paste a spreadsheet as CSV, or choose a file. The first row names the columns: <code>name, email, phone, organisation, title, state, city</code>. People already in the CRM are merged, never doubled.</p>
      <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0]?.text().then(setText)} />
      <textarea className="input mono" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={"name,email,phone,organisation,title\nTunde Bello,tunde@ikejamart.ng,,Ikeja Mart,Operations Manager"} />
      <div className="crm-form-grid">
        <label className="field"><span>Type</span><select className="input" value={audience} onChange={(e) => setAudience(e.target.value)}>{Object.entries(AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="field"><span>Tag (e.g. the event)</span><input className="input" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="lagos-trade-fair" /></label>
        <label className="field"><span>Where the list came from</span><select className="input" value={basis} onChange={(e) => setBasis(e.target.value)}>
          <option value="business_contact">Business contacts (email only, with opt-out)</option><option value="form">They signed up (form / sign-up sheet)</option><option value="verbal">They agreed in person</option><option value="import">Other list</option></select></label>
        <label className="field"><span>Start a sequence</span><select className="input" value={seq} onChange={(e) => setSeq(e.target.value)}><option value="">No</option>{sequences.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      </div>
      <div className="row"><button className="btn primary" disabled={!rows.length} onClick={run}>Import {rows.length || ""} {rows.length === 1 ? "row" : "rows"}</button><button className="btn ghost" onClick={onDone}>Close</button></div>
      {result?.errors?.length > 0 && <p className="banner warn small">Skipped: {result.errors.map((e: any) => `row ${e.row} (${e.error})`).join(", ")}</p>}
    </div>
  );
}

export function CrmContacts() {
  const nav = useNavigate();
  const [list, setList] = useState<Contact[] | null>(null);
  const [q, setQ] = useState("");
  const [lifecycle, setLifecycle] = useState("");
  const [audience, setAudience] = useState("");
  const [grade, setGrade] = useState("");
  const [owner, setOwner] = useState("");
  const [mode, setMode] = useState<"" | "new" | "import">(new URLSearchParams(location.search).get("new") ? "new" : "");
  const [picked, setPicked] = useState<string[]>([]);
  const [seqs, setSeqs] = useState<{ id: string; name: string; active: boolean }[]>([]);
  const { toast } = useApp();
  const load = () => {
    const p = new URLSearchParams({ ...(q && { q }), ...(lifecycle && { lifecycle }), ...(audience && { audience }), ...(grade && { grade }), ...(owner && { owner }) });
    api<Contact[]>("GET", `/v1/admin/crm/contacts?${p}`).then(setList);
  };
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [q, lifecycle, audience, grade, owner]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api("GET", "/v1/admin/crm/sequences").then(setSeqs); }, []);
  async function enrol(seqId: string) {
    try { const r = await api("POST", `/v1/admin/crm/sequences/${seqId}/enroll`, { contactIds: picked }); toast(`${r.enrolled} started${r.skipped.length ? `, ${r.skipped.length} skipped (already in it, closed or do not contact)` : ""}`); setPicked([]); }
    catch (e) { toast(errOf(e, "Couldn't start the sequence")); }
  }
  return (
    <CrmShell title="Contacts" actions={<div className="row"><button className="btn secondary" onClick={() => setMode("import")}>Import</button><button className="btn primary" onClick={() => setMode("new")}>Add contact</button></div>}>
      {mode === "new" && <ContactForm onDone={(c) => { setMode(""); if (c?.id) nav(`/admin/crm/contacts/${c.id}`); }} />}
      {mode === "import" && <ImportBox sequences={seqs.filter((s) => s.active)} onDone={() => { setMode(""); load(); }} />}
      <div className="row wrap">
        <input className="input auto" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email, phone, organisation" style={{ minWidth: 260 }} />
        <select className="input auto" value={lifecycle} onChange={(e) => setLifecycle(e.target.value)}><option value="">All stages</option>{Object.entries(LIFE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select className="input auto" value={audience} onChange={(e) => setAudience(e.target.value)}><option value="">All types</option>{Object.entries(AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select className="input auto" value={grade} onChange={(e) => setGrade(e.target.value)}><option value="">Any score</option><option value="hot">Hot (70+)</option><option value="warm">Warm (40–69)</option><option value="cold">Cold</option></select>
        <select className="input auto" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Any owner</option><option value="me">Mine</option><option value="none">Unassigned</option></select>
      </div>
      {picked.length > 0 && (
        <div className="banner info row wrap"><span className="small"><b>{picked.length}</b> selected. Start a sequence:</span>
          {seqs.filter((s) => s.active).map((s) => <button key={s.id} className="btn sm secondary" onClick={() => enrol(s.id)}>{s.name}</button>)}
          <button className="btn sm ghost" onClick={() => setPicked([])}>Clear</button></div>
      )}
      {!list ? <Loading as="list" /> : list.length === 0 ? <p className="muted">No contacts match.</p> : (
        <div className="table-wrap">
          <table className="admin-table">
            <thead><tr><th><input type="checkbox" aria-label="Select all" checked={picked.length === list.length} onChange={(e) => setPicked(e.target.checked ? list.map((c) => c.id) : [])} /></th><th>Name</th><th>Type</th><th>Stage</th><th>Score</th><th>Owner</th><th>Last activity</th></tr></thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td><input type="checkbox" aria-label={`Select ${c.name}`} checked={picked.includes(c.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, c.id] : p.filter((x) => x !== c.id)))} /></td>
                  <td><Link to={`/admin/crm/contacts/${c.id}`} className="strong">{c.name}</Link><div className="small muted">{[c.title, c.orgName].filter(Boolean).join(" · ") || c.email || c.phone}</div>
                    {c.tags.length > 0 && <div className="chips">{c.tags.map((t) => <span key={t} className="chip">{t}</span>)}</div>}</td>
                  <td className="small">{AUDIENCE[c.audience] ?? c.audience}<div className="muted">{c.source.replace("_", " ")}</div></td>
                  <td>{c.doNotContact ? <span className="stamp danger">Do not contact</span> : <span className="chip">{LIFE[c.lifecycle]}</span>}</td>
                  <td><Grade c={c} /></td>
                  <td className="small">{c.ownerName ?? <span className="muted">Unassigned</span>}</td>
                  <td className="small muted">{ago(c.lastActivityAt ?? c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </CrmShell>
  );
}

// =================================================================================================== Contact detail
function Composer({ c, canSend, onSent }: { c: any; canSend: Record<string, string | null>; onSent: () => void }) {
  const { toast } = useApp();
  const [channel, setChannel] = useState<"email" | "whatsapp" | "sms">(canSend.email === null ? "email" : canSend.whatsapp === null ? "whatsapp" : "sms");
  const [tpls, setTpls] = useState<Template[]>([]);
  const [tid, setTid] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Template[]>("GET", `/v1/admin/crm/templates?channel=${channel}`).then((t) => { setTpls(t); setTid(""); setBody(""); setSubject(""); }); }, [channel]);
  async function pick(id: string) {
    setTid(id);
    if (!id) return;
    const r = await api("POST", `/v1/admin/crm/templates/${id}/preview`, { contactId: c.id });
    setSubject(r.subject ?? ""); setBody(r.body); setMissing(r.missing);
  }
  async function send() {
    setBusy(true);
    try {
      const r = await api("POST", `/v1/admin/crm/contacts/${c.id}/send`, { channel, templateId: tid || undefined, subject: subject || undefined, body });
      toast(r.status === "logged" ? "Sent (dev: logged, not delivered: no provider key)" : r.status === "sent" ? "Sent" : "Couldn't deliver");
      setBody(""); setTid(""); onSent();
    } catch (e) { toast(errOf(e, "Not sent")); } finally { setBusy(false); }
  }
  const blocked = canSend[channel];
  const sorted = [...tpls].sort((a, b) => Number(b.audience === c.audience) - Number(a.audience === c.audience));
  return (
    <div className="stack-sm">
      <div className="seg">{(["email", "whatsapp", "sms"] as const).map((ch) => <button key={ch} aria-pressed={channel === ch} onClick={() => setChannel(ch)}>{CH[ch]}</button>)}</div>
      {blocked ? <p className="banner warn small">{blocked}. {blocked.startsWith("No") && blocked.includes("consent") ? "Ask them first (by phone or email), then tick it in Edit." : ""}</p> : (
        <>
          <select className="input" value={tid} onChange={(e) => pick(e.target.value)}>
            <option value="">Choose a template (from the social kit)…</option>
            {sorted.map((t) => <option key={t.id} value={t.id}>{t.audience === c.audience ? "★ " : ""}{t.name}</option>)}
          </select>
          {channel === "email" && <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" />}
          <textarea className="input" rows={channel === "email" ? 9 : 4} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Message" />
          {missing.length > 0 && <p className="banner warn small">Fill in first: {missing.join(", ")} (edit the contact, or type it into the message).</p>}
          {channel === "sms" && <span className="small muted">{body.length}/160 · "Reply STOP to opt out" is added if missing.</span>}
          <button className="btn primary" disabled={busy || body.trim().length < 2 || (channel === "email" && !subject)} onClick={send}>{busy ? "Sending…" : `Send ${CH[channel]}`}</button>
        </>
      )}
    </div>
  );
}

function CallPanel({ c, onLogged }: { c: any; onLogged: () => void }) {
  const { toast } = useApp();
  const [scripts, setScripts] = useState<Template[]>([]);
  const [sid, setSid] = useState("");
  const [script, setScript] = useState("");
  const [notes, setNotes] = useState("");
  useEffect(() => {
    api<Template[]>("GET", "/v1/admin/crm/templates?channel=call").then((t) => {
      setScripts(t);
      const best = t.find((x) => x.audience === c.audience) ?? t.find((x) => (c.audience === "employer" ? x.key === "call_discovery_employer" : x.key === "call_partner")) ?? t[0];
      if (best) choose(best.id);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function choose(id: string) { setSid(id); const r = await api("POST", `/v1/admin/crm/templates/${id}/preview`, { contactId: c.id }); setScript(r.body); }
  async function log(outcome: string) {
    try {
      await api("POST", "/v1/admin/crm/activities", { contactId: c.id, kind: "call", outcome, body: notes || undefined, subject: `Call: ${OUTCOMES.find(([k]) => k === outcome)?.[1]}`, templateId: sid || undefined });
      toast(outcome === "callback" ? "Logged. Call-back task added for tomorrow" : "Call logged"); setNotes(""); onLogged();
    } catch (e) { toast(errOf(e, "Couldn't log the call")); }
  }
  return (
    <div className="stack-sm">
      {!c.phone ? <p className="muted small">No phone number.</p> : (
        <>
          {!c.consent.calls && <p className="banner warn small">They haven't agreed to calls. Business numbers are fine to call once; stop if they ask.</p>}
          <a className="btn primary" href={`tel:${c.phone}`}>☎ Call {c.phone}</a>
          <select className="input" value={sid} onChange={(e) => choose(e.target.value)}>{scripts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          <pre className="crm-script">{script}</pre>
          <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What did they say? Next step?" />
          <div className="chips">{OUTCOMES.map(([k, l]) => <button key={k} className={`btn sm ${k === "connected" ? "primary" : "secondary"}`} onClick={() => log(k)}>{l}</button>)}</div>
        </>
      )}
    </div>
  );
}

function LogBox({ c, onDone }: { c: any; onDone: () => void }) {
  const { toast } = useApp();
  const [kind, setKind] = useState("note");
  const [text, setText] = useState("");
  const [due, setDue] = useState("");
  const [ch, setCh] = useState("email");
  async function save() {
    try {
      if (kind === "reply") await api("POST", `/v1/admin/crm/contacts/${c.id}/reply`, { channel: ch, text });
      else await api("POST", "/v1/admin/crm/activities", { contactId: c.id, kind, subject: kind === "task" ? text.slice(0, 200) : kind === "meeting" ? "Meeting" : "Note", body: kind === "task" ? undefined : text, ...(kind === "task" ? { dueAt: new Date(due || Date.now() + 86_400_000).toISOString() } : {}) });
      toast(kind === "reply" ? "Reply logged: their sequence stopped and you have a task to respond" : "Saved"); setText(""); onDone();
    } catch (e) { toast(errOf(e, "Couldn't save")); }
  }
  return (
    <div className="stack-sm">
      <div className="seg">{[["note", "Note"], ["meeting", "Meeting held"], ["task", "Task"], ["reply", "They replied"]].map(([k, l]) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}</div>
      {kind === "reply" && <select className="input auto" value={ch} onChange={(e) => setCh(e.target.value)}><option value="email">by email</option><option value="sms">by SMS</option><option value="whatsapp">by WhatsApp</option></select>}
      <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === "task" ? "Send the one-page profile" : kind === "reply" ? "Paste their reply" : "What happened?"} />
      {kind === "task" && <label className="field"><span>Due</span><input className="input auto" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></label>}
      <button className="btn primary" disabled={text.trim().length < 2} onClick={save}>Save</button>
    </div>
  );
}

export function CrmContact() {
  const { id } = useParams();
  const { toast } = useApp();
  const [c, setC] = useState<any>(null);
  const [panel, setPanel] = useState<"send" | "call" | "log" | "edit" | "deal" | "">("");
  const [seqs, setSeqs] = useState<any[]>([]);
  const load = () => api("GET", `/v1/admin/crm/contacts/${id}`).then(setC);
  useEffect(() => { load(); api("GET", "/v1/admin/crm/sequences").then(setSeqs); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!c) return <CrmShell title="Contact"><Loading as="detail" /></CrmShell>;
  async function patch(b: object, ok = "Saved") { try { await api("PATCH", `/v1/admin/crm/contacts/${c.id}`, b); toast(ok); load(); } catch (e) { toast(errOf(e, "Couldn't save")); } }
  async function enrol(sid: string) { try { const r = await api("POST", `/v1/admin/crm/sequences/${sid}/enroll`, { contactIds: [c.id] }); toast(r.enrolled ? "Sequence started" : "Already in it, or closed"); load(); } catch (e) { toast(errOf(e, "Couldn't start")); } }
  async function newDeal(pipeline: string) {
    try { await api("POST", "/v1/admin/crm/deals", { pipeline, title: `${c.orgName ?? c.name}: ${pipeline === "employers" ? "shifts" : "partnership"}`, contactId: c.id }); toast("Deal opened"); setPanel(""); load(); }
    catch (e) { toast(errOf(e, "Couldn't open a deal")); }
  }
  const open = c.timeline.filter((a: Activity) => a.status === "open");
  return (
    <CrmShell title={c.name} sub={[c.title, c.orgName, AUDIENCE[c.audience]].filter(Boolean).join(" · ")}
      actions={<div className="row wrap">
        {(["send", "call", "log", "deal", "edit"] as const).map((p) => <button key={p} className={`btn ${panel === p ? "primary" : "secondary"} sm`} onClick={() => setPanel(panel === p ? "" : p)}>{({ send: "Message", call: "Call", log: "Log / task", deal: "Open deal", edit: "Edit" } as const)[p]}</button>)}
      </div>}>
      <div className="row wrap">
        <Grade c={c} /><span className="chip">{LIFE[c.lifecycle]}</span>{c.doNotContact && <span className="stamp danger">Do not contact</span>}
        <span className="small muted">Owner: {c.ownerName ?? "unassigned"} · Source: {c.source.replace("_", " ")}{c.sourceDetail ? ` (${c.sourceDetail})` : ""} · Added {ago(c.createdAt)} · First contact {c.firstContactedAt ? ago(c.firstContactedAt) : "not yet"}</span>
      </div>
      <div className="row wrap small">
        {c.email && <a href={`mailto:${c.email}`}>{c.email}</a>}{c.phone && <a href={`tel:${c.phone}`}>{c.phone}</a>}{(c.city || c.state) && <span className="muted">{[c.city, c.state].filter(Boolean).join(", ")}</span>}
        {c.appAccount && <Link to={`/admin/users/${c.appAccount.id}`}>Hourpay account · {c.appAccount.verified ? "verified" : "not verified"} · {c.appAccount.jobsPosted} jobs posted · {c.appAccount.shifts} shifts</Link>}
      </div>
      {panel && (
        <section className="card">
          {panel === "send" && <Composer c={c} canSend={c.canSend} onSent={() => { setPanel(""); load(); }} />}
          {panel === "call" && <CallPanel c={c} onLogged={() => { setPanel(""); load(); }} />}
          {panel === "log" && <LogBox c={c} onDone={() => { setPanel(""); load(); }} />}
          {panel === "deal" && <div className="row wrap"><button className="btn primary" onClick={() => newDeal("employers")}>Employer deal (shifts)</button><button className="btn secondary" onClick={() => newDeal("partnerships")}>Partnership</button></div>}
          {panel === "edit" && <ContactForm initial={c} onDone={() => { setPanel(""); load(); }} />}
        </section>
      )}
      <div className="crm-two">
        <section className="stack">
          {open.length > 0 && (
            <div className="card stack-sm"><h2 className="h3">Open tasks</h2>{open.map((a: Activity) => <TaskRow key={a.id} a={a} onChange={load} />)}</div>
          )}
          <div className="card stack-sm">
            <h2 className="h3">Timeline</h2>
            <ul className="crm-timeline">
              {c.timeline.filter((a: Activity) => a.status !== "open").map((a: Activity) => (
                <li key={a.id}>
                  <span className="crm-tl-icon" aria-hidden>{KIND_ICON[a.kind] ?? "·"}</span>
                  <div className="stack-xs">
                    <span className="small"><b>{a.subject ?? CH[a.kind] ?? a.kind}</b>{a.direction === "in" ? " ← them" : ""}{a.outcome ? ` · ${OUTCOMES.find(([k]) => k === a.outcome)?.[1] ?? a.outcome}` : ""} <span className="muted">· {ago(a.doneAt ?? a.createdAt)}{a.automated ? " · automatic" : a.ownerName ? ` · ${a.ownerName}` : ""}</span></span>
                    {a.body && <details><summary className="small muted">{a.body.slice(0, 110)}{a.body.length > 110 ? "…" : ""}</summary><pre className="crm-script">{a.body}</pre></details>}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
        <aside className="stack">
          <div className="card stack-sm">
            <h2 className="h3">Consent</h2>
            {(["email", "whatsapp", "sms", "calls"] as const).map((k) => (
              <label key={k} className="check"><input type="checkbox" checked={c.consent[k]} onChange={(e) => patch({ [`consent${k[0].toUpperCase()}${k.slice(1)}`]: e.target.checked, consentBasis: c.consent.basis ?? "verbal" })} /><span>{k === "calls" ? "Phone calls" : CH[k]}</span></label>
            ))}
            <span className="small muted">Basis: {c.consent.basis?.replace("_", " ") ?? "none"}{c.consent.at ? ` · ${when(c.consent.at)}` : ""}</span>
            {c.suppressions.map((s: any) => <span key={s.channel} className="small danger-text">Opted out of {CH[s.channel] ?? s.channel}: {s.reason}</span>)}
            <label className="check"><input type="checkbox" checked={c.doNotContact} onChange={(e) => patch({ doNotContact: e.target.checked }, e.target.checked ? "Marked do not contact; outreach stopped" : "Saved")} /><span>Do not contact</span></label>
          </div>
          <div className="card stack-sm">
            <h2 className="h3">Stage</h2>
            <select className="input" value={c.lifecycle} onChange={(e) => patch({ lifecycle: e.target.value })}>{Object.entries(LIFE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </div>
          <div className="card stack-sm">
            <h2 className="h3">Deals</h2>
            {c.deals.length === 0 ? <p className="small muted">None yet.</p> : c.deals.map((d: Deal) => (
              <Link key={d.id} to={`/admin/crm/pipeline?p=${d.pipeline}`} className="small"><b>{d.title}</b> · {d.stage} · {naira(d.valueKobo)}</Link>
            ))}
          </div>
          <div className="card stack-sm">
            <h2 className="h3">Sequences</h2>
            {c.enrollments.map((e: any) => (
              <div key={e.id} className="row between small"><span>{e.name} · step {Math.min(e.step + 1, e.total)}/{e.total} · {e.status}{e.stopReason ? ` (${e.stopReason})` : ""}</span>
                {e.status === "active" && <button className="linklike small" onClick={async () => { await api("POST", `/v1/admin/crm/enrollments/${e.id}/stop`); load(); }}>Stop</button>}</div>
            ))}
            <select className="input" value="" onChange={(e) => e.target.value && enrol(e.target.value)}><option value="">Start a sequence…</option>{seqs.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          </div>
          <div className="card stack-sm">
            <h2 className="h3">Messages</h2>
            {c.messages.length === 0 ? <p className="small muted">None yet.</p> : c.messages.map((m: any) => (
              <div key={m.id} className="small">{CH[m.channel]} · {m.subject ?? ""} · <b>{m.status === "skipped" ? `skipped: ${m.skipReason}` : m.repliedAt ? "replied" : m.clickedAt ? "clicked" : m.openedAt ? "opened" : m.status}</b>{m.unsubscribedAt ? " · unsubscribed" : ""}</div>
            ))}
          </div>
        </aside>
      </div>
    </CrmShell>
  );
}

// =================================================================================================== Tasks & calls
function TaskRow({ a, onChange, showContact }: { a: Activity; onChange: () => void; showContact?: boolean }) {
  const { toast } = useApp();
  const [open, setOpen] = useState(false);
  const late = a.dueAt && new Date(a.dueAt).getTime() < Date.now();
  async function done(outcome?: string) {
    try { await api("PATCH", `/v1/admin/crm/activities/${a.id}`, { status: "done", ...(outcome ? { outcome } : {}) }); toast(outcome === "callback" ? "Done. Call-back added for tomorrow" : "Done"); onChange(); }
    catch (e) { toast(errOf(e, "Couldn't update")); }
  }
  return (
    <div className="crm-task">
      <div className="row between wrap">
        <span className="small"><b>{KIND_ICON[a.kind] ?? "☐"} {a.subject}</b>{showContact && a.contactName && <> · <Link to={`/admin/crm/contacts/${a.contactId}`}>{a.contactName}</Link></>}</span>
        <span className={`small ${late ? "danger-text" : "muted"}`}>{a.dueAt ? `due ${ago(a.dueAt)}` : ""}{a.ownerName ? ` · ${a.ownerName}` : ""}</span>
      </div>
      <div className="row wrap">
        {a.kind === "call" && a.phone && <a className="btn sm primary" href={`tel:${a.phone}`}>☎ {a.phone}</a>}
        {a.body && <button className="btn sm ghost" onClick={() => setOpen(!open)}>{open ? "Hide" : a.kind === "call" ? "Script" : "Text"}</button>}
        {a.kind === "call" ? OUTCOMES.slice(0, 5).map(([k, l]) => <button key={k} className="btn sm secondary" onClick={() => done(k)}>{l}</button>) : <button className="btn sm secondary" onClick={() => done()}>Done</button>}
        <button className="linklike small muted" onClick={async () => { await api("PATCH", `/v1/admin/crm/activities/${a.id}`, { status: "cancelled" }); onChange(); }}>Cancel</button>
      </div>
      {open && a.body && <pre className="crm-script">{a.body}</pre>}
    </div>
  );
}

export function CrmTasks() {
  const [who, setWho] = useState<"me" | "all">("me");
  const [kind, setKind] = useState("");
  const [list, setList] = useState<Activity[] | null>(null);
  const load = () => api<Activity[]>("GET", `/v1/admin/crm/tasks?who=${who}${kind ? `&kind=${kind}` : ""}`).then(setList);
  useEffect(() => { load(); }, [who, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = Date.now(), eod = new Date().setHours(23, 59, 59, 999);
  const groups: [string, Activity[]][] = list ? [
    ["Overdue", list.filter((a) => a.dueAt && new Date(a.dueAt).getTime() < now)],
    ["Today", list.filter((a) => a.dueAt && new Date(a.dueAt).getTime() >= now && new Date(a.dueAt).getTime() <= eod)],
    ["Later", list.filter((a) => !a.dueAt || new Date(a.dueAt).getTime() > eod)],
  ] : [];
  return (
    <CrmShell title="Tasks & calls" sub="Your call list and follow-ups. Calls run 08:00–20:00; log each outcome so the right next step is created.">
      <div className="row wrap">
        <div className="seg">{(["me", "all"] as const).map((w) => <button key={w} aria-pressed={who === w} onClick={() => setWho(w)}>{w === "me" ? "Mine" : "Everyone"}</button>)}</div>
        <div className="seg">{[["", "All"], ["call", "Calls"], ["task", "Tasks"], ["linkedin", "LinkedIn"]].map(([k, l]) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}</div>
      </div>
      {!list ? <Loading as="list" /> : list.length === 0 ? <p className="muted">Nothing to do. 🎉</p> : groups.filter(([, l]) => l.length).map(([g, l]) => (
        <section key={g} className="stack-sm"><h2 className="h3">{g} · {l.length}</h2>{l.map((a) => <TaskRow key={a.id} a={a} onChange={load} showContact />)}</section>
      ))}
    </CrmShell>
  );
}

// =================================================================================================== Pipeline
export function CrmPipeline() {
  const { toast } = useApp();
  const [p, setP] = useState(new URLSearchParams(location.search).get("p") === "partnerships" ? "partnerships" : "employers");
  const [data, setData] = useState<{ stages: any[]; deals: Deal[] } | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [value, setValue] = useState("");
  const load = () => api("GET", `/v1/admin/crm/deals?pipeline=${p}`).then(setData);
  useEffect(() => { load(); }, [p]); // eslint-disable-line react-hooks/exhaustive-deps
  async function move(d: Deal, stage: string) {
    if (stage === d.stage) return;
    const lost = data?.stages.find((s) => s.key === stage)?.outcome === "lost";
    const lostReason = lost ? window.prompt("Why was it lost? (It helps the next pitch)") : undefined;
    if (lost && !lostReason) return;
    try { await api("PATCH", `/v1/admin/crm/deals/${d.id}`, { stage, ...(lostReason ? { lostReason } : {}) }); load(); }
    catch (e) { toast(errOf(e, "Couldn't move it")); }
  }
  async function add() {
    try { await api("POST", "/v1/admin/crm/deals", { pipeline: p, title, valueKobo: Math.round(Number(value || 0) * 100) }); setTitle(""); setValue(""); setAdding(false); load(); }
    catch (e) { toast(errOf(e, "Couldn't add")); }
  }
  return (
    <CrmShell title="Pipeline" sub={p === "employers" ? "Employers: from first contact to posting shifts every month. Value = expected monthly shift spend." : "Government, non-profits, universities and training partners: from intro to a live partnership."}
      actions={<button className="btn primary" onClick={() => setAdding(!adding)}>New deal</button>}>
      <div className="seg">{[["employers", "Employers"], ["partnerships", "Partnerships"]].map(([k, l]) => <button key={k} aria-pressed={p === k} onClick={() => setP(k)}>{l}</button>)}</div>
      {adding && (
        <div className="card row wrap">
          <input className="input auto" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ikeja Mart: weekend stock counts" style={{ minWidth: 280 }} />
          <input className="input narrow" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} placeholder="₦ value" />
          <button className="btn primary" disabled={title.trim().length < 2} onClick={add}>Add</button>
          <span className="small muted">Tip: open deals from a contact's page to link them.</span>
        </div>
      )}
      {!data ? <Loading as="cards" /> : (
        <div className="crm-board">
          {data.stages.map((s) => {
            const deals = data.deals.filter((d) => d.stage === s.key);
            const total = deals.reduce((t, d) => t + d.valueKobo, 0);
            return (
              <section key={s.key} className={`crm-col ${s.outcome ?? ""} ${drag ? "droppable" : ""}`} onDragOver={(e) => e.preventDefault()}
                onDrop={() => { const d = data.deals.find((x) => x.id === drag); setDrag(null); if (d) move(d, s.key); }}>
                <header><b>{s.name}</b><span className="small muted">{deals.length} · {naira(total)} · {s.probability}%</span></header>
                {deals.map((d) => (
                  <article key={d.id} className={`crm-deal ${d.rotting ? "rotting" : ""}`} draggable onDragStart={() => setDrag(d.id)} onDragEnd={() => setDrag(null)}>
                    <b className="small">{d.title}</b>
                    <span className="small muted">{d.contactId ? <Link to={`/admin/crm/contacts/${d.contactId}`}>{d.contactName}</Link> : d.orgName ?? "No contact"}</span>
                    <span className="small mono">{naira(d.valueKobo)}{d.expectedClose ? ` · close ${d.expectedClose}` : ""}</span>
                    {d.rotting && <span className="small danger-text">Quiet for {ago(d.stageChangedAt).replace(" ago", "")}</span>}
                    {d.lostReason && <span className="small muted">Lost: {d.lostReason}</span>}
                    <select className="input sm" aria-label="Move to stage" value={d.stage} onChange={(e) => move(d, e.target.value)}>{data.stages.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</select>
                  </article>
                ))}
              </section>
            );
          })}
        </div>
      )}
    </CrmShell>
  );
}

// =================================================================================================== Campaigns
const SEGMENT_LABEL = (t: any, segments: any[]) => t.kind === "app" ? `App users: ${segments.find((s) => s.key === t.segment)?.name ?? t.segment}`
  : `Contacts${t.audience ? ` · ${AUDIENCE[t.audience]}` : ""}${t.lifecycle ? ` · ${LIFE[t.lifecycle]}` : ""}${t.state ? ` · ${t.state}` : ""}${t.tag ? ` · #${t.tag}` : ""}${t.minScore ? ` · score ${t.minScore}+` : ""}`;

export function CrmCampaigns() {
  const { toast } = useApp();
  const [list, setList] = useState<any[] | null>(null);
  const [settings, setSettings] = useState<any>(null);
  const [creating, setCreating] = useState(false);
  const load = () => api("GET", "/v1/admin/crm/campaigns").then(setList);
  useEffect(() => { load(); api("GET", "/v1/admin/crm/settings").then(setSettings); }, []);
  async function act(id: string, action: string) {
    try { await api("POST", `/v1/admin/crm/campaigns/${id}/${action}`); toast(action === "send" ? "Sending: it goes out over the next minutes (SMS/WhatsApp only 08:00–20:00)" : "Updated"); load(); }
    catch (e) { toast(errOf(e, "Couldn't update")); }
  }
  return (
    <CrmShell title="Campaigns" sub="One message to a segment. Before anything goes out you see who it can reach, and who it can't (and why)."
      actions={<button className="btn primary" onClick={() => setCreating(!creating)}>New campaign</button>}>
      {creating && settings && <CampaignForm segments={settings.appSegments} onDone={() => { setCreating(false); load(); }} />}
      {!list ? <Loading as="cards" /> : list.length === 0 ? <p className="muted">No campaigns yet.</p> : (
        <div className="table-wrap">
          <table className="admin-table">
            <thead><tr><th>Campaign</th><th>Audience</th><th>Status</th><th className="num">Sent</th><th className="num">Opened</th><th className="num">Clicked</th><th className="num">Replied</th><th className="num">Unsub.</th><th className="num">Skipped</th><th /></tr></thead>
            <tbody>
              {list.map((c) => {
                const s = c.stats;
                return (
                  <tr key={c.id}>
                    <td><b>{c.name}</b><div className="small muted">{CH[c.channel]} · {c.templateName}</div></td>
                    <td className="small">{settings ? SEGMENT_LABEL(c.target, settings.appSegments) : ""}</td>
                    <td><span className="chip">{c.status}</span>{c.scheduledAt && c.status === "scheduled" && <div className="small muted">{when(c.scheduledAt)}</div>}</td>
                    <td className="num mono">{s.sent}</td><td className="num mono">{pct(s.sent ? s.opened / s.sent : null)}</td><td className="num mono">{pct(s.sent ? s.clicked / s.sent : null)}</td>
                    <td className="num mono">{s.replied}</td><td className="num mono">{s.unsubscribed}</td><td className="num mono">{s.skipped}</td>
                    <td className="row">
                      {["draft", "paused"].includes(c.status) && <button className="btn sm primary" onClick={() => window.confirm(`Send "${c.name}" now?`) && act(c.id, "send")}>Send</button>}
                      {["scheduled", "sending"].includes(c.status) && <button className="btn sm secondary" onClick={() => act(c.id, "pause")}>Pause</button>}
                      {["draft", "scheduled", "paused"].includes(c.status) && <button className="linklike small muted" onClick={() => act(c.id, "cancel")}>Cancel</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </CrmShell>
  );
}

function CampaignForm({ segments, onDone }: { segments: { key: string; name: string; count: number }[]; onDone: () => void }) {
  const { toast } = useApp();
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<"email" | "whatsapp" | "sms">("email");
  const [kind, setKind] = useState<"contacts" | "app">("contacts");
  const [t, setT] = useState<any>({ audience: "employer" });
  const [segment, setSegment] = useState(segments[0]?.key ?? "");
  const [tpls, setTpls] = useState<Template[]>([]);
  const [tid, setTid] = useState("");
  const [preview, setPreview] = useState<{ subject: string | null; body: string } | null>(null);
  const [est, setEst] = useState<any>(null);
  const [at, setAt] = useState("");
  useEffect(() => { api<Template[]>("GET", `/v1/admin/crm/templates?channel=${channel}`).then((l) => { setTpls(l); setTid(""); setPreview(null); }); }, [channel]);
  const target = kind === "app" ? { kind, segment } : { kind, ...Object.fromEntries(Object.entries(t).filter(([, v]) => v !== "" && v !== undefined)) };
  useEffect(() => { setEst(null); api("POST", "/v1/admin/crm/campaigns/estimate", { channel, target }).then(setEst).catch(() => {}); }, [channel, kind, JSON.stringify(t), segment]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = tpls.filter((x) => (kind === "app" ? x.audience === "app" : x.audience !== "app"));
  async function pick(id: string) { setTid(id); setPreview(id ? await api("POST", `/v1/admin/crm/templates/${id}/preview`, {}) : null); }
  async function save(sendNow: boolean) {
    try {
      const c = await api("POST", "/v1/admin/crm/campaigns", { name, channel, templateId: tid, target, scheduledAt: at ? new Date(at).toISOString() : null });
      if (sendNow) await api("POST", `/v1/admin/crm/campaigns/${c.id}/send`);
      else if (at) await api("POST", `/v1/admin/crm/campaigns/${c.id}/schedule`);
      toast(sendNow ? "Sending" : at ? "Scheduled" : "Saved as draft"); onDone();
    } catch (e) { toast(errOf(e, "Couldn't save")); }
  }
  return (
    <div className="card stack">
      <div className="crm-form-grid">
        <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="December: employers in Lagos" /></label>
        <label className="field"><span>Channel</span><select className="input" value={channel} onChange={(e) => setChannel(e.target.value as any)}><option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option></select></label>
        <label className="field"><span>Send to</span><select className="input" value={kind} onChange={(e) => setKind(e.target.value as any)}><option value="contacts">CRM contacts</option><option value="app" disabled={channel === "email"}>Hourpay app users (lifecycle)</option></select></label>
        {kind === "app" ? (
          <label className="field"><span>Segment</span><select className="input" value={segment} onChange={(e) => setSegment(e.target.value)}>{segments.map((s) => <option key={s.key} value={s.key}>{s.name} ({s.count})</option>)}</select></label>
        ) : (
          <>
            <label className="field"><span>Type</span><select className="input" value={t.audience ?? ""} onChange={(e) => setT({ ...t, audience: e.target.value })}><option value="">Any</option>{Object.entries(AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="field"><span>Stage</span><select className="input" value={t.lifecycle ?? ""} onChange={(e) => setT({ ...t, lifecycle: e.target.value })}><option value="">Any</option>{Object.entries(LIFE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="field"><span>State</span><input className="input" value={t.state ?? ""} onChange={(e) => setT({ ...t, state: e.target.value })} placeholder="Lagos" /></label>
            <label className="field"><span>Tag</span><input className="input" value={t.tag ?? ""} onChange={(e) => setT({ ...t, tag: e.target.value })} /></label>
          </>
        )}
      </div>
      <label className="field"><span>Template</span><select className="input" value={tid} onChange={(e) => pick(e.target.value)}><option value="">Choose…</option>{shown.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      {preview && <div className="crm-preview">{preview.subject && <b className="small">{preview.subject}</b>}<pre className="crm-script">{preview.body}</pre><span className="small muted">Shown with a sample contact.</span></div>}
      {est && (
        <p className={`banner ${est.reachable ? "info" : "warn"} small`}>
          Reaches <b>{est.reachable}</b> of {est.total}.{Object.keys(est.blocked ?? {}).length > 0 && <> Can't reach: {Object.entries(est.blocked).map(([k, v]) => `${v} (${k})`).join(", ")}.</>} {est.note ?? ""} Anyone messaged in the last 48 hours is skipped.
        </p>
      )}
      <label className="field"><span>Send later (optional)</span><input className="input auto" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>
      <div className="row wrap">
        <button className="btn primary" disabled={!name || !tid || !est?.reachable} onClick={() => window.confirm(`Send to ${est.reachable} people now?`) && save(true)}>Send now</button>
        <button className="btn secondary" disabled={!name || !tid} onClick={() => save(false)}>{at ? "Schedule" : "Save draft"}</button>
        <button className="btn ghost" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

// =================================================================================================== Sequences
export function CrmSequences() {
  const { toast } = useApp();
  const [list, setList] = useState<any[] | null>(null);
  const [tpls, setTpls] = useState<Template[]>([]);
  const [building, setBuilding] = useState(false);
  const load = () => api("GET", "/v1/admin/crm/sequences").then(setList);
  useEffect(() => { load(); api<Template[]>("GET", "/v1/admin/crm/templates").then(setTpls); }, []);
  const tplName = (s: any) => tpls.find((t) => t.id === s.templateId || t.key === s.templateKey)?.name ?? (s.templateKey?.includes("{audience}") ? "Intro email matched to their type" : s.templateKey ?? "");
  return (
    <CrmShell title="Sequences" sub="Cadences across email, LinkedIn, WhatsApp and calls. A contact leaves the moment they reply, unsubscribe, are won or lost, or you speak to them."
      actions={<button className="btn primary" onClick={() => setBuilding(!building)}>New sequence</button>}>
      {building && <SequenceBuilder tpls={tpls} onDone={() => { setBuilding(false); load(); }} />}
      {!list ? <Loading as="cards" /> : list.map((s) => (
        <section key={s.id} className="card stack-sm">
          <div className="row between wrap">
            <div><b>{s.name}</b><div className="small muted">{s.enrolled.active} active · {s.enrolled.completed} finished · reply rate {pct(s.replyRate)}</div></div>
            <label className="check"><input type="checkbox" checked={s.active} onChange={async (e) => { await api("PATCH", `/v1/admin/crm/sequences/${s.id}`, { active: e.target.checked }); toast(e.target.checked ? "On" : "Paused"); load(); }} /><span>On</span></label>
          </div>
          <ol className="crm-steps">{s.steps.map((st: any, i: number) => <li key={i}><span className="chip">Day {st.delayDays}</span> <b>{CH[st.channel]}</b> · {tplName(st)}{st.note ? <span className="muted"> · {st.note}</span> : null}</li>)}</ol>
        </section>
      ))}
    </CrmShell>
  );
}

function SequenceBuilder({ tpls, onDone }: { tpls: Template[]; onDone: () => void }) {
  const { toast } = useApp();
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<{ channel: string; templateId: string; delayDays: number }[]>([{ channel: "email", templateId: "", delayDays: 0 }]);
  const up = (i: number, p: object) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, ...p } : x)));
  async function save() {
    try { await api("POST", "/v1/admin/crm/sequences", { name, steps: steps.map((s) => ({ ...s, templateId: s.templateId || undefined })) }); toast("Sequence saved"); onDone(); }
    catch (e) { toast(errOf(e, "Couldn't save")); }
  }
  return (
    <div className="card stack">
      <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Universities: SIWES season" /></label>
      {steps.map((s, i) => (
        <div key={i} className="row wrap">
          <span className="small">Day</span><input className="input narrow" type="number" min={0} value={s.delayDays} onChange={(e) => up(i, { delayDays: Number(e.target.value) })} />
          <select className="input auto" value={s.channel} onChange={(e) => up(i, { channel: e.target.value, templateId: "" })}>{["email", "whatsapp", "sms", "call", "linkedin"].map((c) => <option key={c} value={c}>{CH[c]}</option>)}</select>
          <select className="input auto" value={s.templateId} onChange={(e) => up(i, { templateId: e.target.value })}><option value="">Template…</option>{tpls.filter((t) => t.channel === s.channel).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          {steps.length > 1 && <button className="linklike small muted" onClick={() => setSteps((x) => x.filter((_, j) => j !== i))}>Remove</button>}
        </div>
      ))}
      <div className="row wrap">
        <button className="btn ghost sm" onClick={() => setSteps((s) => [...s, { channel: "call", templateId: "", delayDays: (s.at(-1)?.delayDays ?? 0) + 3 }])}>Add step</button>
        <button className="btn primary" disabled={name.length < 2 || steps.some((s) => !s.templateId)} onClick={save}>Save sequence</button>
        <button className="btn ghost" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

// =================================================================================================== Automations
const TRIGGER: Record<string, string> = {
  form_submitted: "A website enquiry arrives", contact_created: "A contact is added", stage_changed: "A deal changes stage", lead_uncontacted: "A lead waits without contact",
  no_reply: "No reply after first contact", score_reached: "A lead's score reaches", deal_rotting: "A deal sits too long in a stage",
};
const describeAction = (a: any) => ({
  assign: "Assign an owner (round robin)", send: `Send "${a.templateKey}"${a.fallbackKey ? ` (or "${a.fallbackKey}")` : ""}`, task: `Create a ${a.kind ?? "task"}: "${a.title}" due in ${a.dueHours ?? 24} h`,
  notify_owner: `Notify the owner: "${a.text}"`, tag: `Tag "${a.tag}"`, lifecycle: `Set stage to ${a.value === "auto_won" ? "customer / partner" : a.value}`, stop_sequences: "Stop their sequences",
  enroll: `Start sequence "${a.sequenceKey}"`,
} as Record<string, string>)[a.type] ?? a.type;
const describeCond = (c: any) => Object.entries(c ?? {}).map(([k, v]) => (k === "days" ? `${v} day(s)` : k === "score" ? `${v}+` : `${k}: ${v}`)).join(", ");

export function CrmAutomations() {
  const { toast } = useApp();
  const [list, setList] = useState<any[] | null>(null);
  const [building, setBuilding] = useState(false);
  const load = () => api("GET", "/v1/admin/crm/workflows").then(setList);
  useEffect(() => { load(); }, []);
  return (
    <CrmShell title="Automations" sub="When something happens, do the next step automatically. Each rule runs once per contact or deal."
      actions={<button className="btn primary" onClick={() => setBuilding(!building)}>New rule</button>}>
      {building && <WorkflowBuilder onDone={() => { setBuilding(false); load(); }} />}
      {!list ? <Loading as="cards" /> : list.map((w) => (
        <section key={w.id} className="card stack-sm">
          <div className="row between wrap">
            <b>{w.name}</b>
            <label className="check"><input type="checkbox" checked={w.active} onChange={async (e) => { await api("PATCH", `/v1/admin/crm/workflows/${w.id}`, { active: e.target.checked }); toast(e.target.checked ? "On" : "Paused"); load(); }} /><span>On</span></label>
          </div>
          <span className="small"><b>When</b> {TRIGGER[w.trigger] ?? w.trigger}{describeCond(w.conditions) ? ` (${describeCond(w.conditions)})` : ""}</span>
          <ul className="small">{w.actions.map((a: any, i: number) => <li key={i}>{describeAction(a)}</li>)}</ul>
          <span className="small muted">Ran {w.runs} time{w.runs === 1 ? "" : "s"}{w.lastRunAt ? ` · last ${ago(w.lastRunAt)}` : ""}</span>
        </section>
      ))}
    </CrmShell>
  );
}

function WorkflowBuilder({ onDone }: { onDone: () => void }) {
  const { toast } = useApp();
  const [tpls, setTpls] = useState<Template[]>([]);
  const [seqs, setSeqs] = useState<any[]>([]);
  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState("form_submitted");
  const [cond, setCond] = useState<any>({});
  const [actions, setActions] = useState<any[]>([{ type: "task", kind: "call", title: "Call them", dueHours: 2 }]);
  useEffect(() => { api<Template[]>("GET", "/v1/admin/crm/templates").then(setTpls); api("GET", "/v1/admin/crm/sequences").then(setSeqs); }, []);
  const up = (i: number, p: object) => setActions((s) => s.map((x, j) => (j === i ? { ...x, ...p } : x)));
  async function save() {
    try { await api("POST", "/v1/admin/crm/workflows", { name, trigger, conditions: Object.fromEntries(Object.entries(cond).filter(([, v]) => v !== "" && v !== undefined)), actions }); toast("Rule saved"); onDone(); }
    catch (e) { toast(errOf(e, "Couldn't save")); }
  }
  return (
    <div className="card stack">
      <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Universities: start the partner sequence" /></label>
      <div className="crm-form-grid">
        <label className="field"><span>When</span><select className="input" value={trigger} onChange={(e) => { setTrigger(e.target.value); setCond({}); }}>{Object.entries(TRIGGER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        {["form_submitted", "contact_created"].includes(trigger) && <label className="field"><span>Only for type</span><select className="input" value={cond.audience ?? ""} onChange={(e) => setCond({ ...cond, audience: e.target.value })}><option value="">Any</option>{Object.entries(AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>}
        {["lead_uncontacted", "no_reply"].includes(trigger) && <label className="field"><span>After days</span><input className="input" type="number" min={0} value={cond.days ?? 1} onChange={(e) => setCond({ ...cond, days: Number(e.target.value) })} /></label>}
        {trigger === "score_reached" && <label className="field"><span>Score</span><input className="input" type="number" min={1} max={100} value={cond.score ?? 70} onChange={(e) => setCond({ ...cond, score: Number(e.target.value) })} /></label>}
        {trigger === "stage_changed" && <>
          <label className="field"><span>Pipeline</span><select className="input" value={cond.pipeline ?? ""} onChange={(e) => setCond({ ...cond, pipeline: e.target.value })}><option value="">Any</option><option value="employers">Employers</option><option value="partnerships">Partnerships</option></select></label>
          <label className="field"><span>To stage (key)</span><input className="input" value={cond.stage ?? ""} onChange={(e) => setCond({ ...cond, stage: e.target.value })} placeholder="meeting" /></label>
        </>}
      </div>
      <b className="small">Do</b>
      {actions.map((a, i) => (
        <div key={i} className="row wrap">
          <select className="input auto" value={a.type} onChange={(e) => up(i, { type: e.target.value })}>
            {[["task", "Create a task"], ["send", "Send a template"], ["assign", "Assign an owner"], ["notify_owner", "Notify the owner"], ["tag", "Add a tag"], ["enroll", "Start a sequence"], ["lifecycle", "Set the stage"], ["stop_sequences", "Stop sequences"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {a.type === "task" && <><select className="input auto" value={a.kind ?? "task"} onChange={(e) => up(i, { kind: e.target.value })}><option value="call">Call</option><option value="task">Task</option></select>
            <input className="input auto" value={a.title ?? ""} onChange={(e) => up(i, { title: e.target.value })} placeholder="Title" /><input className="input narrow" type="number" min={0} value={a.dueHours ?? 24} onChange={(e) => up(i, { dueHours: Number(e.target.value) })} /><span className="small">h</span></>}
          {a.type === "send" && <select className="input auto" value={a.templateKey ?? ""} onChange={(e) => up(i, { templateKey: e.target.value })}><option value="">Template…</option>{tpls.filter((t) => t.key && ["email", "sms", "whatsapp"].includes(t.channel)).map((t) => <option key={t.id} value={t.key!}>{t.name}</option>)}</select>}
          {a.type === "notify_owner" && <input className="input auto" value={a.text ?? ""} onChange={(e) => up(i, { text: e.target.value })} placeholder="Message" />}
          {a.type === "tag" && <input className="input auto" value={a.tag ?? ""} onChange={(e) => up(i, { tag: e.target.value })} placeholder="tag" />}
          {a.type === "enroll" && <select className="input auto" value={a.sequenceKey ?? ""} onChange={(e) => up(i, { sequenceKey: e.target.value })}><option value="">Sequence…</option>{seqs.filter((s) => s.key).map((s) => <option key={s.id} value={s.key}>{s.name}</option>)}</select>}
          {a.type === "lifecycle" && <select className="input auto" value={a.value ?? ""} onChange={(e) => up(i, { value: e.target.value })}><option value="">Stage…</option>{Object.entries(LIFE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
          {actions.length > 1 && <button className="linklike small muted" onClick={() => setActions((x) => x.filter((_, j) => j !== i))}>Remove</button>}
        </div>
      ))}
      <div className="row wrap"><button className="btn ghost sm" onClick={() => setActions((s) => [...s, { type: "notify_owner", text: "" }])}>Add action</button>
        <button className="btn primary" disabled={name.length < 2} onClick={save}>Save rule</button><button className="btn ghost" onClick={onDone}>Cancel</button></div>
    </div>
  );
}

// =================================================================================================== Templates
export function CrmTemplates() {
  const { toast } = useApp();
  const [channel, setChannel] = useState("email");
  const [status, setStatus] = useState("active");
  const [list, setList] = useState<Template[] | null>(null);
  const [edit, setEdit] = useState<Partial<Template> | null>(null);
  const [gen, setGen] = useState({ audience: "employer", angle: "" });
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState(false);
  const load = () => api<Template[]>("GET", `/v1/admin/crm/templates?channel=${channel}&status=${status}`).then(setList);
  useEffect(() => { load(); }, [channel, status]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api("GET", "/v1/admin/crm/dashboard").then((d) => setAi(d.aiEnabled)); }, []);
  async function save() {
    try {
      if (edit!.id) await api("PATCH", `/v1/admin/crm/templates/${edit!.id}`, { name: edit!.name, subject: edit!.subject ?? null, body: edit!.body, audience: edit!.audience, ...(edit!.status === "pending" ? { status: "active" } : {}) });
      else await api("POST", "/v1/admin/crm/templates", { channel, audience: edit!.audience ?? "any", name: edit!.name, subject: edit!.subject ?? null, body: edit!.body });
      toast("Saved"); setEdit(null); load();
    } catch (e) { toast(errOf(e, "Couldn't save")); }
  }
  async function generate() {
    setBusy(true);
    try { const r = await api<Template[]>("POST", "/v1/admin/crm/templates/generate", { channel, audience: gen.audience, angle: gen.angle || undefined }); toast(`${r.length} drafts written: review them under "Needs approval"`); setStatus("pending"); }
    catch (e) { toast(errOf(e, "Couldn't generate")); } finally { setBusy(false); }
  }
  return (
    <CrmShell title="Templates" sub="Outreach copy from the Hourpay social kit, plus your own and Claude's drafts. {{fields}} fill from the contact; a message with an empty field is never sent."
      actions={<button className="btn primary" onClick={() => setEdit({ audience: "any", name: "", body: "" })}>New template</button>}>
      <div className="row wrap">
        <div className="seg">{["email", "whatsapp", "sms", "call", "linkedin"].map((c) => <button key={c} aria-pressed={channel === c} onClick={() => setChannel(c)}>{CH[c]}</button>)}</div>
        <div className="seg">{[["active", "Live"], ["pending", "Needs approval"], ["archived", "Archived"]].map(([k, l]) => <button key={k} aria-pressed={status === k} onClick={() => setStatus(k)}>{l}</button>)}</div>
      </div>
      {channel !== "linkedin" && (
        <div className="card row wrap">
          <b className="small">Write more with Claude</b>
          <select className="input auto" value={gen.audience} onChange={(e) => setGen({ ...gen, audience: e.target.value })}>{Object.entries(AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <input className="input auto" value={gen.angle} onChange={(e) => setGen({ ...gen, angle: e.target.value })} placeholder="Angle (optional): Christmas events, SIWES season…" style={{ minWidth: 240 }} />
          <button className="btn secondary" disabled={busy || !ai} onClick={generate}>{busy ? "Writing…" : "Generate"}</button>
          {!ai && <span className="small muted">Needs ANTHROPIC_API_KEY on the API.</span>}
        </div>
      )}
      {edit && (
        <div className="card stack">
          <div className="crm-form-grid">
            <label className="field"><span>Name</span><input className="input" value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label className="field"><span>For</span><select className="input" value={edit.audience ?? "any"} onChange={(e) => setEdit({ ...edit, audience: e.target.value })}><option value="any">Anyone</option><option value="app">App users</option>{Object.entries(AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          </div>
          {(channel === "email" || channel === "call") && <label className="field"><span>{channel === "call" ? "Call goal" : "Subject"}</span><input className="input" value={edit.subject ?? ""} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} /></label>}
          <label className="field"><span>Text</span><textarea className="input mono" rows={channel === "sms" ? 3 : 12} value={edit.body ?? ""} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></label>
          <span className="small muted">Fields: {"{{firstName}} {{name}} {{orgName}} {{title}} {{state}} {{city}} {{senderName}} {{senderPosition}} {{senderPhone}} {{senderEmail}} {{website}} {{link}}"}{channel === "sms" ? ` · ${(edit.body ?? "").length}/160` : ""}</span>
          {edit.flags && edit.flags.length > 0 && <p className="banner warn small">Brand check: {edit.flags.join("; ")}</p>}
          <div className="row"><button className="btn primary" disabled={!edit.name || (edit.body ?? "").length < 5} onClick={save}>{edit.status === "pending" ? "Approve" : "Save"}</button><button className="btn ghost" onClick={() => setEdit(null)}>Cancel</button></div>
        </div>
      )}
      {!list ? <Loading as="cards" /> : list.length === 0 ? <p className="muted">None here.</p> : (
        <div className="crm-cards">
          {list.map((t) => (
            <article key={t.id} className="card stack-sm">
              <div className="row between"><b className="small">{t.name}</b><span className="chip">{t.source === "kit" ? "Social kit" : t.source === "ai" ? "Claude" : "Staff"}</span></div>
              {t.subject && <span className="small"><b>{t.subject}</b></span>}
              <pre className="crm-script short">{t.body}</pre>
              {t.flags.length > 0 && <span className="small danger-text">⚠ {t.flags.join("; ")}</span>}
              <div className="row">
                <button className="btn sm secondary" onClick={() => setEdit(t)}>{t.status === "pending" ? "Review" : "Edit"}</button>
                <button className="btn sm ghost" onClick={() => setEdit({ ...t, id: undefined, key: null, name: `${t.name} (copy)`, status: "active" })}>Duplicate</button>
                {t.status !== "archived" && <button className="linklike small muted" onClick={async () => { await api("PATCH", `/v1/admin/crm/templates/${t.id}`, { status: "archived" }); load(); }}>Archive</button>}
              </div>
            </article>
          ))}
        </div>
      )}
    </CrmShell>
  );
}

// =================================================================================================== Settings & compliance
export function CrmSettings() {
  const { toast } = useApp();
  const [s, setS] = useState<any>(null);
  const [sender, setSender] = useState<Record<string, string>>({});
  const [supp, setSupp] = useState<any[]>([]);
  const [add, setAdd] = useState({ channel: "all", address: "", reason: "" });
  const load = () => { api("GET", "/v1/admin/crm/settings").then((x) => { setS(x); setSender(x.sender); }); api("GET", "/v1/admin/crm/suppressions").then(setSupp); };
  useEffect(() => { load(); }, []);
  if (!s) return <CrmShell title="CRM settings"><Loading as="form" /></CrmShell>;
  async function saveSender() { try { await api("PUT", "/v1/admin/crm/settings", sender); toast("Saved"); } catch (e) { toast(errOf(e, "Couldn't save")); } }
  return (
    <CrmShell title="CRM settings" sub="Who messages come from, which providers are connected, and the people who said no.">
      <section className="card stack">
        <h2 className="h3">Sender (fills {"{{sender…}}"} fields and the email footer)</h2>
        <div className="crm-form-grid">
          {[["senderName", "Name"], ["senderPosition", "Position"], ["senderPhone", "Phone"], ["senderEmail", "Reply-to email"], ["website", "Website / link"], ["postalAddress", "Postal address (email footer)"]].map(([k, l]) => (
            <label key={k} className="field"><span>{l}</span><input className="input" value={sender[k] ?? ""} onChange={(e) => setSender({ ...sender, [k]: e.target.value })} /></label>
          ))}
        </div>
        <button className="btn primary self-start" onClick={saveSender}>Save</button>
      </section>
      <section className="card stack-sm">
        <h2 className="h3">Channels</h2>
        <span className="small">Email: {s.email.provider ? <>Resend, from {s.email.from}</> : <b>not connected</b>} (set RESEND_API_KEY and EMAIL_FROM)</span>
        <span className="small">SMS: {s.sms ? "connected" : <b>not connected</b>} · WhatsApp: {s.whatsapp ? "connected" : <b>not connected</b>}. Without a provider, messages are logged, not delivered.</span>
        <span className="small muted">Rules: {s.rules.window}; at most one marketing message per contact every {s.rules.capHours} hours; STOP, "no thanks" and the unsubscribe link take effect at once.</span>
      </section>
      <section className="card stack-sm">
        <h2 className="h3">App-user segments</h2>
        {s.appSegments.map((x: any) => <span key={x.key} className="small">{x.name}: <b className="mono">{x.count}</b></span>)}
        <span className="small muted">Use them in Campaigns. They go through each person's own notification settings and quiet hours.</span>
      </section>
      <section className="card stack-sm">
        <h2 className="h3">Opted out ({supp.length})</h2>
        <div className="row wrap">
          <select className="input auto" value={add.channel} onChange={(e) => setAdd({ ...add, channel: e.target.value })}>{["all", "email", "sms", "whatsapp", "calls"].map((c) => <option key={c} value={c}>{c}</option>)}</select>
          <input className="input auto" value={add.address} onChange={(e) => setAdd({ ...add, address: e.target.value })} placeholder="Email or phone" />
          <input className="input auto" value={add.reason} onChange={(e) => setAdd({ ...add, reason: e.target.value })} placeholder="Reason (e.g. asked on the phone)" />
          <button className="btn secondary" disabled={add.address.length < 5 || add.reason.length < 2} onClick={async () => { try { await api("POST", "/v1/admin/crm/suppressions", add); setAdd({ channel: "all", address: "", reason: "" }); load(); } catch (e) { toast(errOf(e, "Couldn't add")); } }}>Add</button>
        </div>
        <div className="table-wrap"><table className="admin-table"><thead><tr><th>Address</th><th>Channel</th><th>Reason</th><th>When</th></tr></thead>
          <tbody>{supp.map((x) => <tr key={`${x.channel}${x.address}`}><td className="mono small">{x.address}</td><td className="small">{x.channel}</td><td className="small">{x.reason}</td><td className="small muted">{ago(x.createdAt)}</td></tr>)}</tbody></table></div>
      </section>
    </CrmShell>
  );
}
