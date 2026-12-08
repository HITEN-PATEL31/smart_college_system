-- Syllabus link, L-T-P hours and marks scheme per subject (safe to re-run).
BEGIN;
-- ==== CURRICULUM MODULE (BEGIN) — idempotent, also shipped as database/migrations/013_curriculum.sql ====
-- Syllabus details of a subject: the syllabus PDF, teaching hours per week (Lecture-Tutorial-Practical) and the marks scheme.
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS syllabus_url text CHECK (syllabus_url IS NULL OR (length(syllabus_url) <= 400 AND syllabus_url ~ '^https://'));
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS l_hours smallint CHECK (l_hours IS NULL OR l_hours BETWEEN 0 AND 40);
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS t_hours smallint CHECK (t_hours IS NULL OR t_hours BETWEEN 0 AND 40);
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS p_hours smallint CHECK (p_hours IS NULL OR p_hours BETWEEN 0 AND 40);
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS scheme jsonb;   -- {lecture, tutorial, practical, theoryMarks, midSemMarks, ciaMarks, practicalMarks, totalMarks}
-- ==== CURRICULUM MODULE (END) ====
COMMIT;
