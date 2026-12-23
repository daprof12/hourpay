-- Hourpay in more than one country (lib/countries.ts has the full list: names, dial codes, currencies, time zones).
-- A row here overrides a country's built-in state. No row: sign-up is open everywhere, paid work only in Nigeria.
CREATE TABLE IF NOT EXISTS countries (
  code            text PRIMARY KEY,
  signup_open     boolean NOT NULL DEFAULT true,
  work_open       boolean NOT NULL DEFAULT false,
  codes_per_hour  int,               -- most sign-in codes an hour to this country; null = the built-in limit
  updated_by      uuid REFERENCES users(id),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Fees and matching rules for one country, over the general ones in platform_settings. No row = the general value.
CREATE TABLE IF NOT EXISTS country_settings (
  country     text NOT NULL,
  key         text NOT NULL,
  value       jsonb NOT NULL,
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (country, key)
);

-- Everyone and everything so far is in Nigeria.
ALTER TABLE users ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT 'NG';
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT 'NG';
ALTER TABLE otp_sends ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT 'NG';
CREATE INDEX IF NOT EXISTS users_country_idx ON users (country);
CREATE INDEX IF NOT EXISTS jobs_country_idx ON jobs (country, status);
CREATE INDEX IF NOT EXISTS otp_sends_country_idx ON otp_sends (country, sent_at);
