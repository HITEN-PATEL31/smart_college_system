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
