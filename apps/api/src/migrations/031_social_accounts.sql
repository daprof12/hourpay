-- Social accounts connected from Admin → Social → Channels (sign in with the platform, or paste a token).
-- Tokens are encrypted by the API (AES-256-GCM, SOCIAL_TOKEN_KEY) before they are stored here.
CREATE TABLE IF NOT EXISTS social_accounts (
  platform      text PRIMARY KEY,
  account_id    text,                       -- page / user / organisation URN / location / chat
  account_name  text,
  method        text NOT NULL,              -- oauth | token
  secret        text NOT NULL,              -- encrypted JSON: token, refresh token, expiry
  expires_at    timestamptz,
  connected_by  uuid REFERENCES users(id),
  connected_at  timestamptz NOT NULL DEFAULT now(),
  checked_at    timestamptz,
  last_error    text
);

-- A sign-in in progress (single use, 15 minutes). `choices` holds the accounts to pick from (encrypted) when there are several.
CREATE TABLE IF NOT EXISTS social_oauth_states (
  state       text PRIMARY KEY,
  platform    text NOT NULL,
  user_id     uuid NOT NULL REFERENCES users(id),
  verifier    text,
  choices     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
