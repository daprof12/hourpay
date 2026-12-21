import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { openDb, pgOptions, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { haveFile, pullAll, pushExisting, setStorageFetch, startStorage } from "../src/lib/storage.js";

// A pretend Supabase Storage kept in memory. Nothing leaves the machine.
const base = mkdtempSync(join(tmpdir(), "hp-store-"));
const saved = { media: config.media.dir, social: config.social.mediaDir };
const DEVICE = "storage-device-1";
let buckets: Map<string, { public: boolean; files: Map<string, Buffer> }>;
let headers: Record<string, string>[];
let down = false;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

const fake = (async (input: any, init: any) => {
  const path = new URL(String(input)).pathname.replace("/storage/v1/", "");
  headers.push(init.headers);
  let m: RegExpExecArray | null;
  if (path === "bucket") { const b = JSON.parse(init.body); buckets.set(b.id, { public: b.public, files: new Map() }); return json({ name: b.id }); }
  if ((m = /^bucket\/(.+)$/.exec(path))) {
    const b = buckets.get(m[1]);
    if (!b) return json({ error: "Bucket not found" }, 400);
    if (init.method === "PUT") b.public = JSON.parse(init.body).public;
    return json({ id: m[1], public: b.public });
  }
  if ((m = /^object\/list\/(.+)$/.exec(path))) {
    const { prefix } = JSON.parse(init.body), p = prefix ? `${prefix}/` : "";
    return json([...buckets.get(m[1])!.files.keys()].filter((k) => k.startsWith(p) && !k.slice(p.length).includes("/")).map((k) => ({ name: k.slice(p.length), id: "x" })));
  }
  m = /^object\/([^/]+)\/(.+)$/.exec(path)!;
  const files = buckets.get(m[1])!.files;
  if (init.method === "POST") { if (down) return json({}, 500); files.set(m[2], Buffer.from(await new Response(init.body).arrayBuffer())); return json({ Key: path }); }
  if (init.method === "DELETE") { files.delete(m[2]); return json({}); }
  return files.has(m[2]) ? new Response(new Uint8Array(files.get(m[2])!)) : json({ error: "not_found" }, 400);
}) as typeof fetch;

let db: Db, app: FastifyInstance, token: string, worker: string;
beforeAll(async () => {
  Object.assign(config.media, { dir: join(base, "media") });
  config.social.mediaDir = join(base, "social");
  db = await openDb({ memory: true });
  app = await buildApp(db);
  const post = async (url: string, payload: unknown) => JSON.parse((await app.inject({ method: "POST", url, payload: payload as any, headers: { "x-device-id": DEVICE } })).body);
  const { devCode } = await post("/v1/auth/otp/request", { phone: "08035559001" });
  const t = await post("/v1/auth/otp/verify", { phone: "08035559001", code: devCode });
  token = t.accessToken;
  worker = t.userId;
});
beforeEach(() => {
  buckets = new Map(); headers = []; down = false;
  Object.assign(config.storage, { url: "https://ref.supabase.co", key: "sb_secret_test" });
  setStorageFetch(fake);
});
afterEach(() => { setStorageFetch(null); Object.assign(config.storage, { url: "", key: "" }); });
afterAll(async () => {
  await app.close(); await db.close();
  config.media.dir = saved.media; config.social.mediaDir = saved.social;
  rmSync(base, { recursive: true, force: true });
});

describe("Supabase Storage", () => {
  it("makes both buckets private, closes one left public, and sends a secret key only as apikey", async () => {
    buckets.set("hourpay-social", { public: true, files: new Map([["uploads/a.jpg", Buffer.from("photo")]]) });
    await startStorage();
    expect([...buckets].map(([k, b]) => [k, b.public]).sort()).toEqual([["hourpay-evidence", false], ["hourpay-social", false]]);
    expect(readFileSync(join(base, "social/uploads/a.jpg"), "utf8")).toBe("photo"); // staff uploads are back for designs
    expect(headers.every((h) => h.apikey === "sb_secret_test" && !h.authorization)).toBe(true);
    config.storage.key = "eyJlegacy";
    await haveFile("hourpay-social", "uploads/none.jpg");
    expect(headers.at(-1)!.authorization).toBe("Bearer eyJlegacy");
  });

  it("copies files already on disk once, and leaves working files alone", async () => {
    mkdirSync(join(base, "media"), { recursive: true });
    writeFileSync(join(base, "media/x.jpg"), "x"); writeFileSync(join(base, "media/x.upload"), "raw");
    expect((await pushExisting())["hourpay-evidence"]).toBe(1);
    expect([...buckets.get("hourpay-evidence")!.files.keys()]).toEqual(["x.jpg"]);
    expect((await pushExisting())["hourpay-evidence"]).toBe(0);
    rmSync(join(base, "media/x.jpg")); rmSync(join(base, "media/x.upload"));
  });

  it("downloads only what this disk doesn't have, and fails rather than back up with a file missing", async () => {
    await startStorage();
    const files = buckets.get("hourpay-evidence")!.files;
    for (let i = 0; i < 10; i++) files.set(`p${i}.jpg`, Buffer.from(`photo ${i}`));
    mkdirSync(join(base, "media"), { recursive: true });
    writeFileSync(join(base, "media/p0.jpg"), "photo 0");
    expect((await pullAll())["hourpay-evidence"]).toEqual({ total: 10, fetched: 9 });
    expect(readFileSync(join(base, "media/p9.jpg"), "utf8")).toBe("photo 9");
    expect((await pullAll())["hourpay-evidence"]).toEqual({ total: 10, fetched: 0 });
    files.set("bad.jpg", Buffer.from("x"));
    setStorageFetch((async (u: any, i: any) => (String(u).endsWith("/bad.jpg") ? json({}, 404) : fake(u, i))) as typeof fetch);
    await expect(pullAll()).rejects.toThrow(/bad\.jpg/);
    rmSync(join(base, "media"), { recursive: true });
  });

  it("keeps uploads in the bucket, serves them after the disk is lost, and refuses the upload if it can't be kept", async () => {
    await startStorage();
    const row = await db.one(`INSERT INTO gig_listings (worker_id, category, title, description, work_mode, pay_type, price_kobo, hours, delivery_days)
      VALUES ($1,(SELECT min(slug) FROM categories),'Paint a room','One room, two coats','onsite','fixed',500000,4,1) RETURNING id`, [worker]);
    const photo = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#175" } }).jpeg().toBuffer();
    const add = () => app.inject({ method: "POST", url: `/v1/media?target=gig&id=${row.id}`, payload: photo, headers: { authorization: `Bearer ${token}`, "x-device-id": DEVICE, "content-type": "application/octet-stream" } });

    const r = await add();
    expect(r.statusCode).toBe(200);
    const m = JSON.parse(r.body), files = buckets.get("hourpay-evidence")!.files;
    expect([...files.keys()].sort()).toEqual([`${m.id}.jpg`, `${m.id}.thumb.jpg`]);

    rmSync(join(base, "media"), { recursive: true });
    const both = await Promise.all([app.inject({ url: m.url }), app.inject({ url: m.url })]);
    for (const b of both) { expect(b.statusCode).toBe(200); expect(b.rawPayload.equals(files.get(`${m.id}.jpg`)!)).toBe(true); }
    expect(existsSync(join(base, `media/${m.id}.jpg`))).toBe(true);

    down = true;
    const no = await add();
    expect(no.statusCode).toBe(503);
    expect(JSON.parse(no.body).code).toBe("storage_down");
    expect((await db.one(`SELECT count(*)::int AS n FROM attachments`)).n).toBe(1);
  });

  it("explains a project address put in DATABASE_URL", () => {
    expect(() => pgOptions("https://ref.supabase.co", {})).toThrow(/Session pooler/);
  });
});
