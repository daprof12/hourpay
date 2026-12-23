import { useEffect, useState } from "react";
import { Loading } from "../Loading";
import { api, ApiError, moneyIn, when } from "../api";
import { useApp } from "../App";
import { AdminPage } from "./AdminOps";
import { Insights } from "./AdminInsights";
import { CanvaConnection, DesignEditor, type Card, type CustomMedia, type EditorInfo, type Video } from "./DesignEditor";

// Ad spend is Hourpay's own money, kept in naira.
const naira = moneyIn("NG");

interface Channel {
  platform: string; label: string; media: string; limit: number; connected: boolean; manualOnly: boolean; enabled: boolean; autoPublish: boolean; dailyJobs: boolean; countdown: boolean; postTime: string;
  account: { id: string | null; name: string | null; method: string; connectedAt: string | null; expiresAt: string | null; checkedAt: string | null; lastError: string | null; source: "app" | "env" } | null;
  canSignIn: boolean; tokenFields: { key: string; label: string; placeholder: string; secret: boolean }[]; help: string; needsGoogleApp: boolean;
}
interface Overview {
  autopilot: boolean; launchDate: string | null; daysToLaunch: number | null; ffmpeg: boolean; channels: Channel[]; counts: Record<string, number>;
  library: { key: string; title: string }[]; contentTypes: ContentType[]; aiEnabled: boolean; countdown: { days: number; theme: string }[]; categories: { slug: string; name: string }[];
}
interface Post {
  id: string; kind: string; platform: string; platformLabel: string; status: string; caption: string; link: string | null; media: string; hasVideo: boolean;
  video: (Video & { voiceover: string; seconds: number }) | null; contentType: string; format: string; frames: number;
  card: Card | null; editor: EditorInfo; customMedia: CustomMedia;
  imageUrl: string | null; videoUrl: string | null; slides?: number; scheduledAt: string; publishedAt: string | null; externalUrl: string | null; error: string | null; attempts: number; manual: boolean;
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
  const [tab, setTab] = useState<"queue" | "library" | "create" | "channels" | "ads" | "insights">(() => { const t = new URLSearchParams(window.location.search).get("tab"); return t === "channels" || t === "insights" || t === "library" ? t : "queue"; });
  const [useKey, setUseKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api<Overview>("GET", "/v1/admin/social").then(setO);
  useEffect(() => {
    load();
    if (new URLSearchParams(window.location.search).get("canva") === "back") toast("Your Canva design is back and will be posted");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function runNow() {
    setBusy(true);
    try {
      const r = await api<{ created: number; jobs?: number }>("POST", "/v1/admin/social/autopilot/run");
      toast(r.created ? `${r.created} post${r.created === 1 ? "" : "s"} queued from ${r.jobs ?? 0} open jobs` : r.jobs === 0 ? "No open jobs to post today" : "Today's posts are already in the queue");
      setTab("queue");
      load();
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't run the autopilot"); } finally { setBusy(false); }
  }
  if (!o) return <AdminPage title="Social"><Loading as="stats" /></AdminPage>;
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
      {connected === 0 && <p className="banner info small">No platform is connected yet, so every post is <b>manual</b>: copy the caption, download the card, post it, then mark it as posted. Connect each account in <button className="linklike" onClick={() => setTab("channels")}>Channels</button> to publish automatically.</p>}
      <div className="seg" role="tablist" aria-label="Social sections">
        {([["queue", "Queue"], ["library", "Kit library"], ["create", "Create"], ["channels", "Channels"], ["ads", "Ads"], ["insights", "Insights"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-pressed={tab === k} onClick={() => { setTab(k); setUseKey(null); }}>{l}</button>
        ))}
      </div>
      {tab === "queue" && <Queue overview={o} onChange={load} />}
      {tab === "library" && <Library ffmpeg={o.ffmpeg} types={o.contentTypes} aiEnabled={o.aiEnabled} onUse={(k) => { setUseKey(k); setTab("create"); }} />}
      {tab === "create" && <Create overview={o} initialKey={useKey} onDone={() => { setTab("queue"); load(); }} />}
      {tab === "channels" && <Channels overview={o} onChange={load} />}
      {tab === "ads" && <Ads />}
      {tab === "insights" && <Insights />}
    </AdminPage>
  );
}

function Queue({ overview, onChange }: { overview: Overview; onChange: () => void }) {
  const { toast } = useApp();
  const [status, setStatus] = useState("draft");
  const [platform, setPlatform] = useState("");
  const [type, setType] = useState("");
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [fresh, setFresh] = useState<LibItem[]>([]);
  const [showGen, setShowGen] = useState(false);
  const enabled = overview.channels.filter((c) => c.enabled).map((c) => c.platform);
  const load = () => {
    const p = new URLSearchParams();
    if (status) p.set("status", status);
    if (platform) p.set("platform", platform);
    if (type) p.set("type", type);
    api<Post[]>("GET", `/v1/admin/social/posts?${p}`).then(setPosts);
  };
  useEffect(() => { load(); }, [status, platform, type]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { load(); onChange(); };
  /** Approve a new design and queue it on every enabled platform (each gets its own caption, size and, for TikTok/Shorts, the video). */
  async function queueAll(item: LibItem) {
    try {
      if (item.status === "pending") await api("PATCH", `/v1/admin/social/library/${item.id}`, { status: "active" });
      const r = await api<Post[]>("POST", "/v1/admin/social/posts", { kind: "library", key: item.key, platforms: enabled });
      toast(`Queued on ${r.length} platform${r.length === 1 ? "" : "s"}: approve each below`);
      setFresh((f) => f.filter((x) => x.id !== item.id));
      setStatus("draft"); refresh();
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't queue it"); }
  }
  async function patchFresh(item: LibItem, body: object, ok: string) {
    try { const u = await api<LibItem>("PATCH", `/v1/admin/social/library/${item.id}`, body); toast(ok); setFresh((f) => (u.status === "archived" ? f.filter((x) => x.id !== item.id) : f.map((x) => (x.id === item.id ? u : x)))); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); }
  }
  return (
    <div className="stack">
      {showGen ? (
        <GeneratePanel types={overview.contentTypes} aiEnabled={overview.aiEnabled} title={`Generate content for all ${enabled.length} platforms`} onGenerated={(n) => setFresh((f) => [...n, ...f])} />
      ) : (
        <button className="btn secondary self-start" onClick={() => setShowGen(true)}>+ Generate content for all platforms</button>
      )}
      {fresh.length > 0 && (
        <div className="stack-sm">
          <b>New designs: approve one to queue it on {enabled.length} platform{enabled.length === 1 ? "" : "s"}</b>
          <div className="kit-grid">
            {fresh.map((p) => <LibCard key={p.id} p={p} bust={0} ffmpeg={overview.ffmpeg} types={overview.contentTypes} onQueueAll={() => queueAll(p)} onPatch={(b, ok) => patchFresh(p, b, ok)} />)}
          </div>
        </div>
      )}
      <div className="row wrap">
        <select className="input auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="draft">Needs approval</option><option value="scheduled">Approved</option><option value="failed">Failed</option>
          <option value="published">Posted</option><option value="skipped">Skipped</option><option value="">All</option>
        </select>
        <select className="input auto" value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Platform">
          <option value="">All platforms</option>
          {overview.channels.map((c) => <option key={c.platform} value={c.platform}>{c.label}</option>)}
        </select>
        <TypeFilter types={overview.contentTypes} value={type} onChange={setType} />
        {status === "draft" && posts && posts.length > 1 && <ApproveAll posts={posts} onDone={refresh} />}
      </div>
      {posts === null && <Loading as="cards" />}
      {posts?.length === 0 && <p className="muted">Nothing here. {status === "draft" ? "Run today's autopilot, generate content above, or create a post." : ""}</p>}
      <div className="social-grid">
        {posts?.map((p) => <PostCard key={p.id} post={p} types={overview.contentTypes} limit={overview.channels.find((c) => c.platform === p.platform)?.limit ?? 5000} ffmpeg={overview.ffmpeg} onChange={refresh} />)}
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

function PostCard({ post, types, limit, ffmpeg, onChange }: { post: Post; types: ContentType[]; limit: number; ffmpeg: boolean; onChange: () => void }) {
  const { toast } = useApp();
  const [caption, setCaption] = useState(post.caption);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [bust, setBust] = useState(0);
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
          <b>{post.platformLabel}</b><span className="chip">{types.find((t) => t.key === post.contentType)?.label ?? KIND[post.kind] ?? post.kind}</span>
          <span className={`chip ${st.cls}`}>{st.label}</span>
          {post.manual && editable && <span className="chip" title="No token for this platform: post it by hand">Manual</span>}
        </span>
        <span className="small muted">{post.publishedAt ? `Posted ${when(post.publishedAt)}` : when(post.scheduledAt)}</span>
      </div>
      {editing && post.card && (
        <DesignEditor kind="post" id={post.id} card={post.card} video={post.video} info={post.editor} customMedia={post.customMedia}
          withVideo={post.media === "video" || !!post.video}
          onClose={() => setEditing(false)} onChanged={() => { setBust(Date.now()); onChange(); }}
          onSave={async (card, video) => {
            const { template: _t, ...rest } = card;
            await api("PATCH", `/v1/admin/social/posts/${post.id}`, { card: rest, video });
            toast("Design saved"); setEditing(false); setBust(Date.now()); onChange();
          }} />
      )}
      {post.customMedia && !editing && <p className="small muted" style={{ margin: 0 }}>Made in Canva ({when(post.customMedia.at)}).</p>}
      {post.imageUrl ? (
        <ContentPreview image={(sl) => `${post.imageUrl}?slide=${sl}${bust ? `&v=${bust}` : ""}`} download={(sl) => `/v1/social/cards/${post.id}.png?download=1&slide=${sl}`} frame={(i) => `/v1/social/frames/${post.id}/${i}${bust ? `?v=${bust}` : ""}`}
          slides={post.slides ?? 1} frames={post.frames} voiceover={post.video?.voiceover ?? null} seconds={post.video?.seconds ?? 0} videoUrl={post.videoUrl} ffmpeg={ffmpeg} alt={`${KIND[post.kind] ?? "Post"} card for ${post.platformLabel}`} />
      ) : null}
      {(post.slides ?? 1) > 1 && <p className="small muted" style={{ margin: 0 }}>Carousel: automatic posting sends slide 1. Download each slide to post all {post.slides} by hand.</p>}
      {post.media === "video" && <p className="small muted" style={{ margin: 0 }}>{post.platformLabel} gets the video.</p>}
      <label className="field">
        <span className="row-between"><span>Caption</span><span className={`small mono ${len > limit ? "err" : "muted"}`}>{len}/{limit}</span></span>
        <textarea className="input" rows={Math.min(12, Math.max(4, caption.split("\n").length + 1))} value={caption} readOnly={!editable} onChange={(e) => setCaption(e.target.value)} />
      </label>
      {post.error && <p className="banner danger small">Last try failed{post.attempts ? ` (${post.attempts}/3)` : ""}: {post.error}</p>}
      {post.externalUrl && <a className="small" href={post.externalUrl} target="_blank" rel="noreferrer">View the post ↗</a>}
      <div className="row wrap">
        <button className="btn ghost sm" onClick={() => navigator.clipboard.writeText(caption).then(() => toast("Caption copied"))}>Copy caption</button>
        {editable && post.card && !editing && <button className="btn secondary sm" onClick={() => setEditing(true)}>Edit design</button>}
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

function Create({ overview, onDone, initialKey }: { overview: Overview; onDone: () => void; initialKey?: string | null }) {
  const { toast } = useApp();
  const enabled = overview.channels.filter((c) => c.enabled).map((c) => c.platform);
  const [kind, setKind] = useState("library");
  const [platforms, setPlatforms] = useState<string[]>(enabled);
  const [key, setKey] = useState(initialKey ?? overview.library[0]?.key ?? "");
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
          {jobs === null ? <Loading as="lines" /> : jobs.length === 0 ? <span className="muted small">No live jobs.</span> : (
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

const SIGN_IN: Record<string, string> = { facebook: "Facebook", instagram: "Facebook (Instagram)", threads: "Threads", linkedin: "LinkedIn", x: "X", youtube: "Google", google_business: "Google", tiktok: "TikTok" };

/** Admin → Social → Channels: connect or disconnect each account, and set what the autopilot posts there. */
function Channels({ overview, onChange }: { overview: Overview; onChange: () => void }) {
  const { toast } = useApp();
  const [notice, setNotice] = useState<{ kind: "ok" | "danger"; text: string } | null>(null);
  const [pick, setPick] = useState<{ id: string; platform: string; accounts: { id: string; name: string }[] } | null>(null);
  const label = (p: string) => overview.channels.find((c) => c.platform === p)?.label ?? p;
  // Coming back from a platform's sign-in page: ?connected=, ?error= or ?pick=
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const connected = q.get("connected"), error = q.get("error"), pickId = q.get("pick"), platform = q.get("platform");
    if (connected) setNotice({ kind: "ok", text: `${label(connected)} is connected.` });
    if (error) setNotice({ kind: "danger", text: `${platform ? `${label(platform)}: ` : ""}${error}` });
    if (pickId) api<{ platform: string; accounts: { id: string; name: string }[] }>("GET", `/v1/admin/social/connect/pick/${pickId}`)
      .then((r) => setPick({ id: pickId, ...r })).catch(() => setNotice({ kind: "danger", text: "That choice has expired. Connect again." }));
    if (connected || error || pickId) { window.history.replaceState(null, "", "/admin/social?tab=channels"); if (connected) onChange(); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function set(platform: string, patch: Partial<Channel>) {
    try { await api("PUT", `/v1/admin/social/channels/${platform}`, patch); onChange(); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); }
  }
  async function choose(accountId: string) {
    if (!pick) return;
    try { const r = await api<{ name: string }>("POST", `/v1/admin/social/connect/pick/${pick.id}`, { accountId }); setPick(null); setNotice({ kind: "ok", text: `${label(pick.platform)} is connected as ${r.name}.` }); onChange(); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't connect"); }
  }
  const connected = overview.channels.filter((c) => c.connected).length;
  return (
    <div className="stack">
      {notice && <p className={`banner ${notice.kind} small`}>{notice.text} <button className="linklike small" onClick={() => setNotice(null)}>Dismiss</button></p>}
      {pick && (
        <div className="card stack-sm">
          <b>Which {label(pick.platform)} account should Hourpay post as?</b>
          <div className="row wrap">{pick.accounts.map((a) => <button key={a.id} className="btn secondary" onClick={() => choose(a.id)}>{a.name}</button>)}</div>
          <button className="linklike small self-start" onClick={() => setPick(null)}>Cancel</button>
        </div>
      )}
      <p className="small muted">
        {connected} of {overview.channels.length} channels connected. Connect an account to post to it automatically; a channel that isn't connected is <b>manual</b> (copy the caption, download the card, mark it as posted).
        The autopilot runs every morning after each channel's post time (Lagos). <b>Auto-publish</b> skips approval, so turn it on only once you trust a channel's posts.
      </p>
      <CanvaConnection />
      <div className="channel-list">
        {overview.channels.map((c) => <ChannelCard key={c.platform} c={c} onChange={onChange} set={(patch) => set(c.platform, patch)} />)}
      </div>
    </div>
  );
}

function ChannelCard({ c, onChange, set }: { c: Channel; onChange: () => void; set: (patch: Partial<Channel>) => void }) {
  const { toast } = useApp();
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const a = c.account;
  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    try { await fn(); } catch (e) { toast((e as ApiError).problem?.title ?? "That didn't work"); } finally { setBusy(null); }
  }
  const signIn = () => run("signin", async () => { const r = await api<{ url: string }>("POST", `/v1/admin/social/channels/${c.platform}/connect`); window.location.assign(r.url); });
  const saveToken = () => run("token", async () => {
    const r = await api<{ name: string }>("POST", `/v1/admin/social/channels/${c.platform}/token`, form);
    toast(`${c.label} connected as ${r.name}`); setForm(null); onChange();
  });
  const test = () => run("test", async () => { const r = await api<{ name: string }>("POST", `/v1/admin/social/channels/${c.platform}/test`); toast(`${c.label} works: ${r.name}`); onChange(); });
  const remove = () => {
    if (!window.confirm(`Disconnect ${c.label}${a?.name ? ` (${a.name})` : ""}? Hourpay forgets the token${["x", "youtube", "google_business", "tiktok", "linkedin"].includes(c.platform) ? " and revokes it" : ""}, auto-publish turns off, and its posts become manual until you connect again.`)) return;
    run("remove", async () => { await api("DELETE", `/v1/admin/social/channels/${c.platform}/account`); toast(`${c.label} disconnected`); onChange(); });
  };
  const expiresSoon = a?.expiresAt && Date.parse(a.expiresAt) - Date.now() < 10 * 86_400_000;
  const status = c.manualOnly ? <span className="chip">Manual only</span>
    : a?.lastError ? <span className="chip danger">Needs attention</span>
    : a?.source === "env" ? <span className="chip ok">Connected (.env)</span>
    : a ? <span className="chip ok">Connected</span> : <span className="chip">Not connected</span>;
  return (
    <article className="card stack-sm channel-card">
      <div className="row-between">
        <span><b>{c.label}</b> <span className="small muted">· {c.media === "video" ? "Video (9:16)" : "Image + caption"} · {c.limit} chars</span></span>
        {status}
      </div>
      {a && (
        <p className="small" style={{ margin: 0 }}>
          {a.source === "env" ? <>Set in the API's <code>.env</code>{a.id ? <> ({a.id})</> : null}. To disconnect it, remove it there and restart.</>
            : <>Posting as <b>{a.name ?? a.id}</b> · {a.method === "oauth" ? "signed in" : "token"} {when(a.connectedAt!)}{a.checkedAt && !a.lastError ? ` · checked ${when(a.checkedAt)}` : ""}</>}
          {a.expiresAt && <span className={expiresSoon ? "err" : "muted"}> · token expires {when(a.expiresAt)}{expiresSoon ? ": reconnect soon" : ""}</span>}
        </p>
      )}
      {a?.lastError && <p className="banner danger small" style={{ margin: 0 }}>Last check failed: {a.lastError}. Reconnect it.</p>}
      {c.manualOnly && <p className="small muted" style={{ margin: 0 }}>{c.help}</p>}
      {!c.manualOnly && (
        <div className="row wrap">
          {(!a || a.source === "app") && c.canSignIn && <button className="btn sm primary" disabled={!!busy} onClick={signIn}>{busy === "signin" ? "Opening…" : `${a ? "Reconnect" : "Connect"} with ${SIGN_IN[c.platform]}`}</button>}
          {(!a || a.source === "app") && !form && <button className={`btn sm ${c.canSignIn ? "ghost" : a ? "secondary" : "primary"}`} disabled={!!busy} onClick={() => setForm(Object.fromEntries(c.tokenFields.map((f) => [f.key, ""])))}>{c.canSignIn ? "Paste a token instead" : a ? "Replace token" : "Connect with a token"}</button>}
          {a && <button className="btn sm secondary" disabled={!!busy} onClick={test}>{busy === "test" ? "Checking…" : "Test connection"}</button>}
          {a?.source === "app" && <button className="btn sm ghost danger-text" disabled={!!busy} onClick={remove}>{busy === "remove" ? "Disconnecting…" : "Disconnect"}</button>}
        </div>
      )}
      {!a && !c.manualOnly && !c.canSignIn && !form && <span className="small muted">“Connect with {SIGN_IN[c.platform] ?? c.label}” appears once the platform's app keys are in the API's .env (see .env.example).</span>}
      {form && (
        <div className="stack-sm channel-form">
          <span className="small muted">{c.help}</span>
          {c.needsGoogleApp && <p className="banner warn small" style={{ margin: 0 }}>Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the API's .env first: Google tokens are refreshed with them.</p>}
          {c.tokenFields.map((f) => (
            <label key={f.key} className="field"><span>{f.label}</span>
              <input className="input mono" type={f.secret ? "password" : "text"} autoComplete="off" spellCheck={false} placeholder={f.placeholder} value={form[f.key] ?? ""} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} /></label>
          ))}
          <div className="row">
            <button className="btn sm primary" disabled={!!busy || c.tokenFields.some((f) => !form[f.key]?.trim())} onClick={saveToken}>{busy === "token" ? "Checking with " + c.label + "…" : "Check & connect"}</button>
            <button className="btn sm ghost" onClick={() => setForm(null)}>Cancel</button>
          </div>
          <span className="small muted">The token is checked with {c.label}, then stored encrypted. Only the account name is shown here again.</span>
        </div>
      )}
      <div className="row wrap channel-settings">
        <label className="check"><input type="checkbox" checked={c.enabled} onChange={(e) => set({ enabled: e.target.checked })} /><span>On</span></label>
        <label className="check"><input type="checkbox" checked={c.dailyJobs} onChange={(e) => set({ dailyJobs: e.target.checked })} /><span>Daily jobs</span></label>
        <label className="check"><input type="checkbox" checked={c.countdown} onChange={(e) => set({ countdown: e.target.checked })} /><span>Countdown</span></label>
        <label className="check" title={c.connected ? undefined : "Connect the account first"}><input type="checkbox" checked={c.autoPublish} disabled={c.manualOnly || !c.connected} onChange={(e) => set({ autoPublish: e.target.checked })} /><span>Auto-publish</span></label>
        <label className="row" style={{ gap: 6 }}><span className="small">Post time</span><input className="input auto mono" type="time" aria-label={`${c.label} post time`} defaultValue={c.postTime} onBlur={(e) => e.target.value !== c.postTime && set({ postTime: e.target.value })} /></label>
      </div>
    </article>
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
  const [links, setLinks] = useState<Record<string, { url: string; clicks: number }>>({});
  async function link(c: Campaign) {
    try {
      const r = await api<{ url: string; clicks: number }>("POST", `/v1/admin/social/campaigns/${c.id}/link`);
      setLinks((l) => ({ ...l, [c.id]: r }));
      try { await navigator.clipboard.writeText(r.url); toast("Tracked link copied: use it as the ad's website URL"); } catch { /* it's shown on the card */ }
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't make the link"); }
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
            {links[c.id] && <p className="small">Ad link: <span className="mono">{links[c.id].url}</span> · {links[c.id].clicks} tracked click{links[c.id].clicks === 1 ? "" : "s"}. Sign-ups from it show in Insights.</p>}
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
              <button className="btn sm" onClick={() => link(c)}>{links[c.id] ? "Copy tracked link" : "Tracked link"}</button>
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

// ------------------------------------------------------------------------------------------- Shared content pieces
// The library and the queue show content the same way: the design (every carousel slide), its video storyboard, and downloads.
interface ContentType { key: string; label: string; generate: boolean; hint: string }

/** A design with its slides and video: the same view in the Kit library and in every platform's queue. */
function ContentPreview({ image, download, frame, slides, frames, voiceover, seconds, videoUrl, ffmpeg, alt }: {
  image: (slide: number) => string; download: (slide: number) => string; frame: (i: number) => string;
  slides: number; frames: number; voiceover: string | null; seconds: number; videoUrl: string | null; ffmpeg: boolean; alt: string;
}) {
  const [slide, setSlide] = useState(0);
  const [showFrames, setShowFrames] = useState(false);
  return (
    <div className="stack-sm">
      <a className="kit-img" href={image(slide)} target="_blank" rel="noreferrer"><img src={image(slide)} alt={alt} loading="lazy" /></a>
      <div className="row between wrap">
        {slides > 1 ? (
          <span className="row" style={{ gap: 4 }}>
            <button className="btn sm ghost" disabled={slide === 0} onClick={() => setSlide(slide - 1)} aria-label="Previous slide">‹</button>
            <span className="small mono">Slide {slide + 1} / {slides}</span>
            <button className="btn sm ghost" disabled={slide === slides - 1} onClick={() => setSlide(slide + 1)} aria-label="Next slide">›</button>
          </span>
        ) : <span />}
        <a className="small" href={download(slide)} download>Download PNG{slides > 1 ? ` (slide ${slide + 1})` : ""}</a>
      </div>
      {frames > 0 && (
        <div className="stack-sm">
          <button className="linklike small self-start" onClick={() => setShowFrames(!showFrames)}>{showFrames ? "Hide" : "Show"} the video: {frames} frames, {Math.round(seconds)}s</button>
          {showFrames && <>
            <div className="kit-frames">{Array.from({ length: frames }, (_, i) => <img key={i} src={frame(i)} alt={`Frame ${i + 1}`} loading="lazy" />)}</div>
            {voiceover && <p className="small muted" style={{ margin: 0 }}><b>Voice-over:</b> {voiceover}</p>}
            {ffmpeg && videoUrl ? <a className="btn sm secondary self-start" href={videoUrl} target="_blank" rel="noreferrer">▶ Play video (9:16 MP4)</a> : <span className="small muted">Install ffmpeg on the server to make the MP4.</span>}
          </>}
        </div>
      )}
    </div>
  );
}

/** Filter by content type (the same list everywhere). */
function TypeFilter({ types, counts, value, onChange }: { types: ContentType[]; counts?: Record<string, number>; value: string; onChange: (v: string) => void }) {
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : null;
  return (
    <select className="input auto" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Content type">
      <option value="">All content types{total !== null ? ` (${total})` : ""}</option>
      {types.map((t) => <option key={t.key} value={t.key}>{t.label}{counts ? ` (${counts[t.key] ?? 0})` : ""}</option>)}
    </select>
  );
}

const PLACEHOLDER: Record<string, string> = {
  promo: "e.g. A carousel for market traders in Kano about hiring a helper for the Christmas rush: paid by the hour, verified with NIN, pay held until you approve.",
  jobs: "e.g. Farm jobs in Ikorodu · Cleaners in Lekki · Electrician jobs this week · Wedding staff in Ikeja. Leave it empty for the soonest open jobs.",
  launch: "e.g. T-10 and T-7 · The last three days · Launch day · The safety and students days. Leave it empty for the next days to launch.",
  asset: "e.g. An email header for the January newsletter: \"New year, new shifts\" · A Facebook cover for hirers in Abuja.",
};
/** Generate new designs: pick the content type and describe what you want. They're saved to the library as "Needs approval". */
function GeneratePanel({ types, aiEnabled, onGenerated, title = "Generate new content" }: { types: ContentType[]; aiEnabled: boolean; onGenerated: (items: LibItem[]) => void; title?: string }) {
  const { toast } = useApp();
  const makeable = types.filter((t) => t.generate);
  const [g, setG] = useState({ type: makeable[0]?.key ?? "promo", audience: "workers", language: "en", count: 3, brief: "" });
  const [busy, setBusy] = useState(false);
  const hint = makeable.find((t) => t.key === g.type)?.hint;
  async function generate() {
    setBusy(true);
    try {
      const r = await api<{ source: string; items: LibItem[]; matched?: { skills: string[]; areas: string[]; jobs: number } }>("POST", "/v1/admin/social/library/generate", { ...g, brief: g.brief.trim() || undefined });
      const m = r.matched, found = m ? ` from ${m.jobs} open job${m.jobs === 1 ? "" : "s"}${m.skills.length ? ` (${m.skills.join(", ")})` : ""}${m.areas.length ? ` in ${m.areas.join(", ")}` : ""}` : "";
      toast(r.items.length ? `${r.items.length} new design${r.items.length === 1 ? "" : "s"} ${r.source === "ai" ? "written by Claude" : r.source === "data" ? (m ? `made${found}` : "made from the countdown plan") : "made from the kit"}: approve them to post` : "Nothing new for that type and audience");
      onGenerated(r.items);
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't generate"); } finally { setBusy(false); }
  }
  return (
    <div className="card stack-sm">
      <b>{title}</b>
      <div className="row wrap">
        <label className="field"><span>Content type</span>
          <select className="input auto" value={g.type} onChange={(e) => setG({ ...g, type: e.target.value })}>{makeable.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></label>
        <label className="field"><span>For</span>
          <select className="input auto" value={g.audience} onChange={(e) => setG({ ...g, audience: e.target.value })}>{Object.entries(LIB_AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="field"><span>Language</span>
          <select className="input auto" value={g.language} onChange={(e) => setG({ ...g, language: e.target.value })}><option value="en">English</option><option value="pcm">Pidgin</option></select></label>
        <label className="field"><span>How many</span>
          <select className="input auto" value={g.count} onChange={(e) => setG({ ...g, count: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
      </div>
      {hint && <span className="small muted">{hint}</span>}
      <label className="field"><span>Describe what you want (optional)</span>
        <textarea className="input" rows={3} maxLength={1000} value={g.brief} onChange={(e) => setG({ ...g, brief: e.target.value })}
          placeholder={PLACEHOLDER[g.type] ?? PLACEHOLDER.promo} /></label>
      <div className="row wrap">
        <button className="btn primary" disabled={busy} onClick={generate}>{busy ? (g.type === "jobs" ? "Finding jobs…" : "Writing…") : "Generate"}</button>
        <span className="small muted">{g.type === "jobs" ? "Made from the open jobs on Hourpay that match your description (skill and area): a digest of them, then single-job cards. Only the public job details are shown." : g.type === "launch" ? "Made from the launch countdown plan, for the days you name." : aiEnabled ? "Claude writes them in the kit's voice and builds them on the kit's designs." : "Claude is off (no ANTHROPIC_API_KEY), so you'll get new colour and shape variants of the kit's own designs, and the description isn't used."} Every design is checked against the brand rules and waits for approval.</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------- Kit library
interface LibItem {
  id: string; key: string; title: string; audience: string; language: "en" | "pcm"; pillar: string | null; captionShort: string; captionLong: string;
  card: Record<string, any> & { template: string; headline?: string; sub?: string }; source: string; status: string; flags: string[]; uses: number; createdAt: string; edited: boolean;
  contentType: string; format: string; slides: number; frames: number; seconds: number; voiceover: string | null; use: "post" | "profile" | "email" | "sample"; placeholders: boolean;
  previewUrl: string; videoUrl: string | null; video: Video | null; editor: EditorInfo; customMedia: CustomMedia;
}
const LIB_AUDIENCE: Record<string, string> = { everyone: "Everyone", workers: "Workers", hirers: "Hirers", students: "Students", parents: "Parents", business: "Businesses", government: "Government", partners: "Partners" };
const LIB_SOURCE: Record<string, string> = { kit: "Social kit", ai: "Claude", template: "Variant", admin: "Staff" };
const FORMAT_LABEL: Record<string, string> = { square: "Square 1:1", portrait: "Portrait 4:5", story: "Story 9:16", banner: "X header", linkedin: "LinkedIn header", fbcover: "Facebook cover", link: "Link card", email: "Email header" };

/** One library design: the preview, captions, and what you can do with it. `onQueueAll` (queue tab) approves it and queues it on every platform. */
function LibCard({ p, bust, ffmpeg, types, onUse, onQueueAll, onEdit, onPatch }: {
  p: LibItem; bust: number; ffmpeg: boolean; types: ContentType[]; onUse?: () => void; onQueueAll?: () => void; onEdit?: () => void; onPatch: (b: object, ok: string) => void;
}) {
  const { toast } = useApp();
  const v = bust ? `&v=${bust}` : "";
  const postable = p.use === "post" && !p.placeholders;
  return (
    <article className="card stack-sm kit-card">
      <ContentPreview image={(s) => `${p.previewUrl}?slide=${s}${v}`} download={(s) => `${p.previewUrl}?type=png&download=1&slide=${s}${v}`} frame={(i) => `${p.previewUrl}?frame=${i}${v}`}
        slides={p.slides} frames={p.frames} voiceover={p.voiceover} seconds={p.seconds} videoUrl={p.videoUrl} ffmpeg={ffmpeg} alt={p.card.headline ?? p.title} />
      <div className="row between wrap"><b className="small">{p.title}</b><span className="chip">{LIB_SOURCE[p.source] ?? p.source}</span></div>
      <span className="small muted"><b>{types.find((t) => t.key === p.contentType)?.label ?? p.contentType}</b> · {FORMAT_LABEL[p.format] ?? p.format}{p.slides > 1 ? ` · ${p.slides} slides` : ""} · {LIB_AUDIENCE[p.audience] ?? p.audience} · {p.language === "pcm" ? "Pidgin" : "English"}{p.uses ? ` · used ${p.uses}×` : ""}</span>
      {p.use === "post" && <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{p.captionShort}</p>}
      {p.use === "profile" && <p className="small muted" style={{ margin: 0 }}>A profile header: download it and set it on the page. It isn't posted.</p>}
      {p.use === "email" && <p className="small muted" style={{ margin: 0 }}>An email header for outreach (600 × 200, sharp at 1200 × 400).</p>}
      {p.use === "sample" && <p className="small muted" style={{ margin: 0 }}>A sample layout. The real daily jobs post is made each morning from open jobs.</p>}
      {p.placeholders && p.use === "post" && <p className="banner warn small">Fill in the [bracketed] parts with Edit before you post it.</p>}
      {p.flags.length > 0 && <p className="banner warn small">Brand check: {p.flags.join("; ")}</p>}
      <div className="row wrap">
        {onQueueAll && p.status !== "archived" && <button className="btn sm primary" disabled={!postable || p.flags.length > 0} title={p.flags.length ? "Fix the brand issues first (Edit in the Kit library)" : undefined} onClick={onQueueAll}>{p.status === "pending" ? "Approve & queue" : "Queue on all platforms"}</button>}
        {onUse && p.status === "active" && p.use === "post" && <button className="btn sm primary" disabled={p.placeholders} onClick={onUse}>Use</button>}
        {!onQueueAll && p.status === "pending" && <button className="btn sm primary" disabled={p.flags.length > 0} title={p.flags.length ? "Fix the brand issues first (Edit)" : undefined} onClick={() => onPatch({ status: "active" }, "Approved: it's ready to post")}>Approve</button>}
        {onEdit && <button className="btn sm secondary" onClick={onEdit}>Edit</button>}
        {p.use === "post" && <button className="btn sm ghost" onClick={() => navigator.clipboard.writeText(p.captionLong).then(() => toast("Long caption copied"))}>Copy</button>}
        {p.status !== "archived" ? <button className="linklike small muted" onClick={() => onPatch({ status: "archived" }, "Archived")}>Archive</button>
          : <button className="linklike small" onClick={() => onPatch({ status: "active" }, "Restored")}>Restore</button>}
      </div>
    </article>
  );
}

/** The brand's design library: every post design in the social kit (cards, carousels, charts, graphs, infographics, videos, headers) plus
 *  more written by Claude (or varied from the kit without it). Nothing new posts until approved. */
function Library({ onUse, ffmpeg, types, aiEnabled }: { onUse: (key: string) => void; ffmpeg: boolean; types: ContentType[]; aiEnabled: boolean }) {
  const { toast } = useApp();
  const [status, setStatus] = useState<"active" | "pending" | "archived">("active");
  const [audience, setAudience] = useState("");
  const [language, setLanguage] = useState("");
  const [type, setType] = useState("");
  const [data, setData] = useState<{ items: LibItem[]; counts: Record<string, number>; typeCounts: Record<string, number> } | null>(null);
  const [edit, setEdit] = useState<LibItem | null>(null);
  const [editBase, setEditBase] = useState<LibItem | null>(null);
  const [bust, setBust] = useState(0);
  const load = () => api("GET", `/v1/admin/social/library?status=${status}${audience ? `&audience=${audience}` : ""}${language ? `&language=${language}` : ""}`).then(setData);
  useEffect(() => { load(); }, [status, audience, language]); // eslint-disable-line react-hooks/exhaustive-deps
  async function patch(id: string, body: object, ok: string) {
    try { await api("PATCH", `/v1/admin/social/library/${id}`, body); toast(ok); setEdit(null); setBust(Date.now()); load(); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); }
  }
  async function saveEdit(card: Card, video: Video | null) {
    if (!edit) return;
    const { template: _t, ...rest } = card;
    await patch(edit.id, {
      title: edit.title, captionShort: edit.captionShort, captionLong: edit.captionLong, card: { ...rest, video },
      ...(edit.status === "pending" ? { status: "active" } : {}),
    }, edit.status === "pending" ? "Approved: it's ready to post" : "Saved");
  }
  const items = data?.items.filter((i) => !type || i.contentType === type) ?? [];
  return (
    <div className="stack">
      <GeneratePanel types={types} aiEnabled={aiEnabled} onGenerated={(n) => { if (!n.length) return; if (status !== "pending") setStatus("pending"); else load(); }} />
      <div className="row wrap">
        <div className="seg">{([["active", "Ready to post"], ["pending", "Needs approval"], ["archived", "Archived"]] as const).map(([k, l]) => (
          <button key={k} aria-pressed={status === k} onClick={() => setStatus(k)}>{l}{data?.counts[k] ? ` · ${data.counts[k]}` : ""}</button>
        ))}</div>
        <TypeFilter types={types} counts={data?.typeCounts} value={type} onChange={setType} />
        <select className="input auto" value={audience} onChange={(e) => setAudience(e.target.value)}><option value="">All audiences</option>{Object.entries(LIB_AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select className="input auto" value={language} onChange={(e) => setLanguage(e.target.value)}><option value="">English & Pidgin</option><option value="en">English</option><option value="pcm">Pidgin</option></select>
      </div>
      {edit && editBase && (
        <DesignEditor key={edit.id} kind="library" id={edit.id} card={(({ video: _v, ...c }) => c as Card)(edit.card)} video={edit.card.video ?? null} info={edit.editor} customMedia={edit.customMedia}
          withVideo={edit.use === "post"} saveLabel={edit.status === "pending" ? "Save & approve" : undefined}
          extraDirty={edit.title !== editBase.title || edit.captionShort !== editBase.captionShort || edit.captionLong !== editBase.captionLong}
          onClose={() => setEdit(null)} onChanged={() => { setBust(Date.now()); load(); setEdit(null); }} onSave={saveEdit}
          extra={<>
            <label className="field"><span>Title (staff only)</span><input className="input" maxLength={120} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
            {edit.use === "post" && <>
              <label className="field"><span>Short caption (X, Threads)</span><textarea className="input" rows={3} value={edit.captionShort} onChange={(e) => setEdit({ ...edit, captionShort: e.target.value })} /></label>
              <label className="field"><span>Long caption (Facebook, LinkedIn, Instagram)</span><textarea className="input" rows={6} value={edit.captionLong} onChange={(e) => setEdit({ ...edit, captionLong: e.target.value })} /></label>
            </>}
          </>} />
      )}
      {!data ? <Loading as="cards" /> : items.length === 0 ? <p className="muted">{status === "pending" ? "Nothing waiting. Generate more above." : "No designs here."}</p> : (
        <div className="kit-grid">
          {items.map((p) => (
            <LibCard key={p.id} p={p} bust={bust} ffmpeg={ffmpeg} types={types} onUse={() => onUse(p.key)} onPatch={(b, ok) => patch(p.id, b, ok)}
              onEdit={() => { setEdit(p); setEditBase(p); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
          ))}
        </div>
      )}
    </div>
  );
}
