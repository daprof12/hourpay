-- Practical assessments keep evidence: the assessor adds photos or videos of the candidate's work (before and the
-- finished piece). A result needs at least one finished-work photo or video; Hourpay audits and reviews look at them.
ALTER TABLE attachments DROP CONSTRAINT attachments_target_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_target_check CHECK (target IN ('job', 'gig', 'shift', 'assessment'));
