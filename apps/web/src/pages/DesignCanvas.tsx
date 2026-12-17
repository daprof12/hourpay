import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api";
import type { Card } from "./DesignEditor";

/**
 * Canvas editing for social designs, the way Canva works: the design is drawn here (the API tags each field it draws
 * with its path in the card), a click selects an element, a double-click types into it, a drag moves it and the
 * corner handle resizes it. The toolbar changes with what is selected. Moves and resizes are kept in style.nudge,
 * which the API applies when it draws the posted image, so what you see here is what goes out.
 */

type Nudge = { dx?: number; dy?: number; s?: number };
type Sel = { kind: "field"; path: string } | { kind: "el"; name: string } | null;
type Drawn = { svg: string; width: number; height: number; elements: string[] };
type Box = { x: number; y: number; w: number; h: number };

const segs = (p: string) => p.split(".").map((s) => (/^\d+$/.test(s) ? Number(s) : s));
export function getAt(o: any, p: string): any { return segs(p).reduce((a: any, k) => (a == null ? a : a[k as any]), o); }
/** Set (or with undefined, remove) the value at a path, copying along the way. */
export function setAt(o: any, p: string, v: any): any {
  const [k, ...rest] = segs(p);
  const c: any = Array.isArray(o) ? [...o] : { ...(o ?? {}) };
  if (rest.length) c[k as any] = setAt(c[k as any] ?? (typeof rest[0] === "number" ? [] : {}), rest.join("."), v);
  else if (v === undefined) { if (Array.isArray(c)) c.splice(k as number, 1); else delete c[k as any]; }
  else c[k as any] = v;
  return c;
}
/** Keep moves and resizes with their items when a list is reordered or shortened. */
function remap(nudge: Record<string, Nudge> | undefined, list: string, f: (i: number) => number | null) {
  const out: Record<string, Nudge> = {}, pre = `${list}.`;
  for (const [k, v] of Object.entries(nudge ?? {})) {
    const m = k.startsWith(pre) ? /^(\d+)(.*)$/.exec(k.slice(pre.length)) : null;
    if (!m) { out[k] = v; continue; }
    const j = f(Number(m[1]));
    if (j !== null) out[`${pre}${j}${m[2]}`] = v;
  }
  return out;
}

const NAMES: Record<string, string> = { steps: "Step", points: "Point", stamps: "Stamp", tickets: "Ticket", lines: "Line", rows: "Row", bars: "Bar", slices: "Slice", jobs: "Job", work: "Work item", moments: "Moment", slides: "Slide", columns: "Column" };
const ELEMENT_NAME: Record<string, string> = { logo: "Logo", tag: "Tag line", stamps: "Stamps", button: "Button", punches: "Punch holes" };
const STAMP_KINDS: [string, string][] = [["ok", "Green"], ["paid", "Ochre"], ["id", "Kola"], ["new", "Clay"]];
const humanize = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase());
/** The logo and the tag line are selectable too; their settings live in the design's style. */
const VIRTUAL: Record<string, string> = { _logo: "Logo", _tag: "Tag line" };
function valueAt(card: Card, defaults: Record<string, string>, path: string): any {
  // A text the layout writes itself: the design's own words for it, else the layout's (card.copy.<id>).
  if (path.startsWith("copy.")) return getAt(card, path) ?? defaults[path] ?? "";
  if (path === "_tag") return card.style?.tagline ?? "#EverySkillPays";
  if (path === "_logo") return { logo: card.style?.logo ?? "auto" };
  return getAt(card, path);
}
function nameOf(path: string) {
  if (VIRTUAL[path]) return VIRTUAL[path];
  if (path.startsWith("copy.")) return "Text";
  const s = segs(path);
  const last = s[s.length - 1];
  if (typeof last === "number") return `${NAMES[String(s[s.length - 2])] ?? "Item"} ${last + 1}`;
  const owner = s.length > 1 && typeof s[s.length - 2] === "number" ? `${NAMES[String(s[s.length - 3])] ?? "Item"} ${(s[s.length - 2] as number) + 1} · ` : "";
  return `${owner}${humanize(String(last))}`;
}
/** The list item a path sits in (a slide's own fields don't count: slides have their own bar). */
function listOf(card: Card, path: string) {
  const s = segs(path);
  let at = -1;
  s.forEach((x, i) => { if (typeof x === "number") at = i; });
  if (at < 0) return null;
  const list = s.slice(0, at).join(".");
  if (list === "slides") return null;
  const arr = getAt(card, list);
  return Array.isArray(arr) ? { list, index: s[at] as number, item: s.slice(0, at + 1).join("."), length: arr.length } : null;
}
const parentPath = (p: string) => (p.includes(".") ? p.slice(0, p.lastIndexOf(".")) : null);
const toggleStars = (t: string) => (t.includes("*") ? t.replace(/\*/g, "") : `*${t}*`);
const clampS = (s: number) => Math.round(Math.min(3, Math.max(0.3, s)) * 100) / 100;

/** The design drawn as tagged SVG, refreshed a moment after each change (the last drawing stays while it loads). */
function useDrawn(card: Card, slide: number) {
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const key = JSON.stringify([card, slide]);
  const first = useRef(true);
  useEffect(() => {
    let gone = false;
    const t = setTimeout(() => {
      api<Drawn>("POST", "/v1/admin/social/render", { card, slide, as: "svg" })
        .then((r) => { if (gone) return; setDrawn({ ...r, svg: r.svg.replace(/^<svg([^>]*?) width="\d+" height="\d+"/, '<svg$1 width="100%" height="100%"') }); setErr(null); })
        .catch((e) => !gone && setErr((e as ApiError).problem?.title ?? "Couldn't draw the design"));
    }, first.current ? 0 : 200);
    first.current = false;
    return () => { gone = true; clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { drawn, err };
}

export function CanvasEditor({ card, change, undo, redo, canUndo, canRedo, slide, setSlide, pageTools }: {
  card: Card; change: (c: Card, coalesce?: string) => void; undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean;
  slide: number; setSlide: (n: number) => void; pageTools: React.ReactNode;
}) {
  const { drawn, err } = useDrawn(card, slide);
  const [sel, setSel] = useState<Sel>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [hoverBox, setHoverBox] = useState<Box | null>(null);
  const [fontPx, setFontPx] = useState(16);
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<{ path: string; mode: "move" | "resize"; x: number; y: number; g: SVGGElement; orig: string; moved: boolean; box: Box; ax: number; ay: number } | null>(null);
  const latest = useRef({ card, sel, editing });
  latest.current = { card, sel, editing };

  const style = (card.style ?? {}) as { nudge?: Record<string, Nudge>; hide?: string[] };
  // The layout's own words for each of its fixed texts, as the API drew them (data-copy).
  const copyDefaults = useMemo(() => {
    const out: Record<string, string> = {};
    const doc = drawn ? new DOMParser().parseFromString(drawn.svg, "image/svg+xml") : null;
    doc?.querySelectorAll("[data-copy]").forEach((g) => { out[g.getAttribute("data-f")!] = g.getAttribute("data-copy")!; });
    return out;
  }, [drawn]);
  const copy = (card.copy ?? {}) as Record<string, string>;
  const removedTexts = Object.keys(copy).filter((k) => !copy[k].trim());
  const nudge = style.nudge ?? {};
  const slides = card.template === "carousel" ? (card.slides?.length ?? 1) : 1;
  const unit = () => (drawn && wrap.current ? drawn.width / wrap.current.clientWidth : 1); // design units per screen pixel

  const nodeOf = (s: Sel | string | null): SVGGraphicsElement | null => {
    if (!wrap.current || !s) return null;
    const q = typeof s === "string" ? `[data-f="${CSS.escape(s)}"]` : s.kind === "field" ? `[data-f="${CSS.escape(s.path)}"]` : `[data-el="${CSS.escape(s.name)}"]`;
    return wrap.current.querySelector(q);
  };
  const boxOf = (n: Element | null): Box | null => {
    if (!n || !wrap.current) return null;
    const r = n.getBoundingClientRect(), w = wrap.current.getBoundingClientRect();
    return r.width || r.height ? { x: r.left - w.left, y: r.top - w.top, w: r.width, h: r.height } : null;
  };
  // Re-measure the selection whenever the drawing changes.
  useLayoutEffect(() => {
    const n = nodeOf(sel);
    setBox(boxOf(n));
    if (sel?.kind === "field" && n) {
      const t = n.querySelector("text") ?? (n.tagName === "text" ? n : null);
      setFontPx(Number(t?.getAttribute("font-size") ?? 40) / unit() * (nudge[sel.path]?.s ?? 1));
    }
    if (sel && !n && drawn) { setSel(null); setEditing(null); } // the element is gone (deleted, or hidden)
  }, [drawn, sel]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { setHoverBox(hover && hover !== (sel?.kind === "field" ? sel.path : null) ? boxOf(nodeOf(hover)) : null); }, [hover, drawn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSel(null); setEditing(null); }, [slide]);

  const setNudge = (path: string, n: Nudge | null, key?: string) => {
    const next = { ...nudge };
    if (n && (n.dx || n.dy || (n.s ?? 1) !== 1)) next[path] = n; else delete next[path];
    change({ ...card, style: { ...(card.style ?? {}), nudge: Object.keys(next).length ? next : undefined } }, key);
  };
  const setStyleKey = (k: string, v: any, key?: string) => change({ ...card, style: { ...(card.style ?? {}), [k]: v } }, key);
  const setField = (path: string, v: any, key?: string) => (path === "_tag" ? setStyleKey("tagline", v, key) : change(setAt(card, path, v), key));
  const hideEl = (name: string) => { change({ ...card, style: { ...(card.style ?? {}), hide: [...(style.hide ?? []), name] } }); setSel(null); setEditing(null); };

  // ------------------------------------------------------------------ list items
  const moveItem = (path: string, d: number) => {
    const l = listOf(card, path);
    if (!l) return;
    const j = l.index + d;
    if (j < 0 || j >= l.length) return;
    const arr = [...getAt(card, l.list)];
    [arr[l.index], arr[j]] = [arr[j], arr[l.index]];
    const c = setAt(card, l.list, arr);
    change({ ...c, style: { ...(c.style ?? {}), nudge: remap(nudge, l.list, (i) => (i === l.index ? j : i === j ? l.index : i)) } });
    setSel({ kind: "field", path: path.replace(`${l.list}.${l.index}`, `${l.list}.${j}`) });
  };
  const duplicateItem = (path: string) => {
    const l = listOf(card, path);
    if (!l) return;
    const arr = [...getAt(card, l.list)];
    arr.splice(l.index + 1, 0, structuredClone(arr[l.index]));
    const c = setAt(card, l.list, arr);
    change({ ...c, style: { ...(c.style ?? {}), nudge: remap(nudge, l.list, (i) => (i > l.index ? i + 1 : i)) } });
  };
  const remove = (path: string) => {
    if (VIRTUAL[path]) { hideEl(path.slice(1)); return; }
    const l = listOf(card, path);
    if (l && l.item === path) { // a whole list item: take it out of the list
      if (l.length <= 1 && l.list !== "stamps") { setField(path, ""); return; }
      const arr = (getAt(card, l.list) as any[]).filter((_, i) => i !== l.index);
      const c = setAt(card, l.list, arr);
      change({ ...c, style: { ...(c.style ?? {}), nudge: remap(nudge, l.list, (i) => (i === l.index ? null : i > l.index ? i - 1 : i)) } });
    } else {
      // texts are emptied (the layout leaves them out), anything else is taken off
      change(setAt(card, path, typeof getAt(card, path) === "object" ? undefined : ""));
    }
    setSel(null); setEditing(null);
  };

  // ------------------------------------------------------------------ pointer: select, move, resize
  function down(e: React.PointerEvent) {
    if (e.button !== 0 || editing) return;
    const t = e.target as Element;
    const f = t.closest?.("[data-f]") as SVGGElement | null, el = t.closest?.("[data-el]") as SVGGElement | null;
    if (!f && !el) { setSel(null); return; }
    const s: Sel = f ? { kind: "field", path: f.getAttribute("data-f")! } : { kind: "el", name: el!.getAttribute("data-el")! };
    setSel(s);
    if (f) start(e, f.getAttribute("data-f")!, f, "move");
  }
  function start(e: React.PointerEvent, path: string, g: SVGGElement, mode: "move" | "resize") {
    const b = boxOf(g);
    if (!b) return;
    const n = nudge[path] ?? {};
    // the same anchor the API scales about: the first x/y the element draws at, after its own move
    const html = g.outerHTML.slice(0, 1500);
    const ax = Number(/\b(?:x|cx)="(-?[\d.]+)"/.exec(html.slice(html.indexOf(">")))?.[1] ?? 0) + (n.dx ?? 0);
    const ay = Number(/\b(?:y|cy)="(-?[\d.]+)"/.exec(html.slice(html.indexOf(">")))?.[1] ?? 0) + (n.dy ?? 0);
    drag.current = { path, mode, x: e.clientX, y: e.clientY, g, orig: g.getAttribute("transform") ?? "", moved: false, box: b, ax, ay };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  }
  function onMove(e: PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const px = e.clientX - d.x, py = e.clientY - d.y;
    if (!d.moved && Math.hypot(px, py) < 4) return;
    d.moved = true;
    const u = unit();
    if (d.mode === "move") {
      d.g.setAttribute("transform", `translate(${px * u} ${py * u}) ${d.orig}`);
      setBox({ ...d.box, x: d.box.x + px, y: d.box.y + py });
    } else {
      const f = Math.max(0.2, (d.box.w + px) / d.box.w);
      d.g.setAttribute("transform", `translate(${d.ax} ${d.ay}) scale(${f}) translate(${-d.ax} ${-d.ay}) ${d.orig}`);
      setBox({ ...d.box, w: d.box.w * f, h: d.box.h * f });
    }
  }
  function onUp(e: PointerEvent) {
    window.removeEventListener("pointermove", onMove);
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    const u = unit(), n = latest.current.card.style?.nudge?.[d.path] ?? {};
    const px = e.clientX - d.x, py = e.clientY - d.y;
    if (d.mode === "move") setNudge(d.path, { ...n, dx: Math.round((n.dx ?? 0) + px * u), dy: Math.round((n.dy ?? 0) + py * u) });
    else setNudge(d.path, { ...n, s: clampS((n.s ?? 1) * Math.max(0.2, (d.box.w + px) / d.box.w)) });
  }

  // ------------------------------------------------------------------ keyboard: undo, delete, nudge with arrows
  useEffect(() => {
    function key(e: KeyboardEvent) {
      const tg = e.target as HTMLElement;
      if (tg && (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA" || tg.tagName === "SELECT" || tg.isContentEditable)) return;
      if (!wrap.current?.closest(".editor")?.contains(document.activeElement) && document.activeElement !== document.body) return;
      const { sel: s } = latest.current;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
      if (!s) return;
      if (e.key === "Escape") { setSel(null); return; }
      if (s.kind !== "field") return;
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); remove(s.path); return; }
      if (e.key === "Enter" && typeof valueAt(latest.current.card, copyDefaults, s.path) === "string") { e.preventDefault(); setEditing(s.path); return; }
      const step = e.shiftKey ? 20 : 4;
      const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (mv) {
        e.preventDefault();
        const n = latest.current.card.style?.nudge?.[s.path] ?? {};
        setNudge(s.path, { ...n, dx: (n.dx ?? 0) + mv[0], dy: (n.dy ?? 0) + mv[1] }, `arrow:${s.path}`);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }); // re-bound each render so the handlers see the current design

  // ------------------------------------------------------------------ the toolbar for what's selected
  const path = sel?.kind === "field" ? sel.path : null;
  const value = path ? valueAt(card, copyDefaults, path) : undefined;
  const isText = typeof value === "string" || typeof value === "number";
  const isStamp = !!value && typeof value === "object" && "text" in value && "kind" in value;
  const isLogo = path === "_logo";
  const list = path ? listOf(card, path) : null;
  const up = path ? parentPath(path) : null;
  const upTagged = up && nodeOf(up) ? up : list && list.item !== path && nodeOf(list.item) ? list.item : null;
  const n = path ? nudge[path] : undefined;

  const toolbar = !sel ? (
    <div className="canvas-tools">{pageTools}
      {removedTexts.length > 0 && <button className="btn ghost sm" onClick={() => { const c = { ...copy }; for (const k of removedTexts) delete c[k]; change({ ...card, copy: Object.keys(c).length ? c : undefined }); }}>Bring back {removedTexts.length === 1 ? "the removed text" : `${removedTexts.length} removed texts`}</button>}
      {Object.keys(nudge).length > 0 && <button className="btn ghost sm" onClick={() => change({ ...card, style: { ...(card.style ?? {}), nudge: undefined } })}>Reset all positions</button>}</div>
  ) : sel.kind === "el" ? (
    <div className="canvas-tools">
      <b className="small">{ELEMENT_NAME[sel.name] ?? sel.name}</b>
      <button className="btn ghost sm" onClick={() => { change({ ...card, style: { ...(card.style ?? {}), hide: [...(style.hide ?? []), sel.name] } }); setSel(null); }}>Hide</button>
      <span className="small muted">Show it again from the page tools (click the background).</span>
    </div>
  ) : (
    <div className="canvas-tools">
      <b className="small">{nameOf(sel.path)}</b>
      {isText && <>
        <button className="btn secondary sm" onClick={() => setEditing(sel.path)}>Edit text</button>
        {typeof value === "string" && !VIRTUAL[sel.path] && <button className="btn ghost sm" title="Highlight the words in the brand colour (*stars* in the text)" onClick={() => setField(sel.path, toggleStars(value))}>{value.includes("*") ? "Remove highlight" : "Highlight"}</button>}
      </>}
      {isLogo && (
        <select className="input auto" aria-label="Logo version" value={card.style?.logo ?? "auto"} onChange={(e) => setStyleKey("logo", e.target.value === "auto" ? undefined : e.target.value)}>
          <option value="auto">Logo to suit the background</option><option value="light">Logo for pale backgrounds</option><option value="dark">Logo for dark backgrounds</option>
        </select>
      )}
      {path?.startsWith("copy.") && getAt(card, path) !== undefined && <button className="btn ghost sm" onClick={() => { const c = { ...copy }; delete c[path.slice(5)]; change({ ...card, copy: Object.keys(c).length ? c : undefined }); }}>Back to the original text</button>}
      {path === "_tag" && card.style?.tagline && <button className="btn ghost sm" onClick={() => setStyleKey("tagline", undefined)}>Back to #EverySkillPays</button>}
      {isStamp && <>
        <input className="input auto" style={{ width: 150 }} maxLength={24} value={value.text} aria-label="Stamp text" onChange={(e) => setField(`${sel.path}.text`, e.target.value, `type:${sel.path}`)} />
        <select className="input auto" value={value.kind} aria-label="Stamp colour" onChange={(e) => setField(`${sel.path}.kind`, e.target.value)}>
          {STAMP_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </>}
      <span className="seg" title="Size">
        <button onClick={() => setNudge(sel.path, { ...n, s: clampS((n?.s ?? 1) / 1.1) })} aria-label="Smaller">A−</button>
        <button disabled style={{ minWidth: 48 }}>{Math.round((n?.s ?? 1) * 100)}%</button>
        <button onClick={() => setNudge(sel.path, { ...n, s: clampS((n?.s ?? 1) * 1.1) })} aria-label="Bigger">A+</button>
      </span>
      {n && <button className="btn ghost sm" onClick={() => setNudge(sel.path, null)}>Reset position</button>}
      {list && <span className="seg">
        <button disabled={list.index === 0} onClick={() => moveItem(list.item, -1)} aria-label="Move up in the list">↑</button>
        <button disabled={list.index >= list.length - 1} onClick={() => moveItem(list.item, 1)} aria-label="Move down in the list">↓</button>
        <button onClick={() => duplicateItem(list.item)} disabled={list.length >= 10}>Duplicate</button>
      </span>}
      {upTagged && <button className="btn ghost sm" onClick={() => setSel({ kind: "field", path: upTagged })}>Select {nameOf(upTagged).toLowerCase()}</button>}
      <button className="btn ghost sm canvas-del" onClick={() => remove(list && !isText ? list.item : sel.path)}>Delete</button>
    </div>
  );

  const ratio = drawn ? drawn.width / drawn.height : 1;
  return (
    <div className="stack-sm canvas-editor">
      <div className="row-between wrap canvas-bar">
        {toolbar}
        <span className="seg">
          <button disabled={!canUndo} onClick={undo} title="Undo (Ctrl+Z)" aria-label="Undo">↶</button>
          <button disabled={!canRedo} onClick={redo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">↷</button>
        </span>
      </div>
      <div className="canvas-stage" onPointerDown={(e) => { if (e.target === e.currentTarget) setSel(null); }}>
        {drawn ? (
          <div ref={wrap} className="canvas-paper" style={{ aspectRatio: `${drawn.width} / ${drawn.height}`, width: `min(100%, calc(68vh * ${ratio}))` }}
            onPointerDown={down}
            onDoubleClick={(e) => { const f = (e.target as Element).closest?.("[data-f]"); const p = f?.getAttribute("data-f"); if (p && typeof valueAt(card, copyDefaults, p) !== "object") { setSel({ kind: "field", path: p }); setEditing(p); } }}
            onPointerMove={(e) => { if (drag.current) return; const f = (e.target as Element).closest?.("[data-f],[data-el]"); setHover(f?.getAttribute("data-f") ?? null); }}
            onPointerLeave={() => setHover(null)}>
            <div className="canvas-svg" dangerouslySetInnerHTML={{ __html: drawn.svg }} />
            {hoverBox && !editing && <div className="canvas-hover" style={{ left: hoverBox.x, top: hoverBox.y, width: hoverBox.w, height: hoverBox.h }} />}
            {box && !editing && (
              <div className="canvas-sel" style={{ left: box.x - 4, top: box.y - 4, width: box.w + 8, height: box.h + 8 }}>
                {sel?.kind === "field" && <span className="canvas-handle" title="Drag to resize"
                  onPointerDown={(e) => { e.stopPropagation(); const g = nodeOf(sel) as SVGGElement | null; if (g) start(e, sel.path, g, "resize"); }} />}
              </div>
            )}
            {editing && box && (
              <textarea className="canvas-text" autoFocus maxLength={editing === "_tag" ? 32 : undefined}
                style={{ left: box.x - 6, top: box.y - 6, width: Math.max(box.w + 12, 160), minHeight: box.h + 12, fontSize: Math.max(12, Math.min(fontPx, 48)) }}
                value={String(valueAt(card, copyDefaults, editing) ?? "")}
                onChange={(e) => setField(editing, e.target.value, `type:${editing}`)}
                onBlur={() => setEditing(null)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); setEditing(null); }
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") { // star the selected words
                    e.preventDefault();
                    const ta = e.currentTarget, a = ta.selectionStart, b = ta.selectionEnd, v = ta.value;
                    if (b > a) setField(editing, `${v.slice(0, a)}*${v.slice(a, b)}*${v.slice(b)}`);
                  }
                }} />
            )}
          </div>
        ) : <div className="muted small" style={{ padding: 40 }}>{err ?? "Drawing…"}</div>}
      </div>
      {err && drawn && <p className="banner warn small" style={{ margin: 0 }}>{err}</p>}
      <div className="row-between wrap small muted">
        <span>{editing ? "Typing: Ctrl+B highlights the selected words · Esc when done" : "Click to select · double-click to type · drag to move · corner to resize · arrows nudge"}</span>
        {slides > 1 && (
          <span className="row" style={{ gap: 4 }}>
            <button className="btn sm ghost" disabled={slide === 0} onClick={() => setSlide(slide - 1)} aria-label="Previous slide">‹</button>
            <span className="mono">Slide {Math.min(slide, slides - 1) + 1} / {slides}</span>
            <button className="btn sm ghost" disabled={slide >= slides - 1} onClick={() => setSlide(slide + 1)} aria-label="Next slide">›</button>
            <button className="btn sm ghost" disabled={slides >= 10} onClick={() => { const s = [...card.slides]; s.splice(slide + 1, 0, structuredClone(s[slide])); change({ ...card, slides: s, style: { ...(card.style ?? {}), nudge: remap(nudge, "slides", (i) => (i > slide ? i + 1 : i)) } }); setSlide(slide + 1); }}>Duplicate slide</button>
            <button className="btn sm ghost canvas-del" disabled={slides <= 2} onClick={() => { const s = card.slides.filter((_: any, i: number) => i !== slide); change({ ...card, slides: s, style: { ...(card.style ?? {}), nudge: remap(nudge, "slides", (i) => (i === slide ? null : i > slide ? i - 1 : i)) } }); setSlide(Math.max(0, slide - 1)); }}>Delete slide</button>
          </span>
        )}
      </div>
    </div>
  );
}
