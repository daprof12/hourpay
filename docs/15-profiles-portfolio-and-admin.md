# 15 · Profiles, portfolios, skill search and the admin console

## 1. Public profiles (`/p/<handle>`)

Every user gets a shareable profile link as soon as they set their name (older accounts get one the first time they're listed to a hirer) (e.g. `hourpay.live/p/tunde-dd96`). They can change the handle (3–30 letters, numbers or dashes) and share it with the phone's share sheet (WhatsApp, Instagram) or copy it into a CV.

**On the page:** name, headline, about, city, "ID verified", rating and jobs done, skills with hourly rates, **Vetted** stamps and per-skill jobs and rating, the **earned portfolio** (section 2), their record **as a hirer**, training completed (linked to the provider), and businesses they run.

**Never on the page:** phone number, NIN, exact location, wallet or job addresses.

**Privacy controls (My Profile → Profile & portfolio):**
- *Public profile*: on by default. When it's off the link returns "not found", and the person is not linked from Market pulse or Nearby workers.
- *Show my full name*: off by default, so the page shows "Tunde B.".
- *Show how much I've earned*: on by default. Off hides the total and per-job earnings from everyone but the worker.

Names in **Market pulse** (employee/employer of the week, top hiring) and in **Nearby workers** now link to the profile or business page.

**Profile photo.** On Me, tap the photo (or "Add photo") to take or choose one. The app crops it to a square and shrinks it to 320 px JPEG before upload (`PUT /v1/me/avatar {image: dataURL}`, JPG/PNG/WebP up to 400 KB, checked by file signature; `DELETE /v1/me/avatar` removes it). It's served at `/v1/avatars/<userId>?v=<version>` (not served for suspended accounts) and shown on Me, the public profile, offers, Nearby workers and the Door Handshake; otherwise initials. It is never used to verify identity: that's the live face check. Schema: `017_avatars.sql`. Tests: `test/avatars.test.ts`.

**Me is split into tabs:** Profile, Skills (skills, rates, certificates), Trust & pay (verification, cash/transfer payments), Safety (safety contacts, shield, extra safety) and Settings (theme, business, help, log out). `/me?tab=<id>` opens a tab; old links like `/me#verification` and `/me#safety-contacts` still open the right one.

## 2. Earned portfolio (no uploads)

A worker's portfolio is **built only from work done and paid on Hourpay**. Nobody can add, edit or upload items, so a hirer can trust everything on it. (Manual uploads were removed in migration `006`, which drops `portfolio_items`.)

**What it shows:**
- **Totals:** jobs done (engagements with at least one paid shift), hours worked, amount earned (the worker's net after fees), number of hirers, and how many came back.
- **Rating:** the average from hirers, how many reviews, and a 5★–1★ breakdown.
- **Work history:** up to 30 recent jobs. Each shows the title, skill, area, days, hours, amount earned and the hirer's review (stars, comment, hirer's short name).
- **Per skill:** jobs done and rating for each skill on the profile.

**Reviews go both ways**, one per side per booking:
- The hirer rates the worker (this builds the worker's portfolio), and the worker rates the hirer (shown on job tickets as the hirer's rating, "New hirer" if none, and on the hirer's profile under *As a hirer*).
- Allowed only **after a paid shift**, by the two people in the booking. 1–5 stars, an optional comment up to 500 characters.
- **Editable for 7 days**, then locked.
- Phone numbers in comments are replaced with "[number removed]".
- Admins can **hide** an abusive, false or off-topic review with a reason (never just because it's negative). A hidden review stops counting and disappears from the profile but is kept. See [doc 16](16-admin-console.md).

**Where ratings appear:** the public profile, My Profile → Profile (a preview), job tickets (hirer rating), the offers list and Nearby workers (worker rating and jobs done).

## 2a. Trust score and verification levels

**Trust score (0–100)**, shown as a chip "Trust 87 · ★4.9 (64) · Rehired 11×" on offers (hirer's view), job tickets (worker's view of the hirer) and public profiles. It's computed live from Hourpay data only (`modules/trust.ts`):

| Part | Max | How |
|---|---|---|
| Identity | 40 | Level 1 → 30, Level 2 → 35, Level 3 (Verified+) → 40 |
| Reviews | 30 | average stars ÷ 5 × 30; no reviews yet = 15 |
| Reliability | 20 | approved shifts ÷ (approved + no-shows + shifts you cancelled); none yet = 10 |
| Repeat work | 10 | 2 per repeat booking with the same person, up to 5 |

Users see their own breakdown in My Profile → Verification & trust.

**Paying on cash and transfer jobs.** On a hirer's cash or transfer jobs, workers also see **"Paid workers on time X of Y"**: days the worker confirmed being paid without a report, out of days settled or confirmed unpaid by support. Two confirmed "I wasn't paid" reports and the hirer can only pay through the wallet (`cashRecordFor` in `modules/cash.ts`; see docs/02 §3.4).

**Verification levels** (My Profile → Verification & trust, `modules/verification.ts`):

| Level | Needs | Badge |
|---|---|---|
| 1 | NIN + live face check (onboarding) | Verified |
| 2 | Home address + a bank account whose name matches the NIN name (`POST /v1/kyc/level2`) | Verified |
| 3 | Two guarantors confirm by SMS link `/g/:token` (no sign-in) with their own full name and how long they've known the person | **Verified+** |

Guarantors can't be the user's own number; each can vouch once per person; pending ones can be removed. The address is never shown to anyone. *Production TODO:* bank-name lookup via the payout provider and an optional background check at Level 3. Workers can filter the feed by "Verified+ hirers".

**Verified+ is required for high-safety jobs** (categories with `high_safety`: cleaner, nanny, caregiver, driver, security guard, home tutor), as the PRD asks. The API refuses an offer from a worker below Level 3 (403 `verified_plus_required`), and checks again when an offer is accepted (by either side, before the hirer's face check), so an offer made before a worker's level dropped can't turn into a booking. Job tickets and job detail say "Verified+ workers only"; a worker below Level 3 sees a "Get Verified+" button that opens My Profile → Verification instead of Accept/Counter. Hirers are told at posting time, and an offer from a worker who isn't Verified+ shows without an Accept button. Set `VERIFIED_PLUS_FOR_HIGH_SAFETY=false` to switch it off (for example while the guarantor pool is small at launch).

## 3. Business pages (`/b/<id>`)

Approved businesses get a public page: name, "CAC verified" (the CAC number itself isn't shown), address, about, website, courses with prices, trades they assess, learners trained and assessments run. Owners edit the about, website and address, and share the page, from **Business console → Your public page**.

## 4. Custom job requests (skills not on the list)

A hirer can ask for any skill, not only the listed ones. Example: *"Sewing machine repair engineer, ₦25,000/h"*.

**How a hirer posts one:** in **Post a job**, type the skill in the search box. If it isn't listed (or none of the matches fit), the last choice is **＋ Request "sewing machine repair engineer"**. Pick it (or press Enter), then post as usual. The rate box can be typed into, so high specialist rates don't need hundreds of taps.

**Rules:**
- The skill name is 3–60 characters of real words, tidied ("  sewing   machine…" becomes "Sewing machine…"). Phone numbers, links and emails are refused.
- If the words exactly match a listed skill (e.g. "plumber"), the job is posted under that skill instead, so workers who have it are matched.
- Rate: any amount at or above the general floor (₦400/h). The hirer funds escrow as for any job, and workers can accept or counter.
- **Can't be "vetted only"**: there's no Hourpay skills test for it yet. Hirers are told to ask about experience in chat.
- Safety rules are the same as any job: face checks, the Door Handshake on a first home visit, SOS.

**Who sees it:** every verified worker in range, whatever their skills, because no profile can list that skill yet. The ticket shows the skill with a **Custom request** chip, and the job page asks workers to offer only if they can really do it.

**Behind the scenes:** the job uses a hidden `custom` category (never shown in skill pickers or the admin catalogue) and stores the hirer's wording in `jobs.custom_skill`. Custom requests aren't ranked as a skill in Market pulse.

**Staff (Admin → Marketplace → Custom requests):** requests grouped by wording, with jobs, live jobs, hirers, offers from workers, average and top rate, and places. When a skill keeps coming up:
- **Move jobs** to a listed skill (e.g. "tailoring" → Fashion designer), or
- **Add as new skill**: creates the skill (name, group, minimum rate) and moves the jobs to it. Set its skills test, fee and safety flag afterwards on the Skills page.

Either way, workers with that skill then get matched and the jobs count in Market pulse. Logged as `custom.map`. The Overview's "needs attention" list shows how many unlisted skills hirers have asked for.

## 5. Skill search (autocomplete)

Every place you pick a skill now uses the same type-to-search box:
- My Profile → add skill
- Post a job
- Nearby workers
- Learn a skill
- Business courses and the trades a centre assesses
- Admin screens

It matches every word typed against the skill's name, its group and common everyday words. For example, "tailor" finds Fashion designer, "figma" finds UI designer, "okada" finds Delivery rider, and "inverter" finds Solar installer. It works with arrow keys, Enter and Escape, and is built as an accessible combobox. Retired skills disappear from it everywhere.

## 6. Admin console (`/admin`, admins only)

> The console is now its own area with a sidebar, and it covers users, jobs, disputes, safety, payouts and settings too. See [16 · Admin console](16-admin-console.md). The tabs below are now sidebar pages.

| Tab | What staff can do |
|---|---|
| Overview | Users, verified users, workers, live jobs, vetted skills, open, passed and failed assessments, learners, businesses to review, open tickets; revenue to date from job fees, assessment fees and training commission |
| Skills | **Add a skill** (name, group, minimum hourly rate, how it's assessed, fee, pass mark, home/family safety flag). Edit any of these. **Retire** a skill, which hides it from new jobs, skills and courses but keeps history and badges. Each skill shows its workers, vetted count, question count (with a warning when it's below 5) and courses |
| Questions | Choose a skill, add multiple-choice questions (2–6 options, mark the right one), retire or restore questions |
| Vetting | Filter assessments by skill and status, with scores and assessor notes. See everyone currently vetted. **Grant** a badge (e.g. a recognised certificate checked by staff) or **remove** one (e.g. after upheld complaints). A reason is required, and it's written to `vetting_overrides` and the audit log |
| Training | Courses, learners and fees held; settle stuck enrolments (refund the learner or pay the provider); pause or resume courses. See [doc 16](16-admin-console.md) |
| Businesses | The CAC review queue (approve, reject, suspend) |
| Support inbox | WhatsApp tickets |

Every admin change is written to `audit_log`.

## 6a. Taking vetting back, and holding centres to account

**Badges to review** (Admin → Vetting). A sweep opens a review when a vetted worker gets `complaintsForReview` (2) or more problems in that skill since they were vetted (or since the last review): upheld disputes (refund or part pay), no-shows, open disputes, and 1-2 star hirer ratings. Staff see the evidence and decide:
- **Pause badge** (optional, while you look into it): hirers stop seeing Vetted, the certificate page says "Under review", and the worker can't buy a new assessment in that skill. The worker is told why.
- **Keep**: the badge stays (a paused one comes back with its old expiry date); only new complaints can reopen it.
- **Revoke**: the badge and certificate go (the public certificate link says revoked). Staff choose the wait before re-assessment (default 30 days), whether the retake must be at a different centre, and whether Hourpay pays for it. Ticking **The centre got it wrong** also voids the centre's result, so the centre loses its share (or repays it).

Remove badge in Vetting has the same options. Every decision needs a reason, is logged, and the worker is told.

**Centres** (Admin → Centres & audits → open a centre):
- **Void a result** (audit queue): the badge comes off; a held share is forfeited, a paid share is taken back from the owner's wallet. Anything the wallet can't cover is owed (the `clawback_due` account), and the centre's next shares pay it off first as they're released.
- **Re-check its passes**: for false accreditation, every pass in a date range (optionally one assessor's). *Review each* puts still-vetted workers in the badge queue; *Void all* voids them in one go, each worker getting a free retake at another centre.
- **Bar from assessing**: the person can't check in or record results at any centre, and centres can't add them. Lifting the bar needs a note.
- **Suspend**: no new candidates; held shares freeze (the payout sweep skips suspended centres); booked candidates are told and can book elsewhere or cancel for a refund. Staff set the conditions for coming back.
- **Reinstate**: only when staff have marked every condition met and nothing is owed (the owner repays from Business). The centre then works on probation: its next `probationResults` (20) results are all audited before it's paid.

**Practical evidence.** The assessor adds photos or videos of the candidate's work in the result sheet (the finished
piece, and the starting point if useful); a result can't be signed without at least one photo or video of the
finished work (`practicalEvidence`). Only an assessor qualified for that trade at the centre can add them, only
while the candidate is checked in, and they're kept once the result is in. Location data is removed.

**Answers & evidence** (Admin → Vetting, the badge queue and the audit queue) opens one attempt in full: every online
question with the worker's answer and the right one (shared-bank questions too, which workers don't see), the
practical's score and notes, and its photos and videos. The worker sees their own evidence on their result page.

Revoking a badge staff granted by hand (no assessment) still sets the wait; granting it again clears it.

The sidebar and Overview flag open badge reviews, pending audits, and suspended centres that have replied about a condition since staff last looked.

Owners see the conditions, what they owe and what's frozen on their Business page, and can say what they did for each condition.

## 7. API

```
GET/PUT  /v1/me/profile                      handle, headline, bio, profilePublic, showFullName, showEarnings; GET includes the portfolio summary
POST     /v1/engagements/:id/review          {rating 1–5, comment?}  either party, after a paid shift, editable 7 days
GET      /v1/public/profiles/:handle         no login: skills, portfolio {summary, jobs}, asHirer
GET      /v1/public/businesses/:id           no login, approved only
POST     /v1/jobs {category: "custom", customSkill, …}   custom request (also /v1/jobs/ai-draft)
PUT      /v1/businesses/:id/profile          owner: about, website, address

GET      /v1/admin/overview
GET/POST /v1/admin/categories · PATCH /v1/admin/categories/:slug
GET      /v1/admin/questions?category= · PATCH /v1/admin/questions/:id
GET      /v1/admin/assessments?status=&category=
GET      /v1/admin/vetted · POST /v1/admin/vetted {userId, category, action, reason}
GET      /v1/admin/workers?q=
GET      /v1/admin/training · POST /v1/admin/training/:id · POST /v1/admin/enrollments/:id   (doc 16)
GET      /v1/admin/users/:id/reviews · POST /v1/admin/reviews/:id {hidden, reason}
GET      /v1/admin/custom-requests · POST /v1/admin/custom-requests/map {skill, category}
```

Schema: `apps/api/src/migrations/004_profiles_portfolio_admin.sql`, `006_reviews_earned_portfolio.sql`, `007_custom_job_requests.sql`. Code: `apps/api/src/modules/reviews.ts`. Tests: `apps/api/test/profiles-admin.test.ts`, `reviews.test.ts`, `custom-requests.test.ts`.
