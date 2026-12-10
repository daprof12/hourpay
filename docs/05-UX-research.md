# 05 · UI/UX Research

> Method: desk research + proto-personas (to be validated with the primary research plan in [Market Research §9](01-market-research.md#9-research-plan-primary)).

---

## 1. Design principles (Hourpay-specific)

| # | Principle | What it means in the UI |
|---|---|---|
| 1 | **Money is visible, always** | Every job card shows the rate, the hours and **"Funded ✓"**. The wallet splits balances into clear buckets. No hidden fees |
| 2 | **Dignity over gamification** | Workers are professionals, not "gig units." Profiles read like a craftsperson's record, with no confetti and no cartoon mascots |
| 3 | **One thumb, one decision** | Each screen has one primary action in the thumb zone (bottom 40%). Secondary actions sit in sheets |
| 4 | **Safety is ambient, not alarming** | The SOS is always within reach during a visit, styled calm and solid, never flashing. Safety info appears when relevant, not as a wall of warnings |
| 5 | **Low data, low literacy friendly** | Icon + word labels, numbers as numerals, voice-note input, readable at 16 px base, works on 3G |
| 6 | **Show the receipt** | Every hour, payment and approval has a receipt-like record. Paper-like visual language reinforces trust |
| 7 | **Local by default** | ₦, Nigerian phone formats, local landmarks in addresses ("opposite First Bank"), Pidgin copy option |

---

## 2. Proto-personas

### 2.1 Tunde, 38, Electrician, Ibadan (Worker, blue-collar)
- **Device:** Tecno Spark, 3 GB RAM, MTN data bundles, often low battery
- **Today:** gets work from 2 contractors and church members. Idle 2–3 days a week
- **Pains:** clients delay payment, haggle after the job, no proof of past work
- **Goals:** steady jobs within 10 km, paid same day, show photos of clean installations
- **Quote (proto):** *"If the money is there before I come, I'll come."*
- **Design implications:** "Funded" badge front and centre, photo-first portfolio, big type, Yoruba/Pidgin option, offline timesheet

### 2.2 Mrs. Adaeze, 61, Retired Accountant, Enugu (Worker, white-collar/remote)
- **Device:** iPhone (from her children), comfortable with WhatsApp
- **Today:** retired, pension delayed, feels "wasted"
- **Pains:** CV process is humiliating at her age. Jobs ask for "25–35 years old"
- **Goals:** 3–4 h/day bookkeeping for SMEs, respect, recognition
- **Design implications:** no age display, "Years of experience" emphasised, verified ICAN badge, large-text mode, appreciation notes visible

### 2.3 Zainab, 24, Video Editor, Kano (Worker, digital)
- **Device:** mid-range Samsung + laptop
- **Pains:** Fiverr saturated, payouts in USD hard to withdraw, local clients don't pay
- **Goals:** local clients, set her rate, build a portfolio she can share
- **Design implications:** portfolio video embeds, counter-offer flow, shareable public profile, remote job mode with milestones

### 2.4 Kemi, 34, Mother of 2, Lekki (Hirer, household)
- **Pains:** past nanny stole, agencies charge ₦150k and send unverified people, needs a weekend cleaner and a maths tutor
- **Goals:** verified, nearby, safe, pay only if they show up
- **Design implications:** Verified+ filter, guarantor and background badges, one-sentence AI posting, hourly approval

### 2.5 Mr. Bello, 45, HR Manager, retail chain, Abuja (Business)
- **Pains:** weekend promo staff, cashiers on short notice, agencies slow, payroll headache
- **Goals:** bulk hire, attendance proof, one invoice
- **Design implications:** desktop web app, bulk post, roster view, bulk timesheet approval, CSV export, roles

### 2.6 Ngozi, Programme Manager, State Skills Agency (Partner)
- **Goals:** prove her trainees are placed and earning
- **Design implications:** cohort dashboard, consent-based visibility, exportable outcomes

### 2.7 Seun, Trust & Safety Agent (Admin)
- **Goals:** handle SOS fast, make fair dispute decisions
- **Design implications:** dense, keyboard-driven console, map + timeline, evidence side-by-side, reason codes

---

## 3. Journey maps (current state → Hourpay)

### 3.1 Worker: finding work
| Stage | Today | Emotion | Hourpay |
|---|---|---|---|
| Aware of work | Hears via friend / WhatsApp group | 😐 random | Push: "Funded job 2.4 km away · ₦3,000/h · 4 h" |
| Evaluate | Calls, asks questions, unsure of pay | 😟 | Card shows rate, hours, distance, hirer rating, Funded ✓ |
| Commit | Agrees verbally, travels | 😬 risk | Accept or counter in 1 tap. Address revealed after confirmation |
| Do the work | Unrecorded, scope creep | 😤 | Clock-in, timesheet, overtime request |
| Get paid | Chases payment for days | 😡 | Auto-release after 24 h. Instant withdrawal |
| Reputation | Lost | 😞 | Review + job added to portfolio + Trust Score ↑ |

### 3.2 Hirer: finding help
| Stage | Today | Hourpay |
|---|---|---|
| Need arises | Ask friends, agency | "What do you need done?" + AI draft |
| Find | Wait days | Offers arrive in minutes with trust panels |
| Trust | Gut feeling, guarantor letters | Verification level, reviews, rehire count |
| Supervise | Can't verify hours | Clock-in proof, live status |
| Pay | Cash, disputes | Escrow release, receipt |

---

## 4. Information architecture

### 4.1 Worker mode (bottom nav, 4 items + SOS in context)
```
Jobs (feed: List | Map, filters, watch areas)
  └ Job detail → Offer sheet (Accept / Counter) → Chat
Work (active & upcoming engagements, timesheets, clock-in)
  └ Engagement → Shift → Clock-in/out, SOS, Overtime, Report
Wallet (balances, withdraw, statements, Benefits)
Me (profile/portfolio, skills & rates, verification, trust report, settings, safety contacts, help)
```

### 4.2 Hirer mode
```
Home (post a job CTA, active jobs, suggested workers, re-hire)
Jobs (my posts → offers → engagements → timesheets & approvals)
Wallet (fund, escrow by job, receipts, invoices)
Me (profile, verification, saved workers, business workspace, settings)
```

### 4.3 Admin console (left rail)
```
Overview · Safety · Users · Verification · Jobs · Disputes · Finance (Ledger, Payouts, Reconciliation) · Catalog · Pricing · Risk · Moderation · Partners · Comms · Reports · Compliance · Settings
```

---

## 5. Heuristics & patterns chosen (with rationale)

| Decision | Rationale |
|---|---|
| Bottom navigation (mobile), left rail (≥ 1024 px) | Thumb reach on mobile. Density on desktop |
| **Bottom sheets** for offers, counters, filters | Keeps context (the job) visible. Familiar from ride-hailing |
| **Stepper with progress** for posting (4 steps: What → When & where → Pay → Review & fund) | Reduces cognitive load. Each step is saved as a draft |
| **Ticket/receipt card** for money and timesheets | Perforated edge + monospaced numerals signal "official record" and differentiate from generic card UIs |
| Rate entry as **stepper + keypad** (±₦100) | Avoids typos on money. Shows guidance band inline |
| **Skeleton screens** (not spinners) | Perceived speed on slow networks |
| Optimistic UI for chat & accept, **pessimistic for money** | Money actions wait for server confirmation and show a clear pending state |
| Confirmation via **hold-to-confirm** for SOS and releases > threshold | Prevents accidental triggers without adding a dialog |
| Empty states that teach | e.g. "No jobs within 5 km yet. Add a watch area or widen to 15 km" |
| Error copy: what happened + what to do | "Payment didn't go through. Your bank didn't respond. Nothing was charged. Try again or use transfer." |

---

## 6. Content & voice
- **Tone:** respectful, direct, warm. Speak like a trusted senior colleague
- Use "hours," "rate," "funded," "approved," "paid." Avoid "gig," "task," "hustle"
- Numbers: `₦3,000/h` · `4 h/day × 3 days` · `₦36,000 total`
- Microcopy examples:
  - Feed empty: *"Quiet around you right now. We'll ping you the moment a funded job lands."*
  - Funded badge tooltip: *"The hirer has already deposited this money. It's held safely until your hours are approved."*
  - SOS hint: *"Hold for 1.5 s to call 112 and alert your safety contacts."*

## 7. Accessibility checklist
- Contrast ≥ 4.5:1 body, ≥ 3:1 large text & UI boundaries, in **both themes**
- Focus visible (2 px ring + offset), logical order, skip links on web
- Screen reader labels on icon buttons, live regions for offer/timer updates
- Motion: respect `prefers-reduced-motion`. No essential info in animation
- Don't rely on colour alone: status uses icon + label + colour
- Forms: labels always visible (no placeholder-only), inline errors linked via `aria-describedby`

## 8. Usability test plan (MVP)
| Task | Success criterion |
|---|---|
| Sign up and reach L1 | < 5 min, no assistance |
| Post a job using AI draft and fund it | < 3 min |
| Find a job and counter-offer | < 60 s from notification |
| Clock in on site | < 20 s |
| Trigger SOS (in test mode) | < 3 s, 100% discoverability |
| Withdraw earnings | < 45 s |

Run with 8 participants per persona group, moderated, in Lagos and Kano, on participants' own phones.
