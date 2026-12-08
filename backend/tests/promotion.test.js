// Promotion of one class after final results, failed-subject limit, demotion and the student's notice (real PostgreSQL).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL && 'TEST_DATABASE_URL is not set';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_URL || process.env.DATABASE_URL;
process.env.RATE_LIMIT_DISABLED = '1';
process.env.BCRYPT_ROUNDS = '4';
process.env.AUTH_CACHE_TTL_MS = '0';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let server; let base; let pool;
const api = async (method, url, { token, body } = {}) => {
  const res = await fetch(base + url, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, body: json };
};
const login = async (id) => { const r = await api('POST', '/api/auth/login', { body: { identifier: id, password: 'Demo@12345' } }); assert.equal(r.status, 200, id); return { token: r.body.accessToken, user: r.body.user }; };

describe('promotion by class (real PostgreSQL)', { skip }, () => {
  let admin; let dept; let good; let weak; let nomarks; let others;
  const preview = async (semester = 3) => (await api('GET', `/api/admin/promotion/preview?deptId=${dept}&semester=${semester}`, { token: admin.token })).body;
  const apply = (decisions, semester = 3) => api('POST', '/api/admin/promotion/apply', { token: admin.token, body: { deptId: dept, semester, decisions } });
  const profile = async (id) => (await pool.query('SELECT sp.semester, sp.detained, sp.graduated_at, dv.name FROM student_profiles sp LEFT JOIN divisions dv ON dv.id=sp.division_id WHERE sp.user_id=$1', [id])).rows[0];
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    admin = await login('admin');
    dept = (await pool.query("SELECT id FROM departments WHERE code='ECE'")).rows[0].id;
    const ids = (await pool.query('SELECT user_id FROM student_profiles WHERE dept_id=$1 AND semester=3 ORDER BY enrollment_no', [dept])).rows.map((x) => x.user_id);
    [good, weak, nomarks] = ids; others = ids.slice(3);
    // give semester 3 complete, published results: full marks scaled to 80 %; "weak" fails everything, "nomarks" has no final marks
    await pool.query(`INSERT INTO exams (name, subject_id, kind, exam_date, max_marks, published)
      SELECT k.kind, s.id, k.kind, current_date, k.mx, true FROM subjects s CROSS JOIN (VALUES ('midterm',30),('endsem',70)) k(kind,mx)
       WHERE s.dept_id=$1 AND s.semester=3 AND NOT EXISTS (SELECT 1 FROM exams e WHERE e.subject_id=s.id AND e.kind=k.kind)`, [dept]);
    await pool.query('UPDATE exams SET published=true WHERE subject_id IN (SELECT id FROM subjects WHERE dept_id=$1 AND semester=3)', [dept]);
    await pool.query(`INSERT INTO marks (exam_id, student_id, marks)
      SELECT e.id, r.student_id, round(e.max_marks * CASE WHEN r.student_id=$2 THEN 0.2 ELSE 0.8 END)
        FROM subject_roster r JOIN subjects s ON s.id=r.subject_id AND s.semester=3 AND s.dept_id=$1 JOIN exams e ON e.subject_id=s.id AND e.kind IN ('midterm','endsem','practical')
      ON CONFLICT (exam_id, student_id) DO UPDATE SET marks=EXCLUDED.marks`, [dept, weak]);
    await pool.query("DELETE FROM marks WHERE student_id=$1 AND exam_id IN (SELECT id FROM exams WHERE kind='endsem')", [nomarks]);
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });

  test('only the admin can see or change promotion', async () => {
    const prof = await login('EMP1001');
    assert.equal((await api('GET', '/api/admin/promotion/classes', { token: prof.token })).status, 403);
  });
  test('preview suggests promote, detain or wait from the results', async () => {
    const p = await preview(); const by = new Map(p.students.map((s) => [s.id, s]));
    assert.equal(p.maxFailed, 2);
    assert.equal(by.get(good).suggested, 'promote'); assert.ok(by.get(good).spi > 0);
    assert.equal(by.get(weak).suggested, 'detain'); assert.ok(by.get(weak).failed.length > 2);
    assert.equal(by.get(nomarks).suggested, 'wait'); assert.ok(by.get(nomarks).missing.length > 0);
  });
  test('the admin sets how many failed subjects are allowed', async () => {
    assert.equal((await api('PUT', '/api/admin/promotion/settings', { token: admin.token, body: { maxFailed: 20 } })).status, 200);
    assert.equal((await preview()).students.find((s) => s.id === weak).suggested, 'promote');
    await api('PUT', '/api/admin/promotion/settings', { token: admin.token, body: { maxFailed: 2 } });
  });
  test('going against the suggestion needs a reason; promoting keeps the division and the others stay', async () => {
    assert.equal((await apply([{ studentId: weak, action: 'promote' }])).status, 400);
    const before2 = await profile(good);
    const r = await apply([{ studentId: good, action: 'promote' }, { studentId: weak, action: 'detain' }]);
    assert.equal(r.status, 200); assert.deepEqual(r.body, { promoted: 1, graduated: 0, detained: 1 });
    const g = await profile(good); assert.equal(g.semester, 4); assert.equal(g.name, before2.name);
    const w = await profile(weak); assert.equal(w.semester, 3); assert.equal(w.detained, true);
    for (const id of [nomarks, ...others.slice(0, 2)]) assert.equal((await profile(id)).semester, 3);
    assert.equal((await apply([{ studentId: good, action: 'promote' }])).status, 400); // no longer in this class
  });
  test('the student is told, until they dismiss it', async () => {
    const code = (await pool.query('SELECT login_id FROM users WHERE id=$1', [good])).rows[0].login_id;
    const s = await login(code);
    const n = (await api('GET', '/api/student/promotion', { token: s.token })).body;
    assert.equal(n.action, 'promoted'); assert.equal(n.to_semester, 4);
    await api('POST', `/api/student/promotion/${n.id}/seen`, { token: s.token });
    assert.equal((await api('GET', '/api/student/promotion', { token: s.token })).body, null);
  });
  test('demotion sends the student back with the same division and needs a reason', async () => {
    const name = (await profile(good)).name;
    assert.equal((await api('POST', '/api/admin/promotion/demote', { token: admin.token, body: { studentId: good } })).status, 400);
    const r = await api('POST', '/api/admin/promotion/demote', { token: admin.token, body: { studentId: good, reason: 'Result was corrected' } });
    assert.equal(r.status, 200); assert.equal(r.body.semester, 3);
    const p = await profile(good); assert.equal(p.semester, 3); assert.equal(p.name, name);
    assert.equal((await pool.query('SELECT count(*)::int n FROM student_semester_history WHERE student_id=$1 AND semester>=3', [good])).rows[0].n, 0);
    const h = (await api('GET', `/api/admin/promotion/history?deptId=${dept}`, { token: admin.token })).body;
    assert.equal(h[0].action, 'demoted');
  });
  test('in the final semester promoting means graduating', async () => {
    await pool.query('UPDATE programs SET duration_semesters=3 WHERE dept_id=$1', [dept]);
    const r = await apply([{ studentId: good, action: 'promote' }]);
    assert.deepEqual(r.body, { promoted: 0, graduated: 1, detained: 0 });
    assert.ok((await profile(good)).graduated_at);
    assert.ok(!(await preview()).students.some((s) => s.id === good));
    const back = await api('POST', '/api/admin/promotion/demote', { token: admin.token, body: { studentId: good, reason: 'Marked by mistake' } });
    assert.equal(back.body.semester, 3); assert.equal((await profile(good)).graduated_at, null);
  });
});
