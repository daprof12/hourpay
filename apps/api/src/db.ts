import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { config } from "./config.js";

/** Minimal query interface shared by PGlite (dev/test) and node-postgres (prod). */
export interface Q {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = any>(sql: string, params?: unknown[]): Promise<T | undefined>;
}
export interface Db extends Q {
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

const wrap = (run: (sql: string, params?: unknown[]) => Promise<any[]>): Q => ({
  query: run,
  one: async (sql, params) => (await run(sql, params))[0],
});

function fromPglite(pgl: PGlite): Db {
  const q = wrap(async (sql, params) => (await pgl.query(sql, params as any[])).rows as any[]);
  return {
    ...q,
    tx: (fn) => pgl.transaction((t) => fn(wrap(async (sql, params) => (await t.query(sql, params as any[])).rows as any[]))),
    exec: async (sql) => void (await pgl.exec(sql)),
    close: () => pgl.close(),
  };
}

/**
 * Connection settings for a Postgres server. Supabase signs its certificates with its own authority, so it needs that
 * certificate (DATABASE_SSL_CA: the PEM text, or a path to the file) to be sure it's really talking to Supabase.
 * Production refuses to connect to Supabase without it.
 */
export function pgOptions(url: string, env: Record<string, string | undefined> = process.env): pg.PoolConfig {
  if (!/^postgres(ql)?:\/\//.test(url)) {
    throw new Error("DATABASE_URL must start with postgresql://. In Supabase: Connect → Session pooler (the https:// project address belongs in SUPABASE_URL)");
  }
  const u = new URL(url);
  const supabase = /\.supabase\.(com|co)$/.test(u.hostname);
  const max = Number(env.DATABASE_POOL_MAX) || (supabase ? 10 : 20); // Supabase's pooler allows few connections per project
  const base = { max, connectionTimeoutMillis: 15_000, keepAlive: true };
  const ca = env.DATABASE_SSL_CA?.trim();
  if (!ca && !supabase) return { ...base, connectionString: url };
  if (!ca && env.NODE_ENV === "production") {
    throw new Error("DATABASE_SSL_CA is required for Supabase: download the certificate in Supabase → Database settings → SSL configuration (see docs/22-launch-runbook.md)");
  }
  if (!ca) console.warn("[db] Supabase connection is encrypted but its certificate isn't checked: set DATABASE_SSL_CA");
  // The address's own ssl settings would override the ones here.
  for (const k of [...u.searchParams.keys()]) if (k.startsWith("ssl") || k === "uselibpqcompat") u.searchParams.delete(k);
  const pem = !ca ? undefined : ca.includes("-----BEGIN") ? ca.replace(/\\n/g, "\n") : readFileSync(ca, "utf8");
  return { ...base, connectionString: u.toString(), ssl: pem ? { ca: pem, rejectUnauthorized: true } : { rejectUnauthorized: false } };
}

function fromPg(pool: pg.Pool): Db {
  // Hosted databases drop connections now and then (restarts, idle limits). The pool opens a new one; without these
  // listeners the error would stop the whole API.
  const dropped = (e: Error) => console.warn(`[db] connection lost: ${e.message}`);
  pool.on("error", dropped);
  pool.on("connect", (c) => void c.on("error", dropped));
  // Return BIGINT (int8) as JS number: kobo amounts stay far below 2^53.
  pg.types.setTypeParser(20, (v) => Number(v));
  const q = wrap(async (sql, params) => (await pool.query(sql, params as any[])).rows);
  return {
    ...q,
    tx: async (fn) => {
      const c = await pool.connect();
      let broken: Error | undefined;
      try {
        await c.query("BEGIN");
        const r = await fn(wrap(async (sql, params) => (await c.query(sql, params as any[])).rows));
        await c.query("COMMIT");
        return r;
      } catch (e) {
        await c.query("ROLLBACK").catch((x: Error) => { broken = x; }); // keep the original error
        throw e;
      } finally {
        c.release(broken); // a dead connection is thrown away, not reused
      }
    },
    exec: async (sql) => void (await pool.query(sql)),
    close: () => pool.end(),
  };
}

export async function openDb(opts: { memory?: boolean } = {}): Promise<Db> {
  let db: Db;
  // Tests only: TEST_DATABASE_URL runs a "memory" database on a real Postgres server instead, one fresh database per call.
  const testUrl = opts.memory && process.env.NODE_ENV !== "production" ? process.env.TEST_DATABASE_URL : undefined;
  if (testUrl) {
    const name = `hp_t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const admin = new pg.Client({ connectionString: testUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    const u = new URL(testUrl);
    u.pathname = "/" + name;
    db = fromPg(new pg.Pool({ connectionString: u.toString(), max: 10 }));
  } else if (config.databaseUrl && !opts.memory) {
    db = fromPg(new pg.Pool(pgOptions(config.databaseUrl)));
  } else {
    if (!opts.memory) mkdirSync(config.pgliteDir, { recursive: true });
    const pgl = new PGlite(opts.memory ? undefined : config.pgliteDir, {
      parsers: { 20: (v: string) => Number(v) },
    });
    db = fromPglite(pgl);
  }
  await migrate(db);
  await closeDataApi(db);
  return db;
}

/**
 * Supabase also serves the "public" schema over the web to anyone with the project's public key. Hourpay never uses
 * that, so on Supabase every table is locked to it: row-level security on with no rules, and its roles' access removed.
 * The API connects as the tables' owner, which neither affects. Runs at every start, so new tables are covered.
 */
export async function closeDataApi(db: Pick<Db, "exec" | "one">) {
  if (!(await db.one(`SELECT 1 AS yes FROM pg_roles WHERE rolname='anon'`))) return; // not Supabase
  await db.exec(`DO $$
    DECLARE t record; r text;
    BEGIN
      FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
                  AND NOT c.relrowsecurity AND pg_get_userbyid(c.relowner)=current_user LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname);
      END LOOP;
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      END LOOP;
    END $$`);
}

async function migrate(db: Db) {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())`);
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");
  const done = new Set((await db.query<{ name: string }>(`SELECT name FROM schema_migrations`)).map((r) => r.name));
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    await db.exec(readFileSync(path.join(dir, f), "utf8"));
    await db.query(`INSERT INTO schema_migrations(name) VALUES ($1)`, [f]);
  }
}
