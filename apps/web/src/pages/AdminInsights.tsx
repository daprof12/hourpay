import { useEffect, useState } from "react";
import { Loading } from "../Loading";
import { api, ApiError, when } from "../api";
import { useApp } from "../App";

// Admin → Social → Insights: how posts, ads and CRM campaigns perform, where sign-ups and deals come from, competitors'
// public numbers, and Claude's report with actions an admin approves one by one.

type Row = Record<string, any>;
interface Action { id: string; type: string; title: string; why: string; impact: string; params: Row; status: "pending" | "applied" | "dismissed" | "failed" | "working"; result: string | null; decidedAt: string | null }
interface Report {
  id: string; periodDays: number; source: "ai" | "rules"; focus: string | null; summary: string; createdAt: string; auto: boolean;
  highlights: { title: string; detail: string }[]; findings: { area: string; title: string; detail: string; evidence: string; confidence: string }[]; actions: Action[];
}
interface Competitor { id: string; name: string; platform: string; handle: string | null; url: string | null; notes: string | null; stats: Row | null; statsAt: string | null; statsSource: string | null; statsError: string | null; canFetch: boolean }
interface Growth {
  digest: { period: { days: number }; social: Row; ads: Row[]; crm: Row; funnel: Row[]; competitors: Row[] };
  latest: Report | null; history: { id: string; createdAt: string; source: string; periodDays: number; summary: string }[];
  competitors: Competitor[]; lastSyncAt: string | null; readErrors: { platform: string; error: string; n: number }[]; aiEnabled: boolean;
}

const PLATFORM: Record<string, string> = {
  facebook: "Facebook", instagram: "Instagram", threads: "Threads", linkedin: "LinkedIn", x: "X", youtube: "YouTube", tiktok: "TikTok", telegram: "Telegram",
  google_business: "Google Business", whatsapp: "WhatsApp", other: "Other", meta: "Meta",
};
const ACTION: Record<string, string> = {
  generate_content: "Make content", set_post_time: "Posting time", channel_setting: "Channel setting", ad_status: "Ad on/off", ad_budget: "Ad budget", crm_templates: "CRM templates", advice: "To do",
};
const AREA: Record<string, string> = { social: "Social", ads: "Ads", crm: "CRM", funnel: "Social → CRM", competitors: "Competitors" };
const n = (v: unknown) => (v === null || v === undefined ? "-" : Number(v).toLocaleString("en-NG"));
const p = (v: unknown) => (v === null || v === undefined ? "-" : `${v}%`);
const ngn = (v: unknown) => (v === null || v === undefined ? "-" : `₦${Number(v).toLocaleString("en-NG")}`);
const err = (e: unknown, fallback: string) => (e as ApiError).problem?.title ?? fallback;

export function Insights() {
  const { toast } = useApp();
  const [days, setDays] = useState(30);
  const [g, setG] = useState<Growth | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [focus, setFocus] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const load = (d = days) => api<Growth>("GET", `/v1/admin/growth?days=${d}`).then((r) => { setG(r); setReport((cur) => (cur && cur.id !== r.latest?.id ? cur : r.latest)); });
  useEffect(() => { load(); }, []);

  async function sync() {
    setBusy("sync");
    try {
      const r = await api<{ posts: number; failed: number; followers: number }>("POST", "/v1/admin/growth/sync");
      toast(r.posts + r.followers ? `Updated ${r.posts} post${r.posts === 1 ? "" : "s"} and ${r.followers} follower count${r.followers === 1 ? "" : "s"}${r.failed ? `; ${r.failed} couldn't be read` : ""}` : "Nothing to update: results are read from connected accounts for posts from the last 30 days");
      await load();
    } catch (e) { toast(err(e, "Couldn't read the platforms")); } finally { setBusy(null); }
  }
  async function generate() {
    setBusy("report");
    try {
      const r = await api<Report>("POST", "/v1/admin/growth/insights", { days, focus: focus.trim() || undefined });
      setReport(r); setFocus("");
      toast(r.source === "ai" ? "Claude's report is ready" : "Report ready (built-in rules: Claude isn't switched on)");
      load();
    } catch (e) { toast(err(e, "Couldn't write the report")); } finally { setBusy(null); }
  }
  async function decide(a: Action, decision: "apply" | "dismiss") {
    setBusy(a.id);
    try {
      const r = await api<{ status: Action["status"]; result?: string }>("POST", `/v1/admin/growth/actions/${a.id}/${decision}`);
      setReport((cur) => cur && { ...cur, actions: cur.actions.map((x) => (x.id === a.id ? { ...x, status: r.status, result: r.result ?? x.result } : x)) });
      toast(decision === "apply" ? r.result ?? "Done" : "Dismissed");
    } catch (e) {
      const msg = err(e, "Couldn't do that");
      setReport((cur) => cur && { ...cur, actions: cur.actions.map((x) => (x.id === a.id ? { ...x, status: "failed", result: msg } : x)) });
      toast(msg);
    } finally { setBusy(null); }
  }
  if (!g) return <Loading as="stats" />;
  const d = g.digest, s = d.social;
  const signups = d.funnel.reduce((t, r) => t + r.signups, 0);
  const engagements = s.byPlatform.reduce((t: number, r: Row) => t + r.engagements, 0), seen = s.byPlatform.reduce((t: number, r: Row) => t + r.impressions, 0);
  const won = d.crm.dealsBySource.reduce((t: number, r: Row) => t + r.wonValueNaira, 0);

  return (
    <div className="stack">
      <div className="row-between wrap">
        <p className="small muted">Results are read from the connected accounts every few hours{g.lastSyncAt ? ` (last ${when(g.lastSyncAt)})` : ""}. Links in posts, ads and CRM messages are tracked, so sign-ups and deals can be traced back to them. Claude only sees totals, never names or contact details.</p>
        <span className="row gap-sm">
          <select className="input auto" aria-label="Period" value={days} onChange={(e) => { const v = Number(e.target.value); setDays(v); load(v); }}>
            <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
          </select>
          <button className="btn sm" disabled={busy === "sync"} onClick={sync}>{busy === "sync" ? "Reading…" : "Refresh results"}</button>
        </span>
      </div>
      {g.readErrors.length > 0 && <p className="banner warn small">Couldn't read results from {g.readErrors.map((e) => `${PLATFORM[e.platform] ?? e.platform} (${e.error})`).join("; ")}. Reconnect the account in Channels so it can read insights.</p>}

      <div className="tile-grid">
        <div className="tile card"><span className="mono tile-v sm">{n(s.published)}</span><span className="small muted">Posts published</span></div>
        <div className="tile card"><span className="mono tile-v sm">{n(seen)}</span><span className="small muted">Impressions</span></div>
        <div className="tile card"><span className="mono tile-v sm">{seen ? p(Math.round((engagements / seen) * 1000) / 10) : "-"}</span><span className="small muted">Engagement rate</span></div>
        <div className="tile card"><span className="mono tile-v sm">{n(s.trackedClicks)}</span><span className="small muted">Link clicks (tracked)</span></div>
        <div className="tile card"><span className="mono tile-v sm">{n(signups)}</span><span className="small muted">Sign-ups</span></div>
        <div className="tile card"><span className="mono tile-v sm">{ngn(won)}</span><span className="small muted">Won deal value</span></div>
      </div>

      <section className="card stack">
        <div className="row-between wrap">
          <h2>{g.aiEnabled ? "Claude's report" : "Report"}</h2>
          {g.history.length > 1 && (
            <select className="input auto" aria-label="Earlier reports" value={report?.id ?? ""} onChange={(e) => api<Report>("GET", `/v1/admin/growth/insights/${e.target.value}`).then(setReport)}>
              {g.history.map((h) => <option key={h.id} value={h.id}>{new Date(h.createdAt).toLocaleDateString("en-NG", { day: "numeric", month: "short" })} · {h.periodDays} days · {h.source === "ai" ? "Claude" : "Rules"}</option>)}
            </select>
          )}
        </div>
        {!g.aiEnabled && <p className="banner info small">Claude isn't switched on (ANTHROPIC_API_KEY), so reports come from built-in rules. With Claude on, reports read every number together, compare competitors, and you can ask a question.</p>}
        <div className="grid2">
          <label className="field"><span>{g.aiEnabled ? "Ask Claude about something (optional)" : "Focus (used when Claude is on)"}</span>
            <textarea className="input" rows={2} maxLength={500} value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="e.g. Which channel brings hirers who fund jobs? Why are LinkedIn posts quiet?" />
          </label>
          <div className="stack-sm" style={{ alignSelf: "end" }}>
            <button className="btn primary" disabled={busy === "report"} onClick={generate}>{busy === "report" ? (g.aiEnabled ? "Claude is reading the numbers…" : "Writing…") : `Write a report on the last ${days} days`}</button>
            <span className="small muted">Nothing changes until you approve an action.</span>
          </div>
        </div>
        {report ? <ReportView r={report} busy={busy} onDecide={decide} /> : <p className="muted small">No report yet.</p>}
      </section>

      <section className="stack-sm">
        <h2>Social → CRM: where people come from</h2>
        <p className="small muted">Each traffic source followed through: link clicks, sign-ups, verified workers, hirers who funded a job, CRM contacts and won deals. "direct / unknown" is everyone who came without a tracked link.</p>
        <Table rows={d.funnel} empty="No tracked traffic yet." cols={[
          ["Source", (r) => r.source], ["Clicks", (r) => n(r.clicks), 1], ["Sign-ups", (r) => n(r.signups), 1], ["Per click", (r) => p(r.signupsPerClick), 1],
          ["Verified", (r) => n(r.verified), 1], ["Funded hirers", (r) => n(r.fundedHirers), 1], ["CRM contacts", (r) => n(r.crmContacts), 1], ["Deals", (r) => n(r.deals), 1], ["Won", (r) => ngn(r.wonValueNaira), 1],
        ]} />
      </section>

      <section className="stack-sm">
        <h2>Posts</h2>
        <div className="grid2">
          <Table title="By platform" rows={s.byPlatform} empty="No posts yet." cols={[["Platform", (r) => PLATFORM[r.platform] ?? r.platform], ["Posts", (r) => n(r.posts), 1], ["Impr.", (r) => n(r.impressions), 1], ["Eng. rate", (r) => p(r.engagementRate), 1], ["Clicks", (r) => n(r.clicks), 1]]} />
          <Table title="By content type" rows={s.byContentType} empty="No posts yet." cols={[["Type", (r) => r.label], ["Posts", (r) => n(r.posts), 1], ["Avg eng.", (r) => n(r.avgEngagements), 1], ["Eng. rate", (r) => p(r.engagementRate), 1], ["Clicks/post", (r) => n(r.clicksPerPost), 1]]} />
          <Table title="By time (Lagos)" rows={[...s.byHour].sort((a: Row, b: Row) => a.hour.localeCompare(b.hour))} empty="No posts yet." cols={[["Hour", (r) => r.hour], ["Posts", (r) => n(r.posts), 1], ["Avg eng.", (r) => n(r.avgEngagements), 1], ["Clicks/post", (r) => n(r.clicksPerPost), 1]]} />
          <Table title="Followers" rows={s.followers} empty="Read once a day from connected accounts." cols={[["Platform", (r) => PLATFORM[r.platform] ?? r.platform], ["Followers", (r) => n(r.followers), 1], ["Change", (r) => (r.change === null ? "-" : `${r.change > 0 ? "+" : ""}${n(r.change)}`), 1]]} />
        </div>
        {s.top.length > 0 && <Table title="Best posts" rows={s.top} cols={[["Post", (r) => <span className="small">{r.caption}</span>], ["Where", (r) => `${PLATFORM[r.platform] ?? r.platform} · ${r.weekday} ${r.hour}`], ["Impr.", (r) => n(r.impressions), 1], ["Eng.", (r) => n(r.engagements), 1], ["Clicks", (r) => n(r.clicks), 1]]} />}
      </section>

      <div className="grid2">
        <section className="stack-sm">
          <h2>Ads</h2>
          <Table rows={d.ads} empty="No campaigns in the Ads tab yet." cols={[["Campaign", (r) => <>{r.name} <span className="small muted">{r.status}</span></>], ["Spend", (r) => ngn(r.spendNaira), 1], ["CTR", (r) => p(r.ctr), 1], ["Per result", (r) => ngn(r.costPerResultNaira), 1], ["Tracked clicks", (r) => n(r.trackedClicks), 1], ["Sign-ups", (r) => n(r.signups), 1]]} />
        </section>
        <section className="stack-sm">
          <h2>CRM messages</h2>
          <Table rows={d.crm.byChannel} empty="No CRM messages sent in this period." cols={[["Channel", (r) => `${r.channel} · ${r.via}`], ["Sent", (r) => n(r.sent), 1], ["Opened", (r) => p(r.openRate), 1], ["Clicked", (r) => p(r.clickRate), 1], ["Replied", (r) => p(r.replyRate), 1], ["Unsub.", (r) => p(r.unsubscribeRate), 1]]} />
          <Table title="Deals by contact source" rows={d.crm.dealsBySource} empty="No deals yet." cols={[["Source", (r) => r.source], ["Open", (r) => `${n(r.open)} · ${ngn(r.openValueNaira)}`, 1], ["Won", (r) => `${n(r.won)} · ${ngn(r.wonValueNaira)}`, 1], ["Lost", (r) => n(r.lost), 1]]} />
        </section>
      </div>

      <Competitors list={g.competitors} onChange={() => load()} />
    </div>
  );
}

function ReportView({ r, busy, onDecide }: { r: Report; busy: string | null; onDecide: (a: Action, d: "apply" | "dismiss") => void }) {
  return (
    <div className="stack">
      <p className="small muted">{r.source === "ai" ? "Claude" : "Built-in rules"} · last {r.periodDays} days · {when(r.createdAt)}{r.auto ? " · weekly" : ""}{r.focus ? ` · “${r.focus}”` : ""}</p>
      <p><b>{r.summary}</b></p>
      {r.highlights.length > 0 && <div className="tile-grid">{r.highlights.map((h, i) => <div key={i} className="tile card"><b className="small">{h.title}</b><span className="small muted">{h.detail}</span></div>)}</div>}
      {r.findings.length > 0 && (
        <div className="stack-sm">
          <h3>Findings</h3>
          {r.findings.map((f, i) => (
            <div key={i} className="insight-finding">
              <span className="chips"><span className="chip">{AREA[f.area] ?? f.area}</span><span className={`chip ${f.confidence === "high" ? "ok" : f.confidence === "low" ? "warn" : "info"}`}>{f.confidence} confidence</span></span>
              <b>{f.title}</b>
              <span className="small">{f.detail}</span>
              <span className="small muted mono">{f.evidence}</span>
            </div>
          ))}
        </div>
      )}
      {r.actions.length > 0 && (
        <div className="stack-sm">
          <h3>Suggested actions</h3>
          {r.actions.map((a) => (
            <article key={a.id} className={`card stack-sm insight-action ${a.status}`}>
              <div className="row-between wrap">
                <span><span className="chip">{ACTION[a.type] ?? a.type}</span> <b>{a.title}</b></span>
                {a.status === "pending" || a.status === "failed" || a.status === "working" ? (
                  <span className="row gap-sm">
                    <button className="btn sm" disabled={busy === a.id} onClick={() => onDecide(a, "dismiss")}>Dismiss</button>
                    <button className="btn primary sm" disabled={busy === a.id} onClick={() => onDecide(a, "apply")}>{busy === a.id ? "Working…" : a.type === "advice" ? "Mark done" : a.status === "failed" ? "Try again" : "Approve"}</button>
                  </span>
                ) : <span className={`chip ${a.status === "applied" ? "ok" : ""}`}>{a.status === "applied" ? "Done" : "Dismissed"}</span>}
              </div>
              <span className="small">{a.why}{a.impact ? <span className="muted"> · Expected: {a.impact}</span> : null}</span>
              {describeParams(a) && <span className="small muted">{describeParams(a)}</span>}
              {a.result && <span className={`small ${a.status === "failed" ? "danger-text" : "muted"}`}>{a.status === "failed" ? "Couldn't do it: " : "→ "}{a.result}</span>}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function describeParams(a: Action) {
  const x = a.params;
  switch (a.type) {
    case "generate_content": return `${x.count ?? 3} × ${x.contentType} for ${x.audience ?? "everyone"}${x.brief ? `: “${x.brief}”` : ""}. They arrive in the Kit library as "Needs approval".`;
    case "set_post_time": return `${PLATFORM[x.platform] ?? x.platform} daily posts at ${x.time} (Lagos)`;
    case "channel_setting": return `${PLATFORM[x.platform] ?? x.platform}: ${x.setting} ${x.value ? "on" : "off"}`;
    case "ad_budget": return `Daily budget → ₦${Number(x.dailyBudgetNaira).toLocaleString("en-NG")} in the plan; change it in the ad manager too.`;
    case "ad_status": return `Mark ${x.status} in the plan; change it in the ad manager too.`;
    case "crm_templates": return `${x.count ?? 2} × ${x.channel} templates for ${x.audience}${x.brief ? `: “${x.brief}”` : ""}. They arrive in CRM → Templates for approval.`;
    default: return "";
  }
}

function Table({ title, rows, cols, empty }: { title?: string; rows: Row[]; cols: [string, (r: Row) => React.ReactNode, 1?][]; empty?: string }) {
  return (
    <div className="stack-sm">
      {title && <h3>{title}</h3>}
      {rows.length === 0 ? <p className="small muted">{empty ?? "Nothing yet."}</p> : (
        <div className="table-wrap">
          <table className="admin-table">
            <thead><tr>{cols.map(([h, , num]) => <th key={h} className={num ? "num" : undefined}>{h}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(([h, f, num]) => <td key={h} className={num ? "num mono" : undefined}>{f(r)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const COMP_PLATFORMS = ["instagram", "youtube", "x", "facebook", "tiktok", "linkedin", "other"];
function Competitors({ list, onChange }: { list: Competitor[]; onChange: () => void }) {
  const { toast } = useApp();
  const blank = { name: "", platform: "instagram", handle: "", notes: "", followers: "", postsPerWeek: "" };
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState<string | null>(null);
  async function add() {
    try {
      const stats = f.followers || f.postsPerWeek ? { ...(f.followers ? { followers: Number(f.followers) } : {}), ...(f.postsPerWeek ? { postsPerWeek: Number(f.postsPerWeek) } : {}) } : undefined;
      const c = await api<Competitor>("POST", "/v1/admin/growth/competitors", { name: f.name.trim(), platform: f.platform, handle: f.handle.trim() || null, notes: f.notes.trim() || null, stats });
      setF(blank);
      toast(`${c.name} added. Posts that name them are flagged.`);
      if (c.canFetch && c.handle && !stats) await refresh(c); else onChange();
    } catch (e) { toast(err(e, "Couldn't add it")); }
  }
  async function refresh(c: Competitor) {
    setBusy(c.id);
    try { await api("POST", `/v1/admin/growth/competitors/${c.id}/refresh`); toast(`${c.name}: public numbers updated`); }
    catch (e) { toast(err(e, "Couldn't read their numbers")); } finally { setBusy(null); onChange(); }
  }
  async function remove(c: Competitor) {
    if (!confirm(`Stop tracking ${c.name}?`)) return;
    await api("DELETE", `/v1/admin/growth/competitors/${c.id}`); onChange();
  }
  const st = (c: Competitor, k: string) => (c.stats?.[k] ?? null);
  return (
    <section className="stack-sm">
      <h2>Competitors</h2>
      <p className="small muted">Public numbers only, read through official APIs with your own connected accounts (Instagram business accounts, YouTube, X, Facebook Pages) once a day, or entered by hand. Their names and handles are added to the brand check, so our posts never mention them.</p>
      {list.length > 0 && (
        <Table rows={list} cols={[
          ["Competitor", (c) => <><b>{c.name}</b> <span className="small muted">{PLATFORM[c.platform] ?? c.platform}{c.handle ? ` · ${c.handle}` : ""}</span>{c.notes && <div className="small muted">{c.notes}</div>}{c.statsError && <div className="small danger-text">{c.statsError}</div>}</>],
          ["Followers", (c) => n(st(c as Competitor, "followers")), 1], ["Posts/week", (c) => n(st(c as Competitor, "postsPerWeek")), 1], ["Avg likes", (c) => n(st(c as Competitor, "avgLikes")), 1],
          ["Eng. rate", (c) => p(st(c as Competitor, "engagementRate")), 1],
          ["Updated", (c) => <span className="small">{c.statsAt ? `${when(c.statsAt)} · ${c.statsSource === "manual" ? "by hand" : "API"}` : "-"}</span>],
          ["", (c) => <span className="row gap-sm">{c.canFetch && c.handle && <button className="btn sm" disabled={busy === c.id} onClick={() => refresh(c as Competitor)}>{busy === c.id ? "…" : "Refresh"}</button>}<button className="btn sm" aria-label={`Remove ${c.name}`} onClick={() => remove(c as Competitor)}>Remove</button></span>],
        ]} />
      )}
      <div className="card stack-sm">
        <h3>Track a competitor</h3>
        <div className="grid2">
          <label className="field"><span>Name</span><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="field"><span>Platform</span><select className="input" value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>{COMP_PLATFORMS.map((k) => <option key={k} value={k}>{PLATFORM[k]}</option>)}</select></label>
          <label className="field"><span>Handle</span><input className="input" value={f.handle} onChange={(e) => setF({ ...f, handle: e.target.value })} placeholder="@handle" /></label>
          <label className="field"><span>Followers (if entering by hand)</span><input className="input mono" inputMode="numeric" value={f.followers} onChange={(e) => setF({ ...f, followers: e.target.value.replace(/\D/g, "") })} /></label>
          <label className="field"><span>Posts a week (by hand)</span><input className="input mono" inputMode="decimal" value={f.postsPerWeek} onChange={(e) => setF({ ...f, postsPerWeek: e.target.value.replace(/[^\d.]/g, "") })} /></label>
          <label className="field"><span>What they do well, offers, gaps</span><input className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="e.g. Daily reels; referral bonus; slow payouts in reviews" /></label>
        </div>
        <button className="btn primary" disabled={f.name.trim().length < 2} onClick={add}>Add competitor</button>
      </div>
    </section>
  );
}
