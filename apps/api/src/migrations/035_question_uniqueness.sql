-- Online tests are written by Claude per candidate; a new question that repeats one already asked in the trade (to
-- anyone) is dropped. This index keeps that check fast as the number of tests grows.
CREATE INDEX IF NOT EXISTS assessment_questions_text_idx ON assessment_questions (category, lower(question));
