-- WhatsApp is the main channel outside the app; SMS is the backup (and still carries login/PIN codes).

-- On by default: people agree on the sign-in screen and can turn it off in alert settings.
ALTER TABLE notification_prefs ALTER COLUMN whatsapp SET DEFAULT true;

-- Set when Meta reports the number isn't on WhatsApp; SMS is used instead for a while.
ALTER TABLE users ADD COLUMN whatsapp_unreachable_at timestamptz;

-- WhatsApp messages we sent, so a "failed" delivery report from Meta can fall back to SMS.
CREATE TABLE outbound_messages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid REFERENCES users(id),
  phone            text NOT NULL,
  wa_message_id    text NOT NULL UNIQUE,
  fallback_body    text NOT NULL,
  status           text NOT NULL DEFAULT 'sent',   -- sent | delivered | read | failed
  created_at       timestamptz NOT NULL DEFAULT now(),
  fallback_sent_at timestamptz
);
CREATE INDEX outbound_messages_created ON outbound_messages (created_at);
