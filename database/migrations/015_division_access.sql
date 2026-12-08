-- A professor asks another division's class teacher for access to its students (safe to re-run).
BEGIN;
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
COMMIT;
