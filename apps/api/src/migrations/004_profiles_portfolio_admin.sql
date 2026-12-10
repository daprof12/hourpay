-- Public profiles and portfolios, and admin control over the skills catalogue.

ALTER TABLE users ADD COLUMN handle text;                       -- public profile address: /p/<handle>
ALTER TABLE users ADD COLUMN headline text;                     -- e.g. "Electrician · 8 years · solar too"
ALTER TABLE users ADD COLUMN bio text;
ALTER TABLE users ADD COLUMN profile_public boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN show_full_name boolean NOT NULL DEFAULT false;  -- default "Tunde B."
CREATE UNIQUE INDEX users_handle_idx ON users (lower(handle));

CREATE TABLE portfolio_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id),
  category     text REFERENCES categories(slug),
  title        text NOT NULL,
  description  text,
  link         text,                 -- e.g. Behance, GitHub, Instagram post
  image        text,                 -- data URL (JPEG/PNG/WebP, resized on the phone). Move to object storage at scale.
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portfolio_user_idx ON portfolio_items (user_id, created_at DESC);

ALTER TABLE businesses ADD COLUMN website text;

-- Admins can retire a skill without deleting history.
ALTER TABLE categories ADD COLUMN active boolean NOT NULL DEFAULT true;

-- Manual vetting decisions by staff (grant from a recognised certificate, or revoke) are kept for audit.
CREATE TABLE vetting_overrides (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  category    text NOT NULL REFERENCES categories(slug),
  action      text NOT NULL,          -- grant | revoke
  reason      text NOT NULL,
  admin_id    uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
