-- Money in more than one currency. The *_kobo columns hold the smallest unit of the owner's currency: kobo in Nigeria,
-- pesewas in Ghana. People only deal inside their own country, so no amount is ever exchanged; the ledger refuses an
-- entry whose accounts are in different currencies (modules/ledger.ts).
ALTER TABLE ledger_accounts ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'NGN';
CREATE INDEX IF NOT EXISTS ledger_accounts_currency_idx ON ledger_accounts (currency, owner_type, kind);

-- Which country's provider account took the money in or sends it out. (users.country can't change once money moves.)
ALTER TABLE deposits ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT 'NG';
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT 'NG';
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS method text NOT NULL DEFAULT 'bank';       -- bank | mobile_money
ALTER TABLE payout_accounts ADD COLUMN IF NOT EXISTS method text NOT NULL DEFAULT 'bank';

-- The nin_* columns on users hold whichever national ID the person's country uses (NIN, or a Ghana Card number).
ALTER TABLE users ADD COLUMN IF NOT EXISTS id_kind text;                                    -- nin | ghana_card
UPDATE users SET id_kind='nin' WHERE nin_verified AND id_kind IS NULL;
