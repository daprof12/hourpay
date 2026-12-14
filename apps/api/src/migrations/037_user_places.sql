-- Where each user is, as a state and city, so staff can filter and report by place (Admin → Locations, Users).
-- Worked out in code (lib/userPlace.ts) from, in order: their last detected location (users.base_lat/lng, ~100 m),
-- where they offer a skill, where they last posted a job, or the first area they chose. Kept fresh when any of those
-- change; the upkeep sweep fills in existing users.
ALTER TABLE users ADD COLUMN IF NOT EXISTS state text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS city text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS place_source text;      -- gps | skill | job | chosen | none
ALTER TABLE users ADD COLUMN IF NOT EXISTS place_at timestamptz;
CREATE INDEX IF NOT EXISTS users_place_idx ON users (state, city);
CREATE INDEX IF NOT EXISTS jobs_place_idx ON jobs (state, city);
