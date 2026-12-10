-- How many times a booked practical has been moved (to a new time or centre). Limited by config.vetting.rescheduleLimit.
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS reschedules int NOT NULL DEFAULT 0;
