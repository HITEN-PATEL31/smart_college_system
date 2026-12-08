// A professor with no link to a division asks its class teacher for access (real PostgreSQL).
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

describe('permanent divisions: carried forward, changeable only for detained students (real PostgreSQL)', { skip }, () => {
  let admin; let acc; let prof; let cse3; let held; let moved; let unassigned;
  const put = (ids, divisionId) => api('PUT', '/api/timetable/students/division', { token: admin.token, body: { studentIds: ids, divisionId } });
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    [admin, acc, prof] = await Promise.all([login('admin'), login('acc01'), login('EMP1001')]);
    cse3 = (await pool.query("SELECT dv.id, dv.name, dv.mentor_id FROM divisions dv JOIN departments d ON d.id=dv.dept_id WHERE d.code='CSE' AND dv.semester=3 ORDER BY dv.name")).rows;
    const st = (await pool.query("SELECT sp.user_id, sp.division_id FROM student_profiles sp JOIN departments d ON d.id=sp.dept_id WHERE d.code='CSE' AND sp.semester=3 AND sp.division_id = $1 ORDER BY sp.enrollment_no", [cse3[0].id])).rows;
    held = st[0].user_id; moved = st[1].user_id; unassigned = st[2].user_id;
    await pool.query('UPDATE student_profiles SET division_id=NULL WHERE user_id=$1', [unassigned]);
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });

  test('a student who already has a division cannot be moved; a student without one can be placed once', async () => {
    const r = await put([moved], cse3[1].id);
    assert.equal(r.status, 409); assert.equal(r.body.code, 'DIVISION_LOCKED');
    assert.equal((await put([unassigned], cse3[1].id)).status, 200);
    assert.equal((await put([unassigned], cse3[0].id)).status, 409); // placed once, now fixed
    assert.equal((await pool.query('SELECT division_id FROM student_profiles WHERE user_id=$1', [unassigned])).rows[0].division_id, cse3[1].id);
  });
  test('re-splitting everyone no longer exists; auto-split only places students who have no division', async () => {
    assert.equal((await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: 1, semesters: [3], names: ['A', 'B'], distribute: 'all' } })).status, 400);
    const snap = async () => JSON.stringify((await pool.query('SELECT user_id, division_id FROM student_profiles ORDER BY user_id')).rows);
    const before = await snap();
    assert.equal((await api('POST', '/api/timetable/divisions/auto-split', { token: admin.token, body: { deptId: 1, semester: 3, count: 3 } })).status, 200);
    assert.equal(await snap(), before);
  });
  test('only the admin can mark or unmark a detention', async () => {
    assert.equal((await api('POST', `/api/timetable/students/${held}/detain`, { token: prof.token, body: {} })).status, 403);
    assert.equal((await api('POST', `/api/timetable/students/${held}/undetain`, { token: admin.token })).status, 404); // not detained
    assert.equal((await api('POST', `/api/timetable/students/${held}/detain`, { token: admin.token, body: { note: 'Short attendance' } })).status, 200);
    assert.equal((await api('GET', '/api/admin/students?semester=3', { token: admin.token })).body.find((x) => x.id === held).detained, true);
  });
  test('promotion carries every division forward by name, holds the detained student back, and copies the class teacher', async () => {
    const nameBefore = new Map((await pool.query('SELECT sp.user_id, dv.name FROM student_profiles sp JOIN divisions dv ON dv.id=sp.division_id')).rows.map((x) => [x.user_id, x.name]));
    await pool.query("DELETE FROM divisions WHERE semester=4"); // the next semester has no divisions yet: they must be created from the old ones
    const id = (await api('POST', '/api/accountant/terms', { token: acc.token, body: { name: 'Promotion test', startDate: '2027-01-05', autoStart: false, promoteStudents: true, maxSemester: 8 } })).body.id;
    const pre = (await api('GET', `/api/accountant/terms/${id}/preview`, { token: acc.token })).body;
    assert.ok(pre.heldBack >= 1);
    const s = await api('POST', `/api/accountant/terms/${id}/start`, { token: acc.token, body: { confirm: true } });
    assert.equal(s.status, 200); assert.ok(s.body.summary.heldBack >= 1);
    const after = (await pool.query('SELECT sp.user_id, sp.semester, sp.detained, dv.name, dv.semester AS dv_sem, dv.mentor_id FROM student_profiles sp JOIN divisions dv ON dv.id=sp.division_id')).rows;
    for (const x of after) {
      if (x.user_id === held) continue;
      assert.equal(x.name, nameBefore.get(x.user_id)); assert.equal(x.dv_sem, x.semester);
    }
    const h = after.find((x) => x.user_id === held);
    assert.equal(h.semester, 3); assert.equal(h.name, nameBefore.get(held)); assert.equal(h.detained, true); // held back, division untouched
    const sem4 = (await pool.query("SELECT dv.mentor_id, o.mentor_id AS old FROM divisions dv JOIN divisions o ON o.dept_id=dv.dept_id AND o.semester=3 AND o.name=dv.name WHERE dv.semester=4 AND dv.dept_id=1")).rows;
    assert.ok(sem4.length >= 2 && sem4.every((x) => x.mentor_id === x.old && x.mentor_id)); // class teacher carried forward
  });
  test('the detained student gets a new division once, and it is fixed again', async () => {
    const cur = (await pool.query('SELECT dv.name FROM student_profiles sp JOIN divisions dv ON dv.id=sp.division_id WHERE sp.user_id=$1', [held])).rows[0].name;
    const other = cse3.find((d) => d.name !== cur);
    assert.equal((await put([held], other.id)).status, 200);
    const row = (await pool.query('SELECT detained, division_id FROM student_profiles WHERE user_id=$1', [held])).rows[0];
    assert.equal(row.detained, false); assert.equal(row.division_id, other.id);
    assert.equal((await put([held], cse3[0].id)).status, 409);
  });
  test('detention and division changes are audited', async () => {
    const a = (await pool.query("SELECT DISTINCT action FROM audit_log WHERE action IN ('student.detain','division.assign','term.start')")).rows.map((x) => x.action);
    assert.equal(a.length, 3);
  });

  test('Batches & classes: each admission batch spans the programme length (4-year 2024–28, 3-year 2024–27, 2-year 2024–26)', async () => {
    const dept = (await pool.query("SELECT id FROM departments WHERE code='ECE'")).rows[0].id;
    const mk = async (code, sem) => (await pool.query('INSERT INTO programs (dept_id, code, name, duration_semesters) VALUES ($1,$2,$3,$4) RETURNING id', [dept, code, code + ' programme', sem])).rows[0].id;
    const [bca, mca] = [await mk('BCA-T', 6), await mk('MCA-T', 4)];
    const ids = (await pool.query('SELECT user_id FROM student_profiles WHERE dept_id=$1 AND semester=4 ORDER BY enrollment_no LIMIT 6', [dept])).rows.map((x) => x.user_id);
    await pool.query('UPDATE student_profiles SET program_id=$2 WHERE user_id = ANY($1::uuid[])', [ids.slice(0, 3), bca]);
    await pool.query('UPDATE student_profiles SET program_id=$2 WHERE user_id = ANY($1::uuid[])', [ids.slice(3), mca]);
    const b = (await api('GET', '/api/timetable/batches', { token: admin.token })).body;
    const of = (code) => b.find((x) => x.programCode === code);
    assert.equal(of('BCA-T').label, '2024–27'); assert.equal(of('BCA-T').years, 3); assert.equal(of('BCA-T').students, 3);
    assert.equal(of('MCA-T').label, '2024–26'); assert.equal(of('MCA-T').years, 2);
    assert.ok(b.some((x) => x.programCode === 'BT-CSE' && x.label === '2024–28' && x.divisions.length >= 1));
    const list = (await api('GET', `/api/timetable/batches/students?deptId=${dept}&batchYear=2024&programId=${bca}`, { token: admin.token })).body;
    assert.equal(list.length, 3); assert.ok(list.every((x) => x.semester === 4 && x.enrollment_no));
    assert.equal((await api('GET', '/api/timetable/batches', { token: (await login('24CSE0001')).token })).status, 403);
  });
});
