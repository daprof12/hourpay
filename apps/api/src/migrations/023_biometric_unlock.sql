-- Fingerprint / face unlock for money actions (SRS AUTH-03, PRD "Transaction PIN / biometric").
-- The phone's own biometric unlocks a WebAuthn key that never leaves the device; we keep only its public key.

CREATE TABLE webauthn_credentials (
  id            text PRIMARY KEY,                       -- credential id (base64url)
  user_id       uuid NOT NULL REFERENCES users(id),
  device_id     text NOT NULL,                          -- the Hourpay device id it was turned on from
  public_key    text NOT NULL,                          -- COSE public key (base64url)
  counter       bigint NOT NULL DEFAULT 0,
  transports    text[] NOT NULL DEFAULT '{}',
  label         text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
CREATE INDEX webauthn_credentials_user ON webauthn_credentials (user_id);

-- One outstanding challenge per user, device and kind (register | unlock).
CREATE TABLE webauthn_challenges (
  user_id     uuid NOT NULL REFERENCES users(id),
  device_id   text NOT NULL,
  kind        text NOT NULL,
  challenge   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  PRIMARY KEY (user_id, device_id, kind)
);

-- A passed fingerprint check buys one money action, on that device, within 2 minutes.
CREATE TABLE money_auth_tokens (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  device_id   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
