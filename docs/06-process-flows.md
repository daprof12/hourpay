# 06 · Process Flows

> Diagrams use Mermaid (renders on GitHub, GitLab, VS Code, Notion).

---

## 1. Onboarding & progressive KYC

```mermaid
flowchart TD
  A[Open app] --> B[Enter phone +234]
  B --> C{OTP valid?}
  C -- no --> B
  C -- yes --> D[Choose intent: Find work / Hire / Both]
  D --> E[L0: browse feed]
  E --> F{Wants to accept or post?}
  F -- yes --> G[Enter NIN]
  G --> H[Selfie + liveness]
  H --> I{Face match ≥ threshold\n& age ≥ 18?}
  I -- yes --> J[L1 verified]
  I -- borderline --> K[Manual KYC queue] --> J
  I -- fail --> L[Retry x2 then support]
  J --> M{Worker?}
  M -- yes --> N[Pick categories, set rate/h, radius, availability, portfolio]
  M -- no --> O[Hirer home]
  J --> P[Add bank account → name match → L2]
  P --> Q[Address + own bank → L2; two guarantors → L3 Verified+, required for home, family and driving jobs]
```

## 2. Job posting with AI draft & funding

```mermaid
sequenceDiagram
  actor H as Hirer
  participant App
  participant API
  participant AI as AI Assist (LLM)
  participant Mod as Moderation
  participant Pay as Payments/Ledger
  H->>App: "Need a maths tutor for my 2 kids, 3 evenings a week"
  App->>API: POST /jobs/drafts/ai {prompt, location}
  API->>AI: draft(prompt, category hints, rate index)
  AI-->>API: title, description, responsibilities, skills, suggested hours
  API->>Mod: screen(draft)
  Mod-->>API: ok
  API-->>App: editable draft + rate band (₦1,500–₦3,000/h)
  H->>App: edits, sets ₦2,000/h × 2h × 12 days, payment rule = daily approval
  App->>API: POST /jobs (draft) → cost preview ₦52,800
  H->>App: Fund via bank transfer
  App->>API: GET virtual account
  Note over H,Pay: Hirer transfers ₦52,800
  Pay-->>API: webhook credit (signed, idempotent)
  API->>Pay: hold escrow for job
  API-->>App: Job LIVE (Funded ✓)
  API->>API: emit JobPublished → matching
```

## 3. Matching, offer & negotiation (inDrive-style)

```mermaid
sequenceDiagram
  participant M as Matching
  actor W as Worker
  actor H as Hirer
  participant API
  M->>W: push "Funded job 1.8 km · ₦2,000/h"
  W->>API: counter ₦2,500/h
  API->>H: new offer (Tunde ★4.8, L3, rehired 6×) @ ₦2,500
  alt accept
    H->>API: accept
    API->>API: needs top-up ₦13,200?
    H->>API: top-up funded
    API->>W: Engagement confirmed + exact address
  else counter
    H->>API: counter ₦2,200
    W->>API: accept
  else decline / expire
    API->>W: offer closed
  end
```

**On the hirer's side (My jobs).** Each job shows **Offers · N**, and "M to answer" when offers are waiting on the hirer. The **My jobs** tab carries a red badge with that count (`GET /v1/offers/waiting`: pending, unexpired, worker moved last). The first job with offers to answer opens by itself, and those offers are listed first with a countdown.
- **Your turn:** Accept (one tap; a face check only when something looks off, see doc 13 §4.3), Counter (amount box, ₦ prefix, can't send an empty or unchanged amount), Decline (asks to confirm).
- **You countered:** "Waiting for {name}", with **Withdraw** (declines the offer).
- **Worker not Verified+ on a high-safety job:** explained, with Decline only.
- **Expired** (past `expires_at`, even before the 30 s sweep) shows as Expired and isn't counted; Decline clears it.
- **Rate above what was funded:** accepting returns `needs_topup` with `shortByKobo` and the hirer's pay-in account, shown inline with "I've added it · accept".

`GET /v1/jobs/mine` returns `offersTotal`, `offersWaiting` and `pendingOffers`. Tests: `apps/api/test/offers.test.ts`.

**Direct hire (Nearby workers → Hire).** Each worker card on Nearby has **Hire**. It opens Post a job for that worker only (`/hire/new?worker=<id>`, worker card from `GET /v1/workers/:id/hire-card`):
- The skill is one of theirs (at their rate to start), 1 worker, no "vetted only". Cash/transfer only if they take those jobs. A high-safety skill needs them to be Verified+.
- `POST /v1/jobs {…, inviteWorkerId}` saves it with `jobs.invited_worker_id` (migration `018_direct_hire.sql`). It is never in anyone else's feed, and its page and offers return 404 for other workers.
- On funding, Hourpay creates the hirer's offer at the posted rate (`last_actor='hirer'`) and texts the worker. It's first in their feed as **Request for you**. They accept (booked at once), counter or decline within 24 h; their first answer gets the same checks as sending an offer.
- My jobs shows **Direct hire** and where it stands. If the worker declines or doesn't answer: **Open to all workers** (`POST /v1/jobs/:id/open`, it becomes a normal listing) or **Cancel job**.
- Any job nobody is booked on can be cancelled by the hirer (`POST /v1/jobs/:id/cancel`): escrow or the prepaid fee goes back to the wallet and open offers close.

Tests: `apps/api/test/direct-hire.test.ts`.

## 4. Engagement lifecycle (state machine)

```mermaid
stateDiagram-v2
  [*] --> Offered
  Offered --> Countered
  Countered --> Offered
  Offered --> Confirmed: accepted + funded
  Offered --> Expired
  Offered --> Declined
  Confirmed --> InProgress: first clock-in
  Confirmed --> Cancelled: before start (policy)
  InProgress --> AwaitingApproval: shift clock-out
  AwaitingApproval --> InProgress: next shift
  AwaitingApproval --> Disputed
  AwaitingApproval --> Completed: all shifts approved/auto-approved
  Disputed --> Completed: resolved
  Completed --> Reviewed: both rated / 72h
  Reviewed --> [*]
  Cancelled --> [*]
```

## 5. Shift: clock-in → timesheet → payment release

```mermaid
flowchart TD
  S[Shift scheduled] --> R{T-60 min reminder}
  R --> A[Worker arrives]
  A --> G{Inside geofence?}
  G -- no --> G2[Show distance + 'Ask hirer to confirm' option] --> G
  G -- yes --> V{Selfie face-match OR hirer QR}
  V -- pass --> CI[Clock-in recorded\ntrusted contacts notified\nSOS bar visible]
  V -- fail --> V2[Retry / hirer manual confirm (logged)] --> CI
  CI --> W[Working: breaks, overtime request]
  W --> CO[Clock-out (geofence + selfie/QR)]
  CO --> T[Server computes billable minutes]
  T --> PR{Payment rule}
  PR -- Auto-pay --> AU[Timer X h] --> D1{Dispute opened?}
  PR -- Daily approval --> HA[Hirer approves / adjusts]
  PR -- Milestone --> MS[Deliverable approved]
  D1 -- no --> REL[Release escrow → worker withdrawable]
  D1 -- yes --> DIS[Freeze disputed amount only → Dispute flow]
  HA --> REL
  MS --> REL
  REL --> BEN[Apply benefits deductions] --> RC[Receipt to both]
```

### 5a. Can't make it: move the day or cancel it

Either side opens **Can't make it? Change time or cancel** on an upcoming day. Moving is offered first; it needs both sides to agree.

```mermaid
flowchart TD
  U[Upcoming day] --> C{Can't make it}
  C -- Move --> P[Pick new date and time + reason]
  P --> K{New time valid?
≥ 1 h ahead, ≤ 30 days,
no overlap with another day}
  K -- no --> P
  K -- yes --> Q[Request sent · other side gets a text
original time still stands]
  Q --> A{Other side answers}
  A -- Accept --> M[Day moves · clock-in window moves with it]
  A -- Keep original --> O[Original time stands · asker can still cancel]
  Q -- Asker withdraws --> O
  Q -- No answer by 30 min before the new time, or 48 h --> O
  Q -- Worker clocks in / day cancelled --> X[Request closed]
  C -- Cancel --> Z[Reason · day cancelled · money back to hirer when the booking ends]
```

- One open request per day; a day can be moved at most 3 times, then cancel and rebook.
- While a request is open the hirer can't report a no-show and the automatic no-show waits.
- Cancelling counts against a worker's reliability when it's less than 12 h before the start; moving doesn't.
- A worker can clock in from 1 hour before a day's start time, not earlier (`clockInEarlyMin`).
- API: `POST /v1/shifts/:id/reschedule {startsAt, reason}`, `POST /v1/reschedules/:id/respond {action: accept|decline, note?}`, `POST /v1/reschedules/:id/withdraw`. Schema: `015_shift_reschedule.sql`. Tests: `test/reschedule.test.ts`.

### 5b. Cash or bank-transfer day: both sides confirm payment

For jobs paid in cash or by transfer (docs/02 §3.4), clock-out doesn't release escrow. The hirer pays the worker directly, and both sides confirm.

```mermaid
flowchart TD
  O[Worker clocks out] --> D[Both see the day's pay due
the hirer's 10% was paid before the job went live]
  D --> H{Hirer}
  H -- "I've paid" --> W{Worker, within 24 h}
  H -- Dispute hours --> S[Support]
  D --> W
  W -- "I received it" --> C[Day settled · commission added to the worker's debt
prepaid fee moves to revenue]
  W -- no answer in 24 h --> C
  W -- "I wasn't paid" --> S
  S -- Worker was paid --> C
  S -- Hirer didn't pay --> V[Day voided · no commission
counts against the hirer · 2 = wallet only]
  C --> T[Worker transfers their 5% to their Hourpay account
cleared on arrival · over ₦5,000 or 7 days: cash jobs pause]
```

- Before that, the hirer pays the 10% fee: from the wallet, or (if short) the job is saved and the app shows their Hourpay account to transfer it to; it publishes once the money arrives.
- The worker can tap "I received it" before the hirer taps "I've paid", and can still tap it after reporting "I wasn't paid" if they get paid before support decides.
- API: `POST /v1/shifts/:id/paid` (hirer), `POST /v1/shifts/:id/received` and `POST /v1/shifts/:id/not-paid {note?}` (worker), `PUT /v1/me/payment-prefs {acceptsCash}`, `GET /v1/me/commission`, `POST /v1/me/commission/pay`, `GET /v1/admin/commission-debts`. Admin decides "not paid" reports in Disputes with `cash_paid` or `cash_unpaid`.
- Schema: `016_cash_payments.sql`. Code: `modules/cash.ts`; `releaseShift` in `modules/work.ts` settles both kinds of day. Tests: `test/cash.test.ts`.

## 6. SOS & safety escalation

```mermaid
sequenceDiagram
  actor W as Worker
  participant App
  participant API as Safety Service
  participant TC as Trusted contacts
  participant SOC as Safety team (24/7)
  W->>App: Long-press SOS 1.5 s
  par
    App->>App: open dialer tel:112
  and
    App->>API: POST /sos {location, engagementId} (or SMS fallback if offline)
  end
  API->>TC: SMS + push: location link, hirer details
  API->>SOC: P1 incident (map + live trail)
  SOC->>W: call back within 2 min
  alt Not reachable
    SOC->>SOC: contact hirer / nearest partner / police liaison
  end
  SOC->>API: incident notes, outcome
  API->>API: freeze hirer/worker accounts pending review if needed
```

**Safety check-in timer (P1):** end time + 30 min → "Are you safe?" → no answer +10 min → trusted contacts → +20 min → Safety team call → +30 min → incident.

## 7. Withdrawal

```mermaid
flowchart LR
  A[Tap Withdraw] --> B[Amount + bank (name-matched)]
  B --> C[PIN / biometric]
  C --> D{Risk rules\nnew device? velocity? first payout?}
  D -- clear --> E[Ledger: withdrawable → payout pending]
  D -- hold --> H[24h hold + notify] --> E
  E --> F[PSP transfer (NIP)]
  F --> G{Webhook status}
  G -- success --> I[Ledger settled + receipt]
  G -- failed --> J[Reverse to withdrawable + notify + retry option]
```

## 8. Dispute resolution

```mermaid
flowchart TD
  A[Raise dispute: reason + amount] --> B[Freeze disputed amount]
  B --> C[Other party notified, 24h to respond with evidence]
  C --> D[Agent reviews timesheet, GPS log, chat, media]
  D --> E{Decision}
  E -- worker --> F[Release]
  E -- split --> G[Partial release + refund]
  E -- hirer --> H[Refund to hirer]
  F & G & H --> I{> ₦100k?}
  I -- yes --> J[Checker approval]
  I -- no --> K[Execute ledger actions]
  J --> K --> L[Notify + Trust Score update] --> M[One appeal within 7 days]
```

## 9. Admin: KYC exception review

```mermaid
flowchart LR
  Q[Queue: low face-match / name mismatch / doc] --> R[Agent opens case]
  R --> S[Compare selfie vs NIN photo, name variants]
  S --> T{Decision}
  T -- approve --> U[Set level + reason code]
  T -- reject --> V[Reason + user guidance]
  T -- escalate --> W[Senior T&S]
  U & V --> X[Audit log]
```

## 10. Business: bulk hire & approval

```mermaid
flowchart TD
  A[HR creates job: 10 cashiers, Sat–Sun, 8h/day] --> B[Fund from workspace wallet]
  B --> C{Above spend limit?} -- yes --> D[Owner approves]
  C -- no --> E[Live]
  D --> E --> F[Offers → shortlist → bulk accept]
  F --> G[Roster view: who clocked in]
  G --> H[Bulk timesheet approval (maker)]
  H --> I{Total > threshold?} -- yes --> J[Checker approves] --> K[Release + single VAT invoice]
  I -- no --> K
```

## 11. Liveness step-up (any sensitive action, both sides)

```mermaid
flowchart TD
  A[User starts sensitive action\ne.g. withdraw, confirm worker to home, clock-in] --> P[Policy engine: required tier for action]
  P --> R{Risk signals?\nnew device · SIM swap · emulator · flag}
  R -- yes --> U[Escalate tier +1]
  R -- no --> F
  U --> F{Assurance fresh enough\non this device?}
  F -- yes --> GO[Continue action]
  F -- no --> N[Server issues nonce] --> C[Native SDK capture\npassive or active]
  C --> V[Provider → signed callback → server]
  V --> M{Live + matches NIN-anchored reference?}
  M -- pass --> S[Update assurance state\nresult valid 5 min] --> GO
  M -- fail, attempts < 3 --> T[Specific tip + retry] --> C
  M -- fail x3 --> FB{Fallback}
  FB --> AC[Active liveness]
  FB --> VV[Agent video verification]
  FB --> HQ[Clock-in only: hirer QR/manual confirm\nlogged + flagged]
  X[SOS · 112 · Leave safely] -. never gated .-> GO
```

## 12. Door Handshake (mutual verification at a private residence)

```mermaid
sequenceDiagram
  actor W as Worker
  actor H as Hirer / on-site contact
  participant API
  participant LV as Liveness provider
  participant SOC as Safety team
  W->>API: "I've arrived" (inside geofence)
  API->>W: liveness capture (nonce)
  W->>LV: selfie
  LV-->>API: signed result: live ✓, match 0.97
  API->>H: push "Tunde has arrived. Confirm it's them"\nverified photo + arrival selfie
  alt Hirer confirms
    H->>API: "Yes, this is the person at my door"
    API->>H: hirer liveness capture
    H->>LV: selfie
    LV-->>API: live ✓, match ✓
    API->>W: "Hirer verified just now ✓" + hirer photo + code 4821
    API->>H: code 4821
    API->>API: clock-in final, notify trusted contacts
  else Worker face mismatch
    API->>H: "Not verified. Do not admit."
    API->>SOC: impersonation alert
    API->>W: active liveness required, shift paused
  else Hirer fails / no response in 10 min
    API->>W: "You don't have to enter." Wait · Call (masked) · Leave safely
    API->>SOC: alert (hirer unverified at door)
  end
```

## 13. Mid-shift presence check (high-safety, shifts > 6 h)

```mermaid
flowchart LR
  A[Random time in middle 60% of shift\nnot during break] --> B[Push: Quick face check, 10 min window]
  B --> C{Completed?}
  C -- pass --> D[Logged, nothing shown to hirer except ✓]
  C -- fail x3 / no response --> E[Hirer notified: presence not confirmed\nT&S review · worker can explain]
```

## 14. Job alerts & auto-apply (MATCH-01, MATCH-04, NOTIF-01..03)

A job goes live (funded, or a declined direct hire opened to everyone). Hourpay finds workers with that skill whose skill radius covers the site, nearest first (top 50), and skips anyone either side blocked.

```mermaid
flowchart TD
  A[Job goes live] --> B[Workers with this skill,\nsite inside their skill radius]
  B --> C{Auto-apply on and the job fits their rules?\nrate ≥ minimum · within km · escrow-only · daily cap\nnever home/family jobs or custom requests}
  C -- yes --> D[Offer at the posted rate, same checks as tapping Apply\nID · vetting · Verified+ · cash rules · face check in last 30 days]
  D -- sent --> E[Notice: We applied for you]
  D -- a check failed --> F[Notice: New job, with the reason it wasn't auto-applied]
  C -- no --> F
  E & F --> G[Inbox always · Chat: Hourpay thread · Push · SMS if chosen]
  G --> H{Quiet hours, or 10 job alerts this hour?}
  H -- quiet --> I[Inbox and chat only; no push or SMS]
  H -- over 10/hour --> J[Inbox only]
```

- The worker's feed lists jobs in their skills first ("In your skills"), then every other job around them.
- Workers can withdraw an offer the hirer hasn't answered (for example, one auto-apply sent) and apply again later.
- Always by SMS, whatever the settings: direct-hire requests and bookings. Payments and safety notices ignore quiet hours.

## 15. Chat between hirer and worker (OFFER-06, SAFE-08)

```mermaid
flowchart TD
  A[Worker makes an offer, or hirer sends a direct-hire request] --> B[Chat for this job and worker opens\nMessage buttons: job page, offers, bookings]
  B --> C[Message sent]
  C --> D{Worker booked on this job?}
  D -- no --> E[Phone numbers, emails and links hidden]
  D -- yes --> F[Links hidden; phone numbers allowed]
  E & F --> G[Other side: unread badge, push at most every 10 min per chat]
  B --> H[Report: harassment · unsafe · payment pressure · discrimination · fraud]
  H --> I[Safety team review queue, with the last 30 messages\nGET /v1/admin/chat-reports]
  H --> J[Block, optional: no messages, no jobs or offers between them]
```
