-- Online tests generated per candidate by AI, named assessors at centres, and anti-fraud controls on practicals.

-- Generated questions live with the attempt they were made for and never enter the shared bank (active=false).
ALTER TABLE assessment_questions ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'bank';   -- bank | ai
ALTER TABLE assessment_questions ADD COLUMN IF NOT EXISTS assessment_id uuid REFERENCES assessments(id);
ALTER TABLE assessment_questions ADD COLUMN IF NOT EXISTS topic text;
ALTER TABLE assessment_questions ADD COLUMN IF NOT EXISTS explanation text;
ALTER TABLE assessment_questions ADD COLUMN IF NOT EXISTS reported_at timestamptz;
CREATE INDEX IF NOT EXISTS assessment_questions_attempt ON assessment_questions (assessment_id);

ALTER TABLE assessments ADD COLUMN IF NOT EXISTS questions_source text;            -- ai | bank
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS finish_check_id uuid;             -- candidate's face check at the end of the practical
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS centre_release_at timestamptz;    -- centre's share is held until then
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS centre_paid_at timestamptz;
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS audit_status text;                -- null | pending | cleared | voided
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS audit_note text;

-- People a centre has named to run practicals. Every result is signed by one of them (or the owner) with a face check.
CREATE TABLE IF NOT EXISTS centre_assessors (
  business_id  uuid NOT NULL REFERENCES businesses(id),
  user_id      uuid NOT NULL REFERENCES users(id),
  added_by     uuid NOT NULL REFERENCES users(id),
  status       text NOT NULL DEFAULT 'active',      -- active | removed
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, user_id)
);
