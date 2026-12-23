import { describe, expect, it } from "vitest";
import { cardSvg, hasFfmpeg, type Format } from "../src/modules/social/cards.js";
import { imagePages, segments, videoPages } from "../src/modules/social/canva-pages.js";
import { KIT_DESIGNS, KIT_POSTS } from "../src/modules/social/kit.js";
import { readSvg, toPptx, unknownShapes } from "../src/modules/social/pptx.js";

const ffmpeg = await hasFfmpeg(); // the page-length clips are made with it
const cards: any[] = [...KIT_POSTS, ...KIT_DESIGNS].map((k: any) => k.card).filter(Boolean);
const texts = (items: any[]): any[] => items.flatMap((i) => (i.k === "group" ? texts(i.items) : i.k === "text" ? [i] : []));
const said = (svg: string) => svg.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/\s+/g, "");

describe("designs as separate elements for Canva", () => {
  it("turns every kit design into elements with nothing left out", async () => {
    for (const c of cards) for (const p of imagePages(c, (c.format ?? "square") as Format)) {
      expect(unknownShapes(p.svg), c.template).toEqual([]);
      const { items } = await readSvg(p.svg);
      expect(texts(items).flatMap((t) => t.lines.flat().map((s: any) => s.t)).join("").replace(/\s+/g, ""), c.template).toBe(said(p.svg));
    }
  }, 60_000);

  it("keeps a wrapped headline as one text, with its colours", async () => {
    const { items } = await readSvg(cardSvg({ template: "ad", headline: "Good work near you, paid by the hour, *every single day of the week*" } as any, "square"));
    const head = texts(items).find((t) => t.lines.length > 1)!;
    expect(head.lines.flat().map((s: any) => s.t).join(" ").replace(/\s+/g, " ")).toContain("Good work near you");
    expect(new Set(head.lines.flat().map((s: any) => s.color)).size).toBe(2);
  });

  it("escapes words and gives every picture and clip a relationship", async () => {
    const b = await toPptx([{ svg: cardSvg({ template: "frame", text: "Tom & Ada <3 \u0007 work" } as any, "story") }]);
    expect(b.subarray(0, 2).toString()).toBe("PK");
  });

  it("starts a new page where a caption changes, and keeps the video's length", () => {
    const t: any = { frames: [{ text: "One", seconds: 4 }, { text: "Two", seconds: 3 }], captions: [{ start: 1, end: 2.5, text: "a" }, { start: 2.6, end: 4.1, text: "b" }, { start: 5, end: 5.5, text: "  " }] };
    const s = segments(t);
    expect(s.map((x) => [x.clip, x.start, x.seconds, x.captions])).toEqual([[0, 0, 1, []], [0, 1, 1.5, [0]], [0, 2.5, 1.5, [1]], [1, 4, 3, []]]);
    expect(s.reduce((n, x) => n + x.seconds, 0)).toBe(7);
  });

  it.runIf(ffmpeg)("gives each page its own length, and fades only between clips that fade", async () => {
    const p = await videoPages({ frames: [{ text: "One", seconds: 1, transition: "fade" }, { text: "Two", seconds: 0.5 }, { use: "design", seconds: 0.5 }] } as any, cards.find((c) => c.template === "ad"));
    expect(p.map((x) => !!x.fade)).toEqual([false, true, false]);
    expect(p.map((x) => x.clips!.map((c) => c.name))).toEqual([["Page length"], ["Page length"], ["Page length"]]);
    expect(p[2].svg).toContain("Need a tiler by"); // the design's text, still text
  }, 60_000);
});
