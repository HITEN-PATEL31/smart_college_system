// Class teachers (mentors): only the mentor sees full student details; subject teachers see name + attendance and must ask.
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

describe('class teachers & student-information access (real PostgreSQL)', { skip }, () => {
  let admin; let mentor; let teacher; let other; let divA; let divB; let S; let mentorB; let loginOf;
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    // CSE semester 3, division A: mentor EMP1003; EMP1001 teaches it but is NOT the mentor; EMP1004 (ECE) has no relation at all
    const dv = (await pool.query(`SELECT dv.id, dv.name, dv.mentor_id, u.login_id AS mentor_login FROM divisions dv JOIN departments d ON d.id=dv.dept_id JOIN users u ON u.id=dv.mentor_id WHERE d.code='CSE' AND dv.semester=3 ORDER BY dv.name`)).rows;
    divA = dv[0]; divB = dv[1];
    assert.equal(divA.mentor_login, 'EMP1003'); assert.equal(divB.mentor_login, 'EMP1001');
    [admin, mentor, teacher, other, mentorB] = await Promise.all(['admin', divA.mentor_login, 'EMP1002', 'EMP1004', divB.mentor_login].map(login));
    S = (await pool.query('SELECT sp.user_id AS id, u.login_id, u.full_name, u.phone FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.division_id=$1 ORDER BY sp.enrollment_no LIMIT 1', [divA.id])).rows[0];
    loginOf = login;
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });

  const dossier = (who, id = S.id) => api('GET', `/api/mentor/students/${id}`, { token: who.token });
  const request = (who, body = {}) => api('POST', '/api/mentor/requests', { token: who.token, body: { studentId: S.id, fields: ['contact', 'guardian'], reason: 'Need to call the guardian about absences', ...body } });

  describe('who is the class teacher', () => {
    test('every division has a mentor and the student can see theirs', async () => {
      assert.equal((await pool.query('SELECT count(*)::int n FROM divisions WHERE mentor_id IS NULL')).rows[0].n, 0);
      const stu = await loginOf(S.login_id);
      const p = (await api('GET', '/api/student/profile', { token: stu.token })).body;
      assert.ok(p.class_teacher); assert.equal(p.division_name, divA.name);
    });
    test('the class teacher is set in timetable management by an admin or a permitted professor only', async () => {
      const set = (who, id, professorId) => api('PUT', `/api/timetable/divisions/${id}/mentor`, { token: who.token, body: { professorId } });
      assert.equal((await set(teacher, divA.id, teacher.user.id)).status, 403); // no timetable permission
      assert.equal((await set(await loginOf('24CSE0001'), divA.id, teacher.user.id)).status, 403);
      const stu = (await pool.query("SELECT id FROM users WHERE role='student' LIMIT 1")).rows[0].id;
      assert.equal((await set(admin, divA.id, stu)).status, 400); // must be a professor
      assert.equal((await set(admin, divA.id, teacher.user.id)).status, 200);
      assert.equal((await pool.query('SELECT mentor_id FROM divisions WHERE id=$1', [divA.id])).rows[0].mentor_id, teacher.user.id);
      assert.equal((await set(admin, divA.id, mentor.user.id)).status, 200); // restore
      // EMP1001 may manage CSE only
      const ece = (await pool.query("SELECT dv.id FROM divisions dv JOIN departments d ON d.id=dv.dept_id WHERE d.code='ECE' LIMIT 1")).rows[0].id;
      assert.equal((await set(mentorB, ece, mentorB.user.id)).status, 403);
      assert.equal((await set(mentorB, divA.id, mentor.user.id)).status, 200);
    });
  });

  describe('subject teachers see only name + attendance', () => {
    test('the roster a subject teacher gets has no photo, phone, address or guardian — only identity fields', async () => {
      const subj = (await pool.query('SELECT subject_id FROM subject_teachers WHERE division_id=$1 AND professor_id=$2 LIMIT 1', [divA.id, teacher.user.id])).rows[0].subject_id;
      const rows = (await api('GET', `/api/professor/subjects/${subj}/students`, { token: teacher.token })).body;
      assert.ok(rows.length > 0);
      for (const r of rows) assert.deepEqual(Object.keys(r).sort(), ['division_id', 'division_name', 'enrollment_no', 'full_name', 'id']);
    });
    test('a subject teacher’s view of a student: name, enrollment, attendance in their own subjects — nothing else', async () => {
      const r = await dossier(teacher);
      assert.equal(r.status, 200); assert.equal(r.body.access, 'teacher');
      assert.deepEqual(Object.keys(r.body.student).sort(), ['classTeacher', 'deptCode', 'division', 'enrollmentNo', 'fullName', 'id', 'semester']);
      for (const k of ['contact', 'guardian', 'address', 'photoUrl', 'personal', 'fees', 'marks']) assert.equal(k in r.body, false, `${k} must not be visible`);
      const mine = (await pool.query('SELECT s.code FROM subject_teachers st JOIN subjects s ON s.id=st.subject_id WHERE st.division_id=$1 AND st.professor_id=$2', [divA.id, teacher.user.id])).rows.map((x) => x.code).sort();
      assert.deepEqual(r.body.attendance.map((x) => x.code).sort(), mine);
      assert.ok(!JSON.stringify(r.body).includes(S.phone), 'the student’s phone number must not appear anywhere in the response');
    });
    test('a professor with no link to the student gets nothing', async () => {
      assert.equal((await dossier(other)).status, 403);
      assert.equal((await dossier(mentorB)).status, 200); // EMP1001 teaches division A too (as a subject teacher) → limited view only
      assert.equal((await dossier(mentorB)).body.access, 'teacher');
      assert.equal((await dossier(await loginOf('24CSE0001'))).status, 403); // students use their own portal
    });
  });

  describe('the class teacher sees everything about their own division only', () => {
    test('full dossier for the mentor and the admin', async () => {
      for (const who of [mentor, admin]) {
        const r = await dossier(who);
        assert.equal(r.status, 200);
        assert.equal(r.body.access, who === admin ? 'admin' : 'mentor');
        assert.equal(r.body.contact.phone, S.phone); assert.ok(r.body.guardian.name); assert.ok(r.body.address); assert.ok('personal' in r.body); assert.ok(r.body.fees); assert.ok(r.body.marks.subjects.length > 0);
        assert.ok(r.body.attendance.length >= 4); // every subject of the class
      }
    });
    test('the mentor lists their division’s students with contact details and attendance; nobody else can', async () => {
      const r = await api('GET', `/api/mentor/divisions/${divA.id}/students`, { token: mentor.token });
      assert.equal(r.status, 200); assert.equal(r.body.students.length, 10);
      assert.ok(r.body.students.every((s) => s.phone && 'attendancePct' in s));
      for (const who of [teacher, other, mentorB]) assert.equal((await api('GET', `/api/mentor/divisions/${divA.id}/students`, { token: who.token })).status, 404, 'not your division = does not exist');
      assert.equal((await api('GET', `/api/mentor/divisions/${divA.id}/students`, { token: admin.token })).status, 200);
    });
    test('my divisions: a mentor sees only theirs, admin sees all, pending counts included', async () => {
      const mine = (await api('GET', '/api/mentor/divisions', { token: mentor.token })).body;
      assert.ok(mine.length >= 1 && mine.every((d) => typeof d.pending_requests === 'number'));
      assert.ok(mine.some((d) => d.id === divA.id));
      assert.equal((await api('GET', '/api/mentor/divisions', { token: other.token })).body.every((d) => d.dept_code === 'ECE'), true);
      assert.ok((await api('GET', '/api/mentor/divisions', { token: admin.token })).body.length >= 12);
    });
    test('another division’s student is not reachable through the mentor endpoints', async () => {
      const bStudent = (await pool.query('SELECT user_id FROM student_profiles WHERE division_id=$1 LIMIT 1', [divB.id])).rows[0].user_id;
      const r = await dossier(mentor, bStudent); // EMP1003 neither mentors nor (necessarily) teaches B for this student
      const teachesB = (await pool.query('SELECT 1 FROM subject_teachers WHERE division_id=$1 AND professor_id=$2', [divB.id, mentor.user.id])).rowCount > 0;
      assert.ok(teachesB ? r.body.access === 'teacher' : r.status === 403);
      assert.notEqual(r.body.access, 'mentor');
    });
  });

  describe('asking the class teacher for more information', () => {
    let reqId;
    test('the seeded demo request is waiting in its class teacher’s inbox', async () => {
      const seeded = (await pool.query("SELECT r.id, dv.mentor_id FROM student_info_requests r JOIN divisions dv ON dv.id=r.division_id WHERE r.status='pending'")).rows;
      assert.equal(seeded.length, 1);
      const mentorLogin = (await pool.query('SELECT login_id FROM users WHERE id=$1', [seeded[0].mentor_id])).rows[0].login_id;
      const inbox = (await api('GET', '/api/mentor/requests/inbox', { token: (await loginOf(mentorLogin)).token })).body;
      assert.ok(inbox.some((x) => x.id === seeded[0].id));
    });
    test('a subject teacher can ask; duplicates, bad input and strangers are refused', async () => {
      const r = await request(teacher);
      assert.equal(r.status, 201); reqId = r.body.id;
      assert.equal((await request(teacher)).status, 409);                      // already pending
      assert.equal((await request(teacher, { fields: ['salary'] })).status, 400);
      assert.equal((await request(teacher, { fields: [] })).status, 400);
      assert.equal((await request(teacher, { reason: 'x' })).status, 400);
      assert.equal((await request(other)).status, 403);                        // does not teach this student
      assert.equal((await request(mentor)).status, 400);                       // the mentor already has full access
      assert.equal((await request(admin)).status, 400);
      assert.equal((await dossier(teacher)).body.pendingRequest.id, reqId);
      assert.equal('contact' in (await dossier(teacher)).body, false);         // pending ≠ approved
    });
    test('only that division’s class teacher (or an admin) can see and decide it', async () => {
      assert.ok((await api('GET', '/api/mentor/requests/inbox', { token: mentor.token })).body.some((x) => x.id === reqId));
      assert.equal((await api('GET', '/api/mentor/requests/inbox', { token: mentorB.token })).body.some((x) => x.id === reqId), false);
      assert.equal((await api('GET', '/api/mentor/requests/inbox', { token: teacher.token })).body.some((x) => x.id === reqId), false);
      const decide = (who, approve = true, days = 3) => api('POST', `/api/mentor/requests/${reqId}/decide`, { token: who.token, body: { approve, days } });
      assert.equal((await decide(teacher)).status, 404);   // the requester cannot approve their own request
      assert.equal((await decide(mentorB)).status, 404);   // another class's mentor
      assert.equal((await decide(other)).status, 404);
      assert.equal((await api('POST', `/api/mentor/requests/${reqId}/decide`, { token: mentor.token, body: { approve: true, days: 99 } })).status, 400);
      assert.equal((await decide(mentor, true, 3)).status, 200);
      assert.equal((await decide(mentor, true, 3)).status, 404);   // already decided
    });
    test('approval unlocks exactly the requested fields — and nothing more', async () => {
      const r = (await dossier(teacher)).body;
      assert.equal(r.contact.phone, S.phone); assert.ok(r.guardian.name);
      assert.equal('address' in r, false); assert.equal('marks' in r, false); assert.equal('fees' in r, false); assert.equal('personal' in r, false);
      assert.deepEqual(r.granted.sort(), ['contact', 'guardian']);
      const days = (new Date(r.grantExpiresAt) - Date.now()) / 864e5;
      assert.ok(days > 2.9 && days <= 3.01, `expires in ${days} days`);
      assert.equal((await api('GET', '/api/mentor/requests/shared', { token: mentor.token })).body.some((x) => x.id === reqId), true);
    });
    test('access ends at expiry', async () => {
      await pool.query("UPDATE student_info_requests SET expires_at = now() - interval '1 minute' WHERE id=$1", [reqId]);
      const r = (await dossier(teacher)).body;
      assert.equal('contact' in r, false); assert.deepEqual(r.granted, []);
    });
    test('the class teacher can revoke an active approval; denial grants nothing', async () => {
      assert.equal((await request(teacher, { fields: ['address', 'photo'] })).status, 201);
      const id2 = (await api('GET', '/api/mentor/requests/inbox', { token: mentor.token })).body.find((x) => x.requester_name && x.fields.includes('address')).id;
      assert.equal((await api('POST', `/api/mentor/requests/${id2}/decide`, { token: admin.token, body: { approve: true, days: 5 } })).status, 200); // admin may decide too
      assert.equal('address' in (await dossier(teacher)).body, true);
      assert.equal((await api('POST', `/api/mentor/requests/${id2}/revoke`, { token: mentorB.token })).status, 404);
      assert.equal((await api('POST', `/api/mentor/requests/${id2}/revoke`, { token: mentor.token })).status, 200);
      assert.equal('address' in (await dossier(teacher)).body, false);
      assert.equal((await api('POST', `/api/mentor/requests/${id2}/revoke`, { token: mentor.token })).status, 404);
      assert.equal((await request(teacher, { fields: ['academics'] })).status, 201);
      const id3 = (await api('GET', '/api/mentor/requests/inbox', { token: mentor.token })).body.find((x) => x.fields.includes('academics')).id;
      assert.equal((await api('POST', `/api/mentor/requests/${id3}/decide`, { token: mentor.token, body: { approve: false, note: 'Not needed' } })).status, 200);
      const after = (await dossier(teacher)).body; assert.equal('marks' in after, false); assert.equal('address' in after, false);
    });
    test('“academics” approval adds full attendance and published marks', async () => {
      await request(teacher, { fields: ['academics'], reason: 'Reviewing overall performance' });
      const id = (await api('GET', '/api/mentor/requests/inbox', { token: mentor.token })).body.find((x) => x.fields.includes('academics')).id;
      await api('POST', `/api/mentor/requests/${id}/decide`, { token: mentor.token, body: { approve: true, days: 2 } });
      const r = (await dossier(teacher)).body;
      assert.ok(r.marks.subjects.length > 0 && r.attendance.length >= 4);
      assert.equal('contact' in r, false); // still no contact details
    });
    test('a requester sees their own history; others’ requests are invisible', async () => {
      const mine = (await api('GET', '/api/mentor/requests/mine', { token: teacher.token })).body;
      assert.ok(mine.length >= 4 && mine.every((x) => x.requester_name === 'Prof. Kavita Rao'));
      assert.equal((await api('GET', '/api/mentor/requests/mine', { token: other.token })).body.length, 0);
    });
    test('a division with no class teacher cannot be asked — the administrator is told to assign one', async () => {
      await api('PUT', `/api/timetable/divisions/${divA.id}/mentor`, { token: admin.token, body: { professorId: null } });
      await pool.query("UPDATE student_info_requests SET status='denied' WHERE status='pending'");
      const r = await request(teacher, { reason: 'Another reason here' });
      assert.equal(r.status, 409); assert.equal(r.body.code, 'NO_MENTOR');
      await api('PUT', `/api/timetable/divisions/${divA.id}/mentor`, { token: admin.token, body: { professorId: mentor.user.id } });
    });
    test('every grant, denial and revocation is audited', async () => {
      const acts = (await pool.query("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'studentinfo.%'")).rows.map((x) => x.action);
      for (const a of ['studentinfo.request', 'studentinfo.approve', 'studentinfo.deny', 'studentinfo.revoke']) assert.ok(acts.includes(a), a);
    });
  });
});
