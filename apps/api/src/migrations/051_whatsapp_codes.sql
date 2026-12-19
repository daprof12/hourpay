-- Sign-in and PIN codes sent on WhatsApp, so a "not delivered" report from Meta can be answered with an SMS.
-- Holds the code's hash, never the code. Rows are pruned by the upkeep sweep.
CREATE TABLE code_messages (
  wa_message_id TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('login','pin')),
  phone         TEXT NOT NULL,
  user_id       UUID REFERENCES users(id) ON DELETE CASCADE,
  code_hash     TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX code_messages_created ON code_messages (created_at);
