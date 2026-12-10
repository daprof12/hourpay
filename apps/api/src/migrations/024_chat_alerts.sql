-- In-app chat, the notification inbox, alert preferences (push, chat, SMS, quiet hours, auto-apply) and Web Push.

-- A chat about one job between its hirer and one worker. It opens once the worker has an offer on the job
-- (or a direct-hire request), so strangers can't message each other. kind='alerts' is the worker's
-- "Hourpay" thread, where job alerts are posted when they turn on alerts by chat.
CREATE TABLE conversations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text NOT NULL DEFAULT 'job' CHECK (kind IN ('job', 'alerts')),
  job_id           uuid REFERENCES jobs(id),
  worker_id        uuid NOT NULL REFERENCES users(id),
  hirer_id         uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_message_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'job') = (job_id IS NOT NULL AND hirer_id IS NOT NULL))
);
CREATE UNIQUE INDEX conversations_job_worker ON conversations (job_id, worker_id) WHERE kind = 'job';
CREATE UNIQUE INDEX conversations_alerts_owner ON conversations (worker_id) WHERE kind = 'alerts';
CREATE INDEX conversations_hirer ON conversations (hirer_id, last_message_at DESC);
CREATE INDEX conversations_worker ON conversations (worker_id, last_message_at DESC);

CREATE TABLE messages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  uuid NOT NULL REFERENCES conversations(id),
  sender_id        uuid REFERENCES users(id),           -- NULL: Hourpay (alerts, system notes)
  body             text NOT NULL,
  masked           boolean NOT NULL DEFAULT false,      -- a phone number, email or link was hidden
  link             text,                                -- in-app link for Hourpay messages, e.g. /jobs/<id>
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation ON messages (conversation_id, created_at);

CREATE TABLE conversation_reads (
  conversation_id  uuid NOT NULL REFERENCES conversations(id),
  user_id          uuid NOT NULL REFERENCES users(id),
  last_read_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id)
);

-- Report & block from chat (SRS SAFE-08).
CREATE TABLE user_blocks (
  blocker_id  uuid NOT NULL REFERENCES users(id),
  blocked_id  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE TABLE chat_reports (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id      uuid NOT NULL REFERENCES users(id),
  reported_id      uuid NOT NULL REFERENCES users(id),
  conversation_id  uuid NOT NULL REFERENCES conversations(id),
  reason           text NOT NULL,   -- harassment | unsafe | payment_pressure | discrimination | fraud | other
  note             text,
  status           text NOT NULL DEFAULT 'open',   -- open | reviewed
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- Everything a person is told about: the in-app inbox, and the record used for dedupe and rate limits.
CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  kind        text NOT NULL,          -- job_alert | auto_applied | offer | booked | message | payment | safety
  title       text NOT NULL,
  body        text NOT NULL,
  link        text,
  ref         text,                   -- dedupe key, e.g. job_alert:<jobId>
  channels    text[] NOT NULL DEFAULT '{}',   -- where it was delivered besides the inbox: push, chat, sms
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz
);
CREATE UNIQUE INDEX notifications_dedupe ON notifications (user_id, ref) WHERE ref IS NOT NULL;
CREATE INDEX notifications_user ON notifications (user_id, created_at DESC);

CREATE TABLE notification_prefs (
  user_id             uuid PRIMARY KEY REFERENCES users(id),
  push                boolean NOT NULL DEFAULT true,
  chat                boolean NOT NULL DEFAULT true,
  sms                 boolean NOT NULL DEFAULT false,
  quiet_start         smallint NOT NULL DEFAULT 22 CHECK (quiet_start BETWEEN 0 AND 23),  -- Lagos time
  quiet_end           smallint NOT NULL DEFAULT 6 CHECK (quiet_end BETWEEN 0 AND 23),
  auto_apply          boolean NOT NULL DEFAULT false,
  auto_min_rate_kobo  bigint,             -- NULL: the rate on their skill
  auto_max_km         smallint NOT NULL DEFAULT 10,
  auto_escrow_only    boolean NOT NULL DEFAULT true,
  auto_daily_cap      smallint NOT NULL DEFAULT 5 CHECK (auto_daily_cap BETWEEN 1 AND 20),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Web Push subscriptions (one per browser/phone).
CREATE TABLE push_subscriptions (
  endpoint    text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);

-- VAPID keys for dev, made on first use. Production sets VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY instead.
CREATE TABLE push_keys (
  id           smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key   text NOT NULL,
  private_key  text NOT NULL
);

-- An offer Hourpay sent for the worker under their auto-apply rules.
ALTER TABLE offers ADD COLUMN auto boolean NOT NULL DEFAULT false;
