import type { Q } from "../../db.js";
import { LIBRARY } from "./content.js";
import { contentTypeOf, hasPlaceholder, type ContentType } from "./content-types.js";
import type { GeneratedDesign } from "../ai.js";

/**
 * The Hourpay social kit (artifact "Hourpay social kit": tokens, brand book, sample posts, outreach copy) as data the
 * admin can post from, and the brand rules that every generated post or message is checked against.
 * Source of the copy: the kit's component READMEs/previews (AdPost, PidginPosts, PartnerPosts, MythFact, QuoteCard,
 * ProblemSolution, AudienceCards, BestPerson, DailyGigs, VettedOrNot) and outreach.md ("Social captions", "Pidgin content").
 */

export const AUDIENCES = ["workers", "hirers", "students", "parents", "business", "government", "partners", "everyone"] as const;
export type Audience = (typeof AUDIENCES)[number];

export interface KitPost {
  key: string; title: string; audience: Audience; language: "en" | "pcm"; pillar: string;
  short: string; long: string; card: Record<string, unknown>;
}

const TAG = "#EverySkillPays";
const st = (headline: string, sub: string) => ({ template: "statement", headline, sub });

export const KIT_POSTS: KitPost[] = [
  // AdPost: one audience, one promise, one call to action.
  { key: "kit_ad_hirers_tiler", title: "Ad · Need a tiler by Saturday?", audience: "hirers", language: "en", pillar: "AdPost",
    card: {template: "ad",ground: "kola",eyebrow: "For homes and businesses",headline: "Need a tiler by *Saturday?*",body: "See vetted, NIN-verified people near you. Pay only for the hours you approve.",button: "Post a job",stamps: [{text: "Vetted",kind: "ok"}]},
    short: `Need a tiler by Saturday? See vetted people near you, and pay only for the hours you approve. ${TAG}`,
    long: `Need a tiler by Saturday?\n\nSee vetted, NIN-verified people near you, compare their ratings, and pay only for the hours you approve. The money is held safely before work starts.\n\nPost a job in two minutes. ${TAG}` },
  { key: "kit_ad_workers_hourly", title: "Ad · Got a skill? Get paid by the hour", audience: "workers", language: "en", pillar: "AdPost",
    card: {template: "ad",ground: "paper",eyebrow: "For everyone with a skill",headline: "Got a skill? Get paid *by the hour.*",body: "Pick shifts near you, stack two or three a day, and withdraw to your own bank.",button: "Find work",stamps: [{text: "Paid hourly",kind: "paid"}]},
    short: `Got a skill? Pick paid shifts near you, by the hour. No CV needed. ${TAG}`,
    long: `Got a skill? Get paid by the hour.\n\nPick shifts near you, stack two or three a day, and withdraw to your own bank. No CV needed: your ratings and Vetted badge speak for you.\n\nJoin free. ${TAG}` },
  // MythFact
  { key: "kit_myth_degree", title: "Myth vs fact · No degree? No work.", audience: "workers", language: "en", pillar: "MythFact",
    card: {template: "myth",ground: "kola",eyebrow: "Myth vs fact",myth: "No degree? No work.",fact: "Your skill is your *CV.*",body: "A Vetted test and practical, your portfolio and your ratings prove what you can do."},
    short: `Myth: no degree, no work. Fact: your skill is your CV. A Vetted test, your portfolio and your ratings prove what you can do. ${TAG}`,
    long: `Myth: No degree? No work.\nFact: Your skill is your CV.\n\nOn Hourpay, a Vetted test and practical, your portfolio and your ratings from real hirers prove what you can do. ${TAG}` },
  // QuoteCard: the emotional truth.
  { key: "kit_quote_chance", title: "Quote · I asked for a chance", audience: "workers", language: "en", pillar: "QuoteCard",
    card: {template: "quote",ground: "ink",eyebrow: "The emotional truth",quote: "They asked for a CV. I asked for a *chance.*",sub: "On Hourpay, your skill is your CV."},
    short: `They asked for a CV. I asked for a chance. On Hourpay, your skill is your CV. ${TAG}`,
    long: `"They asked for a CV. I asked for a chance."\n\nOn Hourpay, your skill is your CV. Pick a paid shift near you, do great work, and let your ratings bring the next one. ${TAG}` },
  { key: "kit_quote_paid_late", title: "Quote · Paid next month. Or never.", audience: "workers", language: "en", pillar: "QuoteCard",
    card: {template: "quote",ground: "kola",eyebrow: "The emotional truth",quote: "I worked all day. They paid me next month. *Or never.*",sub: "On Hourpay, the money is held before you start."},
    short: `I worked all day. They paid me next month. Or never. On Hourpay, the money is held before you start. ${TAG}`,
    long: `"I worked all day. They paid me next month. Or never."\n\nOn Hourpay, the hirer funds the shift before you start, and your pay is released for the hours approved. ${TAG}` },
  // ProblemSolution
  { key: "kit_ps_who_you_know", title: "Problem → solution · Who you know", audience: "workers", language: "en", pillar: "ProblemSolution",
    card: {template: "problem",ground: "paper",problem: "Jobs travel through who you know.",answer: "A live map of jobs near you.",body: "Pay per hour is shown up front. You pick the shifts."},
    short: `The problem: jobs travel through who you know. Hourpay's answer: a live map of jobs near you, with pay per hour shown up front. ${TAG}`,
    long: `The problem: jobs travel through who you know.\nHourpay's answer: a live map of jobs near you.\n\nPay per hour is shown up front, and you pick the shifts that fit your day. ${TAG}` },
  { key: "kit_ps_paid_late", title: "Problem → solution · Paid late or never", audience: "workers", language: "en", pillar: "ProblemSolution",
    card: {template: "problem",ground: "paper",problem: "Paid late, short or not at all.",answer: "The money is held before work starts.",body: "Pay is released for approved hours, into your wallet, then your bank."},
    short: `The problem: paid late, short or not at all. Hourpay's answer: the money is held before work starts. ${TAG}`,
    long: `The problem: paid late, short or not at all.\nHourpay's answer: the money is held before work starts.\n\nPay is released for approved hours, into your wallet, then your bank. ${TAG}` },
  // AudienceCards
  { key: "kit_aud_students", title: "Audience · Students", audience: "students", language: "en", pillar: "AudienceCards",
    card: {template: "ad",ground: "paper",eyebrow: "Students",headline: "Earn between *lectures.*",body: "Shifts that fit your timetable, with work that matches your course."},
    short: `Students: earn between lectures. Shifts that fit your timetable, with work that matches your course. ${TAG}`,
    long: `Students, earn between lectures.\n\nHourpay shifts are paid by the hour, so they fit your timetable, and you can pick work that matches your course. Graduate with experience, not just a certificate. ${TAG}` },
  { key: "kit_aud_parents", title: "Audience · Parents and households", audience: "parents", language: "en", pillar: "AudienceCards",
    card: {template: "ad",ground: "ink",eyebrow: "Parents and households",headline: "Who do you trust in your *home?*",body: "A verified, rated caregiver or cleaner near you. Pay only for the hours worked."},
    short: `Who do you trust in your home? A verified, rated caregiver or cleaner near you. Pay only for the hours worked. ${TAG}`,
    long: `Who do you trust in your home?\n\nOn Hourpay every caregiver and cleaner is NIN-verified, with ratings from other families. You pay only for the hours worked, and the money is held safely until you approve. ${TAG}` },
  { key: "kit_aud_business", title: "Audience · Business owners", audience: "business", language: "en", pillar: "AudienceCards",
    card: {template: "ad",ground: "kola",eyebrow: "Business owners",headline: "Staff in hours, *not weeks.*",body: "Vetted people. No agency fees. Pay by the hour."},
    short: `Business owners: staff in hours, not weeks. Vetted people, no agency fees, pay by the hour. ${TAG}`,
    long: `Staff in hours, not weeks.\n\nPost a shift, see vetted, rated people near you, and pay only for the hours they work. No agency fees, no long contracts. ${TAG}` },
  { key: "kit_aud_artisans", title: "Audience · Artisans and labourers", audience: "workers", language: "en", pillar: "AudienceCards",
    card: {template: "ad",ground: "ochre",eyebrow: "Artisans and labourers",headline: "No more waiting at the *junction.*",body: "Gigs near you every day. Your rating brings the next job."},
    short: `No more waiting at the junction. Gigs near you every day, and your rating brings the next job. ${TAG}`,
    long: `No more waiting at the junction.\n\nHourpay shows paid gigs near you every day. Do great work, collect your ratings, and let them bring the next job. ${TAG}` },
  // BestPerson (employers)
  { key: "kit_best_person", title: "Employers · The right person, not just the nearest", audience: "hirers", language: "en", pillar: "BestPerson",
    card: {template: "points",ground: "paper",eyebrow: "For employers",title: "The right person, *not just the nearest.*",stamp: {text: "Vetted",kind: "ok"},points: [{label: "Skill match",text: "Only people with your trade"},{label: "Vetted badge",text: "Passed a test in that trade"},{label: "Trust score",text: "Ratings, rehires, finished shifts"},{label: "Close by",text: "Inside their own travel distance"}]},
    short: `The right person, not just the nearest. Hourpay matches by skill, Vetted badge, Trust Score and distance, never by who is cheapest. ${TAG}`,
    long: `The right person, not just the nearest.\n\nHourpay alerts workers in order of fit: their trade, their Vetted badge, their Trust Score from ratings and rehires, and how close they are. Never by who is cheapest.\n\nPost it. Fund it. Pick the best. ${TAG}` },
  { key: "kit_hire_four_steps", title: "Employers · Hire in four steps", audience: "hirers", language: "en", pillar: "BestPerson",
    card: {template: "steps",ground: "kola",format: "portrait",eyebrow: "Hire in four steps",title: "Post it. Fund it. *Pick the best.*",steps: ["Post the task, area, hours and rate","Fund it: the money is held, not paid","Compare offers: Vetted, ratings, Trust Score","Approve the hours, and only then they're paid"],money: 1,whatIf: "Want vetted people only? Switch it on when you choose.",button: "Post a job"},
    short: "Post it. Fund it. Pick the best. The money is held, not paid, until you approve the hours. #EverySkillPays",
    long: "Hire in four steps:\n1. Post the task, area, hours and rate\n2. Fund it: the money is held, not paid\n3. Compare offers: Vetted, ratings, Trust Score\n4. Approve the hours, and only then they're paid\n\nWant vetted people only? Switch it on when you choose. #EverySkillPays" },
  // DailyGigs (workers)
  { key: "kit_daily_gigs", title: "Workers · Let the gigs find you", audience: "workers", language: "en", pillar: "DailyGigs",
    card: {template: "ad",ground: "kola",eyebrow: "For skilled workers",headline: "Stop searching. *Let the gigs find you.*",body: "New shifts in your skills and your area come straight to your phone, every day.",button: "Turn on alerts",stamps: [{text: "New today",kind: "new"}]},
    short: `Stop searching. Let the gigs find you: new shifts in your skills and your area come straight to your phone. ${TAG}`,
    long: `Stop searching. Let the gigs find you.\n\nYour skills come first in your job feed, alerts arrive by push, chat or WhatsApp, and auto-apply can apply for you within your own rules. ${TAG}` },
  { key: "kit_daily_gigs_three_ways", title: "Workers · Three ways work reaches you", audience: "workers", language: "en", pillar: "DailyGigs",
    card: {template: "steps",ground: "paper",format: "portrait",eyebrow: "Your day on Hourpay",title: "Three ways work *reaches you.*",tickets: [{title: "Painter needed, Yaba",meta: "WhatsApp · 1.2 km away",pay: "₦2,500/hr",stamp: {text: "Alert",kind: "new"}},{title: "Ushers for a wedding",meta: "Auto-applied for you · Lekki",pay: "₦1,500/hr",stamp: {text: "Applied",kind: "paid"}},{title: "Tile a kitchen floor",meta: "Starts Sat 9:00 · Surulere",pay: "₦3,000/hr",stamp: {text: "Booked",kind: "ok"}}],steps: ["Your skills come first in your job feed","Alerts by push, chat or WhatsApp","Auto-apply within your own rules"],whatIf: "Sample jobs. Real alerts depend on shifts posted near you."},
    short: "Three ways work reaches you: your skills first in the feed, alerts by push, chat or WhatsApp, and auto-apply within your own rules. #EverySkillPays",
    long: "Three ways work reaches you on Hourpay:\n1. Your skills come first in your job feed\n2. Alerts by push, chat or WhatsApp\n3. Auto-apply within your own rules\n\nYou stay in charge: pause alerts any time. #EverySkillPays" },
  // VettedOrNot
  { key: "kit_vetted_or_not", title: "Verified or Vetted?", audience: "workers", language: "en", pillar: "VettedOrNot",
    card: {template: "compare",ground: "paper",title: "Start today. *Get ahead with Vetted.*",columns: ["Verified","Vetted"],rows: [{label: "Who",cells: ["Everyone who checks their NIN","Passed a test in that trade"]},{label: "Take jobs",cells: ["Yes, from day one","Yes, and alerted earlier"]},{label: "Proof",cells: ["Ratings from each shift","Badge and a certificate anyone can check"]},{label: "Vetted-only",cells: ["Not shown","Shown"]},{label: "How",cells: ["Sign up and add your NIN","Online test, practical, or both"]}]},
    short: `Do you need to be vetted to work? No. Verify your NIN and start today. Get vetted in your trade to get alerted earlier. ${TAG}`,
    long: `Verified or Vetted?\n\nEvery NIN-verified worker can take jobs from day one and build ratings. Pass a test in your trade to get the Vetted badge, a certificate anyone can check, earlier alerts and a place in vetted-only searches. ${TAG}` },
  // PartnerPosts
  { key: "kit_partner_companies", title: "Partners · Hire by the shift, keep the best", audience: "business", language: "en", pillar: "PartnerPosts",
    card: {template: "ad",ground: "paper",eyebrow: "For companies and employers",headline: "Hire by the shift. *Keep the best.*",body: "Post a shift, fund it upfront, pay only for approved hours. See people's work and ratings before you offer a role.",button: "Post a shift",stamps: [{text: "NIN-verified",kind: "ok"},{text: "Paid hourly",kind: "paid"}]},
    short: `Hire by the shift, keep the best. Post a shift, fund it upfront and pay only for approved hours. ${TAG}`,
    long: `Hire by the shift, keep the best.\n\nPost a shift, fund it upfront and pay only for approved hours, then offer a role to the people who proved themselves on real work. ${TAG}` },
  { key: "kit_partner_government", title: "Partners · Government: every hour counted", audience: "government", language: "en", pillar: "PartnerPosts",
    card: {template: "policy",ground: "ink",format: "link",eyebrow: "For government and agencies",claim: "Every hour worked, *counted and paid.*",body: "Pilot shift work for young people in your state, with verified reports on hours, income and skills by LGA.",stat: {value: "93%",label: "of employment in Nigeria is informal.",source: "NBS Labour Force Survey, Q2 2024"}},
    short: `93% of employment in Nigeria is informal (NBS, Q2 2024). Hourpay makes every hour worked counted and paid. Let's pilot it in your state. ${TAG}`,
    long: `93% of employment in Nigeria is informal (NBS Labour Force Survey, Q2 2024).\n\nHourpay makes every hour worked counted and paid, with verified reports on hours, income and skills by local government area. Let's pilot it in your state. ${TAG}` },
  { key: "kit_partner_students", title: "Partners · Learn what you study, get paid", audience: "students", language: "en", pillar: "PartnerPosts",
    card: {template: "ad",ground: "ochre",eyebrow: "For students",headline: "Learn what you study. *Get paid while you do.*",body: "Pick paid shifts around your lectures and build a record employers trust.",button: "Join free"},
    short: `Learn what you study, and get paid while you do. Pick paid shifts around your lectures. ${TAG}`,
    long: `Learn what you study, and get paid while you do.\n\nPick paid shifts around your lectures, in your field, and build a record employers can check. ${TAG}` },
  // PidginPosts
  { key: "kit_pcm_workers", title: "Pidgin · Wetin you sabi fit pay you", audience: "workers", language: "pcm", pillar: "PidginPosts",
    card: {template: "ad",ground: "kola",eyebrow: "For everybody wey get skill",headline: "Wetin you sabi *fit pay you.*",body: "Pick shift wey near you. Do the work. Collect your money for the hours wey dem approve.",button: "Find work",stamps: [{text: "Paid hourly",kind: "paid"}]},
    short: `Wetin you sabi fit pay you. Pick shift wey near you, do the work, collect your money for the hours wey dem approve. ${TAG}`,
    long: `Wetin you sabi fit pay you. Pick shift wey near you, do the work, collect your money for the hours wey dem approve. No CV, no long story. ${TAG}` },
  { key: "kit_pcm_hirers", title: "Pidgin · You need hand this Saturday?", audience: "hirers", language: "pcm", pillar: "PidginPosts",
    card: {template: "ad",ground: "paper",eyebrow: "For oga and madam",headline: "You need hand *this Saturday?*",body: "See verified people wey dey near you. Pay only for the hours wey you approve.",button: "Post job",stamps: [{text: "Verified",kind: "ok"}]},
    short: `You need hand this Saturday? See verified people wey dey near you, and pay only for the hours wey you approve. ${TAG}`,
    long: `Oga, madam: you need hand this Saturday? See verified people wey dey near you, and pay only for the hours wey you approve. ${TAG}` },
  { key: "kit_pcm_students", title: "Pidgin · Book don dey, experience go follow", audience: "students", language: "pcm", pillar: "PidginPosts",
    card: {template: "ad",ground: "ochre",eyebrow: "For students",headline: "Book don dey, *experience go follow.*",body: "Pick paid shift for the thing wey you dey study, around your lecture time.",button: "Join free"},
    short: `Book don dey, experience go follow. Pick paid shift for the thing wey you dey study, around your lecture time. ${TAG}`,
    long: `Book don dey, experience go follow. Pick paid shift for the thing wey you dey study, around your lecture time. ${TAG}` },
  { key: "kit_pcm_market", title: "Pidgin · Shop full? Get extra hand", audience: "business", language: "pcm", pillar: "PidginPosts",
    card: {template: "ad",ground: "paper",eyebrow: "For market and shop people",headline: "Shop full? *Get extra hand today.*",body: "Post shift for sales, loading or stock count. Pay only for the hours wey you approve.",button: "Post job",stamps: [{text: "Pay held first",kind: "paid"}]},
    short: `Shop full? Get extra hand today. Post shift for sales, loading or stock count, pay only for the hours wey you approve. ${TAG}`,
    long: `Shop full? Get extra hand today. Post shift for sales, loading or stock count, pay only for the hours wey you approve. ${TAG}` },
  { key: "kit_pcm_clean_hustle", title: "Pidgin · Na skill, na hours", audience: "everyone", language: "pcm", pillar: "PidginPosts",
    card: {template: "ad",ground: "ink",eyebrow: "Clean hustle",headline: "No be shortcut *go make you.*",body: "Na your skill. Na your hours. Na real work wey dey pay, and money wey land your own bank."},
    short: `No be shortcut go make you. Na skill, na hours, na real work wey dey pay. ${TAG}`,
    long: `No be shortcut go make you. Na skill, na hours, na real work wey dey pay. ${TAG}` },
  { key: "kit_pcm_every_skill", title: "Pidgin · Every skill get market", audience: "workers", language: "pcm", pillar: "PidginPosts",
    card: {template: "ad",ground: "kola",eyebrow: "#EverySkillPays",headline: "No be only office work *be work.*",body: "Painter, cleaner, barber, tutor, event hand: every skill get market."},
    short: `No be only office work be work. Painter, cleaner, barber, tutor, event hand: every skill get market for Hourpay. ${TAG}`,
    long: `No be only office work be work. Painter, cleaner, barber, tutor, event hand: every skill get market for Hourpay. ${TAG}` },
  { key: "kit_pcm_money_safe", title: "Pidgin · Your money dey safe", audience: "workers", language: "pcm", pillar: "PidginPosts",
    card: {template: "ad",ground: "ink",eyebrow: "#EverySkillPays",headline: "Your money dey safe *before you start work.*",body: "Na so e suppose be."},
    short: `Your money dey safe before you start work. Na so e suppose be. ${TAG}`,
    long: `Your money dey safe before you start work: the hirer don fund am. Do the work, the hours go approve, money go land your own bank. Na so e suppose be. ${TAG}` },
  // outreach.md → Social captions
  { key: "kit_cap_experience", title: "Caption · Experience shouldn't need experience", audience: "workers", language: "en", pillar: "Captions",
    card: {template: "ad",ground: "paper",eyebrow: "#EverySkillPays",headline: "Experience shouldn't *need experience.*",body: "Start with one paid shift."},
    short: `Experience shouldn't need experience. Start with one paid shift. ${TAG}`,
    long: `Experience shouldn't need experience.\n\nStart with one paid shift near you, build your ratings, and let your record bring the next job. ${TAG}` },
  { key: "kit_cap_trust", title: "Caption · Pay held before work starts", audience: "everyone", language: "en", pillar: "Captions",
    card: {template: "ad",ground: "ink",eyebrow: "#EverySkillPays",headline: "Pay held before work starts. *Released for hours approved.*",body: "That's how trust works on Hourpay."},
    short: `Pay held before work starts. Released for the hours approved. That's how trust works on Hourpay. ${TAG}`,
    long: `Pay held before work starts. Released for the hours approved.\n\nThat's how trust works on Hourpay, for the worker and the hirer. ${TAG}` },
  { key: "kit_cap_tiler_tutor", title: "Caption · From the tiler to the tutor", audience: "everyone", language: "en", pillar: "Captions",
    card: {template: "ad",ground: "kola",eyebrow: "#EverySkillPays",headline: "From the tiler to the tutor: *every skill pays.*",body: "From the usher to the data clerk."},
    short: `From the tiler to the tutor, from the usher to the data clerk: every skill pays. ${TAG}`,
    long: `From the tiler to the tutor, from the usher to the data clerk: every skill pays.\n\nPick paid shifts near you, by the hour. ${TAG}` },
  { key: "kit_cap_try_before_hire", title: "Caption · Try people on real work", audience: "business", language: "en", pillar: "Captions",
    card: {template: "ad",ground: "ochre",eyebrow: "#EverySkillPays",headline: "Try people on real work *before you hire.*",body: "One shift at a time."},
    short: `Companies: try people on real work before you hire. One shift at a time. ${TAG}`,
    long: `Companies: try people on real work before you hire.\n\nPost one shift, see their ratings and skills on the job, then offer a role to the best. ${TAG}` },
  { key: "kit_cap_honest_hours", title: "Caption · Honest hours, honest pay", audience: "everyone", language: "en", pillar: "Captions",
    card: {template: "ad",ground: "paper",eyebrow: "#EverySkillPays",headline: "Honest hours, *honest pay.*",body: "A record you can be proud of."},
    short: `Honest hours, honest pay, a record you can be proud of. ${TAG}`,
    long: `Honest hours, honest pay, a record you can be proud of.\n\nEvery shift on Hourpay adds to your ratings and your track record. ${TAG}` },
];

/** The kit's rules for anything Hourpay publishes (outreach.md "Before you send" + docs/19 §6 and §15). */
export const BRAND_RULES = `Hourpay brand rules (from the Hourpay social kit):
- Say only what is true today: on-site shifts, NIN-verified people, pay held before work starts and released for approved hours, a minimum hourly rate per skill, skill tests (Vetted badge) and training. Online/remote shifts: say "coming soon", never as live.
- Goals are goals: "our goal is millions of shifts every day". Never "the first", "the largest", "No. 1", or any user/job count.
- Approved statistics only (docs/19 §2), always with their source: 93% of employment is informal (NBS Labour Force Survey, Q2 2024); official unemployment 4.3%, youth 6.5% (NBS, Q2 2024); unemployment plus time-related underemployment 13% (NBS, Q2 2024); 1 hour of work a week counts as employed (NBS method); 60%+ of Nigerians are under 30 (National Population Commission); median age about 18 (Afrobarometer); ₦70,000 a month national minimum wage (Minimum Wage (Amendment) Act 2024). Never round up or combine them. No other numbers presented as facts; worked examples are labelled "example, not a promise".
- No competitor names. No promises of income or earnings ("earn ₦X", "guaranteed", "make money fast").
- Tone: warm, plain English (British spelling); Nigerian Pidgin only when asked, written the way people speak, never mocking. Government: formal.
- Every social post ends with #EverySkillPays (then at most three of #ShiftWork #YouthEmployment #SkillsToIncome #NaijaJobs #SIWES).
- No phone numbers, emails or addresses of people in posts. Never use real people's names or quotes.`;

/** Percentages from docs/19 §2 that may appear in copy (each with its source). */
export const APPROVED_PCTS = ["93%", "4.3%", "6.5%", "13%", "60%"];

const COMPETITORS = /\b(fiverr|upwork|people ?per ?hour|jobberman|jiji|myjobmag|indeed|linkedin jobs|taskrabbit|glovo|bolt|uber)\b/i;
/** Competitors staff track in Insights (names and handles) are checked too. */
let tracked: RegExp | null = null;
export function setCompetitorNames(names: string[]) {
  const esc = [...new Set(names.map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 3 && x !== "hourpay"))].map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*"));
  tracked = esc.length ? new RegExp(`\\b(${esc.join("|")})\\b`, "i") : null;
}
const EARNINGS = /\b(earn|make|making|get)\s+(up to\s+)?₦\s?\d|₦\s?[\d,.]+\s*(k\b)?\s*(a|per|every)\s*(day|week|month)|guarantee(d)?\s+(income|pay|job|work)|get rich|make money fast/i;
const SUPERLATIVE = /\b(the first|first ever|the largest|biggest|no\.? ?1|number one|#1)\b/i;
const CONTACT = /(\+?234|0)[789][01]\d{8}\b|[\w.+-]+@[\w-]+\.[\w.]+/;

/** Flags anything that breaks the brand rules. Empty = fine. Used on AI output and on staff-written copy. */
export function brandGuard(text: string, opts: { social?: boolean } = {}): string[] {
  const flags: string[] = [];
  if (COMPETITORS.test(text) || tracked?.test(text)) flags.push("Names a competitor");
  // Stating the legal minimum wage (₦70,000 a month) is a sourced fact, not an earnings promise.
  const forEarnings = text.split(/(?<=[.!?\n])\s+/).filter((s) => !(/minimum wage/i.test(s) && /₦\s?70,000/.test(s))).join(" ");
  if (EARNINGS.test(forEarnings)) flags.push("Sounds like an earnings promise");
  if (SUPERLATIVE.test(text)) flags.push("Claims to be first/largest");
  const pcts = (text.match(/\d+(\.\d+)?\s?%/g) ?? []).map((p) => p.replace(/\s/g, ""));
  if (pcts.some((p) => !APPROVED_PCTS.includes(p))) flags.push("Uses a statistic that isn't in the approved list (docs/19 §2)");
  if (pcts.length && !/NBS|Population Commission/i.test(text)) flags.push("Statistic without its source (e.g. NBS Labour Force Survey, Q2 2024)");
  if (/\b(online|remote) (shifts?|jobs?|work) (are|is) (live|here|available)\b/i.test(text)) flags.push("Says online shifts are live (marketing still says coming soon)");
  if (opts.social && CONTACT.test(text)) flags.push("Contains a phone number or email");
  if (opts.social && !text.includes("#EverySkillPays")) flags.push("Missing #EverySkillPays");
  return flags;
}

/** Load the kit (and the older built-in library) into social_library. Kit rows nobody has edited pick up kit updates; edited rows are kept. */
export async function seedKit(q: Q) {
  const rows: KitPost[] = [
    ...KIT_POSTS,
    ...KIT_DESIGNS,
    ...Object.entries(LIBRARY).map(([key, l]) => ({
      key, title: l.title, audience: (key === "students" ? "students" : key === "parents" ? "parents" : key === "hirers" ? "business" : "everyone") as Audience,
      language: "en" as const, pillar: key.startsWith("stat") ? "StatFigure" : key === "manifesto" ? "Manifesto" : "Library", short: l.short, long: l.long, card: l.card,
    })),
  ];
  // All in one query (a hosted database is a network trip away). clock_timestamp() keeps them in the kit's order.
  const byKey = [...new Map(rows.map((r) => [r.key, r])).values()];
  await q.query(
    `INSERT INTO social_library (key, title, audience, language, pillar, caption_short, caption_long, card, source, status, created_at)
     SELECT r->>'key', r->>'title', r->>'audience', r->>'language', r->>'pillar', r->>'short', r->>'long', r->'card', 'kit', 'active', clock_timestamp()
       FROM (SELECT r FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t(r, n) ORDER BY n) k
     ON CONFLICT (key) DO UPDATE SET title=EXCLUDED.title, audience=EXCLUDED.audience, pillar=EXCLUDED.pillar, caption_short=EXCLUDED.caption_short,
       caption_long=EXCLUDED.caption_long, card=EXCLUDED.card
     WHERE social_library.source='kit' AND social_library.edited_at IS NULL`, [JSON.stringify(byKey)]);
}

/**
 * "Generate more" without a model (dev, or AI off): recombine kit hooks and bodies for the audience into new variants.
 * Never invents claims: every sentence comes from the kit.
 */
export function remixKit(audience: Audience, language: "en" | "pcm", count: number, seed = Date.now()): Omit<KitPost, "key">[] {
  const pool = KIT_POSTS.filter((p) => p.language === language && (p.audience === audience || p.audience === "everyone" || audience === "everyone"));
  const src = pool.length ? pool : KIT_POSTS.filter((p) => p.language === language);
  const out: Omit<KitPost, "key">[] = [];
  for (let i = 0; i < count && src.length > 1; i++) {
    const a = src[(seed + i) % src.length], b = src[(seed + i * 7 + 3) % src.length];
    const hook = String((a.card as any).headline ?? a.title).replace(/\n/g, " ");
    const body = String((b.card as any).sub ?? "");
    if (!body || a === b) continue;
    out.push({
      title: `Remix · ${hook.slice(0, 48)}`, audience, language, pillar: a.pillar,
      card: st(String((a.card as any).headline ?? hook), body),
      short: `${hook} ${body} ${TAG}`.replace(/\s+/g, " "),
      long: `${hook}\n\n${body}\n\n${TAG}`,
    });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ Kit designs
// Every other post design in the kit, with its copy. Figures are only the sourced ones in docs/19 §2 (APPROVED_FIGURES).
const MISSION = "Our mission is to cut idle hours, raise professionalism and make every skill valuable, in every industry.";
const HOW_STEPS = ["Add your skills and your *hourly rate*", "Pick a paid shift *near you*", "The hirer funds it *before you start*", "Clock in, finish, *get paid* for approved hours"];
const MANIFESTO_CARD = { template: "manifesto", format: "portrait", belief: "We believe *every skill pays.*",
  lines: ["A CV is not a person. A rating is earned. A skill can be proven.", "Nobody should wait at a junction for work that never comes."], mission: MISSION };
const HOURS_CHART = { template: "hbars", ground: "paper", format: "portrait", title: "Having a job isn't the problem. *Not enough hours is.*",
  bars: [{ label: "Official unemployment", value: 4.3, display: "4.3%" }, { label: "Youth unemployment", value: 6.5, display: "6.5%" }, { label: "Unemployment + time-related underemployment", value: 13, display: "13%", strong: true }],
  note: "Under the NBS method, 1 hour of work a week counts as employed.", source: "NBS Labour Force Survey, Q2 2024" };
const MONEY_STORY = { template: "steps", ground: "paper", format: "story", eyebrow: "How it works", title: "How the *money* moves",
  steps: ["The hirer posts a shift", "The hirer funds it upfront", "Pay is *held safely*", "You clock in and do the work", "Hours approved, *pay released*"], money: 2,
  whatIf: "Something wrong? Raise a dispute and our team steps in." };
const CTA_OCHRE = { template: "ad", ground: "ochre", headline: "Find a paid shift *near you.*", body: "Free to join. No CV needed.", button: "Join Hourpay" };
const GS_SLIDES = [
  { template: "ad", ground: "kola", eyebrow: "New here?", headline: "From sign-up to *first pay* in five steps.", body: "Free to join. No CV needed." },
  { template: "bigstep", ground: "paper", n: "1", headline: "Sign up with your *phone*", body: "Your number and a one-time code. That's it." },
  { template: "bigstep", ground: "paper", n: "2", headline: "Verify with your *NIN*", body: "So hirers know you are who you say you are." },
  { template: "bigstep", ground: "paper", n: "3", headline: "Add your skills and *rate*", body: "At or above the skill's minimum, and how far you'll travel." },
  { template: "bigstep", ground: "paper", n: "4", headline: "Turn on *alerts*", body: "Push, chat or WhatsApp, or let auto-apply apply for you." },
  { template: "bigstep", ground: "ochre", n: "5", headline: "Work, clock out, *get paid*", body: "Withdraw pay for approved hours to your own bank.", button: "Join free" },
];
const STORY_SLIDES = [
  { template: "ad", ground: "kola", headline: "Having a job isn't the whole problem. *Not enough paid hours is.*", body: "Here's what we're doing about it." },
  { template: "stat", ground: "paper", value: "13%", label: "unemployment plus time-related underemployment", source: "NBS Labour Force Survey, Q2 2024" },
  { template: "steps", ground: "paper", title: "How *Hourpay* works", steps: HOW_STEPS, money: 2 },
  { template: "ad", ground: "ink", headline: "Safe for *both sides.*", body: "NIN-verified people. Pay held before work starts. Check-in and ratings on every shift.", stamps: [{ text: "NIN verified", kind: "id" }, { text: "Pay held safely", kind: "paid" }] },
  { template: "ad", ground: "ochre", headline: "Pick your first shift *today.*", body: "Free to join. No CV needed.", button: "Join Hourpay" },
];
const T = "#EverySkillPays";
const EMAIL_HEADS = [
  ["companies", "For companies", "Talent by the hour. *Ready when you are.*", "business"],
  ["government", "For government", "Verified work for young people, *by the hour.*", "government"],
  ["schools", "For universities", "Paid experience in *what they study.*", "partners"],
  ["ngos", "For non-profits", "From training to *paid work.*", "partners"],
] as const;

export const KIT_DESIGNS: KitPost[] = [
  // PitchCard
  { key: "kit_pitch_hook", title: "Pitch · Work by the hour, paid like it matters", audience: "everyone", language: "en", pillar: "PitchCard",
    card: { template: "ad", ground: "kola", eyebrow: "Shift work, made easy", headline: "Work by the hour, *paid like it matters.*", body: "Pick shifts that fit your day at a fair hourly rate, with your pay held before you start.", button: "Find a shift", stamps: [{ text: "Paid hourly", kind: "paid" }] },
    short: `Work by the hour, paid like it matters. Pick shifts that fit your day at a fair hourly rate. ${T}`,
    long: `Work by the hour, paid like it matters.\n\nPick shifts that fit your day at a fair hourly rate, with your pay held before you start. On-site shifts near you now; online shifts coming soon. ${T}` },
  { key: "kit_pitch_explainer", title: "Pitch · On-site now, online soon", audience: "everyone", language: "en", pillar: "PitchCard",
    card: {template: "steps",ground: "paper",format: "portrait",eyebrow: "How shift work works",title: "One skill. *Many shifts.*",tickets: [{code: "ON",title: "On-site shifts",meta: "Painting, cleaning, events, repairs, retail · Near you",stamp: {text: "Now",kind: "ok"}},{code: "OL",title: "Online shifts",meta: "Design, data, tutoring, support · Anywhere",stamp: {text: "Soon",kind: "new"}}],steps: ["Add your skills and your hourly rate","Pick a shift that fits your day","Get paid for the hours approved"],money: 2,whatIf: "Every skill has a minimum hourly rate on Hourpay. You set your own above it."},
    short: `On-site shifts near you now, online shifts coming soon. Paid by the hour, with your pay held before you start. ${T}`,
    long: `Shifts by the hour, at a fair rate.\n\nOn-site shifts near you are open now; online shifts are coming soon. Pay is held before you start and released for the hours approved. Every skill has a minimum hourly rate, and you set your own at or above it. ${T}` },
  // AdPost (kit layout: eyebrow, hook, button, stamps)
  { key: "kit_ad_household", title: "Ad · Help at home, by the hour", audience: "parents", language: "en", pillar: "AdPost",
    card: { template: "ad", ground: "ink", eyebrow: "For households", headline: "Help at home, *by the hour.*", body: "Verified cleaners, caregivers and nannies near you. Pay only for approved hours.", button: "Post a job", stamps: [{ text: "NIN verified", kind: "id" }, { text: "Pay held safely", kind: "paid" }] },
    short: `Help at home, by the hour. Verified cleaners, caregivers and nannies near you. ${T}`,
    long: `Help at home, by the hour.\n\nVerified cleaners, caregivers and nannies near you, with ratings from other families. You pay only for approved hours, and the money is held safely until you approve. ${T}` },
  // StatFigure (docs/19 §2 figures, each with its source on the image)
  { key: "kit_stat_hours13", title: "Stat · 13% unemployment + underemployment", audience: "everyone", language: "en", pillar: "StatFigure",
    card: { template: "stat", ground: "paper", value: "13%", label: "unemployment plus time-related underemployment", source: "NBS Labour Force Survey, Q2 2024" },
    short: `13%: unemployment plus time-related underemployment (NBS, Q2 2024). Having a job isn't the problem. Not enough hours is. ${T}`,
    long: `13% of Nigeria's labour force is unemployed or working fewer hours than they want (unemployment plus time-related underemployment, NBS Labour Force Survey, Q2 2024).\n\nHaving a job isn't the problem. Not enough hours is. ${T}` },
  { key: "kit_stat_under30", title: "Stat · 60%+ are under 30", audience: "government", language: "en", pillar: "StatFigure",
    card: { template: "stat", ground: "kola", value: "60%+", label: "of Nigerians are under 30", source: "National Population Commission" },
    short: `60%+ of Nigerians are under 30 (National Population Commission). The most energetic workforce on earth is waiting for hours. ${T}`,
    long: `More than 60% of Nigerians are under 30 (National Population Commission).\n\nThe most energetic workforce on earth is waiting for hours. Our mission is to turn skills into paid hours, close to home. ${T}` },
  { key: "kit_stat_minwage", title: "Stat · ₦70,000 minimum wage", audience: "workers", language: "en", pillar: "StatFigure",
    card: { template: "stat", ground: "paper", value: "₦70,000", label: "a month: the national minimum wage", source: "Minimum Wage (Amendment) Act 2024" },
    short: `The national minimum wage is ₦70,000 a month (Minimum Wage (Amendment) Act 2024). On Hourpay every skill has a minimum hourly rate too. ${T}`,
    long: `Nigeria's national minimum wage is ₦70,000 a month (Minimum Wage (Amendment) Act 2024).\n\nOn Hourpay, every skill has a minimum hourly rate, and you set your own at or above it. ${T}` },
  { key: "kit_stat_median_age", title: "Stat · Median age about 18", audience: "everyone", language: "en", pillar: "StatFigure",
    card: { template: "stat", ground: "ink", value: "18", label: "is about the median age in Nigeria", source: "Afrobarometer" },
    short: `The median age in Nigeria is about 18 (Afrobarometer). Young skills deserve paid hours. ${T}`,
    long: `The median age in Nigeria is about 18 (Afrobarometer).\n\nA young country needs work that fits young lives: paid by the hour, close to home, with skills that can be proven. ${T}` },
  // ChartDonut
  { key: "kit_donut_informal", title: "Chart · 93% informal (donut)", audience: "government", language: "en", pillar: "ChartDonut",
    card: { template: "donut", ground: "paper", title: "Most work in Nigeria has *no contract.*", value: "93%", slices: [{ label: "Informal", value: 93 }, { label: "The rest", value: 7 }], source: "NBS Labour Force Survey, Q2 2024" },
    short: `93% of employment in Nigeria is informal (NBS Labour Force Survey, Q2 2024). Let's make that work safe, paid and recorded. ${T}`,
    long: `93% of employment in Nigeria is informal (NBS Labour Force Survey, Q2 2024).\n\nNo contract, no record, no protection. Hourpay makes that work safe, paid by the hour and recorded, so every hour builds a reputation. ${T}` },
  // BarGraph (a worked example, labelled as one)
  { key: "kit_bars_hours_add_up", title: "Graph · What hours add up to (example)", audience: "workers", language: "en", pillar: "BarGraph",
    card: { template: "bars", ground: "paper", format: "portrait", title: "Hours add up. *An example.*", example: true,
      bars: [{ label: "2 h/day", value: 60000, display: "₦60k" }, { label: "4 h/day", value: 120000, display: "₦120k" }, { label: "6 h/day", value: 180000, display: "₦180k" }, { label: "8 h/day", value: 240000, display: "₦240k" }],
      ref: { value: 70000, label: "₦70,000 minimum wage (2024 Act)" },
      note: "Example only, not a promise: ₦1,500/hr × hours a day × 20 days. Minimum wage: Minimum Wage (Amendment) Act 2024." },
    short: `An example, not a promise: at ₦1,500/hr, 6 hours a day for 20 days comes to ₦180,000. Every hour counts. ${T}`,
    long: `Hours add up. An example, not a promise:\n\nAt ₦1,500 an hour, 6 hours a day for 20 days comes to ₦180,000. For comparison, the national minimum wage is ₦70,000 a month (Minimum Wage (Amendment) Act 2024).\n\nPick the shifts that fit your day. ${T}` },
  // HoursChart
  { key: "kit_hours_chart", title: "Graph · Not enough hours (NBS)", audience: "government", language: "en", pillar: "HoursChart",
    card: HOURS_CHART,
    short: `Official unemployment: 4.3%. Unemployment plus time-related underemployment: 13% (NBS, Q2 2024). The gap is hours. ${T}`,
    long: `Official unemployment is 4.3% (youth 6.5%). Add people working fewer hours than they want, and it's 13% (NBS Labour Force Survey, Q2 2024).\n\nUnder the NBS method, one hour of work a week counts as employed. Having a job isn't the problem. Not enough hours is. ${T}` },
  // Infographic
  { key: "kit_info_money", title: "Infographic · How the money moves (square)", audience: "everyone", language: "en", pillar: "Infographic",
    card: { template: "steps", ground: "paper", title: "How the *money* moves", steps: ["The hirer funds the shift", "Pay is held safely", "Hours approved, pay released"], money: 1, whatIf: "Something wrong? Raise a dispute and our team steps in." },
    short: `How the money moves: the hirer funds the shift, pay is held safely, and it's released for approved hours. ${T}`,
    long: `How the money moves on Hourpay:\n\n1. The hirer funds the shift before it starts\n2. The pay is held safely\n3. Hours are approved and the pay is released, to your wallet, then your bank\n\nSomething wrong? Raise a dispute and our team steps in. ${T}` },
  { key: "kit_info_money_story", title: "Infographic · How the money moves (story)", audience: "everyone", language: "en", pillar: "Infographic",
    card: MONEY_STORY,
    short: `Post, fund, hold, work, approve, pay. That's how the money moves on Hourpay. ${T}`,
    long: `How the money moves on Hourpay: the hirer posts a shift and funds it upfront. The pay is held safely. You clock in and do the work. Hours are approved and the pay is released. ${T}` },
  { key: "kit_info_vetting", title: "Infographic · How vetting works", audience: "workers", language: "en", pillar: "Infographic",
    card: { template: "steps", ground: "kola", format: "story", eyebrow: "Get vetted", title: "How *vetting* works", steps: ["Pick your trade", "Take the online test", "Hands-on trades: a practical at an approved centre", "Get your badge and certificate"], whatIf: "Not ready yet? Learn with a partner training centre first." },
    short: `How vetting works: pick your trade, take the online test, do a practical for hands-on trades, get your badge. ${T}`,
    long: `How vetting works on Hourpay:\n\n1. Pick your trade\n2. Take the online test\n3. For hands-on trades, a practical at an approved centre\n4. Get your Vetted badge and a certificate anyone can check\n\nNot ready yet? Learn with a partner training centre first. ${T}` },
  { key: "kit_info_learn_vetted_hired", title: "Infographic · Learn, vetted, hired (square)", audience: "workers", language: "en", pillar: "Infographic",
    card: {template: "steps",ground: "paper",eyebrow: "Learn · Vetted · Hired",title: "Prove it once. *Get trusted everywhere.*",steps: ["*Learn* · a skill hirers ask for, at a partner centre","*Get vetted* · online test, plus a practical for hands-on trades","*Get hired* · the badge and certificate show on your profile"]},
    short: "Prove it once. Get trusted everywhere. Learn, get vetted, get hired. #EverySkillPays",
    long: "Prove it once. Get trusted everywhere.\n\n1. Learn a skill hirers ask for, at a partner centre\n2. Get vetted: an online test, plus a practical for hands-on trades\n3. Get hired: the badge and certificate show on your profile #EverySkillPays" },
  // Comparison (categories only, never brands)
  { key: "kit_compare", title: "Comparison · The old way and ours", audience: "everyone", language: "en", pillar: "Comparison",
    card: { template: "compare", ground: "paper", format: "portrait", title: "Finding work: *the old way and ours*", columns: ["Job boards", "WhatsApp groups", "Hourpay"],
      rows: [{ label: "Apply", cells: ["CV and cover letter", "Who you know", "Tap \"I can do this\""] }, { label: "Proof", cells: ["Certificates", "Word of mouth", "Vetted badge + ratings"] },
        { label: "Pay", cells: ["Monthly, if hired", "Cash, sometimes late", "Held first, by the hour"] }, { label: "Where", cells: ["Anywhere", "Wherever you hear", "Near you, on a map"] },
        { label: "Trust", cells: ["Unverified adverts", "Strangers", "NIN-verified, check-in"] }] },
    short: `Job boards want a CV. WhatsApp groups want who you know. Hourpay wants your skill: tap "I can do this", paid by the hour. ${T}`,
    long: `Finding work, the old way and ours.\n\nJob boards: a CV, a cover letter, and pay monthly if you're hired.\nWhatsApp groups: who you know, and cash that sometimes comes late.\nHourpay: tap "I can do this", prove your skill with a Vetted badge and ratings, and get paid by the hour, with the money held first. ${T}` },
  // Manifesto (pinned post)
  { key: "kit_manifesto", title: "Manifesto · Pinned post", audience: "everyone", language: "en", pillar: "Manifesto",
    card: MANIFESTO_CARD,
    short: `We believe every skill pays. A CV is not a person. A rating is earned. A skill can be proven. ${T}`,
    long: `We believe every skill pays.\n\nA CV is not a person. A rating is earned. A skill can be proven. Nobody should wait at a junction for work that never comes.\n\n${MISSION} ${T}` },
  // PledgeCard
  { key: "kit_pledge", title: "Pledge · I'm not unemployed. I'm skilled.", audience: "workers", language: "en", pillar: "PledgeCard",
    card: { template: "pledge", ground: "kola", format: "portrait", identity: "I'm not unemployed. *I'm skilled.*", fields: ["Name", "My skills", "Area"],
      pledge: "I pledge to do honest work, by the hour, and to lift others with me.", ask: "Share your skill card and tag 3 people who should be paid for theirs." },
    short: `I'm not unemployed. I'm skilled. Take the pledge: share your skill card and tag 3 people who should be paid for theirs. ${T}`,
    long: `I'm not unemployed. I'm skilled.\n\nTake the pledge: fill in your skill card, share it, and tag 3 people who should be paid for theirs. Na we dey build am. ${T}` },
  { key: "kit_countdown_30", title: "Countdown · T-30 (sample)", audience: "everyone", language: "en", pillar: "CountdownCard",
    card: {template: "launch",use: "sample",ground: "kola",days: 30,eyebrow: "T-30 · Announcement",line: "In 30 days, *every skill pays.*",ask: "Join the waitlist"},
    short: "In 30 days, every skill pays. #EverySkillPays",
    long: "In 30 days, every skill pays. #EverySkillPays" },
  { key: "kit_countdown_19", title: "Countdown · T-19 (sample)", audience: "everyone", language: "en", pillar: "CountdownCard",
    card: {template: "launch",use: "sample",ground: "paper",days: 19,eyebrow: "T-19 · Data",line: "1 hour of work a week counts as employed. *Is that enough?*",ask: "Follow for launch",source: "NBS Labour Force Survey method"},
    short: "1 hour of work a week counts as employed. Is that enough? #EverySkillPays",
    long: "1 hour of work a week counts as employed. Is that enough? #EverySkillPays" },
  { key: "kit_countdown_1", title: "Countdown · T-1 (sample)", audience: "everyone", language: "en", pillar: "CountdownCard",
    card: {template: "launch",use: "sample",ground: "ochre",days: 1,eyebrow: "T-1 · Tomorrow",line: "Set your alarm. *8am.*",ask: "Follow for launch"},
    short: "Set your alarm. 8am. #EverySkillPays",
    long: "Set your alarm. 8am. #EverySkillPays" },
  // PolicyCard (1200 × 628)
  { key: "kit_policy", title: "Policy · It is hours (link card)", audience: "government", language: "en", pillar: "PolicyCard",
    card: { template: "policy", ground: "paper", format: "link", eyebrow: "For policymakers", claim: "Nigeria's problem is not only jobs. *It is hours.*",
      body: "Our mission is to make every hour of work visible, verified and paid, and to report it by local government area.",
      stat: { value: "13%", label: "unemployment plus time-related underemployment", source: "NBS Labour Force Survey, Q2 2024" } },
    short: `Nigeria's problem is not only jobs. It is hours. 13% are unemployed or short of hours (NBS, Q2 2024). ${T}`,
    long: `Nigeria's problem is not only jobs. It is hours.\n\n13% of the labour force is unemployed or working fewer hours than they want (NBS Labour Force Survey, Q2 2024). Our mission is to make every hour of work visible, verified and paid, and to report hours worked, income earned and skills vetted by local government area. ${T}` },
  // SkillSpotlight (kit version; the live one with job counts is Create → Skill spotlight)
  { key: "kit_spot_tiler", title: "Skill spotlight · Tiler", audience: "workers", language: "en", pillar: "SkillSpotlight",
    card: { template: "spotlight", ground: "paper", format: "portrait", code: "TL", skill: "Tiler", work: ["Floor and wall tiling", "Cutting, levelling, spacing", "Grouting and a clean finish"],
      vetted: "An online test, then a practical at an approved centre.", button: "See tiling jobs", stamp: { text: "Paid hourly", kind: "paid" } },
    short: `Skill spotlight: Tiler. Floors, walls, a clean finish. Get vetted with an online test and a practical. ${T}`,
    long: `Skill spotlight: Tiler.\n\nThe work: floor and wall tiling; cutting, levelling and spacing; grouting and a clean finish.\nGet vetted: an online test, then a practical at an approved centre. ${T}` },
  { key: "kit_spot_bricklayer", title: "Skill spotlight · Bricklayer", audience: "workers", language: "en", pillar: "SkillSpotlight",
    card: {template: "spotlight",ground: "paper",format: "portrait",code: "BR",skill: "Bricklayer",work: ["Blocks and foundations","Plastering","Clean, level courses"],vetted: "Online test + practical.",button: "See bricklayer jobs",stamp: {text: "Vetted",kind: "ok"}},
    short: "Skill spotlight: Bricklayer. Blocks, foundations, plastering. Get vetted with an online test and a practical. #EverySkillPays",
    long: "Skill spotlight: Bricklayer.\n\nThe work: blocks, foundations, plastering.\nGet vetted: an online test, then a practical at an approved centre. #EverySkillPays" },
  { key: "kit_spot_caregiver", title: "Skill spotlight · Caregiver", audience: "workers", language: "en", pillar: "SkillSpotlight",
    card: { template: "spotlight", ground: "kola", format: "portrait", code: "CG", skill: "Caregiver", work: ["Company and daily routines", "Meals and medicines on time", "Safe moving and bathing"],
      vetted: "An online test, a practical, and extra checks for work in homes.", button: "See care jobs", stamp: { text: "Extra checks", kind: "id" } },
    short: `Skill spotlight: Caregiver. Care families can trust, with extra checks for work in homes. ${T}`,
    long: `Skill spotlight: Caregiver.\n\nThe work: company and daily routines; meals and medicines on time; safe moving and bathing.\nGet vetted: an online test, a practical, and extra checks for work in homes. ${T}` },
  // VettedCertificate (always a sample) + the reasons
  { key: "kit_cert_sample", title: "Vetted · Sample certificate", audience: "workers", language: "en", pillar: "VettedCertificate",
    card: { template: "certificate", ground: "ochre", trade: "Electrician", name: "Sample Name", number: "HP-V-000000" },
    short: `Your skill, proven. Get vetted in your trade and earn a Hourpay certificate anyone can check. ${T}`,
    long: `Your skill, proven. Get vetted in your trade (online, at an approved centre, or both) and earn a Hourpay certificate anyone can check. Hirers trust a test, and vetted workers are alerted earlier for new jobs. ${T}` },
  { key: "kit_cert_reasons", title: "Vetted · Why get vetted", audience: "workers", language: "en", pillar: "VettedCertificate",
    card: {template: "steps",ground: "ink",eyebrow: "Why get vetted",title: "Your skill, *proven.*",steps: ["Hirers trust a test, not a promise","You're alerted earlier for new jobs","Share a certificate anyone can check","Ratings plus a badge: your career on record"],whatIf: "Test online, at an approved centre, or both, depending on the trade."},
    short: `Why get vetted? A badge hirers trust, a certificate anyone can check, and earlier alerts for new jobs. ${T}`,
    long: `Why get vetted on Hourpay?\n\n· A badge hirers trust\n· A certificate anyone can check\n· Earlier alerts for new jobs\n· A place in vetted-only searches\n\nTake the test online, at an approved centre, or both. ${T}` },
  // Carousels
  { key: "kit_carousel_hours", title: "Carousel · Not enough hours (5 slides)", audience: "everyone", language: "en", pillar: "Carousel",
    card: { template: "carousel", format: "portrait", slides: STORY_SLIDES },
    short: `Having a job isn't the whole problem. Not enough paid hours is. Swipe to see what we're doing about it. ${T}`,
    long: `Having a job isn't the whole problem. Not enough paid hours is.\n\n13% of the labour force is unemployed or short of hours (NBS Labour Force Survey, Q2 2024). Swipe to see how Hourpay works, how both sides stay safe, and how to pick your first shift. ${T}` },
  { key: "kit_carousel_getting_started", title: "Carousel · Getting started (6 slides)", audience: "workers", language: "en", pillar: "GettingStarted",
    card: { template: "carousel", format: "portrait", slides: GS_SLIDES },
    short: `New here? From sign-up to first pay in five steps. Free to join, no CV needed. ${T}`,
    long: `New here? From sign-up to first pay in five steps: sign up with your phone, verify with your NIN, add your skills and rate, turn on alerts, then work, clock out and get paid. Free to join, no CV needed. ${T}` },
  { key: "kit_carousel_cv", title: "Carousel · Your skill is your CV (5 slides)", audience: "workers", language: "en", pillar: "Carousel",
    card: {template: "carousel",format: "portrait",slides: [{template: "ad",ground: "kola",eyebrow: "#EverySkillPays",headline: "Your skill is your *CV.*",body: "How hourly work changes everything."},{template: "stat",ground: "paper",value: "93%",label: "of work in Nigeria is informal. No contract, no record, no proof of skill.",source: "NBS Labour Force Survey, Q2 2024"},{template: "steps",ground: "paper",eyebrow: "How it works",title: "Four steps. *No paperwork.*",steps: ["Add your skills and your rate","Pick shifts near you","Clock in, do great work","Get paid for every approved hour"],money: 3},{template: "ad",ground: "ink",eyebrow: "Safe for both sides",headline: "The money is held *before* work starts.",body: "The hirer funds the job. Hourpay holds it. You're paid when the hours are approved.",stamps: [{text: "NIN verified",kind: "id"},{text: "Pay held",kind: "paid"}]},{template: "ad",ground: "ochre",eyebrow: "Your next shift",headline: "Find paid work *near you.*",body: "Free to join. No CV needed.",button: "Get started"}]},
    short: "Your skill is your CV. Swipe to see how hourly work changes everything. #EverySkillPays",
    long: "Your skill is your CV.\n\n93% of work in Nigeria is informal: no contract, no record, no proof of skill (NBS Labour Force Survey, Q2 2024). On Hourpay: add your skills and rate, pick shifts near you, do great work, and get paid for every approved hour. The money is held before work starts. #EverySkillPays" },
  // BuildLog (fill in before posting)
  { key: "kit_buildlog", title: "Build log · Friday card (fill in)", audience: "everyone", language: "en", pillar: "BuildLog",
    card: { template: "buildlog", ground: "paper", format: "portrait", title: "Build log", rows: [{ kind: "shipped", text: "[What we shipped]" }, { kind: "broke", text: "[What broke, honestly]" }, { kind: "learnt", text: "[What we learnt]" }, { kind: "next", text: "[What's next]" }] },
    short: `Build log: this week we shipped [X]. Broke: [Y]. Next: [Z]. Building Hourpay in public. #BuildInPublic ${T}`,
    long: `Build log 🛠\n\nShipped: [what we shipped]\nBroke: [what broke]\nLearnt: [what we learnt]\nNext: [what's next]\n\nWe're building Hourpay in public. #BuildInPublic ${T}` },
  // ShiftDiariesCover (story; film with the worker's written consent)
  { key: "kit_diaries_cover", title: "Shift Diaries · Episode cover (fill in)", audience: "workers", language: "en", pillar: "ShiftDiariesCover",
    card: { template: "diaries", ground: "ink", format: "story", episode: "Ep. [N]", title: "A day as a [trade] in [area]",
      moments: [{ time: "[07:30]", text: "[Arrive and check in]" }, { time: "[10:00]", text: "[The main job]" }, { time: "[13:00]", text: "[Break]" }, { time: "[16:00]", text: "[Clock out, hours approved]" }] },
    short: `Shift Diaries: a day as a [trade] in [area]. A real shift, real hours. ${T}`,
    long: `Shift Diaries, episode [N]: a day as a [trade] in [area]. A real shift, filmed with the worker's consent. ${T}` },
  // BannerImage (profile headers: download, don't post)
  { key: "kit_banner_x", title: "Banner · X header (1500 × 500)", audience: "everyone", language: "en", pillar: "BannerImage",
    card: { template: "banner", ground: "kola", format: "banner", use: "profile", headline: "Every skill *pays.*", body: "Paid shifts near you, by the hour.",
      tickets: [{ code: "US", title: "Event usher", meta: "Paid hourly" }, { code: "TL", title: "Tiler", meta: "Paid hourly" }], stamps: [{ text: "NIN verified", kind: "id" }, { text: "Paid hourly", kind: "paid" }] },
    short: `Every skill pays. ${T}`, long: `Every skill pays. Paid shifts near you, by the hour. ${T}` },
  { key: "kit_banner_linkedin", title: "Banner · LinkedIn header (1584 × 396)", audience: "everyone", language: "en", pillar: "BannerImage",
    card: { template: "banner", ground: "kola", format: "linkedin", use: "profile", headline: "Every skill *pays.*", body: "Shift work by the hour, for every skill.",
      tickets: [{ code: "US", title: "Event usher", meta: "Paid hourly" }, { code: "DC", title: "Data clerk", meta: "Paid hourly" }] },
    short: `Every skill pays. ${T}`, long: `Every skill pays. Shift work by the hour, for every skill. ${T}` },
  { key: "kit_banner_facebook", title: "Banner · Facebook cover (851 × 315)", audience: "everyone", language: "en", pillar: "BannerImage",
    card: { template: "banner", ground: "kola", format: "fbcover", use: "profile", headline: "Every skill *pays.*", body: "Paid shifts near you." },
    short: `Every skill pays. ${T}`, long: `Every skill pays. Paid shifts near you, by the hour. ${T}` },
  // EmailKit headers (for outreach emails, not social)
  ...EMAIL_HEADS.map(([k, eyebrow, headline, audience]) => ({
    key: `kit_email_${k}`, title: `Email header · ${eyebrow}`, audience: audience as Audience, language: "en" as const, pillar: "EmailKit",
    card: { template: "emailhead", ground: "kola", format: "email", use: "email", eyebrow, headline },
    short: `${headline.replace(/\*/g, "")} ${T}`, long: `${headline.replace(/\*/g, "")} ${T}`,
  })),
  // JobPostCard sample (the real one is posted every morning from live jobs)
  { key: "kit_sample_jobs", title: "Daily jobs · Sample layout", audience: "workers", language: "en", pillar: "JobPostCard",
    card: { template: "jobs", sample: true, use: "sample", total: 8, jobs: [{ title: "Event ushers for a wedding", area: "Lekki Phase 1", pay: "₦1,500/hr", when: "Sat", hours: "8h/day" }, { title: "Tile kitchen floor and walls", area: "Yaba", pay: "₦2,000/hr", when: "Mon", hours: "6h/day · 2 days" }, { title: "Caregiver for an elderly mother", area: "Surulere", pay: "₦1,800/hr", when: "Tue", hours: "6h/day · 5 days" }] },
    short: `Sample layout: the autopilot posts real open jobs every morning. ${T}`, long: `Sample layout: the autopilot posts real open jobs every morning. ${T}` },
  // Video (Reels, TikTok, Shorts): storyboards made of kit cards and text frames
  { key: "kit_video_anthem", title: "Video · Anthem: every skill pays", audience: "everyone", language: "en", pillar: "Video",
    card: { ...MANIFESTO_CARD, video: { frames: [
      { text: "The hands that lay the bricks.", seconds: 2.5 }, { text: "The voice that calms a crying child.", seconds: 2.5 }, { text: "The student who fixes your laptop between lectures.", seconds: 3 },
      { text: "A CV is not a person.", seconds: 2 }, { text: "A skill can be proven.", seconds: 2 }, { card: MANIFESTO_CARD, seconds: 4 }],
      voiceover: `The hands that lay the bricks. The voice that calms a crying child. The student who fixes your laptop between lectures. A CV is not a person. A skill can be proven. We believe every skill pays. ${MISSION}` } },
    short: `The hands that lay the bricks. The voice that calms a crying child. We believe every skill pays. ${T}`,
    long: `The hands that lay the bricks. The voice that calms a crying child. The student who fixes your laptop between lectures.\n\nWe believe every skill pays. ${T}` },
  { key: "kit_video_money", title: "Video · How the money moves", audience: "everyone", language: "en", pillar: "Video",
    card: { ...MONEY_STORY, video: { frames: [
      { text: "Worked all day. Paid next month. Or never?", seconds: 3 }, { card: MONEY_STORY, seconds: 6 },
      { text: "Pay held before work starts. Released for hours approved.", seconds: 3 }, { card: CTA_OCHRE, seconds: 3 }],
      voiceover: "Worked all day and paid next month, or never? On Hourpay the hirer funds the shift before it starts. The pay is held safely, and it's released for the hours approved. Find a paid shift near you." } },
    short: `Worked all day, paid next month, or never? Not on Hourpay: the pay is held before you start. ${T}`,
    long: `Worked all day and paid next month, or never? On Hourpay the hirer funds the shift before it starts, the pay is held safely, and it's released for the hours approved. ${T}` },
  { key: "kit_video_getting_started", title: "Video · Getting started in five steps", audience: "workers", language: "en", pillar: "Video",
    card: { ...GS_SLIDES[0], format: "story", video: { frames: GS_SLIDES.map((s) => ({ card: { ...s, format: "story" }, seconds: 3 })),
      voiceover: "New here? Sign up with your phone. Verify with your NIN. Add your skills and your rate. Turn on alerts. Then work, clock out and get paid for approved hours." } },
    short: `New here? Five steps from sign-up to first pay. ${T}`,
    long: `New here? Sign up with your phone, verify with your NIN, add your skills and rate, turn on alerts, then work, clock out and get paid. Free to join. ${T}` },
  { key: "kit_video_hours", title: "Video · Not enough hours", audience: "everyone", language: "en", pillar: "Video",
    card: { ...HOURS_CHART, video: { frames: [
      { text: "Under the NBS method, 1 hour of work a week counts as employed.", seconds: 3.5 }, { card: HOURS_CHART, seconds: 5 },
      { text: "Having a job isn't the problem. Not enough hours is.", seconds: 3 }, { card: CTA_OCHRE, seconds: 3 }],
      voiceover: "Under the NBS method, one hour of work a week counts as employed. Official unemployment is 4.3 percent. Add people short of hours and it's 13 percent. Having a job isn't the problem. Not enough hours is. Find a paid shift near you." } },
    short: `1 hour of work a week counts as employed. Unemployment plus underemployment: 13% (NBS, Q2 2024). ${T}`,
    long: `Under the NBS method, one hour of work a week counts as employed. Official unemployment is 4.3%; add people short of hours and it's 13% (NBS Labour Force Survey, Q2 2024). Having a job isn't the problem. Not enough hours is. ${T}` },
];

// ------------------------------------------------------------------------------------------- Designs by content type
// "Generate" with a content type: Claude writes the words (GeneratedDesign) and these build the card, so the design is
// always on-brand and every figure comes from the approved list below.

const kitCard = (key: string) => KIT_DESIGNS.find((d) => d.key === key)!.card as Record<string, any>;
/** The only figures a stat card can show (docs/19 §2), each with its source. */
export const STAT_FIGURES: Record<string, { value: string; label: string; source: string }> = {
  informal_93: { value: "93%", label: "of employment in Nigeria is informal", source: "NBS Labour Force Survey, Q2 2024" },
  unemployment_4_3: { value: "4.3%", label: "official unemployment rate", source: "NBS Labour Force Survey, Q2 2024" },
  youth_6_5: { value: "6.5%", label: "youth unemployment rate", source: "NBS Labour Force Survey, Q2 2024" },
  hours_13: { value: "13%", label: "unemployment plus time-related underemployment", source: "NBS Labour Force Survey, Q2 2024" },
  one_hour: { value: "1 hour", label: "of work a week counts as \"employed\"", source: "NBS Labour Force Survey method" },
  under_30: { value: "60%+", label: "of Nigerians are under 30", source: "National Population Commission" },
  median_18: { value: "18", label: "is about the median age in Nigeria", source: "Afrobarometer" },
  min_wage: { value: "₦70,000", label: "a month: the national minimum wage", source: "Minimum Wage (Amendment) Act 2024" },
};
/** The charts a generated chart can be built on (their data is fixed; only the title is new). */
const CHART_FIGURES: Record<string, string> = { informal_93: "kit_donut_informal", hours_13: "kit_hours_chart", min_wage: "kit_bars_hours_add_up" };
export const figuresFor = (type: string) =>
  type === "stat" ? Object.entries(STAT_FIGURES).map(([k, f]) => `${k}: ${f.value} ${f.label} (${f.source})`)
  : type === "chart" ? Object.keys(CHART_FIGURES).map((k) => `${k}: ${STAT_FIGURES[k].value} ${STAT_FIGURES[k].label} (${STAT_FIGURES[k].source})${k === "min_wage" ? " — a worked example of hours × ₦1,500, labelled as an example" : ""}`)
  : [];

const GROUNDS = ["kola", "ink", "paper", "ochre"] as const;
const clip = (s: string, n: number) => (s ?? "").trim().slice(0, n);
const initials = (s: string) => s.split(/\s+/).map((w) => w[0] ?? "").join("").slice(0, 2).toUpperCase() || "HP";

/** Build the card for a generated design. Returns null if the design is missing what its type needs. */
export function buildDesign(type: ContentType, g: GeneratedDesign, i = 0): Record<string, unknown> | null {
  const ground = GROUNDS[i % GROUNDS.length];
  const head = clip(g.headline, 90), body = clip(g.body, 160), items = (g.items ?? []).map((x) => clip(x, 70)).filter(Boolean);
  const base = { contentType: type };
  switch (type) {
    case "promo":
      return head ? { ...base, template: "ad", ground, eyebrow: clip(g.eyebrow, 30) || undefined, headline: head, body, button: clip(g.button, 24) || "Join Hourpay" } : null;
    case "quote":
      return head ? { ...base, template: "statement", headline: head.replace(/\*/g, ""), sub: body } : null;
    case "brand":
      return head ? { ...base, template: "manifesto", format: "portrait", belief: head, lines: items.slice(0, 3), mission: kitCard("kit_manifesto").mission } : null;
    case "stat": {
      const f = STAT_FIGURES[g.figure?.trim()];
      return f ? { ...base, template: "stat", ground: i % 2 ? "kola" : "paper", ...f } : null;
    }
    case "chart": {
      const k = CHART_FIGURES[g.figure?.trim()];
      return k && head ? { ...base, ...kitCard(k), title: head } : null;
    }
    case "howto":
      return head && items.length >= 3 ? { ...base, template: "steps", ground: i % 2 ? "kola" : "paper", format: "portrait", eyebrow: clip(g.eyebrow, 30) || undefined, title: head, steps: items.slice(0, 5), whatIf: body || undefined } : null;
    case "carousel": {
      const s = (g.slides ?? []).filter((x) => x.headline?.trim()).slice(0, 7);
      if (s.length < 3) return null;
      const slides = s.map((x, n) =>
        n === 0 ? { template: "ad", ground: "kola", eyebrow: clip(g.eyebrow, 30) || undefined, headline: clip(x.headline, 90), body: clip(x.body, 140) }
        : n === s.length - 1 ? { template: "ad", ground: "ochre", headline: clip(x.headline, 90), body: clip(x.body, 140), button: clip(g.button, 24) || "Join Hourpay" }
        : { template: "bigstep", ground: "paper", n: String(n), headline: clip(x.headline, 90), body: clip(x.body, 140) });
      return { ...base, template: "carousel", format: "portrait", slides };
    }
    case "video": {
      const frames = (g.frames ?? []).map((t) => clip(t, 80)).filter(Boolean).slice(0, 5);
      if (frames.length < 2 || !head) return null;
      const card = { template: "ad", ground, headline: head, body, button: clip(g.button, 24) || "Join Hourpay" };
      return { ...base, ...card, video: { frames: [
        ...frames.slice(0, -1).map((text) => ({ text, seconds: 3 })), { card, seconds: 5 }, { text: frames[frames.length - 1], seconds: 3 },
        { card: { template: "ad", ground: "ochre", headline: "Find a paid shift *near you.*", body: "Free to join. No CV needed.", button: "Join Hourpay" }, seconds: 3 },
      ], voiceover: clip(g.voiceover, 600) || frames.join(" ") } };
    }
    case "story": {
      const skill = clip(g.skill, 30);
      return skill && items.length ? { ...base, template: "spotlight", ground: i % 2 ? "kola" : "paper", format: "portrait", code: initials(skill), skill, work: items.slice(0, 3),
        vetted: body || "An online test; hands-on trades add a practical at an approved centre.", button: clip(g.button, 24) || "See jobs", stamp: { text: "Paid hourly", kind: "paid" } } : null;
    }
    case "asset": {
      if (!head) return null;
      const email = /email/i.test(g.button ?? "");
      return email ? { ...base, template: "emailhead", ground: "kola", format: "email", use: "email", eyebrow: clip(g.eyebrow, 30) || "Hourpay", headline: clip(head, 50) }
        : { ...base, template: "banner", ground: "kola", format: "banner", use: "profile", headline: clip(head, 50), body: clip(body, 80) || undefined };
    }
    default: return null;
  }
}

/**
 * "Generate" without a model: variants of the kit's own designs of that type (a new colour, and for single cards the
 * other shape). Every word and figure comes from the kit; staff's description can't be applied without Claude.
 */
export function remixDesigns(type: ContentType, audience: Audience, language: "en" | "pcm", count: number, seed = Date.now()): Omit<KitPost, "key">[] {
  if (type === "promo" || type === "quote") {
    const r = remixKit(audience, language, count, seed);
    if (r.length) return r.map((p) => ({ ...p, card: { ...p.card, contentType: type } }));
  }
  const all = [...KIT_DESIGNS, ...KIT_POSTS].filter((p) => contentTypeOf(p.card, p.pillar) === type && !hasPlaceholder(p.card, p.short, p.long) && (type === "asset" || ((p.card as any).use ?? "post") === "post"));
  const mine = all.filter((p) => p.language === language && (p.audience === audience || p.audience === "everyone" || audience === "everyone"));
  const pool = mine.length ? mine : all;
  const out: Omit<KitPost, "key">[] = [];
  for (let i = 0; i < count && pool.length; i++) {
    const src = pool[(seed + i) % pool.length];
    const c = src.card as Record<string, any>;
    const ground = GROUNDS[(seed + i + 1) % GROUNDS.length];
    const recolour = (x: any) => (x.ground && x.ground !== ground ? { ...x, ground } : x);
    const card = c.template === "carousel" ? { ...c, slides: c.slides.map((s: any, n: number) => (n === 0 ? recolour(s) : s)) }
      : c.video ? { ...recolour(c), video: c.video } : recolour(c);
    out.push({ title: `Variant · ${src.title.replace(/^[^·]+·\s*/, "")}`.slice(0, 120), audience, language, pillar: src.pillar, short: src.short, long: src.long, card: { ...card, contentType: type } });
  }
  return out;
}
