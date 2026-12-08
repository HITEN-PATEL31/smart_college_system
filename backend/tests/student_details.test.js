// First-login personal + parent details (modelled on the Student Mentoring Book), Aadhaar protection and who may see it (real PostgreSQL)
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import bcrypt from 'bcryptjs';

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL && 'TEST_DATABASE_URL is not set';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_URL || process.env.DATABASE_URL;
process.env.RATE_LIMIT_DISABLED = '1';
process.env.BCRYPT_ROUNDS = '4';
process.env.AUTH_CACHE_TTL_MS = '0';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let server; let base; let pool;
const api = async (method, url, { token, body, form } = {}) => {
  const res = await fetch(base + url, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: form ?? (body ? JSON.stringify(body) : undefined) });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, body: json };
};
const login = async (id) => { const r = await api('POST', '/api/auth/login', { body: { identifier: id, password: 'Demo@12345' } }); assert.equal(r.status, 200, id); return { token: r.body.accessToken, user: r.body.user }; };

const AADHAAR = '234567890124'; // synthetic number with a valid check digit
const good = () => ({
  nameAs12th: 'TEST STUDENT ONE', nameAsAadhaar: 'Test Student One', aadhaar: '2345 6789 0124', dob: '2005-08-31', gender: 'male', bloodGroup: 'B+', heightCm: 168, weightKg: 70.5,
  medicalHistory: '', phone: '98765 43210', phone2: '', email: 'one.student@example.com', email2: '', permanentAddress: '22 Sample Heritage, Sample Town, Gujarat',
  localAddress: 'Room 12, Sample Hostel', transport: 'two_wheeler', emergencyContact: '9825000001, 9825000002',
  father: { name: 'Sample Father', occupation: 'Business', phone: '9825000001', phone2: '', email: 'father@example.com', email2: '' },
  mother: { name: 'Sample Mother', occupation: 'Homemaker', phone: '9825000002' },
  guardian: { name: '', occupation: '', phone: '' }, declaration: true,
});

describe('student details on first login (real PostgreSQL)', { skip }, () => {
  let admin; let stu; let other; let mentor; let teacher;
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    [admin, stu, other] = await Promise.all(['admin', '24CSE0001', '24CSE0002'].map(login));
    const dv = (await pool.query('SELECT dv.mentor_id, dv.id FROM student_profiles sp JOIN divisions dv ON dv.id=sp.division_id WHERE sp.user_id=$1', [stu.user.id])).rows[0];
    mentor = await login((await pool.query('SELECT login_id FROM users WHERE id=$1', [dv.mentor_id])).rows[0].login_id);
    teacher = await login((await pool.query('SELECT u.login_id FROM subject_teachers st JOIN users u ON u.id=st.professor_id WHERE st.division_id=$1 AND st.professor_id <> $2 LIMIT 1', [dv.id, dv.mentor_id])).rows[0].login_id);
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });
  const put = (body, who = stu) => api('PUT', '/api/student/details', { token: who.token, body });

  test('a student who has not filled the details is flagged at login; staff are not', async () => {
    assert.equal(stu.user.needsDetails, true); assert.equal(admin.user.needsDetails, false); assert.equal(mentor.user.needsDetails, false);
    const me = await api('GET', '/api/auth/me', { token: stu.token }); assert.equal(me.body.user.needsDetails, true);
    const d = (await api('GET', '/api/student/details', { token: stu.token })).body;
    assert.equal(d.completed, false); assert.equal(d.aadhaarMasked, null); assert.equal(d.enrollmentNo, '24CSE0001');
  });

  test('validation: Aadhaar checksum, phone, required parents, declaration, unknown fields', async () => {
    const bad = async (patch) => { const r = await put({ ...good(), ...patch }); assert.equal(r.status, 400, JSON.stringify(patch)); return r.body.details.map((x) => x.path); };
    assert.ok((await bad({ aadhaar: '234567890123' })).includes('aadhaar'));            // wrong check digit
    assert.ok((await bad({ aadhaar: '123456789012' })).includes('aadhaar'));            // cannot start with 0/1
    assert.ok((await bad({ phone: '12ab' })).includes('phone'));
    assert.ok((await bad({ email: 'not-an-email' })).includes('email'));
    assert.ok((await bad({ father: { name: '', occupation: '', phone: '' } })).some((p) => p.startsWith('father')));
    assert.ok((await bad({ mother: undefined })).includes('mother'));
    assert.ok((await bad({ declaration: false })).includes('declaration'));
    assert.ok((await bad({ emergencyContact: 'call me' })).includes('emergencyContact'));
    assert.ok((await bad({ heightCm: 20 })).includes('heightCm'));
    assert.ok((await bad({ guardian: { name: 'Local Guardian', occupation: '', phone: '' } })).includes('guardian.phone')); // a named guardian needs a phone
    assert.equal((await put({ ...good(), isAdmin: true })).status, 400);                // mass-assignment guard
    assert.equal((await pool.query('SELECT 1 FROM student_details WHERE completed_at IS NOT NULL')).rowCount, 0, 'nothing saved by failed attempts');
  });

  test('a valid submission is saved: the Aadhaar number is encrypted, the profile fields are kept in step, login no longer asks again', async () => {
    const r = await put(good()); assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = (await pool.query('SELECT * FROM student_details WHERE student_id=$1', [stu.user.id])).rows[0];
    assert.ok(row.completed_at && row.declaration_at); assert.equal(row.aadhaar_last4, '0124');
    assert.ok(row.aadhaar_enc.startsWith('v1:') && !row.aadhaar_enc.includes(AADHAAR), 'encrypted, not plain');
    assert.ok(!JSON.stringify(row).includes(AADHAAR));
    const u = (await pool.query('SELECT u.phone, u.email, sp.dob::text, sp.gender, sp.blood_group, sp.address, sp.guardian_name, sp.guardian_phone FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=$1', [stu.user.id])).rows[0];
    assert.deepEqual(u, { phone: '9876543210', email: 'one.student@example.com', dob: '2005-08-31', gender: 'male', blood_group: 'B+', address: '22 Sample Heritage, Sample Town, Gujarat', guardian_name: 'Sample Father', guardian_phone: '9825000001' });
    assert.equal((await login('24CSE0001')).user.needsDetails, false);
    const d = (await api('GET', '/api/student/details', { token: stu.token })).body;
    assert.equal(d.completed, true); assert.equal(d.aadhaarMasked, 'XXXX XXXX 0124'); assert.equal(JSON.stringify(d).includes(AADHAAR), false, 'the API never returns the full number to the student');
    assert.equal(d.form.father.name, 'Sample Father'); assert.equal(d.form.transport, 'two_wheeler'); assert.equal(d.form.heightCm, 168);
  });

  test('later edits keep the Aadhaar number unless a new one is sent; a taken email is refused', async () => {
    const { aadhaar, ...noAadhaar } = good();
    assert.equal((await put({ ...noAadhaar, weightKg: 71, transport: 'college_bus' })).status, 200);
    assert.equal((await api('GET', '/api/student/details', { token: stu.token })).body.form.weightKg, 71);
    assert.equal((await api('GET', `/api/mentor/students/${stu.user.id}/aadhaar`, { token: admin.token })).body.aadhaar, '2345 6789 0124');
    const taken = (await pool.query('SELECT email FROM users WHERE id=$1', [other.user.id])).rows[0].email;
    assert.equal((await put({ ...noAadhaar, email: taken })).status, 409);
    assert.equal((await put({ ...noAadhaar, email: 'one.student@example.com', aadhaar: '3456 7890 1234' })).status, 400); // checksum fails
  });

  test('every student has their own details — nobody can read or write another student’s', async () => {
    const mine = (await api('GET', '/api/student/details', { token: other.token })).body;
    assert.equal(mine.completed, false); assert.equal(mine.enrollmentNo, '24CSE0002');
    assert.equal((await api('GET', '/api/student/details', { token: admin.token })).status, 403);
    assert.equal((await api('GET', '/api/student/details')).status, 401);
  });

  test('parent photo upload (PNG) attaches to the father; unknown person is refused', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const form = new FormData(); form.append('file', new Blob([png], { type: 'image/png' }), 'dad.png');
    const r = await api('POST', '/api/student/details/photo/father', { token: stu.token, form });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.match(r.body.photoUrl, /^\/uploads\//);
    assert.equal((await api('GET', '/api/student/details', { token: stu.token })).body.form.father.photoUrl, r.body.photoUrl);
    assert.equal((await put({ ...good(), aadhaar: undefined })).status, 200);                                        // saving again keeps the photo
    assert.equal((await api('GET', '/api/student/details', { token: stu.token })).body.form.father.photoUrl, r.body.photoUrl);
    assert.equal((await api('POST', '/api/student/details/photo/uncle', { token: stu.token, form })).status, 400);
  });

  test('admin and the class teacher see the details with the Aadhaar masked; showing it is audited; other teachers cannot', async () => {
    for (const who of [admin, mentor]) {
      const d = (await api('GET', `/api/mentor/students/${stu.user.id}/record`, { token: who.token })).body.details;
      assert.equal(d.completed, true); assert.equal(d.aadhaarMasked, 'XXXX XXXX 0124'); assert.equal(d.father.name, 'Sample Father'); assert.equal(d.nameAsAadhaar, 'Test Student One');
      assert.equal(JSON.stringify(d).includes(AADHAAR), false);
    }
    const before = (await pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action='student.aadhaar.view'")).rows[0].n;
    assert.equal((await api('GET', `/api/mentor/students/${stu.user.id}/aadhaar`, { token: mentor.token })).body.aadhaar, '2345 6789 0124');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action='student.aadhaar.view'")).rows[0].n, before + 1);
    assert.equal((await api('GET', `/api/mentor/students/${stu.user.id}/aadhaar`, { token: teacher.token })).status, 403);
    assert.equal((await api('GET', `/api/mentor/students/${stu.user.id}/aadhaar`, { token: stu.token })).status, 403);
    const pending = (await api('GET', `/api/mentor/students/${other.user.id}/record`, { token: admin.token })).body.details;
    assert.equal(pending.completed, false);
  });
  describe('what if the student stops half-way (new password set, then logout / network loss / app closed)', () => {
    const TEMP = 'Temp@12345'; const NEW = 'MyOwn@Pass99';
    let fresh;
    before(async () => {
      // a brand-new student exactly as onboarding creates them: one-time password, must change it, details never filled
      await pool.query("UPDATE users SET password_hash=$2, must_change_password=true, token_version=token_version+1 WHERE login_id=$1", ['24CSE0003', bcrypt.hashSync(TEMP, 4)]);
      fresh = (await pool.query("SELECT id FROM users WHERE login_id='24CSE0003'")).rows[0].id;
    });
    const loginWith = (pw) => api('POST', '/api/auth/login', { body: { identifier: '24CSE0003', password: pw } });

    test('one-time password → new password → logout → the next login still goes to the details form (the flag lives on the server)', async () => {
      const first = await loginWith(TEMP); assert.equal(first.status, 200);
      assert.equal(first.body.user.mustChangePassword, true); assert.equal(first.body.user.needsDetails, true);
      // nothing but the password change is reachable with the one-time password
      assert.equal((await api('GET', '/api/student/details', { token: first.body.accessToken })).status, 403);
      const changed = await api('POST', '/api/auth/change-password', { token: first.body.accessToken, body: { currentPassword: TEMP, newPassword: NEW } });
      assert.equal(changed.status, 200); assert.equal(changed.body.user.mustChangePassword, false); assert.equal(changed.body.user.needsDetails, true);
      // "logout / app killed / network lost": the client forgets everything. A new login anywhere, any time later:
      const again = await loginWith(NEW); assert.equal(again.status, 200);
      assert.equal(again.body.user.needsDetails, true, 'still asked, nothing was lost');
      assert.equal((await api('GET', '/api/auth/me', { token: again.body.accessToken })).body.user.needsDetails, true);
      assert.equal((await api('POST', '/api/auth/refresh', { body: { refreshToken: again.body.refreshToken } })).body.user.needsDetails, true);
      assert.equal((await loginWith(TEMP)).status, 401);                                                         // the one-time password is dead
    });

    test('half-filled answers are kept on the server: reopen on another device and they are there (without the Aadhaar number)', async () => {
      const t = (await loginWith(NEW)).body.accessToken;
      const put = (body) => api('PUT', '/api/student/details/draft', { token: t, body });
      assert.equal((await put({ nameAs12th: 'HALF FILLED', heightCm: '171', father: { name: 'Half Father', phone: '98250' }, transport: 'car' })).status, 200);
      assert.equal((await put({ aadhaar: '234567890124' })).status, 400, 'the draft never takes the Aadhaar number');
      assert.equal((await put({ declaration: true })).status, 400); assert.equal((await put({ isAdmin: 1 })).status, 400);
      assert.equal((await pool.query("SELECT draft::text LIKE '%234567890124%' AS leak FROM student_details WHERE student_id=$1", [fresh])).rows[0].leak, false);
      // another device, later
      const t2 = (await loginWith(NEW)).body.accessToken;
      const d = (await api('GET', '/api/student/details', { token: t2 })).body;
      assert.equal(d.completed, false); assert.equal(d.hasDraft, true);
      assert.equal(d.form.nameAs12th, 'HALF FILLED'); assert.equal(d.form.father.name, 'Half Father'); assert.equal(d.form.transport, 'car'); assert.equal(String(d.form.heightCm), '171');
      assert.equal(d.form.phone, (await pool.query("SELECT phone FROM users WHERE id=$1", [fresh])).rows[0].phone ?? '', 'fields not typed yet keep what the college knows');
      // the class teacher / admin never see an unsent draft
      const staff = (await api('GET', `/api/mentor/students/${fresh}/record`, { token: admin.token })).body.details;
      assert.equal(staff.completed, false); assert.equal(staff.nameAs12th, ''); assert.equal(JSON.stringify(staff).includes('HALF FILLED'), false);
    });

    test('finishing saves everything, clears the draft, and every other device stops asking (even one that still holds the old flag)', async () => {
      const t = (await loginWith(NEW)).body.accessToken;
      const r = await api('PUT', '/api/student/details', { token: t, body: { ...good(), email: 'third.student@example.com' } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal((await pool.query('SELECT draft FROM student_details WHERE student_id=$1', [fresh])).rows[0].draft, null);
      const me = await api('GET', '/api/auth/me', { token: t }); assert.equal(me.body.user.needsDetails, false);     // a stale device re-syncs with this
      assert.equal((await loginWith(NEW)).body.user.needsDetails, false);
      // a late draft from a slow device cannot overwrite the finished form
      await api('PUT', '/api/student/details/draft', { token: t, body: { nameAs12th: 'LATE OVERWRITE' } });
      assert.equal((await api('GET', '/api/student/details', { token: t })).body.form.nameAs12th, 'TEST STUDENT ONE');
    });

    test('a failed save (invalid data / server unreachable) changes nothing, and sending the same form again is safe', async () => {
      const t = (await loginWith(NEW)).body.accessToken;
      const before = JSON.stringify((await api('GET', '/api/student/details', { token: t })).body.form);
      assert.equal((await api('PUT', '/api/student/details', { token: t, body: { ...good(), aadhaar: undefined, phone: 'bad' } })).status, 400);
      assert.equal(JSON.stringify((await api('GET', '/api/student/details', { token: t })).body.form), before);
      const body = { ...good(), aadhaar: undefined, email: 'third.student@example.com' };
      const [a, b] = await Promise.all([api('PUT', '/api/student/details', { token: t, body }), api('PUT', '/api/student/details', { token: t, body })]);
      assert.deepEqual([a.status, b.status], [200, 200]);                                                           // a double-tap / retry after a timeout
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM student_details WHERE student_id=$1', [fresh])).rows[0].n, 1);
    });
  });
});
