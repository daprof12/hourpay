import { useEffect, useRef, useState } from "react";
import { CanvasEditor } from "./DesignCanvas";
import { VideoTimeline, type TimelineVideo } from "./VideoTimeline";
import { useNavigate } from "react-router-dom";
import { api, apiBlob, ApiError, when } from "../api";
import { useApp } from "../App";

/**
 * The guided editor for social designs (Admin → Social): every field of the template, the format, the background
 * colour, which brand elements show, a photo behind it, carousel slide order, and the video's frames, timing, fades
 * and soundtrack. The preview is drawn by the same renderer that makes the posted image. "Edit in Canva" opens the
 * saved design in Canva; what comes back is posted instead, until "Use the Hourpay design".
 */

export type Card = Record<string, any> & { template: string };
export type Frame = TimelineVideo["frames"][number];
export type Video = TimelineVideo;
export type EditorInfo = { grounds: string[]; formats: string[]; elements: string[] } | null;
export type CustomMedia = { source: string; kind: "image" | "video"; designId: string; at: string; pages: number } | null;

const GROUND_LABEL: Record<string, [string, string]> = { paper: ["Paper", "#f6f1e7"], kola: ["Kola green", "#0f4a3b"], ink: ["Ink", "#111412"], ochre: ["Ochre", "#d99a1e"] };
const FORMAT_LABEL: Record<string, string> = { square: "Square 1:1", portrait: "Portrait 4:5", story: "Story 9:16" };
const ELEMENT_LABEL: Record<string, string> = { logo: "Logo", tag: "Tag line", stamps: "Stamps", button: "Button", punches: "Punch holes" };
const SKIP = new Set(["template", "style", "video", "format", "ground"]);
// Fields in the order they read on the design; anything else after them.
const ORDER = ["eyebrow", "n", "title", "headline", "identity", "belief", "claim", "myth", "fact", "quote", "problem", "answerLabel", "answer", "value", "label", "text", "body", "sub", "lines", "points", "steps", "tickets", "rows", "columns", "bars", "slices", "stat", "button", "stamp", "stamps", "source", "note", "mission", "foot"];
const rank = (k: string) => { const i = ORDER.indexOf(k); return i < 0 ? ORDER.length : i; };
const humanize = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase());
const readFile = (f: File) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f); });
const move = <T,>(a: T[], i: number, d: number) => { const b = [...a]; const j = i + d; if (j < 0 || j >= b.length) return b; [b[i], b[j]] = [b[j], b[i]]; return b; };

/** A blank item like the others in a list, for "Add". */
function blankLike(x: any): any {
  if (typeof x === "string") return "";
  if (typeof x === "number") return 0;
  if (typeof x === "boolean") return false;
  if (Array.isArray(x)) return [];
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === "template" ? v : blankLike(v)]));
  return "";
}

/** One value of a design, as the right input. Lists can be added to, removed from and reordered. */
function Field({ name, value, onChange, depth = 0 }: { name: string; value: any; onChange: (v: any) => void; depth?: number }) {
  const label = humanize(name);
  if (typeof value === "boolean") return <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
  if (typeof value === "number") return <label className="field"><span>{label}</span><input className="input" type="number" value={value} onChange={(e) => onChange(Number(e.target.value))} /></label>;
  if (typeof value === "string" || value === null || value === undefined) {
    const v = value ?? "";
    return <label className="field"><span>{label}</span>
      {v.length > 60 || v.includes("\n") ? <textarea className="input" rows={Math.min(6, Math.max(2, Math.ceil(v.length / 60)))} value={v} onChange={(e) => onChange(e.target.value)} />
        : <input className="input" value={v} onChange={(e) => onChange(e.target.value)} />}
    </label>;
  }
  if (Array.isArray(value)) {
    const isSlides = name === "slides";
    return (
      <fieldset className="editor-list stack-sm">
        <legend className="small"><b>{label}</b> <span className="muted">({value.length})</span></legend>
        {value.map((item, i) => (
          <div key={i} className={typeof item === "object" ? "editor-item stack-sm" : "row"} style={typeof item === "object" ? undefined : { gap: 6, alignItems: "flex-end" }}>
            <div className="row-between small" style={typeof item === "object" ? undefined : { display: "none" }}>
              <b>{isSlides ? `Slide ${i + 1}` : `${humanize(name).replace(/s$/, "")} ${i + 1}`}</b>
              <ItemButtons i={i} n={value.length} onMove={(d) => onChange(move(value, i, d))} onRemove={() => onChange(value.filter((_, j) => j !== i))} />
            </div>
            <div style={{ flex: 1 }}><Field name={typeof item === "object" ? "" : `${label} ${i + 1}`} value={item} depth={depth + 1} onChange={(v) => onChange(value.map((x, j) => (j === i ? v : x)))} /></div>
            {typeof item !== "object" && <ItemButtons i={i} n={value.length} onMove={(d) => onChange(move(value, i, d))} onRemove={() => onChange(value.filter((_, j) => j !== i))} />}
          </div>
        ))}
        {value.length < 20 && <button type="button" className="btn ghost sm self-start" onClick={() => onChange([...value, value.length ? blankLike(value[value.length - 1]) : ""])}>+ Add {isSlides ? "slide" : "one"}</button>}
      </fieldset>
    );
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).filter((k) => !SKIP.has(k) || (depth > 0 && k === "ground"));
    keys.sort((x, y) => rank(x) - rank(y)); // reading order (the database keeps keys in its own order)
    return (
      <div className="stack-sm">
        {name && <b className="small">{label}</b>}
        {keys.map((k) => <Field key={k} name={k} value={value[k]} depth={depth + 1} onChange={(v) => onChange({ ...value, [k]: v })} />)}
      </div>
    );
  }
  return null;
}
function ItemButtons({ i, n, onMove, onRemove }: { i: number; n: number; onMove: (d: number) => void; onRemove: () => void }) {
  return (
    <span className="row" style={{ gap: 2 }}>
      <button type="button" className="btn ghost sm" disabled={i === 0} onClick={() => onMove(-1)} aria-label="Move up">↑</button>
      <button type="button" className="btn ghost sm" disabled={i === n - 1} onClick={() => onMove(1)} aria-label="Move down">↓</button>
      <button type="button" className="btn ghost sm" onClick={onRemove} aria-label="Remove">✕</button>
    </span>
  );
}

/** A picture from the API (the live preview), refreshed a moment after the last change. */
function LivePreview({ body, alt, className }: { body: object; alt: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const key = JSON.stringify(body);
  useEffect(() => {
    let gone = false, made: string | null = null;
    const t = setTimeout(() => {
      apiBlob("POST", "/v1/admin/social/render", body)
        .then((b) => { if (gone) return; made = URL.createObjectURL(b); setUrl((old) => { if (old) URL.revokeObjectURL(old); return made; }); setErr(null); })
        .catch((e) => !gone && setErr((e as ApiError).problem?.title ?? "Couldn't draw the preview"));
    }, 450);
    return () => { gone = true; clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={className ?? "editor-preview"}>
      {url ? <img src={url} alt={alt} style={{ opacity: err ? 0.4 : 1 }} /> : <div className="muted small" style={{ padding: 24 }}>Drawing…</div>}
      {err && <p className="banner warn small" style={{ margin: 0 }}>{err}</p>}
    </div>
  );
}

/**
 * The editor. `kind`/`id` say what's being edited (for Canva and uploads); onSave gets the new design and video.
 * withVideo: the design can have a video (a library design, or a post for a video channel).
 */
export function DesignEditor({ kind, id, card: start, video: startVideo, info, customMedia, withVideo, extra, extraDirty, saveLabel, onSave, onClose, onChanged }: {
  kind: "post" | "library"; id: string; card: Card; video: Video | null; info: EditorInfo; customMedia: CustomMedia; withVideo: boolean;
  extra?: React.ReactNode; extraDirty?: boolean; saveLabel?: string; onSave: (card: Card, video: Video | null) => Promise<void>; onClose: () => void; onChanged: () => void;
}) {
  const { toast } = useApp();
  const [card, setCard] = useState<Card>(start);
  // Undo and redo for design changes; a run of typing in one field (same key, close together) is one step.
  const [hist, setHist] = useState<{ past: Card[]; future: Card[] }>({ past: [], future: [] });
  const lastKey = useRef<{ k: string; t: number } | null>(null);
  const change = (next: Card, key?: string) => {
    const now = Date.now(), join = !!key && lastKey.current?.k === key && now - lastKey.current.t < 1500;
    lastKey.current = key ? { k: key, t: now } : null;
    if (!join) setHist((h) => ({ past: [...h.past.slice(-99), card], future: [] }));
    setCard(next);
  };
  const undo = () => { const p = hist.past[hist.past.length - 1]; if (!p) return; lastKey.current = null; setHist({ past: hist.past.slice(0, -1), future: [card, ...hist.future] }); setCard(p); };
  const redo = () => { const f = hist.future[0]; if (!f) return; lastKey.current = null; setHist({ past: [...hist.past, card], future: hist.future.slice(1) }); setCard(f); };
  const [video, setVideo] = useState<Video | null>(startVideo);
  const [tab, setTab] = useState<"design" | "video">("design");
  const [slide, setSlide] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [canva, setCanva] = useState<{ configured: boolean; connected: boolean } | null>(null);
  useEffect(() => { api("GET", "/v1/admin/social/canva").then(setCanva).catch(() => setCanva(null)); }, []);
  const dirty = JSON.stringify(card) !== JSON.stringify(start) || JSON.stringify(video) !== JSON.stringify(startVideo);
  const style = (card.style ?? {}) as { ground?: string; hide?: string[]; photo?: { id: string; strength?: string } | null };
  const setStyle = (s: Partial<typeof style>) => change({ ...card, style: { ...style, ...s } });
  const slides = card.template === "carousel" ? (card.slides?.length ?? 1) : 1;
  const fmt = card.format ?? (card.template === "carousel" ? "portrait" : "square");
  const photoInput = useRef<HTMLInputElement>(null), audioInput = useRef<HTMLInputElement>(null);

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    try { await fn(); } catch (e) { toast((e as ApiError).problem?.title ?? "That didn't work"); } finally { setBusy(null); }
  }
  const upload = (kindOf: "photo" | "audio", f: File) => run(kindOf, async () => {
    if (f.size > (kindOf === "photo" ? 12 : 10) * 1024 * 1024) throw new ApiError({ title: kindOf === "photo" ? "Photos up to 12 MB" : "Soundtracks up to 10 MB", status: 400 } as any);
    const r = await api<{ id: string }>("POST", "/v1/admin/social/uploads", { kind: kindOf, dataUrl: await readFile(f), name: f.name.slice(0, 120) });
    if (kindOf === "photo") setStyle({ photo: { id: r.id, strength: style.photo?.strength ?? "medium" } });
    else setVideo({ ...(video ?? { frames: [] }), audio: r.id });
    toast(kindOf === "photo" ? "Photo added" : "Soundtrack added");
  });
  const openCanva = (media: "image" | "video") => run("canva", async () => {
    // Open the tab first (popup blockers allow it only straight from the click), then point it at Canva.
    const w = window.open("about:blank", "_blank");
    try {
      const r = await api<{ editUrl: string }>("POST", "/v1/admin/social/canva/edit", { kind, id, media });
      if (w) w.location.href = r.editUrl; else window.location.href = r.editUrl;
      toast("Opened in Canva. Press Return in Canva when you're done, or come back and bring it back");
    } catch (e) { w?.close(); throw e; }
  });
  const bringBack = (media?: "image" | "video") => run("sync", async () => {
    const r = await api<{ pages: number; media: string }>("POST", "/v1/admin/social/canva/sync", { kind, id, media });
    toast(r.media === "video" ? "The Canva video is now used for this post" : `The Canva design is now used (${r.pages} image${r.pages === 1 ? "" : "s"})`);
    onChanged();
  });

  // Page tools: what the canvas toolbar shows when nothing is selected (click the background).
  const hidden = (style.hide ?? []).filter((e) => info?.elements.includes(e));
  const pageTools = (
    <>
      <b className="small">Page</b>
      {info && info.formats.length > 1 && (
        <select className="input auto" value={fmt} aria-label="Format" onChange={(e) => change({ ...card, format: e.target.value })}>
          {info.formats.map((f) => <option key={f} value={f}>{FORMAT_LABEL[f] ?? f}</option>)}
        </select>
      )}
      {info && info.grounds.length > 0 && (
        <span className="swatches" role="group" aria-label="Background">
          <button className="swatch-btn as-designed" aria-pressed={!style.ground} title="Background as designed" onClick={() => setStyle({ ground: undefined })}>↺</button>
          {info.grounds.map((g) => (
            <button key={g} className="swatch-btn" aria-pressed={style.ground === g} title={`${GROUND_LABEL[g]?.[0] ?? g} background`} style={{ background: GROUND_LABEL[g]?.[1] }} onClick={() => setStyle({ ground: g })} />
          ))}
        </span>
      )}
      <input ref={photoInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload("photo", f); }} />
      <button className="btn ghost sm" disabled={!!busy} title="Use photos you have the right to post, and only with people's permission" onClick={() => photoInput.current?.click()}>{busy === "photo" ? "Uploading…" : style.photo ? "Change photo" : "Add photo"}</button>
      {style.photo && <>
        <select className="input auto" value={style.photo.strength ?? "medium"} onChange={(e) => setStyle({ photo: { ...style.photo!, strength: e.target.value } })} aria-label="Colour over the photo">
          <option value="light">Light tint</option><option value="medium">Medium tint</option><option value="strong">Strong tint</option>
        </select>
        <button className="btn ghost sm" onClick={() => setStyle({ photo: null })}>Remove photo</button>
      </>}
      {hidden.map((e) => <button key={e} className="btn ghost sm" onClick={() => setStyle({ hide: (style.hide ?? []).filter((x) => x !== e) })}>Show {(ELEMENT_LABEL[e] ?? e).toLowerCase()}</button>)}
    </>
  );

  const frames = video?.frames ?? [];
  const total = frames.reduce((t, f) => t + (Number(f.seconds) || 0), 0);

  return (
    <div className="card stack editor">
      <div className="row-between wrap">
        <b>Edit design</b>
        <span className="row wrap" style={{ gap: 6 }}>
          {withVideo && <div className="seg" role="tablist">
            <button role="tab" aria-pressed={tab === "design"} onClick={() => setTab("design")}>Design</button>
            <button role="tab" aria-pressed={tab === "video"} onClick={() => setTab("video")}>Video</button>
          </div>}
          <button className="btn ghost sm" onClick={onClose}>Close</button>
        </span>
      </div>

      {customMedia && (
        <p className="banner info small" style={{ margin: 0 }}>
          This {kind === "post" ? "post" : "design"} uses the {customMedia.kind === "video" ? "video" : "design"} you made in Canva ({when(customMedia.at)}). Changes here show once you switch back.{" "}
          <button className="linklike small" disabled={!!busy} onClick={() => run("reset", async () => {
            await api("PATCH", kind === "post" ? `/v1/admin/social/posts/${id}` : `/v1/admin/social/library/${id}`, { design: "hourpay" });
            toast("Back to the Hourpay design"); onChanged();
          })}>Use the Hourpay design</button>
        </p>
      )}

      {tab === "design" ? (
        <div className="stack">
          <CanvasEditor card={card} change={change} undo={undo} redo={redo} canUndo={hist.past.length > 0} canRedo={hist.future.length > 0}
            slide={slide} setSlide={setSlide} pageTools={pageTools} />
          <details className="editor-all">
            <summary className="small">All fields as a form</summary>
            <div className="stack-sm" style={{ marginTop: 8 }}>
              {/* the layout's own texts (card.copy) are edited on the canvas, not here */}
              <Field name="" value={(({ copy: _c, ...rest }) => rest)(card)} onChange={(v) => change({ ...v, template: card.template, ...(card.copy ? { copy: card.copy } : {}) }, "form")} />
              <span className="small muted">Put *stars* around the words to highlight.</span>
            </div>
          </details>
          <div className="stack-sm">
            <b className="small">Canva</b>
            {!canva?.configured ? <span className="small muted">Canva isn't set up on this server yet (see Channels).</span>
              : !canva.connected ? <span className="small muted">Connect your Canva account in Channels to edit there.</span>
              : <span className="row wrap" style={{ gap: 6 }}>
                  <button className="btn secondary sm" disabled={!!busy || dirty} title={dirty ? "Save your changes first" : undefined} onClick={() => openCanva("image")}>
                    {busy === "canva" ? "Opening…" : "Edit in Canva"}
                  </button>
                  <button className="btn ghost sm" disabled={!!busy} onClick={() => bringBack("image")}>{busy === "sync" ? "Bringing back…" : "Bring back from Canva"}</button>
                </span>}
          </div>
          {extra}
          <div className="row wrap">
            <button className="btn primary" disabled={!!busy || !(dirty || extraDirty || saveLabel) || total > 180} onClick={() => run("save", async () => {
              await onSave(card, video && video.frames.length ? { ...video, seconds: total } : null);
            })}>{busy === "save" ? "Saving…" : saveLabel ?? "Save design"}</button>
            <button className="btn ghost" disabled={!!busy || !dirty} onClick={() => { change(start); setVideo(startVideo); }}>Undo all changes</button>
          </div>
        </div>
      ) : (
      <div className="stack">
        <VideoTimeline card={card} slides={slides} video={video as TimelineVideo | null} onChange={(v) => setVideo(v as Video | null)} />
        <div className="stack-sm">
          <b className="small">Canva</b>
          {!canva?.configured ? <span className="small muted">Canva isn't set up on this server yet (see Channels).</span>
            : !canva.connected ? <span className="small muted">Connect your Canva account in Channels to edit there.</span>
            : <span className="row wrap" style={{ gap: 6 }}>
                <button className="btn secondary sm" disabled={!!busy || dirty} title={dirty ? "Save your changes first" : undefined} onClick={() => openCanva("video")}>{busy === "canva" ? "Opening…" : "Edit the video in Canva"}</button>
                <button className="btn ghost sm" disabled={!!busy} onClick={() => bringBack("video")}>{busy === "sync" ? "Bringing back…" : "Bring back from Canva"}</button>
              </span>}
        </div>
        <span className="small muted">Use only music, footage and voices you have the rights to.</span>
        {extra}
        <div className="row wrap">
          <button className="btn primary" disabled={!!busy || !(dirty || extraDirty || saveLabel) || total > 180} onClick={() => run("save", async () => {
            await onSave(card, video && video.frames.length ? { ...video, seconds: total } : null);
          })}>{busy === "save" ? "Saving…" : saveLabel ?? "Save design"}</button>
          <button className="btn ghost" disabled={!!busy || !dirty} onClick={() => { change(start); setVideo(startVideo); }}>Undo all changes</button>
        </div>
      </div>
      )}
    </div>
  );
}

/** Channels → Canva: connect each staff member's own Canva account, and what to set up for it. */
export function CanvaConnection() {
  const { toast } = useApp();
  const [s, setS] = useState<{ configured: boolean; connected: boolean; connectedAt: string | null; redirectUrl: string; returnUrl: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = () => api("GET", "/v1/admin/social/canva").then(setS).catch(() => setS(null));
  useEffect(() => {
    load();
    const r = new URLSearchParams(window.location.search).get("canva");
    if (r) setNotice(r === "connected" ? "Canva is connected." : r === "cancelled" ? "Canva sign-in was cancelled." : "Canva didn't connect. Try again.");
  }, []);
  if (!s) return null;
  return (
    <div className="card stack-sm">
      <div className="row-between wrap">
        <b>Canva</b>
        <span className={`chip ${s.connected ? "ok" : ""}`}>{s.connected ? "Connected" : s.configured ? "Not connected" : "Not set up"}</span>
      </div>
      {notice && <p className={`banner ${notice.startsWith("Canva is") ? "ok" : "warn"} small`} style={{ margin: 0 }}>{notice}</p>}
      <p className="small muted" style={{ margin: 0 }}>Open any design in Canva, change anything there, and bring it back to post it. Each staff member connects their own Canva account.</p>
      {!s.configured ? (
        <div className="small stack-sm">
          <span>To turn it on, in the Canva Developer Portal (canva.dev) create an integration, then:</span>
          <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
            <li>Scopes: asset read and write, design content read and write, design meta read.</li>
            <li>Redirect URL: <code>{s.redirectUrl}</code></li>
            <li>Return navigation on, with return URL <code>{s.returnUrl}</code></li>
            <li>Put its client ID and secret in the server's secret settings as CANVA_CLIENT_ID and CANVA_CLIENT_SECRET, then restart.</li>
          </ol>
        </div>
      ) : s.connected ? (
        <span className="row wrap" style={{ gap: 8 }}>
          <span className="small muted">Connected {s.connectedAt ? when(s.connectedAt) : ""}</span>
          <button className="btn ghost sm" onClick={async () => { await api("DELETE", "/v1/admin/social/canva"); toast("Canva disconnected"); load(); }}>Disconnect</button>
        </span>
      ) : (
        <button className="btn secondary sm self-start" onClick={async () => {
          try { const r = await api<{ url: string }>("POST", "/v1/admin/social/canva/connect"); window.location.href = r.url; }
          catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't start Canva sign-in"); }
        }}>Connect Canva</button>
      )}
    </div>
  );
}

/** Canva's Return button lands here (/admin/social/canva-return?correlation_jwt=…): bring the design back, then go to Social. */
export function CanvaReturn() {
  const nav = useNavigate();
  const [msg, setMsg] = useState("Bringing your design back from Canva…");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const jwt = new URLSearchParams(window.location.search).get("correlation_jwt");
    if (!jwt) { setMsg("This link from Canva is missing its details. Use \"Bring back from Canva\" on the post instead."); setFailed(true); return; }
    api<{ kind: string; media: string; pages: number }>("POST", "/v1/admin/social/canva/return", { correlationJwt: jwt })
      .then((r) => nav(`/admin/social?tab=${r.kind === "library" ? "library" : "queue"}&canva=back`, { replace: true }))
      .catch((e) => { setMsg((e as ApiError).problem?.title ?? "Couldn't bring the design back"); setFailed(true); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="card stack-sm" style={{ maxWidth: 520 }}>
      <b>Canva</b>
      <p className={failed ? "banner warn small" : "small muted"} style={{ margin: 0 }}>{msg}</p>
      {failed && <button className="btn secondary sm self-start" onClick={() => nav("/admin/social")}>Back to Social</button>}
    </div>
  );
}
