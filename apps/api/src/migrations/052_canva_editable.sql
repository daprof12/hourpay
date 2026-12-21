-- What a Canva design was made from (a hash of the design and how it was sent): "Edit in Canva" opens the same Canva
-- design again only while the Hourpay design hasn't changed. Rows without it are the older one-picture designs.
ALTER TABLE canva_designs ADD COLUMN IF NOT EXISTS source text;
