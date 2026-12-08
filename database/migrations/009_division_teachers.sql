-- Per-division subject teachers (safe to re-run; needs 002 first).
BEGIN;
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
COMMIT;
