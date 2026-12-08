-- Adds the timetable module to an existing database (safe to re-run).
BEGIN;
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
INSERT INTO site_settings (key, value) VALUES ('timetable', '{"periodsPerDay":7,"startTime":"09:00","periodMinutes":50,"breaks":[{"afterPeriod":4,"minutes":40}],"workingDays":[1,2,3,4,5]}') ON CONFLICT (key) DO NOTHING;
COMMIT;
