-- Semester plans per department and elective (choice) groups (safe to re-run).
BEGIN;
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
COMMIT;
