-- Closing jobs nobody (or not enough people) took, reminders, and partner pledge tracking.

-- Why a job stopped taking workers: hirer, start_passed, gig_declined (shown to the hirer).
ALTER TABLE jobs ADD COLUMN closed_at timestamptz;
ALTER TABLE jobs ADD COLUMN draft_reminded_at timestamptz;   -- one "fund it to go live" reminder per draft

-- One "your commission is due soon" reminder per debt (a new debt starts a new clock: debt_since moves).
ALTER TABLE users ADD COLUMN debt_reminded_at timestamptz;

CREATE INDEX jobs_live_start ON jobs (starts_at) WHERE status = 'live';
CREATE INDEX jobs_draft_created ON jobs (created_at) WHERE status = 'draft';
