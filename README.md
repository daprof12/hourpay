# Hourpay MVP

An hourly-work marketplace for Nigeria. Hirers post funded jobs, verified workers set or counter their own rate, and money moves through an escrow ledger with face checks on large or risky actions.

```
apps/api    Fastify + TypeScript API (PGlite in dev, Postgres in prod)
apps/web    Vite + React PWA (mobile-first, light/dark)
design-system/  tokens.css, tokens.json, preview.html
docs/       research, PRD, SRS, TDD, architecture, security, liveness, vetting & training, profiles & admin (00–16)
```

## Run locally

```powershell
npm install
copy apps\api\.env.example apps\api\.env
npm run dev:api      # http://localhost:4000
npm run dev:web      # http://localhost:5173 (proxies /v1 to the API)
npm test             # API end-to-end + unit tests
```

In dev the OTP is shown on the login screen, NIN `00000000000` is rejected (any other 11 digits pass), the wallet has a "+ ₦50,000 (sandbox)" button, and the Work screen has "pretend I'm at the job" and "minutes worked" helpers. Log in with `+2348000000000` and open Me → Admin console (or go to /admin). The admin area has its own layout and sidebar, separate from the app.

## What's in the MVP

- Phone OTP login (code by SMS or WhatsApp), device-bound JWT with refresh rotation and reuse detection
- NIN plus active face check, which takes the account to Level 1
- Location: "Near me" by GPS (default, 2–50 km) or any number of states and cities (all 36 states + FCT); used for the job feed and for hirers' "Workers near you" (names shortened, distances rounded)
- Jobs: AI-drafted description (Claude, with phone numbers and links redacted first), escrow funding, feed by trade and radius, address hidden until confirmed
- Offers: accept or counter (2 rounds), then escrow re-sized to the agreed rate
- Shifts: 150 m geofence clock-in, rotating hirer code, Door Handshake for home and family roles (door code shown to both sides, hirer's face-check time shown to the worker, Start work / Leave safely), Leave safely, hold-for-SOS to 112 (never gated)
- Active shift screen (`/shift/:id`): hour ring, live earnings after fees, day-by-day timeline, Clock out, Leave safely, Hold for SOS
- Negotiation: counter sheet with a typed rate, area rate guidance ("Most plumbers in Lagos charge…"), counters left and an offer countdown; feed filter chips (skill, within 10 km, starts today, Verified+ hirers, Trust 70+, my offers)
- Trust score chip and verification levels: Level 2 (address + own bank account), Verified+ (two guarantors by SMS link), required to offer on home, family and driving jobs (`VERIFIED_PLUS_FOR_HIGH_SAFETY=false` turns this off)
- Visits: search and filters (Needs you, Live, Today, Upcoming, Awaiting approval, On hold, Finished), scoped to Find Work or Hire mode; move a day to another time (the other side must accept) or cancel it; clock-in opens 1 h before the start; reviews open when the whole job is over; no-shows (hirer report or automatic), "Are you safe?" check after the agreed hours, hirer approves from the shift screen
- Wallet: Withdrawable / Pending approval / Upcoming (funded) split, monthly statement (print to PDF or CSV); offline banner, and SOS queued while offline
- Safety contacts (up to 3, Me → Safety contacts): texted at shift start with a private live-location link (`/t/:token`, no sign-in), at clock-out, and straight away on SOS or Leave safely
- Pay: approve or auto-approve after 24 h, double-entry ledger in kobo, fees 10% hirer and 5% worker, idempotent withdrawals with name match; every wallet transaction opens as a receipt (what it was for, hours × rate, fees, reference; share, save as PDF, WhatsApp help)
- Large Transaction Shield: the API answers `428 liveness_required`, the app runs a face check, then retries with the same Idempotency-Key
- Vetted badge per trade: paid assessment (online test, practical at an approved centre, or both), face-checked at the start and at check-in, valid 24 months; hirers can filter by "Vetted only" or post vetted-only jobs
- Businesses: CAC-verified training providers and assessment centres; training paid into escrow (provider gets 85%), practical fees split 70% centre / 30% Hourpay; admin review queue at Admin → Businesses
- Face checks on both sides, not only withdrawals: job seekers sending offers and hirers posting jobs (monthly), payments at or above the shield, assessments, assessors, business owners (see docs/14)
- Fixed-price jobs: when posting, the hirer picks **Per hour** or **Fixed price** (one price for the whole job, per worker). The price can't work out below the hourly floor for the hours expected. Offers and counters are on the whole price, and each day's shift pays an equal share once approved, however long it took. Market stats count a fixed price at its effective hourly rate; area rate guidance is only shown on hourly jobs
- Find Work has a skill search above its filter buttons, like the hirer's Nearby workers tab. Nearby workers filters: Vetted only, Within 5 km, Verified+, ★ 4.5+, Trust 70+, Rehired, 5+ jobs done
- Vetting: online tests written per candidate and attempt by Claude from the trade and real Hourpay jobs (reviewed bank as fallback); practicals at nearby partner assessment centres run by assessors named per trade (a centre assesses every trade it has professionals for; a worker can book several trades as one visit with one check-in), with a candidate face check at check-in and at finish, conflict-of-interest blocks, the centre's 70% held 14 days and paid the same for pass or fail, 10% random audits and pass-rate flags (Admin → Centres & audits). See docs/14 §2a
- Certificates: every Vetted badge has a certificate (Me → Certificates) to view, share and save as PDF, with a QR code to a public check page (/v/<number>) that shows Valid, Expired or Revoked. Renewal keeps the number; no phone, NIN or scores unless the worker shows them. See docs/14 §3a
- Cash and bank-transfer jobs, like inDrive and Bolt: the hirer pays the worker directly each day with no escrow, and both confirm ("I've paid" / "I received it" / "I wasn't paid"). Each side settles its own share by bank transfer to their Hourpay account (a bank account in their name, also usable by USSD or at a POS agent): the hirer's 10% before the job goes live, and the worker's 5% after each paid day, within 7 days. Over ₦5,000 or 7 days, cash jobs pause. Days are capped at ₦50,000, and hirers show "Paid workers on time X of Y". See docs/02 §3.4 and docs/06 §5b
- Revenue: vetting fees and the 15% training commission (partners run the classes) are in docs/02 §4.4a–b
- Market pulse on both home screens (Jobs and My jobs), for Nigeria or the user's state: trending jobs, skills in demand (open places per available worker), highest-paying trades, top companies and people hiring with their average hourly rate, and Employer and Employee of the week (most paid hours in 7 days; anyone with a disputed shift that week is skipped). Individuals are shown as "Tunde B.", businesses by name once verified
- Public profiles (/p/<handle>), shareable to WhatsApp, with an earned portfolio built only from paid work: jobs done, hours, earnings (can be hidden) and ratings/reviews. Hirers and workers rate each other after a paid shift; public business pages (/b/<id>)
- Skill search: one type-to-search picker everywhere ("tailor", "figma", "okada" all work)
- Custom job requests: hirers can ask for a skill that isn't listed ("Sewing machine repair engineer, ₦25,000/h"). It goes to every verified worker nearby; staff map repeated requests to a new or existing skill at Admin → Custom requests
- Admin console (/admin, its own area): "needs attention" queue; users (suspend, reinstate, staff access); jobs (take down and refund); disputes (pay, part-pay, refund); safety alerts; WhatsApp support inbox; vetting, skills, questions, businesses; training (fees held, learners' problems, overdue courses, refund or pay out, pause courses); payouts and ledger health; audit log; settings. Every action needs a reason and is logged (docs/16)
- WhatsApp support on 0813 377 4698 (`SUPPORT_WHATSAPP_NUMBER`): Cloud API webhook (signature-verified), tickets, safety-word escalation, admin inbox with the 24-hour window

## WhatsApp setup

1. Create a Meta app with the WhatsApp product, then add a phone number to get `WHATSAPP_PHONE_NUMBER_ID` and a permanent system-user token (`WHATSAPP_TOKEN`).
2. Set the webhook URL to `https://<api-host>/webhooks/whatsapp` and the verify token to `WHATSAPP_VERIFY_TOKEN`. Subscribe to `messages`.
3. Set `WHATSAPP_APP_SECRET` (App settings → Basic) so `X-Hub-Signature-256` is verified.
4. Create the message templates listed in `apps/api/.env.example`. `hourpay_code` (sign-in and PIN codes) is category Authentication with a "Copy code" button.
5. Agents can reply freely within 24 h of the user's last message. After that, replies go out in the approved `hourpay_update` template.

## Liveness vendor

`LIVENESS_PROVIDER=mock` simulates a vendor through the same signed callback path. To go live, implement `VendorProvider` in `apps/api/src/modules/liveness/providers.ts` for the vendor chosen in the bake-off (FaceTec, Smile ID, Dojah, Prembly or Youverify). See `docs/13-liveness-and-identity-assurance.md`.
