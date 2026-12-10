-- The portfolio is built from verified work on Hourpay (paid shifts, earnings, ratings and reviews),
-- not from photos or links people upload. Manual portfolio items are removed.
DROP TABLE IF EXISTS portfolio_items;

-- Workers may hide their earnings on their public profile (shown by default).
ALTER TABLE users ADD COLUMN show_earnings boolean NOT NULL DEFAULT true;

-- One review per side per booking, only after at least one shift has been paid.
CREATE TABLE reviews (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engagement_id  uuid NOT NULL REFERENCES engagements(id),
  reviewer_id    uuid NOT NULL REFERENCES users(id),
  reviewee_id    uuid NOT NULL REFERENCES users(id),
  direction      text NOT NULL,                     -- hirer_to_worker | worker_to_hirer
  rating         smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment        text,
  hidden         boolean NOT NULL DEFAULT false,    -- staff can hide abusive or off-topic reviews (kept for audit)
  hidden_reason  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (engagement_id, reviewer_id)
);
CREATE INDEX reviews_reviewee_idx ON reviews (reviewee_id, direction) WHERE NOT hidden;
