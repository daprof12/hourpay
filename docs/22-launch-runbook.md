# 22 · Launch runbook

How to take Hourpay from this repository to real users. Engineering work that needs no outside account is done; what
remains is opening accounts, adding keys, deploying and checking. **Admin → Settings → Launch readiness** shows which
services the running server still lacks, and asks each provider whether it accepts its key (**Not working** if it's
refused or the wallet is empty; keys are never shown). The API logs the same list at start-up in production.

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

**Chosen host: Cloudflare** (below). Any host that runs containers works too. For a single server, `docker-compose.yml` runs Postgres + API + web:

```powershell
docker compose --env-file .env.production up -d --build
```

### Hosting: Cloudflare

`ops/cloudflare`: the web app is served as static files, and the API runs as **one** container (1/4 vCPU, 1 GB, in the
EU near the database) behind the same domain. A check every minute starts it again if its machine restarts. A deploy or
a changed secret ends the old API before starting the new one, so expect under a minute of "starting up" each time.
The container's disk is wiped at every restart, so **Supabase Storage must be set up** or uploaded evidence is lost.

Cost: containers need the **Workers Paid** plan ($5 a month). With the container's memory and disk, expect roughly
$12 to $15 a month; check Cloudflare's current prices and set a billing alert.

1. Create a Cloudflare account, choose Workers Paid, and add `hourpay.live` as a site (the Free website plan is enough).
   Cloudflare copies the DNS records it finds: **check every email record (MX, SPF, DKIM, DMARC) is there**, then change
   the nameservers at the domain registrar to the two Cloudflare gives you. Delete any old A/AAAA/CNAME record for
   `hourpay.live` itself, so the Worker can take it. Send `www` to it with a redirect rule.
2. Make an API token (My Profile → API Tokens) from the "Edit Cloudflare Workers" template, with Containers edit access
   added, limited to this account and site. In GitHub → Settings → Secrets and variables → Actions, add the secrets
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and the variable `CLOUDFLARE_DEPLOY` = `true`.
3. Push to `main`. After the checks pass, the deploy job builds and publishes everything. The site loads; the API says
   "starting up" until it has its secrets.
4. Put the live secrets in `ops/cloudflare/.env.live` (git-ignored): the required ones in §2, `DATABASE_URL`,
   `SUPABASE_URL`, `SUPABASE_SECRET_KEY` and each provider's keys. Leave out what `wrangler.jsonc` already sets. Then:

   ```powershell
   npx wrangler login
   npx wrangler secret bulk ops/cloudflare/.env.live -c ops/cloudflare/wrangler.jsonc
   ```

   The API picks them up within a minute. Delete the file afterwards; keep the values in the password manager.
5. Open `https://hourpay.live/healthz`, then Admin → Settings → Launch readiness. Logs:
   `npx wrangler tail -c ops/cloudflare/wrangler.jsonc`, or the Worker's page in the dashboard.

Uploads above 100 MB are refused by Cloudflare on its Free website plan. Videos convert slowly on 1/4 vCPU (about a
minute per minute of video); raise `SIZE` in `worker.ts` if that becomes a problem.

### Hosting: free (testing only)

Cloudflare's free plan can't run containers. There, Cloudflare serves the web app and passes API requests to the API on
Render's free plan (`render.yaml`, `ops/cloudflare/free.ts`). Render says not to use free services for production: it may
restart them at any time, they get 0.1 CPU and 512 MB, and they sleep after 15 quiet minutes (the Worker's every-minute
check prevents that). A new version overlaps the old one briefly, so the timers can run twice. Move to the paid set-up
above before real money.

1. Render → New → Blueprint → this repository. Then the service → Environment → Add from .env: the contents of
   `ops/cloudflare/.env.live`, including `EDGE_SECRET` (any long random text; the API refuses callers without it).
2. Put the service's exact address in `API_ORIGIN` in `ops/cloudflare/wrangler.free.jsonc`, commit and push.
3. Give the Worker the same `EDGE_SECRET`, and set its deploy command to
   `npx wrangler deploy -c ops/cloudflare/wrangler.free.jsonc`.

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
and reading back a slice each night to catch damaged storage. CI backs up and restores a real
database on every push, and compares every table.

**On a server of our own** (Docker):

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
4. **Supabase Free makes no backups**, so put the live `DATABASE_URL` in `.env.backup`. On a paid plan, which backs up
   the database itself, it can be empty to send only the files.

**On Cloudflare** (no server of our own): `.github/workflows/backup.yml` does the same every night from GitHub. It
brings back the last backup's files, downloads only new ones from Supabase, then backs up everything to Cloudflare R2.

1. Cloudflare → R2: create a **private** bucket `hourpay-backup`, and an R2 API token with Object Read & Write on that
   bucket only. The first 10 GB are free. The Cloudflare account then holds both the site and its backups, so turn on
   two-factor sign-in there.
2. Make the backup password and keep it in the password manager. **Without it no backup can be opened:**

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
   ```
3. GitHub → Settings → Secrets and variables → Actions → **Secrets**:

   | Secret | Value |
   |---|---|
   | `BACKUP_RESTIC_REPOSITORY` | `s3:https://<account id>.r2.cloudflarestorage.com/hourpay-backup/hourpay` |
   | `BACKUP_RESTIC_PASSWORD` | the password from step 2 |
   | `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY` | the R2 token's key id and secret |
   | `BACKUP_DATABASE_URL` | the live Session pooler address, with its password |
   | `BACKUP_SUPABASE_URL`, `BACKUP_SUPABASE_SECRET_KEY` | the live project's address and secret key |
   | `BACKUP_PING_URL` (optional) | an uptime monitor's address, opened after each good backup |

   Then under **Variables** add `BACKUP_ENABLED` = `true`.
4. Actions → Nightly backup → **Run workflow**, and check it goes green. GitHub emails when a night fails, but not if
   the schedule itself stops, which is what the ping monitor is for.

To restore from this one, use any computer with Docker: `docker build -t hourpay-backup ops/backup`, then
`docker run --rm -v "${PWD}/restore:/restore" -e RESTIC_REPOSITORY=… -e RESTIC_PASSWORD=… -e AWS_ACCESS_KEY_ID=… -e AWS_SECRET_ACCESS_KEY=… --entrypoint restic hourpay-backup restore latest --target /restore`.
Load the database as below, and send the files back to the buckets with `npm run storage:push -w @hourpay/api`
(`MEDIA_DIR` and `SOCIAL_MEDIA_DIR` pointing at the restored folders).

**Restoring** (practise once before launch, onto a spare machine):

```
docker compose --env-file .env.production run --rm --entrypoint restic backup snapshots
docker compose --env-file .env.production run --rm -v restore:/restore --entrypoint restic backup restore latest --target /restore
```

Then copy `/restore/data/media` and `/restore/data/social` into the API's volumes, and load the database with
`pg_restore --clean --if-exists --no-owner -d <database url> /restore/backup/hourpay.dump` while the API is stopped. Start the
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
