# 22 · Launch runbook

How to take Hourpay from this repository to real users. Engineering work that needs no outside account is done; what
remains is opening accounts, adding keys, deploying and checking. **Admin → Settings → Launch readiness** shows which
services the running server still lacks (it reads whether a setting is present, never its value), and the API logs the
same list at start-up in production.

## 1. Accounts to open (start now: approvals take days to weeks)

| Service | Used for | What to get | Notes |
|---|---|---|---|
| **Termii** (main) | Sign-in codes, alerts, safety texts | API key, your account's base URL, an approved sender ID ("Hourpay"), **DND route activated** | Without SMS nobody can sign in. Codes must go on the `dnd` channel. |
| **Africa's Talking** (backup) | SMS failover, masked calls | API key, username, sender ID; a voice number for masked calls | Same account as Voice. Use username `sandbox` to test. |
| **Dojah** | NIN lookup, selfie matched to NIN photo | App ID, secret key (sandbox and live), wallet funded | Sandbox test NIN: `70123456789`. Each check costs money: keep the wallet topped up (an empty wallet pauses NIN checks). |
| **Paystack** | Add money, payouts, **pay-in accounts** | Live secret + public keys, webhook URL set, **Dedicated Virtual Accounts enabled** | DVA needs a separate approval from Paystack. |
| **Flutterwave** (optional) | Second payment rail | Live keys and the webhook "secret hash" | |
| **Meta WhatsApp Cloud API** | Sign-in codes (if chosen), alerts, support inbox | Verified business, permanent token, phone number ID, app secret | Submit the four templates (text in `.env.example`). `hourpay_code` is category **Authentication** with a **Copy code** button; until it's approved, codes asked for on WhatsApp go by SMS. |
| **Anthropic** | Claude-written skill tests, job drafts, insights | API key | Without it, tests need 5+ bank questions per skill. |
| **Resend** | Partner and CRM email | API key, verified sending domain | |
| **Hosting** | API, web, database | See §3 | |

## 2. Settings (environment variables)

Every setting is listed with an explanation in `apps/api/.env.example`. Put real values in your host's secret store,
never in git (`.env.*` files are git-ignored). Required in production, or the API refuses to start:
`DATABASE_URL`, `JWT_SECRET`, `ADMIN_PHONES`, `SOCIAL_TOKEN_KEY`, `LIVENESS_CALLBACK_SECRET`, `WHATSAPP_APP_SECRET`,
`WHATSAPP_VERIFY_TOKEN`, `KYC_ENCRYPTION_KEY`. Random values (run once per secret, paste into the secret store):

```powershell
[Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
```

`KYC_ENCRYPTION_KEY` encrypts every stored NIN: back it up safely and never change it after launch.

Also set: `NODE_ENV=production`, `WEB_ORIGIN` and `APP_URL` (the public web address), `API_PUBLIC_URL`,
`SAFETY_ONCALL_PHONES`, the VAPID keys, `TRUST_PROXY_HOPS` (number of proxies in front of the API, e.g. Cloudflare +
load balancer = 2), and the `LEGAL_*` company details.

**Domain: hourpay.live** (contact: info@hourpay.live). The web container forwards `/v1`, `/webhooks` and `/c/` to
the API, so one domain serves both: `WEB_ORIGIN`, `APP_URL`, `PUBLIC_URL`, `API_PUBLIC_URL` and
`SOCIAL_MEDIA_BASE_URL` are all `https://hourpay.live` (`SITE_DOMAIN` and `CONTACT_EMAIL` already default to it).
In DNS, point `hourpay.live` (and `www`) at the web container, through Cloudflare. For email, verify `hourpay.live`
in Resend (its SPF, DKIM and DMARC records) and set `EMAIL_FROM=Hourpay <info@hourpay.live>`; set up the `info@`
inbox with your mail provider (its MX records) so replies arrive.

Webhooks to configure in each provider's dashboard (with one domain, the host is `hourpay.live`):

- Paystack: `https://<api>/v1/webhooks/paystack`
- Flutterwave: `https://<api>/v1/webhooks/flutterwave`
- WhatsApp: `https://<api>/webhooks/whatsapp` (verify token = `WHATSAPP_VERIFY_TOKEN`)
- Africa's Talking Voice: `https://<api>/v1/voice/callback?key=<VOICE_CALLBACK_SECRET>`

## 3. Deploying

The repository builds two containers (GitHub Actions publishes both to `ghcr.io/<owner>/hourpay-api` and
`hourpay-web` on every push to `main`, after typecheck, tests and the web build pass):

- **API** (`apps/api/Dockerfile`): Node 26, runs migrations at start-up, health check `GET /healthz`, port 4000.
  Needs persistent volumes at `/data/social` (rendered social videos) and `/data/media` (photos, videos and PDFs
  on jobs, gigs and work days: dispute evidence, so back it up with the database).
- **Web** (`apps/web/Dockerfile`): the built app on nginx, port 80. Forwards `/v1`, `/webhooks` and `/c/` to the API
  (`API_UPSTREAM`), so the web and API can share one domain.
- **Database**: managed Postgres 16+ with daily backups and point-in-time recovery.

Target from docs/12: AWS `af-south-1` (Cape Town) behind Cloudflare. Any host that runs containers works (AWS ECS/App
Runner, Fly.io, Render, a single VM). For a single server, `docker-compose.yml` runs Postgres + API + web:

```powershell
docker compose --env-file .env.production up -d --build
```

Run **one** API instance at first: the timers (auto-approval, safety paging, payment reconciliation) run inside the
API process. Before adding a second instance, move them to a single worker (docs/12 §2).

## 4. Before opening to the public

0. **Run the API tests on real Postgres** (production's database), not only the built-in one. With any empty
   Postgres 17 server you can create databases on: `TEST_DATABASE_URL=postgres://user@host:port/postgres npm test`
   in `apps/api`. Each test file gets its own fresh database. Do this after every new migration.
1. **Test mode end to end** with sandbox keys (Termii test sender, Dojah sandbox, Paystack test keys with `test-bank`):
   sign up, NIN, face check, Level 2 bank check, post and fund a job, clock in and out, approve, withdraw, transfer into
   a pay-in account. Check Admin → Payouts & ledger shows "Ledger balanced".
2. **Confirm the Paystack pay-in fields.** The dedicated-account code (`modules/payments/providers.ts`,
   `createPayInAccount` and the `dedicated_nuban` webhook) was written without access to Paystack's docs: confirm the
   request and webhook fields in test mode before going live.
3. **Face check limits.** Dojah matches one camera frame to the NIN photo. It cannot yet tell a live face from a photo
   held up to the camera. For stronger checks, add Dojah's (or another vendor's) capture SDK before scaling.
4. **Legal**: a lawyer reviews `/terms` and `/privacy`, you fill in `LEGAL_*`, set `LEGAL_REVIEWED=true`. Register
   with the NDPC as a data controller if required. Confirm whether holding wallet and escrow balances needs a licence
   or a licensed partner.
5. **Safety**: name the on-call rota, put their phones in `SAFETY_ONCALL_PHONES`, and trigger a test SOS from a test
   account: every on-call phone should get an SMS and a WhatsApp within a minute, repeated every 5 minutes until someone
   marks it handled in Admin → Safety.
6. **Supply**: at least one assessment centre and one training partner live in Admin.
7. **Launch readiness** card shows everything Ready.
8. Soft launch: one city, a small invited group; watch Admin → Overview, Locations, Safety and Payouts daily.

## 5. Day-to-day

- Payments that never got a webhook are re-checked every minute; check Admin → Payouts for anything stuck.
- Keep the Dojah wallet and the SMS balance topped up (both stop working when empty).
- Rotate a leaked key in the provider's dashboard first, then update the secret store and restart the API.
