-- Social kit library: track staff edits so kit updates can refresh rows nobody has touched.
ALTER TABLE social_library ADD COLUMN IF NOT EXISTS edited_at timestamptz;
UPDATE social_library SET edited_at = now() WHERE source <> 'kit';
