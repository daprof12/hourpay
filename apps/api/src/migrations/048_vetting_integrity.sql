-- Taking vetting back when it shouldn't have been given, and holding centres and assessors to account.

-- A vetted worker that hirers keep complaining about (in that skill), or whose result a centre re-check put in doubt,
-- waits here for a staff decision: keep the badge or revoke it.
CREATE TABLE vetting_reviews (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  category       text NOT NULL REFERENCES categories(slug),
  assessment_id  uuid REFERENCES assessments(id),   -- the result the badge came from (null = granted by staff)
  centre_id      uuid REFERENCES businesses(id),
  source         text NOT NULL,                     -- complaints | centre_recheck
  reason         text NOT NULL,
  status         text NOT NULL DEFAULT 'open',      -- open | kept | revoked
  decided_by     uuid REFERENCES users(id),
  decided_at     timestamptz,
  decision_note  text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX vetting_reviews_one_open ON vetting_reviews (user_id, category) WHERE status = 'open';

-- Revoked or voided for cause: when the worker may try again, where not, and (if the centre was at fault) a free retake.
ALTER TABLE assessments ADD COLUMN revoked_at timestamptz;                 -- staff took back the vetting this pass gave
ALTER TABLE assessments ADD COLUMN retake_not_before timestamptz;
ALTER TABLE assessments ADD COLUMN retake_exclude_centre uuid REFERENCES businesses(id);
ALTER TABLE assessments ADD COLUMN exclude_centre_id uuid REFERENCES businesses(id); -- on the new attempt: can't book here
ALTER TABLE assessments ADD COLUMN clawed_back_kobo bigint NOT NULL DEFAULT 0;

-- Hourpay bars a person from assessing at any centre.
CREATE TABLE assessor_bans (
  user_id     uuid PRIMARY KEY REFERENCES users(id),
  reason      text NOT NULL,
  banned_by   uuid NOT NULL REFERENCES users(id),
  banned_at   timestamptz NOT NULL DEFAULT now(),
  lifted_at   timestamptz,
  lifted_by   uuid REFERENCES users(id),
  lift_note   text
);

-- A suspended centre comes back only when staff mark each condition met (and any clawed-back money is repaid),
-- then every result is audited for a while.
ALTER TABLE businesses ADD COLUMN suspended_at timestamptz;
ALTER TABLE businesses ADD COLUMN reinstate_conditions jsonb NOT NULL DEFAULT '[]';
ALTER TABLE businesses ADD COLUMN probation_left smallint NOT NULL DEFAULT 0;
