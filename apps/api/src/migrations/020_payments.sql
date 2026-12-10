-- Money in through Paystack / Flutterwave checkout (bank transfer, USSD, card). Credited once, after the provider
-- confirms it (verify API or signed webhook), for the amount the provider confirms.
CREATE TABLE IF NOT EXISTS deposits (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id),
  provider      text NOT NULL,                       -- paystack | flutterwave | sandbox
  reference     text NOT NULL UNIQUE,                -- ours, sent to the provider
  amount_kobo   bigint NOT NULL,                     -- what we asked for
  credited_kobo bigint,                              -- what the provider confirmed and we credited
  status        text NOT NULL DEFAULT 'pending',     -- pending | success | failed
  provider_ref  text,
  channel       text,                                -- bank_transfer, ussd, card…
  return_path   text,                                -- where the app goes back to afterwards
  purpose       text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz
);
CREATE INDEX IF NOT EXISTS deposits_user_idx ON deposits (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS deposits_pending_idx ON deposits (created_at) WHERE status = 'pending';

-- Withdrawals now go out through a provider transfer (NIP), settled or reversed by its webhook.
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS provider text;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS reference text;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS bank_code text;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS provider_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS withdrawals_reference_idx ON withdrawals (reference) WHERE reference IS NOT NULL;

-- The bank account a user last withdrew to (name confirmed by the provider), to prefill next time.
CREATE TABLE IF NOT EXISTS payout_accounts (
  user_id      uuid PRIMARY KEY REFERENCES users(id),
  bank_code    text NOT NULL,
  bank_name    text NOT NULL,
  account_no   text NOT NULL,
  account_name text NOT NULL,
  verified_at  timestamptz NOT NULL DEFAULT now()
);
