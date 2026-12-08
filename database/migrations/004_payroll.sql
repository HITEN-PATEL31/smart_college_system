-- Adds ranks, salary structures and payroll to an existing database (safe to re-run).
BEGIN;
-- ==== PAYROLL MODULE (BEGIN) — idempotent, also shipped as database/migrations/004_payroll.sql ====
-- Faculty hierarchy with a default pay scale. is_head = department head (at most one per department).
CREATE TABLE IF NOT EXISTS faculty_ranks (
  id          serial PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  level       smallint NOT NULL CHECK (level BETWEEN 1 AND 20),   -- seniority: higher = more senior
  is_head     boolean NOT NULL DEFAULT false,
  base_salary numeric(12,2) NOT NULL CHECK (base_salary >= 0),
  hra_percent numeric(5,2) NOT NULL DEFAULT 20 CHECK (hra_percent BETWEEN 0 AND 100),
  da_percent  numeric(5,2) NOT NULL DEFAULT 10 CHECK (da_percent BETWEEN 0 AND 100),
  active      boolean NOT NULL DEFAULT true
);
ALTER TABLE professor_profiles ADD COLUMN IF NOT EXISTS rank_id integer REFERENCES faculty_ranks(id) ON DELETE SET NULL;

-- Current monthly pay structure of each professor (version = optimistic lock for concurrent admin edits).
CREATE TABLE IF NOT EXISTS salary_structures (
  professor_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  basic           numeric(12,2) NOT NULL CHECK (basic >= 0),
  hra             numeric(12,2) NOT NULL DEFAULT 0 CHECK (hra >= 0),
  da              numeric(12,2) NOT NULL DEFAULT 0 CHECK (da >= 0),
  other_allowance numeric(12,2) NOT NULL DEFAULT 0 CHECK (other_allowance >= 0),
  pf_percent      numeric(5,2)  NOT NULL DEFAULT 12 CHECK (pf_percent BETWEEN 0 AND 100),     -- % of basic
  tax_percent     numeric(5,2)  NOT NULL DEFAULT 0  CHECK (tax_percent BETWEEN 0 AND 60),     -- % of gross
  other_deduction numeric(12,2) NOT NULL DEFAULT 0 CHECK (other_deduction >= 0),
  version         integer NOT NULL DEFAULT 1,
  updated_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
-- Immutable history of every adjustment (who, when, why, before/after).
CREATE TABLE IF NOT EXISTS salary_revisions (
  id           bigserial PRIMARY KEY,
  professor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  old_values   jsonb,
  new_values   jsonb NOT NULL,
  reason       text NOT NULL CHECK (length(reason) >= 5),
  changed_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS salary_revisions_prof_idx ON salary_revisions (professor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id         serial PRIMARY KEY,
  month      char(7) NOT NULL UNIQUE CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at  timestamptz
);
-- One payslip per professor per month: a SNAPSHOT of the structure at generation time.
CREATE TABLE IF NOT EXISTS payslips (
  id              bigserial PRIMARY KEY,
  run_id          integer NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  professor_id    uuid NOT NULL REFERENCES users(id),
  rank_name       text,
  basic           numeric(12,2) NOT NULL,
  hra             numeric(12,2) NOT NULL,
  da              numeric(12,2) NOT NULL,
  other_allowance numeric(12,2) NOT NULL,
  pf              numeric(12,2) NOT NULL,
  tax             numeric(12,2) NOT NULL,
  other_deduction numeric(12,2) NOT NULL,
  pf_percent      numeric(5,2)  NOT NULL,
  tax_percent     numeric(5,2)  NOT NULL,
  lop_days        numeric(4,1)  NOT NULL DEFAULT 0 CHECK (lop_days BETWEEN 0 AND 31),   -- unpaid leave
  bonus           numeric(12,2) NOT NULL DEFAULT 0 CHECK (bonus >= 0),
  adhoc_deduction numeric(12,2) NOT NULL DEFAULT 0 CHECK (adhoc_deduction >= 0),
  note            text,
  gross           numeric(12,2) NOT NULL,
  deductions      numeric(12,2) NOT NULL,
  net             numeric(12,2) NOT NULL CHECK (net >= 0),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid')),
  paid_at         timestamptz,
  paid_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  payment_mode    text CHECK (payment_mode IN ('bank_transfer','cash','cheque','upi')),
  reference       text,
  updated_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, professor_id)
);
CREATE INDEX IF NOT EXISTS payslips_prof_idx ON payslips (professor_id);
CREATE INDEX IF NOT EXISTS payslips_pending_idx ON payslips (run_id) WHERE status = 'pending';
-- ==== PAYROLL MODULE (END) ====
COMMIT;
