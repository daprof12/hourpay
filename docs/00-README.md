# Hourpay: Product & Engineering Documentation

> **Hourpay is the inDrive for work.** Skilled people set their own hourly rate, hirers nearby (or remote) fund escrow, and every approved hour is paid and becomes verified reputation. No CV, cover letter or agency required.

## Document map

| # | Document | What's inside |
|---|---|---|
| 01 | [Market research](01-market-research.md) | Nigeria labour market, why seekers can't find work, why employers can't find talent, why white/blue-collar value is fading, competitors, how Hourpay solves each, sizing, research plan, risks |
| 02 | [Business model](02-business-model.md) | Canvas, fees (both sides), subscriptions, boosts, verification, Benefits, B2G placement, unit economics, GTM, anti-leakage |
| 03 | [PRD](03-PRD.md) | Goals, roles, release plan, user-side features, **admin console**, user stories, seed category catalog |
| 04 | [SRS](04-SRS.md) | ISO 29148-style functional (AUTH, KYC, JOB, MATCH, OFFER, PAY, WORK, SAFE, TRUST…) and non-functional requirements |
| 05 | [UX research](05-UX-research.md) | Principles, personas, journey maps, IA, patterns, voice, accessibility, usability tests |
| 06 | [Process flows](06-process-flows.md) | Onboarding/KYC, posting + AI, negotiation, engagement state machine, clock-in → payment, SOS, withdrawal, disputes, admin & business flows |
| 07 | [Design system](07-design-system.md) | "The Time Card" concept, colour (light/dark), type, spacing, motion, iconography, platform token pipeline |
| 08 | [Components & states](08-components-and-states.md) | Universal states, component library, SOS button, JobTicket, admin components, screen inventory |
| 09 | [Architecture & backend](09-architecture-and-backend.md) | C4 context/containers, bounded contexts, ledger, matching, AI, API design, data stores, stack |
| 10 | [TDD](10-TDD.md) | Repo layout, DDL, ledger flows & code, offer locking, clock-in validation, matching SQL, Trust Score, safety service, testing |
| 11 | [Security & auth](11-security-and-auth.md) | STRIDE, authN/Z, data protection, fraud engine, incident response, NDPA/CBN compliance map |
| 12 | [DevOps & scaling](12-devops-scaling.md) | Environments, AWS + Cloudflare topology, load balancing, capacity, CI/CD, observability/SLOs, DR, cost |
| 13 | [Liveness & identity assurance](13-liveness-and-identity-assurance.md) | Risk-based face liveness for **workers and hirers**: when it's required, freshness tiers, Door Handshake, proxy-worker prevention, fallbacks, anti-spoofing, NDPA biometric rules, cost |
| 14 | [Skills assessment & training](14-skills-assessment-and-training.md) | Per-trade Vetted badge (online test and/or practical at approved centres), assessment fees, CAC-verified training businesses, revenue splits, face checks on both sides |
| 15 | [Profiles, portfolio & admin](15-profiles-portfolio-and-admin.md) | Custom job requests for skills not on the list, shareable worker profiles, the earned portfolio (paid jobs, earnings, two-way ratings and reviews), business pages, skill autocomplete, admin console for skills, questions, vetting and training |
| 16 | [Admin console](16-admin-console.md) | The separate admin area and every admin flow: users, suspensions, jobs, disputes, safety, payouts and ledger, audit log, settings, support WhatsApp number |
| 17 | [Skills flows: test record](17-skills-flows-test-record.md) | Seeded walkthrough of Get vetted (online and practical) and Learn a skill: accounts, each step with screenshots, findings and fixes |
| 18 | [Payments](18-payments.md) | Wallet-first payments (no face check to pay), adding money and withdrawing through Paystack or Flutterwave (sandbox for testing), webhooks, reconciliation and setup |
| 19 | [Go-to-market](19-go-to-market.md) | The #EverySkillPays movement: objectives, sourced Nigeria data, problem/solution, positioning, audiences and pitches, case studies, platform playbook, 30-day countdown, build journey, ads, safety, and the autopilot social engine |
| 20 | [Online work, gigs and matching](20-online-gigs-and-matching.md) | How Fiverr, Upwork and PeoplePerHour work and what we took; remote jobs and work logs; gig listings; the ranking before and after (feed, offers, alerts); job-creator levels; partner training; what each user sees; the impact report |
| 21 | [CRM and outreach](21-crm.md) | Contacts, two pipelines, calls with kit scripts, templates, cadences, automations and campaigns across email, SMS, WhatsApp and phone; consent and quiet-hour rules; the Social kit library |
| 23 | [Countries](23-countries.md) | One home country each, looking at others, what staff can filter and change per country, and what a new country needs before paid work opens |

## Design system assets
- [`design-system/tokens.css`](../design-system/tokens.css): CSS variables, light + dark
- [`design-system/tokens.json`](../design-system/tokens.json): W3C DTCG tokens for Figma/RN
- [`design-system/preview.html`](../design-system/preview.html): open in a browser for a live preview (theme toggle, feed, counter-offer sheet, active shift with SOS, wallet, liveness check, Door Handshake)

## Recommended build order
1. Concierge pilot (Market research §9) to validate fees and fill rate
2. Monorepo + tokens + `ui` package + Auth/KYC + Profile
3. Jobs + AI draft + Funding (custodian partner sandbox) + Ledger
4. Matching + Offers + Chat
5. Timesheets + Approvals + Payouts + Ratings
6. Safety service (SOS/112, contacts) + liveness step-up and Door Handshake **before any public physical-job launch**
7. Admin console (KYC queue, disputes, finance, safety centre)
8. PWA hardening → Android (Play) → iOS
