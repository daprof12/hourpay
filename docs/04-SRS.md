# 04 · Software Requirements Specification (SRS)

> Standard: structured after **ISO/IEC/IEEE 29148:2018** · Version 1.0
> Requirement keywords follow RFC 2119 (MUST, SHOULD, MAY). Each requirement has a unique ID, a priority (P0/P1/P2) and is traceable to the PRD.

---

## 1. Introduction

### 1.1 Purpose
Specifies functional and non-functional requirements for Hourpay: user apps (web/PWA, Android, iOS), the Business web app, the Admin Console and backend services.

### 1.2 Scope
Hourpay lets workers sell hours at self-set rates and lets hirers find, fund, supervise and pay them, with escrow, verification, safety and reputation built in.

### 1.3 Definitions
| Term | Meaning |
|---|---|
| Worker | User offering services |
| Hirer | User or business posting jobs |
| Job | A posting with category, rate, schedule, location, payment rule |
| Engagement | An accepted (job, worker) pair with agreed rate & hours |
| Shift | One day/session of an engagement |
| Timesheet | Recorded clock events and computed billable minutes for a shift |
| Escrow | Funds reserved for an engagement held at the licensed custodian partner |
| Release | Movement from escrow to worker's withdrawable balance |
| KYC level | L0–L3 verification tiers (PRD §5.1) |
| SOS | Emergency action dialing 112 and alerting contacts/Safety team |

### 1.4 References
NDPA 2023 & NDPC GAID 2025 · CBN guidelines on PSSP/MMO & tiered KYC · PenCom Micro Pension guidelines · OWASP ASVS 4.0 L2 · OWASP MASVS 2.0 · WCAG 2.2 AA · ISO 27001 (target).

---

## 2. Overall description

### 2.1 Product perspective
Cloud-native system composed of client apps, an API gateway, domain services (modular monolith initially, see [Architecture](09-architecture-and-backend.md)), third-party integrations (KYC, PSP, custodian bank, SMS/WhatsApp, maps, LLM, PFA/HMO).

### 2.2 User classes
Worker, Hirer, Business Owner/Member, Placement Partner, Admin roles (Super Admin, Ops, T&S, Support, Finance, Compliance, Content, Analyst).

### 2.3 Operating environment
- Android 8.0+ (API 26), iOS 15+, evergreen browsers (Chrome, Safari, Firefox, Edge, last 2 versions), Opera Mini in "lite mode" (read-only)
- Devices from 360×640 px, 2 GB RAM. Networks from 2G/EDGE to 5G
- Hosting: AWS af-south-1 primary with edge via Cloudflare (Lagos PoP)

### 2.4 Constraints
- Customer funds MUST be held by a CBN-licensed partner. Hourpay MUST NOT commingle funds
- Personal data of Nigerian data subjects MUST be processed per NDPA. Cross-border transfer only with adequate safeguards
- BVN/NIN raw values MUST NOT be stored beyond the verification transaction (store token/hash + result)

### 2.5 Assumptions & dependencies
KYC providers licensed by NIMC available · PSP virtual accounts and NIP payouts available · SMS delivery ≥ 95% · 112 reachable from mobile networks in launch states.

---

## 3. Functional requirements

### 3.1 Authentication & accounts (AUTH)
| ID | Requirement | P |
|---|---|---|
| AUTH-01 | The system MUST register users via Nigerian phone number (+234) and a 6-digit OTP valid for 5 minutes, max 5 attempts, resend after 60 s | P0 |
| AUTH-02 | The system MUST support OTP delivery via SMS with WhatsApp fallback | P0 |
| AUTH-03 | The system SHOULD support passkeys (WebAuthn) and device biometrics for login after first OTP | P1 |
| AUTH-04 | The system MUST issue short-lived access tokens (≤ 15 min) and rotating refresh tokens bound to device, revoked on reuse detection | P0 |
| AUTH-05 | Users MUST set a 4–6 digit transaction PIN before any withdrawal or escrow release; 5 wrong attempts locks money actions for 30 min | P0 |
| AUTH-06 | Users MUST be able to view and revoke active sessions/devices | P0 |
| AUTH-07 | One account MAY hold Worker and Hirer modes. Mode switch MUST NOT require re-login | P0 |
| AUTH-08 | Business accounts MUST support member invitations with roles and SSO (SAML/OIDC) for Enterprise | P1 / P2 |

### 3.2 KYC & verification (KYC)
| ID | Requirement | P |
|---|---|---|
| KYC-01 | MUST verify NIN via a licensed provider and match name/DOB to profile | P0 |
| KYC-02 | MUST perform passive liveness + 1:1 face match between selfie and NIN photo, threshold configurable; low-confidence → manual queue | P0 |
| KYC-03 | MUST reject users under 18 by NIN DOB | P0 |
| KYC-04 | MUST verify withdrawal bank account name match (≥ 85% fuzzy) against KYC name | P0 |
| KYC-05 | SHOULD support address verification, guarantor verification, background checks, licence verification | P1 |
| KYC-06 | MUST verify business by CAC number lookup and director NIN | P1 |
| KYC-07 | MUST enforce category minimum KYC level when accepting or posting jobs | P0 |
| KYC-08 | MUST re-verify face (liveness) on new device login before any money, offer or job action | P0 |

### 3.2a Liveness & identity assurance (LIVE)
Policy detail: [13 · Liveness & Identity Assurance](13-liveness-and-identity-assurance.md).

| ID | Requirement | P |
|---|---|---|
| LIVE-01 | System MUST maintain per-user assurance state (last liveness time, method, device, score) and evaluate a required freshness tier (`NONE`, `RECENT_30D`, `RECENT_24H`, `NOW`, `NOW_ACTIVE`) for every sensitive action via a configurable, versioned policy | P0 |
| LIVE-02 | Risk signals (new device, SIM-swap, emulator/root, risk flag, recent report) MUST escalate the required tier by one level | P0 |
| LIVE-03 | Liveness pass/fail MUST be accepted only from the provider's signed server-to-server callback, bound to a server nonce, session and device key; results expire after 5 min | P0 |
| LIVE-04 | Mobile capture MUST use the provider's native SDK with injection/emulator detection; gallery uploads MUST NOT be accepted | P0 |
| LIVE-05 | Each check MUST match against the NIN-anchored reference image (not only the latest selfie) | P0 |
| LIVE-06 | Workers in high-safety categories MUST pass liveness at every physical clock-in; all workers MUST pass at the first shift with a new hirer | P0 |
| LIVE-07 | Hirers MUST have `RECENT_30D` to publish physical jobs. Confirming an engagement MUST need no face check unless a risk signal fires (new device, recent failed check, worker safety alert on the hirer's visits, booking burst, no check in 30 days), in which case `NOW` | P0 |
| LIVE-08 | System MUST run the Door Handshake (mutual liveness + photo confirmation + 4-digit code) for first visits to a residence, high-safety categories, night jobs, and when the worker enabled "Extra safety for me" | P0 |
| LIVE-09 | Hirers MUST be able to nominate on-site contacts, who MUST be NIN- and liveness-verified before they can complete a handshake | P1 |
| LIVE-10 | Handshake failure MUST pause the engagement, show "Do not admit" / "You don't have to enter" guidance, alert T&S and offer penalty-free Leave safely | P0 |
| LIVE-11 | Mid-shift presence check: max 1 random + 1 hirer-requested per shift, only on high-safety shifts > 6 h (random), 10-min response window, never during breaks | P1 |
| LIVE-12 | After 3 failed attempts the system MUST offer active liveness, then agent video verification; for clock-in, hirer manual confirmation (logged, max 2 per worker per 30 days) | P0 |
| LIVE-13 | SOS, 112 dialing and Leave safely MUST NEVER require liveness or any authentication | P0 |
| LIVE-14 | Offline captures MUST be encrypted on-device and verified on reconnect; high-safety offline clock-in MUST additionally require the hirer's rotating QR | P0 |
| LIVE-15 | A failed liveness check MUST NOT reduce Trust Score; only confirmed impersonation or fraud may | P0 |
| LIVE-16 | System MUST provide an agent-assisted alternative (same-gender agent where available) for users unable to complete automated liveness | P1 |
| LIVE-17 | System MUST log false-reject metrics by device class and consented demographic group and alert when any group exceeds 1.5× the average | P1 |
| LIVE-18 | Liveness captures MUST be retained 30 days (routine) or 90 days (high-safety clock-in), longer only under dispute/incident legal hold; Hourpay MUST NOT store biometric templates | P0 |
| LIVE-19 | Hirer MAY view the worker's arrival selfie only during the handshake and for 24 h after, without download | P0 |
| LIVE-20 | Users MUST be able to view their verification activity (time, reason, result) | P1 |

### 3.3 Profiles & catalog (PROF)
| ID | Requirement | P |
|---|---|---|
| PROF-01 | Worker MUST be able to add ≥ 1 category with own hourly rate (₦, integer kobo), min hours, work mode, radius 1–100 km | P0 |
| PROF-02 | Portfolio MUST be generated only from completed, paid work on the platform (jobs, hours, earnings, ratings, reviews); users MUST NOT be able to upload or edit portfolio entries | P0 |
| PROF-03 | System MUST build job history automatically from completed engagements | P0 |
| PROF-04 | System MUST support custom categories via free text, mapped to nearest catalog item by embedding similarity, flagged for admin review | P0 |
| PROF-05 | Public profile URL MUST respect privacy settings and never expose phone, exact address or NIN | P0 |
| PROF-06 | Worker MAY register up to 3 watch areas (Pro: 5) | P1 |

### 3.4 Job posting (JOB)
| ID | Requirement | P |
|---|---|---|
| JOB-01 | Hirer MUST create jobs with: category, title, description, mode, location, schedule, rate/h, hours/day, days or recurrence, headcount, requirements, payment rule | P0 |
| JOB-02 | System MUST offer AI drafting of title, description, responsibilities, skills and suggested hours from a short prompt; output MUST be editable and MUST be moderated before publishing | P0 |
| JOB-03 | System MUST block rates below the category floor (default = minimum-wage hourly equivalent) | P0 |
| JOB-03a | Hirer MUST be able to post a custom request for a skill not in the catalogue (3–60 chars, no contact details), at any rate above the general floor; it MUST be shown to all verified workers in range, MUST NOT be vetted-only, and staff MUST be able to map such requests to a catalogue skill | P0 |
| JOB-04 | System MUST compute and display total cost = Σ(rate × hours × days × headcount) + fees + VAT where applicable | P0 |
| JOB-05 | Job MUST NOT be visible to workers until escrow is funded (except Invite-only drafts, which show "funding pending" to invitees) | P0 |
| JOB-06 | Exact address MUST be hidden until engagement is confirmed; feed shows area + distance ±500 m | P0 |
| JOB-07 | System MUST run content moderation (prohibited jobs, discriminatory text, scam patterns, contact info in description) | P0 |
| JOB-08 | Hirer MAY save job templates and re-post | P1 |

### 3.5 Matching & discovery (MATCH)
| ID | Requirement | P |
|---|---|---|
| MATCH-01 | On job funded, system MUST compute candidate workers (category, distance/radius/watch areas, availability, KYC level, rate compatibility) and notify the top N (default 50) within 60 s | P0 |
| MATCH-02 | Ranking MUST combine fit score and trust score; MUST NOT rank solely by lowest rate | P0 |
| MATCH-03 | Worker feed MUST load first page (20 items) in ≤ 1.5 s p95 on 4G | P0 |
| MATCH-04 | Notifications MUST respect quiet hours and per-category alert preferences | P0 |
| MATCH-05 | "Available now" workers MUST be prioritised for jobs starting within 3 h | P1 |

### 3.6 Offers & negotiation (OFFER)
| ID | Requirement | P |
|---|---|---|
| OFFER-01 | Worker MUST be able to accept at posted rate or counter (rate, optional hours) once per job | P0 |
| OFFER-02 | Hirer MUST be able to accept, decline, or counter; max 2 counter rounds per pair | P0 |
| OFFER-03 | Offers MUST expire per job urgency (30 min / 24 h configurable) | P0 |
| OFFER-04 | Accepting an offer above funded amount MUST require escrow top-up before engagement confirmation | P0 |
| OFFER-05 | Acceptance MUST be atomic: headcount slots cannot be over-filled (optimistic locking) | P0 |
| OFFER-06 | Chat MUST open after an offer; phone numbers and URLs in chat MUST be masked before engagement | P0 |

### 3.7 Wallet, escrow & payouts (PAY)
| ID | Requirement | P |
|---|---|---|
| PAY-01 | System MUST maintain a double-entry ledger; every money movement creates balanced entries; balances are derived, never directly mutated | P0 |
| PAY-02 | Funding via dedicated virtual account, card and USSD MUST credit the wallet on PSP webhook with signature verification and idempotency | P0 |
| PAY-03 | Escrow hold MUST be created per engagement at confirmation | P0 |
| PAY-04 | Release MUST follow the payment rule (auto-after-X-hours, daily approval, milestone, completion) | P0 |
| PAY-05 | Auto-approval MUST fire at deadline unless a dispute is open; disputed amount only is frozen | P0 |
| PAY-06 | Withdrawals MUST go only to KYC-name-matched accounts; first withdrawal of a new account MAY be held 24 h by risk rules | P0 |
| PAY-07 | Unworked funded amounts MUST be refunded to hirer wallet on cancellation/early end per cancellation policy | P0 |
| PAY-08 | Daily automated reconciliation MUST match ledger to custodian/PSP statements; breaks alert Finance | P0 |
| PAY-09 | Benefits deductions MUST be applied at payout and remitted to partner accounts with receipts | P1 |
| PAY-10 | All money amounts MUST be stored as integer kobo (BIGINT); no floats | P0 |

### 3.8 Work execution (WORK)
| ID | Requirement | P |
|---|---|---|
| WORK-01 | Physical clock-in MUST require device location within geofence (default 150 m, accuracy ≤ 100 m) AND either liveness selfie face-match or hirer rotating QR (TOTP, 30 s); liveness selfie is mandatory where LIVE-06 applies | P0 |
| WORK-02 | Offline clock events MUST be queued locally with signed timestamps and synced when online; server flags drift > 5 min | P0 |
| WORK-03 | Remote work MUST support timer + check-in prompts + deliverable upload; MUST NOT capture screenshots/keystrokes | P0 |
| WORK-04 | Billable minutes MUST be computed server-side, rounded to nearest 15 min (configurable), capped at agreed hours unless overtime approved | P0 |
| WORK-05 | No clock-in 15 min after scheduled start MUST notify both parties; 60 min → shift marked no-show unless hirer extends | P0 |
| WORK-06 | Hirer adjustments to timesheets MUST include a reason and require worker acceptance or trigger a dispute | P0 |

### 3.9 Safety (SAFE)
| ID | Requirement | P |
|---|---|---|
| SAFE-01 | SOS control MUST be reachable within 1 tap from any active-job screen and app header during an active physical shift | P0 |
| SAFE-02 | SOS long-press (1.5 s) MUST open native dialer with **112** pre-filled (tel:112) and simultaneously send location + job context to Safety team and trusted contacts via push + SMS | P0 |
| SAFE-03 | SOS event MUST be created even offline (queued SMS fallback with location to Safety short-code) | P0 |
| SAFE-04 | Safety team console MUST receive SOS within 5 s p95 with live location trail updating every 10 s for 60 min | P0 |
| SAFE-05 | Trusted contacts (≤ 3) MUST receive job start notice with address, hirer name/photo and expected end | P1 |
| SAFE-06 | Safety check-in timer MUST escalate unanswered prompts: contacts at +10 min, Safety team call at +20 min | P1 |
| SAFE-07 | Location sharing MUST be limited to the shift window + SOS window and visible as an ongoing indicator | P0 |
| SAFE-08 | Users MUST be able to report and block from profile, chat, job and engagement screens | P0 |

Built so far (see [TDD §8.1](10-TDD.md)): SAFE-01, SAFE-02 (hold 1.5 s → tel:112 + Safety event + SMS to contacts with location), SAFE-05 (up to 3 contacts; start notice has area and hirer's name with a live link, not the street address), SAFE-07 (pings only while the shift runs; link hides location 2 h after it ends; on-screen sharing indicator). Also built: SAFE-03 partly (SOS queued on the phone while offline and sent on reconnect; 112 always dials; no SMS short code yet), SAFE-04 partly (Safety console shows press location and last phone location; no 10-second trail yet), SAFE-06 ("Are you safe?" 30 min after the agreed hours; contacts + Safety team at +10 min).

### 3.10 Ratings & trust (TRUST)
| ID | Requirement | P |
|---|---|---|
| TRUST-01 | Both parties MUST be able to rate within 72 h; reveal double-blind | P0 |
| TRUST-02 | Worker ratings MUST include punctuality, quality, conduct, communication, would-rehire | P0 |
| TRUST-03 | Trust Score MUST be recomputed on relevant events (≤ 5 min lag) with versioned weights and an explanation payload | P0 |
| TRUST-04 | Reviews MUST be moderated (AI + report) and only editable within 24 h | P0 |
| TRUST-05 | Only completed, paid engagements MAY generate reviews (no fake reviews) | P0 |

### 3.11 Disputes & support (DISP)
| ID | Requirement | P |
|---|---|---|
| DISP-01 | Either party MUST be able to open a dispute within the approval window or 72 h after completion | P0 |
| DISP-02 | Dispute MUST freeze only the disputed amount and attach timesheet, GPS log, chat and media as evidence | P0 |
| DISP-03 | Resolution actions MUST be ledger-backed (release, split, refund) with maker-checker above ₦100,000 | P0 |
| DISP-04 | SLA: first response 4 h, resolution target 72 h | P0 |

### 3.12 Notifications (NOTIF)
| ID | Requirement | P |
|---|---|---|
| NOTIF-01 | MUST support push (FCM/APNs/Web Push), in-app inbox, SMS; WhatsApp templates opt-in | P0 |
| NOTIF-02 | Critical (OTP, SOS, payout, security) MUST bypass quiet hours | P0 |
| NOTIF-03 | MUST deduplicate and rate-limit notifications per user (max 10 job alerts/hour) | P0 |

### 3.13 Business (BIZ), Partners (PART), Admin (ADM)
| ID | Requirement | P |
|---|---|---|
| BIZ-01 | Workspaces MUST support roles Owner/Admin/Hiring Manager/Approver/Viewer with per-role spend limits | P1 |
| BIZ-02 | Releases above threshold MUST require second approver | P1 |
| BIZ-03 | MUST export timesheets/payments (CSV/XLSX) and VAT invoices | P1 |
| PART-01 | Placement partners MUST see cohort-level aggregates only, plus individual data where the worker consented | P2 |
| ADM-01 | Admin console MUST enforce RBAC with least privilege, SSO + phishing-resistant MFA (FIDO2) | P0 |
| ADM-02 | Every admin read of sensitive PII and every write MUST be audit-logged immutably | P0 |
| ADM-03 | Money-moving admin actions MUST use maker-checker | P0 |
| ADM-04 | MUST provide NDPA data-subject request workflows (access, rectify, erase, port) within statutory timelines | P0 |
| ADM-05 | Catalog, fees, Trust Score weights and fraud rules MUST be configurable and versioned without deploys | P0 |

---

## 4. Non-functional requirements

### 4.1 Performance
| ID | Requirement |
|---|---|
| NFR-P1 | API p95 latency ≤ 300 ms (read), ≤ 600 ms (write) excluding third-party calls |
| NFR-P2 | Web LCP ≤ 2.5 s on Moto G-class device over "Fast 3G"; JS initial bundle ≤ 170 KB gzipped |
| NFR-P3 | App cold start ≤ 2.5 s on 2 GB RAM Android |
| NFR-P4 | Real-time events (offers, chat, SOS) delivered ≤ 2 s p95 |

### 4.2 Scalability & availability
| ID | Requirement |
|---|---|
| NFR-S1 | Support 1M registered / 100k DAU / 5k RPS peak in year 2 without re-architecture |
| NFR-S2 | Availability 99.9% monthly for core APIs; **99.95% for SOS & payments paths** |
| NFR-S3 | RPO ≤ 5 min, RTO ≤ 1 h (ledger RPO = 0 via synchronous Multi-AZ) |

### 4.3 Security & privacy
| ID | Requirement |
|---|---|
| NFR-SEC1 | Conform to OWASP ASVS L2 (API/web) and MASVS L1+R (mobile) |
| NFR-SEC2 | TLS 1.2+ everywhere, HSTS, certificate pinning in mobile apps for API domain |
| NFR-SEC3 | Encryption at rest (AES-256, KMS); field-level encryption for PII (address, DOB, phone) |
| NFR-SEC4 | NDPA: lawful basis registry, consent logs, DPIA for location/biometrics, DPO appointed, breach notification ≤ 72 h |
| NFR-SEC5 | Biometric templates processed by KYC vendor only; Hourpay stores match result + encrypted capture per LIVE-18 retention |
| NFR-SEC6 | Liveness vendor MUST be ISO/IEC 30107-3 PAD evaluated (iBeta L1+L2) with injection-attack detection; liveness p50 < 3 s, p95 < 6 s on 4G |

### 4.4 Usability & accessibility
| ID | Requirement |
|---|---|
| NFR-U1 | WCAG 2.2 AA; touch targets ≥ 48×48 dp; text scales to 200% without loss |
| NFR-U2 | All core flows usable one-handed on 360 px width |
| NFR-U3 | Localisation: en-NG, pcm (Pidgin), yo, ha, ig; currency format ₦12,500 |
| NFR-U4 | Light & dark themes, honouring system preference with manual override |

### 4.5 Reliability & offline
| ID | Requirement |
|---|---|
| NFR-R1 | PWA/mobile MUST cache feed, active engagement, timesheet and SOS info offline |
| NFR-R2 | All write APIs MUST accept `Idempotency-Key` |
| NFR-R3 | Background job retries with exponential backoff and dead-letter queues |

### 4.6 Maintainability & observability
| ID | Requirement |
|---|---|
| NFR-M1 | ≥ 80% unit coverage on domain modules (ledger, matching, timesheet: 95%) |
| NFR-M2 | Structured logs, distributed tracing (OpenTelemetry), RED metrics per endpoint |
| NFR-M3 | Zero-downtime deploys; DB migrations backward-compatible (expand/contract) |

### 4.7 Legal & compliance
NDPA 2023 · CBN KYC tiers & AML/CFT (transaction monitoring, STR via partner) · Consumer protection (FCCPC) · Tax: VAT on platform fees, invoice issuance · PenCom (micro-pension via PFAs) · NAICOM (insurance via licensed insurers).

---

## 5. External interfaces
| Interface | Provider (candidates) | Purpose |
|---|---|---|
| KYC | Smile ID, Dojah, Prembly (NIMC-licensed) | NIN, liveness, face match, CAC, bank account lookup |
| Payments | Paystack, Flutterwave, Monnify | Virtual accounts, cards, USSD, transfers (NIP) |
| Custodian | Licensed MFB / MMO partner | Wallet & escrow accounts |
| Messaging | Termii, Africa's Talking, Twilio; WhatsApp Business Cloud API | OTP, alerts |
| Push | FCM, APNs, Web Push (VAPID) | Notifications |
| Maps | Google Maps Platform / Mapbox | Geocoding, maps, distance |
| LLM | Anthropic Claude API (Haiku 5.5 for drafting/moderation, Sonnet 5.5 for complex review) | JD drafting, moderation, category mapping |
| PFA / HMO / Insurer | Partners | Benefits |

## 6. Traceability
Every PRD feature (§5.x) maps to SRS IDs above; test cases in the QA suite reference SRS IDs (e.g. `test_PAY-05_auto_approve_skips_disputed`).
