-- Visits: cancellations, no-shows and the "Are you safe?" check when a shift runs past its hours.
ALTER TABLE shifts ADD COLUMN cancelled_by text;              -- worker | hirer
ALTER TABLE shifts ADD COLUMN cancel_reason text;
ALTER TABLE shifts ADD COLUMN cancelled_at timestamptz;
ALTER TABLE shifts ADD COLUMN safety_check_at timestamptz;    -- when we last asked "Are you safe?"
ALTER TABLE shifts ADD COLUMN safety_ok_at timestamptz;       -- when the worker last answered "I'm safe"
ALTER TABLE shifts ADD COLUMN escalated_at timestamptz;       -- when an unanswered check was passed to contacts + Safety team
-- shifts.status gains: cancelled | no_show

-- Verification levels (PRD §identity): L1 NIN + face · L2 + home address + bank account in your own name · L3 "Verified+" + two guarantors.
ALTER TABLE users ADD COLUMN address text;
ALTER TABLE users ADD COLUMN bank_name text;
ALTER TABLE users ADD COLUMN bank_account_last4 text;
ALTER TABLE users ADD COLUMN level2_at timestamptz;
ALTER TABLE users ADD COLUMN level3_at timestamptz;

CREATE TABLE guarantors (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id),
  name            text NOT NULL,
  phone           text NOT NULL,
  relation        text NOT NULL,
  token           text UNIQUE NOT NULL,                 -- secret in the SMS link
  status          text NOT NULL DEFAULT 'pending',      -- pending | confirmed | declined | removed
  confirmed_name  text,
  known_years     smallint,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, phone)
);
CREATE INDEX guarantors_user ON guarantors (user_id);
