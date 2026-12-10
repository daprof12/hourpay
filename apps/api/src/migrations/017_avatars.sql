-- Profile photos. Stored small (the app crops to a square and shrinks it before upload) and served by user id.
CREATE TABLE avatars (
  user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime        text NOT NULL,                 -- image/jpeg | image/png | image/webp
  data        bytea NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- Cached on users so lists can build the photo URL (with a cache-busting version) without loading the image.
ALTER TABLE users ADD COLUMN avatar_at timestamptz;
