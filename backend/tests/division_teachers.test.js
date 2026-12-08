// Subjects are taught by a different professor in each division: ownership, rosters, attendance, marks, timetable, admin API.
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
let server; let base; let pool; let k = 0;
const api = async (method, url, { token, body, headers = {} } = {}) => {
  const res = await fetch(base + url, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, body: json };
};
const login = async (id) => { const r = await api('POST', '/api/auth/login', { body: { identifier: id, password: 'Demo@12345' } }); assert.equal(r.status, 200); return { token: r.body.accessToken, user: r.body.user }; };
const idem = () => ({ 'Idempotency-Key': `dt-${Date.now()}-${++k}-${Math.random().toString(36).slice(2)}` });
const today = () => new Date().toISOString().slice(0, 10);
let sub0; // set in before(): the subject used throughout

describe('per-division subject teachers (real PostgreSQL)', { skip }, () => {
  let admin; let p1; let p2; let p3; let sub; let divs; // CS301: A=EMP1001, B=EMP1002
  // subject ↔ teacher is set ONLY here, in timetable management
  const assign = (token, list, cls = sub) => api('PUT', '/api/timetable/assignments', { token, body: { deptId: cls.dept_id, semester: cls.semester, assignments: list.map((a) => ({ subjectId: sub.id, ...a })) } });
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    [admin, p1, p2, p3] = await Promise.all(['admin', 'EMP1001', 'EMP1002', 'EMP1003'].map(login));
    sub = (await pool.query("SELECT id, dept_id, semester FROM subjects WHERE code='CS301'")).rows[0];
    divs = (await pool.query('SELECT id, name FROM divisions WHERE dept_id=$1 AND semester=$2 ORDER BY name', [sub.dept_id, sub.semester])).rows;
    const r = await api('POST', '/api/timetable/generate', { token: admin.token, body: { deptId: sub.dept_id, semester: sub.semester, commit: true, seed: 5 } });
    assert.equal(r.status, 200); assert.equal(r.body.unplaced.length, 0);
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });

  describe('who teaches which division', () => {
    test('the same subject has a different professor in each division', async () => {
      const t = (await api('GET', `/api/timetable/assignments?deptId=${sub.dept_id}&semester=${sub.semester}`, { token: admin.token })).body;
      assert.equal(t.divisions.length, 2);
      const row = t.subjects.find((x) => x.id === sub.id);
      const byName = Object.fromEntries(row.teachers.map((x) => [t.divisions.find((d) => d.id === x.divisionId).name, x.professorId]));
      assert.equal(byName.A, p1.user.id); assert.equal(byName.B, p2.user.id);
      const list = (await api('GET', '/api/admin/subjects?deptId=' + sub.dept_id, { token: admin.token })).body.find((x) => x.id === sub.id);
      assert.deepEqual(list.teachers.map((x) => [x.division, x.professorId]), [['A', p1.user.id], ['B', p2.user.id]]);
    });
    test('a professor lists one entry per (subject, division) they teach', async () => {
      const mine = (await api('GET', '/api/professor/subjects', { token: p1.token })).body;
      const cs301 = mine.filter((x) => x.id === sub.id);
      assert.equal(cs301.length, 1); assert.equal(cs301[0].divisionName, 'A');
      assert.ok(mine.every((x) => x.divisionId !== null));
      assert.ok(mine.length >= 3, 'EMP1001 teaches several subject/division pairs');
    });
    test('the roster contains only the students of the professor’s own division', async () => {
      const a = (await api('GET', `/api/professor/subjects/${sub.id}/students`, { token: p1.token })).body;
      const b = (await api('GET', `/api/professor/subjects/${sub.id}/students`, { token: p2.token })).body;
      assert.ok(a.length > 0 && b.length > 0);
      assert.ok(a.every((s) => s.division_name === 'A') && b.every((s) => s.division_name === 'B'));
      assert.equal(new Set([...a, ...b].map((s) => s.id)).size, a.length + b.length);
      assert.equal((await api('GET', `/api/professor/subjects/${sub.id}/students?divisionId=${divs[1].id}`, { token: p1.token })).status, 403); // asks for B
      assert.equal((await api('GET', `/api/professor/subjects/${sub.id}/students`, { token: p3.token })).status, 403); // EMP1003 teaches neither division
    });
    test('a professor teaching both divisions must choose one', async () => {
      const both = await assign(admin.token, [{ divisionId: divs[1].id, professorId: p1.user.id }]);
      assert.equal(both.status, 200);
      const noDiv = await api('GET', `/api/professor/subjects/${sub.id}/attendance?date=${today()}`, { token: p1.token });
      assert.equal(noDiv.status, 400);
      assert.equal((await api('GET', `/api/professor/subjects/${sub.id}/attendance?date=${today()}&divisionId=${divs[1].id}`, { token: p1.token })).status, 200);
      // restore
      await assign(admin.token, [{ divisionId: divs[1].id, professorId: p2.user.id }]);
    });
  });

  describe('attendance and marks follow the division', () => {
    const roster = async (p, divisionId) => (await api('GET', `/api/professor/subjects/${sub.id}/students${divisionId ? `?divisionId=${divisionId}` : ''}`, { token: p.token })).body;
    test('each professor marks their own division in the same period without clashing', async () => {
      const ra = await roster(p1); const rb = await roster(p2);
      const post = (p, r, divisionId) => api('POST', '/api/professor/attendance', { token: p.token, headers: idem(), body: { subjectId: sub.id, divisionId, date: today(), slot: 7, records: r.map((s) => ({ studentId: s.id, status: 'P' })) } });
      const [x, y] = await Promise.all([post(p1, ra, divs[0].id), post(p2, rb, divs[1].id)]);
      assert.equal(x.status, 201, JSON.stringify(x.body)); assert.equal(y.status, 201, JSON.stringify(y.body));
      assert.equal((await pool.query('SELECT count(*)::int n FROM attendance_sessions WHERE subject_id=$1 AND session_date=$2 AND slot=7', [sub.id, today()])).rows[0].n, 2);
      // re-submitting division A updates it in place
      assert.equal((await post(p1, ra, divs[0].id)).status, 201);
      assert.equal((await pool.query('SELECT count(*)::int n FROM attendance_sessions WHERE subject_id=$1 AND session_date=$2 AND slot=7', [sub.id, today()])).rows[0].n, 2);
    });
    test('a professor cannot take attendance for, or include students of, another division', async () => {
      const ra = await roster(p1); const rb = await roster(p2);
      const body = (records, divisionId) => ({ subjectId: sub.id, divisionId, date: today(), slot: 8, records: records.map((s) => ({ studentId: s.id, status: 'P' })) });
      assert.equal((await api('POST', '/api/professor/attendance', { token: p1.token, headers: idem(), body: body(rb, divs[1].id) })).status, 403); // B is not theirs
      const mixed = [...ra.slice(1), rb[0]];
      assert.equal((await api('POST', '/api/professor/attendance', { token: p1.token, headers: idem(), body: body(mixed, divs[0].id) })).status, 400); // foreign student inside A's list
      assert.equal((await api('POST', '/api/professor/attendance', { token: p1.token, headers: idem(), body: body(ra.slice(1), divs[0].id) })).status, 400); // incomplete
    });
    test('a student sees attendance only from their own division’s sessions', async () => {
      const a = (await roster(p1))[0];
      const login0 = (await pool.query('SELECT login_id FROM users WHERE id=$1', [a.id])).rows[0].login_id;
      const s = await login(login0);
      const att = (await api('GET', '/api/student/attendance', { token: s.token })).body.subjects.find((x) => x.subject_id === sub.id);
      const own = (await pool.query(`SELECT count(*)::int n FROM attendance_records r WHERE r.student_id=$1 AND r.session_id IN (SELECT id FROM attendance_sessions WHERE subject_id=$2)`, [a.id, sub.id])).rows[0].n;
      assert.equal(att.total, own);
    });
    test('marks: a professor sees and saves only their division; the other division is refused', async () => {
      const exam = (await pool.query("SELECT id, max_marks FROM exams WHERE subject_id=$1 AND kind='midterm'", [sub.id])).rows[0];
      const m1 = (await api('GET', `/api/professor/exams/${exam.id}/marks`, { token: p1.token })).body;
      const m2 = (await api('GET', `/api/professor/exams/${exam.id}/marks`, { token: p2.token })).body;
      assert.ok(m1.rows.every((r) => r.division_name === 'A') && m2.rows.every((r) => r.division_name === 'B'));
      assert.equal((await api('PUT', `/api/professor/exams/${exam.id}/marks`, { token: p1.token, body: { entries: [{ studentId: m2.rows[0].student_id, marks: 1 }] } })).status, 400);
      assert.equal((await api('PUT', `/api/professor/exams/${exam.id}/marks`, { token: p1.token, body: { entries: [{ studentId: m1.rows[0].student_id, marks: 1 }] } })).status, 200);
      assert.equal((await api('GET', `/api/professor/exams/${exam.id}/marks`, { token: p3.token })).status, 403);
    });
    test('the student cabin finder shows the professor of the student’s own division', async () => {
      const b = (await roster(p2))[0];
      const loginB = (await pool.query('SELECT login_id FROM users WHERE id=$1', [b.id])).rows[0].login_id;
      const s = await login(loginB);
      const cabins = (await api('GET', '/api/student/cabins', { token: s.token })).body;
      assert.equal(cabins.find((c) => c.subject_code === 'CS301').id, p2.user.id);
    });
  });

  describe('timetable uses the division teacher', () => {
    test('generated slots carry the division’s professor and never clash', async () => {
      const { rows } = await pool.query(`SELECT t.division_id, t.professor_id FROM timetable_slots t WHERE t.subject_id=$1`, [sub.id]);
      const prof = new Map([[divs[0].id, p1.user.id], [divs[1].id, p2.user.id]]);
      assert.ok(rows.length > 0 && rows.every((r) => r.professor_id === prof.get(r.division_id)));
      assert.equal((await pool.query('SELECT 1 FROM timetable_slots GROUP BY professor_id, weekday, period HAVING count(*)>1')).rowCount, 0);
    });
    test('manual placement takes the teacher of that division', async () => {
      await api('POST', '/api/timetable/generate', { token: admin.token, body: { deptId: sub.dept_id, semester: sub.semester, commit: true, seed: 5 } }); // restore both divisions' slots
      const free = (await pool.query(`SELECT w, p FROM generate_series(1,5) w, generate_series(1,7) p
        WHERE NOT EXISTS (SELECT 1 FROM timetable_slots t WHERE t.division_id=$1 AND t.weekday=w AND t.period=p)
          AND NOT EXISTS (SELECT 1 FROM timetable_slots t WHERE t.professor_id=$2 AND t.weekday=w AND t.period=p) AND p <= 4 LIMIT 1`, [divs[1].id, p2.user.id])).rows[0];
      const r = await api('PUT', '/api/timetable/slots', { token: admin.token, body: { divisionId: divs[1].id, weekday: free.w, period: free.p, subjectId: sub.id } });
      assert.equal(r.status, 201);
      assert.equal((await pool.query('SELECT professor_id FROM timetable_slots WHERE id=$1', [r.body.id])).rows[0].professor_id, p2.user.id);
    });
    test('the manager’s subject list shows who teaches each division', async () => {
      const list = (await api('GET', `/api/timetable/subjects?deptId=${sub.dept_id}&semester=${sub.semester}`, { token: admin.token })).body.find((x) => x.id === sub.id);
      assert.deepEqual(list.teachers.map((t) => t.divisionId), divs.map((d) => d.id));
    });
  });

  describe('assigning teachers in timetable management', () => {
    test('only an admin (or a professor the admin allowed for that department) can assign teachers', async () => {
      const body = [{ divisionId: divs[0].id, professorId: p3.user.id }];
      assert.equal((await assign(p1.token, body)).status, 200); // EMP1001 holds timetable permission for CSE (demo data)
      assert.equal((await assign(p3.token, body)).status, 403);  // no permission
      const stu = await login('24CSE0001');
      assert.equal((await assign(stu.token, body)).status, 403);
      // EMP1001's permission is CSE only: an ECE class is refused
      const ece = (await pool.query("SELECT s.id, s.dept_id, s.semester FROM subjects s JOIN departments d ON d.id=s.dept_id WHERE d.code='ECE' AND s.kind='core' LIMIT 1")).rows[0];
      const eceDiv = (await pool.query('SELECT id FROM divisions WHERE dept_id=$1 AND semester=$2 LIMIT 1', [ece.dept_id, ece.semester])).rows[0].id;
      const r = await api('PUT', '/api/timetable/assignments', { token: p1.token, body: { deptId: ece.dept_id, semester: ece.semester, assignments: [{ subjectId: ece.id, divisionId: eceDiv, professorId: p3.user.id }] } });
      assert.equal(r.status, 403);
      assert.equal((await api('GET', `/api/timetable/assignments?deptId=${ece.dept_id}&semester=${ece.semester}`, { token: p1.token })).status, 403);
      await assign(admin.token, [{ divisionId: divs[0].id, professorId: null }]); // back to default
    });
    test('the matrix lists every subject × division with the effective teacher and who is available to pick', async () => {
      const m = (await api('GET', `/api/timetable/assignments?deptId=${sub.dept_id}&semester=${sub.semester}`, { token: admin.token })).body;
      assert.equal(m.divisions.length, 2); assert.ok(m.subjects.length >= 4);
      assert.ok(m.subjects.every((x) => x.teachers.length === m.divisions.length));
      assert.ok(m.professors.length >= 9 && m.professors[0].sameDept === true, 'same-department professors come first');
    });
    test('changing a division’s teacher removes only that division’s timetable slots and moves the roster', async () => {
      await api('POST', '/api/timetable/generate', { token: admin.token, body: { deptId: sub.dept_id, semester: sub.semester, commit: true, seed: 5 } });
      const before = (await pool.query('SELECT division_id, count(*)::int n FROM timetable_slots WHERE subject_id=$1 GROUP BY 1', [sub.id])).rows;
      const r = await assign(admin.token, [{ divisionId: divs[0].id, professorId: p3.user.id }]);
      assert.equal(r.status, 200); assert.equal(r.body.changed, 1);
      const after = (await pool.query('SELECT division_id, count(*)::int n FROM timetable_slots WHERE subject_id=$1 GROUP BY 1', [sub.id])).rows;
      assert.ok(before.find((x) => x.division_id === divs[0].id).n > 0);
      assert.equal(after.find((x) => x.division_id === divs[0].id), undefined); // A's slots cleared
      assert.equal(after.find((x) => x.division_id === divs[1].id).n, before.find((x) => x.division_id === divs[1].id).n); // B untouched
      assert.equal((await api('GET', `/api/professor/subjects/${sub.id}/students`, { token: p3.token })).body.every((s) => s.division_name === 'A'), true);
      assert.equal((await api('GET', `/api/professor/subjects/${sub.id}/students`, { token: p1.token })).status, 403); // lost access
    });
    test('assigning the same teacher again is a no-op; clearing the override falls back', async () => {
      assert.equal((await assign(admin.token, [{ divisionId: divs[0].id, professorId: p3.user.id }])).body.changed, 0);
      assert.equal((await assign(admin.token, [{ divisionId: divs[0].id, professorId: null }])).body.changed, 1); // back to the subject's seeded default (EMP1001)
      assert.equal((await api('GET', `/api/professor/subjects/${sub.id}/students`, { token: p1.token })).status, 200);
    });
    test('a whole class can be assigned in one request (several subjects × divisions)', async () => {
      const m = (await api('GET', `/api/timetable/assignments?deptId=${sub.dept_id}&semester=${sub.semester}`, { token: admin.token })).body;
      const list = m.subjects.flatMap((x) => m.divisions.map((d) => ({ subjectId: x.id, divisionId: d.id, professorId: p3.user.id })));
      const r = await api('PUT', '/api/timetable/assignments', { token: admin.token, body: { deptId: sub.dept_id, semester: sub.semester, assignments: list } });
      assert.equal(r.status, 200);
      const after = (await api('GET', `/api/timetable/assignments?deptId=${sub.dept_id}&semester=${sub.semester}`, { token: admin.token })).body;
      assert.ok(after.subjects.every((x) => x.teachers.every((t) => t.professorId === p3.user.id)));
      // restore the demo arrangement (A = default, B = next professor)
      await api('PUT', '/api/timetable/assignments', { token: admin.token, body: { deptId: sub.dept_id, semester: sub.semester, assignments: m.subjects.flatMap((x) => m.divisions.map((d, i) => ({ subjectId: x.id, divisionId: d.id, professorId: i === 0 ? null : x.teachers[i].professorId }))) } });
    });
    test('validation: wrong class, non-professor, duplicates, empty', async () => {
      const otherDiv = (await pool.query('SELECT id FROM divisions WHERE dept_id <> $1 LIMIT 1', [sub.dept_id])).rows[0].id;
      const otherSub = (await pool.query('SELECT id FROM subjects WHERE dept_id <> $1 LIMIT 1', [sub.dept_id])).rows[0].id;
      const stu = (await pool.query("SELECT id FROM users WHERE role='student' LIMIT 1")).rows[0].id;
      const put = (assignments) => api('PUT', '/api/timetable/assignments', { token: admin.token, body: { deptId: sub.dept_id, semester: sub.semester, assignments } });
      for (const assignments of [[{ subjectId: sub.id, divisionId: otherDiv, professorId: p1.user.id }], [{ subjectId: otherSub, divisionId: divs[0].id, professorId: p1.user.id }], [{ subjectId: sub.id, divisionId: divs[0].id, professorId: stu }],
        [{ subjectId: sub.id, divisionId: divs[0].id, professorId: p1.user.id }, { subjectId: sub.id, divisionId: divs[0].id, professorId: p2.user.id }], []]) {
        assert.equal((await put(assignments)).status, 400, JSON.stringify(assignments));
      }
    });
    test('the old per-subject teacher endpoints are gone (the relation lives in timetable management only)', async () => {
      assert.equal((await api('GET', `/api/admin/subjects/${sub.id}/teachers`, { token: admin.token })).status, 404);
      assert.equal((await api('PUT', `/api/admin/subjects/${sub.id}/teachers`, { token: admin.token, body: { assignments: [] } })).status, 404);
    });
    test('the change is audited', async () => {
      assert.ok((await pool.query("SELECT count(*)::int n FROM audit_log WHERE action='timetable.assignments'")).rows[0].n >= 3);
    });
  });

  describe('managing divisions (add, rename, bulk per department, move students)', () => {
    let cse; let me; let meSem3;
    before(async () => {
      cse = (await pool.query("SELECT id FROM departments WHERE code='CSE'")).rows[0].id;
      me = (await pool.query("SELECT id FROM departments WHERE code='ME'")).rows[0].id;
    });
    const divsOf = async (deptId, semester) => (await pool.query('SELECT d.id, d.name, (SELECT count(*)::int FROM student_profiles sp WHERE sp.division_id=d.id) AS n FROM divisions d WHERE d.dept_id=$1 AND d.semester=$2 ORDER BY d.name', [deptId, semester])).rows;
    test('only the admin manages divisions', async () => {
      for (const [m, u, b] of [['POST', '/api/timetable/divisions', { deptId: cse, semester: 3, name: 'Z' }], ['POST', '/api/timetable/divisions/bulk', { deptId: cse, names: ['Z'] }], ['PATCH', `/api/timetable/divisions/${divs[0].id}`, { name: 'Z' }], ['PUT', '/api/timetable/students/division', { studentIds: [p1.user.id], divisionId: null, deptId: cse, semester: 3 }]]) {
        assert.equal((await api(m, u, { token: p1.token, body: b })).status, 403, `${m} ${u}`);
      }
    });
    test('add one division by hand: name is normalised, duplicates and bad names are refused', async () => {
      const r = await api('POST', '/api/timetable/divisions', { token: admin.token, body: { deptId: cse, semester: 3, name: 'c' } });
      assert.equal(r.status, 201); assert.equal(r.body.name, 'C');
      assert.equal((await api('POST', '/api/timetable/divisions', { token: admin.token, body: { deptId: cse, semester: 3, name: 'C' } })).status, 409);
      for (const name of ['', 'too-long-name', 'A B', 'A;--']) assert.equal((await api('POST', '/api/timetable/divisions', { token: admin.token, body: { deptId: cse, semester: 3, name } })).status, 400, name);
      assert.equal((await api('POST', '/api/timetable/divisions', { token: admin.token, body: { deptId: 99999, semester: 3, name: 'Q' } })).status, 400);
    });
    test('rename keeps students, teachers and timetable attached', async () => {
      const c = (await divsOf(cse, 3)).find((d) => d.name === 'C');
      const a = divs[0]; // division A has students, teacher assignments and slots
      const before = (await pool.query('SELECT (SELECT count(*) FROM student_profiles WHERE division_id=$1)::int s, (SELECT count(*) FROM timetable_slots WHERE division_id=$1)::int t, (SELECT count(*) FROM subject_teachers WHERE division_id=$1)::int x', [a.id])).rows[0];
      assert.equal((await api('PATCH', `/api/timetable/divisions/${a.id}`, { token: admin.token, body: { name: 'a1' } })).status, 200);
      assert.deepEqual((await pool.query('SELECT (SELECT count(*) FROM student_profiles WHERE division_id=$1)::int s, (SELECT count(*) FROM timetable_slots WHERE division_id=$1)::int t, (SELECT count(*) FROM subject_teachers WHERE division_id=$1)::int x', [a.id])).rows[0], before);
      assert.equal((await pool.query('SELECT name FROM divisions WHERE id=$1', [a.id])).rows[0].name, 'A1');
      assert.equal((await api('PATCH', `/api/timetable/divisions/${c.id}`, { token: admin.token, body: { name: 'B' } })).status, 409); // B exists
      assert.equal((await api('PATCH', '/api/timetable/divisions/999999', { token: admin.token, body: { name: 'Q' } })).status, 404);
      await api('PATCH', `/api/timetable/divisions/${a.id}`, { token: admin.token, body: { name: 'A' } });
    });
    test('bulk: create A,B,C,D for a whole department in one go (every semester), safely repeatable', async () => {
      const r = await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: me, names: ['a', 'b', 'c', 'd'] } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.deepEqual(r.body.classes.map((x) => x.semester), [3, 5]);       // the semesters ME has (finished ones kept on record are not timetabled)
      assert.equal(r.body.created, 2 * 2);                                     // A,B existed → C,D created in each semester
      for (const sem of [3, 5]) assert.deepEqual((await divsOf(me, sem)).map((d) => d.name), ['A', 'B', 'C', 'D']);
      assert.equal((await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: me, names: ['A', 'B', 'C', 'D'] } })).body.created, 0);
    });
    test('bulk: only the chosen semesters; validation', async () => {
      const r = await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: cse, semesters: [5], names: ['E', 'F'] } });
      assert.equal(r.body.classes.length, 1);
      assert.deepEqual((await divsOf(cse, 5)).map((d) => d.name), ['A', 'B', 'E', 'F']);
      assert.deepEqual((await divsOf(cse, 3)).map((d) => d.name), ['A', 'B', 'C']); // untouched
      for (const body of [{ deptId: cse, names: [] }, { deptId: cse, names: ['A', 'a'] }, { deptId: cse, names: ['bad name'] }, { deptId: cse, names: Array.from({ length: 13 }, (_, i) => `X${i}`) }, { deptId: 99999, names: ['A'] }]) {
        assert.equal((await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body })).status, 400, JSON.stringify(body));
      }
    });
    test('bulk + distribute "unassigned" spreads only the students without a division, evenly', async () => {
      // ME semester 3: take 6 students out of their divisions, then create E and distribute
      const stu = (await pool.query('SELECT user_id FROM student_profiles WHERE dept_id=$1 AND semester=3 ORDER BY enrollment_no LIMIT 6', [me])).rows.map((x) => x.user_id);
      await pool.query('UPDATE student_profiles SET division_id=NULL WHERE user_id = ANY($1::uuid[])', [stu]); // (an assigned division can no longer be removed through the API)
      const before = await divsOf(me, 3); const keptSum = before.reduce((a, d) => a + d.n, 0);
      const r = await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: me, semesters: [3], names: ['E'], distribute: 'unassigned' } });
      assert.equal(r.body.assigned, 6);
      const after = await divsOf(me, 3);
      assert.equal(after.reduce((a, d) => a + d.n, 0), keptSum + 6);
      // the 6 go to the emptiest divisions first (C, D, E were empty → 2 each); A and B keep their students
      const n = Object.fromEntries(after.map((d) => [d.name, d.n])); const was = Object.fromEntries(before.map((d) => [d.name, d.n]));
      assert.equal(n.A, was.A); assert.equal(n.B, was.B);
      assert.deepEqual([n.C, n.D, n.E], [2, 2, 2]);
      assert.equal((await pool.query('SELECT count(*)::int n FROM student_profiles WHERE dept_id=$1 AND semester=3 AND division_id IS NULL', [me])).rows[0].n, 0);
    });
    test('divisions are permanent: bulk "all" (re-split everyone) no longer exists and nobody who has a division is moved', async () => {
      const snap = async () => JSON.stringify((await pool.query('SELECT user_id, division_id FROM student_profiles WHERE dept_id=$1 AND semester=5 ORDER BY user_id', [me])).rows);
      const before = await snap();
      assert.equal((await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: me, semesters: [5], names: ['A', 'B', 'C', 'D'], distribute: 'all' } })).status, 400);
      assert.equal((await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: me, semesters: [5], names: ['A', 'B', 'C', 'D'], distribute: 'unassigned' } })).status, 201);
      assert.equal(await snap(), before);
    });
    test('move individual students between divisions; wrong class is refused', async () => {
      meSem3 = await divsOf(me, 3);
      const from = meSem3.find((d) => d.n > 0); const to = meSem3.find((d) => d.id !== from.id);
      const st = (await pool.query('SELECT user_id FROM student_profiles WHERE division_id=$1 LIMIT 1', [from.id])).rows[0].user_id;
      const list = (await api('GET', `/api/timetable/divisions/${to.id}/students`, { token: admin.token })).body;
      assert.equal(list.division.id, to.id); assert.ok(list.students.some((x) => x.id === st && x.divisionId === from.id));
      const locked = await api('PUT', '/api/timetable/students/division', { token: admin.token, body: { studentIds: [st], divisionId: to.id } });
      assert.equal(locked.status, 409); assert.equal(locked.body.code, 'DIVISION_LOCKED'); // a student who has a division keeps it …
      assert.equal((await api('POST', `/api/timetable/students/${st}/detain`, { token: admin.token, body: { note: 'test' } })).status, 200); // … unless detained
      assert.equal((await api('PUT', '/api/timetable/students/division', { token: admin.token, body: { studentIds: [st], divisionId: to.id } })).body.moved, 1);
      assert.equal((await pool.query('SELECT detained FROM student_profiles WHERE user_id=$1', [st])).rows[0].detained, false); // placing ends the detention
      assert.equal((await pool.query('SELECT division_id FROM student_profiles WHERE user_id=$1', [st])).rows[0].division_id, to.id);
      const foreign = (await pool.query('SELECT user_id FROM student_profiles WHERE dept_id=$1 LIMIT 1', [cse])).rows[0].user_id;
      assert.equal((await api('PUT', '/api/timetable/students/division', { token: admin.token, body: { studentIds: [foreign], divisionId: to.id } })).status, 400);
      assert.equal((await api('PUT', '/api/timetable/students/division', { token: admin.token, body: { studentIds: [st], divisionId: null } })).status, 400); // class required to unassign
    });
    test('the student then follows the new division’s timetable', async () => {
      const row = (await pool.query(`SELECT u.login_id, sp.division_id FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.dept_id=$1 AND sp.semester=3 AND sp.division_id IS NOT NULL LIMIT 1`, [me])).rows[0];
      const stu = await login(row.login_id);
      assert.equal((await api('GET', '/api/timetable/me', { token: stu.token })).body.division.id, row.division_id);
    });
    test('deleting a division unassigns its students and removes its slots and teacher overrides', async () => {
      const c = (await divsOf(cse, 3)).find((d) => d.name === 'C');
      const one = (await pool.query('SELECT user_id FROM student_profiles WHERE dept_id=$1 AND semester=3 LIMIT 1', [cse])).rows[0].user_id;
      await pool.query('UPDATE student_profiles SET division_id=NULL WHERE user_id=$1', [one]);
      await api('PUT', '/api/timetable/students/division', { token: admin.token, body: { studentIds: [one], divisionId: c.id } });
      assert.equal((await api('DELETE', `/api/timetable/divisions/${c.id}`, { token: admin.token })).status, 200);
      assert.equal((await pool.query('SELECT count(*)::int n FROM student_profiles WHERE division_id=$1', [c.id])).rows[0].n, 0);
      assert.equal((await api('DELETE', `/api/timetable/divisions/${c.id}`, { token: admin.token })).status, 404);
    });
    test('division changes are audited', async () => {
      const acts = (await pool.query("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'division.%'")).rows.map((x) => x.action);
      for (const a of ['division.create', 'division.rename', 'division.bulk', 'division.assign']) assert.ok(acts.includes(a), a);
    });
  });


  describe('admin Teachers list', () => {
    test('admin sees every professor with what they teach, whose class teacher they are, and their load', async () => {
      await api('POST', '/api/timetable/generate', { token: admin.token, body: { deptId: sub.dept_id, semester: sub.semester, commit: true, seed: 5 } }); // earlier tests cleared some slots
      const r = await api('GET', '/api/admin/teachers', { token: admin.token });
      assert.equal(r.status, 200); assert.equal(r.body.length, 18); // 9 + the 9 Computer Engineering faculty
      const e1 = r.body.find((t) => t.login_id === 'EMP1001');
      assert.ok(e1.teaching.length >= 3 && e1.teaching.every((x) => x.code && x.division && x.class));
      assert.ok(e1.class_teacher_of.length >= 1 && e1.class_teacher_of.every((x) => x.label && typeof x.students === 'number'));
      assert.ok(e1.weekly_periods > 0 && e1.dept_code === 'CSE' && e1.joining_date);
      // the same (subject, division) is never listed under two teachers
      const all = r.body.flatMap((t) => t.teaching.map((x) => `${x.subjectId}|${x.divisionId}`));
      assert.equal(new Set(all).size, all.length);
    });
    test('filters by department and search; only admins may use it', async () => {
      const cse = (await pool.query("SELECT id FROM departments WHERE code='CSE'")).rows[0].id;
      assert.equal((await api('GET', `/api/admin/teachers?deptId=${cse}`, { token: admin.token })).body.length, 3);
      assert.equal((await api('GET', '/api/admin/teachers?q=sharma', { token: admin.token })).body.length, 1);
      assert.equal((await api('GET', '/api/admin/teachers?q=%25', { token: admin.token })).body.length, 0); // wildcard is escaped
      assert.equal((await api('GET', '/api/admin/teachers', { token: p1.token })).status, 403);
    });
  });


  describe('alphabetical sorting when filling divisions', () => {
    const key = (name, mode) => { const parts = name.trim().split(/\s+/); const first = parts[0].toLowerCase(); const last = parts.at(-1).toLowerCase(); return mode === 'surname' ? [last, first] : [first, last]; };
    const cmp = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
    let ece;
    const members = async (divId) => (await pool.query('SELECT u.full_name FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.division_id=$1', [divId])).rows.map((r) => r.full_name);
    const blocks = async (deptId, semester) => { const ds = (await pool.query('SELECT id, name FROM divisions WHERE dept_id=$1 AND semester=$2 ORDER BY name', [deptId, semester])).rows; return Promise.all(ds.map(async (d) => ({ name: d.name, people: await members(d.id) }))); };
    // every name in an earlier division sorts at or before every name in a later one
    const assertAlphabetical = (bl, mode) => {
      const filled = bl.filter((b) => b.people.length);
      for (let i = 1; i < filled.length; i++) {
        const lastOfPrev = filled[i - 1].people.map((n) => key(n, mode)).sort(cmp).at(-1);
        const firstOfNext = filled[i].people.map((n) => key(n, mode)).sort(cmp)[0];
        assert.ok(cmp(lastOfPrev, firstOfNext) <= 0, `${filled[i - 1].name} must come before ${filled[i].name}: ${lastOfPrev} vs ${firstOfNext}`);
      }
    };
    before(async () => { ece = (await pool.query("SELECT id FROM departments WHERE code='ECE'")).rows[0].id; });

    const clear = (deptId, semester) => pool.query('UPDATE student_profiles SET division_id=NULL WHERE dept_id=$1 AND semester=$2', [deptId, semester]);
    test('filling by "first name, then surname": division A holds the first names alphabetically, B the next block', async () => {
      await clear(ece, 3);
      const r = await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: ece, semesters: [3], names: ['A', 'B'], distribute: 'unassigned', sortBy: 'name' } });
      assert.equal(r.status, 201);
      const bl = await blocks(ece, 3);
      assert.deepEqual(bl.map((b) => b.people.length), [10, 10]);
      assertAlphabetical(bl, 'name');
    });
    test('by surname gives a different, surname-ordered split', async () => {
      const before = await blocks(ece, 3);
      await clear(ece, 3);
      await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: ece, semesters: [3], names: ['A', 'B'], distribute: 'unassigned', sortBy: 'surname' } });
      const bl = await blocks(ece, 3);
      assertAlphabetical(bl, 'surname');
      assert.notDeepEqual(bl.map((b) => [...b.people].sort()), before.map((b) => [...b.people].sort()), 'a different ordering must change who is in A');
    });
    test('split evenly (auto-split) honours the order too', async () => {
      await clear(ece, 5);
      assert.equal((await api('POST', '/api/timetable/divisions/auto-split', { token: admin.token, body: { deptId: ece, semester: 5, count: 3, sortBy: 'name' } })).status, 200);
      assertAlphabetical(await blocks(ece, 5), 'name');
      assert.equal((await api('POST', '/api/timetable/divisions/auto-split', { token: admin.token, body: { deptId: ece, semester: 5, count: 2, sortBy: 'nonsense' } })).status, 400);
    });
    test('"fill students without a division" hands the unassigned out alphabetically in contiguous blocks', async () => {
      const ids = (await pool.query('SELECT user_id FROM student_profiles WHERE dept_id=$1 AND semester=3', [ece])).rows.map((r) => r.user_id);
      await clear(ece, 3);
      const r = await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: ece, semesters: [3], names: ['A', 'B', 'C', 'D'], distribute: 'unassigned', sortBy: 'name' } });
      assert.equal(r.body.assigned, 20);
      const bl = await blocks(ece, 3);
      assert.deepEqual(bl.map((b) => b.people.length), [5, 5, 5, 5]);
      assertAlphabetical(bl, 'name');
    });
    test('the "move students" list can be sorted by name, surname or enrollment number', async () => {
      const dv = (await pool.query('SELECT id FROM divisions WHERE dept_id=$1 AND semester=3 ORDER BY name LIMIT 1', [ece])).rows[0].id;
      const list = async (sort) => (await api('GET', `/api/timetable/divisions/${dv}/students?sort=${sort}`, { token: admin.token })).body.students;
      const byName = (await list('name')).map((s) => s.full_name); const bySur = (await list('surname')).map((s) => s.full_name); const byEnr = (await list('enrollment')).map((s) => s.enrollment_no);
      assert.deepEqual(byName.map((n) => key(n, 'name')), byName.map((n) => key(n, 'name')).sort(cmp));
      assert.deepEqual(bySur.map((n) => key(n, 'surname')), bySur.map((n) => key(n, 'surname')).sort(cmp));
      assert.deepEqual(byEnr, [...byEnr].sort());
      assert.equal((await api('GET', `/api/timetable/divisions/${dv}/students?sort=hax`, { token: admin.token })).status, 400);
    });
    test('names with several words, extra spaces and mixed case sort sensibly', async () => {
      const dept = (await pool.query("SELECT id FROM departments WHERE code='ME'")).rows[0].id;
      const rows = (await pool.query('SELECT sp.user_id FROM student_profiles sp WHERE sp.dept_id=$1 AND sp.semester=3 ORDER BY sp.enrollment_no LIMIT 4', [dept])).rows.map((r) => r.user_id);
      const names = ['  zara   Khan ', 'aarav kumar Singh', 'Aarav Patel', 'ZARA abdul'];
      for (const [i, id] of rows.entries()) await pool.query('UPDATE users SET full_name=$2 WHERE id=$1', [id, names[i]]);
      await pool.query('UPDATE student_profiles SET division_id=NULL WHERE user_id = ANY($1::uuid[])', [rows]);
      await api('POST', '/api/timetable/divisions/bulk', { token: admin.token, body: { deptId: dept, semesters: [3], names: ['A', 'B'], distribute: 'unassigned', sortBy: 'name' } });
      const dv = (await pool.query("SELECT id FROM divisions WHERE dept_id=$1 AND semester=3 AND name='A'", [dept])).rows[0].id;
      const list = (await api('GET', `/api/timetable/divisions/${dv}/students?sort=name`, { token: admin.token })).body.students.filter((s) => names.includes(s.full_name)).map((s) => s.full_name.trim());
      assert.deepEqual(list, ['Aarav Patel', 'aarav kumar Singh', 'ZARA abdul', 'zara   Khan'].map((n) => n.trim()).filter((n) => list.includes(n)));
    });
  });


  describe('which semesters Timetable Setup lists', () => {
    test('by default: every semester that has subjects, students or divisions', async () => {
      const r = (await api('GET', '/api/timetable/classes', { token: admin.token })).body;
      assert.deepEqual([...new Set(r.map((c) => c.semester))].sort(), [3, 5, 7]); // current semesters only (3, 5 and Computer Engineering's 7); finished ones kept on record are not timetabled
    });
    test('all=1 lists semesters 1-8 for every department, including empty ones you can still add divisions to', async () => {
      const r = (await api('GET', '/api/timetable/classes?all=1', { token: admin.token })).body;
      assert.equal(r.length, 4 * 8);
      const s1 = r.find((c) => c.deptCode === 'CSE' && c.semester === 6);
      assert.equal(s1.students, 0); assert.equal(s1.subjects, 0); assert.deepEqual(s1.divisions, []);
      const add = await api('POST', '/api/timetable/divisions', { token: admin.token, body: { deptId: s1.deptId, semester: 6, name: 'A' } });
      assert.equal(add.status, 201);
      const again = (await api('GET', '/api/timetable/classes', { token: admin.token })).body;
      assert.ok(again.some((c) => c.deptCode === 'CSE' && c.semester === 6), 'a class with a division now shows up by default');
      assert.equal((await api('GET', '/api/timetable/classes?all=2', { token: admin.token })).status, 400);
    });
    test('a professor with timetable permission only gets their own department’s semesters', async () => {
      const r = (await api('GET', '/api/timetable/classes?all=1', { token: p1.token })).body;
      assert.equal(r.length, 8); assert.ok(r.every((c) => c.deptCode === 'CSE'));
    });
  });

});
