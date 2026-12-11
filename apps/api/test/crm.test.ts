import { givePin, TEST_PIN } from "./pin-helper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { outbox } from "../src/modules/messaging.js";
import { crmInbound, render, runCrm, sendToContact } from "../src/modules/crm/core.js";
import { brandGuard, KIT_DESIGNS, KIT_POSTS, seedKit } from "../src/modules/social/kit.js";
import { setCopyGenerator } from "../src/modules/ai.js";

let db: Db;
let app: FastifyInstance;
type Session = { token: string; device: string; id: string };

async function call(s: Session | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device, "x-transaction-pin": TEST_PIN } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  let body: any = null;
  try { body = res.body ? JSON.parse(res.body) : null; } catch { body = res.body; }
  return { status: res.statusCode, body, headers: res.headers };
}
async function login(phone: string, device: string): Promise<Session> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: r2.accessToken, device, id: r2.userId };
  await givePin(db, s.id);
  return s;
}
/** 10:00 Lagos today: inside the SMS/WhatsApp/call window. */
const inHours = (plusDays = 0) => { const d = new Date(); d.setUTCHours(9, 0, 0, 0); d.setUTCDate(d.getUTCDate() + plusDays); return d; };

let admin: Session;

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
  await app.ready();
  admin = await login(config.adminPhones[0], "crm-admin-device");
});
afterAll(async () => {
  setCopyGenerator(null);
  await app.close();
  await db.close();
});

describe("starter content from the social kit", () => {
  it("loads kit templates, cadences, automations and every sample post", async () => {
    const t = (await call(admin, "GET", "/v1/admin/crm/templates")).body;
    expect(t.find((x: any) => x.key === "email_intro_government")).toMatchObject({ channel: "email", source: "kit" });
    expect(t.filter((x: any) => x.channel === "call").length).toBeGreaterThanOrEqual(3);
    expect((await call(admin, "GET", "/v1/admin/crm/sequences")).body.map((s: any) => s.key)).toContain("employer_outreach");
    expect((await call(admin, "GET", "/v1/admin/crm/workflows")).body.find((w: any) => w.key === "enquiry_ack").active).toBe(true);
    const lib = (await call(admin, "GET", "/v1/admin/social/library")).body;
    expect(lib.items.filter((i: any) => i.source === "kit").length).toBeGreaterThanOrEqual(KIT_POSTS.length);
    expect(lib.items.some((i: any) => i.language === "pcm")).toBe(true);
  });

  it("no kit post or template breaks the brand rules", async () => {
    for (const p of KIT_POSTS) expect([p.key, brandGuard(p.short, { social: true })]).toEqual([p.key, []]);
    const t = (await call(admin, "GET", "/v1/admin/crm/templates")).body;
    for (const x of t) expect([x.key, brandGuard(`${x.subject ?? ""} ${x.body}`)]).toEqual([x.key, []]);
    expect(brandGuard("Earn ₦50,000 a week with Hourpay!")).toContain("Sounds like an earnings promise");
    expect(brandGuard("80% of youths are jobless")).toContain("Uses a statistic that isn't in the approved list (docs/19 §2)");
    expect(brandGuard("13% are short of hours (NBS, Q2 2024). The minimum wage is ₦70,000 a month. #EverySkillPays", { social: true })).toEqual([]);
    expect(brandGuard("Better than Fiverr")).toContain("Names a competitor");
  });
});

describe("web enquiry → automation", () => {
  let contactId: string;
  it("rejects bots and missing consent", async () => {
    const base = { name: "Bot", organisation: "Spam Inc", email: "bot@spam.test", interest: "employer", consent: true };
    expect((await call(null, "POST", "/v1/public/partner-enquiry", { ...base, website: "http://spam" })).status).toBe(400);
    expect((await call(null, "POST", "/v1/public/partner-enquiry", { ...base, consent: false })).status).toBe(400);
  });

  it("creates a scored lead, assigns an owner, thanks them and books a call within 2 hours", async () => {
    outbox.length = 0;
    const r = await call(null, "POST", "/v1/public/partner-enquiry", {
      name: "Mrs Adaeze Okafor", organisation: "Lekki Events Ltd", title: "HR Manager", email: "adaeze@lekkievents.test", phone: "08031230001",
      interest: "employer", state: "Lagos", message: "We need ushers most weekends.", consent: true,
    });
    expect(r.body).toEqual({ ok: true });
    const list = (await call(admin, "GET", "/v1/admin/crm/contacts?q=adaeze")).body;
    expect(list).toHaveLength(1);
    contactId = list[0].id;
    expect(list[0]).toMatchObject({ source: "web_form", audience: "employer", ownerId: admin.id, orgName: "Lekki Events Ltd" });
    expect(list[0].score).toBeGreaterThanOrEqual(60); // employer + decision maker + form + email + phone
    const ack = outbox.find((m) => m.channel === "email" && m.to === "adaeze@lekkievents.test");
    expect(ack?.body).toMatch(/Thanks for contacting Hourpay/);
    expect(ack?.body).toMatch(/Dear Adaeze,/); // title stripped from the first name
    const tasks = (await call(admin, "GET", "/v1/admin/crm/tasks?who=all")).body;
    expect(tasks.find((t: any) => t.contactId === contactId && t.kind === "call").subject).toBe("Call the new enquiry");
    // The same person again: merged, never duplicated.
    await call(null, "POST", "/v1/public/partner-enquiry", { name: "Adaeze Okafor", organisation: "Lekki Events Ltd", email: "ADAEZE@lekkievents.test", interest: "employer", consent: true });
    expect((await call(admin, "GET", "/v1/admin/crm/contacts?q=adaeze")).body).toHaveLength(1);
  });

  it("logging a connected call moves them on and keeps the timeline", async () => {
    const task = (await call(admin, "GET", "/v1/admin/crm/tasks?who=all")).body.find((t: any) => t.contactId === contactId && t.kind === "call");
    await call(admin, "PATCH", `/v1/admin/crm/activities/${task.id}`, { status: "done", outcome: "connected", body: "Interested in a pilot for the Dec 20 wedding." });
    const c = (await call(admin, "GET", `/v1/admin/crm/contacts/${contactId}`)).body;
    expect(c.lifecycle).toBe("contacted");
    expect(c.timeline.map((a: any) => a.kind)).toEqual(expect.arrayContaining(["form", "email", "call", "system"]));
    expect(c.canSend).toMatchObject({ email: null, whatsapp: null, sms: "No SMS consent" });
  });

  it("an employer deal moves through the pipeline; won makes them a customer", async () => {
    const d = (await call(admin, "POST", "/v1/admin/crm/deals", { pipeline: "employers", title: "Lekki Events: weekend ushers", contactId, valueKobo: 300_000_00 })).body;
    expect((await call(admin, "GET", `/v1/admin/crm/contacts/${contactId}`)).body.lifecycle).toBe("qualified");
    await call(admin, "PATCH", `/v1/admin/crm/deals/${d.id}`, { stage: "pilot" });
    expect((await call(admin, "GET", "/v1/admin/crm/tasks?who=all")).body.some((t: any) => t.subject?.startsWith("Help them post and fund"))).toBe(true);
    expect((await call(admin, "PATCH", `/v1/admin/crm/deals/${d.id}`, { stage: "lost" })).status).toBe(400); // needs a reason
    await call(admin, "PATCH", `/v1/admin/crm/deals/${d.id}`, { stage: "won" });
    expect((await call(admin, "GET", `/v1/admin/crm/contacts/${contactId}`)).body.lifecycle).toBe("customer");
    const dash = (await call(admin, "GET", "/v1/admin/crm/dashboard")).body;
    expect(dash.won90d).toBe(1);
    expect(dash.pipelines.find((p: any) => p.key === "employers").stages.find((s: any) => s.key === "won").valueKobo).toBe(300_000_00);
  });
});

describe("consent, tracking and opt-outs", () => {
  let id: string;
  it("B2B contacts can be emailed; SMS and WhatsApp need their own yes", async () => {
    const c = (await call(admin, "POST", "/v1/admin/crm/contacts", {
      name: "Dr Bisi Ade", title: "Director of Youth Programmes", email: "bisi@ministry.test", phone: "08031230002", orgName: "Lagos Ministry of Youth", orgType: "government", audience: "government", state: "Lagos",
    })).body;
    id = c.id;
    expect(c.consent.basis).toBe("business_contact");
    const tpl = (await call(admin, "GET", "/v1/admin/crm/templates?channel=sms")).body[0];
    const sms = await call(admin, "POST", `/v1/admin/crm/contacts/${id}/send`, { channel: "sms", templateId: tpl.id });
    expect(sms.status).toBe(409);
    expect(sms.body.title).toBe("No SMS consent");
  });

  it("a merge field that can't be filled stops the send", async () => {
    const c = await db.one(`SELECT * FROM crm_contacts WHERE id=$1`, [id]);
    const r = await sendToContact(db, { ...c, state: null }, { channel: "email", template: { subject: "Pilot in {{state}}", body: "Dear {{name}}" } });
    expect(r).toMatchObject({ status: "skipped", reason: "Missing: state" });
    expect(render({ body: "Hi {{firstName}} at {{orgName}}" }, { firstName: "Bisi" }).missing).toEqual(["orgName"]);
  });

  it("opens and clicks are tracked; unsubscribe is one click and sticks", async () => {
    const gov = (await call(admin, "GET", "/v1/admin/crm/templates?channel=email")).body.find((t: any) => t.key === "email_intro_government");
    const sent = await call(admin, "POST", `/v1/admin/crm/contacts/${id}/send`, { channel: "email", templateId: gov.id });
    expect(sent.body.status).toBe("logged");
    const m = await db.one(`SELECT * FROM crm_messages WHERE id=$1`, [sent.body.messageId]);
    expect(m.subject).toBe("Proposal: verified hourly work for young people in Lagos");
    expect(m.body).not.toMatch(/\{\{|\[/);
    const before = (await call(admin, "GET", `/v1/admin/crm/contacts/${id}`)).body.score;
    expect((await call(null, "GET", `/v1/crm/t/o/${m.token}.gif`)).headers["content-type"]).toBe("image/gif");
    expect((await call(admin, "GET", `/v1/admin/crm/contacts/${id}`)).body.score).toBeGreaterThan(before);
    // Second email within 48 h: capped.
    const again = await call(admin, "POST", `/v1/admin/crm/contacts/${id}/send`, { channel: "email", templateId: gov.id });
    expect(again.body.code).toBe("not_sent_capped");
    expect((await call(null, "GET", `/v1/crm/u/${m.token}`)).body).toMatch(/Stop all emails/);
    expect((await call(null, "POST", `/v1/crm/u/${m.token}`)).body).toMatch(/unsubscribed/);
    const c = (await call(admin, "GET", `/v1/admin/crm/contacts/${id}`)).body;
    expect(c.consent.email).toBe(false);
    expect(c.suppressions[0]).toMatchObject({ channel: "email", reason: "Unsubscribe link" });
    const row = await db.one(`SELECT * FROM crm_contacts WHERE id=$1`, [id]);
    expect((await sendToContact(db, row, { channel: "email", template: gov, now: inHours(3) })).reason).toBe("Unsubscribed on this channel");
  });

  it("SMS and WhatsApp wait for 08:00–20:00 Lagos; STOP on WhatsApp opts out at once", async () => {
    await call(admin, "PATCH", `/v1/admin/crm/contacts/${id}`, { consentWhatsapp: true });
    const row = await db.one(`SELECT * FROM crm_contacts WHERE id=$1`, [id]);
    const night = new Date(); night.setUTCHours(22, 0, 0, 0);
    const wa = { body: "Good day {{name}}, this is {{senderName}} of Hourpay." };
    expect((await sendToContact(db, row, { channel: "whatsapp", template: wa, now: night, transactional: true })).status).toBe("deferred");
    expect((await crmInbound(db, "whatsapp", "+2348031230002", "STOP"))?.optedOut).toBe(true);
    expect((await sendToContact(db, await db.one(`SELECT * FROM crm_contacts WHERE id=$1`, [id]), { channel: "whatsapp", template: wa, now: inHours(1), transactional: true })).reason).toBe("Unsubscribed on this channel");
  });
});

describe("sequences and campaigns", () => {
  let ids: string[] = [];
  it("a cadence sends, then books the call, and stops when they reply", async () => {
    const r = await call(admin, "POST", "/v1/admin/crm/contacts/import", {
      audience: "employer", basis: "business_contact", tag: "trade-fair",
      rows: [
        { name: "Tunde Bello", title: "Operations Manager", email: "tunde@shoprite.test", orgName: "Ikeja Mart" },
        { name: "Kemi Ola", email: "kemi@bakery.test", phone: "08031230004", orgName: "Kemi's Bakery" },
        { name: "", email: "noname@x.test" },
      ],
    });
    expect(r.body).toMatchObject({ created: 2, merged: 0 });
    expect(r.body.errors[0].row).toBe(3);
    ids = (await call(admin, "GET", "/v1/admin/crm/contacts?q=.test&audience=employer")).body.filter((c: any) => c.tags.includes("trade-fair")).map((c: any) => c.id);
    const seq = (await call(admin, "GET", "/v1/admin/crm/sequences")).body.find((s: any) => s.key === "employer_outreach");
    expect((await call(admin, "POST", `/v1/admin/crm/sequences/${seq.id}/enroll`, { contactIds: ids })).body.enrolled).toBe(2);
    await runCrm(db, inHours(1));
    expect(await db.one(`SELECT count(*)::int AS n FROM crm_messages WHERE enrollment_id IS NOT NULL AND status='logged'`)).toEqual({ n: 2 });
    await db.query(`UPDATE crm_enrollments SET next_at=now() - interval '1 minute'`);
    await runCrm(db, inHours(3));
    const calls = (await call(admin, "GET", "/v1/admin/crm/tasks?who=all&kind=call")).body.filter((t: any) => ids.includes(t.contactId));
    expect(calls).toHaveLength(2);
    expect(calls[0].body).toMatch(/OPEN: "Good day/);
    // Kemi replies by WhatsApp: her cadence stops and the owner gets a task.
    await crmInbound(db, "whatsapp", "+2348031230004", "Yes please, call me Monday");
    const kemi = (await call(admin, "GET", `/v1/admin/crm/contacts/${ids.find((i) => true)}`)).body;
    const e = await db.query(`SELECT stop_reason FROM crm_enrollments e JOIN crm_contacts c ON c.id=e.contact_id WHERE c.phone='+2348031230004'`);
    expect(e[0].stop_reason).toBe("replied");
    expect(kemi).toBeTruthy();
  });

  it("a campaign shows who it can reach before sending, and skips the rest with reasons", async () => {
    const tpl = (await call(admin, "GET", "/v1/admin/crm/templates?channel=email")).body.find((t: any) => t.key === "email_followup");
    const est = (await call(admin, "POST", "/v1/admin/crm/campaigns/estimate", { channel: "email", target: { kind: "contacts", tag: "trade-fair" } })).body;
    expect(est).toMatchObject({ total: 2, reachable: 2 });
    const c = (await call(admin, "POST", "/v1/admin/crm/campaigns", { name: "Trade fair follow-up", channel: "email", templateId: tpl.id, target: { kind: "contacts", tag: "trade-fair" } })).body;
    await call(admin, "POST", `/v1/admin/crm/campaigns/${c.id}/send`);
    await runCrm(db, inHours(1));
    const after = (await call(admin, "GET", "/v1/admin/crm/campaigns")).body.find((x: any) => x.id === c.id);
    expect(after.status).toBe("sent");
    expect(after.stats.total).toBe(2);
    expect(after.stats.skipped).toBe(2); // both were emailed by the cadence today: 48-hour cap
  });

  it("app-user lifecycle campaigns go through people's own notification settings", async () => {
    await login("08031230099", "crm-app-user"); // signed up, NIN not checked
    await db.query(`UPDATE users SET created_at = now() - interval '2 days' WHERE phone='+2348031230099'`);
    const tpl = (await call(admin, "GET", "/v1/admin/crm/templates?channel=whatsapp")).body.find((t: any) => t.key === "app_finish_verification");
    const est = (await call(admin, "POST", "/v1/admin/crm/campaigns/estimate", { channel: "whatsapp", target: { kind: "app", segment: "unverified" } })).body;
    expect(est.total).toBeGreaterThanOrEqual(1);
    const c = (await call(admin, "POST", "/v1/admin/crm/campaigns", { name: "Finish verification", channel: "whatsapp", templateId: tpl.id, target: { kind: "app", segment: "unverified" } })).body;
    await call(admin, "POST", `/v1/admin/crm/campaigns/${c.id}/send`);
    await runCrm(db, inHours(1));
    const n = await db.one(`SELECT n.title FROM notifications n JOIN users u ON u.id=n.user_id WHERE u.phone='+2348031230099' AND n.kind='marketing'`);
    expect(n.title).toBe("Finish verification");
  });

  it("an uncontacted lead gets the owner nudged after 24 hours", async () => {
    const c = (await call(admin, "POST", "/v1/admin/crm/contacts", { name: "Ngozi Uni", email: "career@unilag.test", audience: "university", orgName: "Unilag Careers" })).body;
    await db.query(`UPDATE crm_contacts SET created_at = now() - interval '25 hours', owner_id=$2 WHERE id=$1`, [c.id, admin.id]);
    await runCrm(db, inHours(1));
    expect((await call(admin, "GET", "/v1/admin/crm/tasks")).body.some((t: any) => t.contactId === c.id && t.subject === "Overdue first contact")).toBe(true);
  });
});

describe("social: every design in the kit", () => {
  const lib = async () => (await call(admin, "GET", "/v1/admin/social/library")).body.items as any[];

  it("loads carousels, charts, graphs, infographics, videos, headers and samples, all on-brand", async () => {
    for (const p of KIT_DESIGNS) expect([p.key, brandGuard(`${p.short}\n${p.long}`, { social: true })]).toEqual([p.key, []]);
    const items = await lib();
    const by = (k: string) => items.find((i) => i.key === k);
    for (const p of KIT_DESIGNS) expect([p.key, !!by(p.key)]).toEqual([p.key, true]);
    expect(by("kit_carousel_getting_started")).toMatchObject({ slides: 6, format: "portrait", use: "post" });
    expect(by("kit_video_money")).toMatchObject({ frames: 4, pillar: "Video" });
    expect(by("kit_video_money").voiceover).toMatch(/held safely/);
    expect(by("kit_banner_x")).toMatchObject({ use: "profile", format: "banner" });
    expect(by("kit_email_government")).toMatchObject({ use: "email", format: "email" });
    expect(by("kit_buildlog").placeholders).toBe(true);
    expect(items.filter((i) => i.placeholders).map((i) => i.key).sort()).toEqual(["build_log", "kit_buildlog", "kit_diaries_cover"]); // lists on a card are not blanks
    for (const t of ["carousel", "donut", "bars", "hbars", "steps", "compare", "manifesto", "pledge", "policy", "banner", "emailhead", "buildlog", "diaries", "spotlight", "certificate", "ad", "stat", "jobs"])
      expect([t, items.some((i) => i.card.template === t)]).toEqual([t, true]);
  });

  it("renders every design, every carousel slide and every video frame", async () => {
    for (const p of KIT_DESIGNS) {
      const r = await app.inject({ url: `/v1/social/preview/library/${p.key}` });
      expect([p.key, r.statusCode]).toEqual([p.key, 200]);
      expect(r.body).toContain("<svg");
      expect(r.body).not.toContain("undefined");
    }
    const png = await app.inject({ url: "/v1/social/preview/library/kit_carousel_hours?slide=4&type=png&download=1" });
    expect(png.headers["content-type"]).toBe("image/png");
    expect(png.headers["content-disposition"]).toContain("hourpay-kit_carousel_hours-5.png");
    const frame = await app.inject({ url: "/v1/social/preview/library/kit_video_money?frame=1" });
    expect([frame.statusCode, frame.headers["content-type"]]).toEqual([200, "image/jpeg"]);
  });

  it("headers and fill-in templates can't be posted; video platforms get the storyboard; carousels keep their slides", async () => {
    expect((await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "kit_banner_x", platforms: ["x"] })).body.code).toBe("not_a_post");
    expect((await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "kit_buildlog", platforms: ["x"] })).body.code).toBe("placeholders");
    const posts = (await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "kit_video_money", platforms: ["tiktok", "facebook"] })).body;
    const tk = posts.find((p: any) => p.platform === "tiktok"), fb = posts.find((p: any) => p.platform === "facebook");
    expect(tk.media).toBe("video");
    expect(tk.video.frames).toHaveLength(4);
    expect(fb.video).toBeNull();
    const stat = (await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "kit_donut_informal", platforms: ["youtube"] })).body[0];
    expect(stat.video.frames[0].card.template).toBe("donut"); // any card becomes a short video
    const car = (await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "kit_carousel_getting_started", platforms: ["instagram"] })).body[0];
    expect(car.slides).toBe(6);
    expect((await app.inject({ url: `${car.imageUrl}?slide=5` })).statusCode).toBe(200);
  });

  it("editing a design keeps its template, and kit updates no longer overwrite it", async () => {
    const item = (await lib()).find((i) => i.key === "kit_buildlog");
    const r = await call(admin, "PATCH", `/v1/admin/social/library/${item.id}`, {
      card: { template: "donut", rows: [{ kind: "shipped", text: "Job alerts on WhatsApp" }, { kind: "next", text: "Online shifts" }] },
      captionShort: "Build log: we shipped job alerts on WhatsApp. #BuildInPublic #EverySkillPays", captionLong: "Build log: we shipped job alerts on WhatsApp. #EverySkillPays",
    });
    expect(r.body).toMatchObject({ edited: true, placeholders: false });
    expect(r.body.card.template).toBe("buildlog");
    await seedKit(db);
    expect((await lib()).find((i) => i.key === "kit_buildlog").card.rows).toHaveLength(2);
    expect((await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "kit_buildlog", platforms: ["x"] })).status).toBe(200);
  });
});

const blank = { title: "", captionShort: "", captionLong: "", eyebrow: "", headline: "", body: "", button: "", items: [] as string[], slides: [] as { headline: string; body: string }[], frames: [] as string[], voiceover: "", figure: "", skill: "" };
const cap = { captionShort: "Paid by the hour, near you. #EverySkillPays", captionLong: "Paid by the hour, near you, with pay held before you start. #EverySkillPays" };

describe("social: content types", () => {
  it("every library design and every queued post has a content type, and both lists filter by it", async () => {
    const all = (await call(admin, "GET", "/v1/admin/social/library")).body;
    expect(all.types.map((t: any) => t.key)).toEqual(expect.arrayContaining(["promo", "quote", "stat", "chart", "howto", "carousel", "video", "story", "brand", "jobs", "asset"]));
    const of = (k: string) => all.items.find((i: any) => i.key === k).contentType;
    expect([of("kit_carousel_hours"), of("kit_video_money"), of("kit_donut_informal"), of("kit_stat_minwage"), of("kit_info_vetting"), of("kit_spot_tiler"), of("kit_manifesto"), of("kit_banner_x"), of("kit_ad_household")])
      .toEqual(["carousel", "video", "chart", "stat", "howto", "story", "brand", "asset", "promo"]);
    const charts = (await call(admin, "GET", "/v1/admin/social/library?type=chart")).body;
    expect(charts.items.length).toBe(all.typeCounts.chart);
    expect(charts.items.every((i: any) => i.contentType === "chart")).toBe(true);

    await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "kit_hours_chart", platforms: ["facebook", "linkedin"] });
    await call(admin, "POST", "/v1/admin/social/posts", { kind: "countdown", days: 3, platforms: ["x"] });
    const chartPosts = (await call(admin, "GET", "/v1/admin/social/posts?status=draft&type=chart")).body;
    expect(chartPosts.map((p: any) => p.platform)).toEqual(expect.arrayContaining(["facebook", "linkedin"]));
    expect(chartPosts.every((p: any) => p.contentType === "chart")).toBe(true);
    expect(chartPosts[0]).toMatchObject({ contentType: "chart", format: "portrait" });
    expect((await call(admin, "GET", "/v1/admin/social/posts?status=draft&type=launch")).body.every((p: any) => p.contentType === "launch")).toBe(true);
    expect((await call(admin, "GET", "/v1/admin/social")).body.contentTypes.length).toBeGreaterThan(8);
  });

  it("staff describe what they want; Claude's words are built into a design of that type", async () => {
    let seen: any;
    setCopyGenerator({ designs: async (b) => { seen = b; return [
      { ...blank, ...cap, title: "Christmas rush", eyebrow: "For traders", button: "Post a job", slides: [
        { headline: "Christmas rush? *Get a helper by the hour.*", body: "Verified people near your shop." },
        { headline: "Post the shift *in minutes*", body: "Say the hours and the rate." },
        { headline: "Pay is *held safely*", body: "Released for the hours you approve." },
        { headline: "Ready for the rush?", body: "Free to post." },
      ] },
      { ...blank, ...cap, title: "Too short", slides: [{ headline: "One slide", body: "" }] }, // not enough slides: dropped
    ]; } });
    const g = await call(admin, "POST", "/v1/admin/social/library/generate", { type: "carousel", audience: "business", count: 2, brief: "Market traders in Kano, Christmas rush" });
    expect(seen).toMatchObject({ type: "carousel", brief: "Market traders in Kano, Christmas rush", audience: "business" });
    expect(g.body.items).toHaveLength(1);
    expect(g.body.items[0]).toMatchObject({ contentType: "carousel", slides: 4, status: "pending", flags: [], pillar: "Generated · Carousels" });
    expect(g.body.items[0].card.slides[3]).toMatchObject({ ground: "ochre", button: "Post a job" });
    for (const s of [0, 3]) expect((await app.inject({ url: `${g.body.items[0].previewUrl}?slide=${s}` })).statusCode).toBe(200);
  });

  it("a stat can only use an approved figure; a video gets a storyboard and voice-over", async () => {
    let figures: string[] = [];
    setCopyGenerator({ designs: async (b) => { figures = b.figures; return [
      { ...blank, ...cap, title: "13%", figure: "hours_13", headline: "Not enough hours" },
      { ...blank, ...cap, title: "Made up", figure: "jobless_80" }, // not on the list: dropped
    ]; } });
    const s = (await call(admin, "POST", "/v1/admin/social/library/generate", { type: "stat", audience: "government", count: 2 })).body;
    expect(figures.join("\n")).toMatch(/hours_13: 13%.*NBS/);
    expect(s.items).toHaveLength(1);
    expect(s.items[0].card).toMatchObject({ template: "stat", value: "13%", source: "NBS Labour Force Survey, Q2 2024" });

    setCopyGenerator({ designs: async () => [{ ...blank, ...cap, title: "Paid same week", headline: "Pay held *before you start*", body: "Released for approved hours.",
      frames: ["Worked all day.", "Waiting for pay?", "Not on Hourpay."], voiceover: "Worked all day and still waiting for pay? On Hourpay the pay is held before you start." }] });
    const v = (await call(admin, "POST", "/v1/admin/social/library/generate", { type: "video", audience: "workers", count: 1, brief: "Pay worries" })).body.items[0];
    expect(v).toMatchObject({ contentType: "video", frames: 5 });
    expect(v.voiceover).toMatch(/held before you start/);
    expect((await app.inject({ url: `${v.previewUrl}?frame=1` })).headers["content-type"]).toBe("image/jpeg");

    setCopyGenerator({ designs: async () => [{ ...blank, title: "x", headline: "x" }] }); // no slides at all
    expect((await call(admin, "POST", "/v1/admin/social/library/generate", { type: "carousel", audience: "workers", count: 1 })).body.code).toBe("nothing_usable");
    setCopyGenerator(null);
  });

  it("without Claude, makes variants of the kit's own designs of that type", async () => {
    for (const type of ["chart", "howto", "carousel", "video", "story", "stat"]) {
      const g = (await call(admin, "POST", "/v1/admin/social/library/generate", { type, audience: "everyone", count: 2 })).body;
      expect([type, g.source, g.items.length > 0]).toEqual([type, "template", true]);
      for (const i of g.items) expect([type, i.contentType, i.flags]).toEqual([type, type, []]);
    }
  });

  it("queued posts show the same preview: each slide, each video frame, PNG download", async () => {
    const [ig, tk] = (await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: "kit_carousel_getting_started", platforms: ["instagram", "tiktok"] })).body;
    expect(ig).toMatchObject({ contentType: "carousel", slides: 6, format: "portrait" });
    const png = await app.inject({ url: `/v1/social/cards/${ig.id}.png?download=1&slide=2` });
    expect([png.headers["content-type"], png.headers["content-disposition"]]).toEqual(["image/png", expect.stringContaining("-3.png")]);
    expect(tk.frames).toBe(6);
    const fr = await app.inject({ url: `/v1/social/frames/${tk.id}/5` });
    expect([fr.statusCode, fr.headers["content-type"]]).toEqual([200, "image/jpeg"]);
    expect((await app.inject({ url: `/v1/social/frames/${tk.id}/9` })).statusCode).toBe(404);
  });
});

describe("social: generate more from the kit", () => {
  it("without Claude, remixes kit lines; new posts wait for approval, then can be posted", async () => {
    const g = (await call(admin, "POST", "/v1/admin/social/library/generate", { audience: "workers", language: "en", count: 2 })).body;
    expect(g.source).toBe("template");
    expect(g.items[0]).toMatchObject({ status: "pending", source: "template" });
    const blocked = await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: g.items[0].key, platforms: ["facebook"] });
    expect(blocked.status).toBe(404); // not approved yet
    await call(admin, "PATCH", `/v1/admin/social/library/${g.items[0].id}`, { status: "active" });
    const posts = (await call(admin, "POST", "/v1/admin/social/posts", { kind: "library", key: g.items[0].key, platforms: ["facebook", "x"] })).body;
    expect(posts).toHaveLength(2);
    expect(posts[0].caption).toMatch(/#EverySkillPays/);
  });

  it("with Claude, flags anything off-brand for the approver", async () => {
    setCopyGenerator({ designs: async (b) => [
      { ...blank, title: "Fine", headline: "Your hours, *your record*", body: "Every shift adds a rating.", captionShort: "Every shift adds to your record. #EverySkillPays", captionLong: `Write for ${b.audience}. #EverySkillPays` },
      { ...blank, title: "Bad", headline: "Earn big", body: "x", captionShort: "Earn ₦100,000 a month, better than Upwork!", captionLong: "Earn ₦100,000 a month. #EverySkillPays" },
    ] });
    const g = (await call(admin, "POST", "/v1/admin/social/library/generate", { audience: "workers", count: 2 })).body;
    expect(g.source).toBe("ai");
    expect(g.items[0].flags).toEqual([]);
    expect(g.items[1].flags).toEqual(expect.arrayContaining(["Names a competitor", "Sounds like an earnings promise", "Missing #EverySkillPays"]));
  });
});
