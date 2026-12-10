-- Moving a day to another time instead of cancelling it. One side asks, the other accepts or declines;
-- the day only moves once both have agreed. Until then the original time stands.
CREATE TABLE shift_reschedules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id     uuid NOT NULL REFERENCES shifts(id),
  proposed_by  text NOT NULL,              -- worker | hirer
  proposer_id  uuid NOT NULL REFERENCES users(id),
  old_start    timestamptz NOT NULL,
  new_start    timestamptz NOT NULL,
  reason       text NOT NULL,
  status       text NOT NULL DEFAULT 'pending', -- pending | accepted | declined | withdrawn | expired | closed
  decline_note text,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz
);
CREATE UNIQUE INDEX shift_reschedules_one_pending ON shift_reschedules (shift_id) WHERE status = 'pending';
CREATE INDEX shift_reschedules_shift_idx ON shift_reschedules (shift_id, created_at DESC);
ALTER TABLE shifts ADD COLUMN reschedules int NOT NULL DEFAULT 0;
