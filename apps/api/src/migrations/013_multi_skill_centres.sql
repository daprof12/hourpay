-- Centres assess several trades, each with the professionals qualified in it; candidates can do several practicals in one visit.
ALTER TABLE centre_assessors ADD COLUMN IF NOT EXISTS categories text[] NOT NULL DEFAULT '{}';
-- Existing assessors keep covering every trade their centre assesses.
UPDATE centre_assessors ca SET categories = b.assessment_categories FROM businesses b WHERE b.id = ca.business_id AND ca.categories = '{}';
-- Who checked the candidate in (identity at the door) can differ from who assesses each trade.
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS checked_in_by uuid REFERENCES users(id);
