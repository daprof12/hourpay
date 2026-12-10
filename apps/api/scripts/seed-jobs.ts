/**
 * Dev only: fill Find Work with funded jobs so the whole flow can be tested
 * (offer → accept → clock-in → pay → review).
 *
 *   npm run seed:jobs -w apps/api                 (API must be running on :4000)
 *   API_URL=http://localhost:4000 npm run seed:jobs -w apps/api
 *
 * Four test hirers (phones 0809 100 000x) post jobs around Lekki, Victoria Island and Ikoyi (inside the default
 * 10 km "near me"), a few in Ikeja and Yaba, and some in Abuja (to try the state/city filter). The mix covers
 * many trades, a custom request, a home/family role, a vetted-only job, multi-day and multi-worker jobs.
 * Running it again only adds jobs whose title isn't already live and upcoming for that hirer.
 */
const API = process.env.API_URL ?? "http://localhost:4000";
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");

type S = { token: string; device: string; id: string; name: string };
async function call(s: S | null, method: string, path: string, body?: unknown) {
  const res = await fetch(API + path, {
    method,
    headers: { "content-type": "application/json", ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function hirer(phone: string, name: string): Promise<S> {
  const device = `seed-${phone}`;
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  if (!r1.body?.devCode) throw new Error(`No dev OTP for ${phone}: is the API running in dev mode at ${API}?`);
  const res = await fetch(API + "/v1/auth/otp/verify", {
    method: "POST", headers: { "content-type": "application/json", "x-device-id": device }, body: JSON.stringify({ phone, code: r1.body.devCode }),
  });
  const b = await res.json();
  const s = { token: b.accessToken, device, id: b.userId, name };
  const me = (await call(s, "GET", "/v1/me")).body;
  if ((me?.kycLevel ?? 0) < 1) await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  if (!me?.name) await call(s, "PUT", "/v1/me", { name });
  // A fresh face check covers onboarding and posting jobs.
  for (const action of ["onboarding", "post_physical_job"]) {
    const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
    if (sess.body?.checkId) await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  }
  return s;
}

const at = (days: number, hour: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
// Pins (lat, lng) and the state/city they belong to.
const P = {
  lekki1: { lat: 6.4474, lng: 3.4723, state: "Lagos", city: "Lekki" },
  lekki2: { lat: 6.4410, lng: 3.5050, state: "Lagos", city: "Lekki" },
  oniru: { lat: 6.4353, lng: 3.4447, state: "Lagos", city: "Victoria Island" },
  vi: { lat: 6.4281, lng: 3.4219, state: "Lagos", city: "Victoria Island" },
  ikoyi: { lat: 6.4549, lng: 3.4366, state: "Lagos", city: "Ikoyi" },
  ikeja: { lat: 6.6018, lng: 3.3515, state: "Lagos", city: "Ikeja" },
  yaba: { lat: 6.5095, lng: 3.3711, state: "Lagos", city: "Yaba" },
  wuse: { lat: 9.0765, lng: 7.4813, state: "FCT Abuja", city: "Wuse" },
  garki: { lat: 9.0333, lng: 7.4833, state: "FCT Abuja", city: "Garki" },
} as const;

interface Seed {
  by: number; category: string; customSkill?: string; title: string; description: string; at: keyof typeof P; area: string; address: string;
  rate: number; hours: number; days?: number; headcount?: number; start: [number, number]; vettedOnly?: boolean; daily?: boolean;
}
const JOBS: Seed[] = [
  { by: 0, category: "electrician", title: "Fix tripping breaker and add 4 sockets", at: "lekki1", area: "Lekki Phase 1", address: "14 Admiralty Way, Lekki Phase 1",
    description: "The main breaker trips whenever the kettle and AC run together. Find the fault, then add four double sockets in the living room. Bring your own tester.", rate: 3500, hours: 5, start: [1, 9] },
  { by: 1, category: "cleaner", title: "Deep clean 3-bedroom flat after renovation", at: "lekki2", area: "Chevron, Lekki", address: "Block C, Flat 4, Chevron Drive",
    description: "Post-renovation clean: dust, paint spots on tiles, windows, kitchen and two bathrooms. Cleaning materials provided.", rate: 1800, hours: 6, headcount: 2, start: [1, 8] },
  { by: 2, category: "plumber", title: "Replace kitchen sink and fix leaking WC", at: "ikoyi", area: "Ikoyi", address: "7 Bourdillon Road, Ikoyi",
    description: "Swap an old kitchen sink for a new one (already bought) and fix a WC cistern that keeps running.", rate: 4000, hours: 4, start: [2, 10] },
  { by: 3, category: "chef", title: "Cook for a 40-guest birthday party", at: "oniru", area: "Oniru", address: "22 Oniru Estate Road",
    description: "Jollof rice, fried rice, peppered chicken, small chops and salad for 40 guests. Kitchen and gas available. Arrive early to prep.", rate: 3000, hours: 8, start: [3, 7] },
  { by: 3, category: "event-staff", title: "Waiters for an evening party", at: "oniru", area: "Oniru", address: "22 Oniru Estate Road",
    description: "Serve drinks and food, clear tables. Black trousers and white shirt. Dinner provided.", rate: 1500, hours: 6, headcount: 4, start: [3, 16] },
  { by: 0, category: "nanny", title: "After-school nanny for two children", at: "lekki1", area: "Lekki Phase 1", address: "3 Fola Osibo Street, Lekki Phase 1",
    description: "Pick up two children (6 and 9) from school, help with homework and give them dinner. Weekdays for a week.", rate: 1500, hours: 5, days: 5, start: [1, 13], daily: true },
  { by: 1, category: "solar-installer", title: "Install 5 kVA inverter and 8 panels", at: "lekki2", area: "Lekki Phase 2", address: "18 Orchid Road, Lekki",
    description: "All equipment is on site: 5 kVA hybrid inverter, 4 batteries, 8 panels. Mount the panels on the roof, wire and commission.", rate: 5000, hours: 8, days: 2, headcount: 2, start: [4, 8], vettedOnly: true },
  { by: 2, category: "custom", customSkill: "Sewing machine repair engineer", title: "Service two industrial sewing machines", at: "vi", area: "Victoria Island", address: "Plot 9, Adeola Odeku Street",
    description: "Two Juki industrial machines in a fashion studio: one skips stitches, one has a noisy motor. Service both and replace parts if needed.", rate: 25000, hours: 3, start: [2, 11] },
  { by: 2, category: "custom", customSkill: "Aquarium technician", title: "Clean and restock a 300-litre aquarium", at: "ikoyi", area: "Ikoyi", address: "11 Glover Road, Ikoyi",
    description: "Drain and clean a 300 L freshwater tank, service the filter and pump, and check the water. Fish and supplies are on site.", rate: 6000, hours: 3, start: [5, 10] },
  { by: 0, category: "driver", title: "Driver for airport runs this weekend", at: "lekki1", area: "Lekki Phase 1", address: "14 Admiralty Way, Lekki Phase 1",
    description: "Drive our car to MMA airport and back twice (Saturday and Sunday). Valid licence required.", rate: 2000, hours: 6, days: 2, start: [6, 6] },
  { by: 1, category: "painter", title: "Paint living room and two bedrooms", at: "lekki1", area: "Lekki Phase 1", address: "5 Ladi Lak Street, Lekki Phase 1",
    description: "Emulsion paint for walls and ceiling in three rooms. Paint is bought; bring rollers and ladder.", rate: 2500, hours: 7, days: 3, start: [2, 8] },
  { by: 3, category: "home-tutor", title: "Maths and English lessons for JSS2 student", at: "vi", area: "Victoria Island", address: "4 Akin Adesola Street",
    description: "Two-hour lessons after school to prepare for exams. Patient tutor with JSS experience.", rate: 3000, hours: 2, days: 4, start: [1, 16], daily: true },
  { by: 2, category: "social-media", title: "Run our Instagram for a product launch", at: "ikoyi", area: "Ikoyi", address: "Falomo Shopping Centre, Ikoyi",
    description: "Plan and post 2 reels and 6 stories for a cosmetics launch, and reply to comments on the day.", rate: 4500, hours: 6, start: [3, 10] },
  // Further away: shows up only with a bigger distance, or by choosing these cities.
  { by: 0, category: "mechanic", title: "Diagnose a Toyota Corolla that won't start", at: "ikeja", area: "Allen Avenue, Ikeja", address: "12 Allen Avenue, Ikeja",
    description: "Car cranks but won't start since yesterday. Diagnose and fix if parts are easy to get.", rate: 3000, hours: 4, start: [1, 9] },
  { by: 1, category: "carpenter", title: "Build fitted wardrobe in master bedroom", at: "yaba", area: "Yaba", address: "21 Herbert Macaulay Way, Yaba",
    description: "Build a 2.4 m fitted wardrobe with sliding doors. Materials budget agreed separately.", rate: 3500, hours: 8, days: 3, start: [5, 8] },
  { by: 3, category: "security-guard", title: "Night guard for a shop for one week", at: "wuse", area: "Wuse 2", address: "Plot 20, Aminu Kano Crescent, Wuse 2",
    description: "Watch the shop from 8 pm to 6 am. Torch and chair provided.", rate: 1500, hours: 10, days: 7, start: [1, 20], daily: true },
  { by: 2, category: "data-analyst", title: "Build a sales dashboard in Excel", at: "garki", area: "Garki", address: "Area 11, Garki",
    description: "Turn a year of sales sheets into a clean Excel dashboard with monthly trends and top products.", rate: 5000, hours: 6, days: 2, start: [2, 9] },
];

const HIRERS = [
  ["08091000001", "Chiamaka Obi"],
  ["08091000002", "Olumide Adeyemi"],
  ["08091000003", "Hauwa Bello"],
  ["08091000004", "Emeka Nwosu"],
] as const;

async function main() {
  const hirers = [];
  for (const [phone, name] of HIRERS) hirers.push(await hirer(phone, name));
  let posted = 0, skipped = 0;
  for (const h of hirers) {
    const mine: { title: string; status: string; startsAt: string }[] = (await call(h, "GET", "/v1/jobs/mine")).body ?? [];
    // A live job whose start has passed no longer shows as open, so post a fresh one with new dates.
    const todo = JOBS.filter((j) => hirers[j.by] === h && !mine.some((m) => m.title === j.title && ["live", "draft"].includes(m.status) && new Date(m.startsAt).getTime() > Date.now()));
    skipped += JOBS.filter((j) => hirers[j.by] === h).length - todo.length;
    if (!todo.length) continue;
    const need = todo.reduce((t, j) => t + Math.round(j.rate * 100 * j.hours * (j.days ?? 1) * (j.headcount ?? 1) * 1.1), 0);
    await call(h, "POST", "/v1/wallet/dev-fund", { amountKobo: Math.min(need + 100_000_00, 10_000_000_00) });
    for (const j of todo) {
      const p = P[j.at];
      const r = await call(h, "POST", "/v1/jobs", {
        category: j.category, customSkill: j.customSkill, title: j.title, description: j.description,
        lat: p.lat, lng: p.lng, state: p.state, city: p.city, area: j.area, address: j.address,
        rateKobo: j.rate * 100, hoursPerDay: j.hours, days: j.days ?? 1, headcount: j.headcount ?? 1,
        paymentRule: j.daily ? "daily" : "auto", startsAt: at(...j.start), vettedOnly: !!j.vettedOnly,
      });
      if (r.status !== 200) { console.error(`✗ ${j.title}: ${r.status} ${r.body?.title ?? JSON.stringify(r.body)}`); continue; }
      const f = await call(h, "POST", `/v1/jobs/${r.body.id}/fund`);
      if (f.body?.status !== "live") { console.error(`✗ fund ${j.title}: ${f.body?.title ?? f.status}`); continue; }
      posted++;
      console.log(`✓ ${h.name.padEnd(16)} ${r.body.categoryName.padEnd(32)} ₦${j.rate.toLocaleString()}/h  ${j.area}`);
    }
  }
  console.log(`\n${posted} job(s) posted and funded, ${skipped} already live.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
