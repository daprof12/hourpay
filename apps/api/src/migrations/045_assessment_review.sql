-- The candidate's answers to their online test, so they can review it afterwards ({ questionId: optionIndex }).
ALTER TABLE assessments ADD COLUMN online_answers jsonb;
-- When we told the candidate their retake is open (once per failed attempt).
ALTER TABLE assessments ADD COLUMN retake_notified_at timestamptz;
