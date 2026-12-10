-- Hourpay MVP schema. Money is BIGINT kobo. Timestamps are timestamptz (UTC).

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone         text UNIQUE NOT NULL,              -- E.164, e.g. +2348031234567
  name          text,
  role          text NOT NULL DEFAULT 'user',       -- user | admin
  kyc_level     smallint NOT NULL DEFAULT 0,        -- 0 phone, 1 NIN + liveness
  nin_last4     text,
  nin_verified  boolean NOT NULL DEFAULT false,
  reference_ref text,                               -- provider reference of the enrolled face (NIN-anchored)
  shield_kobo   bigint NOT NULL DEFAULT 5000000,    -- Large Transaction Shield threshold (₦50,000)
  extra_safety  boolean NOT NULL DEFAULT false,     -- "Extra safety for me" (always Door Handshake)
  status        text NOT NULL DEFAULT 'active',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE otps (
  phone      text PRIMARY KEY,
  code_hash  text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts   smallint NOT NULL DEFAULT 0,
  sent_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id          text NOT NULL,                        -- client-generated device id
  user_id     uuid NOT NULL REFERENCES users(id),
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

CREATE TABLE refresh_tokens (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  device_id   text NOT NULL,
  family      uuid NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  revoked     boolean NOT NULL DEFAULT false
);

CREATE TABLE categories (
  slug            text PRIMARY KEY,
  name            text NOT NULL,
  group_name      text NOT NULL,
  high_safety     boolean NOT NULL DEFAULT false,
  rate_floor_kobo bigint NOT NULL DEFAULT 40000      -- ₦400/h ≈ minimum wage hourly
);

CREATE TABLE worker_skills (
  user_id     uuid NOT NULL REFERENCES users(id),
  category    text NOT NULL REFERENCES categories(slug),
  rate_kobo   bigint NOT NULL CHECK (rate_kobo > 0),
  radius_km   smallint NOT NULL DEFAULT 10,
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  PRIMARY KEY (user_id, category)
);

CREATE TABLE jobs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hirer_id       uuid NOT NULL REFERENCES users(id),
  category       text NOT NULL REFERENCES categories(slug),
  title          text NOT NULL,
  description    text NOT NULL,
  ai_drafted     boolean NOT NULL DEFAULT false,
  lat            double precision NOT NULL,
  lng            double precision NOT NULL,
  area           text NOT NULL,                      -- shown publicly
  address        text NOT NULL,                      -- revealed only after confirmation
  rate_kobo      bigint NOT NULL,
  hours_per_day  numeric(4,1) NOT NULL,
  days           smallint NOT NULL,
  headcount      smallint NOT NULL DEFAULT 1,
  filled         smallint NOT NULL DEFAULT 0,
  payment_rule   text NOT NULL DEFAULT 'auto',       -- auto | daily
  auto_hours     smallint NOT NULL DEFAULT 24,
  starts_at      timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'draft',      -- draft | live | filled | completed | cancelled
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE offers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      uuid NOT NULL REFERENCES jobs(id),
  worker_id   uuid NOT NULL REFERENCES users(id),
  rate_kobo   bigint NOT NULL,
  round       smallint NOT NULL DEFAULT 0,
  last_actor  text NOT NULL,                         -- worker | hirer
  status      text NOT NULL DEFAULT 'pending',       -- pending | accepted | declined | expired
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, worker_id)
);

CREATE TABLE engagements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id         uuid NOT NULL REFERENCES jobs(id),
  offer_id       uuid NOT NULL REFERENCES offers(id),
  worker_id      uuid NOT NULL REFERENCES users(id),
  hirer_id       uuid NOT NULL REFERENCES users(id),
  rate_kobo      bigint NOT NULL,
  hours_per_day  numeric(4,1) NOT NULL,
  days           smallint NOT NULL,
  status         text NOT NULL DEFAULT 'confirmed',  -- confirmed | in_progress | completed | cancelled
  qr_secret      text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shifts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engagement_id     uuid NOT NULL REFERENCES engagements(id),
  day_index         smallint NOT NULL,
  scheduled_start   timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'scheduled',
    -- scheduled | arrived (awaiting handshake) | in_progress | awaiting_approval | disputed | approved | left_safely | handshake_failed
  clock_in_at       timestamptz,
  clock_out_at      timestamptz,
  billable_minutes  int,
  auto_approve_at   timestamptz,
  approved_at       timestamptz,
  approved_by       text,
  clock_in_proof    text,                            -- liveness | qr
  UNIQUE (engagement_id, day_index)
);

CREATE TABLE liveness_checks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id),
  action          text NOT NULL,
  mode            text NOT NULL,                     -- passive | active
  nonce           text UNIQUE NOT NULL,
  device_id       text NOT NULL,
  provider        text NOT NULL,
  provider_ref    text,
  is_live         boolean,
  match_score     numeric(5,4),
  injection_flag  boolean NOT NULL DEFAULT false,
  result          text NOT NULL DEFAULT 'pending',   -- pending | pass | fail | expired
  fail_reason     text,
  attempt         smallint NOT NULL DEFAULT 1,
  retain_until    timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz
);
CREATE INDEX liveness_pass_idx ON liveness_checks (user_id, decided_at DESC) WHERE result = 'pass';

CREATE TABLE handshakes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id        uuid NOT NULL REFERENCES shifts(id),
  worker_check_id uuid REFERENCES liveness_checks(id),
  hirer_check_id  uuid REFERENCES liveness_checks(id),
  code            char(4) NOT NULL,
  status          text NOT NULL DEFAULT 'waiting_hirer', -- waiting_hirer | verified | mismatch | timeout | left_safely
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);

-- Double-entry ledger --------------------------------------------------------
CREATE TABLE ledger_accounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_type      text NOT NULL,                     -- user | job | engagement | platform
  owner_id        text NOT NULL,
  kind            text NOT NULL,                     -- available | escrow | fee_revenue | psp_clearing | payout_in_transit
  balance_kobo    bigint NOT NULL DEFAULT 0,
  allow_negative  boolean NOT NULL DEFAULT false,
  UNIQUE (owner_type, owner_id, kind)
);
CREATE TABLE journal_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text NOT NULL,
  ref_type         text,
  ref_id           text,
  idempotency_key  text UNIQUE NOT NULL,
  memo             text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE postings (
  id           bigserial PRIMARY KEY,
  entry_id     uuid NOT NULL REFERENCES journal_entries(id),
  account_id   uuid NOT NULL REFERENCES ledger_accounts(id),
  amount_kobo  bigint NOT NULL
);
CREATE INDEX postings_account_idx ON postings (account_id);

CREATE TABLE withdrawals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id),
  amount_kobo   bigint NOT NULL,
  bank_name     text NOT NULL,
  account_no    text NOT NULL,
  account_name  text NOT NULL,
  status        text NOT NULL DEFAULT 'processing',  -- processing | settled | failed
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Safety ---------------------------------------------------------------------
CREATE TABLE safety_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid REFERENCES users(id),
  kind        text NOT NULL,                         -- sos | leave_safely | handshake_mismatch | handshake_timeout | whatsapp_sos
  shift_id    uuid,
  lat         double precision,
  lng         double precision,
  note        text,
  status      text NOT NULL DEFAULT 'open',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Support over WhatsApp -------------------------------------------------------
CREATE TABLE support_tickets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref              text UNIQUE NOT NULL,             -- short human ref, e.g. HP-7K2Q9
  user_id          uuid REFERENCES users(id),
  wa_phone         text NOT NULL,                    -- WhatsApp id (digits)
  wa_name          text,
  priority         text NOT NULL DEFAULT 'normal',   -- normal | urgent
  status           text NOT NULL DEFAULT 'open',     -- open | closed
  last_inbound_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_open_idx ON support_tickets (wa_phone) WHERE status = 'open';
CREATE TABLE support_messages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id      uuid NOT NULL REFERENCES support_tickets(id),
  direction      text NOT NULL,                      -- in | out | system
  body           text NOT NULL,
  wa_message_id  text UNIQUE,
  agent_id       uuid REFERENCES users(id),
  delivery       text NOT NULL DEFAULT 'received',   -- received | sent | logged | failed
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Append-only audit log ---------------------------------------------------------
CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  actor_id   uuid,
  action     text NOT NULL,
  target     text,
  detail     jsonb,
  at         timestamptz NOT NULL DEFAULT now()
);

-- Seed catalog (subset; extendable by admin) --------------------------------------
INSERT INTO categories (slug, name, group_name, high_safety) VALUES
 ('electrician','Electrician','Construction & trades',false),
 ('plumber','Plumber','Construction & trades',false),
 ('tiler','Tiler','Construction & trades',false),
 ('painter','Painter','Construction & trades',false),
 ('carpenter','Carpenter','Construction & trades',false),
 ('solar-installer','Solar installer','Construction & trades',false),
 ('farm-hand','Farm hand','Agriculture',false),
 ('mechanic','Auto mechanic','Mechanical & auto',false),
 ('barber','Barber','Beauty & personal care',false),
 ('hairstylist','Hairstylist','Beauty & personal care',false),
 ('chef','Chef / cook','Food & hospitality',false),
 ('event-staff','Event staff','Food & hospitality',false),
 ('fashion-designer','Fashion designer / tailor','Fashion',false),
 ('cobbler','Cobbler','Fashion',false),
 ('cleaner','Home cleaner','Domestic',true),
 ('nanny','Nanny / childcare','Domestic',true),
 ('caregiver','Elderly caregiver','Domestic',true),
 ('driver','Driver','Logistics',true),
 ('delivery','Delivery rider','Logistics',false),
 ('security-guard','Security guard','Security',true),
 ('home-tutor','Home tutor (children)','Education',true),
 ('subject-teacher','Subject teacher','Education',false),
 ('islamic-teacher','Islamic teacher','Education',false),
 ('sports-coach','Sports trainer','Sports & wellness',false),
 ('cashier','Cashier','Office & admin',false),
 ('secretary','Secretary / admin officer','Office & admin',false),
 ('accountant','Accountant','Finance & legal',false),
 ('social-media','Social media manager','Sales & marketing',false),
 ('video-editor','Video editor','Creative & media',false),
 ('software-engineer','Software engineer','Tech',false),
 ('data-analyst','Data analyst','Tech',false),
 ('ui-designer','UI designer','Tech',false);
