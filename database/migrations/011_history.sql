-- Per-semester history: academic year, division and class teacher of finished semesters, teacher of record per subject (safe to re-run).
BEGIN;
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
COMMIT;
