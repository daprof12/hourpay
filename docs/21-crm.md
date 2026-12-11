# 21 · CRM and outreach

Hourpay's own CRM covers employers and partners: governments, non-profits, universities, training centres, community leaders and media. It also sends lifecycle messages to people who already use the app. It lives in **Admin → CRM & outreach** (`/admin/crm`). The copy comes from the Hourpay social kit.

It follows what the best CRMs do (Zoho CRM, HubSpot, Pipedrive, Salesforce): contacts and organisations, several pipelines, activities and tasks, lead scoring, assignment rules, workflows, cadences, campaigns, web forms and reporting. It is built around how Hourpay sells:

- **Employers** move from first contact to posting shifts every month.
- **Partners** move from intro to a pilot and an MOU.

It runs on WhatsApp, phone and email, under Nigerian consent law.

## 1. What is in it

| Area | What it does | Where |
|---|---|---|
| Contacts & organisations | One record per person, linked to an organisation. Duplicates are merged on email or phone. Import CSV lists with a tag and a consent basis. "From user" turns an app hirer into a contact. | Contacts |
| Lead score (0–100) | **Fit:** type, job title, organisation, a phone and an email. **Engagement:** replies, clicks, opens, meetings. **Staleness:** minus points after 30 days of silence. Hot is 70+, warm is 40–69. | everywhere |
| Lifecycle | lead → contacted → qualified → customer / partner (or lost). It moves automatically on first contact, a meeting or a won deal. | Contact page |
| Pipelines | **Employers:** New 5% → Contacted 10% → Meeting 30% → Pilot shifts 60% → Won 100% / Lost. **Partnerships:** New → Contacted → Meeting → Proposal → MOU → Won / Lost. The board gives a weighted forecast. A deal that sits in one stage too long is marked as rotting. Lost deals need a reason. | Pipeline |
| Activities & tasks | Notes, calls with outcomes, meetings, emails, WhatsApp and SMS, all on one timeline. Tasks have due dates and an owner. | Contact page, Tasks & calls |
| Calls | One-tap `tel:` dialling, a call script from the kit (discovery, partner, voicemail) and one-click outcomes. "Call back later" books tomorrow's call. "Spoke to them" stops cadences and moves the lead on. | Contact → Call, Tasks & calls |
| Templates | About 25 kit templates by type and channel: email intros for each audience, a follow-up, an enquiry acknowledgement, WhatsApp (formal, friendly, Pidgin, community, campus), SMS, LinkedIn and call scripts. Plus app nudges. Claude writes more drafts on request. Drafts wait for approval, and each one is checked against the brand rules. | Templates |
| Sequences (cadences) | **Employer outreach:** email, then LinkedIn on day 2, a call on day 4, a follow-up on day 7 and a final call on day 12. **Partner outreach:** an intro matched to the contact's type, then a call, a follow-up and a call. **Community:** WhatsApp, a call, then a follow-up. A contact leaves the sequence when they reply, opt out, are won or lost, or when staff log "Spoke to them". | Sequences |
| Automations | Trigger → conditions → actions, once per record. Built in: thank-you and a call within 2 hours for a web enquiry; nudge the owner if a lead is uncontacted after 24 h; tag hot leads (70+) and alert the owner; a follow-up call after 10 days with no reply; a pilot-stage checklist; won and lost actions; rotting-deal alerts. Staff can add their own rules. | Automations |
| Campaigns | **CRM contacts:** filter by type, stage, state, tag and score. **App users:** pick a segment (no NIN check, no skill, no first shift, 3+ shifts but not vetted, dormant hirers). The estimate shows who can and can't be reached, and why, before anything is sent. You can schedule, pause or cancel. Stats show sent, opened, clicked, replied, unsubscribed and skipped. | Campaigns |
| Web form | The "Work with us" section on the landing page (`#partner`) posts to `POST /v1/public/partner-enquiry`. It has a honeypot, a limit of 5 an hour per IP and a consent box. | Landing page |
| Dashboard | Weighted forecast per pipeline, overdue tasks, median time to first contact, win rate, lifecycle funnel, new leads by source, hottest leads and stage bars. | Dashboard |

## 2. Consent and sending rules (NDPA 2023, NCC rules)

- **Per-channel consent:** email, SMS, WhatsApp and calls are separate, each with a basis (form, verbal, business contact, import) and a time.
- **Business contacts** (a work email of someone in a relevant role) may get one relevant email with a one-click opt-out. SMS and WhatsApp always need their own yes.
- **Suppression list:** STOP / UNSUBSCRIBE on WhatsApp or SMS, the email unsubscribe link (one click, with `List-Unsubscribe` headers) and "Do not contact" all take effect at once. They also stop that person's sequences. Staff can add numbers or emails by hand.
- **Quiet hours:** SMS, WhatsApp and calls only go out 08:00–20:00 Lagos time. Anything outside that window waits.
- **Frequency cap:** at most one marketing message per contact every 48 hours. Messages sent because the contact asked for something are exempt.
- **No half-filled messages:** if any `{{field}}` is empty, the message is skipped and the reason is logged.
- **Brand rules:** no competitor names, no earnings promises, no "first / largest" claims, and no statistics other than the NBS 93% informal-employment figure with its source. Online shifts are only ever "coming soon". AI drafts that break a rule are flagged and can't be approved until they are fixed.
- **App users** get lifecycle messages through `notify()`, so their own notification settings and quiet hours apply.

## 3. Who signs messages

`{{senderName}}` is the contact's **owner**, the staff member it is assigned to (round robin), unless Settings → Sender names one real person. The default "The Hourpay team" counts as unset. The phone, email, website and postal address come from Settings.

## 4. Providers

| Channel | Provider | Without a key |
|---|---|---|
| Email | Resend (`RESEND_API_KEY`, `EMAIL_FROM`) | logged as `[email:dev]`, status "logged" |
| SMS | the existing SMS provider (`sendSms`) | logged |
| WhatsApp | the WhatsApp Cloud API "update" template | logged |
| Calls | the staff member's phone (`tel:`) with the script and an outcome log | — |
| AI copy | Claude (`ANTHROPIC_API_KEY`, `claude-opus-5-5`) | the kit templates only; social posts are remixed from kit lines |

Inbound WhatsApp messages from CRM contacts reach the CRM through the existing webhook: a reply stops their sequences and creates a "Reply to them" task. Email replies are logged with "They replied" on the contact page, because there is no inbound mail hook yet.

Tracking: an open pixel at `/v1/crm/t/o/:token.gif`, tracked links at `/v1/crm/t/c/:token/:i`, and unsubscribe at `/v1/crm/u/:token`.

## 5. Background work

`runCrm(db)` runs with the other sweeps (`server.ts`) every few minutes. It:

- fires time-based automations (uncontacted, no reply, rotting deals);
- sends the sequence steps that are due (calls and LinkedIn steps become tasks);
- sends scheduled campaigns in batches, inside the time window;
- re-scores contacts.

## 6. Social kit library (Admin → Social → Kit library)

Every post design in the Hourpay social kit is in the library. The server renders each one in the brand's colours (paper, kola, ink, ochre), with the punch-hole edge, the logo and the dashed footer.

| Kit component | Library template | Formats |
|---|---|---|
| AdPost, PitchCard, QuoteCard, MythFact, ProblemSolution, AudienceCards, BestPerson, DailyGigs, VettedOrNot, PartnerPosts, PidginPosts, captions | `ad` (eyebrow, *highlighted* hook, button, up to two stamps) and `statement` | square |
| StatFigure | `stat` (any background, source on the image) | square |
| ChartDonut · BarGraph · HoursChart | `donut` · `bars` (dashed reference line, "Example only") · `hbars` | square, portrait |
| Infographic, VettedCertificate reasons | `steps` (tickets side by side, or one ochre line down a story) | square, portrait, story |
| Comparison | `compare` (categories, never brands; Hourpay last) | portrait |
| Carousel, GettingStarted | `carousel`: slides with a pager and "Swipe →" | portrait 1080 × 1350 |
| Manifesto · PledgeCard · PolicyCard | `manifesto` · `pledge` · `policy` | portrait, link 1200 × 628 |
| SkillSpotlight | `spotlight` (the kit version; the live one with job counts is Create → Skill spotlight) | portrait |
| VettedCertificate | `certificate` (always a sample) | square |
| BuildLog · ShiftDiariesCover | `buildlog` · `diaries`: templates with [brackets] that must be filled in before posting | portrait, story |
| BannerImage | `banner`: X 1500 × 500, LinkedIn 1584 × 396, Facebook 851 × 315 (downloaded, not posted) | profile headers |
| EmailKit | `emailhead`, one per audience (downloaded, not posted) | 1200 × 400 |
| JobPostCard / JobTicket | `jobs` sample layout (the real one comes from the daily autopilot) | square |
| Video (Reels, TikTok, Shorts) | storyboards of text frames and kit cards, with a voice-over script: Anthem, How the money moves, Getting started, Not enough hours | 9:16 MP4 (needs ffmpeg) |

- **Statistics:** only the sourced figures in docs/19 §2, each shown with its source:
  - 93% informal employment;
  - 4.3% unemployment (youth 6.5%);
  - 13% unemployment plus underemployment;
  - 1 hour a week counts as employed;
  - 60%+ under 30;
  - a median age of about 18;
  - the ₦70,000 minimum wage.

  The brand guard flags any other percentage, and any naira earnings figure other than the legal minimum wage.
- **Use** opens Create with the design selected. Every library post also gets a video for TikTok and YouTube Shorts: its own storyboard if it has one, otherwise one frame per carousel slide, otherwise the card plus an end frame.
- **Carousels:** automatic posting sends only the first slide. In the queue, each slide has a link to download it for posting by hand.
- **PNG** downloads the design; for carousels, each slide downloads separately. **Play video** renders the MP4.
- **Edit** changes the captions and any card text. For designs other than plain statements, the card text is edited as JSON; *stars* mark the highlighted phrase.
- **Archive** and **Restore** do what they say.
- Posting needs an approved design, and each use is counted. Profile headers, email headers, the sample layout and unfilled [bracket] templates can't be posted.
- At start-up, kit rows that nobody has edited pick up kit changes. Edited rows are left alone (`edited_at`, migration 030).
- **Content types** (`content-types.ts`): one list used by the library, the queue and Generate.
  - Ads & promos; Quotes & myth vs fact; Statistics; Charts & graphs; Infographics & how-to; Carousels; Videos; Spotlights & stories; Brand & mission.
  - Plus Jobs, Launch countdown, and Headers & email art. These three are not generated.
  - Every library design and every queued post gets a type. Both lists filter by it (`?type=`).
- **Generate:** choose a content type, an audience, a language and how many, and optionally describe what you want (up to 1,000 characters).
  - Claude writes the words, and the server builds them into that type's kit design.
  - Statistics and charts may use only the approved figures, picked by key. A figure that isn't on the list is dropped.
  - A draft missing what its type needs (for example a carousel with fewer than 3 slides) is dropped.
  - With Claude off, Generate makes colour variants of the kit's own designs of that type, and the description isn't used.
  - New designs are saved as *Needs approval*, with brand-check flags.
- **Queue:**
  - **Generate content for all platforms** uses the same panel. **Approve & queue on all platforms** puts a new design on every enabled channel.
  - Each post shows the same preview as the library: each slide, the video frames and voice-over, and a PNG download (`/v1/social/cards/:id.png?download=1&slide=`, `/v1/social/frames/:id/:i`).
  - The queue filters by content type.
- **For developers:** `npx tsx scripts/kit-sheet.ts out.png [pillar]` renders every design, slide and frame onto one contact sheet.

## 6a. Growth insights: social ↔ CRM (Admin → Social → Insights)

Claude studies how posts, ads and CRM campaigns perform, compares us with competitors, and proposes actions. **Nothing changes until an admin approves an action**, and Claude only ever receives totals: no names, phone numbers or emails (a test checks this).

**What is collected**
- **Post results:** read from each connected account (`modules/social/metrics.ts`): impressions, reach, views, likes, comments, shares, saves and clicks.
  - Posts from the last 30 days are read every 6 hours for their first week, then daily.
  - Follower counts are read once a day (`social_account_stats`).
  - This needs the read scopes added to each sign-in, so accounts connected before this change must **sign in again**: Facebook `read_insights`, Instagram `instagram_manage_insights`, Threads `threads_manage_insights`, LinkedIn `r_organization_social`, TikTok `user.info.stats` and `video.list`.
- **Tracked links** (`modules/social/tracking.ts`, `track_links`, `track_clicks`):
  - Every queued post's link becomes `/s/<code>`, which counts the click and redirects to the site with `utm_source=<platform>&utm_medium=social&utm_content=post-<code>`. Link-preview bots are not counted.
  - Ads: **Ads → Tracked link** makes one link per campaign (`utm_medium=paid&utm_campaign=ad-<id>`); use it as the ad's website URL.
  - CRM messages: links to our own site get `utm_source=crm&utm_medium=<channel>&utm_campaign=crm-<campaign>`.
- **Where people came from:**
  - The site keeps the first utm tags it sees (`hp_utm` in localStorage, 30 days).
  - After sign-in it sends them once to `POST /v1/me/acquisition`, which stores them in `users.acquisition` and copies them to the linked CRM contact.
  - Partner enquiries send them too: a contact that came from social or ads gets source `social` and `source_detail` "platform / medium / campaign".
- **Competitors** (`modules/social/competitors.ts`):
  - Public numbers only, read once a day through official APIs with our own connected accounts: Instagram Business Discovery, YouTube `channels?forHandle`, X user lookup, and a Facebook Page's public counts.
  - Anything else is entered by hand, with notes on what they do well.
  - Their names and handles join the brand check, so no post or ad names them.

**The report** (`modules/social/insights.ts`)
- `buildDigest` puts the numbers together for 7, 30 or 90 days:
  - posts by platform, content type, hour, weekday and media, with the best and worst posts;
  - followers;
  - ads (CTR, cost per result, tracked clicks, sign-ups);
  - CRM messages by channel and route (open, click, reply and unsubscribe rates);
  - new contacts and deals by source;
  - the **funnel** per traffic source: clicks → sign-ups → verified → hirers who funded a job → CRM contacts → deals → won value;
  - competitors.
- **Write a report** sends the digest, and an optional question, to Claude (`generateInsights` in `ai.ts`, structured output).
  - The report has a summary, highlights, findings (each with its evidence and confidence) and up to 8 actions.
  - Without `ANTHROPIC_API_KEY`, built-in rules (`rulesReport`) write a plainer report.
  - With Claude on, a weekly report is written automatically once there are 5 or more posts that week (`SOCIAL_WEEKLY_INSIGHTS=false` turns this off).
- **Actions** (`POST /v1/admin/growth/actions/:id/apply|dismiss`, audited as `growth.action`):
  - *Make content*: designs go to the Kit library as "Needs approval".
  - *Posting time* and *channel setting*.
  - *Ad on/off* and *ad budget*: changes the plan only, at most 30% at a time, and you make the same change in the ad manager. Hourpay never spends money.
  - *CRM templates*: saved as pending.
  - *To do*: things people must do themselves.

**API:**
- `GET /v1/admin/growth?days=`
- `POST /v1/admin/growth/sync`
- `POST /v1/admin/growth/insights`; `GET /v1/admin/growth/insights/:id`
- `/v1/admin/growth/competitors` (create, patch, delete, `:id/refresh`)
- `POST /v1/admin/social/campaigns/:id/link`
- public: `GET /s/:code`

Tests: `apps/api/test/growth.test.ts`.

## 7. API (admin, all under `/v1/admin/crm`)

- `dashboard`
- `contacts` (list, create, import, `:id`, patch, `:id/send`, `:id/reply`); `orgs`; `from-user/:userId`
- `activities` (create, patch); `tasks`
- `deals` (list by pipeline, create, patch)
- `templates` (list, create, patch, `generate`, `:id/preview`)
- `campaigns` (list, `estimate`, create, `:id/schedule|send|pause|resume|cancel`)
- `sequences` (list, create, patch, `:id/enroll`); `enrollments/:id/stop`
- `workflows` (list, create, patch)
- `suppressions` (list, add, remove); `settings` (get, put)

Tests: `apps/api/test/crm.test.ts`.

## 8. Not yet

- Inbound email (a reply webhook) and two-way SMS.
- Masked calling through Africa's Talking: today calls go from staff phones.
- Staff roles (sales vs support vs finance) and step-up checks on money and admin actions.
- A/B tests on subject lines.
