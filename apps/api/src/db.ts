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

function fromPg(pool: pg.Pool): Db {
  // Return BIGINT (int8) as JS number: kobo amounts stay far below 2^53.
  pg.types.setTypeParser(20, (v) => Number(v));
  const q = wrap(async (sql, params) => (await pool.query(sql, params as any[])).rows);
  return {
    ...q,
    tx: async (fn) => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const r = await fn(wrap(async (sql, params) => (await c.query(sql, params as any[])).rows));
        await c.query("COMMIT");
        return r;
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      } finally {
        c.release();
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
    db = fromPg(new pg.Pool({ connectionString: config.databaseUrl, max: 20 }));
  } else {
    if (!opts.memory) mkdirSync(config.pgliteDir, { recursive: true });
    const pgl = new PGlite(opts.memory ? undefined : config.pgliteDir, {
      parsers: { 20: (v: string) => Number(v) },
    });
    db = fromPglite(pgl);
  }
  await migrate(db);
  return db;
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
