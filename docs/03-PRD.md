# 03 · Product Requirements Document (PRD)

> Product: **Hourpay**, the hourly work marketplace · Version: 1.0 (MVP + V1) · Owner: Product
> Platforms: mobile-first responsive web → PWA → Android → iOS
> Related: [SRS](04-SRS.md) · [UX research](05-UX-research.md) · [Flows](06-process-flows.md) · [TDD](10-TDD.md)

---

## 1. Problem statement
Skilled Nigerians can't reach the work that exists around them. CV-driven job boards ignore most categories, employers don't trust strangers, and workers don't trust employers to pay. Hourpay turns **hours** into a safe, tradeable unit: workers set their rate, employers fund escrow, and every completed hour becomes verified reputation.

## 2. Goals & non-goals

### Goals (12 months)
| # | Goal | Metric | Target |
|---|---|---|---|
| G1 | Make work findable without a CV | % of hires with zero CV uploaded | > 90% |
| G2 | Fast matching | Median time from funded post to accepted offer | < 2 h (physical, urban) |
| G3 | Guaranteed pay | Approved hours paid out within 24 h | > 99.5% |
| G4 | Trust | Dispute rate / safety incidents per 10k hours | < 2% / < 0.5 |
| G5 | Repeat value | Employer rehire within 60 days | > 35% |
| G6 | Livelihood | Median monthly earnings of active workers | ≥ 2× minimum wage |

### Non-goals (v1)
- Full-time salaried payroll/HRIS (export only)
- Cross-border payouts and foreign currency
- Workers bidding on fixed-price projects (v2: "Project mode")
- Hourpay employing workers directly (we are a marketplace, not a staffing agency)

---

## 3. Users & roles

| Role | Description | Platform |
|---|---|---|
| **Worker (Talent)** | Offers hours in one or more categories | App / PWA |
| **Hirer (Individual)** | Household or individual posting jobs | App / PWA |
| **Business Owner** | Owns a business workspace, billing | Web + app |
| **Business Member (HR/Manager)** | Posts, shortlists, approves within limits | Web + app |
| **Placement Partner** | Training agency / NGO viewing cohort outcomes | Web dashboard |
| **Admin roles** | Super Admin, Ops, Trust & Safety, Support, Finance, Compliance, Content/Catalog, Analyst (read-only) | Admin console (web) |

> One account can be both Worker and Hirer. Switch mode with a top-level toggle, so there's one identity, one trust record and one wallet with separate ledgers.

---

## 4. Release plan

| Release | Scope |
|---|---|
| **MVP (P0)** | Onboarding + phone OTP, NIN KYC, worker profile, 30 seeded categories + custom, job post with AI draft, nearby feed, offers & counter-offers, escrow funding, clock-in/out (geofence + selfie / QR), timesheets, manual + auto approval, payouts, ratings, SOS→112, trusted contacts, admin: users, KYC queue, jobs, disputes, payouts, reports |
| **V1 (P1)** | Watch areas, Pro subscription, Business workspace (seats, roles), recurring shifts, milestones/conditional payment, remote work check-ins, safety check-in timers, live location share, guarantors, boosts, Benefits (micro-pension, HMO), local languages, voice-note posting |
| **V2 (P2)** | Project mode (fixed price), placement-partner dashboards, Labour Rate Index, USSD alerts, Hubs, public API, team/crew hiring (a foreman + crew) |

---

## 5. Features & requirements: user side

Priority: **P0** = MVP, **P1** = V1, **P2** = later.

### 5.1 Onboarding & identity (P0)
- Sign up with phone number + OTP (SMS, WhatsApp fallback). Email optional
- Choose intent: *Find work*, *Hire*, or *Both*
- Progressive KYC with visible **verification levels**:
  - **L0** Phone verified → browse only
  - **L1** NIN + selfie liveness/face match → can accept/post jobs up to ₦50k escrow
  - **L2** + address + bank account name match (BVN-backed account lookup) → unlimited jobs, withdrawals
  - **L3** + guarantor(s) and/or background check → "Verified+" badge, required for domestic, driver and childcare categories
  - **Business:** CAC number lookup + director NIN
- **Ongoing liveness re-verification for both workers and hirers**, risk-based (P0). Verification isn't a one-time event. A quick face check (passive liveness + match to the NIN-anchored photo) is required at high-stakes moments:
  - **Both sides:** new device, phone/PIN change, account recovery, dormant reactivation, bank change, large or first withdrawals, risk flags
  - **Workers:** every clock-in for high-safety categories (domestic, childcare, caregiver, driver, security), first shift with any new hirer, an occasional mid-shift presence check on long high-safety shifts
  - **Hirers:** posting physical jobs (30-day freshness), confirming a worker to a private residence (24 h freshness), and the **Door Handshake** at the worker's arrival
  - Full policy matrix, fallbacks, accessibility and privacy rules: [13 · Liveness & Identity Assurance](13-liveness-and-identity-assurance.md)
- Language: English, Pidgin, Yoruba, Hausa, Igbo (P1). Content-light screens, icons with labels
- Data-saver mode: low-res images, no autoplay, cached feed

**Acceptance:** a new worker reaches L1 and a published profile in **≤ 5 minutes** on a 3G connection.

### 5.2 Worker profile = live portfolio (P0)
- Skills: pick categories (search + browse + custom), years of experience, **own hourly rate per category**, min hours per job, availability calendar, travel radius
- Work modes: Physical / Remote / Hybrid per category
- Portfolio: earned, not uploaded. Built automatically from paid jobs on Hourpay: jobs done, hours, earnings (worker can hide), and hirers' ratings and reviews
- **Job history** (auto-built from completed jobs): category, duration, rating, employer type, rehired flag
- Public trust panel: Trust Score, verification level, completion rate, on-time rate, response time, rehire count, reviews (per category)
- Shareable public profile link (`hourpay.live/@handle`), with privacy controls on what is public
- Optional CV upload (for HR users who want it). Never required

### 5.3 Job posting (Hirer) (P0)
- Fields: category (or custom), title, **AI-drafted description & responsibilities** (editable), work mode, location (pin + address, hidden until acceptance, showing approximate area only), start date/time, **rate per hour**, **hours per day**, **number of days** or recurring schedule, number of workers needed, requirements (verification level, gender preference only where lawful and safety-related e.g. domestic live-in, tools provided?), payment rule
- **AI assist:** input = one sentence, voice note (P1) or a few keywords → output = title, description, responsibilities, required skills, suggested rate band for the area (from Rate Index), suggested hours. Hirer must review before posting. AI never invents pay terms and flags risky or illegal content
- **Rate guidance:** shows the median and range for the category + area. Blocks posts under the minimum-wage hourly floor
- **Cost preview:** `rate × hours/day × days × workers + service fee = total to fund`
- **Payment rule** (choose one):
  - *Auto-pay*: hours auto-approved **X hours** after clock-out (default 24 h) unless disputed
  - *Daily approval*: hirer approves each day's timesheet
  - *Milestones / conditions*: define deliverables. Pay releases per milestone on approval
  - *Approve on completion*: full release at end (max 14-day hold)
- **Funding:** job goes **live only when escrow is funded** (bank transfer to virtual account, card, wallet balance). Partially funded multi-week jobs fund week-by-week (P1)
- Visibility: Nearby (default radius), City, Remote nationwide, or **Invite-only** (send to specific workers / saved team)

### 5.4 Discovery & matching (P0)
- **Worker feed:** jobs matching their categories within their radius + watch areas, sorted by relevance (distance, rate vs. own rate, schedule fit, hirer rating). Map and list views
- **Push/WhatsApp alerts** for new matching jobs. Quiet hours respected
- **Hirer side:** "Suggested workers" ranked by fit score; filters (distance, rate, verification, rating, availability, language)
- **Watch areas** (P1): extra locations a worker wants requests from (e.g. home + a place they're relocating to)
- **Availability toggle** "I'm available now" for urgent jobs

### 5.5 Offers & negotiation, the inDrive mechanic (P0)
- Worker can **Accept at posted rate** or **Counter** with their own rate (and optionally different hours)
- Hirer sees all offers side by side with each worker's trust panel and can **Accept**, **Counter back** (max 2 rounds per pair) or **Decline**
- Hirer can also **directly invite** a worker at the worker's listed rate. The worker accepts or counters
- Offers expire (default 30 min for "Now" jobs, 24 h otherwise)
- If the accepted rate is higher than funded, the hirer tops up escrow before confirmation
- In-app chat opens after an offer is made. Phone numbers are masked; a proxied call is available after acceptance

### 5.6 Wallet, escrow & payments (P0)
- One wallet with balances shown: **Available**, **In escrow (funded jobs)**, **Pending release (worked, awaiting approval)**, **Withdrawable**
- Funding: personal virtual account (bank transfer), card, USSD (via PSP)
- Release: by payment rule. Every release creates a receipt
- Withdrawals: to verified bank account (name match), standard free (T+0 batch), instant ₦50
- Transaction PIN / biometric required for withdrawals and escrow releases above threshold
- Refund: unworked funded hours return to the hirer's wallet when the job is cancelled or ends early
- Statements: downloadable monthly statement (PDF/CSV), useful as income proof for loans
- **Benefits deductions** (P1): micro-pension %, HMO plan, savings pot, applied automatically on each payout

### 5.7 Work execution & timesheets (P0)
- **Physical jobs:** clock-in allowed only within the geofence (default 150 m, configurable) + **liveness selfie** (passive liveness + face match vs. KYC) **or** scan of the hirer's rotating QR code. **High-safety categories and first shifts with a new hirer always require the liveness selfie** (QR is an extra, not a substitute). Clock-out uses geofence + QR or selfie. Breaks supported
- **Proxy-worker prevention:** the person who clocks in must be the account holder. On long high-safety shifts, one random mid-shift presence check may be prompted. Hirers can request one "Confirm who is here" check per shift
- **Remote jobs:** start/stop timer + periodic check-in prompts + optional deliverable upload. Hirer can require milestone deliverables instead of time tracking. **No screenshot or keystroke surveillance** (privacy stance)
- Timesheet auto-built. Both parties see it in real time. Hirer can adjust with a reason, and the worker must accept or dispute
- Late/no-show detection: if not clocked in 15 min after start, the hirer is notified and the worker is prompted. Repeated no-shows hurt the Trust Score
- Overtime: worker requests extra hours → hirer approves → escrow top-up

### 5.8 Safety (P0, highest priority)
- **SOS button** visible on every active-job screen and in the header during visits: one long-press (1.5 s) → **dials 112** (Nigeria's national emergency number) via the native dialer. At the same time it **shares live location** with trusted contacts and the Hourpay Safety team, and starts a recorded incident
- **Trusted contacts** (up to 3): get the job details (address, hirer name, expected end time) when a physical job starts
- **Safety check-in timer** (P1): at expected end time + 30 min, the app asks "Are you safe?" No response in 10 min → escalate to trusted contacts → Safety team calls
- **Live location share** during the job window only (P1). Stops automatically at clock-out
- **Visit confirmation / Door Handshake:** both parties confirm arrival. For first visits to a private home, high-safety categories, night jobs (19:00–06:00), or when the worker turned on "Extra safety for me", this becomes a **mutual liveness handshake**:
  - The hirer sees the worker's verified photo next to the arrival selfie and confirms it's the person at the door
  - The hirer (or a nominated, verified on-site contact) passes their own quick liveness check
  - The worker sees "Hirer verified just now ✓"
  - Both get a 4-digit code to say aloud at the gate
  - On failure: the hirer is told "Do not admit", or the worker is told "You don't have to enter", with a penalty-free **Leave safely** option
- **Leave safely:** always available during a visit. Ends the visit without penalty, notifies trusted contacts and the Safety team, and is reviewed within 24 h
- **Two-sided verification:** hirers must be L1+ to post physical jobs. Workers can see hirer rating & verification before accepting
- **Category safety rules:** domestic, childcare, driving and live-in jobs require L3 workers; hirer address verification is recommended and shown
- Report & block from any profile/chat. Tap to report: harassment, unsafe site, payment pressure, discrimination, fraud
- In-app safety tips per category (e.g. meet in public for first-time tutoring)
- Women-safety option: workers can choose to see only jobs from verified hirers or business accounts

### 5.9 Trust Score (P0 basic, P1 full)
A transparent 0–100 score per worker (and a simpler one per hirer), explained to the user in plain language:

| Component | Weight | Signals |
|---|---|---|
| Verification | 20% | KYC level, guarantors, licences |
| Delivery quality | 30% | Ratings (Bayesian-smoothed), category-specific |
| Reliability | 25% | Completion rate, on-time clock-in, no-show, cancellations |
| Loyalty / rehire | 15% | Rehire rate, repeat hirers, tenure on platform |
| Conduct | 10% | Disputes lost, reports upheld, policy strikes |

Hirer score: funding reliability, approval timeliness, dispute rate, worker ratings of hirer, cancellations.
New users start at a neutral score with a "New" label, not penalised. "Report card" view shows exactly how to improve.

### 5.10 Ratings, reviews & reputation (P0)
- Both sides rate within 72 h of completion (double-blind: revealed when both submit or at deadline)
- Worker rated on: **Punctuality, Quality of delivery, Behaviour/Conduct, Communication**, overall stars + text + "Would rehire?"
- Hirer rated on: **Clear instructions, Respect, Payment promptness, Safety of workplace**
- Appreciation: optional tip and "Thank you note" (pinned on profile with consent)
- Badges: Top Rated (category), Rehired ×N, 100 Hours, Always On Time, Verified+, Programme-certified

### 5.11 Business workspace (P1)
- Multi-seat, roles: Owner, Admin, Hiring Manager (post + approve up to limit), Approver, Viewer
- Shared wallet with spend limits and maker-checker for releases above threshold
- Saved teams/talent pools, shortlists, notes, recurring shifts & rosters
- Invoices with VAT, payroll/timesheet export (CSV, Excel), cost centres
- HR mode: optional CV/portfolio request, structured questions instead of interviews, "trial shift" (paid 2–4 h trial)

### 5.12 Notifications (P0)
Push, in-app inbox, SMS for critical events (payout, OTP, SOS), WhatsApp templates (opt-in) for job alerts. Preference centre per channel and category.

### 5.13 Support & disputes (P0)
- Help centre, in-app chat with support, ticket status
- Dispute flow: raise within the approval window → freeze disputed amount only → evidence (photos, chat, timesheet, GPS log) → mediation (target 72 h) → resolution (release, partial, refund) → appeal once

---

## 6. Features & requirements: admin side (Admin Console)

| Module | Capabilities | Roles |
|---|---|---|
| **Dashboard** | Live GMV, hours, fill rate, active jobs map, SOS incidents, KYC backlog, payout health | All (scoped) |
| **User management** | Search, profile 360 (KYC, jobs, wallet, devices, reports), suspend/ban, reset device, merge duplicates, notes | Ops, T&S, Support |
| **KYC / verification queue** | Review failed auto-checks, face-match exceptions, document review, guarantor calls, approve/reject with reason codes | T&S |
| **Liveness & impersonation** | Liveness failure queue, Door Handshake failures, proxy-worker reports, agent video-verification scheduling and sessions, spoof-attempt review, fairness dashboard (false-reject rates by group/device), liveness policy config (freshness per action, versioned) | T&S |
| **Jobs & offers** | View/edit/unpublish jobs, flag illegal/unsafe content, force-cancel with refund | Ops |
| **Safety centre** | Live SOS incidents (map, timeline, location trail), call logs, escalation to police/partners, incident reports, post-incident follow-up | T&S (24/7) |
| **Disputes** | Queue, evidence viewer, timesheet + GPS replay, resolution actions, SLA timers, templates | Support, Finance |
| **Wallet & finance** | Ledger explorer, escrow balances, payouts queue, failed payouts retry, refunds (maker-checker), reconciliation with partner bank/PSP, fee config | Finance |
| **Catalog** | Categories, sub-skills, custom-job review & promotion to catalog, rate floors, safety rules per category, required verification level | Content |
| **Pricing & promotions** | Fee tables, subscription plans, promo codes, referral rewards | Finance + Super Admin |
| **Trust & risk** | Trust Score weights (versioned), fraud rules, velocity limits, device/IP graph, blocklists | T&S, Risk |
| **Content moderation** | Reviews, chat reports, profile media; AI pre-screen + human review | T&S |
| **Partners** | Placement partners, cohorts, PFA/HMO partners, Hubs | Ops |
| **Comms** | Broadcast push/SMS by segment, templates, quiet hours | Ops |
| **Reports & analytics** | Cohorts, funnels, category/state rate index, exports | Analyst |
| **Compliance** | NDPA data-subject requests (access/delete), consent logs, audit log viewer, retention jobs | Compliance |
| **Settings & access** | Admin users, roles (RBAC), SSO + hardware key MFA, IP allowlist, feature flags | Super Admin |

All admin actions are **audit-logged** (who, what, before/after, reason). Sensitive actions require a **reason code** and, for money movement, **maker-checker**.

---

## 7. Key user stories (sample)

| ID | As a… | I want… | So that… |
|---|---|---|---|
| US-01 | Plumber in Ibadan | to see jobs within 5 km and set my own rate | I stop depending on referrals |
| US-02 | Retired accountant | to offer 4 h/day bookkeeping remotely at my rate | I work with dignity without a full-time job |
| US-03 | Mother in Lekki | to post "after-school maths tutor, 3 days/week" in one sentence | I don't write a job description myself |
| US-04 | Video editor | to counter a low offer | I'm paid what I'm worth |
| US-05 | Hirer | money held until I approve the hours | I don't pay for no-shows |
| US-06 | Worker | proof the money is already funded before I travel | I don't waste transport fare |
| US-07 | Domestic worker | an SOS that calls 112 and alerts my sister | I feel safe at new homes |
| US-08 | HR manager | to hire 10 cashiers for a weekend sale and approve timesheets in bulk | I avoid agencies |
| US-09 | Programme graduate | my certificate shown as a verified badge | I get my first job without "experience" |
| US-10 | Trust & Safety agent | to see the SOS location trail in real time | I can coordinate help fast |

---

## 8. Seed category catalog (extendable; custom allowed)

**Agriculture:** farm hand, harvester, poultry attendant, fish farm attendant, agro-processing, tractor operator
**Construction & trades:** mason/bricklayer, tiler, carpenter, POP/ceiling installer, welder, painter, plumber, electrician, AC/refrigeration tech, solar installer, roofer, labourer, site supervisor, architect, quantity surveyor, interior decorator
**Mechanical & auto:** auto mechanic, panel beater, vulcaniser, generator repairer, machine operator
**Beauty & personal care:** barber, hairstylist, braider, makeup artist, nail tech, spa therapist
**Food & hospitality:** chef, cook, caterer, baker, waiter, event staff, bartender
**Fashion:** fashion designer, tailor, cobbler, shoemaker, laundry/dry cleaner
**Domestic:** cleaner, nanny, caregiver (elderly), housekeeper, gardener, cook, driver, errand/shopping, home organiser
**Logistics:** delivery rider, driver (car/van/truck), dispatch, loader, warehouse assistant
**Education:** subject teacher, after-school tutor, exam prep (WAEC/JAMB), Islamic teacher, Arabic tutor, Bible/catechism teacher, music teacher, language tutor, special-needs aide, school admin
**Sports & wellness:** sports coach, fitness trainer, swimming instructor, yoga instructor
**Office & admin:** admin officer, secretary, receptionist, cashier, data entry, customer service, virtual assistant
**Finance & legal:** accountant, bookkeeper, auditor, tax consultant, lawyer, paralegal, legal secretary
**Sales & marketing:** salesperson, promoter/brand ambassador, merchandiser, marketer, social media manager, content creator, copywriter
**Creative & media:** photographer, videographer, video editor, animator, graphic designer, UI/UX designer, voice-over, MC/DJ
**Tech:** IT support officer, frontend / backend / full-stack / mobile engineer, cloud/DevOps engineer, data analyst, QA tester, cybersecurity analyst
**Health (licence-verified):** nurse, caregiver, pharmacist assistant, physiotherapist, lab technician
**Security:** security guard, event security
**Custom:** free text → mapped to nearest category by AI, reviewed by Content admin for catalog promotion

---

## 9. Out-of-scope risks & legal constraints (product-level)
- No discriminatory filters (ethnicity, religion, tribe, age). Gender filter allowed **only** for specific safety/cultural contexts (e.g. live-in domestic, female-only salon, Islamic teacher for girls), reviewed by policy and logged
- Child labour: workers must be **18+** (NIN DOB check)
- Prohibited jobs: anything illegal, sexual services, debt collection by intimidation, armed escort without licence, etc. Enforced via AI + human moderation
- Hourpay is a marketplace intermediary. Workers are independent; the terms of service define the relationship and are reviewed by Nigerian counsel
