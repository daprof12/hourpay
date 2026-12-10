-- Transaction PIN (SRS AUTH-05): 4–6 digits, needed before any withdrawal or escrow release.
-- 5 wrong tries lock money actions for 30 minutes. Forgotten PINs are reset with an SMS code.

ALTER TABLE users
  ADD COLUMN pin_hash           text,          -- scrypt: s1$<salt hex>$<hash hex>; never the PIN itself
  ADD COLUMN pin_set_at         timestamptz,
  ADD COLUMN pin_failed         int NOT NULL DEFAULT 0,
  ADD COLUMN pin_locked_until   timestamptz,
  ADD COLUMN pin_reset_hash     text,          -- sha256 of the SMS reset code
  ADD COLUMN pin_reset_expires  timestamptz,
  ADD COLUMN pin_reset_attempts int NOT NULL DEFAULT 0,
  ADD COLUMN pin_reset_sent_at  timestamptz;
