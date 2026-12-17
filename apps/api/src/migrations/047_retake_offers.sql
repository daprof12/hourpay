-- After a fail, staff can make the next attempt free or cheaper, open it before the wait ends, and recommend a course.
-- The offer sits on the failed attempt and is used by the next one (offer_from). Hourpay pays the difference
-- (subsidy_kobo) so the centre's share is the same as for a full fee.
ALTER TABLE assessments ADD COLUMN retake_discount_pct smallint CHECK (retake_discount_pct BETWEEN 1 AND 100);
ALTER TABLE assessments ADD COLUMN retake_open_now boolean NOT NULL DEFAULT false;
ALTER TABLE assessments ADD COLUMN retake_program_id uuid REFERENCES training_programs(id);
ALTER TABLE assessments ADD COLUMN retake_offer_note text;
ALTER TABLE assessments ADD COLUMN retake_offer_by uuid REFERENCES users(id);
ALTER TABLE assessments ADD COLUMN retake_offer_at timestamptz;
ALTER TABLE assessments ADD COLUMN retake_offer_until timestamptz;
ALTER TABLE assessments ADD COLUMN retake_offer_used_by uuid REFERENCES assessments(id);
ALTER TABLE assessments ADD COLUMN offer_from uuid REFERENCES assessments(id);
ALTER TABLE assessments ADD COLUMN subsidy_kobo bigint NOT NULL DEFAULT 0 CHECK (subsidy_kobo >= 0);
