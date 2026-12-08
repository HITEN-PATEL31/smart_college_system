-- Result-based promotion per class, with history and demotion (safe to re-run).
BEGIN;
-- ==== PROMOTION MODULE (BEGIN) — idempotent, also shipped as database/migrations/017_promotion.sql ====
-- The admin promotes one class (department + semester) when its final results are out; every decision is kept.
CREATE TABLE IF NOT EXISTS promotion_settings (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  max_failed smallint NOT NULL DEFAULT 2 CHECK (max_failed BETWEEN 0 AND 20)   -- more uncleared failed subjects than this = detain
);
INSERT INTO promotion_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS promotions (
  id            bigserial PRIMARY KEY,
  student_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_semester smallint NOT NULL,
  to_semester   smallint NOT NULL,
  action        text NOT NULL CHECK (action IN ('promoted','graduated','detained','demoted')),
  failed        text[] NOT NULL DEFAULT '{}',
  spi           numeric(4,2),
  reason        text CHECK (reason IS NULL OR length(reason) <= 200),
  decided_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  seen_at       timestamptz                                                     -- when the student dismissed the notice
);
CREATE INDEX IF NOT EXISTS promotions_student_idx ON promotions (student_id, id DESC);
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS graduated_at timestamptz;
-- ==== PROMOTION MODULE (END) ====
COMMIT;
