import { useRef, useState } from "react";
import { api, ApiError } from "./api";

export const initials = (name?: string | null) =>
  (name ?? "").trim().split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";

/** A person's photo, or their initials when they haven't added one (or it fails to load). */
export function Avatar({ name, url, size, className = "" }: { name?: string | null; url?: string | null; size?: "sm" | "lg" | "xl"; className?: string }) {
  const [broken, setBroken] = useState(false);
  const cls = `avatar ${size ?? ""} ${className}`.trim();
  if (url && !broken) return <img className={`${cls} photo`} src={url} alt="" loading="lazy" onError={() => setBroken(true)} />;
  return <span className={cls} aria-hidden="true">{initials(name)}</span>;
}

/** Centre-crop to a square and shrink, so uploads stay small (about 20–60 KB) whatever the phone camera makes. */
async function squareJpeg(file: File, size = 320): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = url; });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    return c.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The photo on Me: tap to take or choose one, or remove it. */
export function AvatarEditor({ name, url, onChange, toast }: { name?: string | null; url?: string | null; onChange: () => void; toast: (m: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  async function pick(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) return toast("Choose a photo");
    setBusy(true);
    try {
      await api("PUT", "/v1/me/avatar", { image: await squareJpeg(file) });
      onChange();
      toast("Photo updated");
    } catch (e) {
      toast((e as ApiError).problem?.title ?? "Couldn't use that photo. Try another");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  async function remove() {
    setBusy(true);
    try { await api("DELETE", "/v1/me/avatar"); onChange(); toast("Photo removed"); } finally { setBusy(false); }
  }
  return (
    <div className="avatar-edit">
      <button type="button" className="avatar-btn" onClick={() => input.current?.click()} disabled={busy} aria-label={url ? "Change your photo" : "Add a photo"}>
        <Avatar name={name} url={url} size="xl" />
        <span className="avatar-cam" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M9 3 7.2 5H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.2L15 3H9zm3 5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zm0 2a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z" /></svg>
        </span>
      </button>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} />
      <div className="row wrap avatar-actions">
        <button type="button" className="linklike small" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Saving…" : url ? "Change photo" : "Add photo"}</button>
        {url && <button type="button" className="linklike small muted" disabled={busy} onClick={remove}>Remove</button>}
      </div>
    </div>
  );
}
