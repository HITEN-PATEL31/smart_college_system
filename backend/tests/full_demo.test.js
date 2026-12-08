// The "all semesters" demo seed: every semester of every department is filled, and running it twice changes nothing (real PostgreSQL).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const TEST_URL = process.env.TEST_DATABASE_URL;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('full demo seed (semesters 1-8)', { skip: !TEST_URL && 'TEST_DATABASE_URL is not set' }, () => {
  let db; let applyFullDemo;
  const n = async (sql) => (await db.query(sql)).rows[0].n;
  const totals = () => n("SELECT (SELECT count(*) FROM users)::text || '/' || (SELECT count(*) FROM subjects) || '/' || (SELECT count(*) FROM marks) || '/' || (SELECT count(*) FROM divisions) AS n");
  before(async () => {
    db = new pg.Client({ connectionString: TEST_URL }); await db.connect();
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await db.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    ({ applyFullDemo } = await import('../../scripts/seed-full-demo.mjs'));
    await applyFullDemo(db);
  });
  after(async () => { await db?.end(); });

  test('every department has students, subjects and divisions with class teachers in all 8 semesters', async () => {
    assert.equal(await n(`SELECT count(*)::int n FROM departments d CROSS JOIN generate_series(1,8) g WHERE
      (SELECT count(*) FROM student_profiles sp WHERE sp.dept_id=d.id AND sp.semester=g) < 10
      OR NOT EXISTS (SELECT 1 FROM subjects s WHERE s.dept_id=d.id AND s.semester=g)
      OR NOT EXISTS (SELECT 1 FROM divisions v WHERE v.dept_id=d.id AND v.semester=g AND v.mentor_id IS NOT NULL)`), 0);
    assert.equal(await n('SELECT count(*)::int n FROM subjects WHERE professor_id IS NULL'), 0);
  });
  test('every finished semester of every active student has a mark sheet', async () => {
    assert.equal(await n(`SELECT count(*)::int n FROM student_profiles sp JOIN users u ON u.id=sp.user_id AND u.status='active' CROSS JOIN LATERAL generate_series(1, sp.semester-1) g
      WHERE NOT EXISTS (SELECT 1 FROM marks m JOIN exams e ON e.id=m.exam_id JOIN subjects s ON s.id=e.subject_id WHERE m.student_id=sp.user_id AND s.semester=g)`), 0);
  });
  test('running it again adds nothing', async () => {
    const before2 = await totals();
    await applyFullDemo(db);
    assert.equal(await totals(), before2);
  });
});
