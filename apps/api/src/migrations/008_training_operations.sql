-- Training operations: staff can pause a course (and the provider can't undo it), learners can report a problem,
-- and staff can settle an enrolment either way (refund the learner or pay the provider).

ALTER TABLE training_programs ADD COLUMN admin_paused boolean NOT NULL DEFAULT false;
ALTER TABLE training_programs ADD COLUMN admin_note text;          -- why staff paused it, shown to the provider

ALTER TABLE training_enrollments ADD COLUMN issue text;            -- learner's report ("the centre never started the class")
ALTER TABLE training_enrollments ADD COLUMN issue_at timestamptz;
ALTER TABLE training_enrollments ADD COLUMN resolution text;       -- staff note when they refund or pay out
ALTER TABLE training_enrollments ADD COLUMN resolved_by uuid REFERENCES users(id);
-- status gains 'refunded' (staff refund after the learner's own 48-hour window)

CREATE INDEX training_enrollments_open_idx ON training_enrollments (program_id) WHERE status = 'enrolled';
