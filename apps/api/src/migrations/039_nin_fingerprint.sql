-- One NIN, one account: a keyed fingerprint (HMAC-SHA256 with KYC_ENCRYPTION_KEY) of the NIN, so a second account with
-- the same NIN is refused without comparing decrypted NINs. Checked only with a real identity provider (dev and tests
-- reuse dummy NINs).
ALTER TABLE users ADD COLUMN IF NOT EXISTS nin_fingerprint text;
CREATE INDEX IF NOT EXISTS users_nin_fingerprint_idx ON users (nin_fingerprint) WHERE nin_fingerprint IS NOT NULL;
