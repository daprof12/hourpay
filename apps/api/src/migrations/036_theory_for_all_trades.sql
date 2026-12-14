-- Every trade gets a theory stage written by Claude for each candidate, before the practical at a centre. Trades that
-- were practical-only (tiler, painter, carpenter, cleaner, …) become online + practical, at the same fee.
-- On a server without AI and without a question bank for the trade, it still falls back to practical only
-- (effectiveMode in modules/assessments.ts). Staff can still set a trade back to practical-only in Admin → Skills.
UPDATE categories SET assessment_mode = 'both' WHERE assessment_mode = 'physical' AND slug <> 'custom';
ALTER TABLE categories ALTER COLUMN assessment_mode SET DEFAULT 'both';
