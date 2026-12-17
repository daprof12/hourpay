import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { hasFfmpeg } from "../src/modules/social/cards.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string; id: string };
const dir = mkdtempSync(join(tmpdir(), "hp-media-"));
const savedDir = config.media.dir;

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body && String(res.headers["content-type"]).includes("json") ? JSON.parse(res.body) : null };
}
async function upload(s: S, query: string, file: Buffer) {
  const res = await app.inject({ method: "POST", url: `/v1/media?${query}`, payload: file, headers: { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "content-type": "application/octet-stream" } });
  if (res.statusCode >= 500) console.error("500 upload", res.body);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const b = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: b.accessToken, device, id: b.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  await givePin(db, s.id);
  return s;
}
// A phone photo with its location in the EXIF data, the way cameras save them.
const phonePhoto = (colour: string) => sharp({ create: { width: 1200, height: 900, channels: 3, background: colour } }).jpeg()
  .withExif({ IFD0: { Make: "TestPhone", Model: "X1" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "6/1 27/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "3/1 28/1 0/1" } }).toBuffer();

let admin: S, hirer: S, worker: S, other: S;
let jobId = "", shiftId = "";
const site = { lat: 6.4474, lng: 3.4723 };

beforeAll(async () => {
  config.media.dir = dir;
  db = await openDb({ memory: true });
  app = await buildApp(db);
  admin = await onboard("08000000000", "media-admin", "Hourpay Admin");
  hirer = await onboard("08031120001", "media-hirer", "Ngozi Okafor");
  worker = await onboard("08031120002", "media-worker", "Musa Bello");
  other = await onboard("08031120003", "media-other", "Chidi Eze");
  await call(worker, "PUT", "/v1/me/skills/plumber", { rateKobo: 3000_00, ...site });
  await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
});
afterAll(async () => {
  config.media.dir = savedDir;
  await app.close();
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("files on jobs, gigs and work days", () => {
  it("a hirer adds photos and a PDF of the work to the job; the location is taken out of photos", async () => {
    const j = await call(hirer, "POST", "/v1/jobs", {
      category: "plumber", title: "Fix a leaking kitchen sink", description: "The pipe under the kitchen sink leaks and the tap drips. Replace what is needed.",
      ...site, area: "Lekki Phase 1", address: "3 Admiralty Way", rateKobo: 3000_00, hoursPerDay: 4, days: 1, startsAt: new Date().toISOString(), proofRequired: true,
    });
    expect(j.body).toMatchObject({ proofRequired: true, media: [] });
    jobId = j.body.id;
    const p = await upload(hirer, `target=job&id=${jobId}&caption=${encodeURIComponent("The leak under the sink")}`, await phonePhoto("#7a5"));
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ kind: "photo", stage: "brief", caption: "The leak under the sink", width: 1200, height: 900, by: { id: hirer.id, role: "hirer" } });
    const img = await app.inject({ url: p.body.url });
    expect(img.headers["content-type"]).toBe("image/jpeg");
    const meta = await sharp(img.rawPayload).metadata();
    expect(meta.exif).toBeUndefined(); // no GPS, no phone details
    expect((await app.inject({ url: p.body.thumbUrl })).statusCode).toBe(200);
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(400, 32), Buffer.from("\n%%EOF")]);
    expect((await upload(hirer, `target=job&id=${jobId}&name=plan.pdf`, pdf)).body).toMatchObject({ kind: "file", name: "plan.pdf", thumbUrl: null });

    expect((await upload(worker, `target=job&id=${jobId}`, await phonePhoto("#000"))).status).toBe(403); // not their job
    expect((await upload(hirer, `target=job&id=${jobId}`, Buffer.from("MZ".padEnd(500, "x")))).status).toBe(400); // not a photo/video/PDF
    const seen = await call(hirer, "GET", `/v1/jobs/${jobId}`); // a draft until funded: only the hirer sees it
    expect(seen.body.media.map((m: any) => m.kind)).toEqual(["photo", "file"]);
  });

  it("links are signed and expire", async () => {
    const url = (await call(hirer, "GET", `/v1/jobs/${jobId}`)).body.media[0].url as string;
    expect((await app.inject({ url })).statusCode).toBe(200);
    expect((await app.inject({ url: url.replace(/s=[0-9a-f]+/, "s=" + "0".repeat(32)) })).statusCode).toBe(403);
    expect((await app.inject({ url: url.replace(/e=\d+/, "e=1000") })).statusCode).toBe(403);
    expect((await app.inject({ url: url.replace("/v1/media/", "/v1/media/") + "x" })).statusCode).toBe(403);
  });

  it("a worker shows examples of their work on a gig", async () => {
    const g = await call(worker, "POST", "/v1/gigs", { category: "plumber", title: "Fix leaks and blocked sinks", description: "I fix leaking pipes, dripping taps and blocked sinks, and leave everything clean and dry.", workMode: "onsite", payType: "fixed", priceKobo: 15_000_00, hours: 3, deliveryDays: 1 });
    expect(g.body.media).toEqual([]);
    expect((await upload(worker, `target=gig&id=${g.body.id}`, await phonePhoto("#357"))).status).toBe(200);
    expect((await upload(hirer, `target=gig&id=${g.body.id}`, await phonePhoto("#357"))).status).toBe(403);
    expect((await call(hirer, "GET", `/v1/gigs/${g.body.id}`)).body.media).toHaveLength(1);
    expect((await call(worker, "GET", "/v1/gigs/mine")).body[0].media).toHaveLength(1);
  });

  it("before and after on the work day: proof is needed to clock out when the hirer asks for it", async () => {
    await call(hirer, "POST", `/v1/jobs/${jobId}/fund`);
    const o = await call(worker, "POST", `/v1/jobs/${jobId}/offers`, {});
    expect((await call(hirer, "POST", `/v1/offers/${o.body.id}/respond`, { action: "accept" })).status).toBe(200);
    shiftId = (await call(worker, "GET", "/v1/engagements")).body[0].shifts[0].id;
    expect((await call(worker, "GET", `/v1/jobs/${jobId}`)).body.media).toHaveLength(2); // workers see the job's files
    expect((await call(worker, "GET", `/v1/shifts/${shiftId}`)).body.media).toMatchObject({ job: [{ kind: "photo" }, { kind: "file" }], day: [], canAdd: ["before"], locked: false });
    expect((await upload(hirer, `target=shift&id=${shiftId}&stage=before`, await phonePhoto("#a33"))).status).toBe(200); // the hirer records how it was
    expect((await upload(other, `target=shift&id=${shiftId}&stage=before`, await phonePhoto("#a33"))).status).toBe(403);
    expect((await upload(worker, `target=shift&id=${shiftId}&stage=after`, await phonePhoto("#3a3"))).status).toBe(409); // not started

    await db.query(`UPDATE shifts SET status='in_progress', clock_in_at=now() - interval '3 hours' WHERE id=$1`, [shiftId]);
    expect((await upload(worker, `target=shift&id=${shiftId}&stage=before`, await phonePhoto("#a44"))).status).toBe(200);
    const no = await call(worker, "POST", `/v1/shifts/${shiftId}/clock-out`, site);
    expect([no.status, no.body.code]).toEqual([400, "proof_required"]);
    expect((await upload(hirer, `target=shift&id=${shiftId}&stage=after`, await phonePhoto("#3a3"))).status).toBe(409); // the worker adds the after
    const after = await upload(worker, `target=shift&id=${shiftId}&stage=after&caption=Fixed`, await phonePhoto("#3a3"));
    expect(after.body).toMatchObject({ stage: "after", by: { role: "worker" } });
    expect((await call(worker, "POST", `/v1/shifts/${shiftId}/clock-out`, site)).body.status).toBe("awaiting_approval");
  });

  it("an issue gets evidence from both sides, it is locked once disputed, and staff see it all", async () => {
    expect((await call(hirer, "GET", `/v1/shifts/${shiftId}`)).body.media.canAdd).toEqual(["issue"]);
    expect((await upload(hirer, `target=shift&id=${shiftId}&stage=issue&caption=${encodeURIComponent("Still dripping")}`, await phonePhoto("#33a"))).status).toBe(200);
    expect((await call(hirer, "POST", `/v1/shifts/${shiftId}/dispute`, { reason: "The tap still drips" })).status).toBe(200);
    expect((await upload(worker, `target=shift&id=${shiftId}&stage=issue&caption=${encodeURIComponent("Dry when I left")}`, await phonePhoto("#3aa"))).status).toBe(200);
    const day = (await call(worker, "GET", `/v1/shifts/${shiftId}`)).body.media;
    expect(day.locked).toBe(true);
    const mine = day.day.find((m: any) => m.stage === "after");
    expect((await call(worker, "DELETE", `/v1/media/${mine.id}`)).status).toBe(409); // evidence is kept

    const d = (await call(admin, "GET", "/v1/admin/disputes")).body.find((x: any) => x.shiftId === shiftId);
    expect(d.evidence).toMatchObject({ proofRequired: true, description: expect.stringContaining("kitchen sink") });
    expect(d.evidence.job.map((m: any) => m.kind)).toEqual(["photo", "file"]);
    expect(d.evidence.before.map((m: any) => m.by.role)).toEqual(["hirer", "worker"]);
    expect(d.evidence.after).toEqual([expect.objectContaining({ caption: "Fixed", by: { id: worker.id, role: "worker" } })]);
    expect(d.evidence.issue.map((m: any) => [m.by.role, m.caption])).toEqual([["hirer", "Still dripping"], ["worker", "Dry when I left"]]);
    for (const m of [...d.evidence.before, ...d.evidence.after, ...d.evidence.issue]) expect((await app.inject({ url: m.url })).statusCode).toBe(200);
  });

  it("removes your own job file while the job is open", async () => {
    const m = (await call(hirer, "GET", `/v1/jobs/${jobId}`)).body.media[1];
    expect((await call(worker, "DELETE", `/v1/media/${m.id}`)).status).toBe(404);
    expect((await call(hirer, "DELETE", `/v1/media/${m.id}`)).status).toBe(200);
    expect((await call(hirer, "GET", `/v1/jobs/${jobId}`)).body.media).toHaveLength(1);
    expect((await app.inject({ url: m.url })).statusCode).toBe(404);
  });

  it("videos become MP4 without their metadata, and play in parts", async () => {
    if (!(await hasFfmpeg())) return;
    const src = join(dir, "clip.mov");
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=25", "-t", "2", "-metadata", "location=+06.4474+003.4723/", "-c:v", "libx264", "-pix_fmt", "yuv420p", src]);
    const { readFileSync } = await import("node:fs");
    const v = await upload(hirer, `target=job&id=${jobId}`, readFileSync(src));
    expect(v.body).toMatchObject({ kind: "video", width: 640, height: 360 });
    expect(v.body.seconds).toBeGreaterThan(1.5);
    const part = await app.inject({ url: v.body.url, headers: { range: "bytes=0-99" } });
    expect([part.statusCode, part.headers["content-type"], part.rawPayload.length]).toEqual([206, "video/mp4", 100]);
    const whole = await app.inject({ url: v.body.url });
    expect(whole.rawPayload.toString("latin1")).not.toContain("+06.4474");
  }, 60_000);
});
