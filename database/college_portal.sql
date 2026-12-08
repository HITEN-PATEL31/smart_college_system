-- ============================================================================
-- College Management Portal — pure schema (no demo data)
-- PostgreSQL 13+.  Includes DDL, constraints, indexes, triggers and the
-- default white-label settings.  Safe to run on an empty database.
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------- Identity ---------------------------------------------------------
CREATE TABLE users (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role                 text NOT NULL CHECK (role IN ('admin','professor','student','accountant')),
  login_id             text NOT NULL,                 -- enrollment no / employee id / username
  email                text,
  full_name            text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  phone                text,
  photo_url            text,
  password_hash        text NOT NULL,
  must_change_password boolean NOT NULL DEFAULT true, -- true for one-time temp passwords
  token_version        integer NOT NULL DEFAULT 0,    -- bump to revoke every issued JWT
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended')),
  failed_logins        integer NOT NULL DEFAULT 0,
  locked_until         timestamptz,
  created_by           uuid REFERENCES users(id) ON DELETE SET NULL,
  verified_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  verified_at          timestamptz,
  last_login_at        timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_login_id_uq ON users (lower(login_id));
CREATE UNIQUE INDEX users_email_uq    ON users (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX users_role_status_idx    ON users (role, status);
CREATE INDEX users_name_trgm_idx      ON users USING gin (lower(full_name) gin_trgm_ops);
CREATE INDEX users_login_trgm_idx     ON users USING gin (lower(login_id) gin_trgm_ops);

-- ---------- Academic master data --------------------------------------------
CREATE TABLE departments (
  id         serial PRIMARY KEY,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{2,8}$'),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cabins (
  id       serial PRIMARY KEY,
  name     text NOT NULL UNIQUE,
  building text,
  floor    text
);

CREATE TABLE professor_profiles (
  user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  dept_id     integer NOT NULL REFERENCES departments(id),
  designation text,
  cabin_id    integer REFERENCES cabins(id) ON DELETE SET NULL
);
CREATE INDEX professor_profiles_dept_idx ON professor_profiles (dept_id);

CREATE TABLE student_profiles (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enrollment_no  text NOT NULL UNIQUE,
  dept_id        integer NOT NULL REFERENCES departments(id),
  semester       smallint NOT NULL CHECK (semester BETWEEN 1 AND 12),
  batch_year     smallint NOT NULL CHECK (batch_year BETWEEN 1990 AND 2100),
  dob            date,
  guardian_name  text,
  guardian_phone text,
  address        text,
  blood_group    text,
  id_proof_url   text
);
CREATE INDEX student_profiles_cohort_idx ON student_profiles (dept_id, semester);

-- Atomic per-(department, year) sequence for enrollment numbers.
CREATE TABLE enrollment_counters (
  dept_id  integer NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  year     smallint NOT NULL,
  last_seq integer NOT NULL DEFAULT 0,
  PRIMARY KEY (dept_id, year)
);
CREATE SEQUENCE employee_seq START 1001;

CREATE TABLE subjects (
  id           serial PRIMARY KEY,
  dept_id      integer NOT NULL REFERENCES departments(id),
  code         text NOT NULL UNIQUE,
  name         text NOT NULL,
  semester     smallint NOT NULL CHECK (semester BETWEEN 1 AND 12),
  credits      numeric(3,1) NOT NULL DEFAULT 3 CHECK (credits > 0 AND credits <= 12),
  professor_id uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX subjects_cohort_idx ON subjects (dept_id, semester);
CREATE INDEX subjects_prof_idx   ON subjects (professor_id);

CREATE TABLE cabin_hours (
  id           serial PRIMARY KEY,
  professor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weekday      smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),  -- 0 = Sunday
  start_time   time NOT NULL,
  end_time     time NOT NULL,
  CHECK (end_time > start_time)
);
CREATE INDEX cabin_hours_prof_idx ON cabin_hours (professor_id);

-- ---------- Attendance --------------------------------------------------------
CREATE TABLE attendance_sessions (
  id           bigserial PRIMARY KEY,
  subject_id   integer NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  professor_id uuid NOT NULL REFERENCES users(id),
  session_date date NOT NULL,
  slot         smallint NOT NULL DEFAULT 1 CHECK (slot BETWEEN 1 AND 12),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subject_id, session_date, slot)          -- no double submissions
);
CREATE TABLE attendance_records (
  session_id bigint NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
  student_id uuid   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     char(1) NOT NULL CHECK (status IN ('P','A','L')),   -- present / absent / leave
  PRIMARY KEY (session_id, student_id)
);
CREATE INDEX attendance_records_student_idx ON attendance_records (student_id);

-- ---------- Exams, marks, seating --------------------------------------------
CREATE TABLE exams (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  subject_id integer NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  kind       text NOT NULL DEFAULT 'internal' CHECK (kind IN ('internal','midterm','endsem','practical')),
  exam_date  date NOT NULL,
  start_time time,
  max_marks  numeric(6,2) NOT NULL CHECK (max_marks > 0),
  published  boolean NOT NULL DEFAULT false,       -- results hidden from students until true
  UNIQUE (subject_id, name)
);
CREATE INDEX exams_date_idx ON exams (exam_date);

CREATE TABLE marks (
  exam_id    integer NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id uuid    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  marks      numeric(6,2) NOT NULL CHECK (marks >= 0),
  entered_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (exam_id, student_id)
);
CREATE INDEX marks_student_idx ON marks (student_id);

CREATE FUNCTION enforce_marks_max() RETURNS trigger AS $$
DECLARE mx numeric;
BEGIN
  SELECT max_marks INTO mx FROM exams WHERE id = NEW.exam_id;
  IF NEW.marks > mx THEN
    RAISE EXCEPTION 'marks % exceed maximum % for exam %', NEW.marks, mx, NEW.exam_id USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER marks_max_trg BEFORE INSERT OR UPDATE ON marks FOR EACH ROW EXECUTE FUNCTION enforce_marks_max();

CREATE TABLE exam_halls (
  id         serial PRIMARY KEY,
  name       text NOT NULL UNIQUE,
  rows_count smallint NOT NULL CHECK (rows_count BETWEEN 1 AND 60),
  cols_count smallint NOT NULL CHECK (cols_count BETWEEN 1 AND 60)
);
CREATE TABLE seat_allocations (
  exam_id    integer NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  hall_id    integer NOT NULL REFERENCES exam_halls(id) ON DELETE CASCADE,
  seat_row   smallint NOT NULL CHECK (seat_row >= 1),
  seat_col   smallint NOT NULL CHECK (seat_col >= 1),
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (exam_id, hall_id, seat_row, seat_col),   -- one student per seat
  UNIQUE (exam_id, student_id)                          -- one seat per student
);
CREATE INDEX seat_alloc_student_idx ON seat_allocations (student_id);
CREATE TABLE exam_duties (
  exam_id      integer NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  hall_id      integer NOT NULL REFERENCES exam_halls(id) ON DELETE CASCADE,
  professor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (exam_id, hall_id, professor_id)
);
CREATE INDEX exam_duties_prof_idx ON exam_duties (professor_id);

-- ---------- Fees --------------------------------------------------------------
CREATE TABLE fee_structures (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  dept_id    integer NOT NULL REFERENCES departments(id),
  semester   smallint NOT NULL CHECK (semester BETWEEN 1 AND 12),
  amount     numeric(12,2) NOT NULL CHECK (amount > 0),
  due_date   date NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, dept_id, semester)
);
CREATE TABLE fee_invoices (
  id           bigserial PRIMARY KEY,
  student_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  structure_id integer NOT NULL REFERENCES fee_structures(id) ON DELETE CASCADE,
  amount       numeric(12,2) NOT NULL CHECK (amount > 0),
  paid_amount  numeric(12,2) NOT NULL DEFAULT 0,
  due_date     date NOT NULL,
  CHECK (paid_amount >= 0 AND paid_amount <= amount),   -- can never over-collect
  UNIQUE (student_id, structure_id)
);
CREATE INDEX fee_invoices_student_idx ON fee_invoices (student_id);
CREATE INDEX fee_invoices_due_idx     ON fee_invoices (due_date) WHERE paid_amount < amount;

CREATE SEQUENCE receipt_seq START 100001;
CREATE TABLE payments (
  id              bigserial PRIMARY KEY,
  invoice_id      bigint NOT NULL REFERENCES fee_invoices(id) ON DELETE CASCADE,
  amount          numeric(12,2) NOT NULL CHECK (amount > 0),
  mode            text NOT NULL CHECK (mode IN ('cash','card','upi','cheque','online')),
  reference       text,
  receipt_no      text NOT NULL UNIQUE DEFAULT ('RCP-' || to_char(now(),'YYYYMM') || '-' || nextval('receipt_seq')),
  collected_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  verified        boolean NOT NULL DEFAULT false,
  verified_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  verified_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_invoice_idx ON payments (invoice_id);
CREATE INDEX payments_created_idx ON payments (created_at DESC);

-- ---------- Infrastructure ----------------------------------------------------
-- Replays the stored response for a repeated Idempotency-Key.
CREATE TABLE idempotency_keys (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         text NOT NULL CHECK (length(key) BETWEEN 8 AND 100),
  route       text NOT NULL,
  status_code integer,
  response    jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
CREATE INDEX idempotency_created_idx ON idempotency_keys (created_at);

CREATE TABLE audit_log (
  id        bigserial PRIMARY KEY,
  actor_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  action    text NOT NULL,
  entity    text,
  entity_id text,
  meta      jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_created_idx ON audit_log (created_at DESC);

-- ---------- White-label settings (edited from Admin → Portal Customizer) -----
CREATE TABLE site_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO site_settings (key, value) VALUES
('branding', '{"collegeName":"Your College Name","shortName":"YCN","tagline":"Academic Management Portal","portalTitle":"College Portal","logoUrl":"","faviconUrl":""}'),
('theme',    '{"primary":"#1d4ed8","accent":"#f59e0b","radius":"0.5rem","sidebarStyle":"dark","density":"comfortable"}'),
('login',    '{"headline":"Welcome back","subheadline":"Sign in with your enrollment number, employee ID or email.","bannerUrl":"","announcement":"","announcementEnabled":false}'),
('layout',   '{"sidebarCollapsedDefault":false,"showGlobalSearch":true,"footerText":""}'),
('modules',  '{"admin":{"analytics":true,"seating":true,"cabins":true,"excel":true,"timetable":true,"payroll":true},"professor":{"attendance":true,"marks":true,"cabin":true,"duties":true,"timetable":true,"salary":true},"student":{"profile":true,"attendance":true,"marks":true,"seatCabin":true,"fees":true,"timetable":true},"accountant":{"structures":true,"collection":true,"defaulters":true,"receipts":true,"payroll":true}}'),
('timetable','{"periodsPerDay":7,"startTime":"09:00","periodMinutes":50,"breaks":[{"afterPeriod":4,"minutes":40}],"workingDays":[1,2,3,4,5]}');

-- ==== TIMETABLE MODULE (BEGIN) — idempotent, also shipped as database/migrations/002_timetable.sql ====
-- Divisions (sections) of a class = department + semester. Each division has its own timetable.
CREATE TABLE IF NOT EXISTS divisions (
  id       serial PRIMARY KEY,
  dept_id  integer NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  semester smallint NOT NULL CHECK (semester BETWEEN 1 AND 12),
  name     text NOT NULL CHECK (name ~ '^[A-Za-z0-9]{1,6}$'),
  UNIQUE (dept_id, semester, name)
);
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS division_id integer REFERENCES divisions(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS student_profiles_division_idx ON student_profiles (division_id);
-- Lectures per week the generator must place for each subject.
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS weekly_periods smallint NOT NULL DEFAULT 3 CHECK (weekly_periods BETWEEN 0 AND 12);

CREATE TABLE IF NOT EXISTS rooms (
  id       serial PRIMARY KEY,
  name     text NOT NULL UNIQUE,
  capacity integer NOT NULL DEFAULT 60 CHECK (capacity > 0)
);

-- A professor's own teaching window per weekday (e.g. Mon 09:00-15:00, Tue 09:00-13:00).
-- No rows at all = available for every period; a weekday without a row = day off.
CREATE TABLE IF NOT EXISTS professor_availability (
  professor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weekday      smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time   time NOT NULL,
  end_time     time NOT NULL,
  CHECK (end_time > start_time),
  PRIMARY KEY (professor_id, weekday)
);

-- Which professors the admin allowed to generate/edit timetables (dept_id NULL = all departments).
CREATE TABLE IF NOT EXISTS timetable_permissions (
  id           serial PRIMARY KEY,
  professor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dept_id      integer REFERENCES departments(id) ON DELETE CASCADE,
  granted_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS timetable_perm_uq ON timetable_permissions (professor_id, COALESCE(dept_id, 0));

CREATE TABLE IF NOT EXISTS timetable_slots (
  id           bigserial PRIMARY KEY,
  division_id  integer NOT NULL REFERENCES divisions(id) ON DELETE CASCADE,
  weekday      smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  period       smallint NOT NULL CHECK (period BETWEEN 1 AND 20),
  subject_id   integer NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  professor_id uuid NOT NULL REFERENCES users(id),
  room_id      integer REFERENCES rooms(id) ON DELETE SET NULL,
  locked       boolean NOT NULL DEFAULT false,      -- locked slots survive re-generation
  updated_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT slots_division_uq  UNIQUE (division_id, weekday, period),   -- a division has one class at a time
  CONSTRAINT slots_professor_uq UNIQUE (professor_id, weekday, period)   -- a professor cannot be double-booked
);
CREATE UNIQUE INDEX IF NOT EXISTS slots_room_uq ON timetable_slots (room_id, weekday, period) WHERE room_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS timetable_slots_subject_idx ON timetable_slots (subject_id);
-- ==== TIMETABLE MODULE (END) ====

-- ==== ONLINE FEES MODULE (BEGIN) — idempotent, also shipped as database/migrations/003_online_fees.sql ====
-- One row per online payment attempt. Money is only applied to an invoice after the gateway's signature is verified.
CREATE TABLE IF NOT EXISTS payment_orders (
  id                  bigserial PRIMARY KEY,
  invoice_id          bigint NOT NULL REFERENCES fee_invoices(id) ON DELETE CASCADE,
  student_id          uuid   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount              numeric(12,2) NOT NULL CHECK (amount > 0),
  provider            text NOT NULL CHECK (provider IN ('mock','razorpay')),
  provider_order_id   text NOT NULL,
  provider_payment_id text,
  status              text NOT NULL DEFAULT 'created' CHECK (status IN ('created','paid','failed','needs_refund')),
  failure_reason      text,
  payment_id          bigint REFERENCES payments(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  paid_at             timestamptz,
  UNIQUE (provider, provider_order_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_pid_uq ON payment_orders (provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_orders_invoice_idx ON payment_orders (invoice_id);
CREATE INDEX IF NOT EXISTS payment_orders_status_idx  ON payment_orders (status) WHERE status = 'needs_refund';

-- Reusable fee definitions: instantiated for every class when a new semester starts.
CREATE TABLE IF NOT EXISTS fee_templates (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  dept_id    integer REFERENCES departments(id) ON DELETE CASCADE,        -- NULL = every department
  semester   smallint CHECK (semester BETWEEN 1 AND 12),                  -- NULL = every semester
  amount     numeric(12,2) NOT NULL CHECK (amount > 0),
  due_days   integer NOT NULL DEFAULT 30 CHECK (due_days BETWEEN 0 AND 365), -- due = term start + due_days
  active     boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fee_templates_uq ON fee_templates (name, COALESCE(dept_id, 0), COALESCE(semester, 0));

-- A semester start: on/after start_date (auto_start) or on demand, students are optionally promoted and fees are billed.
CREATE TABLE IF NOT EXISTS academic_terms (
  id               serial PRIMARY KEY,
  name             text NOT NULL UNIQUE,
  start_date       date NOT NULL,
  auto_start       boolean NOT NULL DEFAULT true,
  promote_students boolean NOT NULL DEFAULT true,
  max_semester     smallint NOT NULL DEFAULT 8 CHECK (max_semester BETWEEN 1 AND 12),
  status           text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','started')),
  started_at       timestamptz,
  started_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  summary          jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fee_structures ADD COLUMN IF NOT EXISTS term_id     integer REFERENCES academic_terms(id) ON DELETE SET NULL;
ALTER TABLE fee_structures ADD COLUMN IF NOT EXISTS template_id integer REFERENCES fee_templates(id) ON DELETE SET NULL;
-- ==== ONLINE FEES MODULE (END) ====

-- ==== PAYROLL MODULE (BEGIN) — idempotent, also shipped as database/migrations/004_payroll.sql ====
-- Faculty hierarchy with a default pay scale. is_head = department head (at most one per department).
CREATE TABLE IF NOT EXISTS faculty_ranks (
  id          serial PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  level       smallint NOT NULL CHECK (level BETWEEN 1 AND 20),   -- seniority: higher = more senior
  is_head     boolean NOT NULL DEFAULT false,
  base_salary numeric(12,2) NOT NULL CHECK (base_salary >= 0),
  hra_percent numeric(5,2) NOT NULL DEFAULT 20 CHECK (hra_percent BETWEEN 0 AND 100),
  da_percent  numeric(5,2) NOT NULL DEFAULT 10 CHECK (da_percent BETWEEN 0 AND 100),
  active      boolean NOT NULL DEFAULT true
);
ALTER TABLE professor_profiles ADD COLUMN IF NOT EXISTS rank_id integer REFERENCES faculty_ranks(id) ON DELETE SET NULL;

-- Current monthly pay structure of each professor (version = optimistic lock for concurrent admin edits).
CREATE TABLE IF NOT EXISTS salary_structures (
  professor_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  basic           numeric(12,2) NOT NULL CHECK (basic >= 0),
  hra             numeric(12,2) NOT NULL DEFAULT 0 CHECK (hra >= 0),
  da              numeric(12,2) NOT NULL DEFAULT 0 CHECK (da >= 0),
  other_allowance numeric(12,2) NOT NULL DEFAULT 0 CHECK (other_allowance >= 0),
  pf_percent      numeric(5,2)  NOT NULL DEFAULT 12 CHECK (pf_percent BETWEEN 0 AND 100),     -- % of basic
  tax_percent     numeric(5,2)  NOT NULL DEFAULT 0  CHECK (tax_percent BETWEEN 0 AND 60),     -- % of gross
  other_deduction numeric(12,2) NOT NULL DEFAULT 0 CHECK (other_deduction >= 0),
  version         integer NOT NULL DEFAULT 1,
  updated_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
-- Immutable history of every adjustment (who, when, why, before/after).
CREATE TABLE IF NOT EXISTS salary_revisions (
  id           bigserial PRIMARY KEY,
  professor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  old_values   jsonb,
  new_values   jsonb NOT NULL,
  reason       text NOT NULL CHECK (length(reason) >= 5),
  changed_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS salary_revisions_prof_idx ON salary_revisions (professor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id         serial PRIMARY KEY,
  month      char(7) NOT NULL UNIQUE CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at  timestamptz
);
-- One payslip per professor per month: a SNAPSHOT of the structure at generation time.
CREATE TABLE IF NOT EXISTS payslips (
  id              bigserial PRIMARY KEY,
  run_id          integer NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  professor_id    uuid NOT NULL REFERENCES users(id),
  rank_name       text,
  basic           numeric(12,2) NOT NULL,
  hra             numeric(12,2) NOT NULL,
  da              numeric(12,2) NOT NULL,
  other_allowance numeric(12,2) NOT NULL,
  pf              numeric(12,2) NOT NULL,
  tax             numeric(12,2) NOT NULL,
  other_deduction numeric(12,2) NOT NULL,
  pf_percent      numeric(5,2)  NOT NULL,
  tax_percent     numeric(5,2)  NOT NULL,
  lop_days        numeric(4,1)  NOT NULL DEFAULT 0 CHECK (lop_days BETWEEN 0 AND 31),   -- unpaid leave
  bonus           numeric(12,2) NOT NULL DEFAULT 0 CHECK (bonus >= 0),
  adhoc_deduction numeric(12,2) NOT NULL DEFAULT 0 CHECK (adhoc_deduction >= 0),
  note            text,
  gross           numeric(12,2) NOT NULL,
  deductions      numeric(12,2) NOT NULL,
  net             numeric(12,2) NOT NULL CHECK (net >= 0),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid')),
  paid_at         timestamptz,
  paid_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  payment_mode    text CHECK (payment_mode IN ('bank_transfer','cash','cheque','upi')),
  reference       text,
  updated_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, professor_id)
);
CREATE INDEX IF NOT EXISTS payslips_prof_idx ON payslips (professor_id);
CREATE INDEX IF NOT EXISTS payslips_pending_idx ON payslips (run_id) WHERE status = 'pending';
-- ==== PAYROLL MODULE (END) ====

-- ==== STAFF MODULE (BEGIN) — idempotent, also shipped as database/migrations/005_staff_increments.sql ====
-- New login role for lab assistants (technical staff who are paid but do not teach).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check') THEN ALTER TABLE users DROP CONSTRAINT users_role_check; END IF;
  ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','professor','student','accountant','lab_assistant'));
END $$;

ALTER TABLE professor_profiles ADD COLUMN IF NOT EXISTS joining_date date NOT NULL DEFAULT current_date;  -- drives seniority & increments
CREATE TABLE IF NOT EXISTS lab_assistant_profiles (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  dept_id      integer NOT NULL REFERENCES departments(id),
  rank_id      integer REFERENCES faculty_ranks(id) ON DELETE SET NULL,
  designation  text,
  joining_date date NOT NULL DEFAULT current_date
);
CREATE INDEX IF NOT EXISTS lab_assistant_dept_idx ON lab_assistant_profiles (dept_id);

-- Ranks belong to a staff family and carry the yearly increment %.
ALTER TABLE faculty_ranks ADD COLUMN IF NOT EXISTS staff_type text NOT NULL DEFAULT 'faculty' CHECK (staff_type IN ('faculty','lab'));
ALTER TABLE faculty_ranks ADD COLUMN IF NOT EXISTS increment_percent numeric(5,2) NOT NULL DEFAULT 3 CHECK (increment_percent BETWEEN 0 AND 30);

-- Everyone on the payroll: teaching faculty + lab assistants.
CREATE OR REPLACE VIEW staff_directory AS
  SELECT user_id, 'faculty'::text AS staff_type, dept_id, rank_id, joining_date, designation FROM professor_profiles
  UNION ALL
  SELECT user_id, 'lab'::text, dept_id, rank_id, joining_date, designation FROM lab_assistant_profiles;

-- Yearly increment cycles (e.g. every 1 April). Applied once per person per cycle.
CREATE TABLE IF NOT EXISTS increment_cycles (
  id             serial PRIMARY KEY,
  name           text NOT NULL UNIQUE,
  effective_date date NOT NULL,
  auto_apply     boolean NOT NULL DEFAULT true,
  status         text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','applied')),
  applied_at     timestamptz,
  applied_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  summary        jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS increment_log (
  cycle_id  integer NOT NULL REFERENCES increment_cycles(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  old_basic numeric(12,2) NOT NULL,
  new_basic numeric(12,2) NOT NULL,
  percent   numeric(5,2)  NOT NULL,
  PRIMARY KEY (cycle_id, user_id)
);
-- ==== STAFF MODULE (END) ====

-- ==== PLATFORM MODULE (BEGIN) — idempotent, also shipped as database/migrations/006_platform.sql ====
-- Parent login role
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check') THEN ALTER TABLE users DROP CONSTRAINT users_role_check; END IF;
  ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','professor','student','accountant','lab_assistant','parent'));
END $$;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS gender text CHECK (gender IN ('male','female','other'));
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS resume_url text;

-- Two-factor authentication (TOTP). The secret is stored AES-GCM encrypted (see services/totpService.js).
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step bigint;           -- last accepted 30-second step → codes cannot be replayed
CREATE TABLE IF NOT EXISTS recovery_codes (
  id        bigserial PRIMARY KEY,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at   timestamptz
);
CREATE INDEX IF NOT EXISTS recovery_codes_user_idx ON recovery_codes (user_id) WHERE used_at IS NULL;

-- In-app inbox + outgoing email/SMS queue
CREATE TABLE IF NOT EXISTS notifications (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL DEFAULT '',
  link       text,
  dedupe_key text,                       -- stops the same reminder being sent twice
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_uq ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;
CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email   boolean NOT NULL DEFAULT true,
  sms     boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS outbox (
  id              bigserial PRIMARY KEY,
  channel         text NOT NULL CHECK (channel IN ('email','sms')),
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  to_address      text NOT NULL,
  subject         text,
  body            text NOT NULL,
  kind            text,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  provider        text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_queue_idx ON outbox (next_attempt_at) WHERE status = 'queued';

-- Parents: a parent account can be linked to one or more students
CREATE TABLE IF NOT EXISTS parent_links (
  parent_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  relation   text NOT NULL DEFAULT 'guardian',
  PRIMARY KEY (parent_id, student_id)
);
CREATE INDEX IF NOT EXISTS parent_links_student_idx ON parent_links (student_id);
ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS payer_id uuid REFERENCES users(id) ON DELETE SET NULL;  -- a parent paying for a child

-- Desk access: the admin lets selected staff run the library / hostel / transport / placement desks
CREATE TABLE IF NOT EXISTS module_access (
  id         serial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module     text NOT NULL CHECK (module IN ('library','hostel','transport','placement')),
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, module)
);

CREATE TABLE IF NOT EXISTS ai_usage (
  id            bigserial PRIMARY KEY,
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  feature       text NOT NULL,
  input_tokens  integer,
  output_tokens integer,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_usage_user_idx ON ai_usage (user_id, created_at DESC);

-- Audit log: searchable and append-only (rows can neither be edited nor deleted; only the FK "user deleted" nulling is allowed)
CREATE INDEX IF NOT EXISTS audit_action_idx ON audit_log (action, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_actor_idx  ON audit_log (actor_id, created_at DESC);
CREATE OR REPLACE FUNCTION audit_log_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = '42501'; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.action IS DISTINCT FROM OLD.action OR NEW.entity IS DISTINCT FROM OLD.entity
     OR NEW.entity_id IS DISTINCT FROM OLD.entity_id OR NEW.meta IS DISTINCT FROM OLD.meta OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.actor_id IS NOT NULL AND NEW.actor_id IS DISTINCT FROM OLD.actor_id) THEN
    RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS audit_log_guard_trg ON audit_log;
CREATE TRIGGER audit_log_guard_trg BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_guard();

INSERT INTO site_settings (key, value) VALUES
  ('security', '{"require2faRoles":[]}'),
  ('ai', '{"enabled":false}'),
  ('grading', '{"totalMarks":150,"structure":{"mid":30,"university":70,"practical":50},"scale":[{"grade":"A+","min":135,"points":10},{"grade":"A","min":120,"points":9},{"grade":"A-","min":105,"points":8},{"grade":"B+","min":90,"points":7},{"grade":"B","min":75,"points":6},{"grade":"B-","min":60,"points":5},{"grade":"F","min":0,"points":0}],"showUniversityMarks":false,"showTotal":false}')
ON CONFLICT (key) DO NOTHING;
-- ==== PLATFORM MODULE (END) ====

-- ==== ACADEMICS MODULE (BEGIN) — idempotent, also shipped as database/migrations/007_academics.sql ====
CREATE TABLE IF NOT EXISTS programs (
  id                 serial PRIMARY KEY,
  dept_id            integer NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  code               text NOT NULL UNIQUE,
  name               text NOT NULL,
  duration_semesters smallint NOT NULL DEFAULT 8 CHECK (duration_semesters BETWEEN 1 AND 12),
  total_credits      smallint NOT NULL DEFAULT 160 CHECK (total_credits > 0),
  active             boolean NOT NULL DEFAULT true
);
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS program_id integer REFERENCES programs(id) ON DELETE SET NULL;
-- core = compulsory for the whole class; elective = students register for it (seat-limited, may have prerequisites)
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'core' CHECK (kind IN ('core','elective'));
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS max_seats integer CHECK (max_seats > 0);
CREATE TABLE IF NOT EXISTS subject_prerequisites (
  subject_id  integer NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  requires_id integer NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  PRIMARY KEY (subject_id, requires_id),
  CHECK (subject_id <> requires_id)
);
CREATE TABLE IF NOT EXISTS registration_windows (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  dept_id     integer REFERENCES departments(id) ON DELETE CASCADE,     -- NULL = every department
  semester    smallint CHECK (semester BETWEEN 1 AND 12),               -- NULL = every semester
  opens_at    timestamptz NOT NULL,
  closes_at   timestamptz NOT NULL,
  min_credits numeric(4,1) NOT NULL DEFAULT 0,
  max_credits numeric(4,1) NOT NULL DEFAULT 30,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  CHECK (closes_at > opens_at)
);
CREATE TABLE IF NOT EXISTS registrations (
  id         bigserial PRIMARY KEY,
  student_id uuid    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id integer NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  window_id  integer REFERENCES registration_windows(id) ON DELETE SET NULL,
  status     text NOT NULL CHECK (status IN ('registered','waitlisted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, subject_id)
);
CREATE INDEX IF NOT EXISTS registrations_subject_idx ON registrations (subject_id, status, created_at);
-- Who attends which subject: the whole class for core subjects, registered students for electives.
CREATE OR REPLACE VIEW subject_roster AS
  SELECT s.id AS subject_id, sp.user_id AS student_id
    FROM subjects s JOIN student_profiles sp ON sp.dept_id = s.dept_id AND sp.semester = s.semester
    JOIN users u ON u.id = sp.user_id AND u.status = 'active' WHERE s.kind = 'core'
  UNION ALL
  SELECT r.subject_id, r.student_id FROM registrations r JOIN users u ON u.id = r.student_id AND u.status = 'active' WHERE r.status = 'registered';

-- Professor absences and the substitutes who cover their lectures
CREATE TABLE IF NOT EXISTS absences (
  id           serial PRIMARY KEY,
  professor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date_from    date NOT NULL,
  date_to      date NOT NULL,
  reason       text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (date_to >= date_from)
);
CREATE INDEX IF NOT EXISTS absences_prof_idx ON absences (professor_id, date_from);
CREATE TABLE IF NOT EXISTS substitutions (
  id                     bigserial PRIMARY KEY,
  slot_id                bigint NOT NULL REFERENCES timetable_slots(id) ON DELETE CASCADE,
  on_date                date NOT NULL,
  period                 smallint NOT NULL,
  original_professor_id  uuid NOT NULL REFERENCES users(id),
  substitute_professor_id uuid NOT NULL REFERENCES users(id),
  absence_id             integer REFERENCES absences(id) ON DELETE SET NULL,
  created_by             uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (slot_id, on_date),
  CONSTRAINT substitutions_one_place_uq UNIQUE (substitute_professor_id, on_date, period),   -- a substitute can't be double-booked
  CHECK (original_professor_id <> substitute_professor_id)
);
CREATE INDEX IF NOT EXISTS substitutions_date_idx ON substitutions (on_date);
-- Each subject has at most one Mid-Sem, one University (Final) and one Practical exam — they are the components of the 150 marks.
CREATE UNIQUE INDEX IF NOT EXISTS exams_one_component_per_subject_uq ON exams (subject_id, kind) WHERE kind IN ('midterm','endsem','practical');
-- ==== ACADEMICS MODULE (END) ====

-- ==== CAMPUS MODULE (BEGIN) — idempotent, also shipped as database/migrations/008_campus.sql ====
-- Hostel
CREATE TABLE IF NOT EXISTS hostels (
  id                serial PRIMARY KEY,
  name              text NOT NULL UNIQUE,
  gender            text NOT NULL DEFAULT 'mixed' CHECK (gender IN ('male','female','mixed')),
  fee_per_semester  numeric(12,2) NOT NULL DEFAULT 0 CHECK (fee_per_semester >= 0),
  warden_note       text
);
CREATE TABLE IF NOT EXISTS hostel_rooms (
  id       serial PRIMARY KEY,
  hostel_id integer NOT NULL REFERENCES hostels(id) ON DELETE CASCADE,
  room_no  text NOT NULL,
  capacity smallint NOT NULL DEFAULT 2 CHECK (capacity BETWEEN 1 AND 12),
  UNIQUE (hostel_id, room_no)
);
CREATE TABLE IF NOT EXISTS hostel_requests (
  id         serial PRIMARY KEY,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hostel_id  integer REFERENCES hostels(id) ON DELETE SET NULL,
  note       text,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS hostel_requests_one_pending_uq ON hostel_requests (student_id) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS hostel_allocations (
  id          serial PRIMARY KEY,
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_id     integer NOT NULL REFERENCES hostel_rooms(id) ON DELETE CASCADE,
  from_date   date NOT NULL DEFAULT current_date,
  to_date     date,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','vacated')),
  invoice_id  bigint REFERENCES fee_invoices(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS hostel_one_active_uq ON hostel_allocations (student_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS hostel_alloc_room_idx ON hostel_allocations (room_id) WHERE status = 'active';

-- Library
CREATE TABLE IF NOT EXISTS books (
  id       serial PRIMARY KEY,
  isbn     text UNIQUE,
  title    text NOT NULL,
  author   text NOT NULL,
  category text,
  shelf    text,
  copies   smallint NOT NULL DEFAULT 1 CHECK (copies >= 0)
);
CREATE INDEX IF NOT EXISTS books_title_trgm_idx ON books USING gin (lower(title) gin_trgm_ops);
CREATE TABLE IF NOT EXISTS book_loans (
  id          bigserial PRIMARY KEY,
  book_id     integer NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issued_on   date NOT NULL DEFAULT current_date,
  due_on      date NOT NULL,
  returned_on date,
  fine        numeric(10,2) NOT NULL DEFAULT 0 CHECK (fine >= 0),
  invoice_id  bigint REFERENCES fee_invoices(id) ON DELETE SET NULL,
  issued_by   uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS book_loans_one_open_uq ON book_loans (book_id, user_id) WHERE returned_on IS NULL;
CREATE INDEX IF NOT EXISTS book_loans_open_idx ON book_loans (book_id) WHERE returned_on IS NULL;
CREATE INDEX IF NOT EXISTS book_loans_user_idx ON book_loans (user_id, issued_on DESC);

-- Transport
CREATE TABLE IF NOT EXISTS transport_routes (
  id               serial PRIMARY KEY,
  name             text NOT NULL UNIQUE,
  vehicle_no       text,
  driver_name      text,
  driver_phone     text,
  capacity         smallint NOT NULL DEFAULT 40 CHECK (capacity > 0),
  fee_per_semester numeric(12,2) NOT NULL DEFAULT 0 CHECK (fee_per_semester >= 0)
);
CREATE TABLE IF NOT EXISTS route_stops (
  id          serial PRIMARY KEY,
  route_id    integer NOT NULL REFERENCES transport_routes(id) ON DELETE CASCADE,
  seq         smallint NOT NULL,
  name        text NOT NULL,
  pickup_time time NOT NULL,
  UNIQUE (route_id, seq)
);
CREATE TABLE IF NOT EXISTS transport_passes (
  id         serial PRIMARY KEY,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route_id   integer NOT NULL REFERENCES transport_routes(id) ON DELETE CASCADE,
  stop_id    integer NOT NULL REFERENCES route_stops(id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  invoice_id bigint REFERENCES fee_invoices(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS transport_one_active_uq ON transport_passes (student_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS transport_route_active_idx ON transport_passes (route_id) WHERE status = 'active';

-- Placements
CREATE TABLE IF NOT EXISTS companies (
  id          serial PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  website     text,
  description text
);
CREATE TABLE IF NOT EXISTS placement_drives (
  id             serial PRIMARY KEY,
  company_id     integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title          text NOT NULL,
  description    text NOT NULL DEFAULT '',
  ctc_lpa        numeric(6,2) NOT NULL CHECK (ctc_lpa >= 0),       -- lakhs per annum
  location       text,
  min_cgpa       numeric(4,2) NOT NULL DEFAULT 0 CHECK (min_cgpa BETWEEN 0 AND 10),
  min_attendance numeric(5,2) NOT NULL DEFAULT 0 CHECK (min_attendance BETWEEN 0 AND 100),
  max_backlogs   smallint NOT NULL DEFAULT 0 CHECK (max_backlogs >= 0),
  min_semester   smallint NOT NULL DEFAULT 1,
  dept_ids       integer[] NOT NULL DEFAULT '{}',                 -- empty = every department
  deadline       timestamptz NOT NULL,
  drive_date     date,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS placement_applications (
  id         bigserial PRIMARY KEY,
  drive_id   integer NOT NULL REFERENCES placement_drives(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied','shortlisted','interviewed','selected','rejected','withdrawn')),
  note       text,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, student_id)
);
CREATE INDEX IF NOT EXISTS placement_app_student_idx ON placement_applications (student_id);
-- ==== CAMPUS MODULE (END) ====

-- ==== TEACHERS MODULE (BEGIN) — idempotent, also shipped as database/migrations/009_division_teachers.sql ====
-- Each subject can be taught by a DIFFERENT professor in each division. subjects.professor_id is the default
-- teacher; a row here overrides it for one division.
CREATE TABLE IF NOT EXISTS subject_division_professors (
  subject_id   integer NOT NULL REFERENCES subjects(id)  ON DELETE CASCADE,
  division_id  integer NOT NULL REFERENCES divisions(id) ON DELETE CASCADE,
  professor_id uuid    NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  assigned_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (subject_id, division_id)
);
CREATE INDEX IF NOT EXISTS sdp_prof_idx ON subject_division_professors (professor_id);

-- Effective teacher of every (subject, division of the subject's class)
CREATE OR REPLACE VIEW subject_teachers AS
  SELECT s.id AS subject_id, dv.id AS division_id, COALESCE(a.professor_id, s.professor_id) AS professor_id
    FROM subjects s
    JOIN divisions dv ON dv.dept_id = s.dept_id AND dv.semester = s.semester
    LEFT JOIN subject_division_professors a ON a.subject_id = s.id AND a.division_id = dv.id
   WHERE COALESCE(a.professor_id, s.professor_id) IS NOT NULL;

-- Attendance is taken per division, so two professors can mark the same subject in the same period
ALTER TABLE attendance_sessions ADD COLUMN IF NOT EXISTS division_id integer REFERENCES divisions(id) ON DELETE CASCADE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_sessions_subject_id_session_date_slot_key') THEN
    ALTER TABLE attendance_sessions DROP CONSTRAINT attendance_sessions_subject_id_session_date_slot_key;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS attendance_sessions_uq ON attendance_sessions (subject_id, COALESCE(division_id, 0), session_date, slot);
-- ==== TEACHERS MODULE (END) ====

-- ==== MENTORS MODULE (BEGIN) — idempotent, also shipped as database/migrations/010_mentors.sql ====
-- Every division has one class teacher (mentor). Only the mentor sees full details of the division's students;
-- subject teachers see name + attendance and must ask the mentor for anything else.
ALTER TABLE divisions ADD COLUMN IF NOT EXISTS mentor_id uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS divisions_mentor_idx ON divisions (mentor_id);
CREATE TABLE IF NOT EXISTS student_info_requests (
  id           bigserial PRIMARY KEY,
  requester_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  division_id  integer REFERENCES divisions(id) ON DELETE SET NULL,
  fields       text[] NOT NULL CHECK (cardinality(fields) > 0 AND fields <@ ARRAY['contact','guardian','address','photo','academics']::text[]),
  reason       text NOT NULL CHECK (length(reason) >= 5),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','revoked')),
  decided_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at   timestamptz,
  expires_at   timestamptz,
  decision_note text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS student_info_one_pending_uq ON student_info_requests (requester_id, student_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS student_info_student_idx ON student_info_requests (student_id, status);
CREATE INDEX IF NOT EXISTS student_info_division_idx ON student_info_requests (division_id, status);
-- ==== MENTORS MODULE (END) ====

-- ==== HISTORY MODULE (BEGIN) — idempotent, also shipped as database/migrations/011_history.sql ====
-- What a student's earlier semesters looked like: academic year, division and class teacher of that time.
CREATE TABLE IF NOT EXISTS student_semester_history (
  student_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  semester      smallint NOT NULL CHECK (semester BETWEEN 1 AND 12),
  academic_year text NOT NULL,
  division_name text,
  mentor_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (student_id, semester)
);
-- Teacher of record for a finished semester's subject (informational; current teaching is subject_teachers / professor_id).
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS taught_by uuid REFERENCES users(id) ON DELETE SET NULL;
-- Free-text academic remark kept by the office (e.g. “Detained in 7th sem”, “Admission cancelled”).
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS academic_remark text CHECK (academic_remark IS NULL OR length(academic_remark) <= 200);
-- ==== HISTORY MODULE (END) ====

-- ==== SEMESTERS MODULE (BEGIN) — idempotent, also shipped as database/migrations/012_semesters.sql ====
-- A semester of a department's programme (e.g. Mechanical · Semester 3). The subjects of a semester are the subjects linked to it;
-- an elective group is a set of subjects of which each student chooses `pick_count`.
CREATE TABLE IF NOT EXISTS semester_plans (
  id       serial PRIMARY KEY,
  dept_id  integer NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  semester smallint NOT NULL CHECK (semester BETWEEN 1 AND 12),
  title    text,
  UNIQUE (dept_id, semester)
);
CREATE TABLE IF NOT EXISTS elective_groups (
  id         serial PRIMARY KEY,
  dept_id    integer NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  semester   smallint NOT NULL CHECK (semester BETWEEN 1 AND 12),
  name       text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  pick_count smallint NOT NULL DEFAULT 1 CHECK (pick_count BETWEEN 1 AND 6),
  open       boolean NOT NULL DEFAULT true,          -- students may (re)choose while open
  UNIQUE (dept_id, semester, name)
);
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS group_id integer REFERENCES elective_groups(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS subjects_group_idx ON subjects (group_id) WHERE group_id IS NOT NULL;
-- ==== SEMESTERS MODULE (END) ====

-- ==== CURRICULUM MODULE (BEGIN) — idempotent, also shipped as database/migrations/013_curriculum.sql ====
-- Syllabus details of a subject: the syllabus PDF, teaching hours per week (Lecture-Tutorial-Practical) and the marks scheme.
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS syllabus_url text CHECK (syllabus_url IS NULL OR (length(syllabus_url) <= 400 AND syllabus_url ~ '^https://'));
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS l_hours smallint CHECK (l_hours IS NULL OR l_hours BETWEEN 0 AND 40);
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS t_hours smallint CHECK (t_hours IS NULL OR t_hours BETWEEN 0 AND 40);
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS p_hours smallint CHECK (p_hours IS NULL OR p_hours BETWEEN 0 AND 40);
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS scheme jsonb;   -- {lecture, tutorial, practical, theoryMarks, midSemMarks, ciaMarks, practicalMarks, totalMarks}
-- ==== CURRICULUM MODULE (END) ====

-- ==== PROFILE MODULE (BEGIN) — idempotent, also shipped as database/migrations/014_student_details.sql ====
-- The details a student fills in once, on first login (modelled on the Student Mentoring Book): personal, contact and parent / guardian details.
-- Already-stored fields stay where they were (name, phone, email, date of birth, gender, blood group, address, photo); this holds the rest.
CREATE TABLE IF NOT EXISTS student_details (
  student_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name_12th         text,                 -- name as on the 12th marksheet
  name_aadhaar      text,                 -- name as on the Aadhaar card
  aadhaar_enc       text,                 -- AES-256-GCM encrypted number (never stored in clear)
  aadhaar_last4     char(4),              -- for masked display "XXXX XXXX 1234"
  height_cm         numeric(5,1) CHECK (height_cm IS NULL OR height_cm BETWEEN 100 AND 230),
  weight_kg         numeric(5,1) CHECK (weight_kg IS NULL OR weight_kg BETWEEN 25 AND 250),
  medical_history   text CHECK (medical_history IS NULL OR length(medical_history) <= 500),
  phone_2           text,
  email_2           text,
  local_address     text CHECK (local_address IS NULL OR length(local_address) <= 300),   -- local / hostel address
  transport         text CHECK (transport IS NULL OR transport IN ('college_bus','public_transport','two_wheeler','car','walk_cycle')),
  emergency_contact text,
  father            jsonb NOT NULL DEFAULT '{}',   -- {name, occupation, phone, phone2, email, email2, photoUrl}
  mother            jsonb NOT NULL DEFAULT '{}',
  guardian          jsonb NOT NULL DEFAULT '{}',   -- local guardian (optional)
  declaration_at    timestamptz,                   -- accepted the rules and code of conduct
  completed_at      timestamptz,                   -- NULL = the student is still asked on login
  updated_at        timestamptz NOT NULL DEFAULT now()
);
-- unsent answers are kept here while the student is still filling the form (never the Aadhaar number), so closing the app or losing the network loses nothing
ALTER TABLE student_details ADD COLUMN IF NOT EXISTS draft jsonb;
-- ==== PROFILE MODULE (END) ====

-- ==== DIVISION ACCESS MODULE (BEGIN) — idempotent, also shipped as database/migrations/015_division_access.sql ====
-- A professor who has no link to a division asks that division's class teacher for a look at its students.
-- The class teacher approves for a limited time and chooses nothing more than what was asked; it can be withdrawn at any time.
CREATE TABLE IF NOT EXISTS division_access_requests (
  id           bigserial PRIMARY KEY,
  requester_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  division_id  integer NOT NULL REFERENCES divisions(id) ON DELETE CASCADE,
  fields       text[] NOT NULL DEFAULT '{}' CHECK (fields <@ ARRAY['contact','guardian','address','photo','academics']::text[]),
  reason       text NOT NULL CHECK (length(reason) >= 5),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','revoked')),
  decided_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at   timestamptz,
  expires_at   timestamptz,
  decision_note text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS division_access_one_pending_uq ON division_access_requests (requester_id, division_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS division_access_division_idx ON division_access_requests (division_id, status);
CREATE INDEX IF NOT EXISTS division_access_requester_idx ON division_access_requests (requester_id, status);
-- ==== DIVISION ACCESS MODULE (END) ====

-- ==== DIVISION LOCK MODULE (BEGIN) — idempotent, also shipped as database/migrations/016_division_lock.sql ====
-- A student's division (A, B, C …) is given once, at admission, and carried forward every semester under the same name.
-- It can change only while the student is marked detained (held back): they are not promoted, and the admin picks their new division.
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS detained boolean NOT NULL DEFAULT false;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS detained_at timestamptz;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS detained_note text CHECK (detained_note IS NULL OR length(detained_note) <= 200);
CREATE INDEX IF NOT EXISTS student_profiles_detained_idx ON student_profiles (dept_id, semester) WHERE detained;
-- ==== DIVISION LOCK MODULE (END) ====

-- ==== PROMOTION MODULE (BEGIN) — idempotent, also shipped as database/migrations/017_promotion.sql ====
-- The admin promotes one class (department + semester) when its final results are out; every decision is kept.
CREATE TABLE IF NOT EXISTS promotion_settings (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  max_failed smallint NOT NULL DEFAULT 2 CHECK (max_failed BETWEEN 0 AND 20)   -- more uncleared failed subjects than this = detain
);
INSERT INTO promotion_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS promotions (
  id            bigserial PRIMARY KEY,
  student_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_semester smallint NOT NULL,
  to_semester   smallint NOT NULL,
  action        text NOT NULL CHECK (action IN ('promoted','graduated','detained','demoted')),
  failed        text[] NOT NULL DEFAULT '{}',
  spi           numeric(4,2),
  reason        text CHECK (reason IS NULL OR length(reason) <= 200),
  decided_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  seen_at       timestamptz                                                     -- when the student dismissed the notice
);
CREATE INDEX IF NOT EXISTS promotions_student_idx ON promotions (student_id, id DESC);
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS graduated_at timestamptz;
-- ==== PROMOTION MODULE (END) ====

-- ====================== DEMO DATA (password: Demo@12345) ======================
-- Demo dataset appended to college_portal_no_demo.sql by scripts/build-demo-sql.mjs
-- All demo accounts share the password  Demo@12345   (hash injected at build time)
BEGIN;

UPDATE site_settings SET value = '{"collegeName":"Northfield Institute of Technology","shortName":"NIT","tagline":"Excellence in Engineering Education","portalTitle":"NIT Campus Portal","logoUrl":"","faviconUrl":""}' WHERE key='branding';
UPDATE site_settings SET value = '{"headline":"Welcome to NIT Campus","subheadline":"Sign in with your enrollment number, employee ID or email.","bannerUrl":"","announcement":"End-semester exam seating plans are now live in the Student portal.","announcementEnabled":true}' WHERE key='login';

INSERT INTO departments (code, name) VALUES
 ('CSE','Computer Science & Engineering'),
 ('ECE','Electronics & Communication'),
 ('ME','Mechanical Engineering');

INSERT INTO cabins (name, building, floor)
SELECT 'C-' || (100 + g), 'Faculty Block ' || (CASE WHEN g <= 5 THEN 'A' ELSE 'B' END), ((g - 1) % 3 + 1)::text
FROM generate_series(1, 9) g;

-- Admin + accountant
INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at) VALUES
 ('admin',      'admin', 'admin@demo.college.edu', 'Dr. Meera Kapoor', '9000000001', '$2a$10$L6rcG8CNCOPYE8YQDqhaN.mTNoJanO0tFtDWu9Se6yRrWV2RICA0y', false, 'active', now()),
 ('accountant', 'acc01', 'accounts@demo.college.edu', 'Rohan Deshmukh', '9000000002', '$2a$10$L6rcG8CNCOPYE8YQDqhaN.mTNoJanO0tFtDWu9Se6yRrWV2RICA0y', false, 'active', now());

-- 9 professors (3 per department)
INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at)
SELECT 'professor', 'EMP' || (1000 + g), 'prof' || g || '@demo.college.edu',
       (ARRAY['Dr. Anil Sharma','Prof. Kavita Rao','Dr. Suresh Iyer','Dr. Neha Gupta','Prof. Imran Sheikh','Dr. Lakshmi Nair','Prof. Vikram Singh','Dr. Pooja Mehta','Prof. Arjun Reddy'])[g],
       '90000001' || lpad(g::text, 2, '0'), '$2a$10$L6rcG8CNCOPYE8YQDqhaN.mTNoJanO0tFtDWu9Se6yRrWV2RICA0y', false, 'active', now()
FROM generate_series(1, 9) g;
SELECT setval('employee_seq', 1010);

INSERT INTO professor_profiles (user_id, dept_id, designation, cabin_id)
SELECT u.id, ((n - 1) / 3) + 1, (ARRAY['Professor','Associate Professor','Assistant Professor'])[((n - 1) % 3) + 1], n
FROM (SELECT id, row_number() OVER (ORDER BY login_id) n FROM users WHERE role = 'professor') u;

-- Cabin hours: Mon, Wed, Thu 10-12 and Tue/Fri 14-16
INSERT INTO cabin_hours (professor_id, weekday, start_time, end_time)
SELECT u.id, d.wd, d.s::time, d.e::time
FROM users u,
     (VALUES (1,'10:00','12:00'),(3,'10:00','12:00'),(4,'10:00','12:00'),(2,'14:00','16:00'),(5,'14:00','16:00')) AS d(wd, s, e)
WHERE u.role = 'professor';

-- Subjects (3 depts: sem 3 x4, sem 5 x3)
INSERT INTO subjects (dept_id, code, name, semester, credits, professor_id)
SELECT d.id, v.code, v.name, v.sem, v.cr,
       (SELECT id FROM users WHERE login_id = 'EMP' || (1000 + ((d.id - 1) * 3 + v.p)))
FROM (VALUES
 ('CSE','CS301','Data Structures',3,4,1),('CSE','CS302','Database Systems',3,4,2),('CSE','CS303','Operating Systems',3,3,3),('CSE','CS304','Discrete Mathematics',3,3,1),
 ('CSE','CS501','Computer Networks',5,4,2),('CSE','CS502','Machine Learning',5,4,3),('CSE','CS503','Software Engineering',5,3,1),
 ('ECE','EC301','Signals & Systems',3,4,1),('ECE','EC302','Analog Circuits',3,4,2),('ECE','EC303','Digital Electronics',3,3,3),('ECE','EC304','Network Theory',3,3,1),
 ('ECE','EC501','VLSI Design',5,4,2),('ECE','EC502','Digital Communication',5,4,3),('ECE','EC503','Embedded Systems',5,3,1),
 ('ME','ME301','Thermodynamics',3,4,1),('ME','ME302','Fluid Mechanics',3,4,2),('ME','ME303','Strength of Materials',3,3,3),('ME','ME304','Manufacturing Processes',3,3,1),
 ('ME','ME501','Heat Transfer',5,4,2),('ME','ME502','Machine Design',5,4,3),('ME','ME503','CAD/CAM',5,3,1)
) AS v(dcode, code, name, sem, cr, p)
JOIN departments d ON d.code = v.dcode;

-- 90 students: 20 in sem 3 + 10 in sem 5 for each department
CREATE TEMP TABLE _stu AS
SELECT d.id AS dept_id, d.code AS dcode, g AS n,
       CASE WHEN g <= 20 THEN 3 ELSE 5 END AS sem,
       CASE WHEN g <= 20 THEN 2024 ELSE 2023 END AS batch,
       row_number() OVER (ORDER BY d.id, g) AS rn
FROM departments d, generate_series(1, 30) g;

INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at)
SELECT 'student', (right(batch::text, 2) || dcode || lpad(n::text, 4, '0')), lower(right(batch::text, 2) || dcode || lpad(n::text, 4, '0')) || '@students.demo.college.edu',
       (ARRAY['Aarav','Vivaan','Aditya','Ishaan','Riya','Ananya','Diya','Saanvi','Kabir','Arnav','Meera','Nisha','Rahul','Priya','Karan','Sneha','Rohit','Tanvi','Yash','Pooja'])[(rn % 20) + 1]
       || ' ' ||
       (ARRAY['Patel','Sharma','Verma','Nair','Reddy','Iyer','Khan','Singh','Gupta','Joshi','Mehta','Das','Kulkarni','Bose','Menon'])[(rn % 15) + 1],
       '98000' || lpad(rn::text, 5, '0'), '$2a$10$L6rcG8CNCOPYE8YQDqhaN.mTNoJanO0tFtDWu9Se6yRrWV2RICA0y', false, 'active', now()
FROM _stu;

INSERT INTO student_profiles (user_id, enrollment_no, dept_id, semester, batch_year, dob, guardian_name, guardian_phone, address, blood_group)
SELECT u.id, u.login_id, s.dept_id, s.sem, s.batch, date '2005-01-01' + (s.rn * 11 % 700)::int,
       'Guardian of ' || split_part(u.full_name, ' ', 2), '97000' || lpad(s.rn::text, 5, '0'),
       (s.rn * 7 % 90 + 1) || ', Campus Road, University Town',
       (ARRAY['A+','B+','O+','AB+','O-','A-'])[(s.rn % 6) + 1]
FROM _stu s JOIN users u ON u.login_id = (right(s.batch::text, 2) || s.dcode || lpad(s.n::text, 4, '0'));

INSERT INTO enrollment_counters (dept_id, year, last_seq)
SELECT dept_id, batch, count(*) FROM _stu GROUP BY dept_id, batch;

-- Attendance: every weekday over the last 28 days, slot 1, deterministic ~82% presence
INSERT INTO attendance_sessions (subject_id, professor_id, session_date, slot)
SELECT s.id, s.professor_id, d::date, 1
FROM subjects s, generate_series(current_date - 28, current_date - 1, interval '1 day') d
WHERE extract(isodow FROM d) < 6 AND s.professor_id IS NOT NULL;

INSERT INTO attendance_records (session_id, student_id, status)
SELECT a.id, sp.user_id,
       CASE WHEN abs(hashtext(sp.user_id::text || a.id::text)) % 100 < 80 THEN 'P'
            WHEN abs(hashtext(sp.user_id::text || a.id::text)) % 100 < 86 THEN 'L' ELSE 'A' END
FROM attendance_sessions a
JOIN subjects s ON s.id = a.subject_id
JOIN student_profiles sp ON sp.dept_id = s.dept_id AND sp.semester = s.semester;

-- Exams: published mid-term in the past, upcoming end-sem
INSERT INTO exams (name, subject_id, kind, exam_date, start_time, max_marks, published)
SELECT 'Mid-Sem', id, 'midterm', current_date - 14, '10:00', 30, true FROM subjects;
INSERT INTO exams (name, subject_id, kind, exam_date, start_time, max_marks, published)
SELECT 'University (Final) Exam', id, 'endsem', current_date + 10 + (row_number() OVER (PARTITION BY dept_id, semester ORDER BY code))::int * 2, '09:30', 70, false FROM subjects;

INSERT INTO marks (exam_id, student_id, marks)
SELECT e.id, sp.user_id, round((10 + abs(hashtext(sp.user_id::text || e.id::text)) % 20)::numeric, 1)
FROM exams e
JOIN subjects s ON s.id = e.subject_id
JOIN student_profiles sp ON sp.dept_id = s.dept_id AND sp.semester = s.semester
WHERE e.kind = 'midterm';

-- Halls + seating (spread across alternate columns) + invigilation duty
INSERT INTO exam_halls (name, rows_count, cols_count) VALUES
 ('Hall A (Main Block)', 6, 8), ('Hall B (Main Block)', 6, 8), ('Seminar Hall', 5, 10);

INSERT INTO seat_allocations (exam_id, hall_id, seat_row, seat_col, student_id)
SELECT e.id, (SELECT id FROM exam_halls WHERE name = 'Hall A (Main Block)'),
       ((r.i * 2) / 8) + 1, ((r.i * 2) % 8) + 1, r.user_id
FROM exams e
JOIN subjects s ON s.id = e.subject_id
JOIN LATERAL (
  SELECT sp.user_id, (row_number() OVER (ORDER BY sp.enrollment_no) - 1)::int AS i
  FROM student_profiles sp WHERE sp.dept_id = s.dept_id AND sp.semester = s.semester
) r ON true
WHERE e.kind = 'endsem' AND r.i < 24;

INSERT INTO exam_duties (exam_id, hall_id, professor_id)
SELECT e.id, (SELECT id FROM exam_halls WHERE name = 'Hall A (Main Block)'),
       (SELECT id FROM users WHERE login_id = 'EMP' || (1000 + ((s.dept_id) % 3) * 3 + 1 + ((e.id % 3))))
FROM exams e JOIN subjects s ON s.id = e.subject_id WHERE e.kind = 'endsem'
ON CONFLICT DO NOTHING;

-- Fees: tuition + lab fee per cohort, partly paid
INSERT INTO fee_structures (name, dept_id, semester, amount, due_date, created_by)
SELECT n.name, d.id, sem.s, n.amt, current_date + n.off, (SELECT id FROM users WHERE login_id = 'acc01')
FROM departments d, (VALUES (3), (5)) AS sem(s),
     (VALUES ('Tuition Fee', 60000, 20), ('Lab & Library Fee', 5000, -5)) AS n(name, amt, off);

INSERT INTO fee_invoices (student_id, structure_id, amount, due_date)
SELECT sp.user_id, f.id, f.amount, f.due_date
FROM fee_structures f JOIN student_profiles sp ON sp.dept_id = f.dept_id AND sp.semester = f.semester;

INSERT INTO payments (invoice_id, amount, mode, reference, collected_by, verified, verified_by, verified_at)
SELECT i.id,
       CASE WHEN abs(hashtext(i.id::text)) % 10 < 4 THEN i.amount ELSE round(i.amount / 2) END,
       (ARRAY['cash','upi','card','online'])[(abs(hashtext(i.id::text)) % 4) + 1],
       'DEMO-' || i.id,
       (SELECT id FROM users WHERE login_id = 'acc01'), (i.id % 2 = 0),
       CASE WHEN i.id % 2 = 0 THEN (SELECT id FROM users WHERE login_id = 'acc01') END,
       CASE WHEN i.id % 2 = 0 THEN now() END
FROM fee_invoices i WHERE abs(hashtext(i.id::text)) % 10 < 7;

UPDATE fee_invoices i SET paid_amount = p.total
FROM (SELECT invoice_id, sum(amount) total FROM payments GROUP BY invoice_id) p WHERE p.invoice_id = i.id;

DROP TABLE _stu;

-- ---- Staff: ranks, seniority-based salaries, yearly increments, last month's payroll (demo) ----
-- Pay = rank's entry salary compounded by the yearly increment for every completed year of service, so the
-- recently joined earn less and 10-20 year veterans earn more.
INSERT INTO faculty_ranks (name, staff_type, level, is_head, base_salary, hra_percent, da_percent, increment_percent) VALUES
 ('Lecturer (Junior)',          'faculty', 1, false,  32000, 20, 10, 3),
 ('Assistant Professor',        'faculty', 2, false,  45000, 20, 10, 3),
 ('Associate Professor',        'faculty', 3, false,  65000, 20, 10, 3),
 ('Senior Professor',           'faculty', 4, false,  80000, 20, 10, 3),
 ('Head of Department (HOD)',   'faculty', 5, true,   95000, 25, 10, 3),
 ('Dean',                       'faculty', 6, false, 115000, 25, 10, 3),
 ('Lab Assistant (Junior)',     'lab',     1, false,  18000, 15, 10, 3),
 ('Senior Lab Assistant',       'lab',     2, false,  22000, 15, 10, 3),
 ('Lab In-charge',              'lab',     3, false,  28000, 15, 10, 3);

-- 6 lab assistants (2 per department): LAB1001.. senior & junior
INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at)
SELECT 'lab_assistant', 'LAB' || (1000 + g), 'lab' || g || '@demo.college.edu',
       (ARRAY['Ramesh Yadav','Sunita Patil','Mahesh Kulkarni','Deepa Joshi','Ganesh Pawar','Anita Shinde'])[g], '9100000' || lpad(g::text, 3, '0'), '$2a$10$L6rcG8CNCOPYE8YQDqhaN.mTNoJanO0tFtDWu9Se6yRrWV2RICA0y', false, 'active', now()
FROM generate_series(1, 6) g;
INSERT INTO lab_assistant_profiles (user_id, dept_id, rank_id, designation, joining_date)
SELECT u.id, ((g - 1) / 2) + 1, r.id, r.name,
       current_date - ((CASE WHEN g % 2 = 1 THEN 16 - g / 2 ELSE 1 + g / 3 END) * 365 + 40)::int
FROM (SELECT id, row_number() OVER (ORDER BY login_id) g FROM users WHERE role = 'lab_assistant') u
JOIN faculty_ranks r ON r.name = CASE WHEN u.g % 2 = 1 THEN 'Senior Lab Assistant' ELSE 'Lab Assistant (Junior)' END;

-- Faculty: per department  1st = HOD (18-20 yrs), 2nd = Senior Professor (11-15 yrs), 3rd = Assistant Professor (1-3 yrs, recently joined)
UPDATE professor_profiles pp SET rank_id = r.id, designation = r.name,
       joining_date = current_date - ((CASE x.n WHEN 1 THEN 21 - x.dept_id WHEN 2 THEN 17 - 2 * x.dept_id ELSE x.dept_id END) * 365 + 20)::int
FROM (SELECT p.user_id, p.dept_id, row_number() OVER (PARTITION BY p.dept_id ORDER BY u.login_id) AS n FROM professor_profiles p JOIN users u ON u.id = p.user_id) x, faculty_ranks r
WHERE pp.user_id = x.user_id AND r.name = CASE x.n WHEN 1 THEN 'Head of Department (HOD)' WHEN 2 THEN 'Senior Professor' ELSE 'Assistant Professor' END;

-- Salary now = entry scale × (1 + increment)^completed years
CREATE TEMP TABLE _staff AS
SELECT sd.user_id, sd.joining_date, r.name AS rank_name, r.base_salary, r.hra_percent, r.da_percent, r.increment_percent,
       (extract(year FROM age(current_date, sd.joining_date)))::int AS years, 2000::numeric AS other_allow,
       CASE WHEN r.level >= 4 THEN 10 ELSE 5 END AS tax_pct
FROM staff_directory sd JOIN faculty_ranks r ON r.id = sd.rank_id;

INSERT INTO salary_structures (professor_id, basic, hra, da, other_allowance, pf_percent, tax_percent, other_deduction, updated_by)
SELECT user_id, round(base_salary * power(1 + increment_percent / 100, years), 2),
       round(base_salary * power(1 + increment_percent / 100, years) * hra_percent / 100, 2),
       round(base_salary * power(1 + increment_percent / 100, years) * da_percent / 100, 2), other_allow, 12, tax_pct, 0, (SELECT id FROM users WHERE login_id = 'admin')
FROM _staff;

-- Year-by-year history: joining salary, then one increment per completed year
INSERT INTO salary_revisions (professor_id, old_values, new_values, reason, changed_by, created_at)
SELECT s.user_id,
       CASE WHEN k = 0 THEN NULL ELSE jsonb_build_object('basic', round(s.base_salary * power(1 + s.increment_percent / 100, k - 1), 2)) END,
       jsonb_build_object('basic', round(s.base_salary * power(1 + s.increment_percent / 100, k), 2)),
       CASE WHEN k = 0 THEN 'Joined as ' || s.rank_name ELSE 'Annual increment ' || (extract(year FROM s.joining_date)::int + k) || ' (+' || s.increment_percent || '%)' END,
       (SELECT id FROM users WHERE login_id = 'admin'), s.joining_date + (k || ' years')::interval
FROM _staff s, LATERAL generate_series(0, s.years) k;

INSERT INTO payroll_runs (month, status, created_by, closed_at) VALUES (to_char(current_date - interval '1 month', 'YYYY-MM'), 'closed', (SELECT id FROM users WHERE login_id='acc01'), now());
INSERT INTO payslips (run_id, professor_id, rank_name, basic, hra, da, other_allowance, pf, tax, other_deduction, pf_percent, tax_percent, gross, deductions, net, status, paid_at, paid_by, payment_mode, reference)
SELECT (SELECT max(id) FROM payroll_runs), s.professor_id, r.name, s.basic, s.hra, s.da, s.other_allowance,
       round(s.basic * s.pf_percent / 100, 2), round((s.basic + s.hra + s.da + s.other_allowance) * s.tax_percent / 100, 2), s.other_deduction, s.pf_percent, s.tax_percent,
       s.basic + s.hra + s.da + s.other_allowance,
       round(s.basic * s.pf_percent / 100, 2) + round((s.basic + s.hra + s.da + s.other_allowance) * s.tax_percent / 100, 2) + s.other_deduction,
       (s.basic + s.hra + s.da + s.other_allowance) - (round(s.basic * s.pf_percent / 100, 2) + round((s.basic + s.hra + s.da + s.other_allowance) * s.tax_percent / 100, 2) + s.other_deduction),
       'paid', now() - interval '3 days', (SELECT id FROM users WHERE login_id='acc01'), 'bank_transfer', 'NEFT-DEMO-' || substr(s.professor_id::text, 1, 6)
FROM salary_structures s JOIN staff_directory sd ON sd.user_id = s.professor_id JOIN faculty_ranks r ON r.id = sd.rank_id;
INSERT INTO increment_cycles (name, effective_date, auto_apply) VALUES ('Annual Increment ' || (extract(year FROM current_date)::int + 1), make_date(extract(year FROM current_date)::int + 1, 4, 1), true);
DROP TABLE _staff;

-- ---- Fee templates & upcoming semester (demo) ----
INSERT INTO fee_templates (name, dept_id, semester, amount, due_days) VALUES ('Tuition Fee', NULL, NULL, 60000, 30), ('Lab & Library Fee', NULL, NULL, 5000, 15);
INSERT INTO academic_terms (name, start_date, auto_start, promote_students, max_semester) VALUES ('Even Semester 2027', DATE '2027-01-05', true, true, 8);

-- ---- Timetable demo data ----
UPDATE subjects SET weekly_periods = LEAST(credits::int, 4);
INSERT INTO rooms (name, capacity) SELECT 'Room ' || (100 + g), 70 FROM generate_series(1, 14) g;
INSERT INTO divisions (dept_id, semester, name) SELECT d.id, s.sem, v.n FROM departments d, (VALUES (3), (5)) s(sem), (VALUES ('A'), ('B')) v(n);
UPDATE student_profiles sp SET division_id = x.div_id
FROM (SELECT sp2.user_id, dv.id AS div_id
        FROM (SELECT user_id, dept_id, semester, row_number() OVER (PARTITION BY dept_id, semester ORDER BY enrollment_no) rn FROM student_profiles) sp2
        JOIN divisions dv ON dv.dept_id = sp2.dept_id AND dv.semester = sp2.semester AND dv.name = CASE WHEN sp2.rn % 2 = 1 THEN 'A' ELSE 'B' END) x
WHERE sp.user_id = x.user_id;
-- EMP1002 teaches only 09:00-13:00 (Mon-Fri); EMP1004 is off on Fridays
INSERT INTO professor_availability (professor_id, weekday, start_time, end_time)
SELECT u.id, d, '09:00', '13:00' FROM users u, generate_series(1, 5) d WHERE u.login_id = 'EMP1002';
INSERT INTO professor_availability (professor_id, weekday, start_time, end_time)
SELECT u.id, d, '09:00', '15:30' FROM users u, generate_series(1, 4) d WHERE u.login_id = 'EMP1004';
-- EMP1001 may manage CSE timetables
INSERT INTO timetable_permissions (professor_id, dept_id, granted_by)
SELECT p.id, d.id, a.id FROM users p, departments d, users a WHERE p.login_id = 'EMP1001' AND d.code = 'CSE' AND a.login_id = 'admin';
-- ---- Programs, electives, registration (demo) ----
INSERT INTO programs (dept_id, code, name, duration_semesters, total_credits) SELECT id, 'BT-' || code, 'B.Tech ' || name, 8, 160 FROM departments;
UPDATE student_profiles sp SET program_id = (SELECT p.id FROM programs p WHERE p.dept_id = sp.dept_id);
UPDATE student_profiles sp SET gender = CASE WHEN split_part(u.full_name, ' ', 1) IN ('Riya','Ananya','Diya','Saanvi','Meera','Nisha','Priya','Sneha','Tanvi','Pooja') THEN 'female' ELSE 'male' END
  FROM users u WHERE u.id = sp.user_id;
INSERT INTO subjects (dept_id, code, name, semester, credits, professor_id, kind, max_seats, weekly_periods)
SELECT d.id, v.code, v.name, 5, 3, (SELECT id FROM users WHERE login_id = 'EMP' || (1000 + ((d.id - 1) * 3 + v.p))), 'elective', v.seats, 0
FROM (VALUES ('CSE','CS5E1','Cloud Computing',1,6),('CSE','CS5E2','Advanced Machine Learning',3,8),('ECE','EC5E1','IoT Systems',1,6),('ECE','EC5E2','Advanced Embedded Systems',3,8),
             ('ME','ME5E1','Robotics',1,6),('ME','ME5E2','Advanced CAD/CAM',3,8)) AS v(dcode, code, name, p, seats)
JOIN departments d ON d.code = v.dcode;
INSERT INTO subject_prerequisites (subject_id, requires_id)
SELECT e.id, c.id FROM (VALUES ('CS5E2','CS502'),('EC5E2','EC503'),('ME5E2','ME503')) v(e, c) JOIN subjects e ON e.code = v.e JOIN subjects c ON c.code = v.c;
INSERT INTO registration_windows (name, dept_id, semester, opens_at, closes_at, min_credits, max_credits, created_by)
VALUES ('Semester 5 electives', NULL, 5, now() - interval '1 day', now() + interval '30 days', 3, 6, (SELECT id FROM users WHERE login_id = 'admin'));
-- first 6 CSE semester-5 students already hold the 6 seats of Cloud Computing
INSERT INTO registrations (student_id, subject_id, window_id, status)
SELECT x.user_id, (SELECT id FROM subjects WHERE code = 'CS5E1'), 1, 'registered'
FROM (SELECT sp.user_id FROM student_profiles sp JOIN departments d ON d.id = sp.dept_id WHERE d.code = 'CSE' AND sp.semester = 5 ORDER BY sp.enrollment_no LIMIT 6) x;
-- a pending absence for next Monday (substitute-teacher demo)
INSERT INTO absences (professor_id, date_from, date_to, reason)
SELECT id, (date_trunc('week', current_date) + interval '7 days')::date, (date_trunc('week', current_date) + interval '7 days')::date, 'Conference travel' FROM users WHERE login_id = 'EMP1002';

-- ---- Parents ----
INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at)
SELECT 'parent', 'PAR' || (1000 + g), 'parent' || g || '@demo.college.edu', (ARRAY['Mr. Rakesh Patel','Mrs. Sunita Sharma','Mr. Anand Verma','Mrs. Lata Nair','Mr. Suresh Reddy'])[g], '9500000' || lpad(g::text, 3, '0'), '$2a$10$L6rcG8CNCOPYE8YQDqhaN.mTNoJanO0tFtDWu9Se6yRrWV2RICA0y', false, 'active', now()
FROM generate_series(1, 5) g;
INSERT INTO parent_links (parent_id, student_id, relation)
SELECT p.id, s.user_id, CASE WHEN p.full_name LIKE 'Mrs.%' THEN 'mother' ELSE 'father' END
FROM (SELECT id, full_name, row_number() OVER (ORDER BY login_id) n FROM users WHERE role = 'parent') p
JOIN (SELECT sp.user_id, row_number() OVER (ORDER BY sp.enrollment_no) n FROM student_profiles sp JOIN departments d ON d.id = sp.dept_id WHERE d.code = 'CSE' AND sp.semester = 3) s ON s.n = p.n;
-- the first parent also follows a second child
INSERT INTO parent_links (parent_id, student_id, relation)
SELECT (SELECT id FROM users WHERE login_id = 'PAR1001'), sp.user_id, 'father' FROM student_profiles sp JOIN departments d ON d.id = sp.dept_id WHERE d.code = 'ECE' AND sp.semester = 5 ORDER BY sp.enrollment_no LIMIT 1;

-- ---- Desk staff (admin-granted access) ----
INSERT INTO module_access (user_id, module, granted_by)
SELECT u.id, v.m, (SELECT id FROM users WHERE login_id = 'admin') FROM (VALUES ('LAB1001','library'),('LAB1002','transport'),('acc01','hostel'),('EMP1002','placement')) v(l, m) JOIN users u ON u.login_id = v.l;

-- ---- Hostel ----
INSERT INTO hostels (name, gender, fee_per_semester, warden_note) VALUES ('Boys Hostel A', 'male', 40000, 'Warden: Mr. K. Desai'), ('Girls Hostel B', 'female', 42000, 'Warden: Mrs. R. Menon');
INSERT INTO hostel_rooms (hostel_id, room_no, capacity)
SELECT h.id, left(h.name, 1) || substr(h.name, position(' ' in h.name) + 1, 0) || (CASE WHEN h.gender = 'male' THEN 'A' ELSE 'B' END) || '-' || (100 + g), 3 FROM hostels h, generate_series(1, 6) g;
INSERT INTO hostel_allocations (student_id, room_id)
SELECT x.user_id, (SELECT r.id FROM hostel_rooms r WHERE r.hostel_id = x.hid ORDER BY r.room_no LIMIT 1 OFFSET (x.n - 1) / 3)
FROM (SELECT sp.user_id, h.id AS hid, row_number() OVER (PARTITION BY sp.gender ORDER BY sp.enrollment_no) n
        FROM student_profiles sp JOIN hostels h ON h.gender = sp.gender WHERE sp.semester = 3) x WHERE x.n <= 5;
INSERT INTO hostel_requests (student_id, hostel_id, note)
SELECT sp.user_id, (SELECT id FROM hostels WHERE gender = 'male'), 'Prefer ground floor' FROM student_profiles sp
WHERE sp.gender = 'male' AND sp.semester = 5 AND NOT EXISTS (SELECT 1 FROM hostel_allocations a WHERE a.student_id = sp.user_id) ORDER BY sp.enrollment_no LIMIT 1;

-- ---- Library ----
INSERT INTO books (isbn, title, author, category, shelf, copies) VALUES
 ('9780262046305', 'Introduction to Algorithms', 'Cormen, Leiserson, Rivest, Stein', 'Computer Science', 'CS-A1', 4),
 ('9780136042594', 'Artificial Intelligence: A Modern Approach', 'Russell & Norvig', 'Computer Science', 'CS-A2', 2),
 ('9781119800361', 'Operating System Concepts', 'Silberschatz, Galvin, Gagne', 'Computer Science', 'CS-B1', 3),
 ('9780133594140', 'Database System Concepts', 'Silberschatz, Korth, Sudarshan', 'Computer Science', 'CS-B2', 3),
 ('9780136006626', 'Computer Networking: A Top-Down Approach', 'Kurose & Ross', 'Computer Science', 'CS-C1', 2),
 ('9780132431385', 'Clean Code', 'Robert C. Martin', 'Computer Science', 'CS-C2', 2),
 ('9780470458211', 'Signals and Systems', 'Oppenheim & Willsky', 'Electronics', 'EC-A1', 3),
 ('9780195136050', 'Microelectronic Circuits', 'Sedra & Smith', 'Electronics', 'EC-A2', 3),
 ('9780072551440', 'Digital Design', 'M. Morris Mano', 'Electronics', 'EC-B1', 3),
 ('9780073398228', 'Thermodynamics: An Engineering Approach', 'Cengel & Boles', 'Mechanical', 'ME-A1', 3),
 ('9780073398273', 'Fluid Mechanics', 'Cengel & Cimbala', 'Mechanical', 'ME-A2', 2),
 ('9780073398204', 'Heat and Mass Transfer', 'Cengel & Ghajar', 'Mechanical', 'ME-B1', 2),
 ('9780071781374', 'Shigley''s Mechanical Engineering Design', 'Budynas & Nisbett', 'Mechanical', 'ME-B2', 2),
 ('9780321982384', 'Discrete Mathematics and Its Applications', 'Kenneth Rosen', 'Mathematics', 'MA-A1', 4);
INSERT INTO book_loans (book_id, user_id, issued_on, due_on, returned_on, fine, issued_by)
SELECT b.id, u.id, current_date - v.ago, current_date - v.ago + 14, CASE WHEN v.ret THEN current_date - v.ago + 10 END, 0, (SELECT id FROM users WHERE login_id = 'LAB1001')
FROM (VALUES (1, '24CSE0001', 40, false), (3, '24CSE0002', 40, false), (4, '24CSE0003', 6, false), (2, '24CSE0004', 3, false), (7, '24ECE0001', 9, false), (5, '24CSE0005', 30, true)) v(bk, login, ago, ret)
JOIN books b ON b.id = v.bk JOIN users u ON u.login_id = v.login;

-- ---- Transport ----
INSERT INTO transport_routes (name, vehicle_no, driver_name, driver_phone, capacity, fee_per_semester) VALUES
 ('Route 1 — City Centre', 'MH-12-AB-1101', 'Ramesh Kale', '9811100001', 30, 12000),
 ('Route 2 — North Suburbs', 'MH-12-AB-2202', 'Sunil Jadhav', '9811100002', 30, 10000),
 ('Route 3 — Railway Station', 'MH-12-AB-3303', 'Imran Shaikh', '9811100003', 25, 8000);
INSERT INTO route_stops (route_id, seq, name, pickup_time)
SELECT r.id, v.seq, v.name, v.t::time FROM transport_routes r JOIN (VALUES
 ('Route 1 — City Centre', 1, 'Central Bus Stand', '07:10'), ('Route 1 — City Centre', 2, 'Market Square', '07:25'), ('Route 1 — City Centre', 3, 'Lake View Circle', '07:40'), ('Route 1 — City Centre', 4, 'Campus Main Gate', '08:15'),
 ('Route 2 — North Suburbs', 1, 'Green Park', '07:00'), ('Route 2 — North Suburbs', 2, 'Temple Road', '07:20'), ('Route 2 — North Suburbs', 3, 'Campus Main Gate', '08:10'),
 ('Route 3 — Railway Station', 1, 'Railway Station', '07:30'), ('Route 3 — Railway Station', 2, 'Old Town', '07:45'), ('Route 3 — Railway Station', 3, 'Campus Main Gate', '08:20')) v(rn, seq, name, t) ON v.rn = r.name;
INSERT INTO transport_passes (student_id, route_id, stop_id)
SELECT x.user_id, (SELECT id FROM transport_routes ORDER BY id LIMIT 1 OFFSET (x.n % 3)), (SELECT s.id FROM route_stops s WHERE s.route_id = (SELECT id FROM transport_routes ORDER BY id LIMIT 1 OFFSET (x.n % 3)) AND s.seq = 1)
FROM (SELECT sp.user_id, row_number() OVER (ORDER BY sp.enrollment_no) n FROM student_profiles sp WHERE sp.semester = 5 AND sp.dept_id = (SELECT id FROM departments WHERE code = 'ECE')) x WHERE x.n <= 6;

-- ---- Placements ----
INSERT INTO companies (name, website, description) VALUES
 ('TechNova Solutions', 'https://technova.example', 'Product engineering and cloud services'), ('InfraCore Pvt Ltd', 'https://infracore.example', 'Core electronics and embedded systems'),
 ('Quantum Robotics', 'https://qrobotics.example', 'Industrial automation'), ('Metro Analytics', 'https://metroanalytics.example', 'Data and AI consulting');
INSERT INTO placement_drives (company_id, title, description, ctc_lpa, location, min_cgpa, min_attendance, max_backlogs, min_semester, dept_ids, deadline, drive_date, created_by)
SELECT c.id, v.title, v.descr, v.ctc, v.loc, v.cg, v.att, v.bl, v.sem, v.depts, now() + v.dl, current_date + v.dd, (SELECT id FROM users WHERE login_id = 'EMP1002')
FROM (VALUES
 ('TechNova Solutions', 'Software Engineer', 'Full-stack and cloud roles. Written test + 2 interviews.', 8.5, 'Pune', 6.0, 70, 1, 5, (SELECT array_agg(id) FROM departments WHERE code = 'CSE'), interval '20 days', 28),
 ('InfraCore Pvt Ltd', 'Embedded Engineer Trainee', 'Firmware and hardware bring-up.', 6.0, 'Bengaluru', 5.5, 70, 2, 5, (SELECT array_agg(id) FROM departments WHERE code IN ('ECE')), interval '15 days', 24),
 ('Quantum Robotics', 'Automation Engineer', 'PLC, robotics and CAD/CAM.', 7.0, 'Chennai', 6.5, 75, 0, 5, (SELECT array_agg(id) FROM departments WHERE code IN ('ME','ECE')), interval '25 days', 35),
 ('Metro Analytics', 'Data Analyst', 'Open to all branches. Aptitude + case study.', 7.5, 'Remote', 7.5, 80, 0, 5, ARRAY[]::int[], interval '10 days', 21),
 ('TechNova Solutions', 'Campus Internship', 'Summer internship (closed).', 3.0, 'Pune', 0, 0, 5, 3, ARRAY[]::int[], interval '-5 days', -2)
) v(cn, title, descr, ctc, loc, cg, att, bl, sem, depts, dl, dd) JOIN companies c ON c.name = v.cn;
UPDATE placement_drives SET status = 'closed' WHERE deadline < now();
INSERT INTO placement_applications (drive_id, student_id, status)
SELECT 1, sp.user_id, (ARRAY['applied','shortlisted','interviewed','selected','applied','rejected'])[((row_number() OVER (ORDER BY sp.enrollment_no) - 1) % 6) + 1]
FROM student_profiles sp JOIN departments d ON d.id = sp.dept_id WHERE d.code = 'CSE' AND sp.semester = 5 ORDER BY sp.enrollment_no LIMIT 6;

-- ---- Division-wise teachers: division A keeps the default professor, division B is taught by the department's next professor ----
INSERT INTO subject_division_professors (subject_id, division_id, professor_id, assigned_by)
SELECT s.id, dv.id, nx.next_id, (SELECT id FROM users WHERE login_id = 'admin')
FROM subjects s
JOIN divisions dv ON dv.dept_id = s.dept_id AND dv.semester = s.semester AND dv.name = 'B'
JOIN (SELECT r.user_id, r.dept_id, n.user_id AS next_id
        FROM (SELECT pp.user_id, pp.dept_id, row_number() OVER (PARTITION BY pp.dept_id ORDER BY u.login_id) AS rn, count(*) OVER (PARTITION BY pp.dept_id) AS cnt
                FROM professor_profiles pp JOIN users u ON u.id = pp.user_id) r
        JOIN (SELECT pp.user_id, pp.dept_id, row_number() OVER (PARTITION BY pp.dept_id ORDER BY u.login_id) AS rn
                FROM professor_profiles pp JOIN users u ON u.id = pp.user_id) n ON n.dept_id = r.dept_id AND n.rn = (r.rn % r.cnt) + 1) nx
  ON nx.user_id = s.professor_id AND nx.dept_id = s.dept_id
WHERE s.kind = 'core';

-- ---- Class teachers (mentors): one professor of the department per division; a pending information request as a demo ----
UPDATE divisions dv SET mentor_id = (
  SELECT p.user_id FROM (SELECT pp.user_id, row_number() OVER (ORDER BY u.login_id) AS rn FROM professor_profiles pp JOIN users u ON u.id = pp.user_id WHERE pp.dept_id = dv.dept_id) p
   WHERE p.rn = ((dv.semester + ascii(dv.name)) % 3) + 1);
INSERT INTO student_info_requests (requester_id, student_id, division_id, fields, reason)
SELECT st.professor_id, sp.user_id, dv.id, ARRAY['contact','guardian'], 'Need to call the guardian about repeated absences in my subject'
FROM subject_teachers st JOIN divisions dv ON dv.id = st.division_id JOIN student_profiles sp ON sp.division_id = dv.id
WHERE dv.mentor_id IS NOT NULL AND st.professor_id <> dv.mentor_id ORDER BY dv.id, sp.enrollment_no LIMIT 1;

-- ---- Result structure demo: Mid-Sem 30 + University 70 + Practical 50 = 150 (semester 3 results are published) ----
UPDATE exams e SET exam_date = current_date - 6, published = true FROM subjects s WHERE s.id = e.subject_id AND e.kind = 'endsem' AND s.semester = 3;
INSERT INTO exams (name, subject_id, kind, exam_date, start_time, max_marks, published)
SELECT 'Practical', s.id, 'practical', current_date - 3, '10:00', 50, (s.semester = 3) FROM subjects s WHERE s.kind = 'core' AND s.credits >= 4;
INSERT INTO marks (exam_id, student_id, marks)
SELECT e.id, sp.user_id,
       CASE e.kind WHEN 'endsem' THEN 30 + abs(hashtext(sp.user_id::text || e.id::text || 'u')) % 41
                   ELSE 22 + abs(hashtext(sp.user_id::text || e.id::text || 'p')) % 29 END
FROM exams e JOIN subjects s ON s.id = e.subject_id JOIN student_profiles sp ON sp.dept_id = s.dept_id AND sp.semester = s.semester
WHERE s.semester = 3 AND e.kind IN ('endsem', 'practical');

-- ---- Academic history: students now in semester 3 already have semester 1 and 2 on record; semester-5 students have 1-4 ----
-- Every semester is its own set of subjects, exams and marks (past, published), so each student has a different record per semester.
-- (no current teacher and no weekly periods: these semesters are finished, so they never reach a timetable or a professor's class list)
INSERT INTO subjects (dept_id, code, name, semester, credits, professor_id, weekly_periods, taught_by)
SELECT d.id, v.code, v.name, v.sem, v.cr, NULL, 0, (SELECT id FROM users WHERE login_id = 'EMP' || (1000 + ((d.id - 1) * 3 + v.p)))
FROM (VALUES
 ('CSE','CS101','Programming in C',1,4,1),('CSE','CS102','Engineering Mathematics I',1,4,2),('CSE','CS103','Digital Logic',1,3,3),('CSE','CS104','Communication Skills',1,3,1),
 ('CSE','CS201','Object Oriented Programming',2,4,2),('CSE','CS202','Engineering Mathematics II',2,4,3),('CSE','CS203','Computer Organization',2,3,1),('CSE','CS204','Environmental Studies',2,3,2),
 ('CSE','CS401','Algorithms',4,4,3),('CSE','CS402','Theory of Computation',4,4,1),('CSE','CS403','Computer Architecture',4,3,2),('CSE','CS404','Probability & Statistics',4,3,3),
 ('ECE','EC101','Basic Electrical Engineering',1,4,1),('ECE','EC102','Engineering Mathematics I',1,4,2),('ECE','EC103','Engineering Physics',1,3,3),('ECE','EC104','Communication Skills',1,3,1),
 ('ECE','EC201','Electronic Devices',2,4,2),('ECE','EC202','Engineering Mathematics II',2,4,3),('ECE','EC203','Circuit Analysis',2,3,1),('ECE','EC204','Environmental Studies',2,3,2),
 ('ECE','EC401','Microprocessors',4,4,3),('ECE','EC402','Control Systems',4,4,1),('ECE','EC403','Electromagnetic Theory',4,3,2),('ECE','EC404','Probability & Random Processes',4,3,3),
 ('ME','ME101','Engineering Graphics',1,4,1),('ME','ME102','Engineering Mathematics I',1,4,2),('ME','ME103','Engineering Physics',1,3,3),('ME','ME104','Communication Skills',1,3,1),
 ('ME','ME201','Engineering Mechanics',2,4,2),('ME','ME202','Engineering Mathematics II',2,4,3),('ME','ME203','Material Science',2,3,1),('ME','ME204','Environmental Studies',2,3,2),
 ('ME','ME401','Kinematics of Machines',4,4,3),('ME','ME402','Applied Thermodynamics',4,4,1),('ME','ME403','Metrology',4,3,2),('ME','ME404','Industrial Engineering',4,3,3)
) AS v(dcode, code, name, sem, cr, p)
JOIN departments d ON d.code = v.dcode;

-- Exams of the past semesters (Mid-Sem 30, University (Final) 70, Practical 50 for 4-credit subjects), all published
INSERT INTO exams (name, subject_id, kind, exam_date, start_time, max_marks, published)
SELECT x.name, s.id, x.kind, current_date - (CASE s.semester WHEN 1 THEN 540 WHEN 2 THEN 360 ELSE 180 END) - x.off, '10:00', x.mx, true
FROM subjects s CROSS JOIN (VALUES ('Mid-Sem','midterm',30,30,4),('University (Final) Exam','endsem',70,0,4),('Practical','practical',50,-3,4)) AS x(name, kind, mx, off, mincr)
WHERE s.semester IN (1, 2, 4) AND s.kind = 'core' AND (x.kind <> 'practical' OR s.credits >= 4);

-- Marks for every student who has already passed through those semesters (varied but passing)
INSERT INTO marks (exam_id, student_id, marks)
SELECT e.id, sp.user_id,
       CASE e.kind WHEN 'midterm'  THEN 15 + abs(hashtext(sp.user_id::text || e.id::text || 'm')) % 15
                   WHEN 'endsem'   THEN 35 + abs(hashtext(sp.user_id::text || e.id::text || 'u')) % 36
                   ELSE                 28 + abs(hashtext(sp.user_id::text || e.id::text || 'p')) % 23 END
FROM exams e JOIN subjects s ON s.id = e.subject_id JOIN student_profiles sp ON sp.dept_id = s.dept_id AND sp.semester > s.semester
WHERE s.semester <= 4 AND s.kind = 'core'
ON CONFLICT (exam_id, student_id) DO NOTHING;

-- Each finished semester: its academic year, the division the student was in, and that year's class teacher
INSERT INTO student_semester_history (student_id, semester, academic_year, division_name, mentor_id)
SELECT sp.user_id, g, (sp.batch_year + (g - 1) / 2) || '-' || right((sp.batch_year + (g - 1) / 2 + 1)::text, 2),
       COALESCE((SELECT name FROM divisions WHERE id = sp.division_id), 'A'),
       (SELECT id FROM users WHERE login_id = 'EMP' || (1000 + ((sp.dept_id - 1) * 3 + 1 + ((g + abs(hashtext(sp.user_id::text)) % 3) % 3))))
FROM student_profiles sp CROSS JOIN LATERAL generate_series(1, sp.semester - 1) g
ON CONFLICT DO NOTHING;

-- ---- Semesters: every department has semesters 1-8; semester 5 has an elective choice (pick 1 of 2) ----
INSERT INTO semester_plans (dept_id, semester) SELECT d.id, g FROM departments d CROSS JOIN generate_series(1, 8) g ON CONFLICT DO NOTHING;
INSERT INTO elective_groups (dept_id, semester, name, pick_count) SELECT id, 5, 'Professional Elective I', 1 FROM departments ON CONFLICT DO NOTHING;
UPDATE subjects s SET group_id = g.id FROM elective_groups g WHERE g.dept_id = s.dept_id AND g.semester = s.semester AND s.kind = 'elective' AND s.semester = 5;

-- ---- Computer Engineering, 7th semester (modelled on the "Elective Data for 7th semester" sheet) ----
-- 9 divisions (A-G, P, Q), 647 students with the sheet's own names, enrolment numbers (23BECE30001 …) and elective choices
-- (Subject 1 = NLP or BT, Subject 2 = IP or DS). Only phones, dates of birth, guardians and addresses are generated.
INSERT INTO departments (code, name) VALUES ('CE', 'Computer Engineering');
INSERT INTO programs (dept_id, code, name, duration_semesters, total_credits) SELECT id, 'BE-CE', 'B.E. Computer Engineering', 8, 160 FROM departments WHERE code = 'CE';
INSERT INTO semester_plans (dept_id, semester) SELECT d.id, g FROM departments d CROSS JOIN generate_series(1, 8) g WHERE d.code = 'CE' ON CONFLICT DO NOTHING;
INSERT INTO rooms (name, capacity) SELECT 'CE Hall ' || g, 80 FROM generate_series(1, 9) g;

-- 9 faculty for the department (one class teacher per division), with seniority-based pay like everyone else
INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at)
SELECT 'professor', 'EMP' || (2000 + g), 'ceprof' || g || '@demo.college.edu',
       (ARRAY['Dr. Hemant Trivedi','Prof. Nirali Shah','Dr. Jignesh Pandya','Prof. Bhavna Desai','Dr. Kunal Raval','Prof. Mansi Joshi','Dr. Chirag Vyas','Prof. Hetal Amin','Dr. Parth Dave'])[g],
       '90000002' || lpad(g::text, 2, '0'), '$2a$10$L6rcG8CNCOPYE8YQDqhaN.mTNoJanO0tFtDWu9Se6yRrWV2RICA0y', false, 'active', now()
FROM generate_series(1, 9) g;
INSERT INTO professor_profiles (user_id, dept_id, designation, rank_id, joining_date)
SELECT u.id, (SELECT id FROM departments WHERE code = 'CE'), r.name, r.id,
       current_date - ((CASE x.n WHEN 1 THEN 19 WHEN 2 THEN 14 WHEN 3 THEN 12 WHEN 4 THEN 9 WHEN 5 THEN 7 ELSE x.n - 5 END) * 365 + 30)::int
FROM (SELECT id, login_id, row_number() OVER (ORDER BY login_id) n FROM users WHERE login_id LIKE 'EMP2%' AND role = 'professor') x
JOIN users u ON u.id = x.id
JOIN faculty_ranks r ON r.name = CASE WHEN x.n = 1 THEN 'Head of Department (HOD)' WHEN x.n <= 3 THEN 'Senior Professor' WHEN x.n <= 5 THEN 'Associate Professor' ELSE 'Assistant Professor' END;
INSERT INTO salary_structures (professor_id, basic, hra, da, other_allowance, pf_percent, tax_percent, other_deduction, updated_by)
SELECT sd.user_id, round(r.base_salary * power(1 + r.increment_percent / 100, y.years), 2),
       round(r.base_salary * power(1 + r.increment_percent / 100, y.years) * r.hra_percent / 100, 2),
       round(r.base_salary * power(1 + r.increment_percent / 100, y.years) * r.da_percent / 100, 2), 2000, 12, CASE WHEN r.level >= 4 THEN 10 ELSE 5 END, 0, (SELECT id FROM users WHERE login_id = 'admin')
FROM staff_directory sd JOIN faculty_ranks r ON r.id = sd.rank_id JOIN users u ON u.id = sd.user_id,
     LATERAL (SELECT extract(year FROM age(current_date, sd.joining_date))::int AS years) y
WHERE u.login_id LIKE 'EMP2%';
INSERT INTO payslips (run_id, professor_id, rank_name, basic, hra, da, other_allowance, pf, tax, other_deduction, pf_percent, tax_percent, gross, deductions, net, status, paid_at, paid_by, payment_mode, reference)
SELECT (SELECT max(id) FROM payroll_runs), s.professor_id, r.name, s.basic, s.hra, s.da, s.other_allowance,
       round(s.basic * s.pf_percent / 100, 2), round((s.basic + s.hra + s.da + s.other_allowance) * s.tax_percent / 100, 2), s.other_deduction, s.pf_percent, s.tax_percent,
       s.basic + s.hra + s.da + s.other_allowance,
       round(s.basic * s.pf_percent / 100, 2) + round((s.basic + s.hra + s.da + s.other_allowance) * s.tax_percent / 100, 2) + s.other_deduction,
       (s.basic + s.hra + s.da + s.other_allowance) - (round(s.basic * s.pf_percent / 100, 2) + round((s.basic + s.hra + s.da + s.other_allowance) * s.tax_percent / 100, 2) + s.other_deduction),
       'paid', now() - interval '3 days', (SELECT id FROM users WHERE login_id = 'acc01'), 'bank_transfer', 'NEFT-DEMO-' || substr(s.professor_id::text, 1, 6)
FROM salary_structures s JOIN staff_directory sd ON sd.user_id = s.professor_id JOIN faculty_ranks r ON r.id = sd.rank_id JOIN users u ON u.id = s.professor_id WHERE u.login_id LIKE 'EMP2%';

-- ---- Computer Engineering curriculum, semesters 4-8 (from the "subject syllabus" folder: 50 syllabus PDFs) ----
-- Code, title, credits, L-T-P hours and marks scheme are read from each syllabus; syllabus_url opens the PDF.
-- Semesters 5-8 each end with one or two ELECTIVE groups: students choose 1 subject per group.
INSERT INTO elective_groups (dept_id, semester, name, pick_count)
SELECT d.id, v.sem, v.name, 1 FROM departments d, (VALUES (5,'Elective 1'), (6,'Elective 2'), (6,'Elective 3'), (7,'Elective 4'), (7,'Elective 5'), (8,'Elective 6')) v(sem, name) WHERE d.code = 'CE'
ON CONFLICT (dept_id, semester, name) DO NOTHING;
INSERT INTO subjects (dept_id, semester, code, name, credits, l_hours, t_hours, p_hours, scheme, syllabus_url, professor_id, weekly_periods, kind, group_id)
SELECT d.id, v.sem, v.code, v.name, v.credits, v.l, v.t, v.p, v.scheme::jsonb, v.url,
       (SELECT id FROM users WHERE login_id = v.prof), v.weekly, CASE WHEN v.grp IS NULL THEN 'core' ELSE 'elective' END,
       (SELECT g.id FROM elective_groups g WHERE g.dept_id = d.id AND g.semester = v.sem AND g.name = v.grp)
FROM departments d, (VALUES
  (4,'CC301-N','Principles of Management',2,3,0,0,'{"lecture": 3, "tutorial": 0, "practical": 0, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 0, "totalMarks": 120}','https://drive.google.com/file/d/1wv7J5jwjjtziByfs69N11K6aC0h9Ci7b/view',NULL,0,NULL),
  (4,'CC402B-N','Probability, Statistics and Numerical Methods',5,3,1,2,'{"lecture": 3, "tutorial": 1, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1D7B90F4PE8XmVVdVLS8VXuecfMncB2BH/view',NULL,0,NULL),
  (4,'CT403-N','Computer Organization & Architecture',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/16Qra_NraD3NrU1dpbYE448wTKwW8W_ul/view',NULL,0,NULL),
  (4,'CT404-N','Operating Systems',6,4,0,4,'{"lecture": 4, "tutorial": 0, "practical": 4, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1gz-gAe1ybkwFQpgxzcHYUYJ79xz3Ddhz/view',NULL,0,NULL),
  (4,'CT405-N','Object Oriented Programming Using Java',5,3,0,4,'{"lecture": 3, "tutorial": 0, "practical": 4, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1DvIHK1TEalYZOm0Y2gHCmtSYqOIvSTX9/view',NULL,0,NULL),
  (5,'CE502-N','Microprocessor Architecture and Programming',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1x8syaBU8LvlICtJ59u280iver985qso_/view',NULL,0,NULL),
  (5,'CE503-N','Theory of Computation',3,3,0,0,'{"lecture": 3, "tutorial": 0, "practical": 0, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 0, "totalMarks": 120}','https://drive.google.com/file/d/1L4-iWUbe6zpLFkeoWeJQ1Nei00UW9WOQ/view',NULL,0,NULL),
  (5,'CE504-N','Design & Analysis of Algorithms',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/19UHN473I6L4Tpi1gdKnYoi7AtzPWVsE4/view',NULL,0,NULL),
  (5,'CE505-N','Computer Networks',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1D7PLqESl_OIMTs190bMWQtZgw4QZSJhs/view',NULL,0,NULL),
  (5,'CT501-N','Software Engineering',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1zEB4750GNfMODk8SL-_1LAceGxNtNT4G/view',NULL,0,NULL),
  (5,'CE506E-N','Computer Graphics',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1fQQ1SZpe5-UDXA4hp1-7SeFHknsn368L/view',NULL,0,'Elective 1'),
  (5,'CT506A-N','Advanced Java Programming',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1Q9idmLNO7wiVu2Bn1ob905VGLCdR2MyN/view',NULL,0,'Elective 1'),
  (5,'CT506B-N','Advanced Computer Architecture',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1cTdyb03_tv3nMQreYy5cteMn5vHqq1_m/view',NULL,0,'Elective 1'),
  (5,'CT506C-N','Dot Net Technology',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1c4ljUfx3sFwbQdlJTuZQrxNTkMoJSmma/view',NULL,0,'Elective 1'),
  (5,'CT506D-N','Optimization Techniques',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/16GubdmqNt5Tknk_dLmpvIAN_-NMoY0TA/view',NULL,0,'Elective 1'),
  (6,'CE602-N','Python Programming',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1PG1mj6oCfo_rvXlgz2Ku-obPrQuNkd0P/view',NULL,0,NULL),
  (6,'CE603-N','Cryptography and Network Security',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/18nOxiTNEhP-CXqECnwIvqTyEUy9wboBR/view',NULL,0,NULL),
  (6,'CT601-N','Artificial Intelligence',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1r6I06AWYwLpym8I9BE_mDo03c4y_EvP5/view',NULL,0,NULL),
  (6,'CT606-N','Project 1',3,0,0,6,'{"lecture": 0, "tutorial": 0, "practical": 6, "theoryMarks": 0, "midSemMarks": 0, "ciaMarks": 50, "practicalMarks": 100, "totalMarks": 150}','https://drive.google.com/file/d/1O8oG9ONlxWw2uA4ycj1d-2-XMhRX9-ES/view',NULL,0,NULL),
  (6,'CT607-N','Seminar',1,0,0,2,'{"lecture": 0, "tutorial": 0, "practical": 2, "theoryMarks": 0, "midSemMarks": 0, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 50}','https://drive.google.com/file/d/1Xl93WCN0exfpvr-SU7dVsHm64RiuIHaQ/view',NULL,0,NULL),
  (6,'CT604A-N','Android Programming',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1wet-3s2obUb7FdGzX5qlROs-L9smwfDr/view',NULL,0,'Elective 2'),
  (6,'CT604B-N','iOS Programming',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/18CR2qyANOE7t2AA0WTxguh7wlvRGtd4M/view',NULL,0,'Elective 2'),
  (6,'CT604C-N','Embedded Systems',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/19-y28czzWXTKs8cPfufaHkQb4fRWjkOP/view',NULL,0,'Elective 2'),
  (6,'CT604D-N','Advanced Algorithms',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1RoDG5Ka85Z6we4AknkfQBDX0BNXKquUs/view',NULL,0,'Elective 2'),
  (6,'CT604E-N','Machine Learning',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1EtDLc5hvn2f71YlCRPBnHahpx59kaMa1/view',NULL,0,'Elective 2'),
  (6,'CE605D-N','Internet of Things',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1esBXLnf0EGkkA7VReWPZmHzUmWU-ohfa/view',NULL,0,'Elective 3'),
  (6,'CE605E-N','Graph Theory',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1uxmNazth0dgF2ugZR_905Oq5SpMh8KlE/view',NULL,0,'Elective 3'),
  (6,'CE605F-N','Advanced Computer Networks',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1rD93JNnPJvn5KrvQnVqLZorWodW3Zw1T/view',NULL,0,'Elective 3'),
  (6,'CT605A-N','Soft Computing',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1XK64oS-yq9C-JX3mvqXF5gs6X_8PSrEG/view',NULL,0,'Elective 3'),
  (6,'CT605B-N','Information Theory and Coding',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1ugPgzXqLdEnPAUOyp-GH1Nisjrz8cA8V/view',NULL,0,'Elective 3'),
  (6,'CT605C-N','Advanced Operating System',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1XN6riHhIx0lC1E3lPMYOPhNJTrNGXhb7/view',NULL,0,'Elective 3'),
  (7,'CE701-N','Compiler Design',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1wP2SbeOxkl5DzXLjkOmqwAytf3-VnCFk/view','EMP2001',4,NULL),
  (7,'CT702-N','Cyber Security',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1uWR-89I6l0mYwW0ffYT6jGlJKEmqoQlE/view','EMP2002',3,NULL),
  (7,'CT705-N','Project 2',5,0,0,10,'{"lecture": 0, "tutorial": 0, "practical": 10, "theoryMarks": 0, "midSemMarks": 0, "ciaMarks": 100, "practicalMarks": 200, "totalMarks": 300}','https://drive.google.com/file/d/1v68uCYHTBYVS6HHbITb5PCLxOKTAFcIc/view','EMP2003',0,NULL),
  (7,'CT703A-N','High Performance Computing',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1xlhzH5_kYNDtxvHU6_S3yJHLR2XL0IW4/view','EMP2004',0,'Elective 4'),
  (7,'CT703B-N','Computational Number Theory',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/113poZH8WtF8dZBW0UYNwAT_0p03nHr7M/view','EMP2005',0,'Elective 4'),
  (7,'CT703C-N','Natural Language Processing',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1B5AQXI0-4dRL3J1I4slPun_hS1HSn9rR/view','EMP2006',0,'Elective 4'),
  (7,'CT703D-N','Blockchain Technology',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1K2u1Iv0qVjgKNcbcud8xt4oO8castQPa/view','EMP2007',0,'Elective 4'),
  (7,'CT704A-N','Distributed Systems',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1iuWYX0Xps7GXTpmR1SpoVWbrkPfVLbLN/view','EMP2008',0,'Elective 5'),
  (7,'CT704B-N','Quantum Computing',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1rlatq9qcRPkjFvZ9EaiuhUgDbFxPgTLm/view','EMP2009',0,'Elective 5'),
  (7,'CT704C-N','Image Processing',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1rFUWVokYrM3bgKex28E2cczYAeQl3OYh/view','EMP2004',0,'Elective 5'),
  (8,'CE801-N','Next Generation Networks',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1tEOPnIWJIs7e-xTya6mnMpxk2eQzHwwx/view',NULL,0,NULL),
  (8,'CE802-N','Big Data Analytics',4,3,0,2,'{"lecture": 3, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/15rDMxv0X3FVzr6c6ajbWOfBdQuHzdzz1/view',NULL,0,NULL),
  (8,'CT804-N','Internship',2,0,0,4,'{"lecture": 0, "tutorial": 0, "practical": 4, "theoryMarks": 0, "midSemMarks": 0, "ciaMarks": 50, "practicalMarks": 0, "totalMarks": 50}','https://drive.google.com/file/d/1sYDVU3G4RRQ78g6WIYuaI3sTrnIcZ9dn/view',NULL,0,NULL),
  (8,'CT805-N','Project 3',8,0,0,16,'{"lecture": 0, "tutorial": 0, "practical": 16, "theoryMarks": 0, "midSemMarks": 0, "ciaMarks": 100, "practicalMarks": 200, "totalMarks": 300}','https://drive.google.com/file/d/1gxHWU9CPP6VOz6BTvie9Ej9OA94udXjC/view',NULL,0,NULL),
  (8,'CE803D-N','Web Data Management',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1_WvYOAjjcgtosEIvzNIy2mHFCpwwcZIY/view',NULL,0,'Elective 6'),
  (8,'CE803E-N','Parallel and Distributed Algorithms',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1342zQKDNvEMnmWdEOmcV4H6xcrfOATF4/view',NULL,0,'Elective 6'),
  (8,'CT803A-N','Adhoc and Sensor Networks',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/17sAEnLL-SUd92Abv48pBR7_EYSw0BX8v/view',NULL,0,'Elective 6'),
  (8,'CT803B-N','Neural Network and Deep Learning',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1poFwG1EBk0PIVEZF8ZSGj2qxBBiAuDE9/view',NULL,0,'Elective 6'),
  (8,'CT803C-N','Information Retrieval',5,4,0,2,'{"lecture": 4, "tutorial": 0, "practical": 2, "theoryMarks": 70, "midSemMarks": 30, "ciaMarks": 20, "practicalMarks": 30, "totalMarks": 150}','https://drive.google.com/file/d/1c-6oTvx1G8pP-0qm-Pp1Ng8QE32nNFuC/view',NULL,0,'Elective 6')
) AS v(sem, code, name, credits, l, t, p, scheme, url, prof, weekly, grp)
WHERE d.code = 'CE'
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, semester = EXCLUDED.semester, credits = EXCLUDED.credits, l_hours = EXCLUDED.l_hours, t_hours = EXCLUDED.t_hours,
  p_hours = EXCLUDED.p_hours, scheme = EXCLUDED.scheme, syllabus_url = EXCLUDED.syllabus_url, professor_id = EXCLUDED.professor_id, weekly_periods = EXCLUDED.weekly_periods,
  kind = EXCLUDED.kind, group_id = EXCLUDED.group_id;

-- Divisions A-G, P, Q with a class teacher each
INSERT INTO divisions (dept_id, semester, name, mentor_id)
SELECT d.id, 7, v.n, (SELECT id FROM users WHERE login_id = 'EMP' || (2000 + v.i))
FROM departments d, (VALUES ('A',1),('B',2),('C',3),('D',4),('E',5),('F',6),('G',7),('P',8),('Q',9)) v(n, i) WHERE d.code = 'CE';
-- who teaches the compulsory subjects in each division: rotates over the nine faculty
INSERT INTO subject_division_professors (subject_id, division_id, professor_id, assigned_by)
SELECT s.id, dv.id, (SELECT id FROM users WHERE login_id = 'EMP' || (2000 + 1 + ((v.i + s.id) % 9))), (SELECT id FROM users WHERE login_id = 'admin')
FROM subjects s JOIN divisions dv ON dv.dept_id = s.dept_id AND dv.semester = s.semester
JOIN (VALUES ('A',0),('B',1),('C',2),('D',3),('E',4),('F',5),('G',6),('P',7),('Q',8)) v(n, i) ON v.n = dv.name
WHERE s.semester = 7 AND s.kind = 'core' AND s.weekly_periods > 0 AND s.dept_id = (SELECT id FROM departments WHERE code = 'CE');


-- Students and their elective choices, row for row from the "Elective Data for 7th semester" sheet
-- (division, enrolment no., name, Subject 1, Subject 2, remark). Phone, date of birth, guardian and address are generated.
CREATE TEMP TABLE _ce (ord serial, div text, login text, full_name text, s1 text, s2 text, remark text);
INSERT INTO _ce (div, login, full_name, s1, s2, remark) VALUES
 ('A','23BECE30001','ANUJ','NLP','IP',''),
 ('A','23BECE30002','ARYAN JHA','NLP','IP',''),
 ('A','23BECE30003','ACHARYA HARIOM HITESHKUMAR','NLP','IP',''),
 ('A','23BECE30004','AHIR NEELKUMAR RAMESHBHAI','NLP','DS',''),
 ('A','23BECE30006','ARYA RUTUL NIKESHBHAI','NLP','IP',''),
 ('A','23BECE30007','BAGADIA VRAJ HARSHAD','NLP','DS',''),
 ('A','23BECE30008','BALCHANDANI DIVYA KAMLESH','NLP','IP',''),
 ('A','23BECE30009','BAMANIYA DAKSHIT RAMESH','NLP','DS',''),
 ('A','23BECE30010','BARAIYA TANISHK KALPESHKUMAR','NLP','IP',''),
 ('A','23BECE30011','BARASARA MEET JAYESHBHAI','NLP','IP',''),
 ('A','23BECE30013','JILL JITESHBHAI BELADIYA','NLP','IP',''),
 ('A','23BECE30014','BHADJA HET JAYESHBHAI','NLP','IP',''),
 ('A','23BECE30015','TRUSHA BHALALA','NLP','IP',''),
 ('A','23BECE30016','BHALANI KRUTI PANKAJBHAI','NLP','IP',''),
 ('A','23BECE30018','BHALSOD DHRUVKUMAR ASHVIN','NLP','DS',''),
 ('A','23BECE30019','BHANDARI DEV PANKAJ','BT','DS',''),
 ('A','23BECE30020','BHANDARI PALAK NARENDRABHAI','NLP','IP',''),
 ('A','23BECE30021','BHARVAD CHIRAGBHAI BABABHAI','NLP','IP',''),
 ('A','23BECE30022','KARTIK BHATNAGAR','NLP','IP',''),
 ('A','23BECE30023','BHATT KRISHNA HARDIKKUMAR','NLP','IP',''),
 ('A','23BECE30024','BHATT RUSHI GOPALBHAI','NLP','IP',''),
 ('A','23BECE30025','BHAVSAR HET NILESHKUMAR','NLP','DS',''),
 ('A','23BECE30026','BHAVSAR MOHAK JIGNESHKUMAR','NLP','DS',''),
 ('A','23BECE30027','BHAVSAR NEEV AMITKUMAR','BT','DS',''),
 ('A','23BECE30028','BHENSDADIYA PRINCEKUMAR ASHVINBHAI','NLP','IP',''),
 ('A','23BECE30029','BUCH KANKSHA KEYUR','NLP','IP',''),
 ('A','23BECE30031','CHAUDHARY DRAUN HARESHBHAI','NLP','IP',''),
 ('A','23BECE30032','CHAUDHARY MANKUMAR SATISHBHAI','NLP','IP',''),
 ('A','23BECE30033','CHAUHAN HARIKRISHNA VIJAYKUMAR','NLP','DS',''),
 ('A','23BECE30034','JINALBA CHAUHAN','NLP','IP',''),
 ('A','23BECE30035','CHAUHAN SHAKTISINH BAHADURSINH','NLP','DS',''),
 ('A','23BECE30036','CHAVADA YASHVIKUVARBA SURENDRASINH','NLP','IP',''),
 ('A','23BECE30037','CHAVDA KRISH DINESHKUMAR','NLP','DS',''),
 ('A','23BECE30038','CHAVDA MOHIT HARILAL','NLP','IP',''),
 ('A','23BECE30039','CHAWDHARI OM SURESHKUMAR','NLP','IP',''),
 ('A','23BECE30040','CHITRODA JANKI SANJAYBHAI','NLP','IP',''),
 ('A','23BECE30041','CHOVATIYA NENCY HARESHBHAI','NLP','DS',''),
 ('A','23BECE30042','DEEPRAJSINH DHARMAVIRSINH CHUDASAMA','NLP','DS',''),
 ('A','23BECE30043','DALSANIYA VRUNDA SANJAYBHAI','BT','DS',''),
 ('A','23BECE30044','DALSANIYA ZEEL DEEPAKBHAI','NLP','IP',''),
 ('A','23BECE30045','DALVI KAUSHIK NARENDRA','NLP','DS',''),
 ('A','23BECE30046','DANTANI PRATIKKUMAR MAHENDRABHAI','NLP','DS',''),
 ('A','23BECE30047','DARJI DHAIRYA BHARATBHAI','NLP','DS',''),
 ('A','23BECE30048','DARJI HARSH RIKENBHAI','NLP','IP',''),
 ('A','23BECE30049','DARJI NEEL DIPAKBHAI','NLP','DS',''),
 ('A','23BECE30050','DARJI PARTHIV BRIJESHKUMAR','NLP','IP',''),
 ('A','23BECE30051','DATT MIHIRKUMAR JAYESHBHAI','NLP','DS',''),
 ('A','23BECE30052','DAVE VAIBHAV NILESHKUMAR','NLP','IP',''),
 ('A','23BECE30053','DEKIVADIYA SMIT SANJAYBHAI','NLP','DS',''),
 ('A','23BECE30054','DESAI PRUTHA SIDHDHARTH','NLP','IP',''),
 ('A','23BECE30055','DESAI VASHISHTH VIRAMBHAI','NLP','IP',''),
 ('A','23BECE30056','DETROJA KUSHAL VIRENKUMAR','NLP','IP',''),
 ('A','23BECE30057','DEVANI VATSAL PRAFULBHAI','NLP','IP',''),
 ('A','23BECE30058','DEVANI ZENISHA RAJESH','NLP','IP',''),
 ('A','23BECE30059','DEVDA RACHITA BHARATSINH','NLP','IP',''),
 ('A','23BECE30061','DHOLARIYA JAINIL RAJENDRA','NLP','DS',''),
 ('A','23BECE30062','DHUVAD VATSAL VIPULKUMAR','NLP','DS',''),
 ('A','23BECE30064','DUDHAT MEET JITENDRAKUMAR','NLP','IP',''),
 ('A','23BECE30066','GADARA POOJAN RAJESHBHAI','NLP','IP',''),
 ('A','23BECE30067','GAJERA HETKUMAR RAKESHBHAI','NLP','DS',''),
 ('A','224SBECE30001','Agrawal Dhwani Vipul','BT','IP',''),
 ('A','224SBECE30002','Amin Mihir Mayankkumar','BT','DS',''),
 ('A','224SBECE30003','Andhariya Rudra Sanjaybhai','NLP','DS',''),
 ('A','224SBECE30004','Bhavsar Niv Jigneshkumar','NLP','DS',''),
 ('A','224SBECE30005','Bhuva Harshil Kalpeshbhai','NLP','DS',''),
 ('A','224SBECE30006','Dave Anjali Vijaykumar','NLP','DS',''),
 ('A','224SBECE30007','Gandhi Dev Manojbhai','NLP','DS',''),
 ('A','224SBECE30008','Gohil Prtithaba','BT','IP',''),
 ('A','224SBECE30009','Gupta Pintukumar Ramkumar','NLP','IP',''),
 ('A','224SBECE30010','Hirwania Nikhil Vimalkumar','BT','DS',''),
 ('A','224SBECE30011','Kacha Bhavya Vipulbhai','NLP','IP',''),
 ('A','224SBECE30012','Koshti Raj Bansilal','NLP','IP',''),
 ('B','23BECE30068','GAJJAR DEVEN NILESHKUMAR','NLP','DS',''),
 ('B','23BECE30069','GAJJAR HET BHAILALBHAI','NLP','DS',''),
 ('B','23BECE30070','GAJJAR RAJAT DINESHKUMAR','NLP','DS',''),
 ('B','23BECE30071','DARSHNAM GANDHI','NLP','DS',''),
 ('B','23BECE30072','GHODADRA RIPTA HIRABHAI','NLP','IP',''),
 ('B','23BECE30074','GODHANI MITKUMAR','NLP','IP',''),
 ('B','23BECE30075','GODHANI PRIYA RAMESHKUMAR','NLP','IP',''),
 ('B','23BECE30076','UTSAV SURESH GOHIL','NLP','IP',''),
 ('B','23BECE30077','VIRAJSINH GOHIL','NLP','DS',''),
 ('B','23BECE30078','GORIYA NIRAV BHUPATBHAI','NLP','IP',''),
 ('B','23BECE30079','GOSWAMI AYUSH JIGISHGIRI','BT','DS',''),
 ('B','23BECE30080','GOTHI PRIYANSH MAHENDRABHAI','BT','DS',''),
 ('B','23BECE30081','HINGU VEDANT RAKESHBHAI','NLP','IP',''),
 ('B','23BECE30082','JADAV JUHI SANDIPBHAI','NLP','IP',''),
 ('B','23BECE30083','JADEJA VIRPALSINH MAHIPATSINH','NLP','IP',''),
 ('B','23BECE30085','JAGANI NAMRA NAYANKUMAR','NLP','DS',''),
 ('B','23BECE30086','JANI HET NIRANJAN','BT','DS',''),
 ('B','23BECE30088','JANSARI JIGAR LALITKUMAR','BT','DS',''),
 ('B','23BECE30089','JARSANIA KESHVI PRAKASH','NLP','IP',''),
 ('B','23BECE30090','JODDHA AYUSHI KULDIPSINH','NLP','IP',''),
 ('B','23BECE30091','JOSHI SMIT KANUBHAI','BT','DS',''),
 ('B','23BECE30092','JOSHI VEDANT GUNVANTRAI','BT','DS',''),
 ('B','23BECE30093','JOTANIYA DHRUVKUMAR B','BT','DS',''),
 ('B','23BECE30094','KACHHADIYA KRISH','BT','DS',''),
 ('B','23BECE30095','KADIA RUDRA AMITBHAI','BT','DS',''),
 ('B','23BECE30096','KADIYA VEDANT DURGESHBHAI','NLP','DS',''),
 ('B','23BECE30097','KALAL HARSHKUMAR HITESHBHAI','BT','DS',''),
 ('B','23BECE30098','KALAVADIYA MAHIR KETANBHAI','NLP','DS',''),
 ('B','23BECE30099','KALBURGI SWAYAM SUNIL','NLP','IP',''),
 ('B','23BECE30100','KANERIYA SMIT KAPILBHAI','NLP','IP',''),
 ('B','23BECE30101','KANUDAWALA ZEEL P','NLP','IP',''),
 ('B','23BECE30102','PRIYANSHI L KANZARIYA','NLP','IP',''),
 ('B','23BECE30103','KAPADIA KAUSHIKI MAHESHKUMAR','NLP','IP',''),
 ('B','23BECE30104','KAPADIYA DHRUVIL KALPESHBHAI','NLP','IP',''),
 ('B','23BECE30105','KARDANI OM DHARMESHBHAI','NLP','IP',''),
 ('B','23BECE30106','KATHIRIYA ADITYA LALITBHAI','NLP','IP',''),
 ('B','23BECE30107','KAVAR DARSHAN DINESHBHAI','NLP','DS',''),
 ('B','23BECE30108','KEVAT URMI DEVLAL','NLP','DS',''),
 ('B','23BECE30109','KHANESA HELLY HASMUKHBHAI','NLP','IP',''),
 ('B','23BECE30110','KHANT HIMALI VIMALKUMAR','NLP','DS',''),
 ('B','23BECE30111','KHATRANI DHYANI G','NLP','IP',''),
 ('B','23BECE30112','KHATRI YUG BIJENDRAKUMAR','NLP','IP',''),
 ('B','23BECE30113','KHODBHAYA PRINCEKUMAR K','NLP','DS',''),
 ('B','23BECE30114','KHUNTI AKHIL GIGABHAI','BT','DS',''),
 ('B','23BECE30116','KOLADIYA DEV KISHORBHAI','NLP','IP',''),
 ('B','23BECE30117','HEM KOTADIYA','NLP','IP',''),
 ('B','23BECE30118','KOTHIYA HARSHIL ASHOKBHAI','NLP','IP',''),
 ('B','23BECE30119','KOTIYA MANAN JAGDISHBHAI','NLP','IP',''),
 ('B','23BECE30120','NAVIN KUMAR','NLP','IP',''),
 ('B','23BECE30122','LADANI OM KISHORBHAI','NLP','IP',''),
 ('B','23BECE30123','LODHIYA MEET KAMLESH','NLP','DS',''),
 ('B','23BECE30124','LUHAR HARSHILKUMAR J','NLP','DS',''),
 ('B','23BECE30125','MADHU PRIYAL PARAG','NLP','IP',''),
 ('B','23BECE30126','MANDAVIA JEEL KISHORBHAI','NLP','IP',''),
 ('B','23BECE30127','MANGROLIYA AYUSHI BHAILALBHAI','NLP','IP',''),
 ('B','23BECE30128','MANSAWALA ABDULBASIT M','BT','DS',''),
 ('B','23BECE30129','MANSURI AFJALBHAI HASANBHAI','BT','DS',''),
 ('B','23BECE30130','MARU YASHANK HETULBHAI','NLP','DS',''),
 ('B','23BECE30131','MASOT DEEPKUMAR MUKESHBHAI','NLP','IP',''),
 ('B','23BECE30132','MAVANI YOGESH PRAVINBHAI','NLP','DS',''),
 ('B','23BECE30133','MESAVANIYA PRATIK JEETESHBHAI','NLP','DS',''),
 ('B','23BECE30134','MEVADA KAMAL MAHESHBHAI','BT','DS',''),
 ('B','23BECE30135','NAVYA BHARATKUMAR MISTRY','NLP','DS',''),
 ('B','224SBECE30013','Kulkarni Samarth Satish','NLP','DS',''),
 ('B','224SBECE30014','Makwana Arpita Bharatbhai','NLP','IP',''),
 ('B','224SBECE30015','Maru Avantika Naranbhai','NLP','IP',''),
 ('B','224SBECE30016','Honey Modha','NLP','DS',''),
 ('B','224SBECE30017','Modi Brijesh Bharatbhai','NLP','IP',''),
 ('B','224SBECE30018','Nadiya Sukunkuar Ranjitbhai','NLP','DS',''),
 ('B','224SBECE30019','Nananiya Urmit Jitendrabhai','NLP','DS',''),
 ('B','224SBECE30020','Nasit Utpal Himmatbhai','NLP','DS',''),
 ('B','224SBECE30021','Nilkanth Panth Kamalkant','NLP','DS',''),
 ('B','224SBECE30022','Oza Aesha Mehulkumar','NLP','DS',''),
 ('C','23BECE30136','MITRA MONIK MUKESHCHANDRA','NLP','IP',''),
 ('C','23BECE30137','MODI JAIMIN DIXITKUMAR','NLP','IP',''),
 ('C','23BECE30138','MOVALIYA MITUL ANILKUMAR','NLP','IP',''),
 ('C','23BECE30139','NAKHUDA MOHD ANAS ZAFARBHAI','NLP','IP',''),
 ('C','23BECE30140','NAROLA DHVANI NARANBHAI','BT','DS',''),
 ('C','23BECE30141','NAVDIYA HARSHIL HARESHBHAI','BT','DS',''),
 ('C','23BECE30142','NAYAK MANASVIBEN HITESHKUMAR','NLP','IP',''),
 ('C','23BECE30143','OZA MANAV MAHESHKUMAR','NLP','IP',''),
 ('C','23BECE30144','PADH CHARMI KETANKUMAR','NLP','IP',''),
 ('C','23BECE30145','PADHYA UTKARSH','BT','DS',''),
 ('C','23BECE30146','JIGNESH BABUBHAI PAMPANIYA','NLP','DS',''),
 ('C','23BECE30147','PANCHAL AAYUSH VIPULBHAI','NLP','IP',''),
 ('C','23BECE30148','PANCHAL ADITYA NITESHKUMAR','NLP','DS',''),
 ('C','23BECE30151','PANCHAL PRIYAL KISHOR','NLP','DS',''),
 ('C','23BECE30152','PANCHAL PRIYANKAKUMARI RITESHBHAI','NLP','DS',''),
 ('C','23BECE30153','PANDYA KRISHA VIRAL','NLP','IP',''),
 ('C','23BECE30154','PANDYA MILONI SAMIRKUMAR','NLP','IP',''),
 ('C','23BECE30155','PARMAR HELI RAHULKUMAR','NLP','IP',''),
 ('C','23BECE30156','PARMAR KRISH PRAVINBHAI','NLP','IP',''),
 ('C','23BECE30157','PARMAR KRUNALSINH BHARATSINH','NLP','DS',''),
 ('C','23BECE30158','PARMAR PRINCEKUMAR BIPINBHAI','NLP','IP',''),
 ('C','23BECE30159','PARMAR SIDDHARTH AMITBHAI','BT','DS',''),
 ('C','23BECE30160','PATEL AAYUSHKUMAR DINESHBHAI','NLP','IP',''),
 ('C','23BECE30162','PATEL ANSHU KIRANKUMAR','NLP','IP',''),
 ('C','23BECE30163','PATEL ARTH','NLP','DS',''),
 ('C','23BECE30164','PATEL ARYA CHIRAGKUMAR','NLP','DS',''),
 ('C','23BECE30165','PATEL ARYAN HARESHKUMAR','NLP','DS',''),
 ('C','23BECE30167','PATEL ARYAN MAHENDRABHAI','BT','DS',''),
 ('C','23BECE30168','PATEL BANSHARI RAHULKUMAR','NLP','DS',''),
 ('C','23BECE30169','PATEL BHAVY JIGNESHBHAI','BT','DS',''),
 ('C','23BECE30170','PATEL BRIJKUMAR HARSHADBHAI','BT','DS',''),
 ('C','23BECE30171','PATEL DARVIN VINODBHAI','BT','DS',''),
 ('C','23BECE30172','PATEL DEVANSH SANJAY BHAI','NLP','DS',''),
 ('C','23BECE30173','PATEL DEVKI SHAILESHKUMAR','NLP','DS',''),
 ('C','23BECE30174','PATEL DHAIRYA SUNILKUMAR','NLP','DS',''),
 ('C','23BECE30175','PATEL DHARMKUMAR NAROTTAMBHAI','NLP','DS',''),
 ('C','23BECE30176','PATEL DHRUMILKUMAR MUKESHKUMAR','BT','DS',''),
 ('C','23BECE30178','PATEL DHRUV KETANKUMAR','NLP','IP',''),
 ('C','23BECE30179','PATEL DHRUVIKKUMAR ARVINDBHAI','NLP','DS',''),
 ('C','23BECE30180','PATEL DHRUVIL HARESHKUMAR','BT','DS',''),
 ('C','23BECE30182','PATEL DHVANIT JITENDRABHAI','NLP','IP',''),
 ('C','23BECE30183','PATEL DIPKUMAR HARSHADKUMAR','BT','DS',''),
 ('C','23BECE30184','PATEL DISARGI ASHISHKUMAR','NLP','IP',''),
 ('C','23BECE30185','PATEL DIVYAKUMAR CHETANKUMAR','NLP','IP',''),
 ('C','23BECE30186','PATEL DRUMI UMESHKUMAR','BT','DS',''),
 ('C','23BECE30187','PATEL HAPPY ASHVINKUMAR','NLP','IP',''),
 ('C','23BECE30188','PATEL HARD ASHISH','BT','IP',''),
 ('C','23BECE30189','PATEL HARSHKUMAR SHARADBHAI','BT','DS',''),
 ('C','23BECE30190','PATEL HASYA GIRISHBHAI','NLP','IP',''),
 ('C','23BECE30191','PATEL HEET PRAVINBHAI','NLP','IP',''),
 ('C','23BECE30192','PATEL HELEE ASHVINKUMAR','BT','IP',''),
 ('C','23BECE30193','HET PATEL','NLP','IP',''),
 ('C','23BECE30195','PATEL HET BHARATKUMAR','BT','IP',''),
 ('C','23BECE30196','PATEL HET GIRISHBHAI','BT','IP',''),
 ('C','23BECE30197','PATEL HET KAMALKUMAR','NLP','DS',''),
 ('C','23BECE30198','PATEL HET MANIBHAI','NLP','DS',''),
 ('C','23BECE30200','PATEL HETKUMAR DINESHBHAI','NLP','IP',''),
 ('C','23BECE30201','HETVI RAKESH PATEL','NLP','DS',''),
 ('C','23BECE30202','PATEL HITEN YOGESHKUMAR','BT','DS',''),
 ('C','23BECE30203','PATEL JAINEE HASMUKHBHAI','NLP','DS',''),
 ('C','224SBECE30023','PANCHAL JATIN PRAKASHBHAI','BT','DS',''),
 ('C','224SBECE30024','PANCHAL KISHANBHAI MAHADEVBHAI','BT','DS',''),
 ('C','224SBECE30026','PANDYA NISARG NILESHBHAI','BT','DS',''),
 ('C','224SBECE30027','PANKHANIYA NENSI HARISHBHAI','BT','DS',''),
 ('C','224SBECE30028','KRISH DIPAK PARIKH','BT','DS',''),
 ('C','224SBECE30029','PARMAR MANAV DARSHAN','BT','DS',''),
 ('C','224SBECE30030','PARSANIYA AKASH MUKESHBHAI','BT','DS',''),
 ('C','224SBECE30031','PATEL ANJANKUMAR VIJAYBHAI','BT','IP',''),
 ('C','224SBECE30032','PATEL ARYAN HARSHADBHAI','BT','DS',''),
 ('C','224SBECE30033','PATEL DEV KETANBHAI','BT','DS',''),
 ('C','224SBECE30034','PATEL DIVYAKUMAR ROHITKUMAR','BT','DS',''),
 ('C','22BECE30176','MEVADA SHUBH HITESHKUMAR','BT','DS',''),
 ('C','22BECE30268','HEER PATEL','','','Dropped and continue 5th sem'),
 ('D','23BECE30204','PATEL JAINISH BRIJESHKUMAR','NLP','DS',''),
 ('D','23BECE30205','JANKI PATEL','NLP','DS',''),
 ('D','23BECE30206','PATEL JAY DIPAKBHAI','NLP','DS',''),
 ('D','23BECE30207','PATEL JAY VIMALBHAI','BT','DS',''),
 ('D','23BECE30208','PATEL JAYKUMAR HARSHADBHAI','BT','IP',''),
 ('D','23BECE30209','PATEL JEEL KAUSHIK','NLP','DS',''),
 ('D','23BECE30210','PATEL JEET MAHESHKUMAR','BT','DS',''),
 ('D','23BECE30211','PATEL JEVARTH SUBHASHBHAI','NLP','DS',''),
 ('D','23BECE30212','PATEL JINIL NANDUBHAI','NLP','DS',''),
 ('D','23BECE30213','PATEL JIYA JAYESHKUMAR','NLP','DS',''),
 ('D','23BECE30214','PATEL KATHAN UMESHKUMAR','BT','DS',''),
 ('D','23BECE30215','PATEL KAVY NARESHBHAI','NLP','IP',''),
 ('D','23BECE30216','KAVYA PATEL','NLP','IP',''),
 ('D','23BECE30217','KAVYA MANISHKUMAR PATEL','NLP','DS',''),
 ('D','23BECE30218','PATEL KAVYABEN PRAVINBHAI','NLP','DS',''),
 ('D','23BECE30219','PATEL KHUSH ASHVINBHAI','BT','IP',''),
 ('D','23BECE30220','PATEL KHUSHAL JAGDISHKUMAR','NLP','DS',''),
 ('D','23BECE30221','PATEL KHUSHITKUMAR MANOJBHAI','BT','DS',''),
 ('D','23BECE30222','PATEL KRISH PARESHBHAI','NLP','IP',''),
 ('D','23BECE30223','PATEL KRISH RAKESHKUMAR','NLP','IP',''),
 ('D','23BECE30224','PATEL KRUSHILKUMAR GIRISHBHAI','NLP','DS',''),
 ('D','23BECE30225','PATEL KUSH ASHOKBHAI','NLP','DS',''),
 ('D','23BECE30226','PATEL MANAV SANJAYKUMAR','NLP','DS',''),
 ('D','23BECE30227','PATEL MANN RAJENDRAKUMAR','NLP','DS',''),
 ('D','23BECE30228','PATEL MANTHAN HARSHADBHAI','NLP','IP',''),
 ('D','23BECE30229','PATEL MANTHAN PARESHKUMAR','NLP','DS',''),
 ('D','23BECE30230','PATEL MEDHIR BHARATBHAI','NLP','IP',''),
 ('D','23BECE30231','PATEL MEET BHARATKUMAR','NLP','DS',''),
 ('D','23BECE30232','PATEL MEET SANJAYKUMAR','NLP','DS',''),
 ('D','23BECE30233','PATEL MEGH PRAVINBHAI','NLP','DS',''),
 ('D','23BECE30234','PATEL MITKUMAR RAKESHBHAI','NLP','DS',''),
 ('D','23BECE30235','PATEL MOHIT JAGDISHCHANDRA','NLP','DS',''),
 ('D','23BECE30236','PATEL MUDRA PINALKUMAR','NLP','DS',''),
 ('D','23BECE30237','PATEL NEEL MANOJBHAI','NLP','DS',''),
 ('D','23BECE30238','PATEL NEER ASHOKBHAI','BT','IP',''),
 ('D','23BECE30239','PATEL NISARG','NLP','IP',''),
 ('D','23BECE30240','PATEL NISHTHA MEHULKUMAR','NLP','IP',''),
 ('D','23BECE30241','PATEL NISHTHAKUMARI CHIRAGBHAI','NLP','DS',''),
 ('D','23BECE30242','PATEL OM RAKESHKUMAR','NLP','DS',''),
 ('D','23BECE30243','PATEL PINALBEN JAYESHBHAI','NLP','IP',''),
 ('D','23BECE30244','PATEL PRACHI JIGNESHKUMAR','NLP','DS',''),
 ('D','23BECE30245','PRATHAM PATEL','BT','IP',''),
 ('D','23BECE30246','PATEL PREM NARENDRAKUMAR','BT','DS',''),
 ('D','23BECE30247','PATEL PREM PIYUSHKUMAR','NLP','IP',''),
 ('D','23BECE30248','PATEL PRERAK BHARATKUMAR','BT','DS',''),
 ('D','23BECE30249','PATEL PRINCE SAURABHBHAI','NLP','DS',''),
 ('D','23BECE30250','PATEL PRIT CHIRAGKUMAR','NLP','DS',''),
 ('D','23BECE30251','PATEL PRIYANSHIBEN','NLP','DS',''),
 ('D','23BECE30252','PATEL RAHI PARESHBHAI','NLP','DS',''),
 ('D','23BECE30253','PATEL RAVI KISHORBHAI','NLP','DS',''),
 ('D','23BECE30254','PATEL ROHAN NIMESHBHAI','NLP','DS',''),
 ('D','23BECE30256','PATEL RUDRA CHIRAGKUMAR','NLP','DS',''),
 ('D','23BECE30258','PATEL RUDRA SHAILESHBHAI','NLP','DS',''),
 ('D','23BECE30259','PATEL RUMI TEJASKUMAR','NLP','DS',''),
 ('D','23BECE30260','PATEL RUTVIJ KALAPI','BT','DS',''),
 ('D','23BECE30261','PATEL SAKSHI PARESHBHAI','NLP','DS',''),
 ('D','23BECE30262','PATEL SAMARTH MINESHKUMAR','BT','DS',''),
 ('D','23BECE30263','PATEL SANVI ASHOKKUMAR','NLP','IP',''),
 ('D','23BECE30264','PATEL SAVAN MAHENDRAKUMAR','NLP','IP',''),
 ('D','23BECE30265','PATEL SHARAD PRAKASHBHAI','NLP','DS',''),
 ('D','23BECE30266','PATEL SMIT RAJESHBHAI','NLP','DS',''),
 ('D','23BECE30267','PATEL SMITKUMAR SANDIPBHAI','BT','DS',''),
 ('D','23BECE30268','PATEL SUDHIRKUMAR BHARATBHAI','NLP','DS',''),
 ('D','23BECE30269','PATEL TEERTH','BT','DS',''),
 ('D','23BECE30270','PATEL TEJAS VINODKUMAR','BT','DS',''),
 ('D','224SBECE30035','PATEL HARSH ALPESHBHAI','NLP','IP',''),
 ('D','224SBECE30037','PATEL KHUSHI RAJENBHAI','BT','DS',''),
 ('D','224SBECE30038','PATEL KISHAN VIPULBHAI','BT','DS',''),
 ('D','224SBECE30039','PATEL MAHARSH PRASHANTKUMAR','BT','DS',''),
 ('D','224SBECE30040','PATEL MAYUR RAJESHKUMAR','BT','DS',''),
 ('D','224SBECE30041','PATEL NAMRA VIPULBHAI','BT','DS',''),
 ('D','224SBECE30042','PATEL NEEL VIPULKUMAR','BT','DS',''),
 ('D','22BECE30227','PARMAR TEJAS','BT','DS',''),
 ('D','22BECE30276','PATEL JAINAM KAMLESHBHAI','BT','DS',''),
 ('E','23BECE30271','PATEL URVASHI ASHOKBHAI','NLP','IP',''),
 ('E','23BECE30272','PATEL VAIBHAV HARSHADBHAI','NLP','DS',''),
 ('E','23BECE30273','PATEL VED AMRATBHAI','BT','DS',''),
 ('E','23BECE30275','PATEL VED NIMESHBHAI','BT','DS',''),
 ('E','23BECE30276','PATEL VIDHI','BT','DS',''),
 ('E','23BECE30277','PATEL VISHV PARESHKUMAR','NLP','IP',''),
 ('E','23BECE30278','VRAJ VINODKUMAR PATEL','BT','DS','Detain in 7th Sem'),
 ('E','23BECE30279','PATEL VRUTIKA KALPESHBHAI','BT','DS',''),
 ('E','23BECE30280','PATEL YANA NAVNITKUMAR','NLP','IP',''),
 ('E','23BECE30281','YASH PATEL','NLP','DS',''),
 ('E','23BECE30282','PATEL YASH MUKESHBHAI','NLP','DS',''),
 ('E','23BECE30283','PATEL YASHKUMAR RAKESHBHAI','BT','DS',''),
 ('E','23BECE30284','PATEL YESHA NILESHKUMAR','BT','DS',''),
 ('E','23BECE30285','PATHAN NAAZ NAWABKHAN','NLP','IP',''),
 ('E','23BECE30286','PATOLIYA RUTA RASHMINBHAI','NLP','IP',''),
 ('E','23BECE30287','PETHANI AUM BHAVESH','BT','DS',''),
 ('E','23BECE30288','PATEL MEET PINTU','NLP','DS',''),
 ('E','23BECE30289','PIPALIYA HEER MANSUKHLAL','NLP','DS',''),
 ('E','23BECE30290','PITHADIYA SAHIL PARASBHAI','NLP','DS',''),
 ('E','23BECE30291','POKIYA HETAVIN MANOJBHAI','NLP','IP',''),
 ('E','23BECE30292','PRAJAPATI ANISH NITINKUMAR','NLP','IP',''),
 ('E','23BECE30293','PRAJAPATI DHRUV ASHOKBHAI','NLP','IP',''),
 ('E','23BECE30294','PRAJAPATI JINAY DEEPAKKUMAR','NLP','DS',''),
 ('E','23BECE30295','PRAJAPATI SHREY KANAIYALAL','BT','DS',''),
 ('E','23BECE30296','PRAJAPATI SUMIT SURESHBHAI','NLP','IP',''),
 ('E','23BECE30297','PRAJAPATI VIVEK PRAKASHKUMAR','NLP','DS',''),
 ('E','23BECE30299','PUVAR SHREYA PRADYUMANSINH','NLP','IP',''),
 ('E','23BECE30300','SHIVAM RAJ','NLP','DS',''),
 ('E','23BECE30301','RAJANI HETVI DHARMENDRA','NLP','IP',''),
 ('E','23BECE30302','RAJPUT VISHVJITSINGH BIRESHKUMAR','NLP','DS',''),
 ('E','23BECE30303','BRIJESH RAKHOLIYA','NLP','DS',''),
 ('E','23BECE30304','RAMRAKHIYA PRATHAM ANAND','NLP','IP',''),
 ('E','23BECE30305','HET RANA','NLP','DS',''),
 ('E','23BECE30306','RANINGA HEER PARESH','','',''),
 ('E','23BECE30307','RATANPARA AKHIL PANKAJBHAI','NLP','IP',''),
 ('E','23BECE30308','RATHOD HARSHKUMAR JAGDISHBHAI','NLP','IP',''),
 ('E','23BECE30309','RATHUD AASTHA','NLP','IP',''),
 ('E','23BECE30310','RAULJI KULDEEPSINH SANJAYSINH','NLP','DS',''),
 ('E','23BECE30311','RAULJI MEETRAJSINH VIRENDRASINH','NLP','DS',''),
 ('E','23BECE30312','RAVAL JANVI DEVENDRAKUMAR','NLP','IP',''),
 ('E','23BECE30313','RAVAL JAY DHIMANT','BT','DS',''),
 ('E','23BECE30314','RAWAT MONARCH SUJEET','NLP','IP',''),
 ('E','23BECE30316','RUPALA DIVYESH SANJAYKUMAR','BT','DS',''),
 ('E','23BECE30317','RUPAPARA VASU PRADIPBHAI','NLP','DS',''),
 ('E','23BECE30318','RUPAVATIYA DHRUV SHAILESHBHAI','NLP','IP',''),
 ('E','23BECE30319','SACHCHADE MEERA KIRANKUMAR','NLP','IP',''),
 ('E','23BECE30320','SAGAR SATYAM KANUBHAI','NLP','DS',''),
 ('E','23BECE30321','SAIJA POOJAN SAILESHKUMAR','NLP','DS',''),
 ('E','23BECE30322','SANGANI ABHISHEK BHADRESHBHAI','NLP','IP',''),
 ('E','23BECE30323','SANGHANI NEHANSHI ASHWINBHAI','NLP','IP',''),
 ('E','23BECE30324','SAPARIYA TIRTH KISHOR','NLP','IP',''),
 ('E','23BECE30325','SAVSANI MANN ANILBHAI','NLP','IP',''),
 ('E','23BECE30326','SAVSANI NEEL BIPINBHAI','NLP','IP',''),
 ('E','23BECE30327','SENJALIYA SAHIL VIPULBHAI','NLP','IP',''),
 ('E','23BECE30328','SHAH AKSHAT HARDIKKUMAR','NLP','IP',''),
 ('E','23BECE30329','SHAH ARYAN ALPESHKUMAR','BT','DS',''),
 ('E','23BECE30330','SHAH DEVAM KINNAR','NLP','DS',''),
 ('E','23BECE30331','JANVI SHAH','NLP','DS',''),
 ('E','23BECE30332','SHAH MANASVI TARUN','NLP','DS',''),
 ('E','23BECE30333','SHAH PUSHYA GAURANGBHAI','NLP','DS',''),
 ('E','23BECE30334','SHAH RIDHAM DIPAKKUMAR','NLP','IP',''),
 ('E','23BECE30335','SHAH VANSH SANJAYKUMAR','NLP','DS',''),
 ('E','23BECE30336','SHARMA KRISH SANJAYBHAI','NLP','DS',''),
 ('E','23BECE30337','RISHABH SHARMA','NLP','IP',''),
 ('E','224SBECE30043','PATEL OM VIJAYKUMAR','BT','DS',''),
 ('E','224SBECE30044','PATEL PRARTHANA KIRANKUMAR','','','Detained'),
 ('E','224SBECE30045','PATEL PUNIT RAKESHBHAI','BT','DS',''),
 ('E','224SBECE30046','PATEL PURV ALPESHBHAI','BT','DS',''),
 ('E','224SBECE30047','RAHI GAUTAMKUMAR PATEL','BT','DS',''),
 ('E','224SBECE30048','PATEL RAHI SURESHBHAI','BT','DS',''),
 ('E','224SBECE30049','PATEL SHIKHAR HARESHBHAI','BT','DS',''),
 ('E','224SBECE30050','PATEL TRUSHA FALGUNBHAI','BT','DS',''),
 ('E','224SBECE30051','PATEL UTAKSRSH','','','Admission Cancelled'),
 ('F','23BECE30339','ANUBHAV SHUKLA','BT','DS',''),
 ('F','23BECE30340','SIHAG ROHIT ASHOKKUMAR','NLP','IP',''),
 ('F','23BECE30342','SOJITRA HARSH KAMLESHBHAI','BT','DS',''),
 ('F','23BECE30343','SOLANKI DHRUV DHIRAJBHAI','NLP','DS',''),
 ('F','23BECE30344','SOLANKI NIYATI VIJAYBHAI','NLP','DS',''),
 ('F','23BECE30345','SOLANKI RIYABEN SURESHKUMAR','NLP','IP',''),
 ('F','23BECE30346','SOLANKI VIRAJ UDAYKUMAR','BT','DS',''),
 ('F','23BECE30348','SONI ANSH UTTAMKUMAR','NLP','IP',''),
 ('F','23BECE30349','SONI DHRUVI HITESHKUMAR','NLP','IP',''),
 ('F','23BECE30350','SONI NAIYA MEHULKUMAR','NLP','IP',''),
 ('F','23BECE30351','SONI RUTV SUNILKUMAR','NLP','DS',''),
 ('F','23BECE30352','SUCHAK JEEL MAYUR','NLP','DS',''),
 ('F','23BECE30353','SUDANI PREET MANISHBHAI','NLP','DS',''),
 ('F','23BECE30354','SUNDAVDARA NEHABEN RAJUBHAI','BT','DS',''),
 ('F','23BECE30355','SUTARIYA AYUSH ALPESH','NLP','DS',''),
 ('F','23BECE30356','SUTARIYA BHAUTIK HARESHBHAI','NLP','DS',''),
 ('F','23BECE30357','SUTARIYA DHRUV DILIPBHAI','NLP','IP',''),
 ('F','23BECE30360','SUTHAR RISHI SATISHKUMAR','NLP','DS',''),
 ('F','23BECE30362','JEET SANJAY TANK','NLP','DS',''),
 ('F','23BECE30364','THAKAR ROHAN PRAKASH','NLP','IP',''),
 ('F','23BECE30365','THAKKAR AYUSH PANKESHBHAI','NLP','IP',''),
 ('F','23BECE30366','THAKKAR HARIVADAN NATVARBHAI','NLP','IP',''),
 ('F','23BECE30367','HETKUMAR DINESHKUMAR THAKKAR','NLP','DS',''),
 ('F','23BECE30368','THAKKAR PAVAN HASMUKHBHAI','NLP','IP',''),
 ('F','23BECE30370','THAKKAR ZENIL SANJAYKUMAR','NLP','IP',''),
 ('F','23BECE30371','THUMMAR DHWANI HITESHBHAI','NLP','IP',''),
 ('F','23BECE30372','TIMBAL DIVYESH MANSUKHBHAI','NLP','IP',''),
 ('F','23BECE30373','TOPIYA TRUSHNA PIYUSHBHAI','NLP','IP',''),
 ('F','23BECE30374','TRIVEDI DIYA ASHISH','NLP','DS',''),
 ('F','23BECE30376','TRIVEDI NEEL ATULKUMAR','NLP','DS',''),
 ('F','23BECE30377','UPADHYAY MALITY KEYURKUMAR','NLP','IP',''),
 ('F','23BECE30378','UPADHYAY OM ASHAKANTBHAI','BT','DS',''),
 ('F','23BECE30379','VACHHANI ZALAK JAYESHBHAI','NLP','IP',''),
 ('F','23BECE30381','VADHER TARUN BHARATBHAI','NLP','IP',''),
 ('F','23BECE30382','VAGHELA ANSH BHARATBHAI','NLP','DS',''),
 ('F','23BECE30384','VAIDH PARTH ANIRUDDHABHAI','NLP','DS',''),
 ('F','23BECE30385','VANAKAR ASHISH LALJIBHAI','NLP','DS',''),
 ('F','23BECE30386','VARDE FENILKUMAR JITENDRABHAI','NLP','DS',''),
 ('F','23BECE30387','VARMA PRADHYUMAN RAJESH','NLP','DS',''),
 ('F','23BECE30388','VARMA RIDDHI HARESH','NLP','DS',''),
 ('F','23BECE30389','VEKARIYA PRINSI VIPULBHAI','NLP','IP',''),
 ('F','23BECE30390','VHORA KRISHVA SHAILESHBHAI','NLP','IP',''),
 ('F','23BECE30391','VIRAMGAMA SHYAM PARESHBHAI','NLP','DS',''),
 ('F','23BECE30393','VORA DARSH KISHORBHAI','NLP','IP',''),
 ('F','23BECE30394','VYAS HERIL MANISHKUMAR','NLP','IP',''),
 ('F','23BECE30395','VYAS RISHIT NIMISHBHAI','NLP','DS',''),
 ('F','23BECE30396','ZALA BHAGYADIPSINH HARPALSINH','NLP','DS',''),
 ('F','23BECE30397','ZALA DHRUVRAJSINH KHUMANSINH','NLP','DS',''),
 ('F','23BECE30398','ZALA DIVYARAJSINH YUVRAJSINH','NLP','DS',''),
 ('F','23BECE30399','ZALA KARMDIPSINH JAYDEEPSINH','NLP','DS',''),
 ('F','23BECE30400','ZALA MITRAJSINH SHAKTISINH','NLP','DS',''),
 ('F','23BECE30401','ZALA PARTHRAJSINH YOGIRAJSINH','NLP','DS',''),
 ('F','23BECE30402','ZALA PRAGNABA','NLP','IP',''),
 ('F','22BECE30382','PRAJAPATI PRIYANSHU MAHENDRAKUMAR','NLP','DS',''),
 ('F','224SBECE30052','Patel Vedant Pravinbhai','NLP','DS',''),
 ('F','224SBECE30053','Vishva Patel','BT','DS',''),
 ('F','224SBECE30054','Patel Vraj Ashishkumar','NLP','DS',''),
 ('F','224SBECE30055','Pithadiya Priyanshu Anilbhai','BT','DS',''),
 ('F','224SBECE30057','Prajapati Raj Chandrakantbhai','BT','DS',''),
 ('F','224SBECE30058','Prajapati Rangat Damjibhai','BT','DS',''),
 ('F','224SBECE30059','Prem Raichura','NLP','IP',''),
 ('F','224SBECE30060','Rajyaguru Harsh Jatinbhai','NLP','DS',''),
 ('F','224SBECE30061','Rana Aayush Rajnikantbhai','NLP','DS',''),
 ('F','224SBECE30062','Rathod Sujal Rajendrakumar','BT','DS',''),
 ('F','224SBECE30063','Raval Yash Hareshkumar','BT','DS',''),
 ('F','224SBECE30064','Shobhasana Rut Bhaveshkumar','NLP','DS',''),
 ('G','23BECE30404','ADITI','BT','DS',''),
 ('G','23BECE30405','LO TIRTH MUKESHBHAI','NLP','IP',''),
 ('G','23BECE30406','ACHARYA MANVAY KUMAR DHARMESH','BT','IP',''),
 ('G','23BECE30407','AGARA PARAM CHIRAG','NLP','DS',''),
 ('G','23BECE30408','AMBANI HEET BECHARBHAI','BT','DS',''),
 ('G','23BECE30409','SUJAL VISHAL BAHL','NLP','DS',''),
 ('G','23BECE30410','BAJANIYA TULSHI VRUJLAL','NLP','IP',''),
 ('G','23BECE30411','BAKRANIA STUTI RAJIVBHAI','NLP','IP',''),
 ('G','23BECE30412','BHARGAV PRATAPBHAI BARAD','BT','DS',''),
 ('G','23BECE30413','BARASARA MEET PRAVINBHAI','BT','DS',''),
 ('G','23BECE30414','BHAGAT RENA RAJESHBHAI','NLP','IP',''),
 ('G','23BECE30415','BHARWAD MAULIK MANUBHAI','NLP','DS',''),
 ('G','23BECE30416','BHORANIYA KRISH VIJENDRABHAI','BT','DS',''),
 ('G','23BECE30417','BHUTKA YASH KANTIBHAI','BT','DS',''),
 ('G','23BECE30418','CHANDEGARA UTSAV VALLABHBHAI','NLP','DS',''),
 ('G','23BECE30419','CHAUDHARY KRUPABEN RAMABHAI','NLP','IP',''),
 ('G','23BECE30421','CHAUDHARY VIPULBHAI JEHABHAI','BT','DS',''),
 ('G','23BECE30422','CHAUHAN KULDEEPRAJ BALBHADRASINH','BT','DS',''),
 ('G','23BECE30423','CHAUHAN MANISHKUMAR PARTHIBHAI','NLP','IP',''),
 ('G','23BECE30424','PRATIK RAKESHKUMAR CHAUHAN','NLP','IP',''),
 ('G','23BECE30425','CHAVDA NITINKUMAR DEVABHAI','NLP','DS',''),
 ('G','23BECE30426','CHAVDA PRIYA KETANBHAI','NLP','IP',''),
 ('G','23BECE30427','RIMA NIRMALBHAI CHAVDA','NLP','DS',''),
 ('G','23BECE30428','DABHI JAIMIN ASHVINBHAI','NLP','DS',''),
 ('G','23BECE30429','DANKHARA VASU RAMJIBHAI','NLP','IP',''),
 ('G','23BECE30431','DASLANIYA MITUL KAUSHIKBHAI','BT','DS',''),
 ('G','23BECE30432','DAVE DHRUVIL VIPULKUMAR','NLP','IP',''),
 ('G','23BECE30433','DAVE KARTIK ASHWINBHAI','NLP','IP',''),
 ('G','23BECE30434','PREET RAJESHBHAI DAVRA','NLP','IP',''),
 ('G','23BECE30435','DESAI DARSH KAPILBHAI','NLP','DS',''),
 ('G','23BECE30436','DESAI JENIS MAHENDRABHAI','NLP','IP',''),
 ('G','23BECE30437','DESAI MEETKUMAR BALDEVBHAI','NLP','DS',''),
 ('G','23BECE30438','GADHETHARIYA YAGNESH PRAKASHBHAI','NLP','IP',''),
 ('G','23BECE30439','GAJJAR AARYA KALPESHBHAI','BT','DS',''),
 ('G','23BECE30440','GAMI DEVANGKUMAR NILESHBHAI','NLP','IP',''),
 ('G','23BECE30441','GAMI PRITKUMAR DINESHBHAI','NLP','DS',''),
 ('G','23BECE30442','GAMI RAJAN PRAVINBHAI','NLP','IP',''),
 ('G','23BECE30443','GANDHI ARCHAN SHAILESHBHAI','NLP','DS',''),
 ('G','23BECE30444','GEVARIYA RUTVIK DINESHBHAI','NLP','DS',''),
 ('G','23BECE30445','GHADIA FENIL HARSUKHBHAI','NLP','IP',''),
 ('G','23BECE30446','GHAGHOD JAYKUMAR GOVINDBHAI','BT','DS',''),
 ('G','23BEcE30447','GOSAI DHRUVBHARTHI MANOJBHARTHI','NLP','IP',''),
 ('G','23BECE30448','ADITYA GUPTA','NLP','IP',''),
 ('G','23BECE30449','HETVI HINSU','NLP','DS',''),
 ('G','23BECE30450','HIRANI BHAKTIBEN KARSHANBHAI','NLP','IP',''),
 ('G','23BECE30451','JAIN KRISH PUNAMBHAI','NLP','IP',''),
 ('G','23BECE30452','JARSANIYA NILAY SURESHBHAI','NLP','DS',''),
 ('G','23BECE30453','JOBANPUTRA BHAVIK BIPIN','NLP','IP',''),
 ('G','23BECE30454','JOSHI HIMAL RAKESHKUMAR','NLP','DS',''),
 ('G','23BECE30455','JOSHI KRISH PARESHKUMAR','NLP','DS',''),
 ('G','23BECE30456','HET KISHORBHAI KACHHADIA','NLP','DS',''),
 ('G','23BECE30457','KAGATHARA RAJKUMAR NAROTTAMBHAI','NLP','IP',''),
 ('G','23BECE30458','KAKADIYA SUJAN NITINBHAI','NLP','IP',''),
 ('G','23BECE30459','KALSARIYA AKSHAYKUMAR SURESHBHAI','NLP','IP',''),
 ('G','23BECE30460','KANANI ISHA NAROTTAMBHAI','NLP','DS',''),
 ('G','23BECE30461','KANJARIYA MAYANK NILESHBHAI','NLP','IP',''),
 ('G','23BECE30462','KANSAGARA SHYAM VIJAYBHAI','NLP','IP',''),
 ('G','23BECE30463','KARNAVAT PARTH BHARATBHAI','NLP','IP',''),
 ('G','23BECE30464','KATARIYA ARVINDBHAI NAGABHAI','BT','DS',''),
 ('G','23BECE30465','KATARIYA VRAJ SUBHASHBHAI','NLP','DS',''),
 ('G','23BECE30466','KAVAR MOKSHIBEN ASHVINBHAI','NLP','DS',''),
 ('G','23BECE30467','KEVADIYA HARSH RAKESHBHAI','NLP','IP',''),
 ('G','23BECE30468','KHACHARIYA DISHANT ASHOKBHAI','NLP','DS',''),
 ('G','23BECE30469','KHORASIYA PARTH BHUPENDRABHAI','BT','DS',''),
 ('G','23BECE30470','VYAS KHUSH JAYESHKUMAR','NLP','DS',''),
 ('G','23BECE30471','KOTECHA RISHI MANISHBHAI','BT','DS',''),
 ('G','23BECE30472','KUNDARIYA PRINCE MANSUKHBHAI','BT','DS',''),
 ('G','23BECE30473','KYADA VRAJ JAGDISHBHAI','BT','DS',''),
 ('G','23BECE30474','LADANI RONAK NAROTAMBHAI','NLP','DS',''),
 ('G','23BECE30475','MEET VISHALBHAI LIMBANI','NLP','DS',''),
 ('G','23BECE30476','VATSAL MAKWANA','NLP','IP',''),
 ('G','23BECE30477','MAKWANA VISHAL KANJIBHAI','NLP','IP',''),
 ('G','23BECE30478','MAKWANA YUVRAJ MAHESHBHAI','NLP','DS',''),
 ('P','23BECE30479','MANDLI SAAD IQBALBHAI','NLP','DS',''),
 ('P','23BECE30480','MANVAR PRUTHVI JITENDRABHAI','NLP','IP',''),
 ('P','23BECE30481','MATHUKIYA NIRAV BHARATBHAI','BT','IP',''),
 ('P','23BECE30482','MENPARA KRISHA DIPAKKUMAR','BT','IP',''),
 ('P','23BECE30483','MODI MEGH HETAK BHAI','NLP','DS',''),
 ('P','23BECE30484','NAIK SHREY SANJAYKUMAR','BT','DS',''),
 ('P','23BECE30485','NANAVATI NAMI AMIT','NLP','DS',''),
 ('P','23BECE30487','PADALIYA KHUSHI DILIP','BT','IP',''),
 ('P','23BECE30488','PADALIYA PREET DILIP','BT','IP',''),
 ('P','23BECE30489','PANARA PRANAV BHAVESHBHAI','NLP','IP',''),
 ('P','23BECE30490','PANCHAL HENIT SHAILESHBHAI','NLP','DS',''),
 ('P','23BECE30491','PANCHAL HET JITENDRAKUMAR','NLP','DS',''),
 ('P','23BECE30492','PANCHANI PRAYAG SURESHBHAI','BT','DS',''),
 ('P','23BECE30493','PANDE HEMANT RAMESHWARKUMAR','NLP','DS',''),
 ('P','23BECE30494','PANDYA DIYA PRATIKBHAI','NLP','DS',''),
 ('P','23BECE30495','PRUSHTI PANSURIYA','NLP','IP',''),
 ('P','23BECE30496','PANSURIYA TIRTH MAHESHBHAI','NLP','IP',''),
 ('P','23BECE30497','PARIKH CHIRAG DASHARATHBHAI','NLP','DS',''),
 ('P','23BECE30498','KAVYA DARSHAN PARIKH','NLP','DS',''),
 ('P','23BECE30499','PARMAR KRISH SUBHASH','NLP','DS',''),
 ('P','23BECE30501','RAJDEEPKUMAR PARMAR','NLP','IP',''),
 ('P','23BECE30503','PATEL APEKSHABEN DINESHBHAI','BT','DS',''),
 ('P','23BECE30504','PATEL ARYAN VINODBHAI','NLP','IP',''),
 ('P','23BECE30505','PATEL DAX MAHESHKUMAR','NLP','DS',''),
 ('P','23BECE30506','PATEL DEEJ JAYESHBHAI','NLP','IP',''),
 ('P','23BECE30508','PATEL DEVANSHKUMAR DILIPBHAI','NLP','DS',''),
 ('P','23BECE30509','DEVKUMAR PATEL','NLP','IP',''),
 ('P','23BECE30510','PATEL DHARM HARSHADKUMAR','BT','DS',''),
 ('P','23BECE30511','PATEL DHRUVI BHAVIN','NLP','DS',''),
 ('P','23BECE30512','PATEL DHRUVIL ROHITKUMAR','BT','IP',''),
 ('P','23BECE30513','PATEL DHYANI MUKESHKUMAR','NLP','DS',''),
 ('P','23BECE30514','PATEL DHYEY MANOJKUMAR','BT','DS',''),
 ('P','23BECE30515','PATEL DIVYABEN DILIPKUMAR','NLP','IP',''),
 ('P','23BECE30517','GARV PATEL','BT','DS',''),
 ('P','23BECE30518','PATEL HAPPIN AMRUTBHAI','NLP','IP',''),
 ('P','23BECE30519','PATEL HARDIBEN MAHENDRABHAI','NLP','DS',''),
 ('P','23BECE30521','PATEL HENY JAYESHBHAI','NLP','DS',''),
 ('P','23BECE30522','HET PATEL','BT','DS',''),
 ('P','23BECE30524','HITESH MAHENDRABHAI PATEL','BT','DS',''),
 ('P','23BECE30525','PATEL JAINISH BHARATKUMAR','NLP','DS',''),
 ('P','23BECE30526','PATEL JAINISH PRAKASHBHAI','NLP','IP',''),
 ('P','23BECE30527','PATEL JAY BHARATBHAI','NLP','DS',''),
 ('P','23BECE30528','JEMS PATEL','NLP','IP',''),
 ('P','23BECE30529','PATEL JENIL NILESHBHAI','NLP','IP',''),
 ('P','23BECE30530','PATEL KHUSHI BHARATKUMAR','NLP','DS',''),
 ('P','23BECE30531','PATEL KRISH ANILKUMAR','NLP','IP',''),
 ('P','23BECE30532','PATEL KRISH HIMANSHU','NLP','DS',''),
 ('P','23BECE30533','PATEL KRISH UMESHBHAI','NLP','DS',''),
 ('P','23BECE30534','PATEL KRUPA KANAIYALAL','NLP','IP',''),
 ('P','23BECE30535','KRUPEN PATEL','NLP','DS',''),
 ('P','23BECE30536','PATEL KUNJ SHAILESH','BT','IP',''),
 ('P','23BECE30537','PATEL MAHEK SHAILESHBHAI','NLP','DS',''),
 ('P','23BECE30538','PATEL MAN KIRTIKUMAR','NLP','DS',''),
 ('P','23BECE30539','PATEL MEET RAJESHKUMAR','NLP','DS',''),
 ('P','23BECE30540','PATEL MESHVI ALPESHKUMAR','NLP','DS',''),
 ('P','23BECE30541','PATEL MESHWA ASHISHKUMAR','NLP','DS',''),
 ('P','23BECE30542','PATEL MIHIR','NLP','DS',''),
 ('P','23BECE30543','PATEL NANDAN VIJAYKUMAR','NLP','DS',''),
 ('P','23BECE30544','PATEL NIMESH JAGDISHBHAI','NLP','DS',''),
 ('P','23BECE30545','PATEL NISARGKUMAR KAMLESHBHAI','NLP','DS',''),
 ('P','23BECE30546','PATEL PAL VASANTKUMAR','NLP','DS',''),
 ('P','23BECE30547','PATEL PARAM KETAN','NLP','DS',''),
 ('P','23BECE30548','PATEL POOJA','NLP','DS',''),
 ('P','23BECE30549','PATEL PRACHIBEN RAMESHBHAI','NLP','DS',''),
 ('P','23BECE30550','PATEL PREET KETANKUMAR','NLP','DS',''),
 ('P','23BECE30551','PATEL PRINCY SACHIN','NLP','DS',''),
 ('P','23BECE30552','PATEL PURV SUNILBHAI','NLP','DS',''),
 ('P','23BECE30553','PATEL RAJ JAGDISHBHAI','NLP','DS',''),
 ('P','224SBECE30065','SIDHHPURA AKSHIT RAJESHBHAI','BT','DS',''),
 ('P','224SBECE30066','RAIYYAN SIDDIQUI','NLP','DS',''),
 ('P','224SBECE30068','SOLANKI TRUSHEN KISHORBHAI','BT','DS',''),
 ('P','222SBECE30019','PATEL HIREN SHAILESHKUMAR','NLP','DS',''),
 ('Q','23BECE30554','PATEL RHYTHM DILIPBHAI','NLP','IP',''),
 ('Q','23BECE30555','PATEL RIDHAM RAKESHKUMAR','NLP','DS',''),
 ('Q','23BECE30556','PATEL RIDHAM RAKESHKUMAR','NLP','DS',''),
 ('Q','23BECE30557','PATEL RISHI MUKUNDBHAI','NLP','DS',''),
 ('Q','23BECE30558','PATEL RUSHIL HITESHBHAI','BT','IP',''),
 ('Q','23BECE30559','PATEL SHAIV TRIGUNKUMAR','NLP','DS',''),
 ('Q','23BECE30561','PATEL SMIT','NLP','DS',''),
 ('Q','23BECE30562','PATEL SMITKUMAR KAMLESHBHAI','NLP','DS',''),
 ('Q','23BECE30563','PATEL TWINKLE RAJESHKUMAR','NLP','DS',''),
 ('Q','23BECE30564','PATEL VANDAN HASMUKHBHAI','NLP','IP',''),
 ('Q','23BECE30565','PATEL VANSH YOGESHBHAI','NLP','DS',''),
 ('Q','23BECE30566','VED PATEL','NLP','DS',''),
 ('Q','23BECE30567','PATEL VED JITENDRAKUMAR','BT','IP',''),
 ('Q','23BECE30568','PATEL VEDANGKUMAR BHUPENDRABHAI','NLP','IP',''),
 ('Q','23BECE30569','PATEL VISHV BHARATBHAI','NLP','DS',''),
 ('Q','23BECE30570','PATEL YAKSH DHARMENDRAKUMAR','NLP','DS',''),
 ('Q','23BECE30571','PATEL YOGESHKUMAR NARANBHAI','BT','DS',''),
 ('Q','23BECE30572','PATEL ZEELKUMAR KAMESHKUMAR','NLP','IP',''),
 ('Q','23BECE30573','POLARA VASU DINESHBHAI','NLP','IP',''),
 ('Q','23BECE30574','POPAT JEEL SUNILBHAI','NLP','IP',''),
 ('Q','23BECE30575','PRAJAPATI AMIBEN SURESHKUMAR','NLP','DS',''),
 ('Q','23BECE30576','PRAJAPATI HARSHIL JIGNESH','NLP','DS',''),
 ('Q','23BECE30577','PRAJAPATI KASHISH RAMESHBHAI','NLP','DS',''),
 ('Q','23BECE30578','PRAJAPATI RUCHITKUMAR GOVINDBHAI','BT','IP',''),
 ('Q','23BECE30579','SMIT VISHNUBHAI PRAJAPATI','NLP','DS',''),
 ('Q','23BECE30580','RABADIYA AMAN NANDLAL','NLP','IP',''),
 ('Q','23BECE30581','RAJPUROHIT PRIYANKSINH HITENDRASINH','NLP','IP',''),
 ('Q','23BECE30582','RAMANI DEEP GHANSHYAMBHAI','NLP','IP',''),
 ('Q','23BECE30583','RAMANI JHANVI RAJESHKUMAR','NLP','DS',''),
 ('Q','23BECE30584','RAMOLIYA VENISH LAXMANBHAI','NLP','DS',''),
 ('Q','23BECE30585','RANPARIYA URVILKUMAR KALPESHBHAI','NLP','IP',''),
 ('Q','23BECE30586','RATHOD RIYA ANILBHAI','NLP','DS',''),
 ('Q','23BECE30587','RATHOD SOHAM HARESHKUMAR','NLP','DS',''),
 ('Q','23BECE30588','RAVAL DHRUV RAKESHKUMAR','BT','DS',''),
 ('Q','23BECE30589','RAYAL ANSH VINODKUMAR','NLP','DS',''),
 ('Q','23BECE30590','RUPARA MEET JAGDISHBHAI','NLP','DS',''),
 ('Q','23BECE30592','JHANVI SADIA','NLP','DS',''),
 ('Q','23BECE30594','SANTOKI DIVYAKUMAR AMITBHAI','NLP','DS',''),
 ('Q','23BECE30595','RISHABH HITESHBHAI SARVAIYA','NLP','DS',''),
 ('Q','23BECE30596','SATASIYA NISHABEN VIJAYBHAI','NLP','DS',''),
 ('Q','23BECE30597','AARAV YOGESH SHAH','NLP','DS',''),
 ('Q','23BECE30598','SHAH DHAIRYA NIKHIL','BT','IP',''),
 ('Q','23BECE30599','SHAH KHUSHI PRAGNESH','NLP','DS',''),
 ('Q','23BECE30600','SHAH VEDANT TRUSHAR KUMAR','NLP','DS',''),
 ('Q','23BECE30601','SHAH VINIT SURESHKUMAR','NLP','DS',''),
 ('Q','23BECE30602','SHARMA DHWANI RAJESHKUMAR','NLP','DS',''),
 ('Q','23BECE30603','SHEKH ABDULAZIZBHAI MOHAMMADIRFAN','NLP','DS',''),
 ('Q','23BECE30604','SICHANIYA TANISHQ GOPALBHAI','BT','DS',''),
 ('Q','23BECE30605','SIRODARIYA RONIT JAYESH','NLP','DS',''),
 ('Q','23BECE30607','SOLANKI KUNJ PURUSHOTTAMBHAI','','','Admission cancel'),
 ('Q','23BECE30608','SOLANKI SHREYAS ARVINDBHAI','NLP','DS',''),
 ('Q','23BECE30609','SONI AKSHATKUMAR MURLIDHAR','NLP','DS',''),
 ('Q','23BECE30610','SONI DEVARSHKUMAR VIPULKUMAR','NLP','DS',''),
 ('Q','23BECE30611','SONI MEETKUMAR JIGNESHKUMAR','NLP','IP',''),
 ('Q','23BECE30612','SUKHADIYA KHUSH RAMJIBHAI','NLP','IP',''),
 ('Q','23BECE30613','TANNA KHUSHI CHANDRESHBHAI','BT','DS',''),
 ('Q','23BECE30614','THAKER AUM HIMANSHU','NLP','IP',''),
 ('Q','23BECE30615','THAPA RAHUL TAMBAHADUR','NLP','DS',''),
 ('Q','23BECE30616','TRIVEDI SMIT BIPINBHAI','NLP','IP',''),
 ('Q','23BECE30617','UPADHYAY RAJ CHIRAGBHAI','BT','IP',''),
 ('Q','23BECE30618','ARPITA USADADIYA','BT','DS',''),
 ('Q','23BECE30620','VARA PRIYA UMESHBHAI','NLP','DS',''),
 ('Q','23BECE30622','VEKARIYA SRUSHTI','NLP','DS',''),
 ('Q','23BECE30623','VIKANI ACHYUTKUMAR YOGESHBHAI','BT','DS',''),
 ('Q','23BECE30625','VYAS DARSHIL TUSHARBHAI','NLP','DS',''),
 ('Q','23BECE30626','VYAS VISHWAS JIGAR','NLP','DS',''),
 ('Q','23BECE30627','YADAV HIMANSHU KAMLESH','BT','DS',''),
 ('Q','224SBECE30069','VAGHELA VISHVA SURESHBHAI','','','Detain in 6th semester'),
 ('Q','224SBECE30070','THANKI DISHA BHAGVANJIBHAI','NLP','DS',''),
 ('Q','224SBECE30071','UPADHYAY CHINTAN SANJAYBHAI','BT','DS',''),
 ('Q','224SBECE30072','VYAS KRISHA ASHISH','BT','DS','');

INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at)
SELECT 'student', c.login, lower(c.login) || '@students.demo.college.edu', c.full_name, '98' || lpad((2000000 + c.ord)::text, 8, '0'), '$2a$10$L6rcG8CNCOPYE8YQDqhaN.mTNoJanO0tFtDWu9Se6yRrWV2RICA0y', false,
       CASE WHEN c.remark ILIKE 'Admission cancel%' THEN 'suspended' ELSE 'active' END, now()
FROM _ce c;
INSERT INTO student_profiles (user_id, enrollment_no, dept_id, semester, batch_year, dob, guardian_name, guardian_phone, address, blood_group, division_id, program_id, academic_remark)
SELECT u.id, c.login, d.id, 7, 2023, date '2004-01-01' + (c.ord * 13 % 600)::int,
       'Guardian of ' || regexp_replace(u.full_name, '^.*\s', ''), '97' || lpad((2000000 + c.ord)::text, 8, '0'),
       (c.ord * 7 % 90 + 1) || ', Campus Road, University Town', (ARRAY['A+','B+','O+','AB+','O-','A-'])[(c.ord % 6) + 1],
       dv.id, (SELECT id FROM programs WHERE code = 'BE-CE'), NULLIF(c.remark, '')
FROM _ce c JOIN users u ON u.login_id = c.login JOIN departments d ON d.code = 'CE' JOIN divisions dv ON dv.dept_id = d.id AND dv.semester = 7 AND dv.name = c.div;
INSERT INTO enrollment_counters (dept_id, year, last_seq) SELECT (SELECT id FROM departments WHERE code = 'CE'), 2023, count(*) FROM _ce
ON CONFLICT (dept_id, year) DO UPDATE SET last_seq = EXCLUDED.last_seq;

-- Elective choices as listed: Subject 1 = Elective 4 (NLP = CT703C-N, BT = CT703D-N), Subject 2 = Elective 5 (IP = CT704C-N, DS = CT704A-N Distributed Systems); blank = not chosen
INSERT INTO registrations (student_id, subject_id, status)
SELECT u.id, s.id, 'registered' FROM _ce c JOIN users u ON u.login_id = c.login
JOIN subjects s ON s.code = CASE c.s1 WHEN 'NLP' THEN 'CT703C-N' WHEN 'BT' THEN 'CT703D-N' END OR s.code = CASE c.s2 WHEN 'IP' THEN 'CT704C-N' WHEN 'DS' THEN 'CT704A-N' END;
DROP TABLE _ce;

-- ---- Computer Engineering: students now in semester 7 already have semesters 1-6 on record (published marks), so SPI and CPI can be shown ----
-- Semesters 1-3 are sample subjects (only 4-8 came from the syllabus folder); 4-6 use the real subjects loaded above.
-- Marks are for subjects the student took: every compulsory subject, and for each elective group the student's own pick(s).
INSERT INTO subjects (dept_id, code, name, semester, credits, professor_id, weekly_periods, taught_by)
SELECT d.id, v.code, v.name, v.sem, v.cr, NULL, 0,
       (SELECT mentor_id FROM divisions WHERE dept_id = d.id AND semester = 7 AND mentor_id IS NOT NULL ORDER BY name OFFSET (v.n % 3) LIMIT 1)
FROM (VALUES
 ('CE101-N','Mathematics - I',1,4,1),('CE102-N','Engineering Physics',1,4,2),('CE103-N','Programming for Problem Solving',1,5,3),('CE104-N','Basic Electrical Engineering',1,4,4),('CE105-N','Communication Skills',1,2,5),
 ('CE201-N','Mathematics - II',2,4,6),('CE202-N','Engineering Chemistry',2,4,7),('CE203-N','Data Structures',2,5,8),('CE204-N','Digital Electronics',2,4,9),('CE205-N','Environmental Science',2,2,10),
 ('CE301-N','Discrete Mathematics',3,4,11),('CE302-N','Object Oriented Programming',3,5,12),('CE303-N','Computer Organization',3,4,13),('CE304-N','Database Management Systems',3,5,14),('CE305-N','Probability & Statistics',3,3,15)
) AS v(code, name, sem, cr, n) JOIN departments d ON d.code = 'CE'
ON CONFLICT DO NOTHING;

-- Mid-Sem 30 + University (Final) 70, plus a 50-mark practical for subjects of 4+ credits; all published, dated by semester
INSERT INTO exams (name, subject_id, kind, exam_date, start_time, max_marks, published)
SELECT x.name, s.id, x.kind, current_date - (7 - s.semester) * 180 - x.off, '10:00', x.mx, true
FROM subjects s JOIN departments d ON d.id = s.dept_id AND d.code = 'CE'
CROSS JOIN (VALUES ('Mid-Sem','midterm',30,30),('University (Final) Exam','endsem',70,0),('Practical','practical',50,-3)) AS x(name, kind, mx, off)
WHERE s.semester BETWEEN 1 AND 6 AND (x.kind <> 'practical' OR s.credits >= 4)
  AND NOT EXISTS (SELECT 1 FROM exams e WHERE e.subject_id = s.id AND e.kind = x.kind);

-- Marks: each student has their own level (about 52-92 %), each subject and exam a little spread; every component passes
INSERT INTO marks (exam_id, student_id, marks)
SELECT e.id, sp.user_id,
       round(e.max_marks * greatest(42, least(98,
         52 + abs(hashtext(sp.user_id::text)) % 41 + (abs(hashtext(sp.user_id::text || s.id::text)) % 15 - 7) + (abs(hashtext(sp.user_id::text || e.id::text)) % 9 - 4))) / 100.0)
FROM student_profiles sp
JOIN departments d ON d.id = sp.dept_id AND d.code = 'CE' AND sp.semester = 7
JOIN subjects s ON s.dept_id = d.id AND s.semester BETWEEN 1 AND 6
JOIN exams e ON e.subject_id = s.id
LEFT JOIN elective_groups g ON g.id = s.group_id
WHERE s.group_id IS NULL
   OR (SELECT count(*) FROM subjects s2 WHERE s2.group_id = s.group_id AND abs(hashtext(sp.user_id::text || s2.id::text)) < abs(hashtext(sp.user_id::text || s.id::text))) < g.pick_count
ON CONFLICT (exam_id, student_id) DO NOTHING;

-- Each finished semester: academic year, division and class teacher of that time
INSERT INTO student_semester_history (student_id, semester, academic_year, division_name, mentor_id)
SELECT sp.user_id, g, (sp.batch_year + (g - 1) / 2) || '-' || right((sp.batch_year + (g - 1) / 2 + 1)::text, 2), dv.name, dv.mentor_id
FROM student_profiles sp JOIN departments d ON d.id = sp.dept_id AND d.code = 'CE' AND sp.semester = 7
JOIN divisions dv ON dv.id = sp.division_id CROSS JOIN generate_series(1, 6) g
ON CONFLICT DO NOTHING;

COMMIT;
