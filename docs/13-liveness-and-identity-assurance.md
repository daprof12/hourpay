# 13 · Liveness & Identity Assurance (Workers and Hirers)

> Purpose: make sure **the verified person is the real person, right now**, at the moments where a mistake could cost a life, property or money. This applies to **both sides**: the worker entering a home or site, and the hirer receiving them.
> Related: [PRD §5.1, §5.7, §5.8](03-PRD.md) · [SRS §3.2a](04-SRS.md) · [Flows §11–12](06-process-flows.md) · [Security](11-security-and-auth.md) · [TDD §13](10-TDD.md)

---

## 1. Why one-time KYC is not enough

A NIN check plus a selfie at sign-up proves that *someone* verified the account *once*. It does not stop:

| Risk | Real-world scenario | Harm |
|---|---|---|
| **Proxy worker** | A verified nanny or driver sends a cousin or "boy" in their place | Child safety, theft, the household can't identify the person |
| **Account sale or rental** | Highly rated profiles sold or rented to unverified people | Stranger with a borrowed reputation enters a home |
| **Hirer impersonation / lure** | A fake "hirer" uses a stolen or rented account to lure a worker (often female) to a location | Kidnap, assault, robbery, trafficking |
| **Account takeover (SIM swap)** | Fraudster ports the victim's number and withdraws earnings | Financial loss |
| **Shared device** | A family member uses the logged-in phone to accept jobs | Wrong person shows up |
| **Spoofing** | Printed photo, screen replay, mask, deepfake or virtual-camera injection | Defeats naive selfie checks |

**Principle:** liveness is **risk-based**. Ask for it when the stakes are high or the signals look wrong, never on every tap. Everyday browsing, chatting and posting stay frictionless.

---

## 2. What we check (assurance methods)

| Method | What it proves | Time | Used for |
|---|---|---|---|
| **Passive liveness + 1:1 face match** | A live human is in front of the camera, and it's the account owner (matched to the enrolled reference) | 2–4 s, one selfie | Default re-verification |
| **Active liveness** (random challenge: turn head, blink, follow a dot) | Defeats replay and many deepfakes | 5–8 s | High-risk moments, after a passive failure, new device + money |
| **Video verification with an agent** | Human-confirmed identity | 2–5 min, scheduled | Accessibility fallback, repeated failures, L3 domestic/childcare onboarding |
| **Device-bound key + platform integrity** (App Attest / Play Integrity) | The request comes from the genuine app on the bound device | invisible | Every sensitive call, binds liveness results to the session |
| **Mutual "Door Handshake"** (see §5) | Both people at the door are the verified parties | 10–20 s | First visit to a private home / high-safety categories |

**Enrolled reference:** the NIN photo (from the licensed verifier) plus the user's first passing KYC selfie. Later checks match against **both**, and the NIN photo is the anchor, so the reference can't drift over time.

**Provider requirements:** ISO/IEC 30107-3 presentation-attack-detection evaluated (iBeta Level 1 and 2), **injection-attack detection** (virtual cameras, emulators, hooking), deepfake detection, native SDKs for Android/iOS plus a web SDK for the PWA, results returned via **server-to-server signed callback** (the client is never trusted to report "pass"), and demonstrated accuracy on Nigerian/West African faces. Run a bake-off of 2–3 vendors (e.g. Smile ID, Dojah, Prembly, or global providers with African data) on a consented local test set before contracting.

---

## 3. Assurance freshness model

Each user has an **assurance state**: last successful liveness (time, method, device, score). Every sensitive action declares the **freshness** it needs. If the user's last check is too old, or was on another device, the app asks for a quick check inline ("Quick face check, 3 seconds").

| Freshness tier | Meaning |
|---|---|
| `NONE` | No liveness needed |
| `RECENT_30D` | Passive liveness on any trusted device within 30 days |
| `RECENT_24H` | Passive liveness within 24 h **on this device** |
| `NOW` | Passive liveness in this session, within the last 5 minutes |
| `NOW_ACTIVE` | Active liveness, within the last 5 minutes |

Risk signals **escalate** the required tier by one step: new device, SIM-swap signal, emulator/root, unusual location, risk-engine flag, recent report against the user.

Because a new device can raise `NOW` to `NOW_ACTIVE`, a face check started on a device first seen in the last 72 hours is always an **active** challenge. An active pass satisfies every tier, so the user is never asked to repeat a passive check that can't count.

---

## 4. When liveness is required: policy matrix

✅ = always · ⚠️ = only when the risk conditions shown apply · — = not required

### 4.1 Both sides

| Moment | Worker | Hirer | Tier | Why |
|---|---|---|---|---|
| Reaching L1 (onboarding) | ✅ | ✅ (to post physical jobs or any job > ₦50k) | `NOW_ACTIVE` + NIN match | Establishes the reference |
| Login on a **new device** | ✅ before a withdrawal, offer or job action | ✅ same | `NOW` (`NOW_ACTIVE` if SIM-swap signal) | Stops account takeover and sharing |
| **Paying from the wallet** (assessment and course fees, funding a job, service fees, commission) | ❌ never, even on a new phone or above the shield | ❌ | `NONE` (`RECENT_24H` only if a risk signal is raised) | Money stays inside Hourpay. A face check here only slows honest users. See [18 · Payments](18-payments.md). |
| Phone number change, PIN reset, account recovery | ✅ | ✅ | `NOW_ACTIVE` | Classic takeover paths |
| Reactivation after 90+ days dormant | ✅ | ✅ | `NOW` | Account resale is common on dormant accounts |
| Add or change payout bank account | ✅ | ✅ | `NOW` | Stops payout redirection |
| Withdrawal: first ever, > ₦200k, or new device < 72 h | ✅ | ✅ | `NOW` | Money protection |
| Risk-engine flag (velocity, device graph, reports) | ⚠️ | ⚠️ | `NOW_ACTIVE` | Targeted, not blanket |
| Report of impersonation against the account | ⚠️ (account locked until passed) | ⚠️ same | Agent video | Protect future counterparties |

### 4.2 Worker-specific (protecting the hirer's household, people and property)

| Moment | When | Tier |
|---|---|---|
| **Clock-in, high-safety categories** (domestic, nanny/childcare, elderly caregiver, driver, security guard, home tutor for minors, live-in roles) | ✅ **every shift** | `NOW` (part of the clock-in selfie) |
| Clock-in, **first shift with a new hirer** (any physical category) | ✅ | `NOW` |
| Clock-in, other physical categories (repeat hirer) | Selfie **or** hirer QR (hirer's choice in job settings) | `NOW` if selfie |
| **Mid-shift presence check**, high-safety categories, shifts > 6 h | ⚠️ one random prompt, 10-minute window to respond, never during a declared break | `NOW` |
| Mid-shift, hirer-requested ("Confirm who is here") | ⚠️ max 1 per shift, logged, worker sees who asked | `NOW` |
| Accepting a job in a high-safety category | ✅ | `RECENT_24H` |
| Remote jobs | — at clock-in. ✅ for new device + money only | — |

### 4.3 Hirer-specific (protecting the worker's life and safety)

| Moment | When | Tier |
|---|---|---|
| Posting a **physical** job | ✅ | `RECENT_30D` |
| Accepting an offer (confirming the worker) | ⚠️ **only when something looks off** (below). Countering never needs one | `NONE`, or `NOW` when flagged |
| **Door Handshake at the worker's arrival** (first visit to that address, any high-safety category, or night jobs 19:00–06:00) | ✅ hirer or **nominated on-site contact** does a quick check | `NOW` |
| On-site contact is someone other than the account holder (e.g. a spouse or estate manager) | ✅ the contact must be invited, NIN-verified and liveness-checked once, then `NOW` at handshake | `NOW` |
| Business accounts: on-site supervisor at company premises | ⚠️ only for night shifts or isolated sites (farms, construction) | `RECENT_24H` |
| Releasing escrow (approving pay) | ❌ no routine check: only if a risk signal is raised | `NONE` |

**When accepting asks for a face check** (`modules/liveness/risk.ts`, thresholds in `config.liveness.acceptRisk`). The hirer already proved who they are to post the job (`RECENT_30D`), and the Door Handshake checks them at the door on a first home visit, so accepting is normally one tap. A fresh check (`NOW`) is asked for when:
- the hirer is on a **new device** (first seen under 72 h ago, and the account has an older one)
- a face check on the account **failed or was flagged as spoofed** in the last 7 days
- a worker raised **SOS, "leave safely" or a handshake mismatch** on one of the hirer's visits in the last 90 days
- the hirer has made **5 or more bookings in the past hour**
- **no face check has passed for 30 days**

The hirer is told which reason applies.

> **Female-worker / night-job protection:** when a worker has enabled *"Extra safety for me"*, every first visit requires a hirer Door Handshake, whatever the category.

---

## 5. The Door Handshake (mutual verification at arrival)

The highest-risk moment in a physical job is **the door**: a stranger arrives, a stranger opens. The handshake turns it into a two-way identity check that takes about 15 seconds.

1. Worker arrives inside the geofence → taps **"I've arrived"** → passive liveness selfie (this is also their clock-in proof)
2. Hirer (or the nominated on-site contact) gets a push: *"Tunde has arrived. Confirm it's them."* → the hirer's screen shows **Tunde's verified NIN-anchored photo next to the selfie he just took** with the match result
3. Hirer taps **"Yes, this is the person at my door"** and does their own quick liveness check
4. Worker's screen then shows **the hirer's verified photo + "Verified just now ✓"** and the on-site contact's name
5. Both see a shared **4-digit handshake code** they can say aloud at the gate (useful when a gateman or security post sits between them)
6. Clock-in becomes final. Trusted contacts are notified that the visit started with a verified hirer

**If it fails:**

| Situation | Behaviour |
|---|---|
| Worker's face doesn't match | Hirer sees **"Not verified. Do not admit."** Engagement paused, worker notified, T&S alerted, worker must pass an active check or the shift is cancelled with no pay |
| Hirer doesn't respond within 10 min | Worker sees options: wait, call via masked number, or **leave safely** with a **"no-show by hirer"** record (worker is compensated per cancellation policy) |
| Hirer's liveness fails or someone else answers | Worker sees **"We couldn't verify the person at this address. You don't have to enter."** with a one-tap **leave safely**. SOS stays one press away. Hirer account under review |
| Worker feels unsafe for any reason | **"Leave safely"** is always available, with no penalty, and is logged for review |

---

## 6. Failure handling, fallbacks and fairness

- **Retries:** 3 attempts with live guidance ("More light on your face", "Hold the phone at eye level", "Remove sunglasses"). Low-light detection triggers a screen-flash fill light
- **After 3 failures:** active liveness, then agent video verification. For clock-in, the hirer can manually confirm (logged + flagged for review, max 2 per worker per 30 days)
- **Offline:** capture is encrypted and stored on the device, verified when the device reconnects. For **high-safety categories** offline clock-in also requires the hirer's rotating QR, so a live person-to-person confirmation happens even without data
- **Never blocks SOS, 112 or "Leave safely".** Safety actions need no verification
- **Accessibility:** users with facial differences, visual impairment or religious face covering can choose an agent-assisted video check with a same-gender agent where available. Head coverings that leave the face visible are fully supported. Clock-in can use hirer QR instead of a selfie, and this is not counted as a risk signal
- **Bias monitoring:** track false-reject rate by skin-tone group (consented, aggregate), device class and lighting. Threshold changes require a fairness check. Target false-reject rate < 3% with no group more than 1.5× the average
- **No silent penalties:** a failed liveness check never lowers the Trust Score. Only confirmed impersonation or fraud does

---

## 7. Anti-spoofing and integrity controls

| Attack | Control |
|---|---|
| Photo / screen replay / mask | Provider PAD (ISO 30107-3 L1/L2), active challenge on escalation |
| Deepfake video, virtual camera, emulator injection | Native SDK capture only on mobile (no gallery upload), injection detection, App Attest / Play Integrity, emulator/root signals |
| Replaying an old pass result | Each check is bound to a **server-issued nonce + session + device key**. Results expire after 5 minutes. Server verifies the provider's signed callback |
| Tampering with the client to fake "pass" | Pass/fail comes **only** from the provider-to-server callback. The client just renders state |
| Swapping in another person after clock-in | Random mid-shift presence check (high-safety), hirer-requested check, geofence continuity |
| Collusion (worker and hirer faking jobs) | Liveness alone doesn't solve it. The risk engine handles it (device graph, bank graph, velocity) |

---

## 8. Privacy and NDPA compliance

Biometric data is **sensitive personal data** under the Nigeria Data Protection Act 2023.

| Topic | Approach |
|---|---|
| Lawful basis | Explicit consent at onboarding (separate, plain-language screen) **plus** legitimate interest/vital interest for safety-critical checks. Documented in the DPIA |
| Transparency | Every prompt says **why now** ("You're starting a childcare shift. We check it's you every time to protect families."). A "Why we check" page lists the full policy matrix |
| Data minimisation | Store **match score, liveness result, method, provider reference, device ID, time and location**. Captured selfie encrypted in a restricted bucket |
| Retention | Routine checks: **30 days**. Clock-in captures for high-safety categories: **90 days** (so a household can report an incident to the police with proof of who was there). Under dispute or incident: legal hold. Templates are **not** stored by Hourpay. Providers are contractually barred from reuse or training without consent |
| Access | Hirer sees the worker's arrival selfie **only during the handshake and for 24 h after**, and can't download it. Admin access is purpose-bound and logged |
| Cross-border | Prefer providers processing in Nigeria/Africa. Otherwise apply the NDPA transfer safeguards |
| User rights | Users can view their verification history (time, reason, result) in **My Profile → Verification → Activity** |

---

## 9. UX specification (LivenessCapture)

| State | UI |
|---|---|
| `intro` | Reason line ("Why now"), 3-second estimate, "Start". Shown once per reason type, then skipped |
| `aligning` | Oval frame, live hints (light, distance, angle), haptic tick when aligned |
| `capturing` | Oval fills like the hour ring. Active mode shows one challenge at a time with an arrow + text |
| `processing` | "Checking…" with a skeleton (target < 2 s) |
| `passed` | Stamp **"VERIFIED · 14:02"**, auto-continue after 600 ms |
| `retry` | Specific reason + one tip, attempt counter (2 of 3) |
| `fallback` | Options: try active check · ask hirer to scan QR (clock-in) · book video check |
| `offline_pending` | "Saved. We'll confirm when you're online." Shows a clock badge |
| `blocked` | Only for confirmed impersonation risk: explains next steps + support. SOS stays visible |

Rules: front camera only, no mirroring confusion (mirror the preview, store unmirrored), works one-handed, all hints also announced to screen readers, captures ≤ 150 KB.

---

## 10. Cost and performance

| Item | Estimate |
|---|---|
| Passive liveness + match per check | ₦60–₦150 (vendor volume pricing, validate in bake-off) |
| Active liveness | ₦100–₦250 |
| Expected checks per active worker per month | ~4–10 (higher in high-safety categories) |
| Who pays | **Hourpay absorbs it** as part of the service fee. Safety checks are never charged to users |
| Latency target | p50 < 3 s capture-to-result, p95 < 6 s on 4G |

Cost guardrail: the policy engine caches freshness, so one check can satisfy several actions in the same window (e.g. arrival selfie = clock-in proof = handshake).

## 11. Metrics

| Metric | Target |
|---|---|
| Liveness pass rate, first attempt | > 92% |
| False-reject rate (confirmed genuine users failing) | < 3% overall, parity across groups |
| Spoof / impersonation attempts caught | Tracked, reviewed weekly |
| Door Handshake completion within 2 min | > 90% |
| Proxy-worker incidents reported | Trend → 0 |
| "Leave safely" uses | Tracked. Each one reviewed within 24 h |
