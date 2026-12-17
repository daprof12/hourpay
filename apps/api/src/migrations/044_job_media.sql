-- Photos, videos and PDFs on jobs (what needs doing), gigs (examples of the work) and work days (before, after, issue).
-- The files live in MEDIA_DIR; these rows say whose they are and where they belong. Removing a file only marks it.
CREATE TABLE attachments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid NOT NULL REFERENCES users(id),
  target     text NOT NULL CHECK (target IN ('job', 'gig', 'shift')),
  target_id  uuid NOT NULL,
  stage      text NOT NULL CHECK (stage IN ('brief', 'before', 'after', 'issue')),
  kind       text NOT NULL CHECK (kind IN ('photo', 'video', 'file')),
  name       text,
  caption    text,
  bytes      integer NOT NULL DEFAULT 0,
  width      integer,
  height     integer,
  seconds    numeric,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attachments_target_idx ON attachments (target, target_id, created_at);

-- The hirer asks for proof: the worker adds at least one after photo or video before clocking out.
ALTER TABLE jobs ADD COLUMN proof_required boolean NOT NULL DEFAULT false;
