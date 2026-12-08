-- Adds notifications, 2FA, audit, parent links, desk access to an existing database (safe to re-run; needs 002-005 first).
BEGIN;
-- ==== PLATFORM MODULE (BEGIN) — idempotent, also shipped as database/migrations/006_platform.sql ====
-- Parent login role
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check') THEN ALTER TABLE users DROP CONSTRAINT users_role_check; END IF;
  ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','professor','student','accountant','lab_assistant','parent'));
END $$;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS gender text CHECK (gender IN ('male','female','other'));
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS resume_url text;

-- Two-factor authentication (TOTP). The secret is stored AES-GCM encrypted (see services/totpService.js).
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step bigint;           -- last accepted 30-second step → codes cannot be replayed
CREATE TABLE IF NOT EXISTS recovery_codes (
  id        bigserial PRIMARY KEY,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at   timestamptz
);
CREATE INDEX IF NOT EXISTS recovery_codes_user_idx ON recovery_codes (user_id) WHERE used_at IS NULL;

-- In-app inbox + outgoing email/SMS queue
CREATE TABLE IF NOT EXISTS notifications (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL DEFAULT '',
  link       text,
  dedupe_key text,                       -- stops the same reminder being sent twice
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_uq ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;
CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email   boolean NOT NULL DEFAULT true,
  sms     boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS outbox (
  id              bigserial PRIMARY KEY,
  channel         text NOT NULL CHECK (channel IN ('email','sms')),
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  to_address      text NOT NULL,
  subject         text,
  body            text NOT NULL,
  kind            text,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  provider        text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_queue_idx ON outbox (next_attempt_at) WHERE status = 'queued';

-- Parents: a parent account can be linked to one or more students
CREATE TABLE IF NOT EXISTS parent_links (
  parent_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  relation   text NOT NULL DEFAULT 'guardian',
  PRIMARY KEY (parent_id, student_id)
);
CREATE INDEX IF NOT EXISTS parent_links_student_idx ON parent_links (student_id);
ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS payer_id uuid REFERENCES users(id) ON DELETE SET NULL;  -- a parent paying for a child

-- Desk access: the admin lets selected staff run the library / hostel / transport / placement desks
CREATE TABLE IF NOT EXISTS module_access (
  id         serial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module     text NOT NULL CHECK (module IN ('library','hostel','transport','placement')),
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, module)
);

CREATE TABLE IF NOT EXISTS ai_usage (
  id            bigserial PRIMARY KEY,
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  feature       text NOT NULL,
  input_tokens  integer,
  output_tokens integer,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_usage_user_idx ON ai_usage (user_id, created_at DESC);

-- Audit log: searchable and append-only (rows can neither be edited nor deleted; only the FK "user deleted" nulling is allowed)
CREATE INDEX IF NOT EXISTS audit_action_idx ON audit_log (action, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_actor_idx  ON audit_log (actor_id, created_at DESC);
CREATE OR REPLACE FUNCTION audit_log_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = '42501'; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.action IS DISTINCT FROM OLD.action OR NEW.entity IS DISTINCT FROM OLD.entity
     OR NEW.entity_id IS DISTINCT FROM OLD.entity_id OR NEW.meta IS DISTINCT FROM OLD.meta OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.actor_id IS NOT NULL AND NEW.actor_id IS DISTINCT FROM OLD.actor_id) THEN
    RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS audit_log_guard_trg ON audit_log;
CREATE TRIGGER audit_log_guard_trg BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_guard();

INSERT INTO site_settings (key, value) VALUES
  ('security', '{"require2faRoles":[]}'),
  ('ai', '{"enabled":false}'),
  ('grading', '{"totalMarks":150,"structure":{"mid":30,"university":70,"practical":50},"scale":[{"grade":"A+","min":135,"points":10},{"grade":"A","min":120,"points":9},{"grade":"A-","min":105,"points":8},{"grade":"B+","min":90,"points":7},{"grade":"B","min":75,"points":6},{"grade":"B-","min":60,"points":5},{"grade":"F","min":0,"points":0}],"showUniversityMarks":false,"showTotal":false}')
ON CONFLICT (key) DO NOTHING;
-- ==== PLATFORM MODULE (END) ====
COMMIT;
