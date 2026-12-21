import { inflateRawSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { cardSvg, elementsIn, groundsFor, hasFfmpeg } from "../src/modules/social/cards.js";
import { setCanvaFetch } from "../src/modules/social/canva.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };
const media = mkdtempSync(join(tmpdir(), "hp-editor-"));
const saved = { ...config.social };
const ffmpeg = await hasFfmpeg();

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  const json = res.headers["content-type"]?.toString().includes("json");
  return { status: res.statusCode, body: json && res.body ? JSON.parse(res.body) : null, raw: res.rawPayload, type: String(res.headers["content-type"]), headers: res.headers };
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  return s;
}
const png = (w: number, h: number, color = "#3366ff") => sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
const dataUrl = (b: Buffer, type: string) => `data:${type};base64,${b.toString("base64")}`;

let admin: S, other: S;
beforeAll(async () => {
  config.social.mediaDir = media;
  config.social.launchDate = "";
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "device-editor-admin", "Hourpay Admin");
  other = await onboard("08051110009", "device-editor-user", "Ada Obi");
});
afterEach(() => setCanvaFetch(null));
afterAll(async () => {
  Object.assign(config.social, saved);
  await app.close();
  await db.close();
  rmSync(media, { recursive: true, force: true });
});

describe("design styling", () => {
  const base = { template: "statement", headline: "Every skill *pays*", sub: "Find work near you" };
  it("hides elements, swaps the background and follows the format", () => {
    const plain = cardSvg(base);
    expect(elementsIn(plain)).toEqual(expect.arrayContaining(["logo", "tag"]));
    const styled = cardSvg({ ...base, style: { ground: "ink", hide: ["logo", "tag"] } });
    expect(elementsIn(styled)).not.toContain("logo");
    expect(elementsIn(styled)).not.toContain("tag");
    expect(styled).toMatch(/^<svg[^>]*>\s*<rect width="1080" height="1080" fill="#111412"/);
    expect(cardSvg({ ...base, format: "portrait" })).toMatch(/width="1080" height="1350"/);
    // A light background on a dark-only template is ignored.
    expect(cardSvg({ ...base, style: { ground: "paper" } })).toBe(plain);
    expect(groundsFor("statement")).toEqual(["kola", "ink"]);
    expect(groundsFor("carousel")).toHaveLength(4);
  });
});

describe("social kit layouts", () => {
  it("draws each kit post in its own layout, not as a plain statement", async () => {
    const { KIT_POSTS } = await import("../src/modules/social/kit.js");
    const by = (k: string) => KIT_POSTS.find((p) => p.key === k)!.card as any;
    expect(by("kit_myth_degree").template).toBe("myth");
    expect(by("kit_quote_chance").template).toBe("quote");
    expect(by("kit_ps_paid_late").template).toBe("problem");
    expect(by("kit_best_person").template).toBe("points");
    expect(by("kit_vetted_or_not").template).toBe("compare");
    expect(by("kit_pcm_workers")).toMatchObject({ template: "ad", eyebrow: "For everybody wey get skill", button: "Find work" });
    // Only AI-written variants are still plain statements.
    expect(KIT_POSTS.filter((p) => (p.card as any).template === "statement")).toHaveLength(0);
    const myth = cardSvg(by("kit_myth_degree"));
    expect(myth).toContain("MYTH");
    expect(myth).toMatch(/<line[^>]*stroke-width="7"/); // struck out
    expect(cardSvg(by("kit_ps_paid_late"))).toContain("THE PROBLEM");
    for (const k of ["kit_myth_degree", "kit_quote_chance", "kit_ps_paid_late", "kit_best_person"]) {
      for (const f of ["square", "portrait", "story"] as const) expect(() => cardSvg({ ...by(k), format: f }, f)).not.toThrow();
      expect(elementsIn(cardSvg(by(k)))).toEqual(expect.arrayContaining(["logo", "tag"]));
      expect(groundsFor(by(k).template)).toHaveLength(4);
    }
    expect(elementsIn(cardSvg(by("kit_best_person")))).toContain("stamps");
  });

  it("has every board of the social kit, including the countdown in the kit's design", async () => {
    const { KIT_POSTS, KIT_DESIGNS } = await import("../src/modules/social/kit.js");
    const { countdownPost } = await import("../src/modules/social/content.js");
    const keys = new Set([...KIT_POSTS, ...KIT_DESIGNS].map((p) => p.key));
    for (const k of ["kit_hire_four_steps", "kit_daily_gigs_three_ways", "kit_info_learn_vetted_hired", "kit_spot_bricklayer", "kit_carousel_cv", "kit_countdown_30", "kit_countdown_19", "kit_countdown_1"]) expect(keys).toContain(k);
    const pillars = new Set([...KIT_POSTS, ...KIT_DESIGNS].map((p) => p.pillar));
    for (const c of ["AdPost", "AudienceCards", "BannerImage", "BarGraph", "BestPerson", "BuildLog", "Carousel", "ChartDonut", "Comparison", "CountdownCard", "DailyGigs", "EmailKit", "GettingStarted", "HoursChart", "Infographic", "JobPostCard", "Manifesto", "MythFact", "PartnerPosts", "PidginPosts", "PitchCard", "PledgeCard", "PolicyCard", "ProblemSolution", "QuoteCard", "ShiftDiariesCover", "SkillSpotlight", "StatFigure", "VettedCertificate", "VettedOrNot"]) expect(pillars, c).toContain(c);
    const t30 = countdownPost("facebook", 30)!.card as any, t1 = countdownPost("facebook", 1)!.card as any;
    expect(t30).toMatchObject({ template: "launch", ground: "kola", days: 30, eyebrow: "T-30 · Announcement", ask: "Join the waitlist" });
    expect(t30.line).toContain("*");
    expect(t1).toMatchObject({ ground: "ochre", line: "Set your alarm. *8am.*", ask: "Follow for launch" });
    expect(cardSvg(t30)).toContain("DAYS TO GO");
    expect(cardSvg(t1)).toContain("DAY TO GO");
  });
});

describe("canvas editing", () => {
  const card = { template: "steps", ground: "paper", eyebrow: "How it works", title: "Four steps. *No paperwork.*", steps: ["Add your skills", "Pick shifts near you", "Get paid"], button: "Join Hourpay", stamps: [{ text: "Vetted", kind: "ok" }] };
  it("tags every field it draws with its path, without changing the design", () => {
    const tagged = cardSvg(card as any, "square", 0, true);
    const paths = [...tagged.matchAll(/data-f="([^"]+)"/g)].map((m) => m[1]);
    expect(paths).toEqual(expect.arrayContaining(["eyebrow", "title", "steps.0", "steps.1", "steps.2", "button"]));
    expect(tagged).toContain('data-el="logo"');
    const strip = (x: string) => x.replace(/<g data-(?:f|el)="[^"]*"(?: data-o="1")?>/g, "").replace(/<\/?g[^>]*>/g, "");
    expect(strip(tagged)).toBe(strip(cardSvg(card as any)));
    expect(cardSvg(card as any)).not.toContain("data-f="); // posted images carry no tags unless something was moved
  });
  it("applies moves and resizes to the posted image", () => {
    const moved = cardSvg({ ...card, style: { nudge: { title: { dx: 40, dy: -20, s: 1.2 }, "steps.1": { dy: 30 } } } } as any);
    expect(moved).toMatch(/data-f="title" transform="translate\(40 -20\) translate\([\d.]+ [\d.]+\) scale\(1\.2\)/);
    expect(moved).toContain('data-f="steps.1" transform="translate(0 30)"');
    expect(moved).not.toContain('data-f="steps.0" transform');
  });
  it("draws the tagged design for the editor and saves moves, within limits", async () => {
    const r = await call(admin, "POST", "/v1/admin/social/render", { card, as: "svg" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ width: 1080, height: 1080 });
    expect(r.body.svg).toContain('data-f="steps.2"');
    expect(r.body.elements).toContain("logo");
    expect((await call(other, "POST", "/v1/admin/social/render", { card, as: "svg" })).status).toBe(403);
    const lib = await db.one(`SELECT id, card FROM social_library WHERE key='kit_hire_four_steps'`);
    const ok = await call(admin, "PATCH", `/v1/admin/social/library/${lib.id}`, { card: { ...lib.card, style: { nudge: { title: { dx: 12, dy: 8, s: 0.9 } } } } });
    expect(ok.status).toBe(200);
    expect((await db.one(`SELECT card FROM social_library WHERE id=$1`, [lib.id])).card.style.nudge.title).toEqual({ dx: 12, dy: 8, s: 0.9 });
    for (const bad of [{ title: { s: 5 } }, { title: { dx: 1, colour: "red" } }, { "../x": { dx: 1 } }]) {
      expect((await call(admin, "PATCH", `/v1/admin/social/library/${lib.id}`, { card: { ...lib.card, style: { nudge: bad } } })).status).toBe(400);
    }
  });
  it("makes the layout's own texts editable: the heading, the sub-line and the button of a jobs card", async () => {
    const jobs = { template: "jobs", day: "2026-12-13", total: 2, jobs: [
      { title: "Install 5 kVA inverter", pay: "₦5,000/hr", area: "Lekki Phase 2", hours: "8h/day", when: "Sun 13 Dec" },
      { title: "Deep clean of a flat", pay: "₦3,000/hr", area: "Lekki Phase 1", hours: "6h/day", when: "Sun 13 Dec" }] };
    const tagged = cardSvg(jobs as any, "square", 0, true);
    const fixed = Object.fromEntries([...tagged.matchAll(/data-f="copy\.(t[0-9a-f]{8})" data-copy="([^"]*)"/g)].map((m) => [m[2], m[1]]));
    expect(Object.keys(fixed)).toEqual(expect.arrayContaining(["*2* paid jobs near you", "Today on Hourpay · No CV · Paid by the hour", "Apply on the Hourpay app", "SUN 13 DEC"]));
    expect(tagged).toContain('data-f="jobs.0.title"'); // fields stay fields; the day over the list isn't a job's date
    expect(tagged).not.toContain('data-f="jobs.0.when"');
    const edited = { ...jobs, copy: { [fixed["*2* paid jobs near you"]]: "*3* jobs open in *Lekki*", [fixed["Apply on the Hourpay app"]]: "Hire on Hourpay today", [fixed["Today on Hourpay · No CV · Paid by the hour"]]: "" } };
    const out = cardSvg(edited as any);
    expect(out).toMatch(/<tspan fill="[^"]+">3<\/tspan> jobs open in <tspan fill="[^"]+">Lekki<\/tspan>/);
    expect(out).toContain("Hire on Hourpay today");
    expect(out).not.toContain("Apply on the Hourpay app");
    expect(out).not.toContain("No CV · Paid by the hour"); // an empty text takes the line out
    expect(out).toContain("Install 5 kVA inverter");
    // still selectable by the same id once changed
    expect(cardSvg(edited as any, "square", 0, true)).toContain(`data-f="copy.${fixed["Apply on the Hourpay app"]}" data-copy="Apply on the Hourpay app"`);
    const ok = await call(admin, "POST", "/v1/admin/social/render", { card: edited, as: "svg" });
    expect(ok.status).toBe(200);
    expect(ok.body.svg).toContain("Hire on Hourpay today");
    for (const copy of [{ "../x": "a" }, { tzzzzzzzz: "a" }, { [fixed["Apply on the Hourpay app"]]: "x".repeat(201) }]) {
      expect((await call(admin, "POST", "/v1/admin/social/render", { card: { ...jobs, copy }, as: "svg" })).status).toBe(400);
    }
  });
});

describe("guided editor", () => {
  let photoId = "", postId = "", libId = "";

  it("is for admins only", async () => {
    expect((await call(other, "POST", "/v1/admin/social/render", { card: { template: "statement", headline: "x" } })).status).toBe(403);
    expect((await call(other, "POST", "/v1/admin/social/uploads", { kind: "photo", dataUrl: dataUrl(await png(10, 10), "image/png") })).status).toBe(403);
  });

  it("uploads photos and soundtracks, refusing other files", async () => {
    const up = await call(admin, "POST", "/v1/admin/social/uploads", { kind: "photo", dataUrl: dataUrl(await png(3000, 2000), "image/png"), name: "team.png" });
    expect(up.status).toBe(200);
    photoId = up.body.id;
    const got = await call(null, "GET", `/v1/social/uploads/${photoId}.jpg`);
    expect(got.type).toContain("image/jpeg");
    const meta = await sharp(got.raw).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBe(2160); // made smaller
    expect((await call(null, "GET", `/v1/social/uploads/${photoId}`)).status).toBe(200);
    expect((await call(admin, "POST", "/v1/admin/social/uploads", { kind: "photo", dataUrl: dataUrl(Buffer.from("not an image"), "image/png") })).status).toBe(400);
    expect((await call(admin, "POST", "/v1/admin/social/uploads", { kind: "audio", dataUrl: dataUrl(Buffer.from("plain text, not audio"), "audio/mpeg") })).status).toBe(400);
    const mp3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(2000, 1)]);
    const audio = await call(admin, "POST", "/v1/admin/social/uploads", { kind: "audio", dataUrl: dataUrl(mp3, "audio/mpeg") });
    expect(audio.status).toBe(200);
    expect((await call(null, "GET", `/v1/social/uploads/${audio.body.id}`)).type).toContain("audio/mpeg");
  });

  it("previews an unsaved design, with a photo behind it", async () => {
    const r = await call(admin, "POST", "/v1/admin/social/render", { card: { template: "statement", headline: "Hello", style: { photo: { id: photoId, strength: "strong" }, hide: ["logo"] } } });
    expect(r.status).toBe(200);
    expect(r.type).toContain("image/png");
    expect((await call(admin, "POST", "/v1/admin/social/render", { card: { template: "statement", headline: "Hello", style: { ground: "paper" } } })).status).toBe(400);
    expect((await call(admin, "POST", "/v1/admin/social/render", { card: { template: "statement", headline: "Hello", style: { photo: { id: "00000000-0000-0000-0000-000000000000" } } } })).status).toBe(400);
    const frame = await call(admin, "POST", "/v1/admin/social/render", { card: { template: "statement", headline: "Hi" }, frame: { use: "design", seconds: 2 }, i: 1 });
    expect(frame.type).toContain("image/jpeg");
    expect((await sharp(frame.raw).metadata()).height).toBe(1920);
  });

  it("saves edits to a queued post and keeps the template", async () => {
    const q = await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "stat_informal", platforms: ["x"] });
    expect(q.status).toBe(200);
    const post = q.body.posts?.[0] ?? q.body[0] ?? q.body.items?.[0];
    postId = post.id;
    expect(post.editor.grounds.length).toBeGreaterThan(0);
    const before = (await call(null, "GET", `/v1/social/cards/${postId}.svg`)).raw.toString();
    const ground = post.editor.grounds.find((g: string) => !before.includes(`fill="${{ paper: "#f6f1e7", kola: "#0f4a3b", ink: "#111412", ochre: "#d99a1e" }[g]}"`)) ?? post.editor.grounds[0];
    const p = await call(admin, "PATCH", `/v1/admin/social/posts/${postId}`, { card: { ...post.card, template: "job", format: "story", style: { ground, hide: post.editor.elements.slice(0, 1) } } });
    expect(p.status).toBe(200);
    const row = await db.one(`SELECT card FROM social_posts WHERE id=$1`, [postId]);
    expect(row.card.template).toBe(post.card.template);
    expect(row.card.format).toBe("story");
    expect((await call(null, "GET", `/v1/social/cards/${postId}.svg`)).raw.toString()).toMatch(/height="1920"/);
    expect((await call(admin, "PATCH", `/v1/admin/social/posts/${postId}`, { card: { ...post.card, format: "banner" } })).status).toBe(400);
    expect((await call(admin, "PATCH", `/v1/admin/social/posts/${postId}`, { video: { frames: [{ text: "Hi", seconds: 2 }] } })).status).toBe(400); // X takes no video
  });

  it("saves library edits, refusing a template change", async () => {
    const lib = await db.one(`SELECT id, card FROM social_library WHERE key='kit_carousel_hours'`);
    libId = lib.id;
    expect((await call(admin, "PATCH", `/v1/admin/social/library/${libId}`, { card: { template: "statement" } })).status).toBe(200); // template is kept
    expect((await db.one(`SELECT card FROM social_library WHERE id=$1`, [libId])).card.template).toBe("carousel");
    const slides = [...lib.card.slides].reverse();
    const r = await call(admin, "PATCH", `/v1/admin/social/library/${libId}`, { card: { slides, style: { ground: "ochre" }, video: { frames: [{ use: "design", slide: 0, seconds: 2 }, { text: "Join", seconds: 2 }], transition: "fade" } } });
    expect(r.status).toBe(200);
    const saved = (await db.one(`SELECT card FROM social_library WHERE id=$1`, [libId])).card;
    expect(saved.slides[0]).toEqual(lib.card.slides[lib.card.slides.length - 1]);
    expect(saved.video.seconds).toBe(4);
    expect((await call(admin, "PATCH", `/v1/admin/social/library/${libId}`, { card: { video: { frames: [{ seconds: 2 }] } } })).status).toBe(400);
    expect((await call(admin, "PATCH", `/v1/admin/social/library/${libId}`, { card: { video: { frames: Array.from({ length: 20 }, () => ({ text: "x", seconds: 10 })) } } })).status).toBe(400); // over 3 minutes
  });

  it.runIf(ffmpeg)("renders a video with fades from the post's own design, and a new file after each edit", async () => {
    const q = await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "stat_informal", platforms: ["tiktok"] });
    const id = (q.body.posts?.[0] ?? q.body[0] ?? q.body.items?.[0]).id;
    expect((await call(admin, "PATCH", `/v1/admin/social/posts/${id}`, { video: { frames: [{ use: "design", seconds: 1 }, { text: "Join Hourpay", seconds: 1 }], transition: "fade" } })).status).toBe(200);
    const v1 = await call(null, "GET", `/v1/social/media/${id}.mp4`);
    expect(v1.status).toBe(200);
    expect(v1.raw.subarray(4, 8).toString("latin1")).toBe("ftyp");
    const files1 = readdirSync(media).filter((f) => f.startsWith(id));
    expect(files1).toHaveLength(1);
    await call(admin, "PATCH", `/v1/admin/social/posts/${id}`, { video: { frames: [{ text: "Join Hourpay today", seconds: 1 }], transition: "cut" } });
    expect((await call(null, "GET", `/v1/social/media/${id}.mp4`)).status).toBe(200);
    const files2 = readdirSync(media).filter((f) => f.startsWith(id));
    expect(files2).toHaveLength(1);
    expect(files2[0]).not.toBe(files1[0]);
  }, 120_000);

  it.runIf(ffmpeg)("renders a full timeline: b-roll, photo and design clips, transitions, animations, captions, voice and ducked music", async () => {
    const { execFileSync, spawnSync } = await import("node:child_process");
    const { readFileSync } = await import("node:fs");
    const FFB = process.env.FFMPEG_PATH || "ffmpeg";
    const make = (name: string, args: string[]) => { const p = join(media, name); execFileSync(FFB, ["-y", "-loglevel", "error", ...args, p]); return readFileSync(p); };
    const broll = make("broll.mp4", ["-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30:duration=3", "-f", "lavfi", "-i", "sine=frequency=300:duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"]);
    const voice = make("voice.webm", ["-f", "lavfi", "-i", "sine=frequency=600:duration=2", "-c:a", "libopus"]);
    const music = make("music.m4a", ["-f", "lavfi", "-i", "sine=frequency=200:duration=8", "-c:a", "aac"]);
    const up = async (kind: string, body: Buffer, type: string) => {
      const r = await app.inject({ method: "POST", url: `/v1/admin/social/uploads/file?kind=${kind}&name=test`, payload: body, headers: { "content-type": type, authorization: `Bearer ${admin.token}`, "x-device-id": admin.device } });
      expect(r.statusCode, r.body).toBe(200);
      return JSON.parse(r.body);
    };
    const v = await up("video", broll, "video/mp4");
    expect(v).toMatchObject({ kind: "video", width: 1280, height: 720, hasAudio: true });
    expect(v.seconds).toBeGreaterThan(2.5);
    const vo = await up("audio", voice, "audio/webm"); // a browser recording becomes M4A
    expect(vo.seconds).toBeGreaterThan(1.5);
    const mu = await up("audio", music, "audio/mp4");
    expect((await app.inject({ method: "POST", url: "/v1/admin/social/uploads/file?kind=video", payload: Buffer.alloc(500, 1), headers: { "content-type": "application/octet-stream", authorization: `Bearer ${admin.token}`, "x-device-id": admin.device } })).statusCode).toBe(400);
    const photo = (await call(admin, "POST", "/v1/admin/social/uploads", { kind: "photo", dataUrl: dataUrl(await png(800, 600, "#aa3322"), "image/png") })).body;
    const lib = (await call(admin, "GET", "/v1/admin/social/uploads?kind=video")).body.items;
    expect(lib[0]).toMatchObject({ id: v.id, thumbUrl: `/v1/social/uploads/${v.id}.thumb.jpg` });
    expect((await call(null, "GET", `/v1/social/uploads/${v.id}.thumb.jpg`)).status).toBe(200);
    const ranged = await app.inject({ method: "GET", url: `/v1/social/uploads/${v.id}.mp4`, headers: { range: "bytes=0-99" } });
    expect(ranged.statusCode).toBe(206);
    expect(ranged.rawPayload.length).toBe(100);

    const video = {
      frames: [
        { media: v.id, seconds: 1.5, trimStart: 0.5, transition: "slide-left", transitionSeconds: 0.4, volume: 0.5 },
        { media: photo.id, seconds: 1.2, animation: "zoom-in", transition: "fade" },
        { use: "design", seconds: 1.3, animation: "pop", transition: "cut" },
        { text: "Every skill *pays*", seconds: 1 },
      ],
      captions: [{ start: 0.2, end: 1.4, text: "Painter needed, *Yaba*", style: "bar" }, { start: 3, end: 4.5, text: "Join today", style: "highlight", position: "middle" }],
      tracks: [{ media: vo.id, kind: "voice", start: 1, volume: 1 }, { media: mu.id, kind: "music", start: 0, volume: 0.6, fadeIn: 0.5, fadeOut: 1 }],
      duck: true,
    };
    const card = { template: "ad", headline: "Need a tiler *by Saturday?*", body: "Pay only for approved hours." };
    expect((await call(admin, "POST", "/v1/admin/social/render", { card, frame: video.frames[0], i: 0, width: 270 })).type).toContain("image/jpeg");
    const r = await call(admin, "POST", "/v1/admin/social/render-video", { card, video });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.seconds).toBe(5);
    const file = await call(null, "GET", r.body.url);
    expect(file.status).toBe(200);
    const outPath = join(media, "out-check.mp4");
    (await import("node:fs")).writeFileSync(outPath, file.raw);
    const info = spawnSync(FFB, ["-hide_banner", "-i", outPath, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" }).stderr;
    expect(info).toMatch(/Video: h264[^\n]*1080x1920/);
    expect(info).toMatch(/Audio: aac/);
    expect(Number(/Duration: 00:00:(\d+\.\d+)/.exec(info)?.[1])).toBeCloseTo(5, 0);
    expect(Number(/mean_volume: (-?[\d.]+) dB/.exec(info)?.[1] ?? -999)).toBeGreaterThan(-40);
    // validation: unknown media, a caption that ends before it starts, too long
    expect((await call(admin, "POST", "/v1/admin/social/render-video", { card, video: { frames: [{ media: "00000000-0000-4000-8000-000000000000", seconds: 1 }] } })).status).toBe(400);
    expect((await call(admin, "POST", "/v1/admin/social/render-video", { card, video: { frames: [{ text: "x", seconds: 1 }], captions: [{ start: 2, end: 1, text: "x" }] } })).status).toBe(400);
    expect((await call(admin, "POST", "/v1/admin/social/render-video", { card, video: { frames: Array.from({ length: 4 }, () => ({ text: "x", seconds: 50 })) } })).status).toBe(400);
    expect((await call(other, "POST", "/v1/admin/social/render-video", { card, video })).status).toBe(403);
  }, 240_000);

  it.runIf(ffmpeg)("mixes an uploaded soundtrack into the video", async () => {
    const { execFileSync } = await import("node:child_process");
    const tone = join(media, "tone.m4a");
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=5", "-c:a", "aac", tone]);
    const { readFileSync } = await import("node:fs");
    const up = await call(admin, "POST", "/v1/admin/social/uploads", { kind: "audio", dataUrl: dataUrl(readFileSync(tone), "audio/mp4") });
    expect(up.status).toBe(200);
    const q = await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "stat_informal", platforms: ["youtube"] });
    const id = (q.body.posts?.[0] ?? q.body[0] ?? q.body.items?.[0]).id;
    expect((await call(admin, "PATCH", `/v1/admin/social/posts/${id}`, { video: { frames: [{ text: "Music", seconds: 2 }], audio: up.body.id } })).status).toBe(200);
    const v = await call(null, "GET", `/v1/social/media/${id}.mp4`);
    expect(v.status).toBe(200);
    const out = join(media, readdirSync(media).find((f) => f.startsWith(id))!);
    const r = (await import("node:child_process")).spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-i", out, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
    const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(r.stderr)?.[1] ?? -999);
    expect(mean).toBeGreaterThan(-60); // not the silent track
    expect(Number(/Duration: 00:00:(\d+\.\d+)/.exec(r.stderr)?.[1])).toBeLessThan(2.6); // cut to the video
  }, 120_000);

  describe("Canva", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
    const calls: { url: string; method: string; body?: any; headers?: any }[] = [];
    let exportPng: Buffer, importError: { code: string; message: string } | null = null;
    const sent = () => unzip(Buffer.from(calls.filter((x) => x.url.endsWith("/imports")).pop()!.body));
    function canva(url: string, init: any = {}) {
      calls.push({ url, method: init.method ?? "GET", body: init.body, headers: init.headers });
      const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/oauth/token")) {
        const p = new URLSearchParams(String(init.body));
        if (p.get("code") === "bad") return new Response("{}", { status: 400 });
        return ok({ access_token: "acc-" + (p.get("grant_type") ?? ""), refresh_token: "ref-1", expires_in: 14400, scope: "asset:read" });
      }
      if (url.endsWith("/oauth/revoke")) return ok({});
      const urls = { edit_url: "https://www.canva.com/design/DAF1/edit?token=t", view_url: "https://www.canva.com/design/DAF1/view" };
      if (url.endsWith("/imports")) return ok({ job: importError ? { id: "im1", status: "failed", error: importError } : { id: "im1", status: "in_progress" } });
      if (url.endsWith("/imports/im1")) return ok({ job: { id: "im1", status: "success", result: { designs: [{ id: "DAF1", urls }] } } });
      if (url.endsWith("/designs/DAF1")) return ok({ design: { id: "DAF1", urls } });
      if (url.endsWith("/exports")) return ok({ job: { id: "ex1", status: "success", urls: ["https://export-download.canva.com/page1.png"] } });
      if (url.startsWith("https://export-download.canva.com/")) return new Response(new Uint8Array(exportPng), { status: 200 });
      if (url.endsWith("/connect/keys")) return ok({ keys: [jwk] });
      return new Response("{}", { status: 404 });
    }
    const jwt = (claims: Record<string, unknown>, key = privateKey) => {
      const h = Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "k1", typ: "JWT" })).toString("base64url");
      const c = Buffer.from(JSON.stringify(claims)).toString("base64url");
      return `${h}.${c}.${sign(null, Buffer.from(`${h}.${c}`), key).toString("base64url")}`;
    };

    beforeAll(async () => {
      exportPng = await png(321, 321, "#ff0000");
    });
    it("says what to set up when Canva isn't configured", async () => {
      config.social.canvaClientId = ""; config.social.canvaClientSecret = "";
      const s = await call(admin, "GET", "/v1/admin/social/canva");
      expect(s.body).toMatchObject({ configured: false, connected: false });
      expect(s.body.returnUrl).toMatch(/\/admin\/social\/canva-return$/);
      expect((await call(admin, "POST", "/v1/admin/social/canva/connect")).status).toBe(409);
    });

    it("connects with PKCE, edits a post in Canva and brings it back", async () => {
      config.social.canvaClientId = "OC-test"; config.social.canvaClientSecret = "secret";
      setCanvaFetch(canva as any);
      const c = await call(admin, "POST", "/v1/admin/social/canva/connect");
      const u = new URL(c.body.url);
      expect(u.origin + u.pathname).toBe("https://www.canva.com/api/oauth/authorize");
      expect(u.searchParams.get("code_challenge_method")).toBe("S256");
      expect(u.searchParams.get("scope")).toContain("design:content:write");
      const state = u.searchParams.get("state")!;
      // A wrong state is refused; the right one connects and is used up.
      expect((await call(null, "GET", `/v1/social/canva/callback?state=nope&code=abc`)).headers.location).toContain("canva=error");
      const cb = await call(null, "GET", `/v1/social/canva/callback?state=${state}&code=abc`);
      expect(cb.headers.location).toContain("canva=connected");
      const tok = calls.find((x) => x.url.endsWith("/oauth/token"))!;
      expect(new URLSearchParams(tok.body).get("code_verifier")).toBeTruthy();
      expect(tok.headers.authorization).toBe(`Basic ${Buffer.from("OC-test:secret").toString("base64")}`);
      expect((await call(null, "GET", `/v1/social/canva/callback?state=${state}&code=abc`)).headers.location).toContain("canva=error");
      expect((await call(admin, "GET", "/v1/admin/social/canva")).body.connected).toBe(true);
      expect((await db.one(`SELECT tokens FROM canva_connections`)).tokens).not.toContain("acc-");

      const e = await call(admin, "POST", "/v1/admin/social/canva/edit", { kind: "post", id: postId });
      expect(e.status).toBe(200);
      const edit = new URL(e.body.editUrl);
      const corr = edit.searchParams.get("correlation_state")!;
      expect(corr).toMatch(/^[0-9a-f]{32}$/);
      // Sent as a file with its texts as text, not as one picture.
      const up = calls.find((x) => x.url.endsWith("/imports"))!;
      expect(up.headers["content-type"]).toBe("application/octet-stream");
      const meta = JSON.parse(up.headers["import-metadata"]);
      expect(meta.mime_type).toContain("presentationml");
      expect(Buffer.from(meta.title_base64, "base64").toString()).toMatch(/^Hourpay: .{1,41}$/);
      expect(sent()["ppt/presentation.xml"].toString()).toContain(`cx="${1080 * 9525}" cy="${1920 * 9525}"`);
      expect(sent()["ppt/slides/slide1.xml"].toString()).toContain("<a:t>");
      // Opening it again gives the same Canva design.
      const imports = () => calls.filter((x) => x.url.endsWith("/imports")).length, n = imports();
      expect((await call(admin, "POST", "/v1/admin/social/canva/edit", { kind: "post", id: postId })).body.designId).toBe("DAF1");
      expect(imports()).toBe(n);

      const claims = { aud: "OC-test", exp: Math.floor(Date.now() / 1000) + 300, sub: "u1", type: "rti", design_id: "DAF1", correlation_state: corr };
      expect((await call(admin, "POST", "/v1/admin/social/canva/return", { correlationJwt: jwt({ ...claims, aud: "someone-else" }) })).status).toBe(403);
      expect((await call(admin, "POST", "/v1/admin/social/canva/return", { correlationJwt: jwt(claims, generateKeyPairSync("ed25519").privateKey) })).status).toBe(403);
      expect((await call(admin, "POST", "/v1/admin/social/canva/return", { correlationJwt: jwt({ ...claims, exp: 1 }) })).status).toBe(403);
      expect((await call(admin, "POST", "/v1/admin/social/canva/return", { correlationJwt: jwt({ ...claims, design_id: "OTHER" }) })).status).toBe(404);
      const back = await call(admin, "POST", "/v1/admin/social/canva/return", { correlationJwt: jwt(claims) });
      expect(back.status).toBe(200);
      expect(back.body).toMatchObject({ kind: "post", id: postId, pages: 1 });

      // The Canva version is posted now.
      const img = await call(null, "GET", `/v1/social/cards/${postId}.jpg`);
      expect((await sharp(img.raw).metadata()).width).toBe(321);
      const list = await call(admin, "GET", "/v1/admin/social/posts");
      const view = (list.body.posts ?? list.body.items ?? list.body).find((p: any) => p.id === postId);
      expect(view.customMedia).toMatchObject({ source: "canva", kind: "image", pages: 1 });

      // "Edit in Canva" now carries on with the Canva version.
      const m = imports();
      expect((await call(admin, "POST", "/v1/admin/social/canva/edit", { kind: "post", id: postId })).body.designId).toBe("DAF1");
      expect(calls.some((x) => x.url.endsWith("/designs/DAF1"))).toBe(true);
      expect(imports()).toBe(m);

      // Bring back again later, then switch back to the Hourpay design.
      expect((await call(admin, "POST", "/v1/admin/social/canva/sync", { kind: "post", id: postId })).status).toBe(200);
      expect((await call(admin, "PATCH", `/v1/admin/social/posts/${postId}`, { design: "hourpay" })).status).toBe(200);
      expect((await sharp((await call(null, "GET", `/v1/social/cards/${postId}.jpg`)).raw).metadata()).height).toBe(1920);

      // A Canva design from before a change in Hourpay (or the older one-picture kind) isn't opened again.
      await db.query(`UPDATE canva_designs SET source=NULL`);
      expect((await call(admin, "POST", "/v1/admin/social/canva/edit", { kind: "post", id: postId })).status).toBe(200);
      expect(imports()).toBe(m + 1);
      // Canva's refusals are said plainly.
      await db.query(`UPDATE canva_designs SET source=NULL`);
      importError = { code: "design_import_throttled", message: "x" };
      expect((await call(admin, "POST", "/v1/admin/social/canva/edit", { kind: "post", id: postId })).status).toBe(429);
      importError = { code: "invalid_file", message: "Bad file" };
      expect((await call(admin, "POST", "/v1/admin/social/canva/edit", { kind: "post", id: postId })).body.title).toContain("Bad file");
      importError = null;
    });

    it("keeps another staff member out of your Canva design", async () => {
      setCanvaFetch(canva as any);
      const row = await db.one(`SELECT id FROM canva_designs ORDER BY created_at DESC LIMIT 1`);
      await db.query(`UPDATE users SET role='admin' WHERE id=$1`, [other.id]);
      const claims = { aud: "OC-test", exp: Math.floor(Date.now() / 1000) + 300, type: "rti", design_id: "DAF1", correlation_state: row.id.replace(/-/g, "") };
      expect((await call(other, "POST", "/v1/admin/social/canva/return", { correlationJwt: jwt(claims) })).status).toBe(403);
      expect((await call(other, "POST", "/v1/admin/social/canva/edit", { kind: "post", id: postId })).status).toBe(409); // not connected
      await db.query(`UPDATE users SET role='user' WHERE id=$1`, [other.id]);
    });

    it("refreshes an expired token, keeping the new refresh token", async () => {
      setCanvaFetch(canva as any);
      const { seal } = await import("../src/modules/social/accounts.js");
      await db.query(`UPDATE canva_connections SET tokens=$1`, [seal({ access: "old", refresh: "ref-0", expiresAt: Date.now() - 1000 })]);
      calls.length = 0;
      expect((await call(admin, "POST", "/v1/admin/social/canva/edit", { kind: "library", id: libId })).status).toBe(200);
      const t = calls.find((x) => x.url.endsWith("/oauth/token"))!;
      expect(new URLSearchParams(t.body).get("refresh_token")).toBe("ref-0");
      const f = sent(), card = (await db.one(`SELECT card FROM social_library WHERE id=$1`, [libId])).card;
      expect(f["ppt/presentation.xml"].toString()).toContain(`cx="${1080 * 9525}" cy="${1350 * 9525}"`); // the carousel's portrait size
      expect(Object.keys(f).filter((k) => /slides\/slide\d+\.xml$/.test(k))).toHaveLength(card.slides.length); // every slide, not just the first
    });

    it("disconnects and tells Canva", async () => {
      setCanvaFetch(canva as any);
      calls.length = 0;
      expect((await call(admin, "DELETE", "/v1/admin/social/canva")).body.connected).toBe(false);
      expect(calls.some((x) => x.url.endsWith("/oauth/revoke"))).toBe(true);
      expect(await db.one(`SELECT 1 FROM canva_connections`)).toBeFalsy();
      expect(existsSync(join(media, "canva"))).toBe(true);
    });
  });
});

/** The files in a zip. */
function unzip(b: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  for (let p = 0; b.readUInt32LE(p) === 0x04034b50; ) {
    const size = b.readUInt32LE(p + 18), n = b.readUInt16LE(p + 26), at = p + 30 + n, d = b.subarray(at, at + size);
    out[b.toString("utf8", p + 30, at)] = b.readUInt16LE(p + 8) ? inflateRawSync(d) : d;
    p = at + size;
  }
  return out;
}
