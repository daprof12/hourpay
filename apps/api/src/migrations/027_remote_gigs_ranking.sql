-- Online (remote) work, gig listings workers sell, partner training placements.

-- Skills that can be done online. Home, family, driving and security work never can.
ALTER TABLE categories ADD COLUMN remote_ok boolean NOT NULL DEFAULT false;
INSERT INTO categories (slug, name, group_name, high_safety) VALUES
 ('copywriter','Copywriter / content writer','Sales & marketing',false),
 ('virtual-assistant','Virtual assistant','Office & admin',false),
 ('data-entry','Data entry clerk','Office & admin',false),
 ('customer-support','Customer support agent','Office & admin',false),
 ('translator','Translator','Creative & media',false),
 ('online-tutor','Online tutor','Education',false)
ON CONFLICT (slug) DO NOTHING;
UPDATE categories SET remote_ok = true WHERE slug IN (
  'social-media','video-editor','software-engineer','data-analyst','ui-designer','graphic-designer','cyber-security',
  'accountant','secretary','subject-teacher','islamic-teacher',
  'copywriter','virtual-assistant','data-entry','customer-support','translator','online-tutor');
UPDATE categories SET assessment_mode = 'online', assessment_fee_kobo = 200000
 WHERE slug IN ('copywriter','virtual-assistant','data-entry','customer-support','translator','online-tutor');

-- Where the work happens. Remote jobs keep the hirer's city as lat/lng (for reports only), show "Remote" as the area,
-- have no address, and skip the geofence, door handshake and safety contacts.
ALTER TABLE jobs ADD COLUMN work_mode text NOT NULL DEFAULT 'onsite' CHECK (work_mode IN ('onsite','remote'));
ALTER TABLE jobs ADD COLUMN gig_id uuid;                         -- bought from a worker's gig listing
CREATE INDEX jobs_live_mode ON jobs (work_mode) WHERE status = 'live';

-- Remote shifts: what the worker did, and links to the work, sent when they clock out. Only the hirer sees it.
ALTER TABLE shifts ADD COLUMN work_log text;
ALTER TABLE shifts ADD COLUMN work_links text[];

-- Gig listings: a worker's ready-made offer ("I'll design your logo: ₦25,000, 3 days"), like a shop shelf.
-- Buying one sends the worker a funded direct-hire job at that price.
CREATE TABLE gig_listings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id      uuid NOT NULL REFERENCES users(id),
  category       text NOT NULL REFERENCES categories(slug),
  title          text NOT NULL,
  description    text NOT NULL,
  work_mode      text NOT NULL CHECK (work_mode IN ('onsite','remote')),
  pay_type       text NOT NULL CHECK (pay_type IN ('fixed','hourly')),
  price_kobo     bigint NOT NULL,          -- fixed: the whole gig; hourly: per hour
  hours          numeric(4,1) NOT NULL,    -- fixed: the hours it takes (for the wage floor); hourly: a session's length
  delivery_days  smallint NOT NULL,        -- fixed: days to deliver; hourly: number of sessions
  active         boolean NOT NULL DEFAULT true,
  admin_hidden   boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gig_listings_browse ON gig_listings (category, work_mode) WHERE active AND NOT admin_hidden;
CREATE INDEX gig_listings_worker ON gig_listings (worker_id);
ALTER TABLE jobs ADD CONSTRAINT jobs_gig_fk FOREIGN KEY (gig_id) REFERENCES gig_listings(id);

-- Partner training: a company that trains people can pledge paid shifts to its graduates, and its own jobs reach
-- them first. placement_hours = paid hours pledged per graduate (0 = no pledge).
ALTER TABLE training_programs ADD COLUMN placement_hours integer NOT NULL DEFAULT 0;
