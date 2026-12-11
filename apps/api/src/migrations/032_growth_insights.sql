-- Growth insights (Admin → Social → Insights): what posts, ads and CRM campaigns achieve, and where sign-ups and
-- CRM contacts come from. Claude reads only aggregates from these (no names, phones or emails).

-- Results read from each platform for our published posts (latest reading).
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS metrics jsonb;            -- {impressions, reach, views, likes, comments, shares, saves, clicks}
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS metrics_at timestamptz;
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS metrics_error text;

-- Short tracked links (/s/:code) in posts and ads: every click is counted, then sent on to the site with UTM tags.
CREATE TABLE IF NOT EXISTS track_links (
  code         text PRIMARY KEY,
  kind         text NOT NULL,                  -- post | ad
  post_id      uuid REFERENCES social_posts(id) ON DELETE CASCADE,
  campaign_id  uuid REFERENCES social_campaigns(id) ON DELETE CASCADE,
  target       text NOT NULL,                  -- the site URL with utm_source / utm_medium / utm_campaign / utm_content
  clicks       int NOT NULL DEFAULT 0,
  first_click_at timestamptz,
  last_click_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS track_links_post ON track_links (post_id);
CREATE INDEX IF NOT EXISTS track_links_campaign ON track_links (campaign_id);
CREATE TABLE IF NOT EXISTS track_clicks (
  code  text NOT NULL REFERENCES track_links(code) ON DELETE CASCADE,
  at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS track_clicks_code ON track_clicks (code, at);

-- Followers per platform per day.
CREATE TABLE IF NOT EXISTS social_account_stats (
  platform   text NOT NULL,
  day        date NOT NULL,
  followers  int,
  PRIMARY KEY (platform, day)
);

-- Where a person came from when they first arrived (utm tags, first touch).
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition jsonb;           -- {source, medium, campaign, content, at}
ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS acquisition jsonb;

-- Competitors: public numbers only (official APIs, or noted by staff), and staff observations.
CREATE TABLE IF NOT EXISTS social_competitors (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  platform    text NOT NULL,                   -- instagram | youtube | x | facebook | tiktok | linkedin | other
  handle      text,
  url         text,
  notes       text,                            -- what staff noticed: offers, tone, posting habits
  stats       jsonb,                           -- {followers, posts, postsPerWeek, avgLikes, avgComments, engagementRate, recent[]}
  stats_at    timestamptz,
  stats_source text,                           -- api | manual
  stats_error text,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Reports: Claude's (or the built-in rules') reading of a period, and the actions it proposes. Nothing is done until approved.
CREATE TABLE IF NOT EXISTS growth_insights (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_days int NOT NULL,
  source      text NOT NULL,                   -- ai | rules
  focus       text,
  summary     text NOT NULL,
  report      jsonb NOT NULL,                  -- {highlights[], findings[]}
  digest      jsonb NOT NULL,                  -- the numbers it was given
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS growth_actions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  insight_id  uuid NOT NULL REFERENCES growth_insights(id) ON DELETE CASCADE,
  type        text NOT NULL,
  title       text NOT NULL,
  why         text NOT NULL,
  impact      text,
  params      jsonb NOT NULL DEFAULT '{}',
  status      text NOT NULL DEFAULT 'pending', -- pending | applied | dismissed | failed
  result      text,
  decided_by  uuid REFERENCES users(id),
  decided_at  timestamptz
);
CREATE INDEX IF NOT EXISTS growth_actions_insight ON growth_actions (insight_id);
