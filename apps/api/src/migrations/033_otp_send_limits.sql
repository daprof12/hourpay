-- OTP sends per caller IP, so one machine can't request codes for thousands of numbers (SMS pumping).
-- Checked in /v1/auth/otp/request; rows older than 2 days are pruned by the upkeep sweep.
CREATE TABLE IF NOT EXISTS otp_sends (
  id       bigserial PRIMARY KEY,
  ip       text NOT NULL,
  sent_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_sends_ip_idx ON otp_sends (ip, sent_at);
CREATE INDEX IF NOT EXISTS otp_sends_at_idx ON otp_sends (sent_at);
