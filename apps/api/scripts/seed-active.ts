/**
 * Dev only: active bookings in every visit/shift state, so Work (Find Work mode), Visits (Hire mode), the shift
 * screen and the Door Handshake can be tried end to end.
 *
 *   npm run seed:active -w apps/api            (API must be running on :4000 in dev)
 *
 * Kunle Ajayi (0803 333 8685) is on both sides:
 *  - as a WORKER for the test hirers (0809 100 000x): upcoming, about to start, a home clean (Door Handshake),
 *    on shift for 2 h, waiting for approval (fixed price), disputed, and a 3-day job with day 1 paid;
 *  - as a HIRER of two test workers (0809 200 000x): worker on shift, waiting for your approval, late (report a
 *    no-show), and upcoming (cancel).
 * Running it again skips bookings whose title is already active. A late shift closes itself as a no-show 3 h after
 * its start, so run it again to get a fresh one.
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
async function ok(s: S | null, method: string, path: string, body?: unknown) {
  const r = await call(s, method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${r.body?.title ?? JSON.stringify(r.body)}`);
  return r.body;
}
async function face(s: S, action: string) {
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
  if (sess.body?.checkId) await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
}
async function signIn(phone: string, name: string): Promise<S> {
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
  s.name = me?.name ?? name;
  await face(s, "onboarding");
  return s;
}

const P = {
  lekki1: { lat: 6.4474, lng: 3.4723, state: "Lagos", city: "Lekki", area: "Lekki Phase 1" },
  lekki2: { lat: 6.4410, lng: 3.5050, state: "Lagos", city: "Lekki", area: "Chevron, Lekki" },
  oniru: { lat: 6.4353, lng: 3.4447, state: "Lagos", city: "Victoria Island", area: "Oniru" },
  ikoyi: { lat: 6.4549, lng: 3.4366, state: "Lagos", city: "Ikoyi", area: "Ikoyi" },
} as const;
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const tomorrowAt = (h: number) => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(h, 0, 0, 0); return d.toISOString(); };

/** What happens after the booking is made. */
type Stage =
  | { kind: "upcoming" }                                   // scheduled, nothing else
  | { kind: "late"; minutes: number }                      // start moved back; nobody arrived
  | { kind: "on_shift"; minutes: number }                  // clocked in, start moved back
  | { kind: "awaiting"; worked: number }                   // clocked out, waiting for the hirer
  | { kind: "disputed"; worked: number }                   // hirer disputed the hours
  | { kind: "day1_paid"; worked: number };                 // day 1 approved, the rest upcoming

interface Booking {
  hirer: S; worker: S; title: string; category: string; description: string; at: keyof typeof P; address: string;
  rateKobo: number; hours: number; days?: number; payType?: "hourly" | "fixed"; startsAt: string; stage: Stage; note: string;
  paymentMethod?: "wallet" | "cash" | "transfer";
}

async function book(b: Booking) {
  const p = P[b.at];
  const here = { lat: p.lat, lng: p.lng };
  const active: any[] = (await call(b.worker, "GET", "/v1/engagements")).body ?? [];
  const existing = active.find((e) => e.title === b.title && e.status !== "completed" && e.status !== "cancelled");
  if (existing) {
    // A run that stopped at the door: let the hirer in and carry on. Anything else is left as it is.
    const first = existing.shifts[0];
    if (first.status === "arrived" && first.handshakeId) {
      await letIn(b, first.handshakeId);
      await afterClockIn(b, first.id, here);
      console.log(`✓ ${b.note.padEnd(34)} ${b.title} (finished)`);
    } else console.log(`· already there                     ${b.title}`);
    return;
  }
  await face(b.hirer, "post_physical_job");
  const job = await ok(b.hirer, "POST", "/v1/jobs", {
    category: b.category, title: b.title, description: b.description, payType: b.payType ?? "hourly",
    lat: p.lat, lng: p.lng, state: p.state, city: p.city, area: p.area, address: b.address,
    rateKobo: b.rateKobo, hoursPerDay: b.hours, days: b.days ?? 1, headcount: 1, paymentRule: "auto", startsAt: b.startsAt,
    paymentMethod: b.paymentMethod ?? "wallet",
  });
  if (b.paymentMethod && b.paymentMethod !== "wallet") await ok(b.worker, "PUT", "/v1/me/payment-prefs", { acceptsCash: true });
  await ok(b.hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: Math.max(job.cost.totalKobo + 10_000_00, 50_000_00) });
  await ok(b.hirer, "POST", `/v1/jobs/${job.id}/fund`);

  await face(b.worker, "send_offer");
  const offer = await ok(b.worker, "POST", `/v1/jobs/${job.id}/offers`, {});
  await face(b.hirer, "confirm_engagement");
  const { engagementId } = await ok(b.hirer, "POST", `/v1/offers/${offer.id}/respond`, { action: "accept" });
  const eng = ((await ok(b.worker, "GET", "/v1/engagements")) as any[]).find((e) => e.id === engagementId);
  const shift = eng.shifts[0].id as string;
  const s = b.stage;
  if (s.kind === "late") await ok(b.hirer, "POST", `/v1/dev/shifts/${shift}/shift-time`, { minutesEarlier: s.minutes });
  if (s.kind !== "upcoming" && s.kind !== "late") {
    // Clock in. The first visit with a hirer (and any home job) goes through the Door Handshake: the hirer lets them in.
    await face(b.worker, "clock_in");
    const r = await ok(b.worker, "POST", `/v1/shifts/${shift}/arrive`, here);
    if (r.status === "arrived") await letIn(b, r.handshake.id);
    await afterClockIn(b, shift, here);
  }
  console.log(`✓ ${b.note.padEnd(34)} ${b.title}`);
}

async function letIn(b: Booking, handshakeId: string) {
  await face(b.hirer, "handshake_hirer");
  await ok(b.hirer, "POST", `/v1/handshakes/${handshakeId}/confirm`);
}

/** After clock-in: on shift for a while, or clocked out and then waiting, disputed or paid. */
async function afterClockIn(b: Booking, shift: string, here: { lat: number; lng: number }) {
  const s = b.stage;
  if (s.kind === "on_shift") await ok(b.worker, "POST", `/v1/dev/shifts/${shift}/shift-time`, { minutesEarlier: s.minutes });
  if (s.kind === "awaiting" || s.kind === "disputed" || s.kind === "day1_paid") {
    await ok(b.worker, "POST", `/v1/shifts/${shift}/clock-out`, { ...here, devWorkedMinutes: s.worked });
  }
  if (s.kind === "disputed") await ok(b.hirer, "POST", `/v1/shifts/${shift}/dispute`, { reason: "The worker left early; I'll check the hours with them." });
  if (s.kind === "day1_paid") {
    await face(b.hirer, "release");
    await ok(b.hirer, "POST", `/v1/shifts/${shift}/approve`);
  }
}

async function main() {
  const kunle = await signIn("08033338685", "Kunle Ajayi");
  const [chiamaka, olumide, hauwa, emeka] = await Promise.all([
    signIn("08091000001", "Chiamaka Obi"), signIn("08091000002", "Olumide Adeyemi"), signIn("08091000003", "Hauwa Bello"), signIn("08091000004", "Emeka Nwosu"),
  ]);
  const ifeanyi = await signIn("08092000001", "Ifeanyi Okoro");
  const blessing = await signIn("08092000002", "Blessing Udo");

  // Workers need the trade on their profile (Kunle keeps any rate he already set).
  const kunleSkills: string[] = ((await ok(kunle, "GET", "/v1/me")).skills ?? []).map((x: any) => x.category);
  for (const [cat, rate] of [["electrician", 3500_00], ["painter", 2500_00], ["plumber", 3000_00], ["cleaner", 1800_00]] as const) {
    if (!kunleSkills.includes(cat)) await ok(kunle, "PUT", `/v1/me/skills/${cat}`, { rateKobo: rate, lat: P.lekki1.lat, lng: P.lekki1.lng });
  }
  await ok(ifeanyi, "PUT", "/v1/me/skills/electrician", { rateKobo: 3500_00, lat: P.ikoyi.lat, lng: P.ikoyi.lng });
  await ok(blessing, "PUT", "/v1/me/skills/painter", { rateKobo: 2500_00, lat: P.lekki1.lat, lng: P.lekki1.lng });

  const bookings: Booking[] = [
    // Kunle as the worker (switch to Find Work → Work).
    { hirer: chiamaka, worker: kunle, note: "Kunle works · starts in 45 min", title: "Change a faulty ceiling fan and 3 switches", category: "electrician", at: "lekki1", address: "14 Admiralty Way, Lekki Phase 1",
      description: "The bedroom ceiling fan hums and won't spin, and three switches spark. Replace the fan (bought) and the switches.", rateKobo: 3500_00, hours: 3, startsAt: inMin(45), stage: { kind: "upcoming" } },
    { hirer: hauwa, worker: kunle, note: "Kunle works · home clean, handshake", title: "Weekly clean of a 2-bedroom flat", category: "cleaner", at: "lekki2", address: "Block C, Flat 4, Chevron Drive",
      description: "Sweep and mop, kitchen and two bathrooms, change bedsheets. Materials are in the store room.", rateKobo: 1800_00, hours: 4, startsAt: inMin(20), stage: { kind: "upcoming" } },
    { hirer: olumide, worker: kunle, note: "Kunle works · on shift 2 h", title: "Touch up paint in the office reception", category: "painter", at: "oniru", address: "22 Oniru Estate Road",
      description: "Fill and touch up scuffs on the reception walls and repaint one feature wall. Paint is on site.", rateKobo: 2500_00, hours: 5, startsAt: inMin(5), stage: { kind: "on_shift", minutes: 120 } },
    { hirer: hauwa, worker: kunle, note: "Kunle works · awaiting approval", title: "Fix a leaking shower mixer", category: "plumber", payType: "fixed", at: "ikoyi", address: "7 Bourdillon Road, Ikoyi",
      description: "The shower mixer drips constantly and the hot side is stiff. Replace the cartridge or the mixer.", rateKobo: 20_000_00, hours: 3, startsAt: inMin(5), stage: { kind: "awaiting", worked: 150 } },
    { hirer: chiamaka, worker: kunle, note: "Kunle works · disputed", title: "Mount two TVs and hide the cables", category: "electrician", at: "lekki1", address: "3 Fola Osibo Street, Lekki Phase 1",
      description: "Wall-mount a 55\" and a 43\" TV, run the cables in trunking, add a socket behind each.", rateKobo: 3500_00, hours: 4, startsAt: inMin(5), stage: { kind: "disputed", worked: 200 } },
    { hirer: emeka, worker: kunle, note: "Kunle works · 3 days, day 1 paid", title: "Paint the boys' quarters", category: "painter", at: "oniru", address: "5 Oniru Close",
      description: "Scrape, prime and paint the boys' quarters inside and out over three days.", rateKobo: 2500_00, hours: 6, days: 3, startsAt: inMin(5), stage: { kind: "day1_paid", worked: 360 } },

    { hirer: olumide, worker: kunle, note: "Kunle works · paid in cash", title: "Fix the burst kitchen sink pipe", category: "plumber", at: "oniru", address: "22 Oniru Estate Road",
      description: "The pipe under the kitchen sink burst. Replace the section and the waste trap, and check for other leaks.", rateKobo: 3000_00, hours: 3, startsAt: inMin(5),
      stage: { kind: "awaiting", worked: 165 }, paymentMethod: "cash" },

    // Kunle as the hirer (switch to Hire → Visits).
    { hirer: kunle, worker: blessing, note: "Kunle hires · transfer, pay the worker", title: "Paint the boys' quarters door and windows", category: "painter", at: "lekki1", address: "14 Admiralty Way, Lekki Phase 1",
      description: "Sand and repaint the door, two window frames and the burglary bars with gloss paint (bought).", rateKobo: 2500_00, hours: 4, startsAt: inMin(5),
      stage: { kind: "awaiting", worked: 240 }, paymentMethod: "transfer" },
    { hirer: kunle, worker: ifeanyi, note: "Kunle hires · worker on shift", title: "Install outdoor security lights", category: "electrician", at: "lekki1", address: "14 Admiralty Way, Lekki Phase 1",
      description: "Fit six LED floodlights with motion sensors around the compound and wire them to one switch.", rateKobo: 3500_00, hours: 5, startsAt: inMin(5), stage: { kind: "on_shift", minutes: 90 } },
    { hirer: kunle, worker: blessing, note: "Kunle hires · approve or dispute", title: "Paint the gate and fence", category: "painter", at: "lekki1", address: "14 Admiralty Way, Lekki Phase 1",
      description: "Sand and repaint the black gate and 30 m of fence with gloss paint (bought).", rateKobo: 2500_00, hours: 6, startsAt: inMin(5), stage: { kind: "awaiting", worked: 330 } },
    { hirer: kunle, worker: blessing, note: "Kunle hires · late, report no-show", title: "Repaint the kitchen", category: "painter", at: "lekki1", address: "14 Admiralty Way, Lekki Phase 1",
      description: "Two coats of washable emulsion on the kitchen walls and ceiling.", rateKobo: 2500_00, hours: 5, startsAt: inMin(5), stage: { kind: "late", minutes: 40 } },
    { hirer: kunle, worker: ifeanyi, note: "Kunle hires · tomorrow, can cancel", title: "Fix the generator changeover switch", category: "electrician", at: "lekki1", address: "14 Admiralty Way, Lekki Phase 1",
      description: "The changeover switch overheats. Replace it with a 63 A one and check the cabling.", rateKobo: 3500_00, hours: 3, startsAt: tomorrowAt(9), stage: { kind: "upcoming" } },
  ];
  let failed = 0;
  for (const b of bookings) {
    try { await book(b); } catch (e) { failed++; console.error(`✗ ${b.title}: ${(e as Error).message}`); }
  }
  try { await openJobWithOffers(kunle, [blessing, ifeanyi]); } catch (e) { failed++; console.error(`✗ open job with offers: ${(e as Error).message}`); }
  console.log(`\nDone${failed ? ` with ${failed} failure(s)` : ""}. Sign in as Kunle (08033338685): Find Work → Work, and Hire → Visits and My jobs.`);
  console.log("Hirers: 0809 100 0001–4. Workers: 0809 200 0001 (Ifeanyi), 0809 200 0002 (Blessing).");
}

/** Kunle hires: a live job for 2 painters with offers waiting, one at the posted rate and one counter. */
async function openJobWithOffers(hirer: S, workers: S[]) {
  const title = "Paint the living and dining room";
  const mine: any[] = await ok(hirer, "GET", "/v1/jobs/mine");
  if (mine.some((j) => j.title === title && j.status === "live" && j.pendingOffers > 0)) { console.log(`· already there                     ${title}`); return; }
  const p = P.lekki1;
  await face(hirer, "post_physical_job");
  const job = await ok(hirer, "POST", "/v1/jobs", {
    category: "painter", title, description: "Two coats of emulsion on the walls and ceiling of the living and dining room. Paint and rollers are bought.",
    lat: p.lat, lng: p.lng, state: p.state, city: p.city, area: p.area, address: "14 Admiralty Way, Lekki Phase 1",
    rateKobo: 2500_00, hoursPerDay: 6, days: 2, headcount: 2, paymentRule: "auto", startsAt: tomorrowAt(9),
  });
  await ok(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: job.cost.totalKobo + 20_000_00 });
  await ok(hirer, "POST", `/v1/jobs/${job.id}/fund`);
  const [a, b] = workers;
  await face(a, "send_offer");
  await ok(a, "POST", `/v1/jobs/${job.id}/offers`, {});
  await face(b, "send_offer");
  await ok(b, "POST", `/v1/jobs/${job.id}/offers`, { rateKobo: 2800_00 });
  console.log(`✓ ${"Kunle hires · 2 offers to answer".padEnd(34)} ${title}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
