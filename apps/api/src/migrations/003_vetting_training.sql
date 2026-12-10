-- Skill vetting (paid assessments → "Vetted" badge), verified businesses, assessment centres and training.

-- New trades people asked to learn/hire for.
INSERT INTO categories (slug, name, group_name, high_safety) VALUES
 ('cyber-security','Cyber security analyst','Tech',false),
 ('graphic-designer','Graphic designer','Creative & media',false)
ON CONFLICT (slug) DO NOTHING;
UPDATE categories SET name = 'Farm hand / farming' WHERE slug = 'farm-hand';

-- How each trade is assessed. online = theory test in the app; physical = practical at an approved centre;
-- both = online theory first, then the practical. Fees are what the candidate pays per attempt.
ALTER TABLE categories ADD COLUMN assessment_mode text NOT NULL DEFAULT 'physical';
ALTER TABLE categories ADD COLUMN assessment_fee_kobo bigint NOT NULL DEFAULT 500000;  -- ₦5,000
ALTER TABLE categories ADD COLUMN pass_mark smallint NOT NULL DEFAULT 70;              -- percent

UPDATE categories SET assessment_mode = 'online', assessment_fee_kobo = 200000
 WHERE slug IN ('software-engineer','data-analyst','ui-designer','cyber-security','graphic-designer','social-media',
                'accountant','video-editor','subject-teacher','islamic-teacher','secretary','cashier');
UPDATE categories SET assessment_mode = 'both', assessment_fee_kobo = 600000
 WHERE slug IN ('electrician','plumber','solar-installer','mechanic','driver','caregiver','nanny','security-guard',
                'chef','fashion-designer','barber','hairstylist','home-tutor');
-- everything else stays physical-only at ₦5,000 (tiler, painter, carpenter, farm-hand, cobbler, cleaner, …)

ALTER TABLE worker_skills ADD COLUMN vetted_at timestamptz;
ALTER TABLE worker_skills ADD COLUMN vetted_until timestamptz;
ALTER TABLE worker_skills ADD COLUMN vetted_assessment_id uuid;

ALTER TABLE jobs ADD COLUMN vetted_only boolean NOT NULL DEFAULT false;

-- Businesses: employers, training providers and/or assessment centres. Verified by Hourpay (KYB) before they can sell.
CREATE TABLE businesses (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id              uuid NOT NULL REFERENCES users(id),
  name                  text NOT NULL,
  cac_number            text NOT NULL,                     -- RC or BN number from the CAC register
  state                 text NOT NULL,
  city                  text NOT NULL,
  address               text NOT NULL,
  about                 text,
  offers_training       boolean NOT NULL DEFAULT false,
  offers_assessment     boolean NOT NULL DEFAULT false,
  assessment_categories text[] NOT NULL DEFAULT '{}',
  status                text NOT NULL DEFAULT 'pending',   -- pending | approved | rejected | suspended
  review_note           text,
  reviewed_by           uuid REFERENCES users(id),
  reviewed_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX businesses_cac_idx ON businesses (upper(cac_number));

CREATE TABLE training_programs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id),
  category       text NOT NULL REFERENCES categories(slug),
  title          text NOT NULL,
  description    text NOT NULL,
  mode           text NOT NULL,             -- in_person | online | hybrid
  duration_weeks smallint NOT NULL,
  price_kobo     bigint NOT NULL CHECK (price_kobo >= 0),
  seats          smallint,                  -- null = unlimited
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE training_enrollments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  program_id    uuid NOT NULL REFERENCES training_programs(id),
  learner_id    uuid NOT NULL REFERENCES users(id),
  price_kobo    bigint NOT NULL,
  status        text NOT NULL DEFAULT 'enrolled', -- enrolled | completed | cancelled
  created_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  UNIQUE (program_id, learner_id)
);

CREATE TABLE assessment_questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category      text NOT NULL REFERENCES categories(slug),
  question      text NOT NULL,
  options       jsonb NOT NULL,      -- array of strings
  answer_index  smallint NOT NULL,
  active        boolean NOT NULL DEFAULT true
);

-- One paid attempt to get vetted in one trade.
CREATE TABLE assessments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES users(id),
  category         text NOT NULL REFERENCES categories(slug),
  mode             text NOT NULL,                 -- online | physical | both (as it applies to this attempt)
  fee_kobo         bigint NOT NULL,
  status           text NOT NULL DEFAULT 'paid',
  -- paid → online_in_progress → (online_failed | online_passed) → booked → checked_in → (passed | failed)
  -- online-only: online_passed is final ⇒ status 'passed'. cancelled = refunded before any stage started.
  online_question_ids uuid[],
  online_started_at   timestamptz,
  online_score        smallint,
  center_id        uuid REFERENCES businesses(id),
  slot_at          timestamptz,
  checkin_code     text,
  checkin_expires_at timestamptz,
  checked_in_at    timestamptz,
  candidate_check_id uuid,                        -- face check that proved the candidate is the account holder
  assessor_id      uuid REFERENCES users(id),
  practical_score  smallint,
  assessor_notes   text,
  decided_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assessments_user_idx ON assessments (user_id, category, created_at DESC);

-- Starter question banks (more are added by partner experts through the admin API).
INSERT INTO assessment_questions (category, question, options, answer_index) VALUES
 ('electrician','What does an RCD (residual current device) protect against?','["Overloading a circuit","Electric shock from earth leakage","Voltage spikes from lightning","Low voltage"]',1),
 ('electrician','In Nigerian domestic wiring, what is the standard single-phase supply voltage?','["110 V","230 V","415 V","12 V"]',1),
 ('electrician','Before working on a circuit, what must you do first?','["Wear gloves only","Isolate the supply and prove it dead with a tester","Switch off the socket","Tell the client"]',1),
 ('electrician','Which cable size is typically used for a 13 A socket ring circuit?','["1.0 mm²","2.5 mm²","10 mm²","0.5 mm²"]',1),
 ('electrician','What colour is the protective earth conductor?','["Red","Black","Green and yellow","Blue"]',2),
 ('electrician','A circuit breaker keeps tripping when a kettle is switched on. The most likely cause is:','["Overload or a fault in the appliance","The bulb is weak","The meter is prepaid","Too much earthing"]',0),

 ('plumber','What is the main purpose of a P-trap under a sink?','["Increase water pressure","Hold water to block sewer gases","Filter dirt","Reduce noise"]',1),
 ('plumber','Which pipe material is most common for cold water supply in Nigerian homes today?','["Lead","PPR or PVC","Copper only","Asbestos"]',1),
 ('plumber','What tool is used to cut PVC pipe cleanly?','["Pipe cutter or hacksaw","Hammer","Chisel","Pliers"]',0),
 ('plumber','A float valve in an overhead tank is used to:','["Heat the water","Stop filling when the tank is full","Pump water upward","Clean the tank"]',1),
 ('plumber','What should you use to seal threaded pipe joints?','["Masking tape","PTFE (thread seal) tape","Glue stick","Cotton"]',1),
 ('plumber','Low water pressure at only one tap is most likely caused by:','["A blocked aerator or partly closed valve","The water board","Too many tanks","Rain"]',0),

 ('data-analyst','Which SQL clause filters rows after aggregation?','["WHERE","HAVING","ORDER BY","LIMIT"]',1),
 ('data-analyst','The median of 3, 7, 9, 12, 40 is:','["9","14.2","7","40"]',0),
 ('data-analyst','Which chart best shows a trend over time?','["Pie chart","Line chart","Scatter of categories","Table"]',1),
 ('data-analyst','In Excel, which function looks up a value in a table by matching a key?','["SUM","XLOOKUP","LEN","TODAY"]',1),
 ('data-analyst','A correlation of -0.9 between two variables means:','["No relationship","Strong negative relationship","Weak positive relationship","One causes the other"]',1),
 ('data-analyst','What is the best first step with a new dataset?','["Build a dashboard","Check for missing values, duplicates and types","Delete outliers","Train a model"]',1),

 ('cyber-security','What is phishing?','["A firewall rule","Tricking people into revealing secrets via fake messages","Encrypting a disk","A type of VPN"]',1),
 ('cyber-security','Which is the strongest protection for an account?','["A long password","Multi-factor authentication plus a unique password","Changing password monthly","Security questions"]',1),
 ('cyber-security','HTTPS mainly protects:','["Data in transit between browser and server","Data stored on the server","Your device from viruses","Against phishing"]',0),
 ('cyber-security','What does the principle of least privilege mean?','["Give users only the access they need","Give admins all access","Never use passwords","Share accounts to save cost"]',0),
 ('cyber-security','SQL injection is prevented best by:','["Hiding error messages","Parameterised queries","Using HTTPS","Longer passwords"]',1),
 ('cyber-security','A user reports a suspicious email with an attachment. You should first:','["Open it to check","Isolate/report it and not open the attachment","Forward it to everyone","Delete their account"]',1),

 ('driver','At a junction with a red traffic light and a LASTMA/FRSC officer waving you on, you should:','["Stop for the light","Follow the officer''s signal","Hoot and wait","Reverse"]',1),
 ('driver','What is the legal requirement for seat belts in Nigeria?','["Only for the driver","Driver and front passenger must wear them","Only on highways","Not required"]',1),
 ('driver','When your tyre bursts at speed you should:','["Brake hard immediately","Hold the steering firmly, ease off the throttle and slow gradually","Swerve to the shoulder fast","Pull the handbrake"]',1),
 ('driver','A safe following distance in good weather is at least:','["1 second","2 to 3 seconds","Half a car length","No rule"]',1),
 ('driver','Before a long trip, which check matters most?','["Radio","Tyres, brakes, lights and fluids","Air freshener","Seat colour"]',1),
 ('driver','If you are tired while driving you should:','["Drink energy drinks and continue","Stop at a safe place and rest","Drive faster to arrive sooner","Open the window only"]',1),

 ('nanny','A child is choking and cannot breathe or cough. What do you do first?','["Give water","Back blows and abdominal thrusts appropriate to their age, and call for help","Wait for it to pass","Lay them down to sleep"]',1),
 ('nanny','Safe sleep for a baby under 1 year is:','["On the tummy with pillows","On the back, on a firm flat surface, no loose bedding","On the side with toys","In the parents'' bed with blankets"]',1),
 ('nanny','A child has a fever of 39°C and is unusually drowsy. You should:','["Ignore it","Inform the parents immediately and seek medical help","Give adult medicine","Cover them with thick blankets"]',1),
 ('nanny','Medicines and cleaning products should be kept:','["On low shelves","Locked or out of reach and sight","In the kitchen sink","In the child''s room"]',1),
 ('nanny','A stranger at the gate says the parent sent them to pick up the child. You:','["Release the child","Confirm with the parent directly first","Let the child decide","Ask the stranger''s name only"]',1),
 ('nanny','Washing hands before preparing a baby''s food is important because:','["It is polite","It prevents spreading germs that cause illness","It saves water","It is faster"]',1),

 ('ui-designer','What does good visual hierarchy help users do?','["See everything at once","Know what to look at first","Use more colours","Avoid scrolling"]',1),
 ('ui-designer','The WCAG minimum contrast ratio for normal body text is:','["2:1","3:1","4.5:1","10:1"]',2),
 ('ui-designer','A minimum comfortable tap target on mobile is about:','["16 px","24 px","44–48 px","100 px"]',2),
 ('ui-designer','What is the main purpose of a usability test?','["Pick colours","Watch real users try tasks to find problems","Check code quality","Write documentation"]',1),
 ('ui-designer','Which is an example of a design system component state?','["Logo","Disabled button","Brand story","Font licence"]',1),
 ('ui-designer','Showing an empty state with a helpful action is better because:','["It looks full","It guides users on what to do next","It hides errors","It is required by law"]',1),

 ('fashion-designer','Seam allowance commonly added for garments is about:','["0 cm","1–1.5 cm","10 cm","Half the fabric"]',1),
 ('fashion-designer','Which measurement is taken around the fullest part of the chest?','["Waist","Bust/chest","Inseam","Shoulder"]',1),
 ('fashion-designer','Cutting fabric "on grain" means:','["Cutting diagonally","Aligning the pattern with the fabric''s lengthwise threads","Cutting on the selvedge","Cutting without a pattern"]',1),
 ('fashion-designer','Before cutting expensive fabric like lace, a good practice is:','["Cut immediately","Make a test garment or check the pattern on cheaper fabric","Wash with bleach","Iron at maximum heat"]',1),
 ('fashion-designer','A dart in a bodice is used to:','["Decorate only","Shape flat fabric to body curves","Close the garment","Strengthen the hem"]',1),
 ('fashion-designer','To finish raw edges and stop fraying you can use:','["Overlock/serger or zig-zag stitch","Glue","Nothing","Staples"]',0),

 ('barber','Clippers should be disinfected:','["Once a month","Between every client","Only when visibly dirty","Never"]',1),
 ('barber','A client has an open cut or rash on the scalp. You should:','["Cut over it carefully","Avoid the area/postpone and advise them to see a health worker","Apply aftershave","Use a dirty towel"]',1),
 ('barber','A "fade" haircut means:','["Same length everywhere","Hair gradually shortens toward the neck and sides","Hair is dyed","Only the beard is trimmed"]',1),
 ('barber','Why use a new blade for each shave?','["Style","To prevent spreading infections like hepatitis B and HIV","It is cheaper","It is faster"]',1),
 ('barber','Clipper guard #1 leaves hair about:','["3 mm","25 mm","10 cm","0 mm"]',0),
 ('barber','The safest way to dispose of used razor blades is:','["In the dustbin bag","In a sharps container","Down the drain","Reuse them"]',1),

 ('solar-installer','Solar panels in Nigeria should generally face:','["North","South","East","Directly upward always"]',1),
 ('solar-installer','An inverter converts:','["AC to DC","DC from batteries/panels to AC for appliances","Light to heat","Water to power"]',1),
 ('solar-installer','A charge controller is used to:','["Measure sunlight","Protect batteries from over/under charging","Increase panel size","Cool the inverter"]',1),
 ('solar-installer','Batteries connected in series:','["Increase voltage","Increase capacity only","Reduce voltage","Do nothing"]',0),
 ('solar-installer','Before sizing a system you must first know:','["The client''s favourite colour","The daily energy use in watt-hours","The roof material only","The NEPA bill only"]',1),
 ('solar-installer','Why is correct cable sizing important on DC lines?','["Looks neater","Prevents overheating and voltage drop","Uses more copper","No reason"]',1);
