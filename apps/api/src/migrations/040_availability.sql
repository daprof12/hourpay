-- A worker's availability: pausing work for a day, a period or until further notice, optional weekly working hours,
-- and the most hours a day they want. Job alerts and auto-apply respect it; manual applications are their own choice.
CREATE TABLE IF NOT EXISTS worker_availability (
  user_id            uuid PRIMARY KEY REFERENCES users(id),
  paused             boolean NOT NULL DEFAULT false,
  paused_from        timestamptz,              -- null: from now
  resume_at          timestamptz,              -- null while paused: until they turn it back on
  weekly             jsonb,                    -- null: any day and time; else 7 entries (Sun..Sat), each null (off) or [fromHour, toHour]
  max_hours_per_day  smallint CHECK (max_hours_per_day BETWEEN 1 AND 24),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- Finding a worker's upcoming booked days quickly (clash checks run on every application and booking).
CREATE INDEX IF NOT EXISTS shifts_open_by_start ON shifts (engagement_id, scheduled_start) WHERE status IN ('scheduled', 'arrived', 'in_progress');
CREATE INDEX IF NOT EXISTS engagements_worker ON engagements (worker_id);
