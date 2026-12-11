-- Social kit library (sample posts + AI-generated ones) and the CRM: contacts, organisations, pipeline deals,
-- activities and tasks, templates, campaigns, sequences, automations, consent and suppression. See docs/21-crm.md.

-- ---------------------------------------------------------------------------------------------------------------
-- Social kit library: every sample post from the Hourpay social kit, plus variants Claude writes (approved by staff).
CREATE TABLE social_library (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL UNIQUE,
  title         text NOT NULL,
  audience      text NOT NULL,                -- workers | hirers | students | parents | business | government | partners | everyone
  language      text NOT NULL DEFAULT 'en',   -- en | pcm (Nigerian Pidgin)
  pillar        text NOT NULL,                -- kit component: AdPost, MythFact, QuoteCard, PidginPosts, PartnerPosts, ...
  caption_short text NOT NULL,                -- X / Threads
  caption_long  text NOT NULL,                -- Facebook, LinkedIn, Instagram...
  card          jsonb NOT NULL,               -- {template, headline, sub} or {template:'stat', value, label, source}
  source        text NOT NULL DEFAULT 'kit',  -- kit | ai | template | admin
  status        text NOT NULL DEFAULT 'active', -- active | pending (needs approval) | archived
  flags         text[] NOT NULL DEFAULT '{}', -- brand-guard warnings shown to the approver
  uses          int NOT NULL DEFAULT 0,
  created_by    uuid REFERENCES users(id),
  approved_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX social_library_list ON social_library (status, audience);

-- ---------------------------------------------------------------------------------------------------------------
-- CRM
CREATE TABLE crm_orgs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  type        text NOT NULL DEFAULT 'company', -- company | government | ngo | university | training | community | media | other
  industry    text,
  size        text,                            -- 1-10 | 11-50 | 51-200 | 201-1000 | 1000+
  state       text,
  city        text,
  website     text,
  owner_id    uuid REFERENCES users(id),
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crm_orgs_name ON crm_orgs (lower(name));

CREATE TABLE crm_contacts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid REFERENCES crm_orgs(id),
  user_id          uuid REFERENCES users(id),   -- linked Hourpay account, when they joined
  name             text NOT NULL,
  title            text,                        -- job title: used for lead scoring
  email            text,
  phone            text,                        -- E.164
  audience         text NOT NULL DEFAULT 'employer', -- employer | government | ngo | university | training | community | campus | media | worker | hirer
  lifecycle        text NOT NULL DEFAULT 'lead', -- lead | contacted | qualified | customer | partner | lost
  source           text NOT NULL DEFAULT 'manual', -- web_form | import | manual | app | referral | event | social
  source_detail    text,                        -- utm campaign, event name, referrer
  score            int NOT NULL DEFAULT 0,
  owner_id         uuid REFERENCES users(id),
  state            text,
  city             text,
  tags             text[] NOT NULL DEFAULT '{}',
  -- Consent (NDPA 2023): per channel, with where it came from. Marketing goes only to channels with consent.
  consent_email    boolean NOT NULL DEFAULT false,
  consent_sms      boolean NOT NULL DEFAULT false,
  consent_whatsapp boolean NOT NULL DEFAULT false,
  consent_calls    boolean NOT NULL DEFAULT false,
  consent_basis    text,                        -- form | business_contact | verbal | import (legitimate interest for B2B email only)
  consent_at       timestamptz,
  do_not_contact   boolean NOT NULL DEFAULT false,
  first_contacted_at timestamptz,
  last_contacted_at  timestamptz,
  last_activity_at   timestamptz,
  replied_at         timestamptz,
  notes            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crm_contacts_email ON crm_contacts (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX crm_contacts_phone ON crm_contacts (phone) WHERE phone IS NOT NULL;
CREATE INDEX crm_contacts_owner ON crm_contacts (owner_id, lifecycle);

-- Pipelines and their stages (ordered; probability drives the weighted forecast).
CREATE TABLE crm_stages (
  pipeline    text NOT NULL,                  -- employers | partnerships
  key         text NOT NULL,
  name        text NOT NULL,
  position    int NOT NULL,
  probability int NOT NULL,                   -- % chance of winning from this stage
  outcome     text,                           -- won | lost | NULL (open)
  rot_days    int NOT NULL DEFAULT 14,        -- a deal idle this long in this stage is flagged
  PRIMARY KEY (pipeline, key)
);
INSERT INTO crm_stages (pipeline, key, name, position, probability, outcome, rot_days) VALUES
  ('employers', 'new', 'New', 1, 5, NULL, 3),
  ('employers', 'contacted', 'Contacted', 2, 10, NULL, 7),
  ('employers', 'meeting', 'Meeting booked', 3, 30, NULL, 7),
  ('employers', 'pilot', 'Pilot shift posted', 4, 60, NULL, 14),
  ('employers', 'won', 'Hiring regularly', 5, 100, 'won', 365),
  ('employers', 'lost', 'Lost', 6, 0, 'lost', 365),
  ('partnerships', 'new', 'New', 1, 5, NULL, 5),
  ('partnerships', 'contacted', 'Contacted', 2, 10, NULL, 10),
  ('partnerships', 'meeting', 'Meeting held', 3, 25, NULL, 14),
  ('partnerships', 'proposal', 'Proposal sent', 4, 45, NULL, 21),
  ('partnerships', 'mou', 'MoU / agreement', 5, 75, NULL, 30),
  ('partnerships', 'won', 'Partner live', 6, 100, 'won', 365),
  ('partnerships', 'lost', 'Lost', 7, 0, 'lost', 365);

CREATE TABLE crm_deals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pipeline         text NOT NULL,
  stage            text NOT NULL,
  title            text NOT NULL,
  org_id           uuid REFERENCES crm_orgs(id),
  contact_id       uuid REFERENCES crm_contacts(id),
  value_kobo       bigint NOT NULL DEFAULT 0,  -- expected monthly shift spend (employers) or programme value (partners)
  expected_close   date,
  owner_id         uuid REFERENCES users(id),
  lost_reason      text,
  stage_changed_at timestamptz NOT NULL DEFAULT now(),
  closed_at        timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (pipeline, stage) REFERENCES crm_stages (pipeline, key)
);
CREATE INDEX crm_deals_board ON crm_deals (pipeline, stage);

-- Everything that happened with a contact, plus tasks (calls to make, follow-ups): one timeline.
CREATE TABLE crm_activities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id  uuid REFERENCES crm_contacts(id),
  deal_id     uuid REFERENCES crm_deals(id),
  kind        text NOT NULL,                  -- note | call | email | sms | whatsapp | meeting | task | stage | system | form
  direction   text,                           -- out | in
  subject     text,
  body        text,
  outcome     text,                           -- calls: connected | no_answer | voicemail | busy | wrong_number | callback | not_interested
  status      text NOT NULL DEFAULT 'done',   -- open | done | cancelled (tasks)
  due_at      timestamptz,
  done_at     timestamptz,
  owner_id    uuid REFERENCES users(id),
  template_id uuid,
  message_id  uuid,
  automated   boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_activities_contact ON crm_activities (contact_id, created_at DESC);
CREATE INDEX crm_activities_open ON crm_activities (status, due_at) WHERE status = 'open';

-- Message templates (from the social kit's outreach copy, AI drafts, or written by staff). {{merge}} fields.
CREATE TABLE crm_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text UNIQUE,
  channel     text NOT NULL,                  -- email | sms | whatsapp | call | linkedin | letter
  audience    text NOT NULL,
  name        text NOT NULL,
  subject     text,
  body        text NOT NULL,
  source      text NOT NULL DEFAULT 'kit',    -- kit | ai | admin
  status      text NOT NULL DEFAULT 'active', -- active | pending | archived
  flags       text[] NOT NULL DEFAULT '{}',
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Every message the CRM sends (campaigns, sequences, automations, one-offs): delivery and engagement tracking.
CREATE TABLE crm_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token         text NOT NULL UNIQUE,         -- tracking + unsubscribe token
  contact_id    uuid REFERENCES crm_contacts(id),
  user_id       uuid REFERENCES users(id),    -- app-user campaigns
  campaign_id   uuid,
  enrollment_id uuid,
  workflow_id   uuid,
  template_id   uuid,
  channel       text NOT NULL,
  to_addr       text NOT NULL,
  subject       text,
  body          text NOT NULL,
  links         text[] NOT NULL DEFAULT '{}', -- original URLs; clicks go through /t/c/:token/:i
  status        text NOT NULL DEFAULT 'queued', -- queued | sent | logged | failed | skipped
  skip_reason   text,
  sent_at       timestamptz,
  opened_at     timestamptz,
  clicked_at    timestamptz,
  replied_at    timestamptz,
  unsubscribed_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_messages_contact ON crm_messages (contact_id, created_at DESC);
CREATE INDEX crm_messages_campaign ON crm_messages (campaign_id);

-- One-off broadcasts to a segment (CRM contacts by filter, or app users by lifecycle segment).
CREATE TABLE crm_campaigns (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  channel       text NOT NULL,                -- email | sms | whatsapp
  template_id   uuid NOT NULL REFERENCES crm_templates(id),
  target        jsonb NOT NULL,               -- {kind:'contacts', audience?, lifecycle?, state?, tag?, minScore?} | {kind:'app', segment}
  variables     jsonb NOT NULL DEFAULT '{}',  -- values for non-contact merge fields, e.g. {{day}}
  status        text NOT NULL DEFAULT 'draft', -- draft | scheduled | sending | sent | paused | cancelled
  scheduled_at  timestamptz,
  started_at    timestamptz,
  finished_at   timestamptz,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Cadences: steps across email, SMS, WhatsApp and calls, spaced in days; stop when the contact replies.
CREATE TABLE crm_sequences (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text UNIQUE,
  name          text NOT NULL,
  audience      text,
  steps         jsonb NOT NULL,               -- [{channel, templateKey|templateId, delayDays, note?}]  channel 'call' or 'task' creates a task
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE crm_enrollments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id uuid NOT NULL REFERENCES crm_sequences(id),
  contact_id  uuid NOT NULL REFERENCES crm_contacts(id),
  step        int NOT NULL DEFAULT 0,         -- next step to run
  next_at     timestamptz NOT NULL DEFAULT now(),
  status      text NOT NULL DEFAULT 'active', -- active | completed | stopped
  stop_reason text,                           -- replied | unsubscribed | manual | won | lost
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crm_enrollments_once ON crm_enrollments (sequence_id, contact_id) WHERE status = 'active';
CREATE INDEX crm_enrollments_due ON crm_enrollments (status, next_at);

-- Workflow rules: when <trigger> and <conditions>, do <actions>.
CREATE TABLE crm_workflows (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text UNIQUE,
  name        text NOT NULL,
  trigger     text NOT NULL,                  -- contact_created | form_submitted | stage_changed | no_reply | lead_uncontacted | score_reached | deal_rotting
  conditions  jsonb NOT NULL DEFAULT '{}',    -- {audience?, source?, pipeline?, stage?, days?, score?}
  actions     jsonb NOT NULL,                 -- [{type: send|task|assign|enroll|lifecycle|tag|notify_owner, ...}]
  active      boolean NOT NULL DEFAULT true,
  runs        int NOT NULL DEFAULT 0,
  last_run_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE crm_workflow_runs (
  workflow_id uuid NOT NULL REFERENCES crm_workflows(id),
  record_key  text NOT NULL,                  -- e.g. contact id, or deal id + stage: each rule fires once per record
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workflow_id, record_key)
);

-- Anyone who said no on a channel (STOP, unsubscribe link, "no thanks", bounce, DND). Checked before every send.
CREATE TABLE crm_suppressions (
  channel     text NOT NULL,                  -- email | sms | whatsapp | calls | all
  address     text NOT NULL,                  -- lower-case email or E.164 phone
  reason      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, address)
);

-- Sender details used in {{sender*}} merge fields and the email footer.
CREATE TABLE crm_settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);
INSERT INTO crm_settings (key, value) VALUES
  ('senderName', 'The Hourpay team'), ('senderPosition', 'Partnerships'), ('senderPhone', '0813 377 4698'),
  ('senderEmail', 'partners@hourpay.ng'), ('website', 'https://hourpay.ng'), ('postalAddress', 'Hourpay, Lagos, Nigeria');

-- Public partner enquiries are rate-limited per IP.
CREATE TABLE crm_form_hits (
  ip          text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_form_hits_ip ON crm_form_hits (ip, at);
