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
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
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
  on jobs, gigs, work days and practical assessments: dispute and audit evidence). Back both up: see Backups below.
- **Web** (`apps/web/Dockerfile`): the built app on nginx, port 80. Forwards `/v1`, `/webhooks` and `/c/` to the API
  (`API_UPSTREAM`), so the web and API can share one domain.
- **Database**: Supabase (managed Postgres), set up as below. Any Postgres 16+ works.

Target from docs/12: AWS `af-south-1` (Cape Town) behind Cloudflare. Any host that runs containers works (AWS ECS/App
Runner, Fly.io, Render, a single VM). For a single server, `docker-compose.yml` runs Postgres + API + web:

```powershell
docker compose --env-file .env.production up -d --build
```

### Database: Supabase

Hourpay uses Supabase for its Postgres database and for keeping uploaded files. The API itself runs on your own host
(§3), not as Supabase Edge Functions: it converts photos and videos with sharp and ffmpeg and runs timers all day,
which those functions' time and memory limits don't allow. Sign-in is Hourpay's own.

1. Create a project in the region closest to the API server: every screen makes several database calls, so distance
   matters more here than anywhere else. Use the **Pro plan** for launch: Free projects pause after a week of low
   activity and have no automatic backups. Pro keeps 7 daily backups; point-in-time recovery is a paid add-on, worth it
   once real money moves.
2. Turn the **Data API** off in the project's API settings. Hourpay also locks every table to it at start-up.
3. **Connect → Session pooler** (port 5432, works on IPv4): copy the address, put the database password in it (symbols
   such as `@` and `#` must be percent-encoded, so letters and digits are easiest), and save it as `DATABASE_URL`.
4. Set `DATABASE_SSL_CA=./certs/supabase-ca.crt` (Supabase's public root certificate, in `apps/api/certs`, valid to April
   2031; a newer one is under **Database settings → SSL configuration**). There, also turn on **Enforce SSL**. Production won't connect to Supabase without the certificate.
5. **Files**: set `SUPABASE_URL` (the `https://…supabase.co` project address) and `SUPABASE_SECRET_KEY` (Project settings
   → API keys → secret key; it can read everything, so it's only ever set on the server). The API makes two private
   buckets, `hourpay-evidence` and `hourpay-social`, and keeps every upload there as well as on its disk. Check the
   project's Storage file size limit allows 100 MB. Files already on a server: `npm run storage:push -w @hourpay/api`.
6. Start the API: it creates every table. Admin → Settings → Launch readiness shows Database and File storage as Ready.

The tables come from `apps/api/src/migrations`, applied by the API at start-up. Don't also apply them with the Supabase
CLI (`supabase db push`): two systems tracking the same changes will clash. The CLI (`npx supabase`) is there for
looking around: `login`, `link`, `inspect`, `issues`.

Use a separate project for trying things out; never point a development computer at the live one.

### Backups

What has to survive losing the server: the **database** and the two file volumes, **`/data/media`** (evidence on
work days, job briefs, gig photos, practical assessment photos) and **`/data/social`** (staff uploads and rendered
posts). Supabase's database backups don't include the files in its buckets, so keep this backup running with Supabase
too. The database lists every file, so a database restored without its files leaves dead links in disputes and
audits.

The `backup` service in `docker-compose.yml` (`ops/backup`) does this every night at 03:00 Lagos time: a Postgres
dump plus both volumes, encrypted, to any S3-compatible bucket, keeping 14 nightly, 8 weekly and 12 monthly copies,
and reading back a slice each night to catch damaged storage. CI runs a real backup on every push.

1. Make a **private bucket** at an S3-compatible storage provider, in a different company or region from the server,
   and an access key that can only use that bucket.
2. Put the settings in `.env.backup` next to `docker-compose.yml` (never committed; on a managed host, its secret
   settings):

   ```
   RESTIC_REPOSITORY=s3:https://<provider's S3 endpoint>/<bucket>/hourpay
   RESTIC_PASSWORD=<long random password>
   AWS_ACCESS_KEY_ID=<bucket key id>
   AWS_SECRET_ACCESS_KEY=<bucket key secret>
   # Optional: a URL your uptime monitor gives you; it's opened after each good backup, so a missed night alerts you.
   BACKUP_PING_URL=
   ```

   **Store `RESTIC_PASSWORD` somewhere off the server too** (the company password manager). Backups are encrypted
   with it; without it they can't be restored.
3. Start it and take the first backup now: `docker compose --env-file .env.production up -d backup`, then
   `docker compose --env-file .env.production run --rm backup once`. Without settings, its log says
   "BACKUPS ARE OFF" every hour.
4. With a **managed database** (the plan above), the host already backs it up: set `DATABASE_URL=` (empty) in
   `.env.backup` so only the files are sent, and run the backup service next to the API so it can read the volumes.

**Restoring** (practise once before launch, onto a spare machine):

```
docker compose --env-file .env.production run --rm --entrypoint restic backup snapshots
docker compose --env-file .env.production run --rm -v restore:/restore --entrypoint restic backup restore latest --target /restore
```

Then copy `/restore/data/media` and `/restore/data/social` into the API's volumes, and load the database with
`pg_restore --clean --no-owner -d <database url> /restore/backup/hourpay.dump` while the API is stopped. Start the
API and open a dispute with evidence to check the photos show.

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
7a. **Backups**: the first backup ran (see Backups above), the ping monitor is green, and a restore was practised.
8. Soft launch: one city, a small invited group; watch Admin → Overview, Locations, Safety and Payouts daily.

## 5. Day-to-day

- Payments that never got a webhook are re-checked every minute; check Admin → Payouts for anything stuck.
- Keep the Dojah wallet and the SMS balance topped up (both stop working when empty).
- Rotate a leaked key in the provider's dashboard first, then update the secret store and restart the API.
