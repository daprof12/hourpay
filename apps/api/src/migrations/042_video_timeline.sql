-- Video timeline: b-roll clips join photos and sound, and each upload knows its length and shape.
ALTER TABLE social_uploads DROP CONSTRAINT IF EXISTS social_uploads_kind_check;
ALTER TABLE social_uploads ADD CONSTRAINT social_uploads_kind_check CHECK (kind IN ('photo', 'audio', 'video'));
ALTER TABLE social_uploads ADD COLUMN IF NOT EXISTS seconds real;
ALTER TABLE social_uploads ADD COLUMN IF NOT EXISTS width int;
ALTER TABLE social_uploads ADD COLUMN IF NOT EXISTS height int;
ALTER TABLE social_uploads ADD COLUMN IF NOT EXISTS has_audio boolean NOT NULL DEFAULT false;
