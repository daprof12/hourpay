import { useEffect, useMemo, useRef, useState } from "react";
import { api, apiBlob, apiUpload, ApiError } from "../api";
import { useApp } from "../App";
import type { Card } from "./DesignEditor";

/**
 * The video editor, laid out like an editing app: a monitor, a toolbar, and a timeline with a video track (clips with
 * trims, animations and transitions between them), a caption track and voice and music tracks. Clips and sound are
 * dragged to move, their edges dragged to trim; the playhead plays the edit with its sound. "Render" makes the real
 * MP4 on the server (the same file that gets posted).
 */

export type Clip = {
  text?: string; card?: Card; slide?: number; use?: "design"; media?: string; seconds: number; trimStart?: number;
  animation?: Animation; transition?: Transition; transitionSeconds?: number; muted?: boolean; volume?: number;
};
export type Caption = { start: number; end: number; text: string; style?: "bar" | "highlight" | "plain"; position?: "top" | "middle" | "bottom" };
export type Track = { media: string; kind: "voice" | "music"; start: number; trimStart?: number; seconds?: number; volume?: number; fadeIn?: number; fadeOut?: number };
export type TimelineVideo = { frames: Clip[]; captions?: Caption[]; tracks?: Track[]; duck?: boolean; voiceover?: string | null; transition?: "cut" | "fade"; audio?: string | null; seconds?: number };
type Animation = "none" | "zoom-in" | "zoom-out" | "pan-left" | "pan-right" | "pop";
type Transition = "cut" | "fade" | "dissolve" | "slide-left" | "slide-up" | "wipe" | "zoom" | "circle";
type Media = { id: string; kind: "photo" | "audio" | "video"; name: string | null; seconds: number | null; url: string; thumbUrl: string | null; hasAudio?: boolean };
type Sel = { kind: "clip" | "transition" | "caption" | "track"; i: number } | null;

const ANIM: [Animation, string][] = [["none", "None"], ["zoom-in", "Slow zoom in"], ["zoom-out", "Slow zoom out"], ["pan-left", "Pan left"], ["pan-right", "Pan right"], ["pop", "Pop in"]];
const TRANS: [Transition, string][] = [["cut", "Cut"], ["fade", "Fade"], ["dissolve", "Dissolve"], ["slide-left", "Slide left"], ["slide-up", "Slide up"], ["wipe", "Wipe"], ["zoom", "Zoom"], ["circle", "Circle"]];
const MAX_SECONDS = 180;
const r2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const readFile = (f: File) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f); });

/** Older storyboards (one soundtrack, one transition for all) shown as a timeline. */
function norm(v: TimelineVideo | null): TimelineVideo {
  const x = v ?? { frames: [] };
  const tracks = [...(x.tracks ?? [])];
  if (x.audio) tracks.push({ media: x.audio, kind: "music", start: 0, fadeOut: 1 });
  const frames = x.frames.map((f) => (x.transition === "fade" && !f.transition ? { ...f, transition: "fade" as Transition } : f));
  const { audio: _a, transition: _t, ...rest } = x;
  return { ...rest, frames, tracks, captions: x.captions ?? [] };
}
/** Where each clip starts and how long its transition into the next lasts (as the server renders it). */
function layoutOf(frames: Clip[]) {
  let at = 0;
  const rows = frames.map((c, i) => {
    const next = frames[i + 1], tr = c.transition ?? "cut";
    const out = next && tr !== "cut" ? Math.min(c.transitionSeconds ?? 0.5, c.seconds / 2, next.seconds / 2, 2) : 0;
    const row = { start: at, end: at + c.seconds, out };
    at += c.seconds;
    return row;
  });
  return { rows, total: r2(at) };
}

export function VideoTimeline({ card, slides, video: start, onChange }: { card: Card; slides: number; video: TimelineVideo | null; onChange: (v: TimelineVideo | null) => void }) {
  const { toast } = useApp();
  const video = useMemo(() => norm(start), [start]);
  const frames = video.frames, captions = video.captions ?? [], tracks = video.tracks ?? [];
  const { rows, total } = layoutOf(frames);
  const [sel, setSel] = useState<Sel>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pps, setPps] = useState(70); // pixels per second on the timeline
  const [busy, setBusy] = useState<string | null>(null);
  const [media, setMedia] = useState<Record<string, Media>>({});
  const [library, setLibrary] = useState(false);
  const [rendered, setRendered] = useState<string | null>(null);
  const [recording, setRecording] = useState<MediaRecorder | null>(null);
  const [hist, setHist] = useState<{ past: TimelineVideo[]; future: TimelineVideo[] }>({ past: [], future: [] });
  const lastKey = useRef<{ k: string; at: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const files = { broll: useRef<HTMLInputElement>(null), photo: useRef<HTMLInputElement>(null), voice: useRef<HTMLInputElement>(null), music: useRef<HTMLInputElement>(null) };

  useEffect(() => {
    api<{ items: Media[] }>("GET", "/v1/admin/social/uploads").then((r) => setMedia(Object.fromEntries(r.items.map((m) => [m.id, m])))).catch(() => undefined);
  }, []);
  useEffect(() => { setRendered(null); }, [start]);
  useEffect(() => { if (t > total) setT(total); }, [total]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------------ edits and history
  const change = (next: TimelineVideo, key?: string) => {
    const now = Date.now(), join = !!key && lastKey.current?.k === key && now - lastKey.current.at < 1500;
    lastKey.current = key ? { k: key, at: now } : null;
    if (!join) setHist((h) => ({ past: [...h.past.slice(-99), video], future: [] }));
    onChange(next.frames.length || next.tracks?.length || next.captions?.length || next.voiceover ? next : null);
  };
  const undo = () => { const p = hist.past[hist.past.length - 1]; if (!p) return; lastKey.current = null; setHist({ past: hist.past.slice(0, -1), future: [video, ...hist.future] }); onChange(p); };
  const redo = () => { const f = hist.future[0]; if (!f) return; lastKey.current = null; setHist({ past: [...hist.past, video], future: hist.future.slice(1) }); onChange(f); };
  const setFrames = (f: Clip[], key?: string) => change({ ...video, frames: f }, key);
  const setClip = (i: number, c: Partial<Clip>, key?: string) => setFrames(frames.map((x, j) => (j === i ? { ...x, ...c } : x)), key);
  const setCaption = (i: number, c: Partial<Caption>, key?: string) => change({ ...video, captions: captions.map((x, j) => (j === i ? { ...x, ...c } : x)) }, key);
  const setTrack = (i: number, c: Partial<Track>, key?: string) => change({ ...video, tracks: tracks.map((x, j) => (j === i ? { ...x, ...c } : x)) }, key);
  const fits = (extra: number) => { if (total + extra > MAX_SECONDS) { toast("Videos are 3 minutes at most"); return false; } return true; };
  const run = async (label: string, fn: () => Promise<void>) => { setBusy(label); try { await fn(); } catch (e) { toast((e as ApiError).problem?.title ?? "That didn't work"); } finally { setBusy(null); } };

  // Adding things: clips go after the selected clip (or at the end), sound and captions at the playhead.
  const insertAt = () => (sel?.kind === "clip" ? sel.i + 1 : frames.length);
  const addClip = (c: Clip) => { if (!fits(c.seconds) || frames.length >= 40) return; const at = insertAt(); setFrames([...frames.slice(0, at), c, ...frames.slice(at)]); setSel({ kind: "clip", i: at }); };
  const addTrack = (m: Media, kind: "voice" | "music") => {
    if (tracks.length >= 12) { toast("12 sound tracks at most"); return; }
    const tk: Track = kind === "music" ? { media: m.id, kind, start: 0, volume: 0.6, fadeIn: 0.5, fadeOut: 1.5 } : { media: m.id, kind, start: r2(t), volume: 1 };
    change({ ...video, tracks: [...tracks, tk] });
    setSel({ kind: "track", i: tracks.length });
  };
  const remember = (m: Media) => setMedia((x) => ({ ...x, [m.id]: m }));
  const uploadFile = (kind: "broll" | "photo" | "voice" | "music", f: File) => run(kind, async () => {
    if (kind === "photo") {
      if (f.size > 12 * 1024 * 1024) throw new ApiError({ title: "Photos up to 12 MB", status: 400 } as any);
      const r = await api<{ id: string; url: string }>("POST", "/v1/admin/social/uploads", { kind: "photo", dataUrl: await readFile(f), name: f.name.slice(0, 120) });
      const m: Media = { id: r.id, kind: "photo", name: f.name, seconds: null, url: r.url, thumbUrl: r.url };
      remember(m); addClip({ media: m.id, seconds: 3, animation: "zoom-in" });
      return;
    }
    if (kind === "broll" && f.size > 100 * 1024 * 1024) throw new ApiError({ title: "Videos up to 100 MB", status: 400 } as any);
    if (kind !== "broll" && f.size > 40 * 1024 * 1024) throw new ApiError({ title: "Sound up to 40 MB", status: 400 } as any);
    const r = await apiUpload<Media>(`/v1/admin/social/uploads/file?kind=${kind === "broll" ? "video" : "audio"}&name=${encodeURIComponent(f.name.slice(0, 120))}`, f);
    remember(r);
    if (kind === "broll") addClip({ media: r.id, seconds: r2(Math.min(r.seconds ?? 3, 8)), muted: !r.hasAudio });
    else addTrack(r, kind);
    toast(kind === "broll" ? "B-roll added" : kind === "voice" ? "Voice added at the playhead" : "Music added");
  });
  const record = async () => {
    if (recording) { recording.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream), chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((x) => x.stop());
        setRecording(null);
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        run("voice", async () => {
          const r = await apiUpload<Media>(`/v1/admin/social/uploads/file?kind=audio&name=${encodeURIComponent("Recorded voice")}`, blob, (rec.mimeType || "audio/webm").split(";")[0]);
          remember(r); addTrack(r, "voice"); toast("Recording added at the playhead");
        });
      };
      rec.start(); setRecording(rec);
    } catch { toast("Allow the microphone in your browser to record a voice-over"); }
  };

  // Split what's selected at the playhead.
  const split = () => {
    if (sel?.kind === "clip" || (!sel && frames.length)) {
      const i = sel?.kind === "clip" ? sel.i : rows.findIndex((r) => t >= r.start && t < r.end);
      const r = rows[i], c = frames[i];
      if (!r || t - r.start < 0.3 || r.end - t < 0.3) { toast("Move the playhead inside the clip to split it"); return; }
      const a = r2(t - r.start);
      setFrames([...frames.slice(0, i), { ...c, seconds: a, transition: "cut" }, { ...c, seconds: r2(c.seconds - a), trimStart: c.media ? r2((c.trimStart ?? 0) + a) : c.trimStart }, ...frames.slice(i + 1)]);
      setSel({ kind: "clip", i: i + 1 });
    } else if (sel?.kind === "caption") {
      const c = captions[sel.i];
      if (t <= c.start + 0.2 || t >= c.end - 0.2) { toast("Move the playhead inside the caption to split it"); return; }
      change({ ...video, captions: [...captions.slice(0, sel.i), { ...c, end: r2(t) }, { ...c, start: r2(t) }, ...captions.slice(sel.i + 1)] });
    } else if (sel?.kind === "track") {
      const k = tracks[sel.i], len = trackLen(k);
      if (t <= k.start + 0.2 || t >= k.start + len - 0.2) { toast("Move the playhead inside the sound to split it"); return; }
      const a = r2(t - k.start);
      change({ ...video, tracks: [...tracks.slice(0, sel.i), { ...k, seconds: a, fadeOut: 0 }, { ...k, start: r2(t), trimStart: r2((k.trimStart ?? 0) + a), seconds: r2(len - a), fadeIn: 0 }, ...tracks.slice(sel.i + 1)] });
    }
  };
  const remove = () => {
    if (!sel) return;
    if (sel.kind === "clip" || sel.kind === "transition") {
      if (sel.kind === "transition") { setClip(sel.i, { transition: "cut" }); return; }
      setFrames(frames.filter((_, j) => j !== sel.i));
    } else if (sel.kind === "caption") change({ ...video, captions: captions.filter((_, j) => j !== sel.i) });
    else change({ ...video, tracks: tracks.filter((_, j) => j !== sel.i) });
    setSel(null);
  };
  const duplicate = () => {
    if (sel?.kind === "clip") { if (!fits(frames[sel.i].seconds)) return; setFrames([...frames.slice(0, sel.i + 1), { ...frames[sel.i] }, ...frames.slice(sel.i + 1)]); setSel({ kind: "clip", i: sel.i + 1 }); }
    if (sel?.kind === "caption") { const c = captions[sel.i], d = c.end - c.start; change({ ...video, captions: [...captions, { ...c, start: r2(c.end), end: r2(c.end + d) }] }); }
  };
  const trackLen = (k: Track) => {
    const src = media[k.media]?.seconds;
    return r2(Math.max(0.1, k.seconds ?? (src ? src - (k.trimStart ?? 0) : 5)));
  };
  /** Captions from the voice-over script: sentences and short phrases, spread over the first voice track (or the video). */
  const captionsFromScript = () => {
    const script = (video.voiceover ?? "").trim();
    if (!script) { toast("Write the voice-over script first"); return; }
    const phrases = script.split(/(?<=[.!?])\s+|\n+/).flatMap((s) => { const w = s.trim().split(/\s+/).filter(Boolean), out: string[] = []; for (let i = 0; i < w.length; i += 7) out.push(w.slice(i, i + 7).join(" ")); return out; }).filter(Boolean);
    const voice = tracks.find((k) => k.kind === "voice");
    const from = voice ? voice.start : 0, to = Math.min(total, voice ? voice.start + trackLen(voice) : total);
    if (to - from < 0.5) { toast("Make the video longer first"); return; }
    const words = phrases.map((p) => p.split(" ").length), all = words.reduce((a, b) => a + b, 0);
    let at = from;
    const caps: Caption[] = phrases.map((text, i) => { const d = ((to - from) * words[i]) / all, c = { start: r2(at), end: r2(at + d), text, style: "bar" as const }; at += d; return c; });
    change({ ...video, captions: caps.slice(0, 200) });
    toast(`${caps.length} captions made from the script. Drag them to fit the voice`);
  };

  // ------------------------------------------------------------------ playback
  const active = rows.findIndex((r) => t >= r.start && t < r.end) >= 0 ? rows.findIndex((r) => t >= r.start && t < r.end) : Math.max(0, frames.length - 1);
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000; last = now;
      setT((p) => { const n = p + dt; if (n >= total) { setPlaying(false); return total; } return n; });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, total]);
  const audioEls = useRef<(HTMLAudioElement | null)[]>([]);
  const monitorVideo = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const voiceOn = tracks.some((k) => k.kind === "voice" && t >= k.start && t < k.start + trackLen(k));
    tracks.forEach((k, i) => {
      const el = audioEls.current[i];
      if (!el) return;
      const len = trackLen(k), inside = playing && t >= k.start && t < k.start + len;
      if (!inside) { if (!el.paused) el.pause(); return; }
      const want = (k.trimStart ?? 0) + (t - k.start), local = t - k.start;
      let vol = k.volume ?? 1;
      if (k.fadeIn && local < k.fadeIn) vol *= local / k.fadeIn;
      if (k.fadeOut && len - local < k.fadeOut) vol *= (len - local) / k.fadeOut;
      if (video.duck && k.kind === "music" && voiceOn) vol *= 0.3;
      el.volume = clamp(vol, 0, 1);
      if (Math.abs(el.currentTime - want) > 0.3) el.currentTime = want;
      if (el.paused) el.play().catch(() => undefined);
    });
    const v = monitorVideo.current, c = frames[active];
    if (v && c?.media && media[c.media]?.kind === "video") {
      const want = (c.trimStart ?? 0) + (t - (rows[active]?.start ?? 0));
      if (Math.abs(v.currentTime - want) > 0.25) v.currentTime = want;
      v.muted = !!c.muted || !playing;
      v.volume = clamp(c.volume ?? 1, 0, 1);
      if (playing && v.paused) v.play().catch(() => undefined);
      if (!playing && !v.paused) v.pause();
    }
  });
  useEffect(() => () => audioEls.current.forEach((a) => a?.pause()), []);

  // ------------------------------------------------------------------ stills for clips (monitor and thumbnails)
  const [stills, setStills] = useState<Record<string, string>>({});
  const stillKey = (c: Clip, i: number) => JSON.stringify([c.use, c.slide, c.text, c.card, c.media, c.media ? c.trimStart : 0, c.use || c.card || c.media ? 0 : i === 0, c.use ? card : null]);
  useEffect(() => {
    let gone = false;
    const want = frames.map((c, i) => [stillKey(c, i), c, i] as const).filter(([k]) => !stills[k]);
    if (!want.length) return;
    const timer = setTimeout(async () => {
      for (const [k, c, i] of want.slice(0, 6)) {
        try {
          const m = c.media ? media[c.media] : null;
          const url = m?.kind === "photo" ? m.url : m?.kind === "video" && !c.trimStart ? m.thumbUrl : URL.createObjectURL(await apiBlob("POST", "/v1/admin/social/render", { card, frame: c, i, width: 360 }));
          if (!gone && url) setStills((s) => ({ ...s, [k]: url }));
        } catch { /* the clip shows without a still */ }
      }
    }, 250);
    return () => { gone = true; clearTimeout(timer); };
  }); // re-checked after each change

  // ------------------------------------------------------------------ dragging on the timeline
  const lane = useRef<HTMLDivElement>(null);
  const snapPoints = () => [0, total, t, ...rows.flatMap((r) => [r.start, r.end]), ...captions.flatMap((c) => [c.start, c.end]), ...tracks.flatMap((k) => [k.start, k.start + trackLen(k)])];
  const snap = (s: number, skip: number[] = []) => {
    for (const p of snapPoints()) if (!skip.some((x) => Math.abs(x - p) < 0.001) && Math.abs(p - s) * pps < 7) return r2(p);
    return Math.round(s * 20) / 20;
  };
  function drag(e: React.PointerEvent, what: "clip" | "caption" | "track", i: number, edge: "move" | "left" | "right") {
    e.stopPropagation();
    if (e.button !== 0) return;
    setSel({ kind: what, i });
    const x0 = e.clientX, base = { frames, captions, tracks }, key = `drag:${what}:${i}:${edge}:${Date.now()}`;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const ds = (ev.clientX - x0) / pps;
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true;
      if (what === "clip") {
        const c = base.frames[i], m = c.media ? media[c.media] : null, maxLen = m?.kind === "video" && m.seconds ? m.seconds - (c.trimStart ?? 0) : 60;
        if (edge === "right") {
          const end = snap(rows[i].start + c.seconds + ds, [rows[i].end]);
          setFrames(base.frames.map((x, j) => (j === i ? { ...x, seconds: r2(clamp(end - rows[i].start, 0.3, Math.min(60, maxLen))) } : x)), key);
        } else if (edge === "left" && m?.kind === "video") {
          const cut = clamp(ds, -(c.trimStart ?? 0), c.seconds - 0.3);
          setFrames(base.frames.map((x, j) => (j === i ? { ...x, trimStart: r2((c.trimStart ?? 0) + cut), seconds: r2(c.seconds - cut) } : x)), key);
        } else if (edge === "move") {
          setDragX({ i, dx: ev.clientX - x0 });
        }
      } else if (what === "caption") {
        const c = base.captions[i], d = c.end - c.start;
        if (edge === "move") { const s = clamp(snap(c.start + ds, [c.start]), 0, Math.max(0, total - d)); change({ ...video, captions: base.captions.map((x, j) => (j === i ? { ...x, start: r2(s), end: r2(s + d) } : x)) }, key); }
        if (edge === "left") change({ ...video, captions: base.captions.map((x, j) => (j === i ? { ...x, start: r2(clamp(snap(c.start + ds, [c.start]), 0, c.end - 0.2)) } : x)) }, key);
        if (edge === "right") change({ ...video, captions: base.captions.map((x, j) => (j === i ? { ...x, end: r2(clamp(snap(c.end + ds, [c.end]), c.start + 0.2, total)) } : x)) }, key);
      } else {
        const k = base.tracks[i], len = trackLen(k), src = media[k.media]?.seconds ?? 600;
        if (edge === "move") change({ ...video, tracks: base.tracks.map((x, j) => (j === i ? { ...x, start: r2(clamp(snap(k.start + ds, [k.start]), 0, Math.max(0, total - 0.1))) } : x)) }, key);
        if (edge === "right") change({ ...video, tracks: base.tracks.map((x, j) => (j === i ? { ...x, seconds: r2(clamp(snap(k.start + len + ds, [k.start + len]) - k.start, 0.1, src - (k.trimStart ?? 0))) } : x)) }, key);
        if (edge === "left") { const cut = clamp(ds, -(k.trimStart ?? 0), len - 0.1); change({ ...video, tracks: base.tracks.map((x, j) => (j === i ? { ...x, start: r2(Math.max(0, k.start + cut)), trimStart: r2((k.trimStart ?? 0) + cut), seconds: r2(len - cut) } : x)) }, key); }
      }
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      setDragX(null);
      if (what === "clip" && edge === "move" && moved) {
        // Drop a clip where it was dragged: before the first clip whose middle is to the right of it.
        const at = rows[i].start + (ev.clientX - x0) / pps + base.frames[i].seconds / 2;
        let j = rows.findIndex((r, k) => k !== i && at < (r.start + r.end) / 2);
        if (j < 0) j = rows.length;
        const arr = [...base.frames], [c] = arr.splice(i, 1);
        const to = j > i ? j - 1 : j;
        arr.splice(to, 0, c);
        if (to !== i) { setFrames(arr); setSel({ kind: "clip", i: to }); }
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  }
  const [dragX, setDragX] = useState<{ i: number; dx: number } | null>(null);
  function seek(e: React.PointerEvent) {
    const box = lane.current?.getBoundingClientRect();
    if (!box) return;
    const at = (x: number) => setT(clamp(r2((x - box.left) / pps), 0, total));
    at(e.clientX);
    const move = (ev: PointerEvent) => at(ev.clientX);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", () => window.removeEventListener("pointermove", move), { once: true });
  }
  function keys(e: React.KeyboardEvent) {
    const tg = e.target as HTMLElement;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tg.tagName)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === " ") { e.preventDefault(); setPlaying((p) => !p); }
    else if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
    else if (e.key.toLowerCase() === "s" && !mod) { e.preventDefault(); split(); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); remove(); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setT((p) => clamp(r2(p + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30)), 0, total)); }
    else if (e.key === "Escape") setSel(null);
  }

  // ------------------------------------------------------------------ the monitor (the frame at the playhead)
  const mon = 270; // monitor width in px (9:16)
  const clipView = (i: number, style: React.CSSProperties) => {
    const c = frames[i];
    if (!c) return null;
    const m = c.media ? media[c.media] : null;
    const r = rows[i], q = clamp((t - r.start) / Math.max(0.1, c.seconds + r.out), 0, 1);
    const anim = c.animation ?? "none";
    const tf = anim === "zoom-in" ? `scale(${1 + 0.12 * q})` : anim === "zoom-out" ? `scale(${1.12 - 0.12 * q})` : anim === "pan-left" ? `scale(1.15) translateX(${(q - 0.5) * 12}%)`
      : anim === "pan-right" ? `scale(1.15) translateX(${(0.5 - q) * 12}%)` : anim === "pop" ? `scale(${t - r.start < 0.3 ? 1.1 - (t - r.start) / 3 : 1})` : "none";
    return (
      <div className="tl-mon-layer" style={style} key={`l${i}`}>
        {m?.kind === "video" && i === active ? <video ref={monitorVideo} src={m.url} playsInline preload="auto" style={{ transform: tf }} />
          : stills[stillKey(c, i)] ? <img src={stills[stillKey(c, i)]} alt="" style={{ transform: tf }} /> : <div className="tl-mon-empty">{c.text ?? "…"}</div>}
      </div>
    );
  };
  const prev = active > 0 && t < rows[active].start + rows[active - 1].out ? active - 1 : -1;
  const p = prev >= 0 ? (t - rows[active].start) / rows[prev].out : 1;
  const ptr = prev >= 0 ? frames[prev].transition ?? "cut" : "cut";
  const prevStyle: React.CSSProperties = ptr === "slide-left" ? { transform: `translateX(${-p * 100}%)` } : ptr === "slide-up" ? { transform: `translateY(${-p * 100}%)` }
    : ptr === "wipe" ? { clipPath: `inset(0 0 0 ${p * 100}%)` } : ptr === "circle" ? { clipPath: `circle(${(1 - p) * 120}% at 50% 50%)`, zIndex: 1 } : ptr === "zoom" ? { opacity: 1 - p, transform: `scale(${1 + p * 0.3})` } : { opacity: 1 - p };
  const curStyle: React.CSSProperties = prev >= 0 && ptr === "slide-left" ? { transform: `translateX(${(1 - p) * 100}%)` } : prev >= 0 && ptr === "slide-up" ? { transform: `translateY(${(1 - p) * 100}%)` } : {};
  const caps = captions.filter((c) => t >= c.start && t < c.end);

  // ------------------------------------------------------------------ inspector
  const s = sel;
  const inspector = !s ? (
    <div className="stack-sm">
      <b className="small">Video · {fmt(total)} · 1080×1920</b>
      <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={!!video.duck} onChange={(e) => change({ ...video, duck: e.target.checked })} /> Lower the music under the voice</label>
      <label className="field"><span>Voice-over script</span>
        <textarea className="input" rows={4} maxLength={3000} value={video.voiceover ?? ""} onChange={(e) => change({ ...video, voiceover: e.target.value }, "script")} placeholder="What the voice says. Record it with ● Record, or turn it into captions." />
      </label>
      <button className="btn ghost sm" onClick={captionsFromScript}>Captions from the script</button>
      <span className="small muted">Click a clip, caption or sound on the timeline to edit it. Space plays, S splits at the playhead, Delete removes.</span>
    </div>
  ) : s.kind === "clip" && frames[s.i] ? (() => {
    const c = frames[s.i], m = c.media ? media[c.media] : null;
    const shows = c.use === "design" ? `design:${c.slide ?? 0}` : c.media ? "media" : c.card ? "card" : "text";
    return (
      <div className="stack-sm">
        <b className="small">Clip {s.i + 1} · {fmt(rows[s.i].start)}–{fmt(rows[s.i].end)}</b>
        <label className="field"><span>Shows</span>
          <select className="input" value={shows} onChange={(e) => { const v = e.target.value; setClip(s.i, v === "text" ? { use: undefined, media: undefined, text: c.text ?? "" } : v.startsWith("design:") ? { use: "design", slide: Number(v.split(":")[1]), media: undefined, text: undefined } : {}); }}>
            {Array.from({ length: slides }, (_, k) => <option key={k} value={`design:${k}`}>{slides > 1 ? `The design, slide ${k + 1}` : "The design"}</option>)}
            <option value="text">Big text</option>
            {c.card && <option value="card">Its own card</option>}
            {c.media && <option value="media">{m?.kind === "video" ? "B-roll" : "Photo"}: {m?.name ?? "uploaded"}</option>}
          </select>
        </label>
        {shows === "text" && <label className="field"><span>Text</span><input className="input" maxLength={200} value={c.text ?? ""} onChange={(e) => setClip(s.i, { text: e.target.value }, `text:${s.i}`)} /></label>}
        <div className="row wrap" style={{ gap: 8 }}>
          <label className="field"><span>Seconds</span><input className="input" type="number" min={0.3} max={60} step={0.1} style={{ width: 80 }} value={c.seconds} onChange={(e) => setClip(s.i, { seconds: clamp(Number(e.target.value) || 0.3, 0.3, 60) }, `sec:${s.i}`)} /></label>
          {m?.kind === "video" && <label className="field"><span>Start in video</span><input className="input" type="number" min={0} step={0.1} style={{ width: 80 }} value={c.trimStart ?? 0} onChange={(e) => setClip(s.i, { trimStart: clamp(Number(e.target.value) || 0, 0, Math.max(0, (m.seconds ?? 600) - 0.3)) }, `trim:${s.i}`)} /></label>}
        </div>
        <label className="field"><span>Animation</span>
          <select className="input" value={c.animation ?? "none"} onChange={(e) => setClip(s.i, { animation: e.target.value as Animation })}>{ANIM.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>
        {s.i < frames.length - 1 && <TransitionPicker c={c} onChange={(x) => setClip(s.i, x)} />}
        {m?.kind === "video" && (
          <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
            <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={!c.muted} disabled={m.hasAudio === false} onChange={(e) => setClip(s.i, { muted: !e.target.checked })} /> Its own sound</label>
            {!c.muted && <input type="range" min={0} max={2} step={0.05} value={c.volume ?? 1} onChange={(e) => setClip(s.i, { volume: Number(e.target.value) }, `vol:${s.i}`)} aria-label="Clip volume" />}
          </div>
        )}
        <span className="row wrap" style={{ gap: 6 }}>
          <button className="btn ghost sm" onClick={split}>Split at playhead</button>
          <button className="btn ghost sm" onClick={duplicate}>Duplicate</button>
          <button className="btn ghost sm tl-del" onClick={remove}>Delete</button>
        </span>
      </div>
    );
  })() : s.kind === "transition" && frames[s.i] ? (
    <div className="stack-sm"><b className="small">Transition: clip {s.i + 1} → {s.i + 2}</b><TransitionPicker c={frames[s.i]} onChange={(x) => setClip(s.i, x)} /></div>
  ) : s.kind === "caption" && captions[s.i] ? (() => {
    const c = captions[s.i];
    return (
      <div className="stack-sm">
        <b className="small">Caption {s.i + 1}</b>
        <label className="field"><span>Text (*stars* highlight)</span><textarea className="input" rows={2} maxLength={160} value={c.text} onChange={(e) => setCaption(s.i, { text: e.target.value }, `cap:${s.i}`)} /></label>
        <div className="row wrap" style={{ gap: 8 }}>
          <label className="field"><span>From</span><input className="input" type="number" step={0.1} min={0} style={{ width: 76 }} value={c.start} onChange={(e) => setCaption(s.i, { start: clamp(Number(e.target.value) || 0, 0, c.end - 0.1) }, `cs:${s.i}`)} /></label>
          <label className="field"><span>To</span><input className="input" type="number" step={0.1} min={0} style={{ width: 76 }} value={c.end} onChange={(e) => setCaption(s.i, { end: clamp(Number(e.target.value) || 0, c.start + 0.1, total) }, `ce:${s.i}`)} /></label>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <label className="field"><span>Style</span><select className="input auto" value={c.style ?? "bar"} onChange={(e) => setCaption(s.i, { style: e.target.value as Caption["style"] })}><option value="bar">Ink bar</option><option value="highlight">Ochre box</option><option value="plain">Outlined text</option></select></label>
          <label className="field"><span>Place</span><select className="input auto" value={c.position ?? "bottom"} onChange={(e) => setCaption(s.i, { position: e.target.value as Caption["position"] })}><option value="bottom">Bottom</option><option value="middle">Middle</option><option value="top">Top</option></select></label>
        </div>
        <span className="row wrap" style={{ gap: 6 }}><button className="btn ghost sm" onClick={split}>Split</button><button className="btn ghost sm" onClick={duplicate}>Duplicate</button><button className="btn ghost sm tl-del" onClick={remove}>Delete</button></span>
      </div>
    );
  })() : s.kind === "track" && tracks[s.i] ? (() => {
    const k = tracks[s.i], m = media[k.media];
    return (
      <div className="stack-sm">
        <b className="small">{k.kind === "voice" ? "Voice" : "Music"} · {m?.name ?? "sound"}</b>
        <div className="seg"><button aria-pressed={k.kind === "voice"} onClick={() => setTrack(s.i, { kind: "voice" })}>Voice</button><button aria-pressed={k.kind === "music"} onClick={() => setTrack(s.i, { kind: "music" })}>Music</button></div>
        <label className="field"><span>Volume {Math.round((k.volume ?? 1) * 100)}%</span><input type="range" min={0} max={2} step={0.05} value={k.volume ?? 1} onChange={(e) => setTrack(s.i, { volume: Number(e.target.value) }, `tv:${s.i}`)} /></label>
        <div className="row wrap" style={{ gap: 8 }}>
          <label className="field"><span>Starts at</span><input className="input" type="number" step={0.1} min={0} style={{ width: 76 }} value={k.start} onChange={(e) => setTrack(s.i, { start: clamp(Number(e.target.value) || 0, 0, total) }, `ts:${s.i}`)} /></label>
          <label className="field"><span>Fade in</span><input className="input" type="number" step={0.1} min={0} max={10} style={{ width: 70 }} value={k.fadeIn ?? 0} onChange={(e) => setTrack(s.i, { fadeIn: clamp(Number(e.target.value) || 0, 0, 10) }, `fi:${s.i}`)} /></label>
          <label className="field"><span>Fade out</span><input className="input" type="number" step={0.1} min={0} max={10} style={{ width: 70 }} value={k.fadeOut ?? 0} onChange={(e) => setTrack(s.i, { fadeOut: clamp(Number(e.target.value) || 0, 0, 10) }, `fo:${s.i}`)} /></label>
        </div>
        <span className="row wrap" style={{ gap: 6 }}><button className="btn ghost sm" onClick={split}>Split at playhead</button><button className="btn ghost sm tl-del" onClick={remove}>Delete</button></span>
      </div>
    );
  })() : null;

  const W = Math.max(600, (total + 4) * pps);
  const ticks = Array.from({ length: Math.ceil(total + 4) + 1 }, (_, k) => k).filter((k) => pps >= 40 || k % 2 === 0);
  const lanes: { label: string; kind: "voice" | "music" }[] = tracks.map((k, i) => ({ label: `${k.kind === "voice" ? "Voice" : "Music"} ${tracks.slice(0, i + 1).filter((x) => x.kind === k.kind).length}`, kind: k.kind }));

  return (
    <div className="stack tl" ref={root} tabIndex={0} onKeyDown={keys}>
      <div className="tl-tools row wrap">
        <input ref={files.broll} type="file" accept="video/mp4,video/quicktime,video/webm" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) uploadFile("broll", f); }} />
        <input ref={files.photo} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) uploadFile("photo", f); }} />
        <input ref={files.voice} type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) uploadFile("voice", f); }} />
        <input ref={files.music} type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) uploadFile("music", f); }} />
        <span className="seg">
          <button onClick={() => addClip({ use: "design", slide: 0, seconds: 3, animation: "zoom-in", transition: "fade" })}>+ Design</button>
          <button onClick={() => addClip({ text: "Every skill *pays*", seconds: 2 })}>+ Text</button>
          <button disabled={!!busy} onClick={() => files.broll.current?.click()}>{busy === "broll" ? "Uploading…" : "+ B-roll"}</button>
          <button disabled={!!busy} onClick={() => files.photo.current?.click()}>{busy === "photo" ? "Uploading…" : "+ Photo"}</button>
        </span>
        <span className="seg">
          <button disabled={!!busy} onClick={() => files.voice.current?.click()}>{busy === "voice" ? "Uploading…" : "+ Voice"}</button>
          <button className={recording ? "tl-rec" : ""} disabled={!!busy && !recording} onClick={record}>{recording ? "■ Stop" : "● Record"}</button>
          <button disabled={!!busy} onClick={() => files.music.current?.click()}>{busy === "music" ? "Uploading…" : "+ Music"}</button>
          <button onClick={() => { if (!total) { toast("Add a clip first"); return; } change({ ...video, captions: [...captions, { start: r2(Math.min(t, Math.max(0, total - 0.5))), end: r2(Math.min(total, t + 2)), text: "Your caption", style: "bar" }] }); setSel({ kind: "caption", i: captions.length }); }}>+ Caption</button>
        </span>
        <button className="btn ghost sm" onClick={() => setLibrary(!library)}>Media library</button>
        <span className="seg">
          <button onClick={split} title="Split at the playhead (S)">Split</button>
          <button disabled={!sel} onClick={remove} title="Delete (Del)">Delete</button>
          <button disabled={!hist.past.length} onClick={undo} title="Undo (Ctrl+Z)" aria-label="Undo">↶</button>
          <button disabled={!hist.future.length} onClick={redo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">↷</button>
        </span>
      </div>

      {library && (
        <div className="tl-library">
          {Object.values(media).length === 0 ? <span className="small muted">Nothing uploaded yet.</span> : Object.values(media).map((m) => (
            <div key={m.id} className="tl-lib-item">
              {m.thumbUrl ? <img src={m.thumbUrl} alt="" /> : <span className="tl-lib-sound">♪</span>}
              <span className="small">{m.name ?? m.kind}{m.seconds ? ` · ${fmt(m.seconds)}` : ""}</span>
              {m.kind === "audio" ? <span className="row" style={{ gap: 4 }}><button className="btn ghost sm" onClick={() => addTrack(m, "voice")}>As voice</button><button className="btn ghost sm" onClick={() => addTrack(m, "music")}>As music</button></span>
                : <button className="btn ghost sm" onClick={() => addClip(m.kind === "video" ? { media: m.id, seconds: r2(Math.min(m.seconds ?? 3, 8)), muted: !m.hasAudio } : { media: m.id, seconds: 3, animation: "zoom-in" })}>Add</button>}
            </div>
          ))}
        </div>
      )}

      <div className="tl-top">
        <div className="stack-sm" style={{ alignItems: "center" }}>
          {rendered ? (
            <video className="tl-monitor" src={rendered} controls autoPlay style={{ width: mon }} />
          ) : (
            <div className="tl-monitor" style={{ width: mon, height: (mon * 16) / 9 }}>
              {frames.length ? <>{clipView(active, curStyle)}{prev >= 0 && clipView(prev, { ...prevStyle, zIndex: 2 })}</> : <div className="tl-mon-empty">Add a clip to start</div>}
              {caps.map((c, k) => <div key={k} className={`tl-cap ${c.style ?? "bar"} ${c.position ?? "bottom"}`} style={{ fontSize: (58 * mon) / 1080 }}>{c.text.split("*").map((x, j) => (j % 2 ? <em key={j}>{x}</em> : x))}</div>)}
            </div>
          )}
          <div className="row" style={{ gap: 6 }}>
            <button className="btn secondary sm" disabled={!frames.length} onClick={() => { setRendered(null); if (t >= total) setT(0); setPlaying(!playing); }}>{playing ? "❚❚ Pause" : "▶ Play"}</button>
            <span className="mono small">{fmt(t)} / {fmt(total)}</span>
            <button className="btn ghost sm" disabled={!frames.length || busy === "render"} onClick={() => run("render", async () => {
              setPlaying(false);
              const r = await api<{ url: string }>("POST", "/v1/admin/social/render-video", { card, video });
              setRendered(r.url);
            })}>{busy === "render" ? "Rendering…" : rendered ? "Render again" : "Render MP4"}</button>
            {rendered && <button className="linklike small" onClick={() => setRendered(null)}>Back to editing</button>}
          </div>
        </div>
        <div className="tl-inspector">{inspector}</div>
      </div>

      <div className="tl-zoom row small muted" style={{ gap: 8 }}>
        <span>Zoom</span><input type="range" min={20} max={220} value={pps} onChange={(e) => setPps(Number(e.target.value))} aria-label="Timeline zoom" />
      </div>
      <div className="tl-body">
        <div className="tl-labels">
          <div className="tl-rul-label" />
          <div className="tl-lab tl-lab-video">Video</div>
          <div className="tl-lab">Captions</div>
          {lanes.map((l, i) => <div key={i} className="tl-lab">{l.label}</div>)}
          {!lanes.length && <div className="tl-lab muted">Sound</div>}
        </div>
        <div className="tl-scroll">
          <div className="tl-canvas" style={{ width: W }} ref={lane}>
            <div className="tl-ruler" onPointerDown={seek}>
              {ticks.map((k) => <span key={k} style={{ left: k * pps }}>{k % 5 === 0 || pps >= 90 ? `${k}s` : ""}</span>)}
            </div>
            <div className="tl-lane tl-lane-video" onPointerDown={(e) => { if (e.target === e.currentTarget) setSel(null); }}>
              {frames.map((c, i) => {
                const m = c.media ? media[c.media] : null, still = stills[stillKey(c, i)];
                return (
                  <div key={i} className={`tl-clip ${sel?.kind === "clip" && sel.i === i ? "on" : ""} ${m?.kind === "video" ? "broll" : ""}`}
                    style={{ left: rows[i].start * pps + (dragX?.i === i ? dragX.dx : 0), width: Math.max(8, c.seconds * pps - 2), backgroundImage: still ? `url(${still})` : undefined, zIndex: dragX?.i === i ? 5 : 1 }}
                    onPointerDown={(e) => drag(e, "clip", i, "move")} title="Drag to reorder · drag the edges to trim">
                    <span className="tl-clip-name">{c.use === "design" ? `Design${slides > 1 ? ` ${(c.slide ?? 0) + 1}` : ""}` : m ? (m.kind === "video" ? "B-roll" : "Photo") : c.card ? "Card" : (c.text ?? "Text").replace(/\*/g, "")}</span>
                    <span className="tl-clip-sec">{c.seconds.toFixed(1)}s{c.animation && c.animation !== "none" ? " · ✦" : ""}</span>
                    {m?.kind === "video" && <span className="tl-edge left" onPointerDown={(e) => drag(e, "clip", i, "left")} />}
                    <span className="tl-edge right" onPointerDown={(e) => drag(e, "clip", i, "right")} />
                  </div>
                );
              })}
              {frames.slice(0, -1).map((c, i) => (
                <button key={`t${i}`} className={`tl-trans ${c.transition && c.transition !== "cut" ? "has" : ""} ${sel?.kind === "transition" && sel.i === i ? "on" : ""}`} style={{ left: rows[i].end * pps - 11 }}
                  title={`Transition: ${TRANS.find(([k]) => k === (c.transition ?? "cut"))?.[1]}`} onPointerDown={(e) => { e.stopPropagation(); setSel({ kind: "transition", i }); }}>{c.transition && c.transition !== "cut" ? "⧓" : "+"}</button>
              ))}
            </div>
            <div className="tl-lane">
              {captions.map((c, i) => (
                <div key={i} className={`tl-capblock ${sel?.kind === "caption" && sel.i === i ? "on" : ""}`} style={{ left: c.start * pps, width: Math.max(6, (c.end - c.start) * pps - 1) }}
                  onPointerDown={(e) => drag(e, "caption", i, "move")} title={c.text}>
                  <span>{c.text.replace(/\*/g, "")}</span>
                  <span className="tl-edge left" onPointerDown={(e) => drag(e, "caption", i, "left")} /><span className="tl-edge right" onPointerDown={(e) => drag(e, "caption", i, "right")} />
                </div>
              ))}
            </div>
            {tracks.map((k, i) => (
              <div key={i} className="tl-lane">
                <div className={`tl-sound ${k.kind} ${sel?.kind === "track" && sel.i === i ? "on" : ""}`} style={{ left: k.start * pps, width: Math.max(6, trackLen(k) * pps - 1) }}
                  onPointerDown={(e) => drag(e, "track", i, "move")} title="Drag to move · drag the edges to trim">
                  <span>{media[k.media]?.name ?? (k.kind === "voice" ? "Voice" : "Music")} · {Math.round((k.volume ?? 1) * 100)}%</span>
                  <span className="tl-edge left" onPointerDown={(e) => drag(e, "track", i, "left")} /><span className="tl-edge right" onPointerDown={(e) => drag(e, "track", i, "right")} />
                </div>
                <audio ref={(el) => { audioEls.current[i] = el; }} src={media[k.media]?.url ?? `/v1/social/uploads/${k.media}`} preload="auto" />
              </div>
            ))}
            {!tracks.length && <div className="tl-lane"><span className="small muted" style={{ padding: "8px 10px" }}>Add a voice, record one, or add music</span></div>}
            <div className="tl-playhead" style={{ left: t * pps }} onPointerDown={seek} />
          </div>
        </div>
      </div>
    </div>
  );
}

function TransitionPicker({ c, onChange }: { c: Clip; onChange: (x: Partial<Clip>) => void }) {
  return (
    <div className="row wrap" style={{ gap: 8 }}>
      <label className="field"><span>Transition into the next clip</span>
        <select className="input auto" value={c.transition ?? "cut"} onChange={(e) => onChange({ transition: e.target.value as Transition })}>{TRANS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </label>
      {c.transition && c.transition !== "cut" && <label className="field"><span>Seconds</span><input className="input" type="number" min={0.1} max={2} step={0.1} style={{ width: 70 }} value={c.transitionSeconds ?? 0.5} onChange={(e) => onChange({ transitionSeconds: clamp(Number(e.target.value) || 0.5, 0.1, 2) })} /></label>}
    </div>
  );
}
