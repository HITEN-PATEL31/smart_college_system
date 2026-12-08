-- Permanent divisions: carried forward each semester, changeable only for detained students (safe to re-run).
BEGIN;
-- ==== DIVISION LOCK MODULE (BEGIN) — idempotent, also shipped as database/migrations/016_division_lock.sql ====
-- A student's division (A, B, C …) is given once, at admission, and carried forward every semester under the same name.
-- It can change only while the student is marked detained (held back): they are not promoted, and the admin picks their new division.
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS detained boolean NOT NULL DEFAULT false;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS detained_at timestamptz;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS detained_note text CHECK (detained_note IS NULL OR length(detained_note) <= 200);
CREATE INDEX IF NOT EXISTS student_profiles_detained_idx ON student_profiles (dept_id, semester) WHERE detained;
-- ==== DIVISION LOCK MODULE (END) ====
COMMIT;
