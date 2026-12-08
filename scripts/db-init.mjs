// Applies the SQL schema to DATABASE_URL.
//   node scripts/db-init.mjs            -> schema only
//   node scripts/db-init.mjs --demo     -> schema + demo dataset
//   node scripts/db-init.mjs --reset    -> DROP SCHEMA public first (destructive!)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
const url = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/college_portal';
const demo = process.argv.includes('--demo');
const reset = process.argv.includes('--reset');
const migrate = process.argv.includes('--migrate');
const file = migrate ? null : path.join(root, 'database', demo ? 'college_portal.sql' : 'college_portal_no_demo.sql');

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  if (reset) {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    console.log('Schema reset.');
  }
  if (migrate) {
    for (const m of ['002_timetable.sql', '003_online_fees.sql', '004_payroll.sql', '005_staff_increments.sql', '006_platform.sql', '007_academics.sql', '008_campus.sql', '009_division_teachers.sql', '010_mentors.sql', '011_history.sql', '012_semesters.sql', '013_curriculum.sql', '014_student_details.sql', '015_division_access.sql', '016_division_lock.sql', '017_promotion.sql']) { await client.query(fs.readFileSync(path.join(root, 'database', 'migrations', m), 'utf8')); console.log(`Applied ${m}`); }
  } else await client.query(fs.readFileSync(file, 'utf8'));
  if (demo) { const { applyFullDemo } = await import('./seed-full-demo.mjs'); await applyFullDemo(client); console.log('Added demo data for semesters 1-8.'); }
  if (demo || migrate) {
    // generate a starter timetable for every class that has divisions + subjects
    const { generateForClass } = await import('../backend/src/services/timetableService.js');
    const { rows: classes } = await client.query('SELECT DISTINCT dv.dept_id, dv.semester FROM divisions dv JOIN subjects s ON s.dept_id=dv.dept_id AND s.semester=dv.semester ORDER BY 1,2');
    let placed = 0; let missing = 0;
    for (const k of classes) {
      await client.query('BEGIN');
      try { const r = await generateForClass(client, { deptId: k.dept_id, semester: k.semester, commit: true, seed: 7 }); placed += r.placed; missing += r.unplaced.reduce((a, u) => a + u.missing, 0); await client.query('COMMIT'); }
      catch (e) { await client.query('ROLLBACK'); throw e; }
    }
    if (classes.length) console.log(`Timetable: ${placed} lectures placed across ${classes.length} classes${missing ? `, ${missing} could not be placed` : ''}`);
  }
  console.log(`Done: ${migrate ? 'migrations' : path.basename(file)} on ${url.replace(/:[^:@/]+@/, ':***@')}`);
} catch (e) {
  console.error('Failed:', e.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
