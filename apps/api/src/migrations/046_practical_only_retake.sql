-- A retake after a failed practical keeps the online test that was passed: the new attempt starts at "book the
-- practical" and points at the attempt whose online result it carries.
ALTER TABLE assessments ADD COLUMN online_carried_from uuid REFERENCES assessments(id);
