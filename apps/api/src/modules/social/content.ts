import type { Q } from "../../db.js";
import { config } from "../../config.js";
import { redact } from "../ai.js";

/** What each platform accepts. `limit` is the caption length; X counts any link as 23 characters. */
export const PLATFORMS = {
  facebook: { label: "Facebook Page", limit: 5000, tags: ["#EverySkillPays", "#LagosJobs", "#Hourpay"], media: "image" },
  instagram: { label: "Instagram", limit: 2200, tags: ["#EverySkillPays", "#LagosJobs", "#JobsInLagos", "#Hourpay", "#NaijaJobs", "#GigWork", "#SkilledWorkers"], media: "image" },
  threads: { label: "Threads", limit: 500, tags: ["#EverySkillPays"], media: "image" },
  linkedin: { label: "LinkedIn", limit: 3000, tags: ["#EverySkillPays", "#FutureOfWork", "#Nigeria", "#Hiring"], media: "image" },
  x: { label: "X", limit: 280, tags: ["#EverySkillPays", "#LagosJobs"], media: "image" },
  youtube: { label: "YouTube Shorts", limit: 5000, tags: ["#EverySkillPays", "#Shorts", "#LagosJobs"], media: "video" },
  tiktok: { label: "TikTok", limit: 2200, tags: ["#EverySkillPays", "#LagosJobs", "#NaijaTikTok", "#SideHustle", "#Hourpay"], media: "video" },
  telegram: { label: "Telegram channel", limit: 1024, tags: ["#EverySkillPays"], media: "image" },
  google_business: { label: "Google Business Profile", limit: 1500, tags: [], media: "image" },
  whatsapp: { label: "WhatsApp Channel", limit: 4000, tags: [], media: "image" },
} as const;
export type Platform = keyof typeof PLATFORMS;
export const PLATFORM_KEYS = Object.keys(PLATFORMS) as Platform[];

/** Length as the platform counts it. */
export const captionLength = (p: Platform, text: string) =>
  p === "x" ? text.replace(/https?:\/\/\S+/g, "x".repeat(23)).length : [...text].length;

/** Every link carries UTM tags so sign-ups can be traced to the post. */
export function trackedLink(p: Platform, campaign: string, path = "/") {
  const u = new URL(path, config.social.publicUrl);
  u.searchParams.set("utm_source", p);
  u.searchParams.set("utm_medium", "social");
  u.searchParams.set("utm_campaign", campaign);
  return u.toString();
}

const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
const lagosDate = (d: Date) => new Date(d.getTime() + 3_600_000);
export const lagosDay = (d = new Date()) => lagosDate(d).toISOString().slice(0, 10);
const dayName = (d: Date) => lagosDate(d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** A job as it may appear in public: no names, addresses or contact details. */
export interface PublicJob { id: string; title: string; skill: string; area: string; city: string; lat: number; lng: number; rateKobo: number; payType: string; hoursPerDay: number; days: number; startsAt: Date; spots: number }

export async function openJobs(q: Q, limit = 40, category?: string): Promise<PublicJob[]> {
  const rows = await q.query(
    `SELECT j.id, j.title, c.name AS skill, j.area, j.city, j.state, j.lat, j.lng, j.rate_kobo, j.pay_type, j.hours_per_day, j.days, j.starts_at, j.headcount - j.filled AS spots
       FROM jobs j JOIN categories c ON c.slug=j.category
      WHERE j.status='live' AND j.filled < j.headcount AND j.starts_at > now() - interval '12 hours' AND j.removed_reason IS NULL AND j.country='NG' -- the social pages are Nigeria's, in naira
        AND ($2::text IS NULL OR j.category=$2)
      ORDER BY j.starts_at, j.rate_kobo DESC LIMIT $1`, [limit, category ?? null]);
  return rows.map(publicJob);
}
/** A jobs row as it may go out in public (see PublicJob). */
export const publicJob = (j: any): PublicJob => ({
  id: j.id, title: clean(j.title), skill: j.skill, area: clean(j.area), city: clean(j.state ?? j.city ?? ""), lat: Number(j.lat), lng: Number(j.lng), rateKobo: Number(j.rate_kobo), payType: j.pay_type,
  hoursPerDay: Number(j.hours_per_day), days: Number(j.days), startsAt: new Date(j.starts_at), spots: Number(j.spots),
});
/** Hirer-written text goes out in public: strip contact details and links. */
const clean = (s: string) => redact(String(s)).replace(/https?:\/\/\S+|www\.\S+/gi, "").replace(/\s+/g, " ").trim().slice(0, 70);

export const payLabel = (j: Pick<PublicJob, "rateKobo" | "payType">) => (j.payType === "fixed" ? `${naira(j.rateKobo)} fixed` : `${naira(j.rateKobo)}/hr`);
const jobLine = (j: PublicJob) =>
  `• ${j.title} · ${j.area} · ${payLabel(j)}${j.payType === "fixed" ? "" : ` · ${j.hoursPerDay}h${j.days > 1 ? ` × ${j.days} days` : ""}`} · ${dayName(j.startsAt)}`;

/** Fit a caption into the platform's limit: head, as many lines as fit, "+N more", tail. */
function fit(p: Platform, head: string, lines: string[], tail: (more: number) => string) {
  const tags = PLATFORMS[p].tags.join(" ");
  const build = (n: number) => [head, ...lines.slice(0, n), tail(lines.length - n), tags].filter(Boolean).join("\n\n").replace(/\n\n(•)/g, "\n$1");
  let n = lines.length;
  while (n > 0 && captionLength(p, build(n)) > PLATFORMS[p].limit) n--;
  let text = build(n);
  if (captionLength(p, text) > PLATFORMS[p].limit) text = [head, tail(lines.length)].join("\n\n"); // drop hashtags last
  return text;
}

export function dailyJobsPost(p: Platform, jobs: PublicJob[], day = lagosDay()) {
  const link = trackedLink(p, "daily_jobs");
  const areas = [...new Set(jobs.map((j) => j.area))].slice(0, 3).join(", ");
  const short = p === "x" || p === "threads";
  const head = short
    ? `${jobs.length} paid jobs open today on Hourpay${areas ? ` (${areas})` : ""} 👇`
    : `☀️ Good morning! ${jobs.length} paid job${jobs.length === 1 ? "" : "s"} near you today${areas ? ` in ${areas}` : ""}. No CV needed. Your skills and ratings speak for you.`;
  const lines = (short ? jobs.slice(0, 3) : jobs.slice(0, 15)).map(jobLine);
  const caption = fit(p, head, lines, (more) => [
    more > 0 ? `+${more} more in the app.` : "",
    p === "instagram" || p === "tiktok" ? "Tap the link in our bio to apply. Pay is held safely until the work is approved." : `Apply in the app: ${link}`,
  ].filter(Boolean).join("\n"));
  return {
    caption, link,
    card: { template: "jobs", day, total: jobs.length, jobs: jobs.slice(0, 5).map((j) => ({ title: j.title, area: j.area, pay: payLabel(j), when: dayName(j.startsAt), hours: j.payType === "fixed" ? "Fixed price" : `${j.hoursPerDay}h/day${j.days > 1 ? ` · ${j.days} days` : ""}` })) },
    video: storyboard("daily_jobs", [
      { text: `${jobs.length} paid jobs near you today`, seconds: 2.5 },
      ...jobs.slice(0, 4).map((j) => ({ text: `${j.title}\n${j.area} · ${payLabel(j)}`, seconds: 2.5 })),
      { text: "No CV. Get paid by the hour.\nApply on Hourpay", seconds: 3 },
    ], `Good morning! Here are today's paid jobs near you on Hourpay. ${jobs.slice(0, 4).map((j) => `${j.title} in ${j.area}, ${payLabel(j).replace("/hr", " an hour")}`).join(". ")}. No CV needed. Download Hourpay and apply today.`),
  };
}

export function jobPost(p: Platform, j: PublicJob) {
  const link = trackedLink(p, "job");
  const head = `📍 ${j.area} · ${j.skill}\n${j.title}\n💰 ${payLabel(j)}${j.payType === "fixed" ? "" : ` · ${j.hoursPerDay}h/day${j.days > 1 ? ` · ${j.days} days` : ""}`}\n🗓 Starts ${dayName(j.startsAt)}${j.spots > 1 ? ` · ${j.spots} people needed` : ""}`;
  const caption = fit(p, head, [], () => (p === "instagram" || p === "tiktok" ? "Apply on Hourpay (link in bio). Pay is held safely until the work is approved." : `Apply: ${link}`));
  return { caption, link, card: { template: "job", title: j.title, skill: j.skill, area: j.area, pay: payLabel(j), when: dayName(j.startsAt), hours: j.payType === "fixed" ? "Fixed price" : `${j.hoursPerDay}h/day${j.days > 1 ? ` · ${j.days} days` : ""}` } };
}

export async function skillPost(q: Q, p: Platform, slug: string) {
  const c = await q.one(`SELECT slug, name, group_name FROM categories WHERE slug=$1`, [slug]);
  if (!c) return null;
  const s = await q.one(
    `SELECT count(*)::int AS jobs, COALESCE(min(rate_kobo),0)::bigint AS lo, COALESCE(max(rate_kobo),0)::bigint AS hi
       FROM jobs WHERE category=$1 AND status='live' AND pay_type='hourly' AND filled < headcount AND country='NG'`, [slug]);
  const v = await q.one(`SELECT count(*)::int AS n FROM worker_skills WHERE category=$1 AND vetted_until > now()`, [slug]).catch(() => ({ n: 0 }));
  const link = trackedLink(p, "skill", `/?skill=${encodeURIComponent(slug)}`);
  const range = s.jobs > 0 ? (Number(s.lo) === Number(s.hi) ? `${naira(Number(s.lo))}/hr` : `${naira(Number(s.lo))}–${naira(Number(s.hi))}/hr`) : null;
  const head = `Skill spotlight: ${c.name} 🛠\n\nAre you a ${c.name.toLowerCase()}? Your skill is your CV on Hourpay.${s.jobs ? ` ${s.jobs} open job${s.jobs === 1 ? "" : "s"} right now${range ? `, paying ${range}` : ""}.` : ""}\n\n✅ Add the skill and set your hourly rate\n✅ Get vetted (online test + practical) for the Vetted badge\n✅ Pick shifts near you and get paid by the hour`;
  const tail = () => (p === "instagram" || p === "tiktok" ? "Tag a " + c.name.toLowerCase() + " who should be getting paid for their skill 👇 Link in bio." : `Start: ${link}`);
  return { caption: fit(p, head, [], tail), link, card: { template: "skill", skill: c.name, group: c.group_name, jobs: s.jobs, range, vetted: v?.n ?? 0 } };
}

/** The launch countdown (docs/19 §10). Index = days left. */
export const COUNTDOWN: { theme: string; headline: string; sub: string; caption: string }[] = [
  { theme: "It's live", headline: "Hourpay is live", sub: "Every skill pays. Starting today.", caption: "It's here. 🎉 Hourpay is live. Post a job, pick a shift, get paid by the hour. No CV. Your skills and ratings speak for you. #EverySkillPays" },
  { theme: "Tomorrow", headline: "Tomorrow, 8am", sub: "Set your alarm.", caption: "Tomorrow at 8am, every skill starts paying. Set your alarm. ⏰" },
  { theme: "Behind the scenes", headline: "2 days", sub: "The team, getting ready for you.", caption: "Two days to go. Real people, building something for real people. Meet the team getting Hourpay ready." },
  { theme: "Nurses and caregivers", headline: "3 days", sub: "Care is a skill. It should pay like one.", caption: "Nurses, caregivers and carers: verified shifts, paid by the hour, near you. 3 days." },
  { theme: "Founder letter", headline: "4 days", sub: "Why per hour changes lives.", caption: "Why we're building Hourpay, in our own words. 4 days to go." },
  { theme: "Safety", headline: "5 days", sub: "Safe for the hirer. Safe for the worker.", caption: "NIN-verified people, money held safely until the work is approved, check-in on every job, and a face check only when something looks unusual. 5 days." },
  { theme: "Campus ambassadors", headline: "6 days", sub: "Students: earn between lectures.", caption: "Students! Shifts that fit your timetable. Meet our first campus ambassadors. 6 days." },
  { theme: "Creator week", headline: "7 days", sub: "7 creators. 7 trades. 1 movement.", caption: "One week to go. This week, 7 creators show you 7 trades that should pay. #EverySkillPays" },
  { theme: "For hirers", headline: "8 days", sub: "Staff in hours, not weeks.", caption: "Business owners: vetted staff in hours, not weeks. No agency fees. Pay by the hour. 8 days." },
  { theme: "Market runs and errands", headline: "9 days", sub: "If it helps someone, it's work.", caption: "Market runs, errands, queueing, deliveries: if it helps someone, it's work, and it should pay. 9 days." },
  { theme: "Assessment centres", headline: "10 days", sub: "Prove it once. Get trusted everywhere.", caption: "Meet the partner centres where workers take their practical test for the Vetted badge. 10 days." },
  { theme: "Multi-skilled", headline: "11 days", sub: "List every skill you have.", caption: "Barber by day, graphic designer by night? List every skill you have and earn from all of them. 11 days." },
  { theme: "App walkthrough", headline: "12 days", sub: "A map of paid work near you.", caption: "Sneak peek: a live map of paid jobs near you. 12 days." },
  { theme: "Parents", headline: "13 days", sub: "Who do you trust in your home?", caption: "Who do you trust in your home with your children or your parents? Verified, rated caregivers near you. 13 days." },
  { theme: "Electricians", headline: "14 days", sub: "Skill spotlight: electrician", caption: "Electricians: your skill is your CV. 2 weeks to go." },
  { theme: "Halfway", headline: "15 days", sub: "Halfway there. Thank you.", caption: "Halfway! Thank you to everyone who has joined the waitlist and shared their skill card. 15 days." },
  { theme: "Training partners", headline: "16 days", sub: "Learn a skill. Get vetted. Get hired.", caption: "Meet our first training partner. Learn a skill that's in demand, get vetted, get hired, all in one app. 16 days." },
  { theme: "Myth vs fact", headline: "17 days", sub: "No degree? Your skill is your CV.", caption: "Myth: no degree, no job. Fact: on Hourpay your skills, portfolio and ratings get you hired. 17 days." },
  { theme: "Hospitality", headline: "18 days", sub: "Ushers, waiters, bartenders: fill your week.", caption: "Ushers, waiters, bartenders, chefs: fill your week with shifts across many venues. 18 days." },
  { theme: "The data", headline: "19 days", sub: "1 hour a week counts as employed. Is that enough?", caption: "Under the NBS method, one hour of work a week counts as employed (NBS Labour Force Survey). Having a job isn't the problem. Not enough hours is. 19 days." },
  { theme: "Vetted", headline: "20 days", sub: "Inside a practical test.", caption: "What does it take to get the Vetted badge? An online test and a practical at a partner centre. 20 days." },
  { theme: "The pledge", headline: "21 days", sub: "Share your skill. Tag 3 people.", caption: "The #EverySkillPays pledge: share your skill and tag 3 people who should be paid for theirs. 3 weeks to go." },
  { theme: "Caregivers", headline: "22 days", sub: "Skill spotlight: caregiver", caption: "Caregivers keep families going. Their skill should pay like it. 22 days." },
  { theme: "Trust", headline: "23 days", sub: "Paid for every approved hour.", caption: "How Hourpay protects your pay: the hirer funds the job before it starts, and you're paid for approved hours. 23 days." },
  { theme: "Students", headline: "24 days", sub: "Earn between lectures.", caption: "Students: per-hour shifts that fit your timetable. 24 days." },
  { theme: "Bricklayers", headline: "25 days", sub: "No more waiting at the junction.", caption: "Bricklayers and labourers: gigs near you every day. No more waiting at the junction. 25 days." },
  { theme: "Why we started", headline: "26 days", sub: "The build journey begins.", caption: "Why we're building Hourpay. The build journey starts today. 26 days." },
  { theme: "The idea", headline: "27 days", sub: "Paid by the hour. Near you. Safely.", caption: "The idea: get paid by the hour, near you, safely. 27 days." },
  { theme: "The problem", headline: "28 days", sub: "They asked for a CV. I asked for a chance.", caption: "They asked for a CV. I asked for a chance. 28 days." },
  { theme: "The truth", headline: "29 days", sub: "About 93% of work in Nigeria is informal.", caption: "About 93% of employment in Nigeria is informal (NBS Labour Force Survey, 2024). Let's make that work safe, paid and recorded. 29 days." },
  { theme: "Announcement", headline: "30 days", sub: "In 30 days, every skill pays.", caption: "In 30 days, every skill pays. ⏳ Follow to be first in line. #EverySkillPays" },
];

export function countdownPost(p: Platform, daysLeft: number) {
  const c = COUNTDOWN[daysLeft];
  if (!c) return null;
  const link = trackedLink(p, "countdown");
  const caption = fit(p, c.caption, [], () => (daysLeft === 0 ? (p === "instagram" || p === "tiktok" ? "Download: link in bio." : `Download: ${link}`) : p === "instagram" || p === "tiktok" ? "Join the waitlist: link in bio." : `Join the waitlist: ${link}`));
  return { caption, link, card: launchCard(daysLeft, c) };
}

/**
 * The social kit's CountdownCard: "T-N · Theme", the days as a giant numeral, one line with its last phrase
 * highlighted, and the ask (join the waitlist early in the month, follow for launch at the end). Grounds through the
 * month: kola for announcements and movement, paper for data and how-to, ink for trust, ochre only for T-1 and launch.
 */
export function launchCard(daysLeft: number, c: { theme: string; headline: string; sub: string }) {
  const theme = c.theme.toLowerCase();
  const ground = daysLeft <= 1 ? "ochre"
    : /trust|safe|pay|money|protect/.test(theme) ? "ink"
    : /data|truth|stat|how|problem|step|hours/.test(theme) ? "paper" : "kola";
  let line = daysLeft === 1 ? "Set your alarm. *8am.*" : c.sub.includes("*") ? c.sub : highlightLast(c.sub);
  if (daysLeft === 0) line = c.sub.includes("*") ? c.sub : highlightLast(c.sub || c.headline);
  const source = /93%|informal|counts as employed|underemploy/i.test(c.sub) ? "NBS Labour Force Survey" : undefined;
  return { template: "launch", ground, days: daysLeft, eyebrow: `T-${daysLeft} · ${c.theme}`, line, ...(source ? { source } : {}), ask: daysLeft === 0 ? "Join free today" : daysLeft >= 21 ? "Join the waitlist" : "Follow for launch" };
}
/** Highlight the last clause of a line: "In 30 days, every skill pays." → "In 30 days, *every skill pays.*" */
function highlightLast(t: string) {
  const s = t.trim();
  const m = /^(.*[,.?:;] )([^,.?:;]+[.?!]?)$/.exec(s);
  return m ? `${m[1]}*${m[2]}*` : s.split(" ").length > 3 ? s.replace(/(\S+ \S+[.?!]?)$/, "*$1*") : `*${s}*`;
}

/** Ready-to-queue posts from the plan (docs/19 §9, §13). Short is for X and Threads. */
export const LIBRARY: Record<string, { title: string; long: string; short: string; card: Record<string, unknown> }> = {
  manifesto: {
    title: "Manifesto", card: {template: "ad",ground: "ink",eyebrow: "#EverySkillPays",headline: "Every skill *pays.*",body: "A CV is not a person. A rating is earned. A skill can be proven."},
    short: "We believe every skill pays. A CV is not a person. A rating is earned. A skill can be proven. #EverySkillPays",
    long: "We believe every skill pays.\n\nThe hands that lay the bricks. The voice that calms a crying child. The friend who keeps an old man company. The student who fixes your laptop between lectures.\n\nWe believe a CV is not a person. A rating is earned. A skill can be proven.\n\nWe believe nobody should wait at a junction for work that never comes, or wait a month for pay they've already earned.\n\nWe are not a job board. We are a movement to make every skill valuable, every hour count, and every young person productive.",
  },
  problem: {
    title: "The problem", card: {template: "quote",ground: "ink",eyebrow: "The emotional truth",quote: "They asked for a CV. I asked for a *chance.*",sub: "Millions have skills. Few have enough hours."},
    short: "They asked for a CV. I asked for a chance. Millions of us have skills. Few of us have enough hours. That's what we're fixing.",
    long: "They asked for a CV. I asked for a chance.\n\nMillions of Nigerians can do real work: lay blocks, cook, care, wire a house, design, teach, drive. But jobs still travel through who you know, WhatsApp groups and roadside waiting. And when the work is done, pay comes late, short, or not at all.\n\nHaving a job isn't the whole problem. Not having enough paid hours is.",
  },
  solution: {
    title: "The solution", card: {template: "ad",ground: "kola",eyebrow: "How Hourpay works",headline: "Paid by the hour. *Near you. Safely.*",body: "No CV. Vetted skills, portfolio and ratings speak for you.",button: "Find work",stamps: [{text: "Paid hourly",kind: "paid"}]},
    short: "Hourpay: pick a shift near you, get paid by the hour. Pay is held safely before you start. No CV. Your ratings speak for you.",
    long: "How Hourpay works:\n\n1️⃣ Add your skills and set your hourly rate\n2️⃣ See paid jobs on a map near you and pick the shifts that fit your day\n3️⃣ The hirer funds the job before it starts, so your pay is safe\n4️⃣ Clock in, do great work, get approved, get paid to your wallet, then your bank\n\nNo CV needed. Your vetted skills, portfolio and ratings speak for you.",
  },
  different: {
    title: "Why we're different", card: {template: "points",ground: "paper",eyebrow: "Why we're different",title: "Not a *job board.*",points: [{label: "Vetted skills",text: "Online test plus a practical"},{label: "Pay per hour",text: "The rate is agreed up front"},{label: "Near you",text: "Paid shifts on a map"},{label: "Held safely",text: "Funded before work starts"}]},
    short: "Job boards ask for a CV and make you wait weeks. Hourpay: tap \"I can do this\", agree the rate, start today, get paid per hour.",
    long: "Job boards ask for a CV, a cover letter and weeks of waiting.\n\nOn Hourpay:\n• You tap \"I can do this\", agree the rate and start today\n• Your skills are vetted (online test + practical at a partner centre)\n• You're paid per hour, and the money is held safely before the work starts\n• Jobs are near you, on a map\n• You can learn a new skill and get hired for it in the same app\n\nEvery skill. Every industry. #EverySkillPays",
  },
  cv_optional: {
    title: "Myth: no CV, no job", card: {template: "myth",ground: "kola",eyebrow: "Myth vs fact",myth: "No CV, no job.",fact: "Your skill is your *CV.*",body: "Your portfolio, ratings and Vetted badge get you hired."},
    short: "Myth: no CV, no job. Fact: on Hourpay your portfolio, ratings and Vetted badge get you hired.",
    long: "Myth: no CV, no job.\nFact: on Hourpay, a CV and cover letter are optional.\n\nWhat gets you hired:\n✅ Your portfolio: photos and proof of your work\n✅ Your ratings from real hirers\n✅ Your Vetted badge: an online test plus a practical at a partner centre\n\nYour skill is your CV.",
  },
  students: {
    title: "Students", card: {template: "ad",ground: "paper",eyebrow: "Students",headline: "Earn between *lectures.*",body: "Shifts by the hour that fit your timetable."},
    short: "Students: earn between lectures. Hourly shifts that fit your timetable, and work that matches your course.",
    long: "Students, this one's for you. 🎓\n\nHourpay shifts are paid by the hour, so you can work around lectures. Find gigs that match what you study, build a real work record before you graduate, and get industrial training with partner companies.\n\nGraduate with experience, not just a certificate.",
  },
  safety: {
    title: "Safety and trust", card: {template: "points",ground: "ink",eyebrow: "Trust is the whole point",title: "Safe for *both sides.*",stamp: {text: "NIN verified",kind: "id"},points: [{label: "NIN-verified",text: "Every worker"},{label: "Pay held safely",text: "Until the work is approved"},{label: "Check-in",text: "On every job"},{label: "Ratings",text: "From real hirers"},{label: "Disputes",text: "When something goes wrong"}]},
    short: "Safe for both sides: NIN-verified people, pay held safely until work is approved, check-in on every job, ratings and disputes.",
    long: "Trust is the whole point.\n\nFor hirers and families: every worker is NIN-verified, many are Vetted, and every job has check-in and ratings.\nFor workers: the hirer funds the job before it starts, so your pay is safe, and you're paid for approved hours.\nIf something looks unusual, we ask for a quick face check. If something goes wrong, our team steps in.",
  },
  parents: {
    title: "Parents", card: {template: "ad",ground: "ink",eyebrow: "Parents and households",headline: "Someone you can trust *at home.*",body: "Verified, rated caregivers, nannies and cleaners near you."},
    short: "Parents: verified, rated caregivers, nannies and cleaners near you. Pay only for the hours worked.",
    long: "Who do you trust in your home with your children or your parents?\n\nOn Hourpay every caregiver, nanny and cleaner is NIN-verified, home jobs only go to workers with extra checks, and you see real ratings from other families. You pay only for the hours worked, and the money is held safely until you approve.",
  },
  hirers: {
    title: "For business owners", card: {template: "ad",ground: "kola",eyebrow: "Business owners",headline: "Staff in hours, *not weeks.*",body: "Vetted people. No agency fees. Pay by the hour.",button: "Post a job"},
    short: "Business owners: vetted staff in hours, not weeks. No agency fees. Pay by the hour.",
    long: "Running a business? Stop chasing staff.\n\nPost a job in 2 minutes (our AI helps you write it), see vetted, rated people near you, and pay only for the hours they work. No agency fees, no long contracts. Need the same great person again? Rehire in one tap.",
  },
  stat_informal: {
    title: "Stat: 93% informal", card: { template: "stat", value: "93%", label: "of employment in Nigeria is informal", source: "NBS Labour Force Survey, Q2 2024" },
    short: "About 93% of employment in Nigeria is informal (NBS, 2024). Let's make that work safe, paid and recorded. #EverySkillPays",
    long: "About 93% of employment in Nigeria is informal (NBS Labour Force Survey, Q2 2024).\n\nThat's the bricklayer, the cleaner, the tailor, the driver, the market runner: most of us. No contract, no record, no protection.\n\nHourpay makes that work safe, paid by the hour, and recorded, so every hour builds your reputation.",
  },
  stat_hours: {
    title: "Stat: 1 hour a week", card: { template: "stat", value: "1 hour", label: "of work a week counts as \"employed\"", source: "NBS Labour Force Survey method" },
    short: "Under the NBS method, 1 hour of work a week counts as employed. Having a job isn't the problem. Not enough hours is.",
    long: "Under the NBS Labour Force Survey method, one hour of work a week counts as employed.\n\nSo the question isn't only \"do you have a job?\" It's \"do you have enough paid hours to live?\"\n\nThat's what Hourpay is for: more shifts, more paid hours, close to home.",
  },
  build_log: {
    title: "Build log (template)", card: {template: "buildlog",ground: "paper",title: "Build log",rows: [{kind: "shipped",text: "[What we shipped]"},{kind: "learnt",text: "[What we learnt]"},{kind: "next",text: "[What's next]"}]},
    short: "Build log: this week we shipped [X]. Next: [Y]. Building Hourpay in public. #BuildInPublic",
    long: "Build log 🛠\n\nThis week we shipped:\n• [feature 1]\n• [feature 2]\n\nWhat we learnt:\n• [lesson]\n\nNext week:\n• [plan]\n\nWe're building Hourpay in public. Tell us what you'd want next. #BuildInPublic",
  },
};

/** A post from a library row (social_library: the kit, AI variants, or the built-in LIBRARY). */
export function libraryPost(p: Platform, keyOrRow: string | { key: string; short: string; long: string; card: Record<string, unknown> }) {
  const l = typeof keyOrRow === "string" ? LIBRARY[keyOrRow] : keyOrRow;
  if (!l) return null;
  const key = typeof keyOrRow === "string" ? keyOrRow : keyOrRow.key;
  const link = trackedLink(p, `library_${key}`);
  const base = p === "x" || p === "threads" ? l.short : l.long;
  const caption = fit(p, base, [], () => (p === "x" ? link : p === "instagram" || p === "tiktok" ? "Link in bio." : `Learn more: ${link}`));
  // Reels, TikTok and Shorts need a video: the row's own storyboard, else the card (each slide of a carousel) as frames.
  const { video, ...card } = l.card as Record<string, any>;
  const frames = video?.frames?.length ? video.frames
    : card.template === "carousel" ? (card.slides ?? []).map((_: unknown, i: number) => ({ card, slide: i, seconds: 3 }))
    : [{ card, seconds: 5 }, { text: "Every skill pays. Join free on Hourpay.", seconds: 2.5 }];
  return { caption, link, card, video: storyboard("library", frames, video?.voiceover ?? l.short) };
}

/** For Reels, Shorts and TikTok: frames (rendered from cards), on-screen text and a voice-over script for a filmed version. */
export function storyboard(kind: string, frames: { text?: string; card?: Record<string, unknown>; slide?: number; seconds: number }[], voiceover: string) {
  return { kind, frames, voiceover, seconds: frames.reduce((t, f) => t + f.seconds, 0), music: "Upbeat Afrobeats, royalty-free (use the platform's library)" };
}

export function customPost(p: Platform, caption: string, link?: string | null) {
  const tags = PLATFORMS[p].tags.join(" ");
  let text = caption.includes("#") || !tags ? caption : `${caption}\n\n${tags}`;
  if (captionLength(p, text) > PLATFORMS[p].limit) text = caption;
  return { caption: text, link: link ?? null, card: { template: "statement", headline: caption.split(/[.!?\n]/)[0].slice(0, 60), sub: "" } };
}
