-- Safety team decisions on chat reports, WhatsApp job alerts (opt-in), and masked phone calls after booking.

ALTER TABLE chat_reports ADD COLUMN outcome text;          -- no_action | warned | suspended
ALTER TABLE chat_reports ADD COLUMN resolution text;       -- what the reviewer found and did
ALTER TABLE chat_reports ADD COLUMN handled_by uuid REFERENCES users(id);
ALTER TABLE chat_reports ADD COLUMN handled_at timestamptz;
CREATE INDEX chat_reports_reported ON chat_reports (reported_id);

-- WhatsApp job alerts need the person's explicit opt-in (Meta policy, NDPA consent log).
ALTER TABLE notification_prefs ADD COLUMN whatsapp boolean NOT NULL DEFAULT false;
ALTER TABLE notification_prefs ADD COLUMN whatsapp_opted_in_at timestamptz;

-- A call between a booked worker and hirer through a voice provider: Hourpay rings the caller, then connects the
-- other person. Neither sees the other's number. Kept for disputes and safety reviews.
CREATE TABLE call_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engagement_id  uuid NOT NULL REFERENCES engagements(id),
  caller_id      uuid NOT NULL REFERENCES users(id),
  callee_id      uuid NOT NULL REFERENCES users(id),
  status         text NOT NULL DEFAULT 'ringing',   -- ringing | connected | ended | failed | logged (dev: no provider)
  provider_ref   text,                              -- the provider's session id
  duration_sec   integer,
  created_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz
);
CREATE INDEX call_sessions_engagement ON call_sessions (engagement_id, created_at DESC);
CREATE UNIQUE INDEX call_sessions_provider_ref ON call_sessions (provider_ref) WHERE provider_ref IS NOT NULL;
