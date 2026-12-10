-- Custom job requests: a hirer can ask for a trade that isn't in the skills list yet
-- (e.g. "Sewing machine repair engineer, ₦25,000/h"). The job sits in a hidden 'custom' category with the
-- hirer's own wording in custom_skill. Staff can later map those requests to a real skill.

INSERT INTO categories (slug, name, group_name, high_safety, rate_floor_kobo, active)
VALUES ('custom', 'Custom request', 'Other', false, 40000, false)   -- inactive: never offered in skill pickers
ON CONFLICT (slug) DO NOTHING;

ALTER TABLE jobs ADD COLUMN custom_skill text;                     -- the hirer's words; kept after mapping for history
ALTER TABLE jobs ADD CONSTRAINT jobs_custom_skill_chk CHECK (category <> 'custom' OR custom_skill IS NOT NULL);
CREATE INDEX jobs_custom_skill_idx ON jobs (lower(custom_skill)) WHERE category = 'custom';
