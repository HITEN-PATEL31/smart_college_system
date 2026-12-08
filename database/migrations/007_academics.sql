-- Adds programs, electives, registration, substitutes to an existing database (safe to re-run; needs 002-005 first).
BEGIN;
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
COMMIT;
