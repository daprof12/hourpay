// Dev helper: render every social-kit library design (each carousel slide, each video frame) into one contact sheet.
// Usage (from apps/api): npx tsx scripts/kit-sheet.ts <out.png> [pillar]
import sharp from "sharp";
import { renderCard, frameJpg, cardSvg } from "../src/modules/social/cards.js";
import { KIT_DESIGNS, KIT_POSTS } from "../src/modules/social/kit.js";

const out = process.argv[2] ?? "kit-sheet.png";
const only = process.argv[3];
const tiles: Buffer[] = [];
const T = 360;
for (const p of [...KIT_DESIGNS, ...KIT_POSTS.slice(0, 2)].filter((p) => !only || p.pillar === only)) {
  const c = p.card as any;
  const shots: Buffer[] = [];
  if (c.template === "carousel") for (let i = 0; i < c.slides.length; i++) shots.push(await renderCard(c, "png", "square", i));
  else shots.push(await renderCard(c, "png"));
  if (c.video) for (const [i, f] of c.video.frames.entries()) shots.push(await frameJpg(f, i));
  for (const s of shots) tiles.push(await sharp(s).resize(T, T, { fit: "contain", background: "#888888" }).png().toBuffer());
}
void cardSvg;
const cols = 6, rows = Math.ceil(tiles.length / cols);
await sharp({ create: { width: cols * (T + 8), height: rows * (T + 8), channels: 3, background: "#555555" } })
  .composite(tiles.map((input, i) => ({ input, left: (i % cols) * (T + 8), top: Math.floor(i / cols) * (T + 8) })))
  .png().toFile(out);
console.log(`${tiles.length} images → ${out}`);
