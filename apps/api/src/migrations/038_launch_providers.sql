-- Launch: real providers (docs/12, go-live checklist).

-- Safety on-call paging: when the on-call team was last paged about an alert, and how many times.
ALTER TABLE safety_events ADD COLUMN IF NOT EXISTS paged_at timestamptz;
ALTER TABLE safety_events ADD COLUMN IF NOT EXISTS page_count int NOT NULL DEFAULT 0;

-- NIN: the number itself, encrypted (AES-256-GCM, KYC_ENCRYPTION_KEY), so later face checks can be matched against
-- the NIN photo by the identity provider. Never returned by the API; staff see only the last 4 digits.
ALTER TABLE users ADD COLUMN IF NOT EXISTS nin_enc text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS nin_provider text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS nin_checked_at timestamptz;

-- Each user's own pay-in bank account (a dedicated virtual account from the payment provider).
ALTER TABLE users ADD COLUMN IF NOT EXISTS payin_provider text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS payin_bank text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS payin_account_no text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS payin_account_name text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS payin_customer_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS users_payin_account_idx ON users (payin_account_no) WHERE payin_account_no IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_payin_customer_idx ON users (payin_customer_ref) WHERE payin_customer_ref IS NOT NULL;

-- Deposits that arrive by transfer to a pay-in account have no checkout; the provider's reference is ours.
ALTER TABLE deposits ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'checkout'; -- checkout | payin
