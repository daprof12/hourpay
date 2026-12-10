import { useEffect, useState } from "react";
import { api, ApiError, naira, when } from "../api";
import { useApp } from "../App";
import { AdminPage } from "./AdminOps";

interface Channel { platform: string; label: string; media: string; limit: number; connected: boolean; manualOnly: boolean; enabled: boolean; autoPublish: boolean; dailyJobs: boolean; countdown: boolean; postTime: string }
interface Overview {
  autopilot: boolean; launchDate: string | null; daysToLaunch: number | null; ffmpeg: boolean; channels: Channel[]; counts: Record<string, number>;
  library: { key: string; title: string }[]; countdown: { days: number; theme: string }[]; categories: { slug: string; name: string }[];
}
interface Post {
  id: string; kind: string; platform: string; platformLabel: string; status: string; caption: string; link: string | null; media: string; hasVideo: boolean;
  video: { frames: { text: string; seconds: number }[]; voiceover: string; seconds: number } | null;
  imageUrl: string | null; videoUrl: string | null; scheduledAt: string; publishedAt: string | null; externalUrl: string | null; error: string | null; attempts: number; manual: boolean;
}
interface Campaign {
  id: string; name: string; platform: string; objective: string; status: string; dailyBudgetKobo: number; startsOn: string | null; endsOn: string | null; audience: string | null;
  spendKobo: number; impressions: number; clicks: number; results: number; ctr: number | null; costPerResultKobo: number | null; costPerClickKobo: number | null; notes: string | null;
}

const KIND: Record<string, string> = { daily_jobs: "Daily jobs", job: "Job", skill: "Skill spotlight", countdown: "Countdown", library: "Library", custom: "Custom" };
const STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: "Needs approval", cls: "warn" }, scheduled: { label: "Approved", cls: "info" }, publishing: { label: "Sending…", cls: "info" },
  published: { label: "Posted", cls: "ok" }, failed: { label: "Failed", cls: "danger" }, skipped: { label: "Skipped", cls: "" },
};
const xLen = (platform: string, t: string) => (platform === "x" ? t.replace(/https?:\/\/\S+/g, "x".repeat(23)).length : [...t].length);

/** Admin → Social: the daily autopilot, the approval queue, content creation, channels and ad campaigns (docs/19 §17). */
export function AdminSocial() {
  const { toast } = useApp();
  const [o, setO] = useState<Overview | null>(null);
  const [tab, setTab] = useState<"queue" | "create" | "channels" | "ads">("queue");
  const [busy, setBusy] = useState(false);
  const load = () => api<Overview>("GET", "/v1/admin/social").then(setO);
  useEffect(() => { load(); }, []);
  async function runNow() {
    setBusy(true);
    try {
      const r = await api<{ created: number; jobs?: number }>("POST", "/v1/admin/social/autopilot/run");
      toast(r.created ? `${r.created} post${r.created === 1 ? "" : "s"} queued from ${r.jobs ?? 0} open jobs` : r.jobs === 0 ? "No open jobs to post today" : "Today's posts are already in the queue");
      setTab("queue");
      load();
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't run the autopilot"); } finally { setBusy(false); }
  }
  if (!o) return <AdminPage title="Social"><p className="muted">Loading…</p></AdminPage>;
  const connected = o.channels.filter((c) => c.connected).length;

  return (
    <AdminPage title="Social" sub="Daily jobs on every channel, the launch countdown, brand cards, videos and ads. Plan: docs/19-go-to-market.md"
      actions={<button className="btn primary" disabled={busy} onClick={runNow}>{busy ? "Running…" : "Run today's autopilot"}</button>}>
      <div className="tile-grid">
        <div className="tile card"><span className="mono tile-v sm">{o.counts.draft ?? 0}</span><span className="small muted">Need approval</span></div>
        <div className="tile card"><span className="mono tile-v sm">{o.counts.scheduled ?? 0}</span><span className="small muted">Approved, waiting</span></div>
        <div className="tile card"><span className="mono tile-v sm">{o.counts.failed ?? 0}</span><span className="small muted">Failed</span></div>
        <div className="tile card"><span className="mono tile-v sm">{o.counts.published ?? 0}</span><span className="small muted">Posted</span></div>
        <div className="tile card"><span className="mono tile-v sm">{connected}/{o.channels.length}</span><span className="small muted">Channels connected</span></div>
        <div className="tile card"><span className="mono tile-v sm">{o.daysToLaunch === null ? "-" : o.daysToLaunch < 0 ? "Live" : o.daysToLaunch}</span><span className="small muted">{o.launchDate ? `Days to launch (${o.launchDate})` : "Set LAUNCH_DATE for the countdown"}</span></div>
      </div>
      {!o.autopilot && <p className="banner warn small">The autopilot is off (SOCIAL_AUTOPILOT=false). You can still run it by hand.</p>}
      {connected === 0 && <p className="banner info small">No platform is connected yet, so every post is <b>manual</b>: copy the caption, download the card, post it, then mark it as posted. Add each platform's token to the API's <code>.env</code> to publish automatically.</p>}
      <div className="seg" role="tablist" aria-label="Social sections">
        {([["queue", "Queue"], ["create", "Create"], ["channels", "Channels"], ["ads", "Ads"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === "queue" && <Queue overview={o} onChange={load} />}
      {tab === "create" && <Create overview={o} onDone={() => { setTab("queue"); load(); }} />}
      {tab === "channels" && <Channels overview={o} onChange={load} />}
      {tab === "ads" && <Ads />}
    </AdminPage>
  );
}

function Queue({ overview, onChange }: { overview: Overview; onChange: () => void }) {
  const [status, setStatus] = useState("draft");
  const [platform, setPlatform] = useState("");
  const [posts, setPosts] = useState<Post[] | null>(null);
  const load = () => {
    const p = new URLSearchParams();
    if (status) p.set("status", status);
    if (platform) p.set("platform", platform);
    api<Post[]>("GET", `/v1/admin/social/posts?${p}`).then(setPosts);
  };
  useEffect(() => { load(); }, [status, platform]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { load(); onChange(); };
  return (
    <div className="stack">
      <div className="row wrap">
        <select className="input auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="draft">Needs approval</option><option value="scheduled">Approved</option><option value="failed">Failed</option>
          <option value="published">Posted</option><option value="skipped">Skipped</option><option value="">All</option>
        </select>
        <select className="input auto" value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Platform">
          <option value="">All platforms</option>
          {overview.channels.map((c) => <option key={c.platform} value={c.platform}>{c.label}</option>)}
        </select>
        {status === "draft" && posts && posts.length > 1 && <ApproveAll posts={posts} onDone={refresh} />}
      </div>
      {posts === null && <p className="muted">Loading…</p>}
      {posts?.length === 0 && <p className="muted">Nothing here. {status === "draft" ? "Run today's autopilot or create a post." : ""}</p>}
      <div className="social-grid">
        {posts?.map((p) => <PostCard key={p.id} post={p} limit={overview.channels.find((c) => c.platform === p.platform)?.limit ?? 5000} ffmpeg={overview.ffmpeg} onChange={refresh} />)}
      </div>
    </div>
  );
}

function ApproveAll({ posts, onDone }: { posts: Post[]; onDone: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn secondary" disabled={busy} onClick={async () => {
      if (!window.confirm(`Approve all ${posts.length} posts? Connected channels will publish them when they're due.`)) return;
      setBusy(true);
      for (const p of posts) await api("PATCH", `/v1/admin/social/posts/${p.id}`, { action: "approve" }).catch(() => {});
      setBusy(false);
      toast(`${posts.length} posts approved`);
      onDone();
    }}>{busy ? "Approving…" : `Approve all ${posts.length}`}</button>
  );
}

function PostCard({ post, limit, ffmpeg, onChange }: { post: Post; limit: number; ffmpeg: boolean; onChange: () => void }) {
  const { toast } = useApp();
  const [caption, setCaption] = useState(post.caption);
  const [busy, setBusy] = useState<string | null>(null);
  const [showVideo, setShowVideo] = useState(false);
  const editable = ["draft", "scheduled", "failed"].includes(post.status);
  const len = xLen(post.platform, caption);
  const changed = caption !== post.caption;
  const st = STATUS[post.status] ?? { label: post.status, cls: "" };
  async function act(label: string, fn: () => Promise<any>, ok: string) {
    setBusy(label);
    try {
      const r = await fn();
      if (r?.publishError) toast(`Not posted: ${r.publishError}`); else toast(ok);
      onChange();
    } catch (e) { toast((e as ApiError).problem?.title ?? "That didn't work"); } finally { setBusy(null); }
  }
  const save = () => api("PATCH", `/v1/admin/social/posts/${post.id}`, { caption });
  return (
    <article className="card stack-sm social-post">
      <div className="row-between">
        <span className="row wrap" style={{ gap: 6 }}>
          <b>{post.platformLabel}</b><span className="chip">{KIND[post.kind] ?? post.kind}</span>
          <span className={`chip ${st.cls}`}>{st.label}</span>
          {post.manual && editable && <span className="chip" title="No token for this platform: post it by hand">Manual</span>}
        </span>
        <span className="small muted">{post.publishedAt ? `Posted ${when(post.publishedAt)}` : when(post.scheduledAt)}</span>
      </div>
      {post.imageUrl && <a href={post.imageUrl} target="_blank" rel="noreferrer"><img className="social-img" src={post.imageUrl} alt={`${KIND[post.kind] ?? "Post"} card for ${post.platformLabel}`} loading="lazy" /></a>}
      {post.hasVideo && (
        <div className="stack-sm">
          <button className="linklike small" onClick={() => setShowVideo((v) => !v)}>{showVideo ? "Hide" : "Show"} video storyboard ({post.video?.seconds}s)</button>
          {showVideo && post.video && (
            <div className="small stack-sm">
              <ol className="small">{post.video.frames.map((f, i) => <li key={i}>{f.text.replace(/\n/g, " · ")} <span className="muted">({f.seconds}s)</span></li>)}</ol>
              <p className="muted"><b>Voice-over:</b> {post.video.voiceover}</p>
              {ffmpeg ? <a className="btn ghost sm" href={post.videoUrl!} target="_blank" rel="noreferrer" download>Download video (9:16 MP4)</a> : <p className="muted">Install ffmpeg on the server to make the video.</p>}
            </div>
          )}
        </div>
      )}
      <label className="field">
        <span className="row-between"><span>Caption</span><span className={`small mono ${len > limit ? "err" : "muted"}`}>{len}/{limit}</span></span>
        <textarea className="input" rows={Math.min(12, Math.max(4, caption.split("\n").length + 1))} value={caption} readOnly={!editable} onChange={(e) => setCaption(e.target.value)} />
      </label>
      {post.error && <p className="banner danger small">Last try failed{post.attempts ? ` (${post.attempts}/3)` : ""}: {post.error}</p>}
      {post.externalUrl && <a className="small" href={post.externalUrl} target="_blank" rel="noreferrer">View the post ↗</a>}
      <div className="row wrap">
        <button className="btn ghost sm" onClick={() => navigator.clipboard.writeText(caption).then(() => toast("Caption copied"))}>Copy caption</button>
        {post.imageUrl && <a className="btn ghost sm" href={post.imageUrl} download={`hourpay-${post.platform}-${post.kind}.jpg`}>Download card</a>}
        {changed && editable && <button className="btn secondary sm" disabled={!!busy || len > limit} onClick={() => act("save", save, "Caption saved")}>Save caption</button>}
        {post.status === "draft" && <button className="btn primary sm" disabled={!!busy || len > limit} onClick={() => act("approve", async () => { if (changed) await save(); return api("PATCH", `/v1/admin/social/posts/${post.id}`, { action: "approve" }); }, post.manual ? "Approved. Post it by hand, then mark it as posted" : "Approved. It goes out when it's due")}>Approve</button>}
        {post.status === "failed" && <button className="btn secondary sm" disabled={!!busy} onClick={() => act("retry", () => api("PATCH", `/v1/admin/social/posts/${post.id}`, { action: "retry" }), "Queued to try again")}>Try again</button>}
        {editable && !post.manual && <button className="btn secondary sm" disabled={!!busy || len > limit} onClick={() => act("publish", async () => { if (changed) await save(); return api("POST", `/v1/admin/social/posts/${post.id}/publish`); }, `Posted to ${post.platformLabel}`)}>{busy === "publish" ? "Posting…" : "Post now"}</button>}
        {editable && post.manual && <button className="btn secondary sm" disabled={!!busy} onClick={() => {
          const url = window.prompt(`Paste the link to the ${post.platformLabel} post (optional)`) ?? undefined;
          act("posted", () => api("POST", `/v1/admin/social/posts/${post.id}/posted`, url ? { url } : {}), "Marked as posted");
        }}>Mark as posted</button>}
        {post.status === "scheduled" && <button className="btn ghost sm" disabled={!!busy} onClick={() => act("unapprove", () => api("PATCH", `/v1/admin/social/posts/${post.id}`, { action: "unapprove" }), "Moved back to approval")}>Unapprove</button>}
        {editable && <button className="btn ghost sm" disabled={!!busy} onClick={() => act("skip", () => api("PATCH", `/v1/admin/social/posts/${post.id}`, { action: "skip" }), "Skipped")}>Skip</button>}
      </div>
    </article>
  );
}

function Create({ overview, onDone }: { overview: Overview; onDone: () => void }) {
  const { toast } = useApp();
  const enabled = overview.channels.filter((c) => c.enabled).map((c) => c.platform);
  const [kind, setKind] = useState("library");
  const [platforms, setPlatforms] = useState<string[]>(enabled);
  const [key, setKey] = useState(overview.library[0]?.key ?? "");
  const [category, setCategory] = useState(overview.categories[0]?.slug ?? "");
  const [days, setDays] = useState(30);
  const [jobId, setJobId] = useState("");
  const [jobs, setJobs] = useState<{ id: string; title: string; area: string; category_name?: string; categoryName?: string }[] | null>(null);
  const [caption, setCaption] = useState("");
  const [link, setLink] = useState("");
  const [approve, setApprove] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (kind === "job" && !jobs) api<any[]>("GET", "/v1/admin/jobs?status=live").then((l) => { setJobs(l); if (l[0]) setJobId(l[0].id); }).catch(() => setJobs([]));
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const preview = kind === "library" ? `/v1/social/preview/library/${key}` : kind === "countdown" ? `/v1/social/preview/countdown/${days}` : null;
  async function submit() {
    setBusy(true);
    try {
      const body: Record<string, unknown> = { kind, platforms, approve };
      if (kind === "library") body.key = key;
      if (kind === "skill") body.category = category;
      if (kind === "countdown") body.days = days;
      if (kind === "job") body.jobId = jobId;
      if (kind === "custom") { body.caption = caption; if (link) body.link = link; }
      const r = await api<Post[]>("POST", "/v1/admin/social/posts", body);
      toast(`${r.length} post${r.length === 1 ? "" : "s"} added to the queue`);
      onDone();
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't create the posts"); } finally { setBusy(false); }
  }
  return (
    <div className="card stack">
      <label className="field"><span>What to post</span>
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="library">From the content library (problem, solution, manifesto, stats…)</option>
          <option value="skill">Skill spotlight</option>
          <option value="job">One open job</option>
          <option value="daily_jobs">Today's jobs digest (all open jobs)</option>
          <option value="countdown">Countdown day</option>
          <option value="custom">Write my own</option>
        </select>
      </label>
      {kind === "library" && (
        <label className="field"><span>Post</span>
          <select className="input" value={key} onChange={(e) => setKey(e.target.value)}>{overview.library.map((l) => <option key={l.key} value={l.key}>{l.title}</option>)}</select>
        </label>
      )}
      {kind === "skill" && (
        <label className="field"><span>Skill</span>
          <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>{overview.categories.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</select>
        </label>
      )}
      {kind === "countdown" && (
        <label className="field"><span>Day</span>
          <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[...overview.countdown].reverse().map((c) => <option key={c.days} value={c.days}>{c.days === 0 ? "Launch day" : `T-${c.days}`} · {c.theme}</option>)}
          </select>
        </label>
      )}
      {kind === "job" && (
        <label className="field"><span>Job</span>
          {jobs === null ? <span className="muted small">Loading jobs…</span> : jobs.length === 0 ? <span className="muted small">No live jobs.</span> : (
            <select className="input" value={jobId} onChange={(e) => setJobId(e.target.value)}>{jobs.map((j) => <option key={j.id} value={j.id}>{j.title} · {j.area}</option>)}</select>
          )}
        </label>
      )}
      {kind === "custom" && (
        <>
          <label className="field"><span>Caption</span><textarea className="input" rows={5} value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Build log: this week we shipped…" /></label>
          <label className="field"><span>Link (optional)</span><input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" /></label>
          <p className="small muted">Never post a statistic without its source, or an earnings promise. See the guardrails in docs/19 §6.</p>
        </>
      )}
      {preview && <img className="social-img sm" src={preview} alt="Card preview" />}
      <fieldset className="stack-sm">
        <legend className="small strong">Platforms</legend>
        <div className="chips">
          {overview.channels.map((c) => (
            <label key={c.platform} className="check">
              <input type="checkbox" checked={platforms.includes(c.platform)} onChange={(e) => setPlatforms((cur) => (e.target.checked ? [...cur, c.platform] : cur.filter((p) => p !== c.platform)))} />
              <span>{c.label}{c.connected ? "" : " (manual)"}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="check"><input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} /><span>Approve straight away (connected channels post it at once)</span></label>
      <button className="btn primary" disabled={busy || platforms.length === 0 || (kind === "custom" && caption.trim().length < 3) || (kind === "job" && !jobId)} onClick={submit}>
        {busy ? "Creating…" : `Create ${platforms.length} post${platforms.length === 1 ? "" : "s"}`}
      </button>
    </div>
  );
}

function Channels({ overview, onChange }: { overview: Overview; onChange: () => void }) {
  const { toast } = useApp();
  async function set(platform: string, patch: Partial<Channel>) {
    try { await api("PUT", `/v1/admin/social/channels/${platform}`, patch); onChange(); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); }
  }
  return (
    <div className="card stack">
      <p className="small muted">The autopilot runs every morning after each channel's post time (Lagos). <b>Auto-publish</b> skips approval, so turn it on only once you trust a channel's posts. A channel without a token is manual.</p>
      <div className="table-wrap">
        <table className="admin-table">
          <thead><tr><th>Channel</th><th>Status</th><th>On</th><th>Daily jobs</th><th>Countdown</th><th>Auto-publish</th><th>Post time</th></tr></thead>
          <tbody>
            {overview.channels.map((c) => (
              <tr key={c.platform}>
                <td><b>{c.label}</b><div className="small muted">{c.media === "video" ? "Video (9:16)" : "Image + caption"} · {c.limit} chars</div></td>
                <td>{c.connected ? <span className="chip ok">Connected</span> : <span className="chip" title={c.manualOnly ? "No API for this platform" : "Add the token to .env"}>{c.manualOnly ? "Manual only" : "Manual"}</span>}</td>
                <td><input type="checkbox" aria-label={`${c.label} on`} checked={c.enabled} onChange={(e) => set(c.platform, { enabled: e.target.checked })} /></td>
                <td><input type="checkbox" aria-label={`${c.label} daily jobs`} checked={c.dailyJobs} onChange={(e) => set(c.platform, { dailyJobs: e.target.checked })} /></td>
                <td><input type="checkbox" aria-label={`${c.label} countdown`} checked={c.countdown} onChange={(e) => set(c.platform, { countdown: e.target.checked })} /></td>
                <td><input type="checkbox" aria-label={`${c.label} auto-publish`} checked={c.autoPublish} disabled={c.manualOnly} onChange={(e) => set(c.platform, { autoPublish: e.target.checked })} /></td>
                <td><input className="input auto mono" type="time" aria-label={`${c.label} post time`} defaultValue={c.postTime} onBlur={(e) => e.target.value !== c.postTime && set(c.platform, { postTime: e.target.value })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const AD_PLATFORMS = [["meta", "Meta (Facebook + Instagram)"], ["tiktok", "TikTok"], ["google", "Google Search"], ["youtube", "YouTube"], ["linkedin", "LinkedIn"], ["x", "X"], ["snapchat", "Snapchat"]];
const OBJECTIVES = [["awareness", "Awareness / waitlist"], ["workers", "Verified workers"], ["hirers", "Funded hirers"], ["students", "Students"], ["retarget", "Retargeting"]];

function Ads() {
  const { toast } = useApp();
  const [list, setList] = useState<Campaign[] | null>(null);
  const [f, setF] = useState({ name: "", platform: "meta", objective: "workers", budget: "", audience: "", startsOn: "", endsOn: "" });
  const [edit, setEdit] = useState<Record<string, Record<string, string>>>({});
  const load = () => api<Campaign[]>("GET", "/v1/admin/social/campaigns").then(setList);
  useEffect(() => { load(); }, []);
  async function create() {
    try {
      await api("POST", "/v1/admin/social/campaigns", {
        name: f.name, platform: f.platform, objective: f.objective, dailyBudgetKobo: Math.round(Number(f.budget || 0) * 100),
        audience: f.audience || null, startsOn: f.startsOn || null, endsOn: f.endsOn || null,
      });
      setF({ ...f, name: "", budget: "", audience: "" });
      toast("Campaign added");
      load();
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't add it"); }
  }
  async function save(c: Campaign, patch: Record<string, unknown>) {
    try { await api("PATCH", `/v1/admin/social/campaigns/${c.id}`, patch); setEdit((e) => ({ ...e, [c.id]: {} })); load(); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); }
  }
  const total = (list ?? []).reduce((t, c) => ({ spend: t.spend + c.spendKobo, results: t.results + c.results }), { spend: 0, results: 0 });
  return (
    <div className="stack">
      <p className="small muted">Plan and track paid campaigns here; create the ads themselves in each Ads Manager. Use the approved cards from the queue as creatives. Kill an ad set over 2× its target cost after ₦50,000; double the winners (docs/19 §14).</p>
      {list && list.length > 0 && (
        <div className="tile-grid">
          <div className="tile card"><span className="mono tile-v sm">{naira(total.spend)}</span><span className="small muted">Spent</span></div>
          <div className="tile card"><span className="mono tile-v sm">{total.results}</span><span className="small muted">Results</span></div>
          <div className="tile card"><span className="mono tile-v sm">{total.results ? naira(Math.round(total.spend / total.results)) : "-"}</span><span className="small muted">Cost per result</span></div>
        </div>
      )}
      {list?.map((c) => {
        const e = edit[c.id] ?? {};
        const v = (k: keyof Campaign, scale = 1) => e[k as string] ?? String(Number(c[k]) / scale);
        return (
          <article key={c.id} className="card stack-sm">
            <div className="row-between">
              <span><b>{c.name}</b> <span className="chip">{AD_PLATFORMS.find((p) => p[0] === c.platform)?.[1] ?? c.platform}</span> <span className="chip">{OBJECTIVES.find((o) => o[0] === c.objective)?.[1]}</span></span>
              <select className="input auto" value={c.status} aria-label="Campaign status" onChange={(ev) => save(c, { status: ev.target.value })}>
                <option value="draft">Draft</option><option value="active">Active</option><option value="paused">Paused</option><option value="ended">Ended</option>
              </select>
            </div>
            <p className="small muted">{naira(c.dailyBudgetKobo)}/day{c.startsOn ? ` · ${c.startsOn} → ${c.endsOn ?? "open"}` : ""}{c.audience ? ` · ${c.audience}` : ""}</p>
            <div className="ad-metrics">
              {([["spendKobo", "Spend (₦)", 100], ["impressions", "Impressions", 1], ["clicks", "Clicks", 1], ["results", "Results", 1]] as const).map(([k, l, scale]) => (
                <label key={k} className="field"><span className="small">{l}</span>
                  <input className="input mono" inputMode="numeric" value={v(k, scale)} onChange={(ev) => setEdit((x) => ({ ...x, [c.id]: { ...e, [k]: ev.target.value.replace(/[^\d.]/g, "") } }))} />
                </label>
              ))}
            </div>
            <div className="row-between">
              <span className="small">
                CTR <b className="mono">{c.ctr === null ? "-" : `${(c.ctr * 100).toFixed(2)}%`}</b> · CPC <b className="mono">{c.costPerClickKobo === null ? "-" : naira(c.costPerClickKobo)}</b> · Cost per result <b className="mono">{c.costPerResultKobo === null ? "-" : naira(c.costPerResultKobo)}</b>
              </span>
              {Object.keys(e).length > 0 && <button className="btn primary sm" onClick={() => save(c, {
                ...(e.spendKobo !== undefined ? { spendKobo: Math.round(Number(e.spendKobo) * 100) } : {}),
                ...(e.impressions !== undefined ? { impressions: Number(e.impressions) } : {}),
                ...(e.clicks !== undefined ? { clicks: Number(e.clicks) } : {}),
                ...(e.results !== undefined ? { results: Number(e.results) } : {}),
              })}>Save results</button>}
            </div>
          </article>
        );
      })}
      <div className="card stack">
        <h2>New campaign</h2>
        <label className="field"><span>Name</span><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Yaba workers: skill cards" /></label>
        <div className="grid2">
          <label className="field"><span>Platform</span><select className="input" value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>{AD_PLATFORMS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="field"><span>Objective</span><select className="input" value={f.objective} onChange={(e) => setF({ ...f, objective: e.target.value })}>{OBJECTIVES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="field"><span>Daily budget (₦)</span><input className="input mono" inputMode="numeric" value={f.budget} onChange={(e) => setF({ ...f, budget: e.target.value.replace(/\D/g, "") })} placeholder="20000" /></label>
          <label className="field"><span>Audience</span><input className="input" value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })} placeholder="Yaba + 10 km, 18–35, construction" /></label>
          <label className="field"><span>Starts</span><input className="input" type="date" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></label>
          <label className="field"><span>Ends</span><input className="input" type="date" value={f.endsOn} min={f.startsOn || undefined} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></label>
        </div>
        <button className="btn primary" disabled={f.name.trim().length < 2} onClick={create}>Add campaign</button>
      </div>
    </div>
  );
}
