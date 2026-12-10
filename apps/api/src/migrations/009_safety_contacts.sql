-- Safety contacts (up to 3 people a worker trusts) and live shift tracking they can open from an SMS link.
CREATE TABLE safety_contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  name        text NOT NULL,
  phone       text NOT NULL,                          -- E.164
  relation    text,                                   -- sister, friend, spouse…
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, phone)
);
CREATE INDEX safety_contacts_user ON safety_contacts (user_id);

ALTER TABLE shifts ADD COLUMN track_token text UNIQUE;     -- secret in the link sent to safety contacts
ALTER TABLE shifts ADD COLUMN last_lat double precision;
ALTER TABLE shifts ADD COLUMN last_lng double precision;
ALTER TABLE shifts ADD COLUMN last_seen_at timestamptz;
