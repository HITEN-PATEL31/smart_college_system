-- Adds online payment orders, fee templates and semester terms to an existing database (safe to re-run).
BEGIN;
-- ==== ONLINE FEES MODULE (BEGIN) — idempotent, also shipped as database/migrations/003_online_fees.sql ====
-- One row per online payment attempt. Money is only applied to an invoice after the gateway's signature is verified.
CREATE TABLE IF NOT EXISTS payment_orders (
  id                  bigserial PRIMARY KEY,
  invoice_id          bigint NOT NULL REFERENCES fee_invoices(id) ON DELETE CASCADE,
  student_id          uuid   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount              numeric(12,2) NOT NULL CHECK (amount > 0),
  provider            text NOT NULL CHECK (provider IN ('mock','razorpay')),
  provider_order_id   text NOT NULL,
  provider_payment_id text,
  status              text NOT NULL DEFAULT 'created' CHECK (status IN ('created','paid','failed','needs_refund')),
  failure_reason      text,
  payment_id          bigint REFERENCES payments(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  paid_at             timestamptz,
  UNIQUE (provider, provider_order_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_pid_uq ON payment_orders (provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_orders_invoice_idx ON payment_orders (invoice_id);
CREATE INDEX IF NOT EXISTS payment_orders_status_idx  ON payment_orders (status) WHERE status = 'needs_refund';

-- Reusable fee definitions: instantiated for every class when a new semester starts.
CREATE TABLE IF NOT EXISTS fee_templates (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  dept_id    integer REFERENCES departments(id) ON DELETE CASCADE,        -- NULL = every department
  semester   smallint CHECK (semester BETWEEN 1 AND 12),                  -- NULL = every semester
  amount     numeric(12,2) NOT NULL CHECK (amount > 0),
  due_days   integer NOT NULL DEFAULT 30 CHECK (due_days BETWEEN 0 AND 365), -- due = term start + due_days
  active     boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fee_templates_uq ON fee_templates (name, COALESCE(dept_id, 0), COALESCE(semester, 0));

-- A semester start: on/after start_date (auto_start) or on demand, students are optionally promoted and fees are billed.
CREATE TABLE IF NOT EXISTS academic_terms (
  id               serial PRIMARY KEY,
  name             text NOT NULL UNIQUE,
  start_date       date NOT NULL,
  auto_start       boolean NOT NULL DEFAULT true,
  promote_students boolean NOT NULL DEFAULT true,
  max_semester     smallint NOT NULL DEFAULT 8 CHECK (max_semester BETWEEN 1 AND 12),
  status           text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','started')),
  started_at       timestamptz,
  started_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  summary          jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fee_structures ADD COLUMN IF NOT EXISTS term_id     integer REFERENCES academic_terms(id) ON DELETE SET NULL;
ALTER TABLE fee_structures ADD COLUMN IF NOT EXISTS template_id integer REFERENCES fee_templates(id) ON DELETE SET NULL;
-- ==== ONLINE FEES MODULE (END) ====
COMMIT;
