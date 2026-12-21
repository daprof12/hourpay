import { deflateRawSync } from "node:zlib";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FONT_DIR } from "./fonts.js"; // before sharp: it reads the font setup once, when it loads
import sharp from "sharp";

/**
 * Hourpay's designs as a PowerPoint file, so Canva's design import opens them as separate elements: each text is a text
 * box, each shape a shape, and the logo and photos are pictures. (A design uploaded as an image is one flat picture.)
 *
 * The input is the SVG the designs are drawn with (cards.ts), which uses few things: rect, circle, line, image, text
 * with coloured tspans, and groups that move, turn or scale. Anything else is left out, so a new kind of shape in
 * cards.ts must be added here too (the tests draw every template and fail on one that isn't known).
 */

/** A video on a page, under the page's other elements. */
export type PageClip = { mp4: Buffer; poster: Buffer; x: number; y: number; w: number; h: number; name: string };
export type Page = { svg: string; clips?: PageClip[]; fade?: boolean };
type M = [number, number, number, number, number, number];
type Item =
  | { k: "rect"; cx: number; cy: number; w: number; h: number; rot: number; r: number; fill: string | null; alpha: number; stroke: Stroke | null; name: string }
  | { k: "ellipse"; cx: number; cy: number; w: number; h: number; fill: string | null; alpha: number; stroke: Stroke | null }
  | { k: "ring"; cx: number; cy: number; r: number; width: number; from: number; to: number; color: string }
  | { k: "line"; x1: number; y1: number; x2: number; y2: number; stroke: Stroke }
  | { k: "image"; cx: number; cy: number; w: number; h: number; rot: number; data: Buffer; ext: "png" | "jpeg"; crop: { x: number; y: number }; name: string }
  | { k: "text"; x: number; y: number; size: number; lh: number; rot: number; anchor: "start" | "middle" | "end"; font: string; weight: number; spacing: number; alpha: number; lines: Span[][] }
  | { k: "group"; items: Item[] };
type Stroke = { color: string; width: number; dash: boolean; alpha: number };
type Span = { t: string; color: string; weight: number };

const EMU = 9525; // one CSS pixel
/** Canva has no Schibsted Grotesk and would use Arial: Libre Franklin is the closest font it has. */
const CANVA_FONT: Record<string, string> = { "Schibsted Grotesk": "Libre Franklin" };
const emu = (n: number) => Math.round(n * EMU);
const unesc = (t: string) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&");
// XML 1.0 has no place for control characters: one would make the whole file unreadable.
const xml = (t: string) => t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hex = (c: string) => { const h = c.replace("#", ""); return (h.length === 3 ? [...h].map((x) => x + x).join("") : h).toUpperCase(); };

// ------------------------------------------------------------------------------------------------- text measuring
type Font = { upm: number; ascent: number; descent: number; width: (cp: number) => number };
const fonts = new Map<string, Font | null>();
const WEIGHTS: [number, string][] = [[400, "Regular"], [500, "Medium"], [600, "SemiBold"], [700, "Bold"], [800, "ExtraBold"]];
/** Letter widths and line heights straight from the kit's font files (hmtx and cmap format 4). */
function font(family: string, weight: number): Font | null {
  const mono = /mono/i.test(family), name = mono ? "IBMPlexMono" : "SchibstedGrotesk";
  const w = WEIGHTS.filter(([n]) => n <= Math.max(400, mono ? Math.min(600, weight) : weight)).pop()![1];
  const file = join(FONT_DIR, `${name}-${w}.ttf`);
  if (!fonts.has(file)) fonts.set(file, existsSync(file) ? readFont(readFileSync(file)) : null);
  return fonts.get(file)!;
}
function readFont(b: Buffer): Font | null {
  const at: Record<string, number> = {};
  for (let i = 0, n = b.readUInt16BE(4); i < n; i++) at[b.toString("latin1", 12 + i * 16, 16 + i * 16)] = b.readUInt32BE(12 + i * 16 + 8);
  let sub = 0;
  for (let i = 0, n = b.readUInt16BE(at.cmap + 2); i < n; i++) {
    const o = at.cmap + b.readUInt32BE(at.cmap + 4 + i * 8 + 4);
    if (b.readUInt16BE(o) === 4) sub = o;
  }
  if (!sub) return null;
  const seg = b.readUInt16BE(sub + 6) / 2, longs = b.readUInt16BE(at.hhea + 34);
  const glyph = (cp: number) => {
    for (let i = 0; i < seg; i++) {
      if (b.readUInt16BE(sub + 14 + i * 2) < cp) continue;
      const start = b.readUInt16BE(sub + 16 + seg * 2 + i * 2);
      if (start > cp) return 0;
      const delta = b.readUInt16BE(sub + 16 + seg * 4 + i * 2), ro = sub + 16 + seg * 6 + i * 2, range = b.readUInt16BE(ro);
      if (!range) return (cp + delta) & 0xffff;
      const g = b.readUInt16BE(ro + range + (cp - start) * 2);
      return g ? (g + delta) & 0xffff : 0;
    }
    return 0;
  };
  return {
    upm: b.readUInt16BE(at.head + 18), ascent: b.readInt16BE(at.hhea + 4), descent: -b.readInt16BE(at.hhea + 6),
    width: (cp) => b.readUInt16BE(at.hmtx + Math.min(glyph(cp), longs - 1) * 4),
  };
}
function measure(spans: Span[], family: string, size: number, spacing: number) {
  let w = 0;
  for (const s of spans) {
    const f = font(family, s.weight);
    for (const ch of s.t) w += (f ? (f.width(ch.codePointAt(0)!) / f.upm) * size : size * 0.58) + spacing;
  }
  return w;
}

// ------------------------------------------------------------------------------------------------------ reading svg
const mul = (a: M, b: M): M => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const pt = (m: M, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] as const;
function matrix(t: string | undefined): M {
  let m: M = [1, 0, 0, 1, 0, 0];
  for (const [, fn, args] of (t ?? "").matchAll(/(\w+)\(([^)]*)\)/g)) {
    const [a, b, c] = args.split(/[\s,]+/).filter(Boolean).map(Number);
    if (fn === "translate") m = mul(m, [1, 0, 0, 1, a, b ?? 0]);
    else if (fn === "scale") m = mul(m, [a, 0, 0, b ?? a, 0, 0]);
    else if (fn === "rotate") {
      const r = (a * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
      m = mul(mul(mul(m, [1, 0, 0, 1, b ?? 0, c ?? 0]), [cos, sin, -sin, cos, 0, 0]), [1, 0, 0, 1, -(b ?? 0), -(c ?? 0)]);
    }
  }
  return m;
}
const attrsOf = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]])) as Record<string, string>;
const KNOWN = new Set(["svg", "g", "rect", "circle", "line", "image", "text"]);
/** Kinds of shape in an svg that can't be turned into an element (for the tests). */
export const unknownShapes = (svg: string) => [...new Set([...svg.replace(/<defs>[\s\S]*?<\/defs>/g, "").replace(/<!--[\s\S]*?-->/g, "").matchAll(/<([a-zA-Z]+)/g)].map((m) => m[1]).filter((t) => !KNOWN.has(t) && t !== "tspan"))];

export async function readSvg(svg: string): Promise<{ w: number; h: number; items: Item[] }> {
  const head = attrsOf(/^<svg[^>]*>/.exec(svg)?.[0] ?? "");
  const root: Item[] = [], stack: { m: M; into: Item[]; alpha: number }[] = [{ m: [1, 0, 0, 1, 0, 0], into: root, alpha: 1 }];
  const body = svg.replace(/^<svg[^>]*>/, "").replace(/<defs>[\s\S]*?<\/defs>/g, "").replace(/<!--[\s\S]*?-->/g, "");
  for (const [whole, close, tag, , inner] of body.matchAll(/<(\/?)(g|rect|circle|line|image|text)\b((?:"[^"]*"|[^">])*)>(?:(?<=<text\b(?:"[^"]*"|[^">])*>)([\s\S]*?)<\/text>)?/g)) {
    const top = stack[stack.length - 1];
    if (tag === "g") {
      if (close) { stack.pop(); continue; }
      const a = attrsOf(whole), m = mul(top.m, matrix(a.transform));
      let into = top.into;
      // A turned group is one thing to people (a stamp): keep it together, to move as one.
      if (/rotate/.test(a.transform ?? "")) { const g: Item = { k: "group", items: [] }; into.push(g); into = g.items; }
      stack.push({ m, into, alpha: top.alpha * Number(a.opacity ?? 1) });
      continue;
    }
    if (close) continue;
    const a = attrsOf(/^<[a-z]+\b(?:"[^"]*"|[^">])*>/.exec(whole)![0]);
    const m = a.transform ? mul(top.m, matrix(a.transform)) : top.m;
    const scale = Math.hypot(m[0], m[1]), rot = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
    const n = (k: string, d = 0) => (a[k] === undefined ? d : Number(a[k]));
    const alpha = top.alpha * n("opacity", 1), sw = n("stroke-width", 1) * scale;
    const stroke: Stroke | null = a.stroke && a.stroke !== "none" ? { color: a.stroke, width: sw, dash: !!a["stroke-dasharray"], alpha } : null;
    const fill = a.fill === "none" ? null : a.fill ?? "#000000";

    if (tag === "rect") {
      const w = n("width"), h = n("height"), [cx, cy] = pt(m, n("x") + w / 2, n("y") + h / 2);
      if (w > 0 && h > 0) top.into.push({ k: "rect", cx, cy, w: w * scale, h: h * scale, rot, r: Math.min(n("rx"), w / 2, h / 2) * scale, fill, alpha, stroke, name: "Shape" });
    } else if (tag === "circle") {
      const [cx, cy] = pt(m, n("cx"), n("cy")), r = n("r") * scale;
      const dash = a["stroke-dasharray"]?.split(/[\s,]+/).map(Number);
      if (!fill && stroke && dash?.length === 2) { // a slice of a donut: part of the circle's outline
        const around = 2 * Math.PI * n("r"), from = -n("stroke-dashoffset") / around, share = Math.min(1, dash[0] / around);
        if (share > 0) top.into.push({ k: "ring", cx, cy, r, width: sw, from: rot / 360 + from, to: rot / 360 + from + share, color: stroke.color });
      } else top.into.push({ k: "ellipse", cx, cy, w: r * 2, h: r * 2, fill, alpha, stroke });
    } else if (tag === "line") {
      const [x1, y1] = pt(m, n("x1"), n("y1")), [x2, y2] = pt(m, n("x2"), n("y2"));
      if (stroke) top.into.push({ k: "line", x1, y1, x2, y2, stroke });
    } else if (tag === "image") {
      const d = /^data:image\/(png|jpeg);base64,(.+)$/s.exec(a.href ?? "");
      if (!d) continue;
      const data = Buffer.from(d[2], "base64"), meta = await sharp(data).metadata();
      let x = n("x"), y = n("y"), w = n("width"), h = n("height");
      const crop = { x: 0, y: 0 }, iw = meta.width!, ih = meta.height!;
      if (/slice/.test(a.preserveAspectRatio ?? "")) { // fills its box: the overhang is cropped
        const s = Math.max(w / iw, h / ih);
        crop.x = Math.max(0, (1 - w / (iw * s)) / 2); crop.y = Math.max(0, (1 - h / (ih * s)) / 2);
      } else { // fits in its box, left and centred
        const s = Math.min(w / iw, h / ih);
        y += (h - ih * s) / 2; if (!/xMin/.test(a.preserveAspectRatio ?? "")) x += (w - iw * s) / 2;
        w = iw * s; h = ih * s;
      }
      const [cx, cy] = pt(m, x + w / 2, y + h / 2);
      top.into.push({ k: "image", cx, cy, w: w * scale, h: h * scale, rot, data, ext: d[1] as "png" | "jpeg", crop, name: d[1] === "png" ? "Logo" : "Photo" });
    } else if (tag === "text") {
      const base = { color: a.fill ?? "#000000", weight: Number(a["font-weight"] ?? 400) };
      const spans: Span[] = [];
      let last = 0;
      const add = (t: string, o: Partial<Span> = {}) => { if (t) spans.push({ ...base, ...o, t: unesc(t) }); };
      for (const s of (inner ?? "").matchAll(/<tspan\b([^>]*)>([\s\S]*?)<\/tspan>/g)) {
        add(inner.slice(last, s.index)); last = s.index! + s[0].length;
        const sa = attrsOf(s[1]);
        add(s[2], { ...(sa.fill ? { color: sa.fill } : {}), ...(sa["font-weight"] ? { weight: Number(sa["font-weight"]) } : {}) });
      }
      add((inner ?? "").slice(last));
      if (!spans.some((s) => s.t.trim())) continue;
      const [x, y] = pt(m, n("x"), n("y"));
      const it: Item = { k: "text", x, y, size: n("font-size", 16) * scale, lh: 0, rot, anchor: (a["text-anchor"] as any) ?? "start",
        font: (a["font-family"] ?? "Arial").split(",")[0].replace(/'/g, "").trim(), weight: base.weight, spacing: n("letter-spacing") * scale, alpha, lines: [spans] };
      // The next line of a wrapped text joins the text box above it, so a headline is edited as one text.
      const p = top.into[top.into.length - 1];
      if (p?.k === "text" && p.rot === 0 && rot === 0 && p.x === it.x && p.size === it.size && p.font === it.font && p.weight === it.weight && p.anchor === it.anchor && p.spacing === it.spacing) {
        const gap = y - (p.y + (p.lines.length - 1) * p.lh);
        if (gap > it.size * 0.8 && gap < it.size * 1.6 && (p.lines.length === 1 || Math.abs(gap - p.lh) < 0.5)) { p.lh = gap; p.lines.push(spans); continue; }
      }
      top.into.push(it);
    }
  }
  return { w: Number(head.width), h: Number(head.height), items: root };
}

// ----------------------------------------------------------------------------------------------------- writing slides
type Ctx = { id: number; media: Map<Buffer | string, { file: string; rid: string }>; rels: string[]; add: (data: Buffer, ext: string) => string };
const solid = (c: string, alpha = 1) => `<a:solidFill><a:srgbClr val="${hex(c)}">${alpha < 1 ? `<a:alpha val="${Math.round(alpha * 100000)}"/>` : ""}</a:srgbClr></a:solidFill>`;
const ln = (s: Stroke | null) => (s ? `<a:ln w="${emu(s.width)}">${solid(s.color, s.alpha)}${s.dash ? '<a:prstDash val="dash"/>' : ""}</a:ln>` : "<a:ln><a:noFill/></a:ln>");
const xfrm = (cx: number, cy: number, w: number, h: number, rot = 0, tag = "a:xfrm") =>
  `<${tag}${Math.abs(rot) > 0.01 ? ` rot="${Math.round((((rot % 360) + 360) % 360) * 60000)}"` : ""}><a:off x="${emu(cx - w / 2)}" y="${emu(cy - h / 2)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></${tag}>`;
const shape = (c: Ctx, name: string, geo: string, x: string, fill: string, line: string, text = "") => {
  const id = ++c.id;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr${text ? ' txBox="1"' : ""}/><p:nvPr/></p:nvSpPr><p:spPr>${x}${geo}${fill}${line}</p:spPr>${text || "<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang=\"en-GB\"/></a:p></p:txBody>"}</p:sp>`;
};
const preset = (n: string, av = "") => `<a:prstGeom prst="${n}"><a:avLst>${av}</a:avLst></a:prstGeom>`;

function box(it: Item): [number, number, number, number] {
  if (it.k === "group") { const b = it.items.map(box); return [Math.min(...b.map((x) => x[0])), Math.min(...b.map((x) => x[1])), Math.max(...b.map((x) => x[2])), Math.max(...b.map((x) => x[3]))]; }
  if (it.k === "line") return [Math.min(it.x1, it.x2), Math.min(it.y1, it.y2), Math.max(it.x1, it.x2), Math.max(it.y1, it.y2)];
  if (it.k === "ring") { const r = it.r + it.width / 2; return [it.cx - r, it.cy - r, it.cx + r, it.cy + r]; }
  const t = it.k === "text" ? textBox(it) : it;
  return [t.cx - t.w / 2, t.cy - t.h / 2, t.cx + t.w / 2, t.cy + t.h / 2];
}
/** Where a text's box goes so its first line sits on the svg's baseline. */
function textBox(it: Extract<Item, { k: "text" }>) {
  const f = font(it.font, it.weight), asc = f ? f.ascent / f.upm : 0.95, desc = f ? f.descent / f.upm : 0.25;
  const natural = (asc + desc) * it.size, lh = it.lh || natural;
  // A little slack: Canva's own copy of the font may run slightly wider, and a line must not wrap.
  const w = Math.max(...it.lines.map((l) => measure(l, it.font, it.size, it.spacing))) * 1.03 + it.size * 0.2;
  const h = lh * it.lines.length;
  const left = it.anchor === "middle" ? -w / 2 : it.anchor === "end" ? -w : 0;
  const top = -(asc * it.size + (lh - natural) / 2); // extra line spacing is shared above and below the letters
  const r = (it.rot * Math.PI) / 180, dx = left + w / 2, dy = top + h / 2;
  return { cx: it.x + dx * Math.cos(r) - dy * Math.sin(r), cy: it.y + dx * Math.sin(r) + dy * Math.cos(r), w, h, pct: lh / natural };
}

function draw(c: Ctx, it: Item): string {
  switch (it.k) {
    case "rect":
      return shape(c, it.name, it.r > 0 ? preset("roundRect", `<a:gd name="adj" fmla="val ${Math.round((it.r / Math.min(it.w, it.h)) * 100000)}"/>`) : preset("rect"),
        xfrm(it.cx, it.cy, it.w, it.h, it.rot), it.fill ? solid(it.fill, it.alpha) : "<a:noFill/>", ln(it.stroke));
    case "ellipse":
      return shape(c, "Circle", preset("ellipse"), xfrm(it.cx, it.cy, it.w, it.h), it.fill ? solid(it.fill, it.alpha) : "<a:noFill/>", ln(it.stroke));
    case "ring": { // drawn as a filled outline of the slice: every importer understands that
      const R = it.r + it.width / 2, r = it.r - it.width / 2, n = Math.max(6, Math.ceil((it.to - it.from) * 90)), S = 10000;
      const p = (rad: number, t: number) => `<a:pt x="${Math.round(((R + rad * Math.cos(t * 2 * Math.PI)) / (2 * R)) * S)}" y="${Math.round(((R + rad * Math.sin(t * 2 * Math.PI)) / (2 * R)) * S)}"/>`;
      const at = (i: number) => it.from + ((it.to - it.from) * i) / n;
      const pts = [...Array.from({ length: n + 1 }, (_, i) => p(R, at(i))), ...Array.from({ length: n + 1 }, (_, i) => p(r, at(n - i)))];
      const path = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${S}" h="${S}"><a:moveTo>${pts[0]}</a:moveTo>${pts.slice(1).map((q) => `<a:lnTo>${q}</a:lnTo>`).join("")}<a:close/></a:path></a:pathLst></a:custGeom>`;
      return shape(c, "Slice", path, xfrm(it.cx, it.cy, 2 * R, 2 * R), solid(it.color), ln(null));
    }
    case "line": {
      const id = ++c.id, [x1, y1, x2, y2] = box(it), flip = (it.x2 - it.x1) * (it.y2 - it.y1) < 0;
      return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="Line ${id}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm${flip ? ' flipV="1"' : ""}><a:off x="${emu(x1)}" y="${emu(y1)}"/><a:ext cx="${emu(x2 - x1)}" cy="${emu(y2 - y1)}"/></a:xfrm>${preset("line")}${ln(it.stroke)}</p:spPr></p:cxnSp>`;
    }
    case "image": {
      const id = ++c.id, rid = c.add(it.data, it.ext), l = Math.round(it.crop.x * 100000), t = Math.round(it.crop.y * 100000);
      return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${it.name} ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/>${l || t ? `<a:srcRect l="${l}" t="${t}" r="${l}" b="${t}"/>` : ""}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(it.cx, it.cy, it.w, it.h, it.rot)}${preset("rect")}</p:spPr></p:pic>`;
    }
    case "text": {
      const b = textBox(it), algn = { start: "l", middle: "ctr", end: "r" }[it.anchor];
      const face = xml(CANVA_FONT[it.font] ?? it.font);
      const run = (s: Span) => `<a:r><a:rPr lang="en-GB" sz="${Math.round(it.size * 75)}" b="${s.weight >= 600 ? 1 : 0}"${it.spacing ? ` spc="${Math.round(it.spacing * 75)}"` : ""} dirty="0">${solid(s.color, it.alpha)}<a:latin typeface="${face}"/><a:ea typeface="${face}"/><a:cs typeface="${face}"/></a:rPr><a:t>${xml(s.t)}</a:t></a:r>`;
      const para = `<a:p><a:pPr algn="${algn}"><a:lnSpc><a:spcPct val="${Math.round(b.pct * 100000)}"/></a:lnSpc></a:pPr>${it.lines.map((l) => l.map(run).join("")).join(`<a:br><a:rPr lang="en-GB" sz="${Math.round(it.size * 75)}"/></a:br>`)}</a:p>`;
      return shape(c, "Text", preset("rect"), xfrm(b.cx, b.cy, b.w, b.h, it.rot), "<a:noFill/>", "",
        `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>${para}</p:txBody>`);
    }
    case "group": {
      const id = ++c.id, [x1, y1, x2, y2] = box(it), a = `x="${emu(x1)}" y="${emu(y1)}"`, e = `cx="${emu(x2 - x1)}" cy="${emu(y2 - y1)}"`;
      return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="Group ${id}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off ${a}/><a:ext ${e}/><a:chOff ${a}/><a:chExt ${e}/></a:xfrm></p:grpSpPr>${it.items.map((x) => draw(c, x)).join("")}</p:grpSp>`;
    }
  }
}

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", PKG = "http://schemas.openxmlformats.org/package/2006";
const relsXml = (r: string[]) => `${XML}<Relationships xmlns="${PKG}/relationships">${r.join("")}</Relationships>`;
const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${type.startsWith("http") ? type : `${REL}/${type}`}" Target="${target}"/>`;
const TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const MAP = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
const color = (n: string, v: string) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
const THEME = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Hourpay"><a:themeElements><a:clrScheme name="Hourpay">${color("dk1", "111412")}${color("lt1", "FFFDF8")}${color("dk2", "0F4A3B")}${color("lt2", "F5F1E8")}${color("accent1", "155E4B")}${color("accent2", "D99A1E")}${color("accent3", "4FBF97")}${color("accent4", "B5532F")}${color("accent5", "E8B04A")}${color("accent6", "2B8A6C")}${color("hlink", "155E4B")}${color("folHlink", "8A5A00")}</a:clrScheme><a:fontScheme name="Hourpay"><a:majorFont><a:latin typeface="Schibsted Grotesk"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Schibsted Grotesk"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Hourpay"><a:fillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${'<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

/** One slide per page. Every page is the size of the first. */
export async function toPptx(pages: Page[]): Promise<Buffer> {
  const files: [string, Buffer | string][] = [];
  const media = new Map<string, string>(); // same picture on several slides: stored once
  const read = await Promise.all(pages.map((p) => readSvg(p.svg)));
  const { w, h } = read[0];
  for (const [i, p] of pages.entries()) {
    const n = i + 1, rels = [rel("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")];
    const store = (data: Buffer, ext: string) => {
      const key = `${data.length}:${data.subarray(0, 64).toString("base64")}:${data.subarray(-64).toString("base64")}`;
      if (!media.has(key)) { const f = `media${media.size + 1}.${ext}`; media.set(key, f); files.push([`ppt/media/${f}`, data]); }
      return media.get(key)!;
    };
    const c: Ctx = { id: 1, media: new Map(), rels, add: (data, ext) => { const rid = `rId${rels.length + 1}`; rels.push(rel(rid, "image", `../media/${store(data, ext)}`)); return rid; } };
    const items = read[i].items;
    // The first shape is the background: a real page background, so it can't be dragged about by mistake.
    const bg = items[0]?.k === "rect" && items[0].w >= w - 1 && items[0].h >= h - 1 && items[0].fill && items[0].alpha === 1 ? items.shift() as Extract<Item, { k: "rect" }> : null;
    let clip = "";
    for (const q of p.clips ?? []) {
      const f = store(q.mp4, "mp4"), poster = c.add(q.poster, "jpeg"), v = `rId${rels.length + 1}`, e = `rId${rels.length + 2}`, id = ++c.id;
      rels.push(rel(v, "video", `../media/${f}`), rel(e, "http://schemas.microsoft.com/office/2007/relationships/media", `../media/${f}`));
      clip += `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xml(q.name)} ${id}"><a:hlinkClick r:id="" action="ppaction://media"/></p:cNvPr><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr><a:videoFile r:link="${v}"/><p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="${e}"/></p:ext></p:extLst></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="${poster}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(q.x + q.w / 2, q.y + q.h / 2, q.w, q.h)}${preset("rect")}</p:spPr></p:pic>`;
    }
    const body = clip + items.map((it) => draw(c, it)).join("");
    files.push([`ppt/slides/slide${n}.xml`, `${XML}<p:sld ${NS}><p:cSld><p:bg><p:bgPr>${solid(bg?.fill ?? "#ffffff")}<a:effectLst/></p:bgPr></p:bg><p:spTree>${TREE}${body}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${p.fade ? "<p:transition><p:fade/></p:transition>" : ""}</p:sld>`]);
    files.push([`ppt/slides/_rels/slide${n}.xml.rels`, relsXml(rels)]);
  }
  const blank = `<p:cSld><p:spTree>${TREE}</p:spTree></p:cSld>`;
  const type = (part: string, t: string) => `<Override PartName="/ppt/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.${t}+xml"/>`;
  files.unshift(
    ["[Content_Types].xml", `${XML}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="mp4" ContentType="video/mp4"/>${type("presentation", "presentationml.presentation.main")}${type("slideMasters/slideMaster1", "presentationml.slideMaster")}${type("slideLayouts/slideLayout1", "presentationml.slideLayout")}${type("theme/theme1", "theme")}${pages.map((_p, i) => type(`slides/slide${i + 1}`, "presentationml.slide")).join("")}</Types>`],
    ["_rels/.rels", relsXml([rel("rId1", "officeDocument", "ppt/presentation.xml")])],
    ["ppt/presentation.xml", `${XML}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${pages.map((_p, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${emu(w)}" cy="${emu(h)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ["ppt/_rels/presentation.xml.rels", relsXml([rel("rId1", "slideMaster", "slideMasters/slideMaster1.xml"), rel("rId2", "theme", "theme/theme1.xml"), ...pages.map((_p, i) => rel(`rId${i + 3}`, "slide", `slides/slide${i + 1}.xml`))])],
    ["ppt/slideMasters/slideMaster1.xml", `${XML}<p:sldMaster ${NS}>${blank}${MAP}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`],
    ["ppt/slideMasters/_rels/slideMaster1.xml.rels", relsXml([rel("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"), rel("rId2", "theme", "../theme/theme1.xml")])],
    ["ppt/slideLayouts/slideLayout1.xml", `${XML}<p:sldLayout ${NS} type="blank">${blank}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`],
    ["ppt/slideLayouts/_rels/slideLayout1.xml.rels", relsXml([rel("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")])],
    ["ppt/theme/theme1.xml", THEME],
  );
  return zip(files);
}

// ------------------------------------------------------------------------------------------------------------ zip file
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files: [string, Buffer | string][]): Buffer {
  const parts: Buffer[] = [], dir: Buffer[] = [];
  let at = 0;
  for (const [name, content] of files) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content), pack = !/\.(png|jpeg|mp4)$/.test(name);
    const data = pack ? deflateRawSync(raw) : raw, nm = Buffer.from(name), h = Buffer.alloc(30), d = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(pack ? 8 : 0, 8); h.writeUInt16LE(0x21, 12); // 1 Jan 1980
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
    d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(20, 4); h.copy(d, 6, 4, 30); d.writeUInt32LE(at, 42);
    parts.push(h, nm, data); dir.push(d, nm);
    at += h.length + nm.length + data.length;
  }
  const cd = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, end]);
}
