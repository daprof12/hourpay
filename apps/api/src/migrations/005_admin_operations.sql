-- Admin operations: account suspension, safety-event handling, dispute decisions, payout failures.

ALTER TABLE users ADD COLUMN suspended_at timestamptz;
ALTER TABLE users ADD COLUMN suspended_reason text;

ALTER TABLE safety_events ADD COLUMN handled_by uuid REFERENCES users(id);
ALTER TABLE safety_events ADD COLUMN handled_at timestamptz;
ALTER TABLE safety_events ADD COLUMN resolution text;
CREATE INDEX safety_events_open_idx ON safety_events (created_at) WHERE status <> 'resolved';

-- One row per staff decision on a disputed shift.
CREATE TABLE dispute_decisions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id         uuid NOT NULL UNIQUE REFERENCES shifts(id),
  outcome          text NOT NULL,                  -- pay_full | pay_partial | refund
  billable_minutes int NOT NULL,
  note             text NOT NULL,
  admin_id         uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE withdrawals ADD COLUMN failure_reason text;
ALTER TABLE withdrawals ADD COLUMN updated_at timestamptz;

ALTER TABLE jobs ADD COLUMN removed_reason text;

CREATE INDEX audit_log_at_idx ON audit_log (at DESC);
CREATE INDEX audit_log_target_idx ON audit_log (target);
