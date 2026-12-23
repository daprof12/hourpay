# 02 · Business Model & Revenue Plan

> Status: v1.0 · Owner: Founders / Finance · Currency: NGN (₦) unless stated
> All price points are **launch hypotheses**, to be validated in the pilot (see Market Research §9).

---

## 1. Business Model Canvas

| Block | Hourpay |
|---|---|
| **Customer segments** | **Supply:** skilled workers (blue-collar, white-collar, digital/remote), certified programme graduates. **Demand:** households, SMEs, HR teams, farms & construction firms, schools, NGOs, government agencies |
| **Value proposition** | Workers: *set your rate, get paid every approved hour, build a portfolio, get benefits*. Employers: *verified people nearby in minutes, pay only for hours worked, no agency fees* |
| **Channels** | Android app (primary), PWA/web, iOS. WhatsApp alerts, USSD/SMS fallback for job alerts, artisan associations, estates, schools, state skills agencies |
| **Customer relationships** | Self-serve + in-app support + local "Hourpay Hubs" (onboarding & verification points) + business account managers |
| **Revenue streams** | Transaction fees (both sides), **skill vetting fees**, **training commission (Learn a skill)**, subscriptions, boosts, verification, instant payout, benefits commissions, B2G placement, enterprise, data insights |
| **Key resources** | Trust graph (verified identities, work history, ratings), matching engine, escrow rails, brand |
| **Key activities** | Liquidity building per LGA, verification, safety ops, dispute resolution, payments ops |
| **Key partners** | **Partner businesses: training providers and assessment centres (CAC-verified)**, Anthropic (Claude: job drafting and per-candidate skills tests), licensed wallet/escrow partner (MFB/MMO/PSSP), PSPs (Paystack, Flutterwave, Monnify), KYC (NIMC-licensed verifiers e.g. Smile ID, Dojah, Prembly), PFAs, HMOs, insurers, state skills agencies, artisan unions |
| **Cost structure** | Engineering, cloud, KYC per-check costs, SMS/OTP, payment processing, safety & support ops, marketing (local), insurance pool, compliance |

---

## 2. Pricing principles

1. **The worker's rate is sacred.** The rate a worker sets or accepts is shown as theirs. Fees are shown separately and transparently, never hidden inside the rate.
2. **Employer pays most of the fee.** Employers save agency fees and get escrow, verification and insurance, so they get the most value.
3. **Repeat relationships get cheaper.** This beats leakage: fees fall when the same pair works together again on-platform.
4. **Trust is never paywalled.** Basic KYC (phone + NIN) is free. Advanced checks cost money because they cost us money.
5. **Minimum-wage floor.** Rate guidance never suggests below the statutory hourly equivalent (~₦400/h at ₦70k/month). Hard floor is configurable per category.

---

## 3. Core transaction fees

### 3.1 Employer service fee (added on top of worker pay)

| Employer type | Fee on gross hours | Repeat pair (3rd+ job together) |
|---|---|---|
| Household / individual | **10%** (min ₦200 per job) | 7% |
| SME (Business Basic) | **8%** | 6% |
| Business Pro / Enterprise | **5–6%** (contracted) | 4% |

### 3.2 Worker platform fee (deducted from worker pay)

| Worker tier | Fee |
|---|---|
| First 20 paid hours ever | **0%** (onboarding incentive) |
| Standard | **5%** |
| Hourpay Pro subscriber | **2.5%** |
| Placement-programme cohort (first 90 days) | **0%** (paid by agency, see §4.7) |

### 3.3 Worked example

> A household books an electrician at **₦3,000/h × 4 h/day × 2 days = ₦24,000** gross.

| Line | Amount |
|---|---|
| Worker gross | ₦24,000 |
| Employer service fee (10%) | ₦2,400 |
| **Employer funds escrow** | **₦26,400** (+ PSP fee pass-through if card; bank transfer is free) |
| Worker platform fee (5%) | −₦1,200 |
| Optional Benefits deduction (e.g. 3% micro-pension) | −₦720 (goes to the worker's PFA RSA, not Hourpay) |
| **Worker net payout** | **₦22,080** |
| **Hourpay take** | **₦3,600 (15% of gross, 13.6% of GMV)** |

Blended **take rate target: 12–15% of gross worker pay**, falling toward 10% as repeat and Business volume grows.

### 3.4 Cash and bank-transfer jobs (live)

Many hirers and workers don't use bank accounts or wallets, so a hirer can choose to pay the worker **in cash** or **by bank transfer** instead of through the wallet, as on inDrive and Bolt. Both sides still pay Hourpay's commission. There is **no escrow**, and the app says so when the job is posted and on the job details.

**Each side settles its own share with Hourpay by bank transfer.** Every user has a **Hourpay account**: a bank account in their name (a virtual account from the payment provider) that credits their wallet. It works from any bank app, by USSD, or with cash paid in at a POS agent, so a user doesn't need a bank account of their own to pay.

| | Hirer | Worker |
|---|---|---|
| Owes Hourpay | 10% service fee | 5% commission |
| When | before the job goes live (unused days refunded) | after each day they're paid |
| How | from their wallet, or a transfer to their Hourpay account (the app shows it, and the job publishes when it arrives) | a transfer to their Hourpay account within 7 days |
| Paid to the other side each day | the day's pay, in cash or by transfer | – |

Same example as §3.3, one day: ₦12,000 of work. The hirer transfers ₦1,200 to Hourpay before the job goes live and pays the worker ₦12,000 in cash or by transfer. The worker transfers ₦600 to Hourpay and keeps ₦11,400. Hourpay earns 15%, as on an escrow job.

**Commission debt.** What a worker owes is booked when they confirm they were paid (or 24 hours after the hirer says they paid, if the worker doesn't answer). Money that reaches their wallet clears it first: a transfer into their Hourpay account, or an escrow job's pay. Money already in the wallet can also pay it. Over **₦5,000**, or unpaid after **7 days**, the worker can't take new cash or transfer jobs until it's paid. Escrow jobs stay open to them, so they can still earn and clear it.

**Guardrails:**
- Cash and transfer are for days of up to **₦50,000** per worker . Bigger days go through the wallet.
- Days are paid daily: there's no auto-pay rule.
- Workers opt in (My Profile → Payments) and can filter the feed by "Escrow-protected" or "Cash or transfer".
- Each hirer's cash jobs show a **"Paid workers on time X of Y"** record. If support confirms **two** "I wasn't paid" reports, the hirer can only pay through the wallet.

In the ledger, a worker's debt is a `commission_due` account allowed to go negative, and the matching revenue is booked to `fee_revenue` when the day is settled. Admins see everyone who owes money in Admin → Payouts & ledger.

---

## 4. Additional revenue streams

### 4.1 Worker subscription: **Hourpay Pro** (₦1,500/month or ₦15,000/year)
- Platform fee drops 5% → 2.5%
- 2 extra "watch areas" (receive requests from other locations), wider radius
- Profile "Pro" mark plus priority in tie-breaks (never above higher-quality workers)
- Earnings analytics, rate insights for their category and area
- Free instant payouts (5/month)
- Portfolio site link (`hourpay.live/@username`) to share on WhatsApp

### 4.2 Employer subscriptions

| Plan | Price | For | Includes |
|---|---|---|---|
| **Free** | ₦0 | Households | Post jobs, 10% fee, standard support |
| **Business Basic** | ₦15,000 / month | SMEs | 8% fee, 3 seats, saved teams, recurring shifts, invoices with VAT |
| **Business Pro** | ₦60,000 / month | HR teams, multi-site | 6% fee, 15 seats, shortlists, bulk posting, roles & approvals, payroll export, API, priority support |
| **Enterprise** | Custom | Large firms, govt, NGOs | 4–5% fee, SSO, SLAs, dedicated manager, compliance reports, custom verification |

### 4.3 Boosts (pay-per-use)
- **Job boost** (₦500–₦2,000): pushes the job to a wider radius and featured slot for 24 h
- **Urgent "Now" job** (₦1,000): pushes to available, verified workers within 3 km instantly
- **Profile spotlight** (worker, ₦300/day): featured in category browse. Always labelled "Sponsored"

### 4.4 Verification services (cost-plus)

| Check | Price to user | Who pays |
|---|---|---|
| Phone + NIN + selfie liveness | Free | Hourpay absorbs (CAC) |
| Address verification | ₦1,500 | Worker or employer |
| Guarantor verification (2 guarantors) | ₦2,000 | Worker |
| Police / background check (via licensed partner) | ₦5,000–₦10,000 | Usually employer, for domestic/driver roles |
| Professional licence / certificate verification (COREN, ICAN, TRCN, NMCN…) | ₦1,000 | Worker |
| Business verification (CAC lookup) | Free (Basic) / included (Pro) | Employer |
| **Liveness re-checks** (clock-in, Door Handshake, new device, withdrawals) | **Free, always** | Hourpay absorbs (~₦60–₦250 per check, budgeted inside the service fee). Safety is never paywalled |

### 4.4a Skill vetting ("Vetted" badge), live

A worker pays a fee per trade from their wallet; it sits in escrow until the result. Fees are set per trade by ops.

| Assessment | Typical fee | Hourpay | Partner |
|---|---|---|---|
| Online test only (desk and digital trades) | ₦2,000 | **100%** | – |
| Online test + practical at a centre | ₦6,000 | **30%** | 70% to the assessment centre |
| Practical only (hands-on trades) | ₦5,000 | **30%** | 70% to the assessment centre |

- **Online test:** written fresh for each candidate and each attempt by our Claude model, from the trade and real jobs posted for it on Hourpay, never repeating questions the candidate has seen. A reviewed question bank is the fallback. Hourpay's cost is the AI call (a few naira per test), so online vetting is high margin.
- **Practical:** booked at an approved **assessment centre** near the worker (a partner business that turns the centre on, for the trades it can assess). The centre's qualified staff run it; the centre earns 70% of the fee, **the same for a pass or a fail**, paid 14 days after the result if no audit stops it. Hourpay keeps 30% for the booking, identity checks, audits and the badge.
- Badges last 24 months, so re-vetting is recurring revenue. Vetted workers win "vetted only" jobs, which is what makes them pay.
- Illustration: 2,000 electricians a month at ₦6,000 = ₦12m fees → ₦3.6m Hourpay, ₦8.4m centres.

### 4.4b Learn a skill: training marketplace commission, live

Partner **training providers** (CAC-verified businesses) list courses: in person (physical classes at their premises), online or hybrid, with their own price, length and seats. **Hourpay doesn't run classes**; the partner delivers them.

- The learner pays through Hourpay; the money is held in escrow. The learner can cancel within 48 h for a full refund.
- When the provider marks the learner complete, the provider is paid **85%** and Hourpay keeps a **15% commission**. Overdue or disputed enrolments go to the admin Training queue.
- After the course the learner is pointed to "Get vetted in <trade>", so training feeds vetting fees and then paid work: learn → vetted → earn.

### 4.5 Payments
- **Instant payout** to any Nigerian bank: ₦50 per withdrawal (standard T+0 batched payouts are free)
- **Card funding** pass-through fee (PSP cost). Bank transfer / virtual account funding is free and encouraged
- **Float revenue:** we can't earn interest on customer funds directly. A revenue-share arrangement with the licensed custodian partner is negotiated where the law allows

### 4.6 Hourpay Benefits (commissions)
This answers the *"no structure, no benefits, no retirement"* objection directly.
- **Micro-pension**: opt-in % of each payout goes to the worker's own Retirement Savings Account (partner PFAs, under the PenCom Micro Pension Plan). Hourpay earns a distribution fee from the PFA, never from the worker's contribution
- **HMO micro-plans**: monthly health cover auto-deducted from earnings (₦2,500–₦6,000/month). Commission 10–15%
- **Job accident cover**: per-hour micro-insurance auto-included on physical jobs (₦5–₦20/hour, built into the employer fee or optional). Commission from insurer
- **Savings goals / "Ajo" pots**: partner MFB product. Revenue share

### 4.7 B2G & NGO placement programmes
- State skills agencies, NDE, NGOs and bootcamps pay **per verified placement** (₦5,000–₦15,000 per graduate who completes 40 paid hours)
- Includes cohort dashboard: placement rate, hours worked, earnings and retention. That's the outcome data funders demand
- Graduates get a "Certified by [Programme]" verified badge and a 90-day visibility queue

### 4.8 Data & insights (anonymised, aggregated only)
- **Hourpay Labour Rate Index**: public quarterly report of hourly rates by category and state (brand + PR)
- Paid reports for researchers, development agencies and government (never personal data, NDPA-compliant aggregation, k-anonymity ≥ 50)

### 4.9 Hourpay Hubs (later)
- Physical partner points (cyber cafés, artisan union offices) doing assisted onboarding and verification. Hubs earn a referral bounty, and Hourpay earns verification fees

---

## 5. Revenue mix target (Year 3)

| Stream | Share |
|---|---|
| Employer service fees | 46% |
| Worker platform fees | 14% |
| Subscriptions (Pro + Business) | 12% |
| Boosts & urgent jobs | 7% |
| Verification services | 4% |
| Skill vetting fees (Hourpay's share) | 4% |
| Training commission | 2% |
| Benefits commissions | 5% |
| B2G placement | 4% |
| Payout fees & data | 2% |

---

## 6. Unit economics (per active employer, monthly, hypothesis)

| Metric | Household | SME |
|---|---|---|
| Jobs / month | 1.5 | 6 |
| Avg gross per job | ₦20,000 | ₦45,000 |
| GMV / month | ₦30,000 | ₦270,000 |
| Hourpay take (employer + worker fees) | ₦4,500 | ₦35,100 |
| Variable cost (PSP, SMS, KYC amortised, liveness re-checks, insurance, support) | ₦1,600 | ₦8,500 |
| **Contribution margin** | **₦2,900** | **₦26,600** |
| Target CAC | ≤ ₦6,000 | ≤ ₦40,000 |
| Payback | < 2 months | < 2 months |

**North-star metric:** *Verified hours paid per week.* It captures supply, demand, trust and payments in one number.

**Guardrail metrics:** fill rate within 24 h, dispute rate (< 2%), safety incident rate, worker 30-day earnings, rehire rate, payout success rate (> 99.5%).

---

## 7. Go-to-market

| Phase | Scope | Tactics |
|---|---|---|
| **0 · Concierge (6 wks)** | 2 LGAs in Lagos (e.g. Ikeja, Surulere) | WhatsApp-run, manual escrow via partner, validate fees |
| **1 · MVP launch (Q1)** | Lagos + Abuja, 25 categories | Artisan union onboarding days, estate managers, school partnerships, SME associations. Referral: ₦1,000 for both after the first paid job |
| **2 · Expansion (Q2–Q3)** | + Ibadan, Port Harcourt, Kano, Enugu. All categories + custom | State skills-agency partnerships (B2G), radio in local languages, Hourpay Hubs |
| **3 · Scale (Y2)** | 15+ states, Business Pro, Benefits | Enterprise sales, PFA/HMO co-marketing, Labour Rate Index PR |
| **4 · Regional (Y3)** | Ghana, Kenya (same model, local rails) | Partner-led entry |

**Liquidity rule:** don't open a new LGA until the previous one hits ≥ 60% 24-hour fill rate and ≥ 3 verified workers per active category.

---

## 8. Anti-leakage strategy (why both sides stay on-platform)

| Off-platform risk | On-platform reason to stay |
|---|---|
| "Let's skip the fee next time" | Repeat-pair fee drops to 7%/4%. Escrow + insurance + dispute support vanish off-platform |
| Worker wants reputation | Hours worked off-platform don't count toward Trust Score, badges, Pro rankings or Benefits |
| Employer wants records | Invoices, timesheets, VAT receipts, payroll export, compliance reports |
| Safety | SOS, check-ins and incident cover only apply to on-platform jobs |

Contact details are masked until a job is funded and accepted. In-app calling is proxied (masked numbers) for the first job between a pair.
