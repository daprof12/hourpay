import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDataApi, openDb, pgOptions, type Db } from "../src/db.js";

const SUPA = "postgresql://postgres.abc:p%40ss@aws-0-eu-west-1.pooler.supabase.com:5432/postgres";
const PEM = "-----BEGIN CERTIFICATE-----\\nAAAA\\n-----END CERTIFICATE-----";

describe("connection settings", () => {
  it("checks Supabase's certificate and ignores weaker ssl settings in the address", () => {
    const o = pgOptions(SUPA + "?sslmode=no-verify&application_name=hp", { NODE_ENV: "production", DATABASE_SSL_CA: PEM });
    expect(o.ssl).toEqual({ ca: PEM.replace(/\\n/g, "\n"), rejectUnauthorized: true });
    expect(o.connectionString).toBe(SUPA + "?application_name=hp");
    expect(o.max).toBe(10);
  });
  it("refuses Supabase without its certificate in production, and always encrypts elsewhere", () => {
    expect(() => pgOptions(SUPA, { NODE_ENV: "production" })).toThrow(/DATABASE_SSL_CA/);
    expect(pgOptions(SUPA, {}).ssl).toBeTruthy();
    const local = pgOptions("postgres://u:p@db:5432/hourpay", { NODE_ENV: "production", DATABASE_POOL_MAX: "7" });
    expect(local).toMatchObject({ connectionString: "postgres://u:p@db:5432/hourpay", max: 7 });
    expect(local.ssl).toBeUndefined();
  });
});

describe("on a database like Supabase's", () => {
  let db: Db;
  beforeAll(async () => { db = await openDb({ memory: true }); });
  afterAll(async () => { await db.close(); });

  it("closes every table to the public web API, including ones added later; Hourpay itself still works", async () => {
    // Roles belong to the whole server, so on a shared Postgres they may already exist.
    await db.exec(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
      END $$;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;`);
    const open = async () => (await db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'
         AND (NOT rowsecurity OR has_table_privilege('anon', format('public.%I', tablename), 'SELECT')
              OR has_table_privilege('authenticated', format('public.%I', tablename), 'INSERT'))`))!.n;
    expect(await open()).toBeGreaterThan(50);
    await closeDataApi(db);
    expect(await open()).toBe(0);
    await db.exec(`CREATE TABLE added_later (id int)`);
    expect((await db.one(`SELECT has_table_privilege('anon','added_later','SELECT') AS p`)).p).toBe(false);
    await closeDataApi(db);
    expect(await open()).toBe(0);
    await db.query(`INSERT INTO users (phone) VALUES ('+2348030000001')`);
    expect(await db.query(`SELECT phone FROM users`)).toHaveLength(1);
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)("survives the server dropping connections, in and out of a transaction", async () => {
    const kill = `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND pid <> pg_backend_pid()`;
    await Promise.all([1, 2, 3].map(() => db.query(`SELECT pg_sleep(0.05)`)));
    await db.query(kill);
    await expect(db.tx(async (q) => { await q.query(`SELECT 1`); await db.query(kill); await q.query(`SELECT 1`); })).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 100));
    expect(await db.query(`SELECT 1 AS ok`)).toEqual([{ ok: 1 }]);
  });
});
