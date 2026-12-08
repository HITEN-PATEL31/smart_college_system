-- Student details collected on first login: personal, contact, parents / guardian (safe to re-run).
BEGIN;
-- ==== PROFILE MODULE (BEGIN) — idempotent, also shipped as database/migrations/014_student_details.sql ====
-- The details a student fills in once, on first login (modelled on the Student Mentoring Book): personal, contact and parent / guardian details.
-- Already-stored fields stay where they were (name, phone, email, date of birth, gender, blood group, address, photo); this holds the rest.
CREATE TABLE IF NOT EXISTS student_details (
  student_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name_12th         text,                 -- name as on the 12th marksheet
  name_aadhaar      text,                 -- name as on the Aadhaar card
  aadhaar_enc       text,                 -- AES-256-GCM encrypted number (never stored in clear)
  aadhaar_last4     char(4),              -- for masked display "XXXX XXXX 1234"
  height_cm         numeric(5,1) CHECK (height_cm IS NULL OR height_cm BETWEEN 100 AND 230),
  weight_kg         numeric(5,1) CHECK (weight_kg IS NULL OR weight_kg BETWEEN 25 AND 250),
  medical_history   text CHECK (medical_history IS NULL OR length(medical_history) <= 500),
  phone_2           text,
  email_2           text,
  local_address     text CHECK (local_address IS NULL OR length(local_address) <= 300),   -- local / hostel address
  transport         text CHECK (transport IS NULL OR transport IN ('college_bus','public_transport','two_wheeler','car','walk_cycle')),
  emergency_contact text,
  father            jsonb NOT NULL DEFAULT '{}',   -- {name, occupation, phone, phone2, email, email2, photoUrl}
  mother            jsonb NOT NULL DEFAULT '{}',
  guardian          jsonb NOT NULL DEFAULT '{}',   -- local guardian (optional)
  declaration_at    timestamptz,                   -- accepted the rules and code of conduct
  completed_at      timestamptz,                   -- NULL = the student is still asked on login
  updated_at        timestamptz NOT NULL DEFAULT now()
);
-- unsent answers are kept here while the student is still filling the form (never the Aadhaar number), so closing the app or losing the network loses nothing
ALTER TABLE student_details ADD COLUMN IF NOT EXISTS draft jsonb;
-- ==== PROFILE MODULE (END) ====
COMMIT;
