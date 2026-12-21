import { existsSync, openAsBlob } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { config } from "../config.js";

/**
 * Supabase Storage as the lasting home of uploaded files. The server's disk stays the working copy (ffmpeg and sharp
 * need real files, and it's quick to serve from); every file is also kept in a private bucket, and fetched back if the
 * disk copy is gone, e.g. after moving to a new server. Without SUPABASE_URL + SUPABASE_SECRET_KEY only the disk is used.
 *
 *  - hourpay-evidence: photos, videos and PDFs on jobs, gigs, work days and practicals (config.media.dir)
 *  - hourpay-social:   staff uploads and designs back from Canva (uploads/ and canva/ in config.social.mediaDir).
 *                      Rendered videos aren't kept: they are made again when needed.
 *
 * Buckets are private. People only ever get files through Hourpay's own links, never from Supabase directly.
 */
export type Bucket = "hourpay-evidence" | "hourpay-social";
const BUCKETS: Bucket[] = ["hourpay-evidence", "hourpay-social"];
const KEPT: Record<Bucket, string[]> = { "hourpay-evidence": [""], "hourpay-social": ["uploads", "canva"] };
const root = (b: Bucket) => resolve(b === "hourpay-evidence" ? config.media.dir : config.social.mediaDir);
const TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", mp4: "video/mp4", pdf: "application/pdf", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" };

let storageFetch: typeof fetch = (...a) => fetch(...a);
/** Tests only: replace the network call. */
export function setStorageFetch(f: typeof fetch | null) { storageFetch = f ?? ((...a) => fetch(...a)); }

export const storageOn = () => !!(config.storage.url && config.storage.key);

function call(method: string, path: string, o: { body?: BodyInit; type?: string; upsert?: boolean } = {}) {
  const { url, key } = config.storage;
  return storageFetch(`${url.replace(/\/+$/, "")}/storage/v1/${path}`, {
    method, body: o.body,
    headers: {
      apikey: key,
      ...(key.startsWith("sb_") ? {} : { authorization: `Bearer ${key}` }), // the older service_role key is a JWT and goes here too
      ...(o.type ? { "content-type": o.type } : {}), ...(o.upsert ? { "x-upsert": "true" } : {}),
    },
    signal: AbortSignal.timeout(300_000),
  });
}
const fail = async (what: string, res: Response) => new Error(`Supabase Storage: ${what} failed (${res.status}) ${(await res.text().catch(() => "")).slice(0, 200)}`);

/** Put a file from the working copy in its bucket. Throws if it couldn't be kept. */
export async function keepFile(bucket: Bucket, name: string) {
  if (!storageOn()) return;
  const type = TYPES[name.split(".").pop()!] ?? "application/octet-stream";
  const res = await call("POST", `object/${bucket}/${name}`, { body: await openAsBlob(join(root(bucket), name), { type }), type, upsert: true });
  if (!res.ok) throw await fail(`saving ${name}`, res);
}

/** Best effort: take back files of an upload that didn't go through. */
export async function dropFiles(bucket: Bucket, names: string[]) {
  if (storageOn()) await Promise.all(names.map((n) => call("DELETE", `object/${bucket}/${n}`).catch(() => {})));
}

const fetching = new Map<string, Promise<boolean>>();
/** Make sure the working copy has this file, fetching it from its bucket if needed. False: it doesn't exist anywhere. */
export function haveFile(bucket: Bucket, name: string): Promise<boolean> {
  const path = join(root(bucket), name);
  if (existsSync(path)) return Promise.resolve(true);
  if (!storageOn()) return Promise.resolve(false);
  const id = `${bucket}/${name}`;
  let p = fetching.get(id);
  if (!p) fetching.set(id, p = fetchFile(bucket, name, path).finally(() => fetching.delete(id)));
  return p;
}
async function fetchFile(bucket: Bucket, name: string, path: string) {
  const res = await call("GET", `object/${bucket}/${name}`);
  if (res.status === 404 || res.status === 400) return false; // Storage answers 400 for "Object not found"
  if (!res.ok) throw await fail(`fetching ${name}`, res);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.part`; // never leave half a file under the real name
  try { await writeFile(tmp, Buffer.from(await res.arrayBuffer())); await rename(tmp, path); }
  finally { await rm(tmp, { force: true }); }
  return true;
}

async function list(bucket: Bucket, prefix: string) {
  const out: string[] = [];
  for (let offset = 0; ; offset += 1000) {
    const res = await call("POST", `object/list/${bucket}`, { body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }), type: "application/json" });
    if (!res.ok) throw await fail(`listing ${bucket}`, res);
    const page = (await res.json()) as { name: string; id: string | null }[];
    out.push(...page.filter((f) => f.id).map((f) => (prefix ? `${prefix}/${f.name}` : f.name))); // no id: a folder
    if (page.length < 1000) return out;
  }
}

/** Create the two private buckets if they aren't there, and close them if someone made them public. */
export async function ensureBuckets() {
  for (const id of BUCKETS) {
    const found = await call("GET", `bucket/${id}`);
    if (found.ok) {
      if (!((await found.json()) as { public?: boolean }).public) continue;
      const shut = await call("PUT", `bucket/${id}`, { body: JSON.stringify({ public: false }), type: "application/json" });
      if (!shut.ok) throw await fail(`making ${id} private`, shut);
      continue;
    }
    if (found.status === 401 || found.status === 403) throw await fail("signing in (check SUPABASE_SECRET_KEY)", found);
    const made = await call("POST", "bucket", { body: JSON.stringify({ id, name: id, public: false }), type: "application/json" });
    if (!made.ok && made.status !== 409) throw await fail(`creating ${id}`, made);
  }
}

/** Download a bucket's files that aren't on this disk yet, a few at a time. Throws if any can't be fetched. */
async function pull(bucket: Bucket) {
  const names = (await Promise.all(KEPT[bucket].map((p) => list(bucket, p)))).flat();
  const todo = names.filter((n) => !existsSync(join(root(bucket), n)));
  for (let i = 0; i < todo.length; i += 8) {
    const got = await Promise.all(todo.slice(i, i + 8).map((n) => haveFile(bucket, n)));
    const lost = todo.slice(i, i + 8).filter((_, j) => !got[j]);
    if (lost.length) throw new Error(`Supabase Storage lists files it can't return: ${lost.join(", ")}`);
  }
  return { total: names.length, fetched: todo.length };
}
export async function pullAll() {
  return Object.fromEntries(await Promise.all(BUCKETS.map(async (b) => [b, await pull(b)] as const)));
}

/** At start-up: the buckets exist, and staff uploads are back on disk (designs read them directly). */
export async function startStorage() {
  if (!storageOn()) return;
  await ensureBuckets();
  const back = (await pull("hourpay-social")).fetched;
  console.log(`[storage] Supabase Storage is on${back ? `; ${back} staff file(s) brought back` : ""}`);
}

/** Copy files already on this server to their buckets (npm run storage:push). Safe to repeat. */
export async function pushExisting() {
  await ensureBuckets();
  const sent: Record<string, number> = {};
  for (const bucket of BUCKETS) {
    sent[bucket] = 0;
    for (const prefix of KEPT[bucket]) {
      const dir = join(root(bucket), prefix);
      const there = new Set(await list(bucket, prefix));
      for (const f of existsSync(dir) ? await readdir(dir, { withFileTypes: true }) : []) {
        const name = prefix ? `${prefix}/${f.name}` : f.name;
        if (!f.isFile() || !TYPES[f.name.split(".").pop()!] || there.has(name)) continue;
        await keepFile(bucket, name);
        sent[bucket]++;
      }
    }
  }
  return sent;
}
