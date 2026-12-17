import { useEffect, useRef, useState } from "react";
import { apiUpload, api, ApiError } from "./api";

/** A photo, video or PDF on a job, a gig or a work day (see apps/api/src/modules/media.ts). */
export interface MediaItem {
  id: string; kind: "photo" | "video" | "file"; stage: "brief" | "before" | "after" | "issue"; name: string | null; caption: string | null;
  url: string; thumbUrl: string | null; seconds: number | null; width: number | null; height: number | null; bytes: number; at: string;
  by: { id: string; role: "worker" | "hirer" | "assessor" | null };
}
export type MediaTarget = "job" | "gig" | "shift" | "assessment";
export const STAGE_LABEL: Record<MediaItem["stage"], string> = { brief: "The job", before: "Before", after: "After", issue: "Issue" };
const ACCEPT = "image/*,video/*,application/pdf";
const when = (at: string) => new Date(at).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const mins = (s: number | null) => (s == null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);

/** Thumbnails; a tap opens the photo or plays the video full screen. PDFs open in a new tab. */
export function MediaGrid({ items, onRemove, showWho, empty }: { items: MediaItem[]; onRemove?: (m: MediaItem) => void; showWho?: boolean; empty?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const viewable = items.filter((m) => m.kind !== "file");
  if (!items.length) return empty ? <p className="small muted">{empty}</p> : null;
  return (
    <>
      <ul className="media-grid" role="list">
        {items.map((m) => (
          <li key={m.id} className={`media-tile ${m.kind}`}>
            {m.kind === "file"
              ? <a className="media-file" href={m.url} target="_blank" rel="noopener noreferrer"><span aria-hidden>PDF</span><b>{m.name ?? "Document"}</b></a>
              : (
                <button type="button" className="media-thumb" onClick={() => setOpen(viewable.indexOf(m))} aria-label={`Open ${m.kind}${m.caption ? `: ${m.caption}` : ""}`}>
                  <img src={m.thumbUrl!} alt={m.caption ?? ""} loading="lazy" />
                  {m.kind === "video" && <span className="media-play" aria-hidden>▶ {mins(m.seconds)}</span>}
                </button>
              )}
            {(m.caption || showWho) && (
              <span className="media-cap small">
                {m.caption && <span>{m.caption}</span>}
                {showWho && <span className="muted">{m.by.role === "worker" ? "Worker" : m.by.role === "hirer" ? "Hirer" : ""} · {when(m.at)}</span>}
              </span>
            )}
            {onRemove && <button type="button" className="media-remove" aria-label="Remove" onClick={() => onRemove(m)}>×</button>}
          </li>
        ))}
      </ul>
      {open !== null && viewable[open] && <Lightbox items={viewable} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </>
  );
}

function Lightbox({ items, index, onIndex, onClose }: { items: MediaItem[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const m = items[index];
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && index < items.length - 1) onIndex(index + 1);
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [index, items.length]);
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={STAGE_LABEL[m.stage]} onClick={onClose}>
      <div className="lightbox-body" onClick={(e) => e.stopPropagation()}>
        {m.kind === "video" ? <video key={m.id} src={m.url} poster={m.thumbUrl ?? undefined} controls autoPlay playsInline /> : <img src={m.url} alt={m.caption ?? ""} />}
        <div className="row-between small">
          <span><b>{STAGE_LABEL[m.stage]}</b>{m.caption ? ` · ${m.caption}` : ""} <span className="muted">· {m.by.role === "worker" ? "worker" : m.by.role === "hirer" ? "hirer" : ""} · {when(m.at)}</span></span>
          <span className="row">
            <button className="btn ghost sm" disabled={index === 0} onClick={() => onIndex(index - 1)} aria-label="Previous">‹</button>
            <span className="mono">{index + 1}/{items.length}</span>
            <button className="btn ghost sm" disabled={index === items.length - 1} onClick={() => onIndex(index + 1)} aria-label="Next">›</button>
            <button className="btn ghost sm" onClick={onClose}>Close</button>
          </span>
        </div>
      </div>
    </div>
  );
}

/** Pick files (on a phone: the camera or the gallery) and upload them one by one. */
export function AddMedia({ target, id, stage = "brief", label, caption: withCaption, onAdded, capture }: {
  target: MediaTarget; id: string; stage?: MediaItem["stage"]; label: string; caption?: string; capture?: boolean; onAdded: (m: MediaItem) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [caption, setCaption] = useState("");
  const [status, setStatus] = useState("");
  const [err, setErr] = useState("");
  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setErr("");
    const list = [...files];
    for (let i = 0; i < list.length; i++) {
      setStatus(list.length > 1 ? `Adding ${i + 1} of ${list.length}…` : list[i].type.startsWith("video/") ? "Adding the video… (a minute for long ones)" : "Adding…");
      try {
        const q = new URLSearchParams({ target, id, stage, name: list[i].name.slice(0, 120), ...(caption.trim() ? { caption: caption.trim() } : {}) });
        onAdded(await uploadMedia(`/v1/media?${q}`, list[i]));
      } catch (e) {
        setErr(`${list[i].name}: ${(e as ApiError).problem?.title ?? "couldn't be added"}`);
      }
    }
    setStatus("");
    setCaption("");
    if (input.current) input.current.value = "";
  }
  return (
    <div className="stack-sm">
      {withCaption !== undefined && <input className="input" maxLength={300} placeholder={withCaption} value={caption} onChange={(e) => setCaption(e.target.value)} aria-label="Note for these files (optional)" />}
      <label className={`btn secondary ${status ? "disabled" : ""}`}>
        {status || label}
        <input ref={input} type="file" hidden multiple accept={ACCEPT} {...(capture ? { capture: "environment" } : {})} disabled={!!status} onChange={(e) => pick(e.target.files)} />
      </label>
      {err && <p className="err small" role="alert">{err}</p>}
    </div>
  );
}

/** Photos are sent as they are; the server takes out the location and resizes them. */
export const uploadMedia = (path: string, file: Blob) => apiUpload<MediaItem>(path, file, "application/octet-stream");
export const removeMedia = (m: MediaItem) => api("DELETE", `/v1/media/${m.id}`);

/** Before and after side by side, so the difference is easy to see. */
export function BeforeAfter({ before, after, showWho, onRemove }: { before: MediaItem[]; after: MediaItem[]; showWho?: boolean; onRemove?: (m: MediaItem) => void }) {
  if (!before.length && !after.length) return null;
  return (
    <div className="before-after">
      <div><b className="small">Before</b><MediaGrid items={before} showWho={showWho} onRemove={onRemove} empty="No before photos" /></div>
      <div><b className="small">After</b><MediaGrid items={after} showWho={showWho} onRemove={onRemove} empty="No after photos" /></div>
    </div>
  );
}
