-- Adds lab assistants, joining dates and yearly increments to an existing database (safe to re-run; needs 004 first).
BEGIN;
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
COMMIT;
