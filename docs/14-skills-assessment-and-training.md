# 14 · Skills assessment, Vetted badge and training marketplace

**Goal:** a hirer should be able to trust that a worker can actually do the trade, without running their own interviews and trade tests. Workers prove it once per trade and carry a **Vetted** badge. Workers who don't yet have a skill can learn it from verified Nigerian training businesses. Both sides are new revenue for Hourpay and for partner businesses.

## 1. Three levels of trust

| Badge | What it proves | How |
|---|---|---|
| **Verified** | This is a real, identified person | NIN plus an active face check at onboarding (doc 13) |
| **Vetted** (per trade) | This person can do *this* trade | Paid assessment: online test, an in-person practical at an approved centre, or both. Face-checked so nobody can sit it for someone else |
| Shifts done / rating | They turn up and do good work | Hourpay job history |

Vetting is **per trade**. A worker with Electrician and Solar installer can be vetted in one, both or neither. The badge lasts **24 months**, and renewal opens in the last 60 days.

## 2. How each trade is assessed

| Mode | Used for | Fee (MVP default) | Steps |
|---|---|---|---|
| Online | Desk and tech trades: data analyst, cyber security, software, UI/graphic design, accountant, secretary, social media, teachers | ₦2,000 | Face check → 15-min timed multiple-choice test **written for this candidate by AI** (bank as fallback) |
| Online + practical | Trades where safety or trust matters most: electrician, plumber, solar installer, mechanic, driver, caregiver, nanny, security guard, chef, fashion designer, barber, hairstylist, home tutor | ₦6,000 | Online test first (to filter), then a practical at a centre |
| Practical | Hands-on trades: painter, tiler, carpenter, farm hand, cleaner, cobbler, etc. | ₦5,000 | Practical at a centre |

Fees, mode and pass mark live on the `categories` row, so ops can change them per trade without a release.

**Online + practical trades need both parts passed.** Passing the online test alone doesn't make a worker Vetted. It only unlocks booking the practical. The badge and the certificate are issued only when the practical is passed too, so a pass on the online part alone gives no badge, no certificate and no "vetted only" jobs. The app says this on the trade's card in Grow, in the pay sheet, on the online result screen ("Online part passed. You're not Vetted yet…") and on the assessment page until the practical is done.

**The online test is tailored to the trade and generated for each candidate.** When the test starts, our Claude model (`config.ai.model`) writes about 10 multiple-choice questions for that trade, using the titles and descriptions of real jobs recently posted for it on Hourpay, so the test matches the work hirers actually ask for. It's told to cover safety, methods, tools, materials and diagnosis as practised in Nigeria, to mix easy, medium and hard, and never to repeat any question the candidate saw in an earlier attempt. Every question is checked before use (exactly 4 distinct options, one answer, no "all of the above") and the options are shuffled. Questions are stored with the attempt (`assessment_questions.source='ai'`, `assessment_id`), never added to the shared bank, so no two candidates get the same test and answers can't be passed around. The answer key never leaves the server. If the model is unavailable, the test comes from the reviewed bank; if that's too thin too (under 5 questions), the candidate is asked to try again later and can still cancel for a refund. With AI off and a thin bank, the trade falls back to practical-only.

**"Token" = the assessment fee.** The candidate pays from their Hourpay wallet in naira. The money sits in an assessment escrow account until there's a result, and the fee is refunded in full if they cancel before starting.

### Several skills

A worker can have many skills and get vetted in each one separately: each trade has its own fee, test, result and 24-month badge, and they can run in parallel (one open assessment per trade at a time).

An assessment centre can assess every trade its organisation has qualified professionals for. The owner keeps the centre's list of trades (Business → Trades and assessors; a trade can't be dropped while candidates are booked for it) and names each assessor **with the trades they're qualified in**. Only the owner or an assessor named for that trade can sign its result.

When a worker has practicals waiting in several trades, booking shows which centres can do the others too ("Also assesses your Tiler practical"), and they can book them at the **same centre and time as one visit**. One check-in (face check + code) covers every trade booked at that centre on the same day (Lagos time); a practical booked for another day keeps its own check-in; each trade is then assessed and signed by someone qualified in it, and the candidate taps Finish for each. Practicals at *different* centres must be at least 3 hours apart.

### The practical, step by step

1. The candidate books an **approved assessment centre** that covers the trade, **nearest first** (distance from their base to the centre's city; then same city, then same state). Centres are partner businesses that turned on "Assessment centre" for the trades they can assess. Nobody can book a centre they own.
2. **On the booked day** (Lagos time), at the centre, the candidate taps **Check in**: an **active face check on their own phone** gives a 6-digit code that's valid for 15 minutes. Check-in isn't offered on other days. The one exception is the hour before a slot, which covers a slot just after midnight. Before the day, the app says "Check in on Wednesday, 9 December". After a missed day, it says "You missed this practical… Reschedule it".
3. The assessor enters the code in the centre console. That console shows the candidate's name, when the face check passed, and their ID match score, so the assessor confirms that the person in front of them matches.
4. The candidate does the practical task. When it's done they tap **Finish** on their own phone: a second active face check, so the person who checked in is the person who did the work.
5. The assessor who checked them in records pass or fail, a score and written notes, and **signs the result with their own face check**. A pass can't be recorded until the candidate's finish check is in. The audit log records who signed.
6. On a pass, the skill is marked Vetted for 24 months. On a fail, the candidate can retake after 7 days with a new fee. Training providers are suggested to them.

### Moving or cancelling a booked practical

| | When | What happens |
|---|---|---|
| **Reschedule** (new time and/or centre) | Up to **2 hours** before the slot, or any time after a missed one | The booking moves and any check-in code is cleared. Allowed **twice** per assessment (`rescheduleLimit`), and the app shows how many changes are left. |
| **Cancel** | Up to **24 hours** before the slot | *Practical-only* trades get the **full fee back** and the assessment ends. *Online + practical* trades keep the online result and nothing is refunded, because the online part has been used. The booking is removed and they can book the practical again later. |
| Within 24 hours | | No cancelling. They can still reschedule until 2 hours before. |
| **Missed** (the day passed without a check-in) | | No check-in and no cancelling. The only option is to reschedule, which counts as one of the two changes. With no changes left, they contact support. |

Settings: `vetting.checkinEarlyMin` (60), `rescheduleLimit` (2), `rescheduleCutoffMin` (120), `cancelBookingHours` (24). API: `POST /v1/assessments/:id/book` on a booked assessment is a reschedule; `POST /v1/assessments/:id/cancel` also cancels a booking. Each assessment returns `booking {missed, reschedulesLeft, canReschedule, canCancel, cancelRefunds, canCheckIn}`. Schema: `019_practical_reschedule.sql`.

## 2a. Paying centres, and stopping vetting fraud

**How centres are paid.** 70% of the fee for every practical they run (Hourpay keeps 30%). It's the **same for a pass or a fail**, so passing someone earns the centre nothing extra. The share stays in the assessment's escrow for **14 days** after the result (`centreHoldDays`), then a sweep pays it into the centre owner's Hourpay wallet, from where they withdraw to their bank. A result under audit isn't paid until it's cleared. The centre console shows when each share is paid.

**What could go wrong, and the control for each:**

| Risk | Control |
|---|---|
| Someone else (e.g. a qualified staff member) sits the practical for the candidate | Active face check on the **candidate's own phone** at check-in, matched to their NIN photo; the centre can't check them in if that face check was done on the assessor's phone. A second face check when they **Finish**; a pass can't be recorded without it |
| Assessor passes a friend, relative, employee or someone who paid them | Named assessors only, per trade. The owner adds qualified staff by phone with the trades each is qualified in; each needs their own verified Hourpay account and **signs every result with a face check**, so each result traces to a person. Nobody can assess someone they've **worked with on Hourpay**, who has **used the same phone**, or who **works at the same centre**; the owner can't be assessed at their own centre. Whoever signs a result must be named for that trade, and the conflict and own-phone checks run again at signing |
| Centre passes everyone to attract candidates | Pay doesn't depend on the outcome. **Pass-rate monitoring**: Admin → Centres & audits flags a centre 20+ points above the network pass rate (over 10+ results), or whose vetted workers later get disputes, no-shows or low ratings in that trade |
| Fake results slip through | **Random audits**: about 10% of practical passes are held for a Hourpay audit (a call with trade questions, a short online re-check or a mystery visit). Staff can also flag any practical while its share is held, e.g. after a complaint. **Void** removes the Vetted badge, and the centre forfeits its 70% (Hourpay keeps the whole fee; the candidate isn't refunded) |
| A centre keeps cheating | Suspend it in Admin → Businesses: it stops appearing to candidates. Voided results stay on its record |

*Next steps (not built):* photo evidence of the finished work taken in the app with the candidate in frame; a short AI-written oral check the auditor reads out; and clawback from a centre's future payouts when fraud is found after it was paid.

## 3. Where hirers see it

- **Offers**: a Vetted stamp next to the worker's name for that trade.
- **Workers near you**: vetted workers are listed first. Filters: **Vetted only**, Within 5 km, Verified+, ★ 4.5+, Trust 70+, Rehired, 5+ jobs done.
- **Post a job → "Only vetted workers"**: unvetted workers get `403 vetting_required` when they try to send an offer, with a link to get vetted. The job feed shows "Vetted workers only" on the ticket.

## 3a. Certificates: view, share, save as PDF

Every Vetted badge comes with a **certificate**, one per worker per trade, listed under **My Profile → Certificates**. The worker can **View** it, **Share** it (the phone's share sheet, WhatsApp first) and **Save PDF** (a print layout of A4, no PDF library).

- **The certificate is a page we host**, at `/v/<number>` (e.g. `/v/HP-ELE-7K3Q9`), with a QR code that opens it. Anyone can check it without logging in, and the page shows **Valid**, **Expired** or **Revoked** at the top. A doctored printout or screenshot still points to the real page, so forgery doesn't work.
- **What it shows:** full name (it's an identity credential the worker chooses to share), the trade, how they were vetted (online test, practical, both, or a trade qualification checked by staff), the centre for a practical, first issued, renewed, valid until, and identity level (ID verified or Verified+).
- **What it never shows:** phone number, NIN, address or failed attempts. **Scores** stay off unless the worker turns on "Show my scores" for that certificate (a pass is a pass; 61% next to 95% would only hurt).
- **Renewal keeps the number**, with a new expiry, so links and printouts already shared keep working. Staff revoking the badge, or an **audit void**, marks it **Revoked** at once. A worker who removes a skill and adds it back keeps the badge while the certificate is valid.
- **Share links** are `/c/<number>`: a small page from the API with link-preview tags (name, trade, valid until), which forwards to `/v/<number>`. In production, route `/c/*` on the web domain to the API (in dev, Vite proxies it).
- Certificate numbers are `HP-<trade>-<5 characters>` from an alphabet without 0/O or 1/I/L. Admin → Vetting shows each worker's number.

*Not built yet:* a picture for the link preview (WhatsApp shows the text card for now), and a "Check a certificate" box on the website where a hirer types a number.

## 4. Businesses: training providers and assessment centres

Any identity-verified user can register a business:

- Name, **CAC number** (RC/BN/IT/LP/LLP), state, city, address, about
- **Offers training?** If yes, they list courses with their own price, format (in person, online or hybrid), duration and seats.
- **Assessment centre?** If yes, they choose which trades they can assess.

Registration needs a fresh face check from the owner. Hourpay staff check the CAC number on the CAC public search and approve, reject or suspend it from the admin **Businesses** queue. Only approved businesses appear to learners and candidates.

### Training flow
Learner pays → money held in **enrolment escrow** → provider marks the learner **complete** → provider is paid **85%**, Hourpay keeps **15%**. The learner can cancel within **48 hours** for a full refund. After completing, the learner is pointed to "Get vetted in <trade>", which is the path from learning to earning.

Examples the catalogue already covers: plumbing, painting, farming, graphic/UI design, cyber security, data analysis, barbering and fashion design.

## 5. Revenue

| Stream | Hourpay share | Partner share |
|---|---|---|
| Online-only assessment | 100% | – |
| Assessment with a practical | 30% | 70% to the centre |
| Training course | 15% commission | 85% to the provider |

Illustration: 2,000 electricians vetted each month at ₦6,000 gives ₦12m GMV, of which ₦3.6m goes to Hourpay and ₦8.4m to centres. Assessment centres also get a steady stream of walk-in candidates, which they can convert to training.

## 6. Face checks: on both sides, not only withdrawals

Face checks prove that the right person is behind the account at the moments that matter. The full list now:

| Action | Who | Freshness |
|---|---|---|
| Onboarding (NIN + face) | Everyone | Active check, now |
| Post a physical job | Hirer | Within 30 days |
| **Send an offer for a job** | Job seeker | Within 30 days |
| Accept a home/family job, confirm a worker | Both | Within 24 h |
| Clock in (home/family roles), Door Handshake | Both | Now |
| Withdraw (first one, at or above the shield, or from a new phone), raise the shield | Both | Now |
| Pay a fee or course from the wallet | Both | Never (only if a risk signal is raised) |
| **Start an online assessment / check in for a practical / finish a practical** | Candidate | Active check, now |
| **Sign an assessment result** | Assessor | Now |
| **Register a business** | Owner | Now |
| New device | Everyone | Steps up the sensitive actions above |

"Now" means within 5 minutes on the same device. SOS is never gated.

## 7. API

```
GET  /v1/vetting/catalog                    fee, mode, pass mark per trade
GET  /v1/assessments                        mine, with `next` step
POST /v1/assessments {category}             pay from the wallet (Idempotency-Key; 409 insufficient_funds {shortByKobo} if short)
POST /v1/assessments/:id/cancel             refund while unstarted
POST /v1/assessments/:id/online/start       face check (active) → questions + deadline
POST /v1/assessments/:id/online/submit      {answers} → score, passed, next
GET  /v1/assessment-centres?category=       approved centres (not your own)
POST /v1/assessments/:id/book               {centreId, slotAt}
POST /v1/assessments/:id/checkin            face check → 6-digit code
GET  /v1/centre/assessments                 centre console
POST /v1/centre/checkin {code}
POST /v1/centre/assessments/:id/result      {passed, score, notes}, assessor face check
POST /v1/admin/questions                    add to a question bank

GET  /v1/me/certificates                    mine, with scores (owner only)
PUT  /v1/me/certificates/:number            {showScore}
GET  /v1/public/certificates/:number        no login: status, holder, trade, method, centre, dates
GET  /c/:number                             share link: link-preview HTML → /v/:number

POST /v1/businesses                         register (face check)
GET  /v1/businesses/mine                    with courses and learners
GET  /v1/admin/businesses?status=  ·  POST /v1/admin/businesses/:id/review
POST /v1/businesses/:id/programs  ·  PATCH /v1/programs/:id {active}
GET  /v1/training?category=&mode=
POST /v1/training/:id/enroll  ·  GET /v1/enrollments
POST /v1/enrollments/:id/cancel  ·  POST /v1/enrollments/:id/complete
```

Schema: `apps/api/src/migrations/003_vetting_training.sql`, certificates in `014_certificates.sql`. Tests: `apps/api/test/vetting.test.ts`, `apps/api/test/certificates.test.ts`.

## 8. Before launch

- **Question banks**: the seed has 6 starter questions each for 10 trades. Commission trade bodies (e.g. NIEEE for electrical work, the plumbers' association) to write and review at least 40 questions per trade, rotate them, and track how each question performs.
- **Practical rubrics**: a written checklist per trade (for example: isolates and proves dead, terminates a socket, tests polarity), so centres score consistently. Ops should audit a sample of results and re-check centres with unusually high pass rates.
- **Centre agreements**: an SLA, how disputes are handled, the right to suspend, and an assessor code of conduct.
- **Fraud**: watch for the same device across many candidates, and pass rates per centre and per assessor. A centre caught passing people who can't do the work loses its status and its unpaid share.
- **NIN-verified certificates**: later, issue a verifiable certificate (QR code to a Hourpay page) that workers can share off-platform.
