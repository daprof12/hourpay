-- Settings staff change in Admin → Settings without a deploy. A row overrides the server's built-in value (config.ts);
-- no row = the built-in value. Loaded at start-up and refreshed by the 30 s sweep, so every API instance picks a change up.
CREATE TABLE IF NOT EXISTS platform_settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Fees are fixed on each job when it's posted, so a fee change applies to new jobs only: escrow already funded at the
-- old rate still covers every shift, and old receipts keep their numbers. Existing jobs get the rates they were posted at.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS employer_fee_bps int NOT NULL DEFAULT 1000;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS worker_fee_bps int NOT NULL DEFAULT 500;
