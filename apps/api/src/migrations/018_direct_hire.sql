-- Direct hire: a job a hirer sends to one worker from Nearby workers. It stays out of the public feed and goes
-- live as an offer from the hirer to that worker. If they decline or don't answer, the hirer can open it to
-- everyone (sets this to NULL) or cancel it for a refund.
ALTER TABLE jobs ADD COLUMN invited_worker_id uuid REFERENCES users(id);
CREATE INDEX jobs_invited_worker ON jobs (invited_worker_id) WHERE invited_worker_id IS NOT NULL;
