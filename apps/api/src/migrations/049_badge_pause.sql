-- A badge can be paused while staff look into complaints (hirers stop seeing "Vetted"); keeping it restores it.
ALTER TABLE vetting_reviews ADD COLUMN paused_until timestamptz;   -- the badge's expiry, saved while it's paused
ALTER TABLE vetting_reviews ADD COLUMN paused_at timestamptz;
ALTER TABLE certificates ADD COLUMN paused_at timestamptz;
-- After staff revoke a badge they granted (no assessment to hold the wait), the worker can't be re-assessed before this.
ALTER TABLE worker_skills ADD COLUMN reassess_after timestamptz;
