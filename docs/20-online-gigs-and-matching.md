# 20 · Online work, gigs and matching

> Status: v1.0 · Owner: Product / Engineering · Built: December 2026 (migration 027)
> Internal document. Fiverr, Upwork and PeoplePerHour are named here only to learn from them. Public posts and ads never name competitors (docs/19).
> No result in this document is a claim. Proof comes only from the live impact report (§9), once enough people have been paid.

**One line:** Hourpay now handles two kinds of work: **on-site** shifts (electricians, cleaners, event staff) and **remote** work done online (design, writing, tech, admin, tutoring). It also has two ways to hire: **post a job** and let workers apply, or **book a gig** a worker has already listed. Both run through the same escrow, clock-in, approval and review steps, and both are ranked by fit and trust, never by who is cheapest.

---

## 1. How the online marketplaces work, and what we take from each

| | Fiverr | Upwork | PeoplePerHour | Hourpay |
|---|---|---|---|---|
| **Who moves first** | The seller lists a *Gig* (a packaged service); buyers browse and order | The client posts a *job*; freelancers send *proposals* | Both: clients post projects; freelancers also sell fixed-price *Hourlies* | Both: **Post a job** (workers apply or are auto-applied) and **Gigs** (workers list, hirers book) |
| **Price** | Fixed packages (often Basic / Standard / Premium) plus extras | Hourly or fixed price | Fixed offers or quoted projects | Hourly or fixed, never below the per-skill **minimum wage floor** |
| **Money** | Paid upfront, held until the order is delivered and accepted | Fixed price: each milestone funded into escrow before work starts. Hourly: tracked time is billed weekly | Held in escrow, released on approval | **Funded into escrow before anyone sees the job.** Released per day, on approval or automatically after the hirer's window |
| **Proving the work** | Delivery plus revision rounds | Hourly: a work diary (time tracker with screenshots). Fixed: milestone submissions | Deliverables per project or stage | On-site: geofenced clock-in, a face check when something looks off (or on high-safety and first visits), and a door handshake. **Remote: online clock-in plus a work log and links at clock-out** |
| **Trust signals** | Seller levels, ratings, response time | Job Success Score, Top Rated badges, earnings history | Ratings, ranking score | **Trust Score** (identity, reviews, reliability, repeat work), **Vetted** certificate per trade, rating, rehires |
| **Getting found** | Gig search ranking | Search, invites and proposal ranking; bidding costs credits | Search and proposals | **Pushed to the worker**: alerts (push, chat, WhatsApp) and optional auto-apply. No bidding credits |
| **Where it falls short for us** | Online only, no local or physical work | Online only; experience needed to win the first contract | Online only | Built for **both**, phone-first, NIN-verified, local currency, pay by the hour |

**What we took:**
- **From Fiverr and PeoplePerHour:** a shop shelf. Workers list ready-made offers (**gig listings**) that hirers can book in one tap. Booking a gig creates a *funded direct hire*, so nothing new had to be built for money or safety.
- **From Upwork:** escrow before work starts, **fixed price spread over days** (each day works like a small milestone), and a record of the work. For remote work this is a **work log** and links, instead of a screenshot tracker. A tracker is heavy on a phone and on data, and a log is enough when approval releases the pay.
- **What we left out on purpose:**
  - Paid bidding credits: a job seeker should never pay to apply.
  - Ranking by lowest price (MATCH-02).
  - Showing anyone's address or phone before a booking.

---

## 2. Remote (online) work: what changed

| | On-site job | Remote job |
|---|---|---|
| Which skills | Any active skill | Only skills marked `remote_ok` (design, writing, tech, admin, accounting, teaching, virtual assistant, data entry, customer support, translation, online tutoring). **Never** home, family, driving or security work |
| Location shown to workers | Area, city, distance rounded to ±100 m. Address after booking | "Remote · work online". No address, no distance. The hirer's state and city are kept for reports only |
| Who sees it | Workers within their radius or chosen areas | Workers with the skill **anywhere**. Remote jobs outside a worker's skills still show, lower down, as a way into online work |
| Payment method | Wallet, or cash or transfer (with limits) | **Wallet only** (escrow) |
| Clock-in | Geofence + QR code or face check + door handshake (high-safety and first visits) | One tap, no location. The hirer is told work has started |
| Safety | Safety contacts, "Are you safe?" check-ins, SOS, leave-safely | Not needed: nobody is in someone's home. Report and block in chat still apply |
| Clock-out | Location | **Work log (20+ characters) and up to 10 `https://` links.** Only the hirer sees them |
| Approval | Hirer approves or disputes; auto-pays after the window | Same. The hirer reads the log first |

**API:**
- `POST /v1/jobs` takes `workMode: "onsite" | "remote"`.
- `/v1/feed?work=remote|onsite` filters by work mode.
- `POST /v1/shifts/:id/arrive` needs `{}` only for remote shifts.
- `POST /v1/shifts/:id/clock-out` takes `{ workLog, workLinks }` for remote shifts.

---

## 3. Gig listings (worker-led selling)

A worker lists up to **10 live gigs**, each tied to one of their own skills:
- **Fixed gig:** "I'll design 5 app screens: ₦60,000, about 12 h of work, delivered in 3 days". The price is checked against the hourly floor × hours.
- **Hourly gig:** "Home deep-clean: ₦2,500/h, 4 h a session, 1 session".
- Remote gigs only for remote-capable skills.
- No phone numbers, emails or links in a gig; contact details are shared after booking.

**Booking a gig:**
1. The hirer writes a brief and a start time. On-site gigs also need the area and address.
2. Hourpay creates a **direct-hire job at the gig's price** (`jobs.gig_id`) and funds it from the wallet.
3. The worker gets 24 hours to accept, counter or decline.

From then on it's an ordinary booking: escrow, clock-in, work log, approval, review. Not enough money in the wallet? The booking is saved as a draft and funded from My jobs.

**Browsing:**
- Best fit first: Trust Score, vetted in that skill, reviews, finished jobs, and closeness for on-site work.
- On-site gigs appear only within 50 km of the hirer and show only the worker's city.
- "Lowest price" is a sort the hirer can choose; it is never the default.

**Staff:** `POST /v1/admin/gigs/:id/hide` (with a note, audit-logged) pauses a gig that breaks the rules.

---

## 4. The algorithm before this change

**When a job is funded** (`matchJob`, SRS MATCH-01/02):
1. Candidates are workers with that skill, active, not blocked, and within their own alert radius of the job.
2. `matchScore = closeness × 40 + Trust Score × 0.45 + 10 if vetted + 5 if the job pays at least their rate`.
3. The top 50 get an alert. Workers with auto-apply on get an offer sent at the posted rate, within their own limits: minimum rate, maximum distance, escrow-only, daily cap, and a face check within 30 days.

**The worker's feed:**
- Order: a direct hire for them first, then jobs in their skills, then everything else; each group nearest first.
- The rest of the ranking was filters the worker turned on: within 10 km, starts today, escrow-only, cash, Verified+ hirers, Trust 70+.

**The hirer's offers:** shown in the order they arrived, with trust, rating, jobs done and a vetted stamp.

**Trust Score (0–100)** (`trust.ts`, the same formula for workers and hirers):

| Part | Up to | How it's earned |
|---|---|---|
| Identity | 40 | 30 for NIN + face (Level 1) · 35 adds address and own bank account (Level 2) · 40 adds two guarantors (Verified+, Level 3) |
| Reviews | 30 | Average stars ÷ 5 × 30. No reviews yet counts as 15 (neutral) |
| Reliability | 20 | Shifts completed ÷ (completed + no-shows + shifts they cancelled). None yet counts as 10 |
| Repeat work | 10 | 2 points for each repeat booking with the same person, up to 5 |

**Where it fell short:**
1. Pay, freshness and hirer quality didn't affect feed order, only distance did.
2. Hirers had to judge offers themselves.
3. Businesses that create a lot of paid work got nothing back.
4. Finishing a partner's training didn't help a worker get that partner's jobs.
5. Nobody could see *why* something was shown.

---

## 5. The enhanced algorithm

All of it lives in one file (`apps/api/src/modules/ranking.ts`). Every score comes with up to **three plain-language reasons**, and price never decides on its own.

### 5.1 Worker feed: `feedScore` (0–100)

| Signal | Points | Reason shown |
|---|---|---|
| In the worker's skills | +35 | "In your skills" |
| On-site closeness, inside their radius | up to +20 | "2.4 km away" |
| Remote, in their skills / not in their skills | +15 / +4 | "Remote: work from anywhere" |
| Pays the worker's own rate or more | +10 | "Pays your rate or more" |
| Hirer Trust Score | up to +15 | "Trusted hirer" (70+) |
| Hirer is a Gold / Silver / Bronze job creator (§6) | +6 / +4 / +2 | "Gold job creator" |
| Posted in the last 24 h | +5 | "New today" |
| Hirer runs a training course the worker finished (§7) | +8 | "From your training partner" (shown first) |
| Vetted-only job and the worker isn't vetted | −25 | "Vetted workers only: get vetted to apply" (shown first) |

Order: direct hires first, then `feedScore`, then distance. The worker's own filters (Remote, On-site, within 10 km, escrow, cash…) still apply on top.

### 5.2 Hirer's offers and candidates: `offerFit` (0–100)

| Signal | Points | Reason shown |
|---|---|---|
| Worker Trust Score | up to +35 | |
| Vetted in this trade | +15 | "Vetted in painter" |
| Rating (weighted: one 5★ counts less than five) | up to +15 | "4.8★ from 12 reviews" |
| Jobs finished | up to +10 | "8 jobs done" |
| Has worked for this hirer before | +10 | "Worked for you 2 times" |
| Finished this hirer's own training | +5 | "Trained in your programme" |
| On-site: lives within 20 km | up to +10 | "Under 1 km away" |
| Counter above the posted rate | at most −10 | |
| New and not yet vetted | | "New on Hourpay: give them a first job" |

The hirer sees a **Fit** number and the reasons on each offer, best first. A higher counter can only lose 10 points, so a cheap, unproven offer can't push a vetted, trusted worker down (tested in `remote-gigs.test.ts`).

### 5.3 Alerts: `matchJob`

- Same as before, plus **+25 for the hirer's own graduates**.
- Remote jobs reach everyone with the skill, wherever they live, with "Remote (online)" in the alert and WhatsApp template.

---

## 6. Promoting businesses that create work: job-creator levels

Hirers earn a level from **paid work in the last 90 days**:

| Level | Hours paid | Different workers paid |
|---|---|---|
| Bronze | 20 | 2 |
| Silver | 100 | 5 |
| Gold | 500 | 15 |

**What a level gives the hirer:**
- A badge on every job they post.
- More feed points (§5.1), so workers see their jobs sooner and apply faster.
- Their progress, shown in **Your performance**.

Levels count paid hours and *different* people, not money. A big one-off job doesn't buy Gold, and giving many people work does count. The level is recalculated every time, so it drops if paid work stops.

**"First jobs given"** counts people whose first ever paid Hourpay shift was with this hirer. It is shown to the hirer, and it is the most direct measure of opening the job market to someone new.

---

## 7. Vetting and partner training

**Vetting** is unchanged (docs/14):
- Per trade: online test, practical at an approved centre, or both.
- Badge valid 24 months, with a certificate number anyone can check at `/v/<number>`.

What's new is what vetting *does* in ranking:
- +10 in alerts.
- +15 in offer fit, with the reason "Vetted in ___".
- A boost in gig browse.
- Vetted-only jobs show the worker a clear "get vetted to apply" line instead of hiding.

**Partner training.** Approved businesses that run courses (`training_programs`) can now pledge **paid hours per graduate** (`placement_hours`). In return:
- Courses with a pledge are listed first within each distance band, with a "Paid work after" chip.
- When the business posts a job, people who **completed** its course rank first in alerts (+25) and in the feed (+8, "From your training partner").
- Their offers show "Trained in your programme".

This turns "learn a skill" into "learn a skill and get paid hours from the company that trained you". It is the loop industrial partners asked for.

---

## 8. What each user sees

**Job seeker (worker):**
- **Jobs:** each card shows Remote or distance, a job-creator badge, and *why it's shown* (e.g. "In your skills · Pays your rate or more · Trusted hirer"). Chips: Remote, On-site, plus the existing filters.
- **Alerts:** remote jobs nationwide in their skills; graduates hear first from their training partner.
- **Work:** remote shifts have "Start work · clock in" and "Send work log · clock out". On-site shifts are unchanged.
- **My gigs** (a tab in Me: `/me?tab=gigs`; `/gigs/mine` still leads there): list, edit, pause and resume gigs; see how many were booked.
- **Your performance** (a tab in Me: `/me?tab=performance`; `/me/performance` still leads there):
  - Last-90-day and all-time earnings (after fees), hours, remote hours, days worked and hirers.
  - Completion rate, on-time rate, offer win rate, rehires, rating and Trust Score.
  - Vetted skills, courses finished and live gigs.
  - Up to three **next steps** from their own numbers: add skills, get vetted, list a gig, try remote work, clock in on time.
- **Grow:** courses with paid-work pledges first.

**Hirer:**
- **Post a job:** On-site / Remote switch. Remote skips the address step and allows only skills that can be done online, wallet only.
- **Gigs** (new nav item): browse ready-made offers by Best fit or Lowest price, Remote or On-site near me; book and fund in one step.
- **Offers:** best fit first, each with a Fit number and reasons.
- **Visits:** remote work logs and links before approving.
- **Your performance:** job-creator level and progress, jobs funded and filled, hours and money paid, workers hired and rehired, first jobs given, rating, Trust Score.

**Training partner (business):**
- Pledge paid hours on a course.
- See graduates first in their own jobs' alerts and offers.

**Public:** `/impact` (§9).

---

## 9. Proving the change in the job market: the impact report

We don't publish results we haven't measured. `GET /v1/impact` (public, cached 10 minutes) and the `/impact` page compute figures **only from approved, paid shifts**:

| Figure | Meaning |
|---|---|
| People paid for work | Different workers with at least one approved, paid shift |
| Hours paid | Billable hours (fixed price: the agreed hours) |
| Paid to workers | What hirers paid workers, before Hourpay's fee |
| Hirers | Different hirers who paid for work |
| Rehire rate | Share of workers booked again by the same hirer |
| Remote share | Share of paid hours done online |
| Median hourly rate | Hourly jobs only, shown next to the lowest skill floor |
| Certificates in force | Vetting certificates not revoked |
| Courses completed | Training enrolments marked completed |
| By state | Only states where at least 10 different people were paid |

**Rules:**
- **Nothing is published until at least 20 different people have been paid.** Until then the page says "Not enough data yet".
- Small groups are never shown, so nobody can be singled out.
- The page states its method and time.
- Public posts may quote a figure only from this page, with its date (docs/19 §2). The one standing outside statistic is: 93% of employment in Nigeria is informal (NBS Labour Force Survey, Q2 2024).

**What to measure next to show change, not just activity** (targets to test, not claims):
1. **Income change:** median monthly Hourpay earnings of workers in their 3rd month vs their 1st.
2. **First paid work:** share of new workers paid within 14 days of verifying.
3. **Ladder:** share of workers who get vetted or finish a course and then earn a higher hourly rate within 90 days.
4. **Partner placement:** share of partner-course graduates paid by that partner within 60 days, against its pledge.
5. **Reliability:** no-show and dispute rates, on-site vs remote.
6. **Reach:** share of paid hours outside Lagos, and share that is remote.

Each of these can be computed from tables that already exist (`shifts`, `engagements`, `worker_skills`, `training_enrollments`, `certificates`). Add them to `/v1/impact` once each has a large enough group.

---

## 10. Data and code map

| Piece | Where |
|---|---|
| Schema: `categories.remote_ok`, `jobs.work_mode`, `jobs.gig_id`, `shifts.work_log` / `work_links`, `gig_listings`, `training_programs.placement_hours` | `apps/api/src/migrations/027_remote_gigs_ranking.sql` |
| `feedScore`, `offerFit`, `creatorLevels`, `graduatesOf`, `trainersOf` | `apps/api/src/modules/ranking.ts` |
| Remote job rules, ranked feed, ranked offers, `createJob` / `fundJob` (shared with gigs) | `apps/api/src/modules/marketplace.ts` |
| Remote clock-in, clock-out and work log; no safety check-ins for remote | `apps/api/src/modules/work.ts` |
| Remote alerts, graduate priority | `apps/api/src/modules/notify.ts` (`matchJob`) |
| Gig listings: CRUD, browse, buy, staff hide | `apps/api/src/modules/gigs.ts` |
| `/v1/me/performance`, `/v1/impact` | `apps/api/src/modules/performance.ts` |
| Tests | `apps/api/test/remote-gigs.test.ts` |
| Web | `pages/Gigs.tsx` (browse, detail and buy, My gigs), `pages/Performance.tsx` (Your performance, Impact), plus changes in `Hire.tsx`, `Worker.tsx`, `Work.tsx`, `Business.tsx`, `Grow.tsx`, `Me.tsx` |

**Not built yet:**
- Gig packages (Basic / Standard / Premium) and add-ons.
- File uploads in the work log: links only for now.
- Timezone handling for workers outside Nigeria.
- Hirers inviting several gig sellers to quote.
- A public job-creator badge on the business profile page.

## Money that must never get stuck (upkeep sweep)

`modules/upkeep.ts` runs after the other timers every 30 s. Each step is safe to repeat.

| Situation | What happens | Hirer / worker is told |
|---|---|---|
| Hirer funded several places, only some booked | Hirer taps "Close N open places · refund"; booked workers carry on | Toast + wallet |
| Live job still open 6 h after its start | Unfilled places close; their escrow returns to the hirer | "Nobody took …" / "Open places closed …" |
| Gig booking declined by the worker | Closed and refunded at once (never "open to everyone") | "Gig booking declined …" |
| Gig booking the worker didn't answer | Closed and refunded by the sweep | "No answer on your gig booking" |
| Draft never funded | One reminder after 24 h; withdrawn once its start passes | "… isn't live yet" |
| Worker owes cash-job commission | One warning 2 days before cash jobs are blocked (7-day rule) | "₦X commission due" |

## Training → vetting

Finishing a course never makes anyone vetted: vetting is a separate assessment.

- When a provider (or staff) marks a learner complete, the learner is told the next step: get vetted, or first add the skill.
- **Independence rule:** a business can't assess anyone who trained with it, whether as owner or as one of its assessors (`linked()` in assessments.ts).
- **Pledge tracking:** the business console shows, per programme, how many graduates the partner then paid for work and for how many hours. The pledge is shown, not enforced; staff can act on partners that don't deliver.

## Busy time, availability and fair share

Code: `apps/api/src/modules/availability.ts`, `ranking.ts` (`pickForAlerts`, `offerFit`), `notify.ts` (`matchJob`).

- **No double booking (a hard rule).** A job takes its hours on each day from its start time. Two on-site bookings
  also need a travel gap (60 min, Admin → Settings). Remote fixed-price work is done whenever suits, so it never clashes.
  Applying by hand, auto-apply, a hirer accepting, a worker taking a direct hire or gig, and moving a day all refuse a
  clash. The worker hears what they're booked for; a hirer only hears that the worker is busy then. Once someone is
  booked, their other pending offers for the same time are withdrawn and those hirers are told. The feed marks jobs at a
  booked time ("Clashes with your booking on …") and sinks them; the job page says so before they apply.
- **Availability (the worker's choice).** My Profile → Notifications → Availability: pause today, for some days, or until
  turned back on; optional weekly working hours; most hours a day. Job alerts and auto-apply follow it. Applying by
  hand is always allowed.
- **Who hears about a new job.** Only workers free to take it. Ranked by `matchScore`; workers within 5 points of each
  other count as equal, and among them whoever heard about the fewest jobs in the last 7 days goes first. Of the 50
  alert places, up to 10 go to the best-fitting workers with fewer than 3 paid jobs (Admin → Settings).
- **First job.** In the offers a hirer sees, a worker with no paid job yet gets +6 points (Admin → Settings) and the
  reason "New on Hourpay: give them a first job".
- **Measured.** Admin → Overview: "New workers paid within 14 days", for workers whose first face check passed
  14–104 days ago.
