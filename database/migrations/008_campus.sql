-- Adds hostel, library, transport, placements to an existing database (safe to re-run; needs 002-005 first).
BEGIN;
-- ==== CAMPUS MODULE (BEGIN) — idempotent, also shipped as database/migrations/008_campus.sql ====
-- Hostel
CREATE TABLE IF NOT EXISTS hostels (
  id                serial PRIMARY KEY,
  name              text NOT NULL UNIQUE,
  gender            text NOT NULL DEFAULT 'mixed' CHECK (gender IN ('male','female','mixed')),
  fee_per_semester  numeric(12,2) NOT NULL DEFAULT 0 CHECK (fee_per_semester >= 0),
  warden_note       text
);
CREATE TABLE IF NOT EXISTS hostel_rooms (
  id       serial PRIMARY KEY,
  hostel_id integer NOT NULL REFERENCES hostels(id) ON DELETE CASCADE,
  room_no  text NOT NULL,
  capacity smallint NOT NULL DEFAULT 2 CHECK (capacity BETWEEN 1 AND 12),
  UNIQUE (hostel_id, room_no)
);
CREATE TABLE IF NOT EXISTS hostel_requests (
  id         serial PRIMARY KEY,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hostel_id  integer REFERENCES hostels(id) ON DELETE SET NULL,
  note       text,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS hostel_requests_one_pending_uq ON hostel_requests (student_id) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS hostel_allocations (
  id          serial PRIMARY KEY,
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_id     integer NOT NULL REFERENCES hostel_rooms(id) ON DELETE CASCADE,
  from_date   date NOT NULL DEFAULT current_date,
  to_date     date,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','vacated')),
  invoice_id  bigint REFERENCES fee_invoices(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS hostel_one_active_uq ON hostel_allocations (student_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS hostel_alloc_room_idx ON hostel_allocations (room_id) WHERE status = 'active';

-- Library
CREATE TABLE IF NOT EXISTS books (
  id       serial PRIMARY KEY,
  isbn     text UNIQUE,
  title    text NOT NULL,
  author   text NOT NULL,
  category text,
  shelf    text,
  copies   smallint NOT NULL DEFAULT 1 CHECK (copies >= 0)
);
CREATE INDEX IF NOT EXISTS books_title_trgm_idx ON books USING gin (lower(title) gin_trgm_ops);
CREATE TABLE IF NOT EXISTS book_loans (
  id          bigserial PRIMARY KEY,
  book_id     integer NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issued_on   date NOT NULL DEFAULT current_date,
  due_on      date NOT NULL,
  returned_on date,
  fine        numeric(10,2) NOT NULL DEFAULT 0 CHECK (fine >= 0),
  invoice_id  bigint REFERENCES fee_invoices(id) ON DELETE SET NULL,
  issued_by   uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS book_loans_one_open_uq ON book_loans (book_id, user_id) WHERE returned_on IS NULL;
CREATE INDEX IF NOT EXISTS book_loans_open_idx ON book_loans (book_id) WHERE returned_on IS NULL;
CREATE INDEX IF NOT EXISTS book_loans_user_idx ON book_loans (user_id, issued_on DESC);

-- Transport
CREATE TABLE IF NOT EXISTS transport_routes (
  id               serial PRIMARY KEY,
  name             text NOT NULL UNIQUE,
  vehicle_no       text,
  driver_name      text,
  driver_phone     text,
  capacity         smallint NOT NULL DEFAULT 40 CHECK (capacity > 0),
  fee_per_semester numeric(12,2) NOT NULL DEFAULT 0 CHECK (fee_per_semester >= 0)
);
CREATE TABLE IF NOT EXISTS route_stops (
  id          serial PRIMARY KEY,
  route_id    integer NOT NULL REFERENCES transport_routes(id) ON DELETE CASCADE,
  seq         smallint NOT NULL,
  name        text NOT NULL,
  pickup_time time NOT NULL,
  UNIQUE (route_id, seq)
);
CREATE TABLE IF NOT EXISTS transport_passes (
  id         serial PRIMARY KEY,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route_id   integer NOT NULL REFERENCES transport_routes(id) ON DELETE CASCADE,
  stop_id    integer NOT NULL REFERENCES route_stops(id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  invoice_id bigint REFERENCES fee_invoices(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS transport_one_active_uq ON transport_passes (student_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS transport_route_active_idx ON transport_passes (route_id) WHERE status = 'active';

-- Placements
CREATE TABLE IF NOT EXISTS companies (
  id          serial PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  website     text,
  description text
);
CREATE TABLE IF NOT EXISTS placement_drives (
  id             serial PRIMARY KEY,
  company_id     integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title          text NOT NULL,
  description    text NOT NULL DEFAULT '',
  ctc_lpa        numeric(6,2) NOT NULL CHECK (ctc_lpa >= 0),       -- lakhs per annum
  location       text,
  min_cgpa       numeric(4,2) NOT NULL DEFAULT 0 CHECK (min_cgpa BETWEEN 0 AND 10),
  min_attendance numeric(5,2) NOT NULL DEFAULT 0 CHECK (min_attendance BETWEEN 0 AND 100),
  max_backlogs   smallint NOT NULL DEFAULT 0 CHECK (max_backlogs >= 0),
  min_semester   smallint NOT NULL DEFAULT 1,
  dept_ids       integer[] NOT NULL DEFAULT '{}',                 -- empty = every department
  deadline       timestamptz NOT NULL,
  drive_date     date,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS placement_applications (
  id         bigserial PRIMARY KEY,
  drive_id   integer NOT NULL REFERENCES placement_drives(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied','shortlisted','interviewed','selected','rejected','withdrawn')),
  note       text,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, student_id)
);
CREATE INDEX IF NOT EXISTS placement_app_student_idx ON placement_applications (student_id);
-- ==== CAMPUS MODULE (END) ====
COMMIT;
