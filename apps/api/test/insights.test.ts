import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: Db;
let app: FastifyInstance;
let token = "";
const DEVICE = "insights-device";

const get = async (url: string) => {
  const r = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}`, "x-device-id": DEVICE } });
  return { status: r.statusCode, body: JSON.parse(r.body) };
};
const user = async (phone: string, name: string, kyc = 1, base?: [number, number]) =>
  (await db.one(`INSERT INTO users (phone, name, kyc_level, base_lat, base_lng) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [phone, name, kyc, base?.[0] ?? null, base?.[1] ?? null])).id as string;
const IKEJA = [6.6018, 3.3515] as const;
const WUSE = [9.0765, 7.4802] as const;

async function job(hirer: string, category: string, rateNaira: number, opts: { daysAgo?: number; headcount?: number; status?: string; at?: readonly [number, number]; state?: string; city?: string } = {}) {
  const [lat, lng] = opts.at ?? IKEJA;
  return (
    await db.one(
      `INSERT INTO jobs (hirer_id, category, title, description, lat, lng, area, address, rate_kobo, hours_per_day, days, headcount, starts_at, status, created_at, state, city)
       VALUES ($1,$2,'Test job','A test job for insights',$3,$4,'Area','Address',$5,4,1,$6, now(), $7, now() - make_interval(days => $8), $9, $10) RETURNING id`,
      [hirer, category, lat, lng, rateNaira * 100, opts.headcount ?? 1, opts.status ?? "live", opts.daysAgo ?? 1, opts.state ?? "Lagos", opts.city ?? "Ikeja"],
    )
  ).id as string;
}
async function paidShifts(jobId: string, hirer: string, worker: string, rateNaira: number, minutes: number[], approvedBy = `hirer:${hirer}`, status = "approved") {
  const offer = await db.one(`INSERT INTO offers (job_id, worker_id, rate_kobo, last_actor, status, expires_at) VALUES ($1,$2,$3,'hirer','accepted', now()) RETURNING id`, [jobId, worker, rateNaira * 100]);
  const e = await db.one(
    `INSERT INTO engagements (job_id, offer_id, worker_id, hirer_id, rate_kobo, hours_per_day, days, qr_secret) VALUES ($1,$2,$3,$4,$5,4,$6,'x') RETURNING id`,
    [jobId, offer.id, worker, hirer, rateNaira * 100, minutes.length],
  );
  for (const [i, m] of minutes.entries()) {
    await db.query(
      `INSERT INTO shifts (engagement_id, day_index, scheduled_start, status, billable_minutes, approved_at, approved_by) VALUES ($1,$2, now() - interval '1 day', $3, $4, $5, $6)`,
      [e.id, i, status, m, status === "approved" ? new Date() : null, status === "approved" ? approvedBy : null],
    );
  }
}

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  const r1 = await app.inject({ method: "POST", url: "/v1/auth/otp/request", payload: { phone: "08039990001" } });
  const r2 = await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone: "08039990001", code: JSON.parse(r1.body).devCode }, headers: { "x-device-id": DEVICE } });
  token = JSON.parse(r2.body).accessToken;
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("market insights", () => {
  it("is empty but well-formed with no data", async () => {
    const r = await get("/v1/insights");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ trending: [], demanding: [], highestPaying: [], topHirers: [], employerOfWeek: null, employeeOfWeek: null });
    expect((await get("/v1/insights?state=Atlantis")).status).toBe(400);
  });

  it("ranks trades, hirers and the people of the week, with privacy-safe names", async () => {
    const kemi = await user("+2348031110101", "Kemi Lawal");
    const dangote = await user("+2348031110102", "Aliko Owner");
    await db.query(
      `INSERT INTO businesses (owner_id, name, cac_number, state, city, address, offers_training, offers_assessment, status) VALUES ($1,'Lekki Builders Ltd','RC9990001','Lagos','Ikeja','1 Road',true,false,'approved')`,
      [dangote],
    );
    const tunde = await user("+2348031110103", "Tunde Bello", 1, [IKEJA[0], IKEJA[1]]);
    const ada = await user("+2348031110104", "Ada Obi", 1, [IKEJA[0], IKEJA[1]]);
    await db.query(`INSERT INTO worker_skills (user_id, category, rate_kobo, lat, lng, vetted_until) VALUES ($1,'electrician',300000,$2,$3, now() + interval '1 year')`, [tunde, IKEJA[0], IKEJA[1]]);
    await db.query(`INSERT INTO worker_skills (user_id, category, rate_kobo, lat, lng) VALUES ($1,'cleaner',150000,$2,$3)`, [ada, IKEJA[0], IKEJA[1]]);

    // Electricians: 3 jobs this week, 1 last week. Cleaners: 1 this week. A data analyst job in Abuja pays most.
    const e1 = await job(dangote, "electrician", 4000, { headcount: 4 });
    await job(dangote, "electrician", 3500);
    await job(kemi, "electrician", 3000);
    await job(kemi, "electrician", 3000, { daysAgo: 10, status: "completed" });
    const c1 = await job(kemi, "cleaner", 1500, { status: "filled" });
    await job(kemi, "data-analyst", 9000, { at: WUSE, state: "FCT Abuja", city: "Wuse" });
    await job(kemi, "plumber", 5000, { status: "draft" }); // drafts never count

    await paidShifts(e1, dangote, tunde, 4000, [240, 240, 180]);
    await paidShifts(c1, kemi, ada, 1500, [240], "system:auto");

    const r = (await get("/v1/insights")).body;
    expect(r.trending[0]).toMatchObject({ category: "electrician", jobs: 3, prevJobs: 1, changePct: 200 });
    expect(r.trending.map((t: any) => t.category)).not.toContain("plumber");
    // 6 electrician places open (4 + 1 + 1 live) for 1 available electrician; cleaners are filled so don't show.
    expect(r.demanding[0]).toMatchObject({ category: "electrician", openings: 6, workers: 1, perWorker: 6 });
    expect(r.demanding.find((d: any) => d.category === "data-analyst")).toMatchObject({ openings: 1, workers: 0 });
    expect(r.demanding.map((d: any) => d.category)).not.toContain("cleaner");
    expect(r.highestPaying[0]).toMatchObject({ category: "data-analyst", avgRateKobo: 900000 });
    expect(r.topHirers[0]).toMatchObject({ name: "Lekki Builders Ltd", type: "business", workersWanted: 5 });
    expect(r.topHirers.find((h: any) => h.type === "individual").name).toBe("Kemi L.");
    expect(r.employeeOfWeek).toMatchObject({ name: "Tunde B.", categoryName: "Electrician", hours: 11, shifts: 3, vetted: true });
    expect(r.employerOfWeek).toMatchObject({ name: "Lekki Builders Ltd", type: "business", hours: 11, workers: 1, avgRateKobo: 400000, approvedPromptlyPct: 100 });
    expect(JSON.stringify(r)).not.toMatch(/Bello|Lawal|Aliko|\+234/);

    // Scoped to one state.
    const abuja = (await get(`/v1/insights?state=${encodeURIComponent("FCT Abuja")}`)).body;
    expect(abuja.trending.map((t: any) => t.category)).toEqual(["data-analyst"]);
    expect(abuja.employeeOfWeek).toBeNull();
  });

  it("skips anyone with a disputed shift this week from the awards", async () => {
    const tunde = (await db.one(`SELECT id FROM users WHERE phone='+2348031110103'`)).id;
    const owner = (await db.one(`SELECT id FROM users WHERE phone='+2348031110102'`)).id;
    const j = await job(owner, "electrician", 4000);
    await paidShifts(j, owner, tunde, 4000, [60], `hirer:${owner}`, "disputed");
    const r = (await get("/v1/insights")).body;
    expect(r.employeeOfWeek.name).toBe("Ada O.");
    expect(r.employerOfWeek.name).toBe("Kemi L.");
  });
});
