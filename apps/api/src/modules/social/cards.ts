import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { config } from "../../config.js";

/** Brand: "The Time Card" (design-system/tokens.css). */
const C = { paper: "#f5f1e8", paper2: "#ece6d8", ink: "#111412", ink6: "#4a514c", kola9: "#0b2f25", kola8: "#0f4a3b", kola7: "#155e4b", kola3: "#4fbf97", kola1: "#dcebe4", ochre: "#d99a1e", ochre3: "#e8b04a", ochre1: "#f8e9c6", white: "#ffffff" };
const SANS = "Inter, 'Segoe UI', Roboto, Arial, sans-serif";
const MONO = "'JetBrains Mono', Consolas, 'Courier New', monospace";

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Greedy word wrap by an average character width; good enough for display type. */
function wrap(text: string, maxChars: number, maxLines = 4) {
  const out: string[] = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if ((line + " " + word).trim().length > maxChars && line) { out.push(line); line = word; } else line = (line + " " + word).trim();
    }
    out.push(line);
  }
  if (out.length > maxLines) { const kept = out.slice(0, maxLines); kept[maxLines - 1] = kept[maxLines - 1].replace(/.{0,2}$/, "…"); return kept; }
  return out;
}
const lines = (arr: string[], x: number, y: number, size: number, lh: number, attrs: string) =>
  arr.map((l, i) => `<text x="${x}" y="${y + i * lh}" font-size="${size}" ${attrs}>${esc(l)}</text>`).join("");

let logos: { light?: string; dark?: string } | null = null;
function logo(onDark: boolean) {
  if (!logos) {
    logos = {};
    for (const [k, f] of [["light", "logo.png"], ["dark", "logo-dark.png"]] as const) {
      const p = resolve(process.cwd(), "../web/public", f);
      if (existsSync(p)) logos[k] = `data:image/png;base64,${readFileSync(p).toString("base64")}`;
    }
  }
  return onDark ? logos.dark ?? logos.light : logos.light;
}
function brand(x: number, y: number, onDark: boolean, h = 64) {
  const src = logo(onDark);
  return src
    ? `<image href="${src}" x="${x}" y="${y}" height="${h}" width="${h * 3.6}" preserveAspectRatio="xMinYMid meet"/>`
    : `<text x="${x}" y="${y + h * 0.75}" font-size="${h * 0.8}" font-family="${SANS}" font-weight="800" fill="${onDark ? C.white : C.kola8}">Hour<tspan fill="${C.ochre}">Pay</tspan></text>`;
}
const footerTag = (y: number, onDark: boolean, w: number) =>
  `<text x="${w - 72}" y="${y}" text-anchor="end" font-size="30" font-family="${SANS}" font-weight="700" fill="${onDark ? C.ochre3 : C.kola7}">#EverySkillPays</text>`;
/** The "time card" punch holes along the top edge. */
const punches = (w: number, fill: string) => Array.from({ length: 9 }, (_, i) => `<circle cx="${(w / 10) * (i + 1)}" cy="0" r="12" fill="${fill}"/>`).join("");

type Card = Record<string, any> & { template: string };

export function cardSvg(card: Card, format: "square" | "story" = "square"): string {
  const W = 1080, H = format === "story" ? 1920 : 1080;
  const svg = (bg: string, body: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${bg}"/>${body}</svg>`;
  const t = card.template;

  if (t === "jobs") {
    const rows = (card.jobs as any[]).slice(0, format === "story" ? 7 : 5);
    const top = format === "story" ? 520 : 322, rowH = format === "story" ? 170 : 126;
    const body = rows.map((j, i) => {
      const y = top + i * rowH;
      return `<rect x="72" y="${y}" width="${W - 144}" height="${rowH - 18}" rx="18" fill="${C.white}" stroke="${C.paper2}" stroke-width="2"/>
        <text x="104" y="${y + 52}" font-size="36" font-family="${SANS}" font-weight="700" fill="${C.ink}">${esc(String(j.title).slice(0, 34))}${String(j.title).length > 34 ? "…" : ""}</text>
        <text x="104" y="${y + 94}" font-size="27" font-family="${SANS}" fill="${C.ink6}">${esc(`${j.area} · ${j.hours} · ${j.when}`)}</text>
        <text x="${W - 104}" y="${y + 74}" text-anchor="end" font-size="38" font-family="${MONO}" font-weight="700" fill="${C.kola7}">${esc(j.pay)}</text>`;
    }).join("");
    const more = Number(card.total) - rows.length;
    const bottom = top + rows.length * rowH + 40;
    return svg(C.paper, `${punches(W, C.paper2)}
      ${brand(72, 64, false)}
      <text x="${W - 72}" y="112" text-anchor="end" font-size="30" font-family="${MONO}" fill="${C.ink6}">${esc(dayLabel(card.day))}</text>
      <text x="72" y="${format === "story" ? 330 : 230}" font-size="${format === "story" ? 96 : 76}" font-family="${SANS}" font-weight="800" fill="${C.ink}"><tspan fill="${C.ochre}">${esc(card.total)}</tspan> paid job${card.total === 1 ? "" : "s"} near you</text>
      <text x="72" y="${format === "story" ? 420 : 290}" font-size="32" font-family="${SANS}" fill="${C.ink6}">Today on Hourpay · No CV · Paid by the hour</text>
      ${body}
      ${more > 0 ? `<text x="72" y="${bottom}" font-size="32" font-family="${SANS}" font-weight="700" fill="${C.kola7}">+${more} more in the app</text>` : ""}
      <rect x="0" y="${H - 110}" width="${W}" height="110" fill="${C.kola8}"/>
      <text x="72" y="${H - 42}" font-size="34" font-family="${SANS}" font-weight="700" fill="${C.white}">Apply on the Hourpay app</text>
      ${footerTag(H - 42, true, W)}`);
  }

  if (t === "job") {
    return svg(C.kola8, `${punches(W, C.kola9)}
      ${brand(72, 64, true)}
      <rect x="72" y="200" width="${String(card.skill).length * 20 + 64}" height="60" rx="30" fill="${C.kola7}"/>
      <text x="104" y="242" font-size="30" font-family="${SANS}" font-weight="700" fill="${C.kola1}">${esc(card.skill)}</text>
      ${lines(wrap(card.title, 22, 3), 72, format === "story" ? 520 : 380, 76, 90, `font-family="${SANS}" font-weight="800" fill="${C.white}"`)}
      <text x="72" y="${H - 360}" font-size="110" font-family="${MONO}" font-weight="700" fill="${C.ochre}">${esc(card.pay)}</text>
      <text x="72" y="${H - 270}" font-size="38" font-family="${SANS}" fill="${C.kola1}">${esc(`${card.area}  ·  ${card.when}  ·  ${card.hours}`)}</text>
      <rect x="72" y="${H - 200}" width="420" height="88" rx="44" fill="${C.ochre}"/>
      <text x="282" y="${H - 143}" text-anchor="middle" font-size="36" font-family="${SANS}" font-weight="800" fill="${C.ink}">Apply on Hourpay</text>
      ${footerTag(H - 143, true, W)}`);
  }

  if (t === "skill") {
    return svg(C.paper, `${punches(W, C.paper2)}
      ${brand(72, 64, false)}
      <text x="72" y="250" font-size="34" font-family="${MONO}" font-weight="700" fill="${C.ochre}" letter-spacing="4">SKILL SPOTLIGHT</text>
      ${lines(wrap(card.skill, 14, 2), 72, format === "story" ? 520 : 380, 120, 130, `font-family="${SANS}" font-weight="800" fill="${C.kola8}"`)}
      <text x="72" y="${H - 420}" font-size="44" font-family="${SANS}" fill="${C.ink}">Your skill is your CV.</text>
      ${card.range ? `<text x="72" y="${H - 330}" font-size="64" font-family="${MONO}" font-weight="700" fill="${C.kola7}">${esc(card.range)}</text>` : ""}
      <text x="72" y="${H - 250}" font-size="34" font-family="${SANS}" fill="${C.ink6}">${esc([card.jobs ? `${card.jobs} open job${card.jobs === 1 ? "" : "s"} now` : "Jobs posted daily", card.vetted ? `${card.vetted} vetted` : "Get vetted, get trusted"].join(" · "))}</text>
      <rect x="0" y="${H - 150}" width="${W}" height="150" fill="${C.kola8}"/>
      <text x="72" y="${H - 60}" font-size="38" font-family="${SANS}" font-weight="700" fill="${C.white}">Add this skill on Hourpay</text>
      ${footerTag(H - 60, true, W)}`);
  }

  if (t === "countdown") {
    const live = Number(card.days) === 0;
    return svg(C.ink, `${punches(W, "#000")}
      ${brand(72, 64, true)}
      <text x="${W / 2}" y="${H / 2 + (live ? 40 : 60)}" text-anchor="middle" font-size="${live ? 260 : 420}" font-family="${MONO}" font-weight="800" fill="${C.ochre}">${live ? "LIVE" : esc(card.days)}</text>
      ${live ? "" : `<text x="${W / 2}" y="${H / 2 + 150}" text-anchor="middle" font-size="48" font-family="${MONO}" font-weight="700" fill="${C.white}" letter-spacing="10">${Number(card.days) === 1 ? "DAY TO GO" : "DAYS TO GO"}</text>`}
      ${lines(wrap(card.sub, 34, 2), W / 2, H - 250, 42, 54, `text-anchor="middle" font-family="${SANS}" fill="${C.paper2}"`)}
      ${footerTag(H - 80, true, W)}`);
  }

  if (t === "stat") {
    return svg(C.paper, `${punches(W, C.paper2)}
      ${brand(72, 64, false)}
      <text x="72" y="${H / 2 - 20}" font-size="230" font-family="${MONO}" font-weight="800" fill="${C.ochre}">${esc(card.value)}</text>
      ${lines(wrap(card.label, 26, 3), 72, H / 2 + 80, 60, 72, `font-family="${SANS}" font-weight="700" fill="${C.ink}"`)}
      <text x="72" y="${H - 120}" font-size="28" font-family="${SANS}" fill="${C.ink6}">Source: ${esc(card.source)}</text>
      ${footerTag(H - 120, false, W)}`);
  }

  if (t === "frame") {
    // Video frame (9:16): big centred text.
    const ls = wrap(card.text, 18, 6);
    const y0 = H / 2 - ((ls.length - 1) * 100) / 2;
    return svg(card.dark ? C.ink : C.kola8, `${brand(W / 2 - 115, 140, true)}
      ${lines(ls, W / 2, y0, 88, 100, `text-anchor="middle" font-family="${SANS}" font-weight="800" fill="${C.white}"`)}
      <text x="${W / 2}" y="${H - 160}" text-anchor="middle" font-size="40" font-family="${SANS}" font-weight="700" fill="${C.ochre}">#EverySkillPays</text>`);
  }

  // statement (default): headline and sub as one block, centred in the space under the logo.
  const head = wrap(card.headline ?? "", 21, 5);
  const size = head.length > 3 ? 80 : 92, lh = Math.round(size * 1.15);
  const sub = card.sub ? wrap(card.sub, 40, 3) : [];
  const blockH = head.length * lh + (sub.length ? 50 + sub.length * 52 : 0);
  const y0 = Math.max(260, 200 + (H - 200 - 200 - blockH) / 2) + size;
  return svg(C.kola8, `${punches(W, C.kola9)}
    ${brand(72, 64, true)}
    ${lines(head, 72, y0, size, lh, `font-family="${SANS}" font-weight="800" fill="${C.white}"`)}
    ${sub.length ? lines(sub, 72, y0 + (head.length - 1) * lh + 80, 40, 52, `font-family="${SANS}" fill="${C.kola1}"`) : ""}
    <rect x="72" y="${H - 150}" width="160" height="10" rx="5" fill="${C.ochre}"/>
    ${footerTag(H - 80, true, W)}`);
}

const dayLabel = (d?: string) => {
  const dt = d ? new Date(`${d}T12:00:00Z`) : new Date();
  return dt.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).toUpperCase();
};

export async function renderCard(card: Card, type: "svg" | "png" | "jpg", format: "square" | "story" = "square"): Promise<Buffer> {
  const svg = cardSvg(card, format);
  if (type === "svg") return Buffer.from(svg);
  const img = sharp(Buffer.from(svg));
  return type === "png" ? img.png().toBuffer() : img.jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}

const exec = promisify(execFile);
let ffmpegOk: boolean | null = null;
export async function hasFfmpeg() {
  if (ffmpegOk === null) ffmpegOk = await exec(process.env.FFMPEG_PATH || "ffmpeg", ["-version"]).then(() => true, () => false);
  return ffmpegOk;
}

/** 9:16 MP4 from the storyboard frames (1080×1920, 30fps, silent track). Cached per post. */
export async function renderVideo(postId: string, frames: { text: string; seconds: number }[]): Promise<string> {
  const dir = resolve(config.social.mediaDir);
  const out = join(dir, `${postId}.mp4`);
  if (existsSync(out)) return out;
  if (!(await hasFfmpeg())) throw Object.assign(new Error("ffmpeg isn't installed on the server, so videos can't be made. Install it or set FFMPEG_PATH."), { statusCode: 503 });
  const work = join(dir, `tmp-${postId}`);
  await mkdir(work, { recursive: true });
  try {
    const list: string[] = [];
    for (const [i, f] of frames.entries()) {
      const file = join(work, `f${i}.jpg`);
      await writeFile(file, await sharp(Buffer.from(cardSvg({ template: "frame", text: f.text, dark: i === 0 }, "story"))).jpeg({ quality: 90 }).toBuffer());
      list.push(`file '${file.replace(/\\/g, "/")}'`, `duration ${f.seconds}`);
    }
    list.push(list[list.length - 2]); // concat demuxer needs the last file repeated
    await writeFile(join(work, "list.txt"), list.join("\n"));
    const total = frames.reduce((t, f) => t + f.seconds, 0);
    await exec(process.env.FFMPEG_PATH || "ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(work, "list.txt"),
      "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
      "-vf", "scale=1080:1920,format=yuv420p,fps=30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
      "-c:a", "aac", "-shortest", "-t", String(total), "-movflags", "+faststart", out,
    ], { timeout: 120_000 });
    return out;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
