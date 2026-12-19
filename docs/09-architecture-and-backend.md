# 09 · System Architecture & Backend

> Style: **modular monolith → selectively extracted services**, event-driven, API-first. Grounded in the C4 model (context → containers → components).

---

## 1. Architectural drivers
| Driver | Consequence |
|---|---|
| Money correctness (escrow, payouts) | ACID ledger in PostgreSQL, double-entry, idempotency everywhere, outbox pattern |
| Safety-critical SOS | Isolated, highly available path with SMS fallback and its own SLO |
| Geo-matching at scale | PostGIS + H3 cell indexing; Redis geo for "available now" |
| Unreliable networks | Offline-first clients, idempotent retries, small payloads, edge caching |
| Small team, fast iteration | One deployable codebase with strict module boundaries. Extract a service only when scale or isolation demands it |
| Nigerian compliance | Funds at licensed custodian, NDPA-grade data handling, audit trails |

---

## 2. C4 Level 1: System context

```mermaid
flowchart LR
  W((Worker)) --> HP[Hourpay Platform]
  H((Hirer / Business)) --> HP
  A((Admin staff)) --> HP
  P((Placement partner)) --> HP
  HP --> KYC[KYC providers\nNIN, liveness, CAC, bank lookup]
  HP --> PSP[PSPs\nvirtual accts, cards, NIP payouts]
  HP --> CUS[Licensed custodian\nMFB/MMO wallet & escrow]
  HP --> MSG[SMS / WhatsApp / Push]
  HP --> MAP[Maps & geocoding]
  HP --> LLM[LLM API\nJD drafting, moderation]
  HP --> BEN[PFAs / HMOs / Insurers]
  W -. dials .-> E112[(112 Emergency)]
```

## 3. C4 Level 2: Containers

```mermaid
flowchart TB
  subgraph Clients
    PWA[Web/PWA\nNext.js]
    MOB[Mobile\nReact Native / Expo]
    ADM[Admin Console\nNext.js]
  end
  CDN[Cloudflare\nCDN · WAF · DDoS · Bot mgmt]
  PWA & MOB & ADM --> CDN --> ALB[AWS ALB]
  ALB --> GW[API Gateway / BFF\nNestJS · REST + GraphQL(BFF) · rate limit · auth]
  ALB --> RT[Realtime Gateway\nWebSocket (Socket.IO) · SSE]
  GW --> CORE[Core Modular Monolith\nNestJS]
  GW --> SAFE[Safety Service\nisolated, HA]
  CORE --> PG[(PostgreSQL 16 + PostGIS\nRDS Multi-AZ)]
  CORE --> RED[(Redis\ncache · geo · rate limits · locks)]
  CORE --> OS[(OpenSearch\njob & talent search)]
  CORE --> S3[(S3 / R2\nmedia, KYC artefacts encrypted)]
  CORE --> BUS[[Event bus\nOutbox → SQS/SNS (v1) → Kafka/MSK (scale)]]
  BUS --> WRK[Workers\nBullMQ/SQS consumers:\nmatching, notifications, payouts,\ntrust score, reconciliation, AI]
  SAFE --> PG2[(Safety DB\nseparate schema/cluster)]
  SAFE --> MSG2[SMS/Voice provider\nmulti-vendor failover]
  RT --> RED
  WRK --> EXT[3rd-party adapters\nKYC · PSP · Custodian · Messaging · LLM · Maps]
```

## 4. Core modules (bounded contexts)

| Module | Responsibilities | Owns tables | Publishes events |
|---|---|---|---|
| **Identity & Access** | Users, auth, sessions, devices, roles, PIN | users, sessions, devices, roles | UserRegistered, DeviceTrusted |
| **Verification (KYC)** | Provider orchestration, levels, manual review | kyc_checks, kyc_levels, documents | KycLevelChanged |
| **Profile & Catalog** | Worker profiles, skills, rates, portfolio, categories, custom mapping | profiles, skills, worker_categories, categories, media | ProfileUpdated |
| **Jobs** | Job drafts, AI draft, publishing, moderation, schedule | jobs, job_schedules, job_requirements | JobDrafted, JobPublished, JobClosed |
| **Matching** | Candidate generation, ranking, alert fan-out, feeds | match_candidates (ephemeral), feed cache | CandidatesNotified |
| **Offers** | Offers, counters, expiry, acceptance, headcount locking | offers, offer_events | OfferMade, OfferCountered, OfferAccepted |
| **Engagements & Timesheets** | Engagements, shifts, clock events, billable compute, overtime | engagements, shifts, clock_events, timesheets | ShiftStarted, ShiftEnded, TimesheetApproved |
| **Payments & Ledger** | Wallets, double-entry ledger, escrow holds, releases, refunds, payouts, reconciliation, fees | accounts, journal_entries, postings, holds, payouts, fee_schedules | EscrowFunded, FundsReleased, PayoutSettled |
| **Trust & Reputation** | Ratings, reviews, Trust Score, badges | reviews, ratings, trust_scores, badges | TrustScoreUpdated |
| **Disputes** | Cases, evidence, resolution | disputes, dispute_evidence | DisputeOpened, DisputeResolved |
| **Messaging** | Chat, masking, proxied calls | conversations, messages | MessageSent |
| **Notifications** | Templates, preferences, multi-channel delivery | notifications, prefs | — |
| **Business** | Workspaces, members, limits, approvals, invoices | workspaces, members, approval_policies, invoices | — |
| **Benefits** | Enrolments, deductions, remittances | benefit_plans, enrolments, remittances | BenefitRemitted |
| **Risk** | Rules engine, velocity, device graph, holds | risk_rules, risk_events | RiskFlagRaised |
| **Admin & Audit** | Admin RBAC, audit log, config versions, DSR | audit_log (append-only), config_versions, dsr_requests | — |
| **Safety (separate service)** | SOS, trusted contacts, location trails, check-in timers, incidents | sos_events, location_pings, incidents, safety_contacts | SosTriggered, IncidentResolved |

**Module rules:** modules talk via in-process interfaces or domain events. Each owns its schema (Postgres schema per module) and must not join another module's tables. This keeps later extraction cheap.

### Extraction roadmap
1. **Safety** extracted from day 1 (isolation, SLO 99.95%)
2. **Notifications** when volume > 5M/day
3. **Matching** when candidate generation latency or compute contends with core
4. **Ledger** only if regulatory or audit needs demand physical isolation

---

## 5. Key backend designs (summary; detail in [TDD](10-TDD.md))

### 5.1 Ledger & escrow
- Double-entry: `journal_entries` (one per business event) → `postings` (≥ 2, sum = 0). Accounts per user: `wallet:available`, `wallet:escrow:{engagement}`, `wallet:pending`, `wallet:withdrawable`, plus platform accounts `fees:revenue`, `psp:clearing`, `custodian:settlement`, `benefits:payable:{partner}`
- Balances = materialised from postings (with a cached `balance` updated in the same transaction, verified nightly)
- **Custodian model:** real money sits in pooled/virtual accounts at the licensed partner. Hourpay's ledger is the sub-ledger, reconciled daily against partner statements

### 5.2 Matching
1. **Hard filters** (SQL/PostGIS + H3): category ∈ worker skills, worker home/watch-area H3 cells within k-ring of job cell, KYC ≥ required, availability overlaps schedule, not blocked
2. **Score:** `fit = w1·distanceDecay + w2·rateCompatibility + w3·scheduleFit + w4·categoryExperience + w5·trust + w6·responsiveness + w7·rehireAffinity`. Weights live in config. Fairness boost for new workers (exploration ε = 10% of slots)
3. **Fan-out** top N via push/WhatsApp. Feed reads from OpenSearch (geo_distance + function_score)

### 5.3 Real-time
WebSocket gateway (Socket.IO with Redis adapter) for offers, chat, live attendance and admin incident maps. SSE fallback. Push for backgrounded apps.

### 5.4 AI services
- **JD drafting:** LLM call with a structured-output schema (title, summary, responsibilities[], skills[], suggested_hours), grounded with category template + Rate Index band. Small fast model (e.g. Claude Haiku-class) by default
- **Moderation:** LLM classifier + rules (regex for phone/URL, prohibited lexicon in English, Pidgin, Yoruba, Hausa and Igbo). Human review on uncertain cases
- **Custom category mapping:** embedding similarity against the catalog (pgvector)
- Guardrails: no PII sent to the LLM (strip names and phones), prompt-injection-safe templates, response schema validation, cost caps per user/day, full logging for audit

### 5.5 Offline & sync
Clients keep an outbox of commands (`clockIn`, `sendMessage`, `sos`) with client-generated UUIDs as idempotency keys and device-signed timestamps (HMAC with device key). The server accepts or rejects them with drift checks.

---

## 6. API design

- **Public API style:** REST/JSON, resource-oriented, versioned in the path (`/v1`), OpenAPI 3.1 spec is the contract (generated SDKs for web/mobile)
- **BFF GraphQL** (optional) for complex mobile screens to reduce round trips on slow networks
- Conventions: cursor pagination, `Idempotency-Key` on POST, ETags, `Problem+JSON` errors (RFC 9457), ISO-8601 UTC timestamps, money as `{ "amountKobo": 300000, "currency": "NGN" }`
- Webhooks inbound (PSP, KYC, custodian): HMAC verification, replay window 5 min, idempotent by provider event ID

### Representative endpoints
```
POST   /v1/auth/otp/request            {phone, channel?: sms|whatsapp}
POST   /v1/auth/otp/verify             {phone, code, deviceId} → tokens
POST   /v1/kyc/nin                     {nin, selfieUploadId}
GET    /v1/me/profile
PUT    /v1/me/skills/{categoryId}      {rateKobo, minHours, modes, radiusKm}
POST   /v1/jobs/drafts/ai              {prompt, categoryHint?, location}
POST   /v1/jobs                        {…} → draft
POST   /v1/jobs/{id}/funding           {method} → virtual account / card intent
GET    /v1/feed?lat&lng&cursor         worker feed
POST   /v1/jobs/{id}/offers            {type: accept|counter, rateKobo?, hours?}
POST   /v1/offers/{id}/respond         {action: accept|counter|decline, rateKobo?}
POST   /v1/engagements/{id}/shifts/{sid}/clock   {type: in|out, lat, lng, accuracy, proof: {selfieId|qrToken}, clientTs, sig}
POST   /v1/timesheets/{id}/approve
POST   /v1/disputes                    {engagementId, amountKobo, reason}
GET    /v1/wallet                      balances
POST   /v1/wallet/withdrawals          {amountKobo, bankAccountId, pinToken}
POST   /v1/sos                         {engagementId?, lat, lng, accuracy}   (Safety service)
POST   /v1/reviews                     {engagementId, scores, text, rehire}
```

---

## 7. Data stores
| Store | Use | Notes |
|---|---|---|
| PostgreSQL 16 + PostGIS + pgvector | System of record | Multi-AZ, PITR 35 days, read replicas for feed/admin, PgBouncer |
| Redis 7 (cluster) | Cache, sessions denylist, rate limits, distributed locks, geo set of available workers, BullMQ | Multi-AZ |
| OpenSearch | Job search, talent search, admin search | Rebuilt from DB via CDC (Debezium) or outbox consumers |
| S3 (af-south-1) + Cloudflare R2/CDN | Media (public portfolio via signed CDN URLs), KYC artefacts (private, SSE-KMS, separate bucket) | Lifecycle rules for retention |
| ClickHouse / BigQuery (later) | Analytics, Rate Index | Fed by event stream. PII-minimised |

## 8. Tech stack summary
| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript end-to-end | Shared types between web, mobile and API. Large Nigerian talent pool |
| Backend | NestJS (Fastify adapter) | Modules, DI, guards, OpenAPI generation |
| ORM / SQL | Drizzle or Prisma + raw SQL for ledger & geo | Type safety. Explicit SQL where it matters |
| Jobs/queues | BullMQ (Redis) → SQS for durable | Retries, DLQ, scheduling (auto-approve timers) |
| Web | Next.js 15 (App Router), React Server Components, Tailwind mapped to tokens, Workbox for PWA | SSR for SEO on public profiles, PWA install |
| Mobile | React Native + Expo (EAS), Reanimated, MMKV, SQLite (offline outbox) | One codebase iOS/Android. Shares logic with web |
| Monorepo | Turborepo + pnpm: `apps/{api,web,admin,mobile,safety}`, `packages/{ui,ui-native,tokens,sdk,domain,config}` | Shared design system and SDK |
| Infra | AWS (af-south-1) + Cloudflare, Terraform | Lowest latency AWS region to West Africa, mature managed services |
