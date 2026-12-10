-- Fixed-price jobs: the hirer offers one price for the whole job instead of an hourly rate.
-- rate_kobo then holds that price (per worker); each day's shift pays an equal share once approved, whatever the hours.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pay_type text NOT NULL DEFAULT 'hourly' CHECK (pay_type IN ('hourly', 'fixed'));
ALTER TABLE engagements ADD COLUMN IF NOT EXISTS pay_type text NOT NULL DEFAULT 'hourly' CHECK (pay_type IN ('hourly', 'fixed'));
