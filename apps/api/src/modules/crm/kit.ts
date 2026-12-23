/**
 * CRM starter content, taken from the Hourpay social kit's outreach copy (outreach.md: emails per audience, follow-up,
 * LinkedIn, WhatsApp, SMS, community and campus messages, the two-minute pitch and "questions partners ask").
 * The kit's [brackets] are {{merge fields}} here, so nothing goes out half-filled: a message with an unfilled field
 * is skipped, not sent. Automation-friendly wording replaces "[day]" with "in the next week".
 */

export interface KitTemplate { key: string; channel: "email" | "sms" | "whatsapp" | "call" | "linkedin"; audience: string; name: string; subject?: string; body: string }

const SIGN = `Kind regards,\n{{senderName}}\n{{senderPosition}}, Hourpay\n{{senderPhone}} · {{senderEmail}} · {{website}}`;
const NO_THANKS = `If you'd rather not hear from us, just reply "no thanks" and we won't write again.`;

export const KIT_TEMPLATES: KitTemplate[] = [
  // ---- Email (outreach.md → Email)
  { key: "email_intro_employer", channel: "email", audience: "employer", name: "Intro · companies and employers",
    subject: "Fill your next shift in hours, not weeks",
    body: `Dear {{firstName}},\n\nI'm {{senderName}}, {{senderPosition}} at Hourpay. We help businesses like {{orgName}} fill short-term and seasonal work with verified people, paid by the hour.\n\nYou post a shift (a stock count, an event, a weekend of retail cover, a site clean-up) and fund it before work starts. Verified workers nearby pick it, clock in and out on the app, and you pay only for the hours you approve. No agency markup, no long contracts.\n\nIt's also a simple way to find your next hires: you see people's ratings and skills on real work before you offer a role, and students on placement can take shifts in what they study.\n\nCould we have 20 minutes in the next week to see where shifts could help {{orgName}}?\n\n${SIGN}\n\n${NO_THANKS}` },
  { key: "email_intro_government", channel: "email", audience: "government", name: "Proposal · government ministries and agencies (formal)",
    subject: "Proposal: verified hourly work for young people in {{state}}",
    body: `Dear {{name}},\n\nPartnership proposal: shift-based employment for young people\n\nI write on behalf of Hourpay to propose a partnership with {{orgName}} on youth employment and skills.\n\nHourpay is a shift-work platform. Employers in every sector post shifts and fund them before work starts; verified young people pick them, work by the hour and are paid for the hours approved. Every shift is recorded, so the programme produces verifiable figures: hours worked, income earned and skills proven, by local government area.\n\nWe believe this supports your objectives in three ways:\n\n1. Jobs within reach: short, paid shifts lower the barrier for young people who are told they lack experience.\n2. Skills that pay: skill tests, training and ratings turn what people know into income and a record employers trust.\n3. Productive alternatives: visible, honest work as a real path to success.\n\nWe propose a three-month pilot in {{state}}, with public institutions and partner employers posting shifts, and a monthly report to {{orgName}}. We would be glad to present the platform at your convenience.\n\nYours faithfully,\n{{senderName}}\n{{senderPosition}}, Hourpay\n{{senderPhone}} · {{senderEmail}}\n\n${NO_THANKS}` },
  { key: "email_intro_ngo", channel: "email", audience: "ngo", name: "Intro · non-profits and development partners",
    subject: "Turning your skills programmes into paid work",
    body: `Dear {{firstName}},\n\nYour work at {{orgName}} trains people with real skills. Hourpay helps that training become paid work.\n\nHourpay is a shift-work platform: employers post paid shifts by the hour, and verified people near them take them. Your graduates can join free, prove their skills through tests and ratings, and build a track record with every shift. Pay is held before work starts, so they're protected from being cheated.\n\nWe'd love to explore:\n- a pathway from your programmes into paid shifts;\n- shared reporting on hours worked and income earned by your participants;\n- joint outreach in {{state}}.\n\nWould you have time for a call in the next week?\n\nWarm regards,\n{{senderName}}\n{{senderPosition}}, Hourpay\n{{senderPhone}} · {{senderEmail}}\n\n${NO_THANKS}` },
  { key: "email_intro_university", channel: "email", audience: "university", name: "Intro · universities, polytechnics and colleges",
    subject: "Paid, verified experience for your students (SIWES and beyond)",
    body: `Dear {{name}},\n\nMany of your students want experience in what they study but struggle to find placements. Hourpay offers paid, verified shifts that fit around lectures: in offices, events, labs, retail, construction and the trades.\n\nEvery shift is logged with hours, ratings and the skills used, so students build a record they can show employers, and your career office can see the experience they gain. We'd welcome the chance to:\n- introduce Hourpay to students through your career and SIWES offices;\n- post campus shifts for your own departments;\n- connect your industry partners to students by the hour.\n\nMay we arrange a short meeting with your career office this month?\n\nYours sincerely,\n{{senderName}}\n{{senderPosition}}, Hourpay\n{{senderPhone}} · {{senderEmail}}\n\n${NO_THANKS}` },
  { key: "email_intro_training", channel: "email", audience: "training", name: "Intro · training providers",
    subject: "Your graduates, hired by the hour on Hourpay",
    body: `Dear {{firstName}},\n\nHourpay is a shift-work platform where verified people pick paid shifts near them, by the hour. Training partners list their courses on Hourpay, learners pay through the app with the fee held until the course is complete, and graduates go straight on to get vetted and find paid shifts in their trade.\n\nPartners can also post shifts for their own graduates first, and see how many of them go on to paid work.\n\nCould we show you the partner console in a 20-minute call in the next week?\n\n${SIGN}\n\n${NO_THANKS}` },
  { key: "email_intro_community", channel: "email", audience: "community", name: "Intro · community, faith and youth leaders",
    subject: "Paid work near home for young people in your community",
    body: `Dear {{name}},\n\nI'm {{senderName}} from Hourpay. Many young people in your community have skills but no steady way into paid work. Hourpay lets them pick paid shifts near them, by the hour, with pay held before work starts and no CV needed.\n\nCould we have 10 minutes at your next meeting or youth gathering to show them how to join? It's free.\n\n${SIGN}\n\n${NO_THANKS}` },
  { key: "email_followup", channel: "email", audience: "any", name: "Follow-up (5 to 7 days later)",
    subject: "Following up: Hourpay",
    body: `Hello {{firstName}},\n\nI'm following up on my note about Hourpay. A single shift is the quickest way to see it work: post one, fund it, and approve the hours. We'll walk you through it.\n\nWould a 20-minute call in the next few days suit you?\n\nBest,\n{{senderName}}\n\n${NO_THANKS}` },
  { key: "email_ack", channel: "email", audience: "any", name: "Thank you for your enquiry (sent automatically)",
    subject: "Thanks for contacting Hourpay",
    body: `Dear {{firstName}},\n\nThank you for getting in touch with Hourpay. Someone from our partnerships team will call you within one working day to understand what {{orgName}} needs.\n\nIn the meantime, here's the short version: hirers post a shift and fund it upfront; verified workers pick it, clock in and out, and are paid for the hours approved.\n\n${SIGN}` },
  // ---- WhatsApp (only to people who gave us their number or asked to hear from us)
  { key: "wa_formal", channel: "whatsapp", audience: "any", name: "WhatsApp · formal, after a meeting or enquiry",
    body: `Good day {{name}}, this is {{senderName}} of Hourpay. Thank you for your interest. Hourpay lets organisations post paid shifts, by the hour, for verified young people, with pay held before work starts. May I send a one-page profile and book a short call this week?` },
  { key: "wa_friendly_owner", channel: "whatsapp", audience: "employer", name: "WhatsApp · friendly, business owner",
    body: `Hi {{firstName}}, {{senderName}} from Hourpay here. If you ever need extra hands for a day (events, cleaning, stock-taking, a rush), you can post a shift on Hourpay and pay only for the hours you approve. Want me to set up your first one with you?` },
  { key: "wa_pidgin_broadcast", channel: "whatsapp", audience: "worker", name: "WhatsApp · Pidgin broadcast (people who joined our list)",
    body: `How far {{firstName}}! Hourpay don land. If you get skill, you fit pick shift wey near you, work am, and collect your money for the hours wey dem approve. No CV, no long story. Join free: {{link}} #EverySkillPays` },
  { key: "wa_community", channel: "whatsapp", audience: "community", name: "WhatsApp · community, faith and youth leaders",
    body: `Good day {{name}}, I'm {{senderName}} from Hourpay. Many young people in your community have skills but no steady way into paid work. Hourpay lets them pick paid shifts near them, by the hour, with pay held before work starts and no CV needed. Could we have 10 minutes at your next gathering to show them how to join? It's free.` },
  { key: "wa_campus", channel: "whatsapp", audience: "campus", name: "WhatsApp · campus ambassadors and creators",
    body: `Hi {{firstName}}, I'm {{senderName}} from Hourpay. We're building paid shift work for students and young people: pick shifts near you, by the hour, no CV needed. We're looking for campus ambassadors who want to help their community find honest work. Would you be open to a quick chat?` },
  { key: "wa_ack", channel: "whatsapp", audience: "any", name: "WhatsApp · thank you for your enquiry (automatic)",
    body: `Hello {{firstName}}, thank you for contacting Hourpay. Someone from our partnerships team will call you within one working day.` },
  // ---- SMS (160 characters or fewer)
  { key: "sms_employers", channel: "sms", audience: "employer", name: "SMS · employers",
    body: `Hourpay: post a shift, pay only for approved hours. Verified people near you, ready to work. Start free: {{link}} Reply STOP to opt out` },
  { key: "sms_youth", channel: "sms", audience: "worker", name: "SMS · young people",
    body: `Got a skill? Pick paid shifts near you by the hour on Hourpay. No CV needed. Join free: {{link}} Reply STOP to opt out` },
  { key: "sms_pidgin", channel: "sms", audience: "worker", name: "SMS · Pidgin",
    body: `Wetin you sabi fit pay you! Pick shift for Hourpay, collect your money by the hour. Join free: {{link}} Reply STOP to opt out` },
  // ---- LinkedIn (no API: becomes a task with the text to send by hand)
  { key: "li_connect", channel: "linkedin", audience: "any", name: "LinkedIn · connection request",
    body: `Hi {{firstName}}, I'm building Hourpay: paid shifts by the hour for anyone with a skill, starting in Nigeria. I'd value connecting with you, given your work at {{orgName}}.` },
  { key: "li_after_connect", channel: "linkedin", audience: "any", name: "LinkedIn · message after connecting",
    body: `Thanks for connecting, {{firstName}}. Quick context: Hourpay lets employers post shifts, fund them upfront and pay verified workers only for approved hours. Students get experience in what they study; employers get ready talent fast. Would a short call in the next week be useful to see whether {{orgName}} could post a pilot shift?` },
  // ---- Call scripts (two-minute pitch + questions partners ask)
  { key: "call_discovery_employer", channel: "call", audience: "employer", name: "Call script · employer discovery",
    subject: "Book a 20-minute demo or a pilot shift",
    body: `OPEN: "Good day {{firstName}}, this is {{senderName}} from Hourpay. I'm calling about short-term staffing at {{orgName}}. Is now an OK time for two minutes?" (If not: ask when to call back, log "callback".)

QUALIFY:
1. When do you need extra hands: events, stock counts, weekends, cover for absences?
2. How do you find people for that today, and how long does it take?
3. Who decides on temporary staff spend?

PITCH (30 seconds): "Hourpay turns that work into shifts. You post a shift and fund it before it starts. Verified people near you pick it, clock in and out on the app, and you pay only for the hours you approve. No agency markup, and you can try people on real work before you offer a role."

OBJECTIONS:
- "How is this different from a job board?" A job board shows adverts. Hourpay books the work: the shift is funded before it starts, hours are recorded, and pay is released only for approved time.
- "How do you know workers are who they say?" Every worker is checked against their NIN, with a face check when something looks wrong. Skills can be proven through tests, and every shift adds a rating.
- "What if the work isn't done?" You don't approve the hours, and our team reviews the dispute before any money moves.

CLOSE: "Could we book 20 minutes this week, or shall I help you post one pilot shift now?" Log the outcome and the next step.` },
  { key: "call_partner", channel: "call", audience: "any", name: "Call script · government, NGO or university partner",
    subject: "Book a presentation or a pilot",
    body: `OPEN: "Good day {{name}}, this is {{senderName}} from Hourpay. We wrote to {{orgName}} about verified hourly work for young people. Do you have two minutes?"

QUALIFY:
1. Which youth employment or skills programmes are you running this year?
2. How do you track what happens to participants after training?
3. Who would need to approve a pilot?

PITCH (two-minute version): "Every day, young Nigerians with real skills wait for work that never comes, and when they find it, they wait weeks to be paid. Employers wait too, for reliable people they can trust. Hourpay fixes both sides with one idea: any job can be a shift. A hirer posts a shift and funds it. A verified worker nearby picks it, clocks in, does the work, and is paid for the hours approved. For students, that's paid experience in what they study. For government and partners, it's verified data on every hour worked, by local government area."

OBJECTIONS:
- "Can we use it for internships or SIWES?" Yes: post shifts for students in their field, and see their hours and ratings.
- "Is it only Lagos?" We start in a few cities and grow with demand. Partners can bring Hourpay to their state with a pilot.
- "What does it cost?" Joining is free; state the current fee from the pricing page.

CLOSE: "May we present the platform to your team, and propose a three-month pilot in {{state}}?" Log the outcome and the next step.` },
  { key: "call_voicemail", channel: "call", audience: "any", name: "Voicemail / no answer",
    subject: "Leave a short message",
    body: `"Good day {{firstName}}, this is {{senderName}} from Hourpay. I'm calling about paid shifts by the hour for {{orgName}}: verified people, paid only for approved hours. I'll send you a short note by email. You can reach me on {{senderPhone}}. Thank you."` },
  // ---- App users (lifecycle nudges, sent through their notification settings)
  { key: "app_finish_verification", channel: "whatsapp", audience: "app", name: "App · finish NIN verification",
    body: `You're one step from paid shifts near you: check your NIN in the Hourpay app and you can take jobs from day one. #EverySkillPays` },
  { key: "app_add_skill", channel: "whatsapp", audience: "app", name: "App · add your first skill",
    body: `Your skill is your CV. Add it with your hourly rate in Hourpay (My Profile → Skills) and jobs in your trade come to you first.` },
  { key: "app_first_shift", channel: "whatsapp", audience: "app", name: "App · take your first shift",
    body: `Experience shouldn't need experience. Start with one paid shift near you: open Hourpay → Jobs, and turn on alerts so new shifts in your skills find you.` },
  { key: "app_get_vetted", channel: "whatsapp", audience: "app", name: "App · get vetted",
    body: `Get ahead with Vetted: pass a test in your trade for a badge, a certificate anyone can check, and earlier job alerts. Open Hourpay → Grow → Get vetted.` },
  { key: "app_hirer_comeback", channel: "whatsapp", audience: "app", name: "App · hirer, post again",
    body: `Need hands this week? Post a shift on Hourpay, see verified people near you, and pay only for the hours you approve. Rehire someone you liked in one tap.` },
];

/** Cadences: day offsets from enrolment. 'call' steps become call tasks with the script; 'linkedin' a task with the text. */
export const KIT_SEQUENCES = [
  { key: "employer_outreach", name: "Employer outreach (5 touches, 12 days)", audience: "employer", steps: [
    { channel: "email", templateKey: "email_intro_employer", delayDays: 0 },
    { channel: "call", templateKey: "call_discovery_employer", delayDays: 2 },
    { channel: "email", templateKey: "email_followup", delayDays: 5 },
    { channel: "whatsapp", templateKey: "wa_friendly_owner", delayDays: 7 },
    { channel: "call", templateKey: "call_discovery_employer", delayDays: 12, note: "Last try: if no answer, close as lost (no response)" },
  ] },
  { key: "partner_outreach", name: "Partner outreach: government, NGO, university, training (4 touches, 14 days)", audience: null, steps: [
    { channel: "email", templateKey: "email_intro_{audience}", delayDays: 0 },
    { channel: "linkedin", templateKey: "li_connect", delayDays: 1 },
    { channel: "call", templateKey: "call_partner", delayDays: 4 },
    { channel: "email", templateKey: "email_followup", delayDays: 7 },
    { channel: "call", templateKey: "call_partner", delayDays: 14, note: "Last try before closing" },
  ] },
  { key: "community_outreach", name: "Community and campus leaders (3 touches)", audience: "community", steps: [
    { channel: "whatsapp", templateKey: "wa_community", delayDays: 0 },
    { channel: "call", templateKey: "call_partner", delayDays: 3 },
    { channel: "email", templateKey: "email_intro_community", delayDays: 6 },
  ] },
];

/** Automations switched on by default (staff can pause or edit them in Admin → CRM → Automations). */
export const KIT_WORKFLOWS = [
  { key: "enquiry_ack", name: "Web enquiry: thank them, assign an owner, call within 2 hours", trigger: "form_submitted", conditions: {},
    actions: [{ type: "assign" }, { type: "send", templateKey: "email_ack", fallbackKey: "wa_ack", transactional: true }, { type: "task", kind: "call", title: "Call the new enquiry", templateKey: "call_discovery_employer", dueHours: 2 }] },
  { key: "uncontacted_24h", name: "Lead not contacted after 24 hours: remind the owner", trigger: "lead_uncontacted", conditions: { days: 1 },
    actions: [{ type: "notify_owner", text: "A lead has waited 24 hours without contact" }, { type: "task", kind: "call", title: "Overdue first contact", templateKey: "call_discovery_employer", dueHours: 0 }] },
  { key: "hot_lead", name: "Hot lead (score 70+): call today", trigger: "score_reached", conditions: { score: 70 },
    actions: [{ type: "notify_owner", text: "A lead is hot (score 70+)" }, { type: "task", kind: "call", title: "Hot lead: call today", templateKey: "call_discovery_employer", dueHours: 4 }] },
  { key: "no_reply_10d", name: "No reply 10 days after first contact: tag cold, decide next step", trigger: "no_reply", conditions: { days: 10 },
    actions: [{ type: "tag", tag: "cold" }, { type: "task", kind: "task", title: "No reply in 10 days: try another channel or close as lost", dueHours: 24 }] },
  { key: "pilot_stage", name: "Employer deal at 'Pilot shift posted': help them fund it", trigger: "stage_changed", conditions: { pipeline: "employers", stage: "pilot" },
    actions: [{ type: "task", kind: "task", title: "Help them post and fund the pilot shift, then check in after it", dueHours: 24 }] },
  { key: "deal_won", name: "Deal won: mark as customer/partner, stop outreach", trigger: "stage_changed", conditions: { outcome: "won" },
    actions: [{ type: "lifecycle", value: "auto_won" }, { type: "stop_sequences", reason: "won" }] },
  { key: "deal_lost", name: "Deal lost: stop outreach", trigger: "stage_changed", conditions: { outcome: "lost" },
    actions: [{ type: "lifecycle", value: "lost" }, { type: "stop_sequences", reason: "lost" }] },
  { key: "deal_rotting", name: "Deal idle too long in its stage: nudge the owner", trigger: "deal_rotting", conditions: {},
    actions: [{ type: "task", kind: "task", title: "This deal has gone quiet: book the next step", dueHours: 24 }] },
];

/** App-user segments for lifecycle campaigns (sent through each user's own notification settings and quiet hours). */
export const APP_SEGMENTS: Record<string, { name: string; sql: string }> = {
  unverified: { name: "Signed up, NIN not checked (1+ day)",
    sql: `SELECT u.id, u.phone, u.name FROM users u WHERE u.status='active' AND u.role='user' AND u.kyc_level < 1 AND u.created_at < now() - interval '1 day'` },
  no_skill: { name: "Verified, no skill added",
    sql: `SELECT u.id, u.phone, u.name FROM users u WHERE u.status='active' AND u.role='user' AND u.kyc_level >= 1 AND NOT EXISTS (SELECT 1 FROM worker_skills ws WHERE ws.user_id=u.id)
            AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.hirer_id=u.id)` },
  no_first_shift: { name: "Workers with skills, no shift yet",
    sql: `SELECT u.id, u.phone, u.name FROM users u WHERE u.status='active' AND EXISTS (SELECT 1 FROM worker_skills ws WHERE ws.user_id=u.id)
            AND NOT EXISTS (SELECT 1 FROM engagements e WHERE e.worker_id=u.id)` },
  not_vetted: { name: "Workers with 3+ shifts, not vetted",
    sql: `SELECT u.id, u.phone, u.name FROM users u WHERE u.status='active' AND (SELECT count(*) FROM engagements e WHERE e.worker_id=u.id) >= 3
            AND NOT EXISTS (SELECT 1 FROM worker_skills ws WHERE ws.user_id=u.id AND ws.vetted_until > now())` },
  dormant_hirers: { name: "Hirers with no job in 30 days",
    sql: `SELECT u.id, u.phone, u.name FROM users u WHERE u.status='active' AND EXISTS (SELECT 1 FROM jobs j WHERE j.hirer_id=u.id)
            AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.hirer_id=u.id AND j.created_at > now() - interval '30 days')` },
};
