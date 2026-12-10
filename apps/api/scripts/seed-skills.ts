/**
 * Dev only: mock data to try the two skills flows end to end: getting VETTED in a trade, and LEARNING a skill
 * from a training provider. The step-by-step walkthrough is docs/17-skills-flows-test-record.md.
 *
 *   npm run seed:skills -w apps/api            (API must be running on :4000 in dev)
 *
 * Accounts (sign in with the phone; the dev OTP is filled in for you):
 *   0809 300 0001  Adaeze Okonkwo   owns "Lagos Trade Skills Hub (test)", Yaba: courses + assessment centre
 *   0809 300 0002  Musa Ibrahim     assessor at the Hub (plumber, painter, tiler, mechanic)
 *   0809 300 0003  Fatima Sani      owns "Abuja Digital Academy (test)": online courses only
 *   0809 300 0010  Chinedu Eze      candidate, fresh: plumber, painter, data analyst; ₦60,000 in the wallet
 *   0809 300 0011  Grace Adebayo    learner, fresh; ₦150,000 in the wallet
 *   0809 300 0012  Yusuf Bello      candidate mid-way: mechanic practical booked; painter checked in, waiting for a result
 *   0809 300 0013  Bola Ogun        learner enrolled in the Hub's painting course, waiting to be marked complete
 *   0800 000 0000  Hourpay Admin    approves the businesses
 *
 * Running it again keeps what's there and only adds what's missing.
 */
const API = process.env.API_URL ?? "http://localhost:4000";
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");

type S = { token: string; device: string; id: string; name: string; phone: string };
async function call(s: S | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { "content-type": "application/json", ...(s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function ok(s: S | null, method: string, path: string, body?: unknown, headers?: Record<string, string>) {
  const r = await call(s, method, path, body, headers);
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
  const b = await ok(null, "POST", "/v1/auth/otp/verify", { phone, code: r1.body.devCode }, { "x-device-id": device });
  const s: S = { token: b.accessToken, device, id: b.userId, name, phone };
  const me = (await call(s, "GET", "/v1/me")).body;
  if ((me?.kycLevel ?? 0) < 1) await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  if (!me?.name) await call(s, "PUT", "/v1/me", { name });
  await face(s, "onboarding");
  return s;
}
/** Tops the wallet up to at least this much (dev funding). */
async function wallet(s: S, atLeastKobo: number) {
  const w = await ok(s, "GET", "/v1/wallet");
  if (w.availableKobo < atLeastKobo) await ok(s, "POST", "/v1/wallet/dev-fund", { amountKobo: atLeastKobo - w.availableKobo });
}
async function skill(s: S, category: string, rateKobo: number) {
  await ok(s, "PUT", `/v1/me/skills/${category}`, { rateKobo, lat: 6.5059, lng: 3.3779 }); // Yaba
}
const log = (m: string) => console.log(`  ${m}`);
const idem = () => `seed-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

// Question banks with known answers, so the online test works without AI (dev) and Yusuf's can be passed here.
// answer = index of the right option.
const BANK: Record<string, { q: string; o: string[]; a: number }[]> = {
  mechanic: [
    { q: "A car's temperature gauge climbs into the red in traffic but is normal on the highway. What do you check first?", o: ["The radiator cooling fan", "The brake pads", "The alternator belt tension only", "The fuel filter"], a: 0 },
    { q: "Before removing a radiator cap you should:", o: ["Let the engine cool down first", "Rev the engine", "Remove it while the engine is hot to release pressure", "Add cold water to the hot engine"], a: 0 },
    { q: "Blue smoke from the exhaust usually means the engine is:", o: ["Burning oil", "Running too lean", "Low on coolant", "Out of brake fluid"], a: 0 },
    { q: "Which tool is used to tighten wheel nuts to the maker's specification?", o: ["A torque wrench", "A pipe wrench", "A hammer", "A wire brush"], a: 0 },
    { q: "A spongy brake pedal most often points to:", o: ["Air in the brake lines", "A flat battery", "Worn wiper blades", "A loose fan belt"], a: 0 },
    { q: "When jump-starting, the last connection should be made to:", o: ["Bare metal on the dead car, away from the battery", "The dead battery's positive terminal", "The good battery's negative terminal", "The radiator"], a: 0 },
  ],
  "graphic-designer": [
    { q: "Which file type keeps a logo sharp at any size?", o: ["SVG (vector)", "JPEG", "GIF", "BMP"], a: 0 },
    { q: "For a flyer that will be printed, set the colour mode to:", o: ["CMYK", "RGB", "Greyscale only", "Indexed colour"], a: 0 },
    { q: "Bleed on a print file is:", o: ["Extra artwork past the trim edge so no white edges show", "A colour that runs into another", "Ink smudging at the printer", "Text set too close to the edge"], a: 0 },
    { q: "Good contrast between text and background mainly helps:", o: ["Readability", "File size", "Print speed", "Colour accuracy"], a: 0 },
    { q: "A typical print resolution for a flyer is:", o: ["300 dpi", "72 dpi", "30 dpi", "1200 dpi for every job"], a: 0 },
    { q: "Using a client's photo you found online without permission:", o: ["May break copyright: ask for licensed images", "Is fine if you credit the site", "Is fine for small businesses", "Is fine if you resize it"], a: 0 },
  ],
  accountant: [
    { q: "In double entry, every transaction:", o: ["Has equal debits and credits", "Is recorded once", "Only affects the bank account", "Is recorded at year end"], a: 0 },
    { q: "Nigeria's standard VAT rate (2020 Finance Act) is:", o: ["7.5%", "5%", "10%", "15%"], a: 0 },
    { q: "A bank reconciliation compares:", o: ["The cash book with the bank statement", "Sales with purchases", "Assets with liabilities", "Budget with actual"], a: 0 },
    { q: "Which is a current asset?", o: ["Trade receivables (debtors)", "Land", "A long-term bank loan", "Share capital"], a: 0 },
    { q: "Depreciation spreads the cost of:", o: ["A fixed asset over its useful life", "Salaries over the year", "Stock over a month", "Tax over five years"], a: 0 },
    { q: "PAYE is tax deducted from:", o: ["Employees' salaries", "Company profits", "Imported goods", "Property sales"], a: 0 },
  ],
};

async function main() {
  console.log(`Seeding skills mock data against ${API}`);
  const admin = await signIn("08000000000", "Hourpay Admin");
  const adaeze = await signIn("08093000001", "Adaeze Okonkwo");
  const musa = await signIn("08093000002", "Musa Ibrahim");
  const fatima = await signIn("08093000003", "Fatima Sani");
  const chinedu = await signIn("08093000010", "Chinedu Eze");
  const grace = await signIn("08093000011", "Grace Adebayo");
  const yusuf = await signIn("08093000012", "Yusuf Bello");
  const bola = await signIn("08093000013", "Bola Ogun");

  // ---- Question banks (admin)
  const cats = (await ok(admin, "GET", "/v1/admin/categories")).categories as { slug: string; questions: number }[];
  for (const [cat, qs] of Object.entries(BANK)) {
    const have = cats.find((c) => c.slug === cat)?.questions ?? 0;
    if (have >= qs.length) { log(`Question bank ${cat}: ${have} already`); continue; }
    for (const x of qs) await ok(admin, "POST", "/v1/admin/questions", { category: cat, question: x.q, options: x.o, answerIndex: x.a });
    log(`Question bank ${cat}: +${qs.length}`);
  }

  // ---- Businesses
  async function business(owner: S, body: any) {
    const mine = await ok(owner, "GET", "/v1/businesses/mine");
    const list = (Array.isArray(mine) ? mine : mine.businesses ?? []) as any[];
    let b = list.find((x) => x.name === body.name);
    if (!b) {
      await face(owner, "register_business");
      b = await ok(owner, "POST", "/v1/businesses", body);
      log(`Registered ${body.name}`);
    }
    if (b.status !== "approved") { await ok(admin, "POST", `/v1/admin/businesses/${b.id}/review`, { decision: "approve", note: "Seed: CAC checked (test)" }); log(`Approved ${body.name}`); }
    const again = await ok(owner, "GET", "/v1/businesses/mine");
    return ((Array.isArray(again) ? again : again.businesses) as any[]).find((x) => x.id === b.id);
  }
  const hub = await business(adaeze, {
    name: "Lagos Trade Skills Hub (test)", cacNumber: "RC 7000001", state: "Lagos", city: "Yaba", address: "14 Herbert Macaulay Way",
    about: "Hands-on trade training and practical assessments in a fully equipped workshop. Plumbing, painting, tiling and auto repair.",
    offersTraining: true, offersAssessment: true, assessmentCategories: ["plumber", "painter", "tiler", "mechanic"],
  });
  const academy = await business(fatima, {
    name: "Abuja Digital Academy (test)", cacNumber: "RC 7000002", state: "FCT Abuja", city: "Wuse", address: "Plot 5, Aminu Kano Crescent, Wuse 2",
    about: "Live online classes in design and data, taught by working professionals. Every course ends with a real project.",
    offersTraining: true, offersAssessment: false,
  });

  // ---- Assessor at the Hub
  const assessors = await ok(adaeze, "GET", `/v1/businesses/${hub.id}/assessors`);
  const list = (Array.isArray(assessors) ? assessors : assessors.assessors ?? []) as any[];
  if (!list.some((a) => a.userId === musa.id || a.id === musa.id || a.name === musa.name)) {
    await ok(adaeze, "POST", `/v1/businesses/${hub.id}/assessors`, { phone: musa.phone, categories: ["plumber", "painter", "tiler", "mechanic"] });
    log("Added Musa Ibrahim as an assessor at the Hub");
  }

  // ---- Courses
  async function course(owner: S, biz: any, p: any) {
    const existing = (await ok(owner, "GET", "/v1/training")) as any[];
    const found = existing.find((x) => x.title === p.title && x.businessId === biz.id);
    if (found) return found;
    const r = await ok(owner, "POST", `/v1/businesses/${biz.id}/programs`, p);
    log(`Course: ${p.title}`);
    return r;
  }
  await course(adaeze, hub, { category: "plumber", title: "Plumbing basics: pipes, fittings and leaks", description: "Four weeks in our Yaba workshop: cutting and joining PVC and PPR pipe, fitting taps and WCs, finding and fixing leaks, and reading a simple plumbing plan. Tools provided.", mode: "in_person", durationWeeks: 4, priceKobo: 45_000_00, seats: 12 });
  const painting = await course(adaeze, hub, { category: "painter", title: "Interior painting and finishing", description: "Three weeks of surface preparation, filling and sanding, emulsion and gloss application, clean edges without tape, and pricing a room for a customer.", mode: "in_person", durationWeeks: 3, priceKobo: 30_000_00, seats: 15 });
  await course(adaeze, hub, { category: "mechanic", title: "Auto mechanic: engine diagnostics", description: "Eight weeks, hybrid: evening theory online and Saturday workshop sessions. Cooling systems, brakes, OBD scanners and the faults Lagos drivers bring in most.", mode: "hybrid", durationWeeks: 8, priceKobo: 60_000_00, seats: 10 });
  await course(fatima, academy, { category: "ui-designer", title: "UI design with Figma", description: "Six weeks of live online classes: layout, type, colour, components and prototyping in Figma. You finish with a two-screen app design for your portfolio.", mode: "online", durationWeeks: 6, priceKobo: 40_000_00, seats: 30 });
  await course(fatima, academy, { category: "data-analyst", title: "Data analysis with Excel and SQL", description: "Six weeks online: cleaning data in Excel, pivot tables, charts, and SQL queries on a real sales dataset. Ends with a short dashboard project.", mode: "online", durationWeeks: 6, priceKobo: 35_000_00, seats: 40 });
  await course(fatima, academy, { category: "graphic-designer", title: "Graphic design for small businesses", description: "Four weeks online: logos, flyers and social media posts that print and post well. Colour modes, bleed, file types and working with clients.", mode: "online", durationWeeks: 4, priceKobo: 25_000_00, seats: 40 });

  // ---- Candidates and learners
  await skill(chinedu, "plumber", 3000_00);
  await skill(chinedu, "painter", 2500_00);
  await skill(chinedu, "data-analyst", 4000_00);
  await wallet(chinedu, 60_000_00);
  log("Chinedu Eze: plumber, painter, data analyst; wallet topped up");
  await wallet(grace, 150_000_00);
  log("Grace Adebayo: wallet topped up");

  // Yusuf: mechanic online test passed and practical booked at the Hub; painter checked in, waiting for Musa's result.
  await skill(yusuf, "mechanic", 3500_00);
  await skill(yusuf, "painter", 2500_00);
  await wallet(yusuf, 30_000_00);
  const mineA = (await ok(yusuf, "GET", "/v1/assessments")) as any[];
  const openA = (cat: string) => mineA.find((a) => a.category === cat && !["passed", "failed", "online_failed", "cancelled", "refunded", "voided"].includes(a.status));
  async function pay(s: S, cat: string) {
    await face(s, "payment");
    return ok(s, "POST", "/v1/assessments", { category: cat }, { "idempotency-key": idem() });
  }
  const tomorrow10 = (() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); return d.toISOString(); })();
  let mech = openA("mechanic");
  if (!mech) {
    mech = await pay(yusuf, "mechanic");
    log(`Yusuf paid for the mechanic assessment (${mech.mode})`);
  }
  if (mech.status === "paid" && mech.mode !== "physical") {
    await face(yusuf, "assessment_start");
    const t = await ok(yusuf, "POST", `/v1/assessments/${mech.id}/online/start`);
    const answers: Record<string, number> = {};
    for (const q of t.questions) {
      const known = BANK.mechanic.find((x) => x.q === q.question);
      answers[q.id] = known ? Math.max(0, q.options.indexOf(known.o[known.a])) : 0;
    }
    const r = await ok(yusuf, "POST", `/v1/assessments/${mech.id}/online/submit`, { answers });
    log(`Yusuf's mechanic online test: ${r.score}% (${r.passed ? "passed" : "failed: AI wrote questions this seed doesn't know"})`);
    mech = (await ok(yusuf, "GET", "/v1/assessments") as any[]).find((a) => a.id === mech.id);
  }
  if (["online_passed", "paid"].includes(mech.status) && mech.mode !== "online") {
    const r = await call(yusuf, "POST", `/v1/assessments/${mech.id}/book`, { centreId: hub.id, slotAt: tomorrow10 });
    log(r.status < 300 ? "Yusuf booked his mechanic practical at the Hub, tomorrow 10:00" : `Mechanic booking skipped: ${r.body?.title}`);
  }
  let paint = openA("painter");
  if (!paint) { paint = await pay(yusuf, "painter"); log("Yusuf paid for the painter assessment (practical)"); }
  if (paint.status === "paid") {
    await ok(yusuf, "POST", `/v1/assessments/${paint.id}/book`, { centreId: hub.id, slotAt: new Date(Date.now() + 40 * 60_000).toISOString() });
    paint.status = "booked";
    log("Yusuf booked his painter practical at the Hub, in 40 minutes");
  }
  if (paint.status === "booked") {
    await face(yusuf, "assessment_checkin");
    const c = await ok(yusuf, "POST", `/v1/assessments/${paint.id}/checkin`);
    await face(musa, "assessment_checkin");
    const r = await call(musa, "POST", "/v1/centre/checkin", { code: c.code });
    if (r.status < 300) {
      await face(yusuf, "assessment_finish");
      await ok(yusuf, "POST", `/v1/assessments/${paint.id}/finish`);
      log("Yusuf checked in with Musa and finished his painting practical: waiting for Musa's result");
    } else log(`Painter check-in skipped: ${r.body?.title}`);
  }

  // Bola: enrolled in the Hub's painting course, for Adaeze to mark complete.
  const enr = (await ok(bola, "GET", "/v1/enrollments")) as any[];
  if (!enr.some((e) => e.programTitle === painting.title && ["enrolled", "completed"].includes(e.status))) {
    await wallet(bola, 30_000_00);
    await face(bola, "payment");
    await ok(bola, "POST", `/v1/training/${painting.id}/enroll`);
    log("Bola Ogun enrolled in Interior painting and finishing");
  }

  console.log("\nDone. Walkthrough: docs/17-skills-flows-test-record.md");
}

main().catch((e) => { console.error(e); process.exit(1); });
