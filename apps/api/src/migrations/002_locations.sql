-- Location filtering: jobs carry state/city; users keep their filter choice and a home base for "workers near you".
ALTER TABLE jobs ADD COLUMN state text;
ALTER TABLE jobs ADD COLUMN city text;
CREATE INDEX jobs_live_state_idx ON jobs (state, city) WHERE status = 'live';

ALTER TABLE users ADD COLUMN location_prefs jsonb NOT NULL DEFAULT '{"mode":"nearby","radiusKm":10,"areas":[]}';
ALTER TABLE users ADD COLUMN base_lat double precision;   -- last detected location (rounded), used to match nearby hirers
ALTER TABLE users ADD COLUMN base_lng double precision;
