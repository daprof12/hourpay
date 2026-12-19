# 11 · Security, Authentication & Compliance

> Baselines: OWASP ASVS 4.0 L2 · OWASP MASVS 2.0 (L1 + Resilience) · NIST SP 800-63B (authenticators) · ISO 27001 controls (target certification Y2) · PCI DSS SAQ-A scope (cards handled only by PSP) · NDPA 2023.

---

## 1. Threat model (STRIDE, top items)

| Threat | Example | Controls |
|---|---|---|
| **Spoofing** | SIM-swap to take over a worker's wallet | OTP + device binding. New device = 24 h withdrawal hold + face re-verification. SIM-swap check API via telco aggregator where available |
| | Fake hirer luring workers | Hirer L1 KYC required for physical jobs. Escrow funded before visibility. Address shown only after confirmation. **Hirer liveness ≤ 24 h before confirming a worker to a residence + Door Handshake at arrival.** Safety features |
| | **Proxy worker / rented account** (verified person sends someone else) | **Liveness at clock-in** (every shift for high-safety categories, first shift with any new hirer), random mid-shift presence check, Door Handshake photo comparison by the hirer. See [doc 13](13-liveness-and-identity-assurance.md) |
| | Liveness spoofing (photo, replay, deepfake, virtual camera) | ISO 30107-3 PAD-evaluated vendor, injection detection, native SDK only, nonce + device-bound results, server-side signed callbacks, active challenge on escalation |
| **Tampering** | GPS spoofing to fake clock-in | Mock-location detection, Play Integrity / App Attest, selfie or rotating QR, accuracy + drift flags, risk review |
| | Webhook forgery to credit wallet | HMAC signature verification, IP allowlist, provider re-query before crediting large amounts |
| **Repudiation** | "I never approved that timesheet" | Signed events, audit log hash chain, receipts to both parties |
| **Information disclosure** | Leak of NIN/address | No raw NIN/BVN stored. Field-level encryption. Masked contacts. Least-privilege admin with access logging |
| **Denial of service** | OTP bombing, feed scraping | Cloudflare WAF + bot management, per-phone/IP/device OTP limits, API rate limits, CAPTCHA-free proof-of-work challenge on abuse |
| **Elevation of privilege** | IDOR on engagements | Resource-level authorization (policy engine), automated IDOR tests, UUIDs (not sequential) |
| **Fraud** | Collusive fake jobs to launder money / farm referral rewards | Velocity rules, graph analysis (shared devices, bank accounts), referral reward only after paid, verified job by distinct parties, AML monitoring with custodian |

## 2. Authentication

| Aspect | Design |
|---|---|
| Primary factor | Phone OTP (6 digits, 5-min TTL, hashed at rest, 5 attempts, resend after 60 s, max 5 per hour per phone/device/IP) |
| Delivery | SMS (multi-vendor) or WhatsApp, the user chooses; each backs up the other. If Meta reports a WhatsApp code undelivered, a new code goes by SMS. Android SMS Retriever / iOS one-time-code autofill |
| Step-up | **Passkeys** (WebAuthn) / device biometrics for returning logins. **Transaction PIN** (Argon2id hashed) or biometric for money actions. **Face liveness step-up** (risk-based freshness policy, doc 13) for new device, recovery, bank change, large withdrawals, residence confirmations and high-safety clock-ins. Device biometrics prove "someone who can unlock this phone"; liveness proves "the verified person" |
| Tokens | Access JWT (EdDSA, 15 min, claims: sub, sid, roles, kyc, ws) · Refresh token opaque, 30 days, **rotated on each use**, reuse → revoke whole session family |
| Device binding | Device keypair in Secure Enclave / Android Keystore. Refresh requires a signed nonce (proof-of-possession) |
| Web | Tokens in `HttpOnly; Secure; SameSite=Lax` cookies (BFF pattern). CSRF tokens for state-changing requests |
| Session mgmt | List and revoke devices. Auto-logout of other sessions on PIN change |
| Business SSO | SAML 2.0 / OIDC (Enterprise), SCIM provisioning (P2) |
| Admin | SSO (Google Workspace / Entra ID) + **FIDO2 hardware keys mandatory**, IP allowlist / ZTNA (Cloudflare Access), 8 h session, re-auth for sensitive actions |

## 3. Authorization
- **RBAC + ABAC** via a central policy layer (e.g. Cerbos / Casbin): role + resource ownership + workspace membership + KYC level + risk state
- Examples:
  - `engagement.read`: hirer or worker of that engagement, or admin with `support` scope
  - `timesheet.approve`: hirer, or workspace member with Approver role and amount ≤ their limit
  - `ledger.refund`: Finance maker. Execution requires a distinct Finance checker
- Admin PII views are **purpose-bound**: the agent selects a case/ticket before revealing masked fields, and every reveal is logged

## 4. Data protection

| Data | Classification | Protection | Retention |
|---|---|---|---|
| NIN / BVN | Restricted | Never stored raw. Provider token + salted hash for dedupe | Token for account life |
| Selfies / liveness | Restricted (biometric, NDPA sensitive) | Separate S3 bucket, SSE-KMS with dedicated CMK, no public access, signed URLs ≤ 5 min. No templates stored by Hourpay | 30 days routine · 90 days high-safety clock-in · legal hold on incident |
| Phone, address, DOB | Confidential | AES-256-GCM field-level encryption (envelope, KMS), blind index for lookup | Account life + 2 years |
| Location pings | Confidential | Encrypted, access by Safety role only | 30 days (incident: legal hold) |
| Chat | Confidential | Encrypted at rest. Moderation access logged | 2 years |
| Ledger & payments | Confidential, regulatory | Immutable, encrypted | 7+ years (financial records) |
| Public profile | Public (by user choice) | Privacy toggles | Until removed |

Other controls: TLS 1.2+ (1.3 preferred), HSTS preload, mobile cert pinning (with backup pins), secrets in AWS Secrets Manager (no secrets in code or env files in repos), KMS key rotation yearly, backups encrypted and restore-tested quarterly.

## 5. Application security
- Input validation with shared zod schemas (client + server). Output encoding. CSP (`default-src 'self'`, nonce scripts), `X-Content-Type-Options`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (geolocation only where needed)
- File uploads: type sniffing, size limits, image re-encoding (strips EXIF GPS), AV scan (ClamAV Lambda), served from a separate domain
- SSRF protection on any URL fetch (portfolio link previews): allowlist schemes, block private IP ranges
- Rate limits: per IP, per user, per device, per route class (auth: strict, feed: generous)
- LLM security: strip PII, delimit user input, ignore instructions inside it, schema-validate output, never let the LLM call tools that move money
- Dependency hygiene: Renovate, osv-scanner, SBOM (CycloneDX) per build, signed container images (cosign)
- Mobile: Play Integrity / App Attest, root/jailbreak detection (soft signal), obfuscation (R8/Hermes bytecode), no sensitive data in logs, secure storage (Keychain/Keystore via expo-secure-store), screenshot blocking on PIN and KYC screens (Android FLAG_SECURE)

## 6. Fraud & risk engine
Rules (configurable, versioned) evaluated on: signup, KYC, job publish, offer accept, clock events, approval, withdrawal.

| Rule example | Action |
|---|---|
| > 3 accounts on one device fingerprint | Block new signups from the device, review |
| Withdrawal within 1 h of new device login | Hold 24 h + face re-verify |
| Same bank account across unrelated users | Review |
| Job funded and approved within minutes, same IP/device as worker | Freeze + review (collusion) |
| Clock-in with mock location / accuracy > 200 m repeatedly | Strike + require QR proof |
| Card funding from many cards in short window | Block card funding, bank transfer only |

## 7. Monitoring & incident response
- SIEM: CloudTrail, VPC flow logs, WAF logs, app audit logs → centralised (e.g. OpenSearch Security / Datadog Cloud SIEM), with alert rules for admin anomalies, mass PII reads and failed-login spikes
- Incident playbooks: account takeover, data breach (**NDPC notification within 72 h**, data subject notice where high risk), payment fraud, safety incident, provider outage
- Bug bounty (private → public in Y2). Annual third-party pentest + pre-launch pentest of apps and API

## 8. Regulatory & compliance map

| Area | Obligation | Approach |
|---|---|---|
| Wallets / escrow | Holding customer funds requires CBN licence (MMO, PSSP, MFB) | Partner with a licensed institution. Funds in partner-held accounts. Hourpay runs the sub-ledger and UX. Pursue own PSSP licence later if strategic |
| KYC / AML | CBN tiered KYC, AML/CFT regulations, sanctions screening | Tier wallet limits to KYC levels, PEP/sanction screening via provider, transaction monitoring, STR via partner's compliance |
| Data protection | NDPA 2023 + NDPC guidance: lawful basis, DPIA, DPO, registration as data controller of major importance, cross-border transfer safeguards | DPO appointed. DPIAs for biometrics, location and profiling (Trust Score). Consent ledger. DSR portal. Data primarily in af-south-1 with SCC-style safeguards. Annual audit filing via licensed DPCO |
| Consumer protection | FCCPA 2018 | Clear fees, fair dispute process, accessible terms |
| Pension / insurance | PenCom, NAICOM | Products offered only via licensed PFAs and insurers. Hourpay acts as distributor/agent per their rules |
| Tax | VAT on fees, WHT where applicable | VAT-compliant invoices, tax engine config |
| Labour | Marketplace vs. employment classification | Terms reviewed by counsel. Workers set own rates and hours. No exclusivity |
| Minors | Child protection | 18+ verified by NIN DOB |

## 9. Security checklist (pre-launch gate)
- [ ] ASVS L2 self-assessment ≥ 95% pass, MASVS L1 pass
- [ ] External pentest: no open High/Critical
- [ ] DPIAs signed off by the DPO (incl. biometric liveness & Door Handshake)
- [ ] Liveness vendor bake-off done on a consented Nigerian test set: false-reject rate < 3%, group parity ≤ 1.5×, iBeta L1+L2 evidence
- [ ] Door Handshake tested end-to-end in the field (gated estates, low light, no data)
- [ ] Ledger reconciliation green for 14 days in staging with PSP sandbox
- [ ] SOS synthetic checks green 7 days, SMS fallback verified on MTN, Airtel, Glo, 9mobile
- [ ] Admin FIDO2 enforced. Break-glass account sealed and alarmed
- [ ] Backups restored successfully in a DR drill
