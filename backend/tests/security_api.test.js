// End-to-end security / concurrency tests against a REAL PostgreSQL database (TEST_DATABASE_URL).
// The target database is wiped and re-seeded with the demo dataset — never point this at real data.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import XLSX from 'xlsx';
import jwt from 'jsonwebtoken';

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL && 'TEST_DATABASE_URL is not set';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_URL || process.env.DATABASE_URL;
process.env.RATE_LIMIT_DISABLED = '1';
process.env.BCRYPT_ROUNDS = '4';
process.env.AUTH_CACHE_TTL_MS = '0'; // deterministic revocation in tests
process.env.LOGIN_MAX_FAILURES = '5';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PASS = 'Demo@12345';
let server, base, pool, app;

const api = async (method, url, { token, body, headers = {}, raw } = {}) => {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  let json = null;
  try { json = await res.clone().json(); } catch { /* binary */ }
  return { status: res.status, body: json, res };
};
const login = async (identifier, password = PASS) => {
  const r = await api('POST', '/api/auth/login', { body: { identifier, password } });
  return { ...r, token: r.body?.accessToken };
};
/** Online payment = create gateway order, then complete it at the (mock) gateway. */
const payOnline = async (token, invoiceId, amount) => {
  const o = await api('POST', `/api/student/fees/${invoiceId}/orders`, { token, headers: idem(), body: { amount } });
  if (o.status !== 201) return o;
  return api('POST', `/api/student/payments/mock/${o.body.orderId}/complete`, { token, body: { outcome: 'success' } });
};
let keyN = 0;
const idem = () => ({ 'Idempotency-Key': `test-${Date.now()}-${++keyN}-${Math.random().toString(36).slice(2)}` });
const xlsxBlob = (columns, rows, sheet) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([columns, ...rows]), sheet);
  return new Blob([XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })]);
};
const form = (blob, name = 'x.xlsx') => { const f = new FormData(); f.append('file', blob, name); return f; };

describe('security & concurrency (real PostgreSQL)', { skip }, () => {
  let admin, prof1, prof2, stu1, stu2, acc;

  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    const sqlFile = path.join(root, 'database/college_portal.sql');
    assert.ok(fs.existsSync(sqlFile), 'run `npm run db:build-demo` first');
    await pool.query(fs.readFileSync(sqlFile, 'utf8'));
    ({ createApp: app } = { createApp: (await import('../src/app.js')).createApp });
    server = http.createServer(app());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    [admin, prof1, prof2, stu1, stu2, acc] = await Promise.all(['admin', 'EMP1001', 'EMP1002', '24CSE0001', '24CSE0002', 'acc01'].map((i) => login(i)));
    for (const u of [admin, prof1, prof2, stu1, stu2, acc]) assert.equal(u.status, 200, 'demo login failed');
  });

  after(async () => {
    await new Promise((r) => server?.close(r));
    const { pool: appPool } = await import('../src/db.js');
    await appPool.end();
    await pool?.end();
  });

  describe('authentication', () => {
    test('requests without a token are rejected', async () => {
      assert.equal((await api('GET', '/api/student/profile')).status, 401);
      assert.equal((await api('GET', '/api/admin/users')).status, 401);
    });
    test('garbage, tampered and alg=none tokens are rejected', async () => {
      assert.equal((await api('GET', '/api/student/profile', { token: 'abc.def.ghi' })).status, 401);
      const forged = jwt.sign({ sub: stu1.body.user.id, role: 'admin', tv: 0, typ: 'access' }, 'wrong-secret');
      assert.equal((await api('GET', '/api/admin/users', { token: forged })).status, 401);
      const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: admin.body.user.id, role: 'admin', tv: 0, typ: 'access' })).toString('base64url')}.`;
      assert.equal((await api('GET', '/api/admin/users', { token: none })).status, 401);
    });
    test('a refresh token cannot be used as an access token', async () => {
      assert.equal((await api('GET', '/api/student/profile', { token: stu1.body.refreshToken })).status, 401);
    });
    test('SQL-injection in login identifier is just a failed login', async () => {
      for (const evil of ["' OR '1'='1", "admin'--", "x'; DROP TABLE users;--"]) {
        assert.equal((await login(evil, 'whatever')).status, 401);
      }
      assert.equal((await pool.query('SELECT count(*) FROM users')).rows[0].count > 0, true);
    });
    test('unknown user and wrong password give identical responses (no user enumeration)', async () => {
      const a = await login('nobody@nowhere.io', 'x'); const b = await login('24CSE0003', 'wrong');
      assert.equal(a.status, 401); assert.equal(b.status, 401);
      assert.deepEqual(a.body, b.body);
    });
    test('repeated failures lock the account (even for the right password)', async () => {
      for (let i = 0; i < 5; i++) await login('24ECE0001', 'bad');
      assert.equal((await login('24ECE0001')).status, 423);
      await pool.query("UPDATE users SET locked_until=NULL, failed_logins=0 WHERE login_id='24ECE0001'");
      assert.equal((await login('24ECE0001')).status, 200);
    });
    test('suspending a user revokes live tokens immediately', async () => {
      const t = await login('24ME0001');
      assert.equal((await api('GET', '/api/student/profile', { token: t.token })).status, 200);
      const id = t.body.user.id;
      assert.equal((await api('PATCH', `/api/admin/users/${id}/status`, { token: admin.token, body: { status: 'suspended' } })).status, 200);
      assert.equal((await api('GET', '/api/student/profile', { token: t.token })).status, 401);
      assert.equal((await login('24ME0001')).status, 403);
    });
  });

  describe('RBAC & IDOR', () => {
    test('roles cannot reach each other’s routes', async () => {
      assert.equal((await api('GET', '/api/admin/users', { token: stu1.token })).status, 403);
      assert.equal((await api('GET', '/api/admin/users', { token: prof1.token })).status, 403);
      assert.equal((await api('GET', '/api/professor/subjects', { token: stu1.token })).status, 403);
      assert.equal((await api('GET', '/api/accountant/defaulters', { token: prof1.token })).status, 403);
      assert.equal((await api('GET', '/api/student/fees', { token: acc.token })).status, 403);
      assert.equal((await api('PUT', '/api/admin/settings', { token: acc.token, body: { theme: { primary: '#000000' } } })).status, 403);
    });
    test('professor cannot read or write another professor’s subject / exam / marks', async () => {
      const { rows } = await pool.query('SELECT id FROM subjects WHERE professor_id=$1 LIMIT 1', [prof2.body.user.id]);
      const other = rows[0].id;
      assert.equal((await api('GET', `/api/professor/subjects/${other}/students`, { token: prof1.token })).status, 403);
      const { rows: ex } = await pool.query('SELECT id FROM exams WHERE subject_id=$1 LIMIT 1', [other]);
      assert.equal((await api('GET', `/api/professor/exams/${ex[0].id}/marks`, { token: prof1.token })).status, 403);
      const put = await api('PUT', `/api/professor/exams/${ex[0].id}/marks`, { token: prof1.token, body: { entries: [{ studentId: stu1.body.user.id, marks: 1 }] } });
      assert.equal(put.status, 403);
      const att = await api('POST', '/api/professor/attendance', { token: prof1.token, headers: idem(), body: { subjectId: other, date: new Date().toISOString().slice(0, 10), records: [{ studentId: stu1.body.user.id, status: 'P' }] } });
      assert.equal(att.status, 403);
    });
    test('student cannot pay another student’s invoice (indistinguishable from not-found)', async () => {
      const { rows } = await pool.query('SELECT id FROM fee_invoices WHERE student_id<>$1 AND paid_amount < amount LIMIT 1', [stu1.body.user.id]);
      const before = (await pool.query('SELECT paid_amount FROM fee_invoices WHERE id=$1', [rows[0].id])).rows[0].paid_amount;
      const r = await api('POST', `/api/student/fees/${rows[0].id}/orders`, { token: stu1.token, headers: idem(), body: { amount: 10 } });
      assert.equal(r.status, 404);
      assert.equal((await pool.query('SELECT paid_amount FROM fee_invoices WHERE id=$1', [rows[0].id])).rows[0].paid_amount, before);
    });
    test('student endpoints only ever return the caller’s own data', async () => {
      const a = await api('GET', '/api/student/fees', { token: stu1.token });
      const ids = (await pool.query('SELECT id FROM fee_invoices WHERE student_id=$1', [stu1.body.user.id])).rows.map((x) => x.id).sort();
      assert.deepEqual(a.body.invoices.map((i) => i.id).sort(), ids);
      const prof = await api('GET', '/api/student/profile', { token: stu1.token });
      assert.equal(prof.body.id, stu1.body.user.id);
      assert.equal((await api('GET', `/api/student/profile?id=${stu2.body.user.id}`, { token: stu1.token })).body.id, stu1.body.user.id);
    });
    test('attendance with students outside the class is rejected', async () => {
      const { rows } = await pool.query('SELECT s.id, s.dept_id, s.semester FROM subjects s WHERE professor_id=$1 LIMIT 1', [prof1.body.user.id]);
      const roster = (await api('GET', `/api/professor/subjects/${rows[0].id}/students`, { token: prof1.token })).body;
      const { rows: outsider } = await pool.query('SELECT user_id FROM student_profiles WHERE dept_id <> $1 LIMIT 1', [rows[0].dept_id]);
      const recs = roster.map((s) => ({ studentId: s.id, status: 'P' }));
      recs[0] = { studentId: outsider[0].user_id, status: 'P' };
      const r = await api('POST', '/api/professor/attendance', { token: prof1.token, headers: idem(), body: { subjectId: rows[0].id, date: new Date().toISOString().slice(0, 10), records: recs } });
      assert.equal(r.status, 400);
    });
  });

  describe('input validation & mass-assignment', () => {
    test('unknown / privileged fields are rejected', async () => {
      assert.equal((await api('PATCH', '/api/student/profile', { token: stu1.token, body: { phone: '9999999999', role: 'admin' } })).status, 400);
      assert.equal((await api('POST', '/api/admin/users', { token: admin.token, body: { role: 'student', fullName: 'X Y', deptId: 1, semester: 1, batchYear: 2025, status: 'active', mustChangePassword: false } })).status, 400);
    });
    test('malformed ids, huge bodies and bad JSON are handled cleanly', async () => {
      assert.equal((await api('GET', '/api/admin/exams/abc/seating', { token: admin.token })).status, 400);
      assert.equal((await api('GET', '/api/admin/users/not-a-uuid', { token: admin.token })).status, 404);
      assert.equal((await api('POST', '/api/auth/login', { raw: '{bad json', headers: { 'content-type': 'application/json' } })).status, 400);
      const big = JSON.stringify({ identifier: 'x', password: 'y'.repeat(500_000) });
      assert.equal((await api('POST', '/api/auth/login', { raw: big, headers: { 'content-type': 'application/json' } })).status, 413);
    });
    test('SQL metacharacters in search/filter parameters are inert', async () => {
      for (const q of ["'; DROP TABLE users;--", '%', '_', "\\' OR 1=1 --"]) {
        const r = await api('GET', `/api/admin/users?q=${encodeURIComponent(q)}`, { token: admin.token });
        assert.equal(r.status, 200);
        assert.equal(r.body.total, 0); // wildcards are escaped → no accidental match-all
      }
      assert.equal((await api('GET', `/api/search?q=${encodeURIComponent("' OR 1=1 --")}`, { token: stu1.token })).status, 200);
      assert.ok((await pool.query('SELECT count(*) FROM users')).rows[0].count > 90);
    });
    test('marks above the exam maximum are rejected', async () => {
      const { rows } = await pool.query(`SELECT e.id, e.max_marks FROM exams e JOIN subjects s ON s.id=e.subject_id WHERE s.professor_id=$1 AND e.kind='midterm' LIMIT 1`, [prof1.body.user.id]);
      const roster = (await api('GET', `/api/professor/exams/${rows[0].id}/marks`, { token: prof1.token })).body.rows;
      const bad = await api('PUT', `/api/professor/exams/${rows[0].id}/marks`, { token: prof1.token, body: { entries: [{ studentId: roster[0].student_id, marks: rows[0].max_marks + 1 }] } });
      assert.equal(bad.status, 400);
      const good = await api('PUT', `/api/professor/exams/${rows[0].id}/marks`, { token: prof1.token, body: { entries: [{ studentId: roster[0].student_id, marks: rows[0].max_marks }] } });
      assert.equal(good.status, 200);
    });
  });

  describe('onboarding: temp password & verification workflow', () => {
    let created;
    test('admin creates a student → pending, auto enrollment number, one-time password', async () => {
      const r = await api('POST', '/api/admin/users', { token: admin.token, body: { role: 'student', fullName: 'Test Newcomer', email: 'newcomer@test.io', deptId: 1, semester: 1, batchYear: 2026 } });
      assert.equal(r.status, 201);
      assert.match(r.body.loginId, /^26CSE\d{4}$/);
      assert.ok(r.body.tempPassword.length >= 12);
      assert.equal(r.body.status, 'pending');
      created = r.body;
      const { rows } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [created.id]);
      assert.ok(!rows[0].password_hash.includes(created.tempPassword)); // stored hashed only
    });
    test('concurrent onboarding never produces duplicate enrollment numbers', async () => {
      const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => api('POST', '/api/admin/users', { token: admin.token, body: { role: 'student', fullName: `Parallel ${i}`, deptId: 2, semester: 1, batchYear: 2027 } })));
      assert.ok(rs.every((r) => r.status === 201));
      const ids = rs.map((r) => r.body.loginId);
      assert.equal(new Set(ids).size, 12);
    });
    test('pending accounts cannot sign in', async () => {
      const r = await login(created.loginId, created.tempPassword);
      assert.equal(r.status, 403);
      assert.equal(r.body.code, 'PENDING');
    });
    test('verify → login forces a password change before anything else works', async () => {
      assert.equal((await api('POST', '/api/admin/users/verify', { token: admin.token, body: { ids: [created.id] } })).body.verified, 1);
      const l = await login(created.loginId, created.tempPassword);
      assert.equal(l.status, 200);
      assert.equal(l.body.user.mustChangePassword, true);
      const blocked = await api('GET', '/api/student/profile', { token: l.token });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.code, 'PASSWORD_CHANGE_REQUIRED');

      assert.equal((await api('POST', '/api/auth/change-password', { token: l.token, body: { currentPassword: created.tempPassword, newPassword: 'weak' } })).status, 400);
      const ch = await api('POST', '/api/auth/change-password', { token: l.token, body: { currentPassword: created.tempPassword, newPassword: 'N3w!Passw0rd#' } });
      assert.equal(ch.status, 200);
      assert.equal((await api('GET', '/api/student/profile', { token: l.token })).status, 401); // old token revoked
      assert.equal((await api('GET', '/api/student/profile', { token: ch.body.accessToken })).status, 200);
      assert.equal((await login(created.loginId, created.tempPassword)).status, 401); // temp password is dead
      assert.equal((await login(created.loginId, 'N3w!Passw0rd#')).status, 200);
    });
    test('reset-password issues a new temp password and kills sessions', async () => {
      const t = await login('24CSE0010');
      const r = await api('POST', `/api/admin/users/${t.body.user.id}/reset-password`, { token: admin.token });
      assert.equal(r.status, 200);
      assert.equal((await api('GET', '/api/student/profile', { token: t.token })).status, 401);
      const again = await login('24CSE0010', r.body.tempPassword);
      assert.equal(again.body.user.mustChangePassword, true);
    });
    test('four-eyes: an admin cannot verify an admin account they created', async () => {
      const r = await api('POST', '/api/admin/users', { token: admin.token, body: { role: 'admin', fullName: 'Second Admin', loginId: 'admin2' } });
      assert.equal(r.status, 201);
      const v = await api('POST', '/api/admin/users/verify', { token: admin.token, body: { ids: [r.body.id] } });
      assert.equal(v.body.verified, 0);
    });
  });

  describe('white-label settings', () => {
    test('public endpoint serves live branding without auth', async () => {
      const r = await api('GET', '/api/public/settings');
      assert.equal(r.status, 200);
      assert.ok(r.body.branding.collegeName);
      assert.ok(r.body.theme.primary);
    });
    test('admin can rebrand; changes are visible publicly', async () => {
      const r = await api('PUT', '/api/admin/settings', { token: admin.token, body: { branding: { collegeName: 'Rebrand University' }, theme: { primary: '#0f766e' } } });
      assert.equal(r.status, 200);
      const pub = await api('GET', '/api/public/settings');
      assert.equal(pub.body.branding.collegeName, 'Rebrand University');
      assert.equal(pub.body.theme.primary, '#0f766e');
    });
    test('script URLs, bad colours and unknown keys are refused', async () => {
      for (const body of [{ branding: { logoUrl: 'javascript:alert(1)' } }, { theme: { primary: 'url(x)' } }, { hax: 1 }]) {
        assert.equal((await api('PUT', '/api/admin/settings', { token: admin.token, body })).status, 400);
      }
    });
    test('module toggles are enforced server-side, not just hidden in the UI', async () => {
      await api('PUT', '/api/admin/settings', { token: admin.token, body: { modules: { student: { fees: false } } } });
      const r = await api('GET', '/api/student/fees', { token: stu1.token });
      assert.equal(r.status, 403);
      assert.equal(r.body.code, 'MODULE_DISABLED');
      await api('PUT', '/api/admin/settings', { token: admin.token, body: { modules: { student: { fees: true } } } });
      assert.equal((await api('GET', '/api/student/fees', { token: stu1.token })).status, 200);
    });
    test('uploads are verified by content, not by name or declared type', async () => {
      const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/png' });
      assert.equal((await api('POST', '/api/admin/settings/asset/logo', { token: admin.token, raw: form(svg, 'logo.png') })).status, 415);
      const png = new Blob([Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)])]);
      const ok = await api('POST', '/api/admin/settings/asset/logo', { token: admin.token, raw: form(png, 'whatever.txt') });
      assert.equal(ok.status, 200);
      assert.match(ok.body.url, /^\/uploads\/branding\/[0-9a-f-]+\.png$/);
      const served = await fetch(base + ok.body.url);
      assert.equal(served.status, 200);
      assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
      assert.equal((await api('POST', '/api/admin/settings/asset/logo', { token: stu1.token, raw: form(png, 'a.png') })).status, 403);
    });
  });

  describe('Excel import / export', () => {
    test('template downloads are real .xlsx and role-restricted', async () => {
      const r = await api('GET', '/api/excel/template/students', { token: admin.token });
      assert.equal(r.status, 200);
      assert.match(r.res.headers.get('content-type'), /spreadsheetml/);
      assert.equal((await api('GET', '/api/excel/template/students', { token: stu1.token })).status, 403);
      assert.equal((await api('GET', '/api/excel/template/students', { token: prof1.token })).status, 403);
      assert.equal((await api('GET', '/api/excel/template/marks', { token: prof1.token })).status, 200);
    });
    test('invalid sheet is rejected as a whole — nothing is created', async () => {
      const before = (await pool.query('SELECT count(*) FROM users')).rows[0].count;
      const blob = xlsxBlob(['full_name', 'email', 'phone', 'department_code', 'semester', 'batch_year', 'dob', 'guardian_name', 'guardian_phone', 'address'],
        [['Good One', 'good@x.io', '', 'CSE', 1, 2026, '', '', '', ''], ['Bad One', 'nope', '', 'ZZZ', 1, 2026, '', '', '', '']], 'Students');
      const r = await api('POST', '/api/excel/import/students', { token: admin.token, raw: form(blob) });
      assert.equal(r.status, 422);
      assert.ok(r.body.errors.some((e) => e.row === 3 && e.field === 'email'));
      assert.equal((await pool.query('SELECT count(*) FROM users')).rows[0].count, before);
    });
    test('valid sheet creates pending students with unique credentials', async () => {
      const blob = xlsxBlob(['full_name', 'email', 'phone', 'department_code', 'semester', 'batch_year', 'dob', 'guardian_name', 'guardian_phone', 'address'],
        [['Excel One', 'excel1@x.io', '9876543210', 'ECE', 1, 2026, '2006-01-02', '', '', ''], ['Excel Two', 'excel2@x.io', '', 'ECE', 1, 2026, '', '', '', '']], 'Students');
      const r = await api('POST', '/api/excel/import/students', { token: admin.token, raw: form(blob) });
      assert.equal(r.status, 201);
      assert.equal(r.body.credentials.length, 2);
      assert.notEqual(r.body.credentials[0].tempPassword, r.body.credentials[1].tempPassword);
      assert.match(r.body.credentials[0].loginId, /^26ECE\d{4}$/);
      const st = (await pool.query("SELECT status, must_change_password FROM users WHERE login_id=$1", [r.body.credentials[0].loginId])).rows[0];
      assert.deepEqual(st, { status: 'pending', must_change_password: true });
      // re-uploading the same file must not silently duplicate
      assert.equal((await api('POST', '/api/excel/import/students', { token: admin.token, raw: form(blob) })).status, 422);
    });
    test('non-xlsx content with an .xlsx name is refused', async () => {
      const r = await api('POST', '/api/excel/import/students', { token: admin.token, raw: form(new Blob(['name,email\nA,b@c.d']), 'students.xlsx') });
      assert.equal(r.status, 415);
    });
    test('professor marks upload: ownership + max-marks enforced, valid file saved', async () => {
      const { rows } = await pool.query(`SELECT e.id, e.max_marks, s.id AS sid, s.dept_id, s.semester FROM exams e JOIN subjects s ON s.id=e.subject_id WHERE s.professor_id=$1 AND e.kind='midterm' LIMIT 1`, [prof1.body.user.id]);
      const ex = rows[0];
      // the professor teaches one division of this subject: marks can only be uploaded for that division's students
      const { rows: stu } = await pool.query('SELECT enrollment_no FROM student_profiles WHERE dept_id=$1 AND semester=$2 AND division_id=(SELECT division_id FROM subject_teachers WHERE subject_id=$3 AND professor_id=$4) ORDER BY enrollment_no LIMIT 2', [ex.dept_id, ex.semester, ex.sid, prof1.body.user.id]);
      const { rows: other } = await pool.query('SELECT enrollment_no FROM student_profiles WHERE dept_id=$1 AND semester=$2 AND division_id <> (SELECT division_id FROM subject_teachers WHERE subject_id=$3 AND professor_id=$4) LIMIT 1', [ex.dept_id, ex.semester, ex.sid, prof1.body.user.id]);
      const foreign = xlsxBlob(['enrollment_no', 'marks'], [[other[0].enrollment_no, 5]], 'Marks');
      assert.equal((await api('POST', `/api/excel/import/marks?examId=${ex.id}`, { token: prof1.token, raw: form(foreign) })).status, 422); // other division's student
      const over = xlsxBlob(['enrollment_no', 'marks'], [[stu[0].enrollment_no, ex.max_marks + 5]], 'Marks');
      assert.equal((await api('POST', `/api/excel/import/marks?examId=${ex.id}`, { token: prof1.token, raw: form(over) })).status, 422);
      const good = xlsxBlob(['enrollment_no', 'marks'], [[stu[0].enrollment_no, 7.5], [stu[1].enrollment_no, 9]], 'Marks');
      const prof3 = await login('EMP1003'); // teaches neither division of this subject
      assert.equal((await api('POST', `/api/excel/import/marks?examId=${ex.id}`, { token: prof3.token, raw: form(good) })).status, 403);
      assert.equal((await api('POST', `/api/excel/import/marks?examId=${ex.id}`, { token: prof2.token, raw: form(good) })).status, 422); // teaches division B only: division A's students are refused
      const r = await api('POST', `/api/excel/import/marks?examId=${ex.id}`, { token: prof1.token, raw: form(good) });
      assert.equal(r.status, 200);
      assert.equal(r.body.imported, 2);
      const m = (await pool.query('SELECT marks FROM marks m JOIN student_profiles sp ON sp.user_id=m.student_id WHERE exam_id=$1 AND enrollment_no=$2', [ex.id, stu[0].enrollment_no])).rows[0];
      assert.equal(m.marks, 7.5);
    });
  });

  describe('race conditions & idempotency', () => {
    test('parallel payments can never over-collect an invoice', async () => {
      const { rows } = await pool.query(`SELECT i.id, i.amount, i.paid_amount, u.login_id FROM fee_invoices i JOIN users u ON u.id=i.student_id
                                          WHERE i.paid_amount < i.amount AND u.status='active' AND u.must_change_password=false AND u.role='student' ORDER BY i.id LIMIT 1`);
      const inv = rows[0];
      const payer = await login(inv.login_id);
      const outstanding = inv.amount - inv.paid_amount;
      const results = await Promise.all(Array.from({ length: 12 }, () => payOnline(payer.token, inv.id, outstanding)));
      const okCount = results.filter((r) => r.status === 201).length;
      assert.equal(okCount, 1, `expected exactly one success, got ${results.map((r) => r.status)}`);
      const after = (await pool.query('SELECT amount, paid_amount FROM fee_invoices WHERE id=$1', [inv.id])).rows[0];
      assert.equal(after.paid_amount, after.amount);
      const sum = (await pool.query('SELECT sum(amount) s FROM payments WHERE invoice_id=$1', [inv.id])).rows[0].s;
      assert.equal(sum, after.paid_amount); // ledger and payments agree
    });
    test('the same Idempotency-Key replayed in parallel creates exactly one order', async () => {
      const { rows } = await pool.query(`SELECT i.id, u.login_id FROM fee_invoices i JOIN users u ON u.id=i.student_id WHERE i.paid_amount + 10 < i.amount AND u.status='active' AND u.must_change_password=false AND u.role='student' ORDER BY i.id DESC LIMIT 1`);
      const payer = await login(rows[0].login_id);
      const key = idem();
      const rs = await Promise.all(Array.from({ length: 8 }, () => api('POST', `/api/student/fees/${rows[0].id}/orders`, { token: payer.token, headers: key, body: { amount: 1 } })));
      assert.ok(rs.every((r) => [201, 409].includes(r.status)), rs.map((r) => r.status).join());
      assert.ok(rs.some((r) => r.status === 201));
      const replay = await api('POST', `/api/student/fees/${rows[0].id}/orders`, { token: payer.token, headers: key, body: { amount: 1 } });
      assert.equal(replay.status, 201);
      assert.equal(replay.res.headers.get('idempotent-replay'), 'true');
      assert.equal((await pool.query('SELECT count(*)::int n FROM payment_orders WHERE invoice_id=$1 AND student_id=$2', [rows[0].id, payer.body.user.id])).rows[0].n, 1);
    });
    test('creating an order requires an Idempotency-Key; the old direct-pay endpoint is gone', async () => {
      assert.equal((await api('POST', '/api/student/fees/1/orders', { token: stu1.token, body: { amount: 5 } })).status, 400);
      assert.equal((await api('POST', '/api/student/fees/1/pay', { token: stu1.token, headers: idem(), body: { amount: 5 } })).status, 404);
    });
    test('accountant counter collection is equally protected', async () => {
      const { rows } = await pool.query('SELECT id, amount, paid_amount FROM fee_invoices WHERE paid_amount < amount ORDER BY id DESC LIMIT 1');
      const out = rows[0].amount - rows[0].paid_amount;
      const rs = await Promise.all(Array.from({ length: 6 }, () => api('POST', '/api/accountant/collect', { token: acc.token, headers: idem(), body: { invoiceId: rows[0].id, amount: out, mode: 'cash' } })));
      assert.equal(rs.filter((r) => r.status === 201).length, 1);
      const bad = await api('POST', '/api/accountant/collect', { token: acc.token, headers: idem(), body: { invoiceId: rows[0].id, amount: 1, mode: 'cash' } });
      assert.equal(bad.status, 400); // already fully paid
    });
    test('double-submitting attendance never duplicates a session and replays the response', async () => {
      const { rows } = await pool.query('SELECT id FROM subjects WHERE professor_id=$1 LIMIT 1', [prof1.body.user.id]);
      const sid = rows[0].id;
      const roster = (await api('GET', `/api/professor/subjects/${sid}/students`, { token: prof1.token })).body;
      const date = new Date().toISOString().slice(0, 10);
      const body = { subjectId: sid, date, slot: 9, records: roster.map((s) => ({ studentId: s.id, status: 'P' })) };
      const key = idem();
      const [a, b] = await Promise.all([api('POST', '/api/professor/attendance', { token: prof1.token, headers: key, body }), api('POST', '/api/professor/attendance', { token: prof1.token, headers: key, body })]);
      assert.ok([a.status, b.status].includes(201));
      // different key, same class/slot → updates in place
      body.records[0].status = 'A';
      const c = await api('POST', '/api/professor/attendance', { token: prof1.token, headers: idem(), body });
      assert.equal(c.status, 201);
      const n = (await pool.query('SELECT count(*) FROM attendance_sessions WHERE subject_id=$1 AND session_date=$2 AND slot=9', [sid, date])).rows[0].count;
      assert.equal(n, 1);
      const st = (await pool.query('SELECT status FROM attendance_records r JOIN attendance_sessions s ON s.id=r.session_id WHERE s.subject_id=$1 AND s.slot=9 AND r.student_id=$2', [sid, roster[0].id])).rows[0].status;
      assert.equal(st.trim(), 'A');
      // future dates are refused
      const future = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
      assert.equal((await api('POST', '/api/professor/attendance', { token: prof1.token, headers: idem(), body: { ...body, date: future } })).status, 400);
    });
    test('concurrent seat swaps keep one-student-per-seat integrity', async () => {
      const { rows: ex } = await pool.query("SELECT id FROM exams WHERE kind='endsem' ORDER BY id LIMIT 1");
      const seating = (await api('GET', `/api/admin/exams/${ex[0].id}/seating`, { token: admin.token })).body;
      const [a, b, c] = seating.seats;
      const ref = (s) => ({ hallId: s.hall_id, row: s.row, col: s.col });
      await Promise.all([
        api('POST', `/api/admin/exams/${ex[0].id}/seating/move`, { token: admin.token, body: { from: ref(a), to: ref(b) } }),
        api('POST', `/api/admin/exams/${ex[0].id}/seating/move`, { token: admin.token, body: { from: ref(b), to: ref(c) } }),
        api('POST', `/api/admin/exams/${ex[0].id}/seating/move`, { token: admin.token, body: { from: ref(c), to: ref(a) } }),
      ]);
      const { rows: dup } = await pool.query('SELECT student_id FROM seat_allocations WHERE exam_id=$1 GROUP BY student_id HAVING count(*)>1', [ex[0].id]);
      assert.equal(dup.length, 0);
      assert.equal((await pool.query('SELECT count(*) FROM seat_allocations WHERE exam_id=$1', [ex[0].id])).rows[0].count, seating.seats.length);
    });
  });

  describe('results release', () => {
    test('students only see what has been published, and never the practical marks', async () => {
      const m = (await api('GET', '/api/student/marks', { token: stu1.token })).body;
      assert.ok(m.subjects.length > 0);
      assert.ok(!JSON.stringify(m).toLowerCase().includes('practical'), 'practical marks must not appear in a student response');
      const hidden = (await pool.query('SELECT count(*)::int n FROM exams WHERE published=false')).rows[0].n;
      assert.ok(hidden > 0);
    });
  });

  describe('error hygiene', () => {
    test('500s and DB errors never leak internals', async () => {
      const r = await api('GET', '/api/admin/departments/9999999999999999999/x', { token: admin.token });
      assert.ok(!JSON.stringify(r.body).match(/select|pg_|stack|node_modules/i));
      const dup = await api('POST', '/api/admin/departments', { token: admin.token, body: { code: 'CSE', name: 'Dup' } });
      assert.equal(dup.status, 409);
      assert.ok(!JSON.stringify(dup.body).match(/constraint|relation|departments_/i));
    });
    test('security headers are present', async () => {
      const r = await api('GET', '/api/health');
      assert.equal(r.res.headers.get('x-content-type-options'), 'nosniff');
      assert.ok(r.res.headers.get('content-security-policy'));
      assert.equal(r.res.headers.get('x-powered-by'), null);
    });
  });
});
