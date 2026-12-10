-- Vetted-skill certificates: one per worker per trade, with a number anyone can check at /v/<number>.
-- Renewing keeps the number (links already shared keep working); revoking (audit void, staff) shows "Revoked".
CREATE TABLE certificates (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number           text NOT NULL UNIQUE,              -- e.g. HP-ELE-7K3Q9
  user_id          uuid NOT NULL REFERENCES users(id),
  category         text NOT NULL REFERENCES categories(slug),
  first_issued_at  timestamptz NOT NULL DEFAULT now(),
  issued_at        timestamptz NOT NULL DEFAULT now(), -- latest pass or renewal
  valid_until      timestamptz NOT NULL,
  method           text NOT NULL,                     -- online | practical | online_practical | staff
  assessment_id    uuid REFERENCES assessments(id),
  centre_id        uuid REFERENCES businesses(id),
  revoked_at       timestamptz,
  show_score       boolean NOT NULL DEFAULT false,    -- scores stay off unless the worker turns them on
  UNIQUE (user_id, category)
);

-- Certificates for badges given before this table existed.
INSERT INTO certificates (number, user_id, category, first_issued_at, issued_at, valid_until, method, assessment_id, centre_id)
SELECT 'HP-' || upper(substr(regexp_replace(s.category, '[^a-z]', '', 'g') || 'xxx', 1, 3)) || '-' || upper(substr(md5(random()::text || s.user_id::text || s.category), 1, 5)),
       s.user_id, s.category, COALESCE(s.vetted_at, now()), COALESCE(s.vetted_at, now()), s.vetted_until,
       CASE WHEN a.id IS NULL THEN 'staff' WHEN a.center_id IS NULL THEN 'online' WHEN a.online_score IS NOT NULL THEN 'online_practical' ELSE 'practical' END,
       a.id, a.center_id
  FROM worker_skills s LEFT JOIN assessments a ON a.id = s.vetted_assessment_id
 WHERE s.vetted_until IS NOT NULL;
