// Regenerates database/college_portal.sql = schema + demo seed (with a real bcrypt hash).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schema = fs.readFileSync(path.join(root, 'database/college_portal_no_demo.sql'), 'utf8');
const seed = fs.readFileSync(path.join(root, 'scripts/demo_seed.sql'), 'utf8');
fs.mkdirSync(path.join(root, 'database/migrations'), { recursive: true });
const block = (name) => {
  const a = schema.indexOf(`-- ==== ${name} MODULE (BEGIN)`);
  const b = schema.indexOf(`-- ==== ${name} MODULE (END) ====`) + `-- ==== ${name} MODULE (END) ====`.length;
  return schema.slice(a, b);
};
fs.writeFileSync(path.join(root, 'database/migrations/002_timetable.sql'),
  `-- Adds the timetable module to an existing database (safe to re-run).\nBEGIN;\n${block('TIMETABLE')}\n` +
  `INSERT INTO site_settings (key, value) VALUES ('timetable', '{"periodsPerDay":7,"startTime":"09:00","periodMinutes":50,"breaks":[{"afterPeriod":4,"minutes":40}],"workingDays":[1,2,3,4,5]}') ON CONFLICT (key) DO NOTHING;\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/003_online_fees.sql'),
  `-- Adds online payment orders, fee templates and semester terms to an existing database (safe to re-run).\nBEGIN;\n${block('ONLINE FEES')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/004_payroll.sql'),
  `-- Adds ranks, salary structures and payroll to an existing database (safe to re-run).\nBEGIN;\n${block('PAYROLL')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/005_staff_increments.sql'),
  `-- Adds lab assistants, joining dates and yearly increments to an existing database (safe to re-run; needs 004 first).\nBEGIN;\n${block('STAFF')}\nCOMMIT;\n`);
for (const [file, mod, label] of [['006_platform.sql', 'PLATFORM', 'notifications, 2FA, audit, parent links, desk access'], ['007_academics.sql', 'ACADEMICS', 'programs, electives, registration, substitutes'], ['008_campus.sql', 'CAMPUS', 'hostel, library, transport, placements']]) {
  fs.writeFileSync(path.join(root, 'database/migrations', file), `-- Adds ${label} to an existing database (safe to re-run; needs 002-005 first).\nBEGIN;\n${block(mod)}\nCOMMIT;\n`);
}
fs.writeFileSync(path.join(root, 'database/migrations/009_division_teachers.sql'),
  `-- Per-division subject teachers (safe to re-run; needs 002 first).\nBEGIN;\n${block('TEACHERS')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/010_mentors.sql'),
  `-- Division mentors (class teachers) and student-information requests (safe to re-run; needs 002 first).\nBEGIN;\n${block('MENTORS')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/011_history.sql'),
  `-- Per-semester history: academic year, division and class teacher of finished semesters, teacher of record per subject (safe to re-run).\nBEGIN;\n${block('HISTORY')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/012_semesters.sql'),
  `-- Semester plans per department and elective (choice) groups (safe to re-run).\nBEGIN;\n${block('SEMESTERS')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/013_curriculum.sql'),
  `-- Syllabus link, L-T-P hours and marks scheme per subject (safe to re-run).\nBEGIN;\n${block('CURRICULUM')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/014_student_details.sql'),
  `-- Student details collected on first login: personal, contact, parents / guardian (safe to re-run).\nBEGIN;\n${block('PROFILE')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/015_division_access.sql'),
  `-- A professor asks another division's class teacher for access to its students (safe to re-run).\nBEGIN;\n${block('DIVISION ACCESS')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/016_division_lock.sql'),
  `-- Permanent divisions: carried forward each semester, changeable only for detained students (safe to re-run).\nBEGIN;\n${block('DIVISION LOCK')}\nCOMMIT;\n`);
fs.writeFileSync(path.join(root, 'database/migrations/017_promotion.sql'),
  `-- Result-based promotion per class, with history and demotion (safe to re-run).\nBEGIN;\n${block('PROMOTION')}\nCOMMIT;\n`);
const hash = bcrypt.hashSync('Demo@12345', 10);
fs.writeFileSync(
  path.join(root, 'database/college_portal.sql'),
  `${schema}\n-- ====================== DEMO DATA (password: Demo@12345) ======================\n${seed.replaceAll('__DEMO_HASH__', hash)}`,
);
console.log('Wrote database/college_portal.sql');
