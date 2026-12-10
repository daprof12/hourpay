-- Social media engine: channels, the post queue (autopilot + library + custom) and ad campaigns. docs/19 §17.

CREATE TABLE social_channels (
  platform      text PRIMARY KEY,                       -- facebook | instagram | threads | linkedin | x | youtube | tiktok | telegram | google_business | whatsapp
  enabled       boolean NOT NULL DEFAULT false,
  auto_publish  boolean NOT NULL DEFAULT false,         -- false: every post waits for an admin to approve it
  daily_jobs    boolean NOT NULL DEFAULT true,          -- include in the daily jobs autopilot
  countdown     boolean NOT NULL DEFAULT true,          -- include in the launch countdown
  post_time     text NOT NULL DEFAULT '08:00',          -- Lagos time for autopilot posts
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO social_channels (platform, enabled, post_time) VALUES
  ('facebook', true, '08:00'), ('instagram', true, '08:30'), ('threads', true, '08:30'), ('linkedin', true, '09:00'),
  ('x', true, '08:00'), ('youtube', false, '18:00'), ('tiktok', true, '18:00'), ('telegram', false, '07:30'),
  ('google_business', true, '09:00'), ('whatsapp', true, '07:30');

CREATE TABLE social_posts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          text NOT NULL,                          -- daily_jobs | job | skill | countdown | library | custom
  platform      text NOT NULL REFERENCES social_channels(platform),
  status        text NOT NULL DEFAULT 'draft',          -- draft | scheduled | publishing | published | failed | skipped
  caption       text NOT NULL,
  link          text,
  card          jsonb,                                  -- {template, ...data}: rendered to an image on request
  media         text NOT NULL DEFAULT 'image',          -- image | video | text
  video         jsonb,                                  -- storyboard: frames, script, seconds
  batch         text,                                   -- e.g. daily:2026-12-07, countdown:2026-12-07 (one per platform)
  scheduled_at  timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz,
  external_id   text,
  external_url  text,
  error         text,
  attempts      int NOT NULL DEFAULT 0,
  created_by    uuid REFERENCES users(id),
  approved_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX social_posts_batch ON social_posts (batch, platform) WHERE batch IS NOT NULL;
CREATE INDEX social_posts_due ON social_posts (status, scheduled_at);

CREATE TABLE social_campaigns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  platform         text NOT NULL,                       -- meta | tiktok | google | youtube | linkedin | x | snapchat
  objective        text NOT NULL,                       -- awareness | workers | hirers | students | retarget
  status           text NOT NULL DEFAULT 'draft',       -- draft | active | paused | ended
  daily_budget_kobo bigint NOT NULL DEFAULT 0,
  starts_on        date,
  ends_on          date,
  audience         text,                                -- e.g. "Yaba + 10km, 18–35, interests: construction"
  post_id          uuid REFERENCES social_posts(id),    -- the creative
  spend_kobo       bigint NOT NULL DEFAULT 0,
  impressions      bigint NOT NULL DEFAULT 0,
  clicks           bigint NOT NULL DEFAULT 0,
  results          bigint NOT NULL DEFAULT 0,           -- verified workers or funded hirers, per objective
  notes            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
