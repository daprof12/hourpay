-- Guided editor: photos and soundtracks staff upload for designs and videos.
CREATE TABLE IF NOT EXISTS social_uploads (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('photo', 'audio')),
  ext         text NOT NULL,
  bytes       int NOT NULL,
  name        text,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A design edited in Canva comes back as files, posted instead of the template until staff switch back.
-- {source:'canva', designId, kind:'image'|'video', images:[file], video:file, at}
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS custom_media jsonb;
ALTER TABLE social_library ADD COLUMN IF NOT EXISTS custom_media jsonb;

-- Each staff member connects their own Canva account (OAuth with PKCE). Tokens sealed with SOCIAL_TOKEN_KEY.
CREATE TABLE IF NOT EXISTS canva_connections (
  user_id       uuid PRIMARY KEY REFERENCES users(id),
  tokens        text NOT NULL,             -- sealed {access, refresh, expiresAt}
  scope         text,
  connected_at  timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS canva_oauth_states (
  state       text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  verifier    text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- One row per "Edit in Canva": which post or library design it is for, and the Canva design.
CREATE TABLE IF NOT EXISTS canva_designs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref_kind    text NOT NULL CHECK (ref_kind IN ('post', 'library')),
  ref_id      uuid NOT NULL,
  user_id     uuid NOT NULL REFERENCES users(id),
  media       text NOT NULL CHECK (media IN ('image', 'video')),
  design_id   text,
  edit_url    text,
  status      text NOT NULL DEFAULT 'editing',   -- editing | exporting | done | failed
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS canva_designs_ref ON canva_designs (ref_kind, ref_id, created_at DESC);
