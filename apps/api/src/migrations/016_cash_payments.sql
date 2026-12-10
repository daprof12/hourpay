-- Cash and bank-transfer payments (docs/02 §5b). The hirer pays the worker directly; Hourpay's commission is settled
-- through the app: the hirer's 10% prepaid at booking, or collected in cash by the worker who then owes it with their 5%.
ALTER TABLE jobs ADD COLUMN payment_method text NOT NULL DEFAULT 'wallet';   -- wallet | cash | transfer
ALTER TABLE jobs ADD COLUMN fee_mode text NOT NULL DEFAULT 'prepaid';        -- cash/transfer only: prepaid | in_cash

-- Both sides confirm a cash/transfer day: the hirer says they paid, the worker says they received it.
ALTER TABLE shifts ADD COLUMN hirer_paid_at timestamptz;
ALTER TABLE shifts ADD COLUMN worker_received_at timestamptz;
ALTER TABLE shifts ADD COLUMN pay_problem_at timestamptz;                    -- worker said "I wasn't paid"
ALTER TABLE shifts ADD COLUMN pay_problem_note text;
ALTER TABLE shifts ADD COLUMN pay_problem_upheld boolean;                    -- support's finding: true = the hirer didn't pay

-- Workers opt in to cash/transfer jobs. debt_since: when their commission debt started (cleared when it's paid off).
ALTER TABLE users ADD COLUMN accepts_cash boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN debt_since timestamptz;
