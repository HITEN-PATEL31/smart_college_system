-- Division mentors (class teachers) and student-information requests (safe to re-run; needs 002 first).
BEGIN;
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
COMMIT;
