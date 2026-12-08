// Results: 150 = Mid-Sem 30 + University (Final) 70 + Practical 50. Students see mid-sem marks and the final GRADE; the practical only feeds the grade.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { subjectResult, gradeFor, gradedGpa, DEFAULT_GRADING } from '../src/lib/grading.js';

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

describe('results: mid-sem + university (final) + practical = 150 (real PostgreSQL)', { skip }, () => {
  let admin; let s3; let s5; let prof;
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    [admin, s3, s5, prof] = await Promise.all(['admin', '24CSE0001', '23CSE0021', 'EMP1001'].map(login));
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });

  const marks = async (who = s3) => (await api('GET', '/api/student/marks', { token: who.token })).body;
  const dbComponents = async (userId, code) => (await pool.query(
    `SELECT e.kind, e.max_marks AS max, m.marks FROM exams e JOIN subjects s ON s.id=e.subject_id LEFT JOIN marks m ON m.exam_id=e.id AND m.student_id=$1 WHERE s.code=$2`, [userId, code])).rows;

  describe('what the student sees', () => {
    test('mid-sem marks (e.g. 15/30), university (final) marks and the final grade — no practical, no total', async () => {
      const m = await marks();
      assert.equal(m.subjects.length, 4);
      for (const s of m.subjects) {
        assert.ok(s.mid && s.mid.max === 30 && s.mid.obtained >= 0 && s.mid.obtained <= 30, `${s.code} mid-sem`);
        assert.equal(s.university, null, `${s.code}: university marks are hidden by default`);
        assert.equal(s.status, 'graded'); assert.ok(s.grade);
        assert.equal('practical' in s, false); assert.equal('total' in s, false); assert.equal('score' in s, false);
      }
      assert.ok(!JSON.stringify(m).toLowerCase().includes('practical'));
      assert.ok(m.gpa > 0);
    });
    test('the grade is computed from all three components out of 150 (4-credit subjects have a practical)', async () => {
      const m = await marks();
      const withPractical = m.subjects.find((s) => s.credits === 4);
      const comps = await dbComponents(s3.user.id, withPractical.code);
      assert.equal(comps.length, 3);
      const expected = subjectResult(comps.map((c) => ({ kind: c.kind, max: c.max, marks: c.marks })));
      assert.equal(expected.total.max, 150);
      assert.equal(withPractical.grade, expected.grade); assert.equal(withPractical.points, expected.points);
      // the practical really matters: remove its effect and the grade can differ
      const without = subjectResult(comps.filter((c) => c.kind !== 'practical').map((c) => ({ kind: c.kind, max: c.max, marks: c.marks })));
      assert.equal(without.total.max, 100);
    });
    test('a theory-only subject (no practical) is graded on the same 150 scale by proportion', async () => {
      const m = await marks();
      const theory = m.subjects.find((s) => s.credits === 3);
      const comps = await dbComponents(s3.user.id, theory.code);
      assert.equal(comps.length, 2);
      const r = subjectResult(comps.map((c) => ({ kind: c.kind, max: c.max, marks: c.marks })));
      assert.equal(r.total.max, 100); assert.equal(theory.grade, gradeFor(r.score).grade);
    });
    test('GPA = credit-weighted grade points of the graded subjects', async () => {
      const m = await marks();
      assert.equal(m.gpa, gradedGpa(m.subjects.map((s) => ({ credits: s.credits, points: s.points }))));
    });
    test('the legend shows percentages (A+ 90–100 %, A 80–89 %, A- 70–79 % …), not raw marks out of 150', async () => {
      const b = (await marks()).bands;
      assert.deepEqual(b.slice(0, 3).map((x) => [x.grade, x.fromPct, x.toPct]), [['A+', 90, 100], ['A', 80, 89], ['A-', 70, 79]]);
      assert.equal(b.at(-1).from, 0); assert.equal(b.at(-1).grade, 'F');
    });
    test('semester 5: only mid-sem is released → marks shown, but no university marks and no grade yet', async () => {
      const m = await marks(s5);
      assert.ok(m.subjects.length > 0);
      for (const s of m.subjects) { assert.ok(s.mid); assert.equal(s.university, null); assert.equal(s.grade, null); assert.equal(s.status, 'awaiting'); }
      assert.equal(m.gpa, 0);
    });
  });

  describe('release rules', () => {
    test('no grade until EVERY component is published: hold the practical and the grade stays hidden', async () => {
      const code = (await marks()).subjects.find((s) => s.credits === 4).code;
      const prac = (await pool.query("SELECT e.id FROM exams e JOIN subjects s ON s.id=e.subject_id WHERE s.code=$1 AND e.kind='practical'", [code])).rows[0].id;
      assert.equal((await api('POST', `/api/admin/exams/${prac}/publish`, { token: admin.token, body: { published: false } })).status, 200);
      const s = (await marks()).subjects.find((x) => x.code === code);
      assert.equal(s.status, 'awaiting'); assert.equal(s.grade, null);
      assert.ok(s.mid, 'mid-sem marks are still visible');
      await api('POST', `/api/admin/exams/${prac}/publish`, { token: admin.token, body: { published: true } });
      assert.equal((await marks()).subjects.find((x) => x.code === code).status, 'graded');
    });
    test('a missing practical mark means "pending", never a made-up grade', async () => {
      const code = (await marks()).subjects.find((s) => s.credits === 4).code;
      const saved = (await pool.query("SELECT m.exam_id, m.marks FROM marks m JOIN exams e ON e.id=m.exam_id JOIN subjects s ON s.id=e.subject_id WHERE s.code=$1 AND e.kind='practical' AND m.student_id=$2", [code, s3.user.id])).rows[0];
      await pool.query('DELETE FROM marks WHERE exam_id=$1 AND student_id=$2', [saved.exam_id, s3.user.id]);
      const s = (await marks()).subjects.find((x) => x.code === code);
      assert.equal(s.status, 'pending'); assert.equal(s.grade, null);
      assert.equal('practical' in s, false);
      await pool.query('INSERT INTO marks (exam_id, student_id, marks) VALUES ($1,$2,$3)', [saved.exam_id, s3.user.id, saved.marks]); // restore for the tests that follow
    });
    test('unpublished university marks are never visible', async () => {
      const code = (await marks(s5)).subjects[0].code;
      const exam = (await pool.query("SELECT e.id FROM exams e JOIN subjects s ON s.id=e.subject_id WHERE s.code=$1 AND e.kind='endsem'", [code])).rows[0].id;
      await pool.query('INSERT INTO marks (exam_id, student_id, marks) VALUES ($1,$2,60) ON CONFLICT DO NOTHING', [exam, s5.user.id]);
      assert.equal((await marks(s5)).subjects.find((x) => x.code === code).university, null);
    });
  });

  describe('admin settings: structure, grade scale and what students may see', () => {
    const put = (g) => api('PUT', '/api/admin/settings', { token: admin.token, body: { grading: g } });
    test('only the admin can change grading', async () => {
      assert.equal((await api('PUT', '/api/admin/settings', { token: prof.token, body: { grading: { showTotal: true } } })).status, 403);
    });
    test('the university marks are hidden by default and can be shown; the total can be shown (off by default)', async () => {
      assert.equal((await marks()).subjects.every((s) => s.university === null && !!s.grade), true); // hidden by default
      assert.equal((await put({ showUniversityMarks: true, showTotal: true })).status, 200);
      const s = (await marks()).subjects.find((x) => x.credits === 4);
      assert.equal(s.total.max, 150); assert.equal('practical' in s, false);
      assert.equal((await put({ showUniversityMarks: false, showTotal: false })).status, 200);
      assert.equal('total' in (await marks()).subjects[0], false);
    });
    test('a custom grade scale changes the grades students get', async () => {
      const before = await marks();
      const scale = [{ grade: 'X', min: 0, points: 1 }, { grade: 'S', min: 1, points: 10 }];
      assert.equal((await put({ scale })).status, 200);
      const after = await marks();
      assert.ok(after.subjects.every((s) => s.grade === 'S' || s.grade === null));
      assert.notDeepEqual(after.subjects.map((s) => s.grade), before.subjects.map((s) => s.grade));
      assert.equal((await put({ scale: DEFAULT_GRADING.scale })).status, 200); // restore
    });
    test('invalid scales and structures are refused', async () => {
      for (const g of [{ scale: [{ grade: 'A', min: 50, points: 9 }, { grade: 'B', min: 50, points: 8 }] }, { scale: [{ grade: 'A', min: 10, points: 9 }, { grade: 'B', min: 5, points: 8 }] },
        { scale: [{ grade: 'A', min: 0, points: 9 }, { grade: 'a', min: 5, points: 8 }] }, { structure: { mid: 30, university: 70, practical: 40 } }, { scale: [{ grade: 'A', min: 0, points: 11 }, { grade: 'B', min: 5, points: 8 }] }, { totalMarks: 0 }, { hax: 1 }]) {
        assert.equal((await put(g)).status, 400, JSON.stringify(g));
      }
    });
    test('changing the structure keeps it consistent (e.g. 20 + 60 + 20 = 100)', async () => {
      assert.equal((await put({ totalMarks: 100, structure: { mid: 20, university: 60, practical: 20 }, scale: [{ grade: 'O', min: 90, points: 10 }, { grade: 'P', min: 40, points: 5 }, { grade: 'F', min: 0, points: 0 }] })).status, 200);
      assert.ok((await marks()).bands[0].to === 100);
      assert.equal((await put({ totalMarks: 150, structure: { mid: 30, university: 70, practical: 50 }, scale: DEFAULT_GRADING.scale })).status, 200);
    });
  });

  describe('standard exams: one of each kind per subject', () => {
    test('creates Mid-Sem / University (Final) / Practical with the configured maximums, only where missing', async () => {
      const sub = (await pool.query("SELECT s.id FROM subjects s WHERE s.code='ME301'")).rows[0].id;
      await pool.query('DELETE FROM exams WHERE subject_id=$1', [sub]);
      const r = await api('POST', '/api/admin/exams/standard', { token: admin.token, body: { subjectIds: [sub], midDate: '2027-01-10', universityDate: '2027-02-20', practicalDate: '2027-02-10' } });
      assert.equal(r.status, 201); assert.equal(r.body.created, 3);
      const ex = (await pool.query('SELECT name, kind, max_marks FROM exams WHERE subject_id=$1 ORDER BY kind', [sub])).rows;
      assert.deepEqual(ex.map((e) => [e.kind, e.max_marks, e.name]), [['endsem', 70, 'University (Final) Exam'], ['midterm', 30, 'Mid-Sem'], ['practical', 50, 'Practical']]);
      // running it again creates nothing: the university exam and the final exam are the same exam
      assert.equal((await api('POST', '/api/admin/exams/standard', { token: admin.token, body: { subjectIds: [sub], midDate: '2027-01-11', universityDate: '2027-02-21', practicalDate: '2027-02-11' } })).body.created, 0);
    });
    test('the database refuses a second exam of the same kind for a subject', async () => {
      const sub = (await pool.query("SELECT s.id FROM subjects s WHERE s.code='ME301'")).rows[0].id;
      const dup = await api('POST', '/api/admin/exams', { token: admin.token, body: { name: 'Final', subjectId: sub, kind: 'endsem', examDate: '2027-03-01', maxMarks: 70 } });
      assert.equal(dup.status, 409);
      assert.equal((await api('POST', '/api/admin/exams', { token: admin.token, body: { name: 'Quiz 1', subjectId: sub, kind: 'internal', examDate: '2027-03-01', maxMarks: 10 } })).status, 201); // other kinds are unlimited
    });
    test('a professor can enter practical marks (max 50) like any other exam', async () => {
      const exam = (await pool.query("SELECT e.id FROM exams e JOIN subjects s ON s.id=e.subject_id WHERE s.code='CS301' AND e.kind='practical'")).rows[0]?.id
        ?? (await pool.query("SELECT e.id FROM exams e JOIN subjects s ON s.id=e.subject_id WHERE s.professor_id=$1 AND e.kind='practical' LIMIT 1", [prof.user.id])).rows[0].id;
      const sheet = (await api('GET', `/api/professor/exams/${exam}/marks`, { token: prof.token }));
      assert.equal(sheet.status, 200); assert.equal(sheet.body.exam.max_marks, 50);
      const sid = sheet.body.rows[0].student_id;
      assert.equal((await api('PUT', `/api/professor/exams/${exam}/marks`, { token: prof.token, body: { entries: [{ studentId: sid, marks: 51 }] } })).status, 400);
      assert.equal((await api('PUT', `/api/professor/exams/${exam}/marks`, { token: prof.token, body: { entries: [{ studentId: sid, marks: 47 }] } })).status, 200);
    });
  });

  describe('who can see the practical marks', () => {
    test('the class teacher and the admin see the full breakdown; a student and a subject teacher do not', async () => {
      const dv = (await pool.query('SELECT sp.division_id, dv.mentor_id FROM student_profiles sp JOIN divisions dv ON dv.id=sp.division_id WHERE sp.user_id=$1', [s3.user.id])).rows[0];
      const mentorLogin = (await pool.query('SELECT login_id FROM users WHERE id=$1', [dv.mentor_id])).rows[0].login_id;
      const mentor = await login(mentorLogin);
      const full = (await api('GET', `/api/mentor/students/${s3.user.id}`, { token: mentor.token })).body.marks;
      const withP = full.subjects.find((s) => s.credits === 4);
      assert.ok(withP.mid && withP.university && withP.practical, 'mentor sees all three components'); assert.ok(withP.total && withP.score != null);
      const adminView = (await api('GET', `/api/mentor/students/${s3.user.id}`, { token: admin.token })).body.marks;
      assert.ok(adminView.subjects.find((s) => s.credits === 4).practical);
      // a subject teacher who is not the mentor: no marks at all until approved, and then the student-style view (no practical)
      const teacherLogin = (await pool.query('SELECT u.login_id FROM subject_teachers st JOIN users u ON u.id=st.professor_id WHERE st.division_id=$1 AND st.professor_id <> $2 AND NOT EXISTS (SELECT 1 FROM student_info_requests r WHERE r.requester_id=st.professor_id AND r.student_id=$3 AND r.status=\'pending\') LIMIT 1', [dv.division_id, dv.mentor_id, s3.user.id])).rows[0].login_id;
      const teacher = await login(teacherLogin);
      assert.equal('marks' in (await api('GET', `/api/mentor/students/${s3.user.id}`, { token: teacher.token })).body, false);
      await api('POST', '/api/mentor/requests', { token: teacher.token, body: { studentId: s3.user.id, fields: ['academics'], reason: 'Reviewing overall performance' } });
      const id = (await api('GET', '/api/mentor/requests/inbox', { token: mentor.token })).body.find((x) => x.fields.includes('academics')).id;
      await api('POST', `/api/mentor/requests/${id}/decide`, { token: mentor.token, body: { approve: true, days: 2 } });
      const shared = (await api('GET', `/api/mentor/students/${s3.user.id}`, { token: teacher.token })).body.marks;
      assert.ok(shared.subjects.length > 0); assert.ok(!JSON.stringify(shared).toLowerCase().includes('practical'));
    });
  });
  describe('statement of marks / grade (transcript)', () => {
    const transcript = async (who = s3) => (await api('GET', '/api/student/transcript', { token: who.token })).body;
    test('semester block: subjects with grades, SPI = Σ(credit × points) / credits, PASS, header, bands', async () => {
      const t = await transcript();
      assert.equal(t.student.enrollmentNo, '24CSE0001'); assert.ok(t.student.programme);
      const sem = t.semesters.find((x) => x.semester === 3);
      assert.equal(sem.subjects.length, 4); assert.ok(sem.heldOn);
      const credits = sem.subjects.reduce((a, x) => a + x.credits, 0); const pts = sem.subjects.reduce((a, x) => a + x.credits * x.points, 0);
      assert.equal(sem.summary.credits, credits); assert.equal(sem.summary.earnedPoints, pts);
      assert.equal(sem.summary.spi, Math.round((pts / credits) * 100) / 100); assert.equal(sem.summary.result, 'PASS');
      assert.ok(t.bands.length >= 2);
      // a semester-3 student already has semesters 1 and 2 on record, each with its own subjects and marks
      assert.deepEqual(t.semesters.map((x) => x.semester), [1, 2, 3]);
      for (const x of t.semesters) { assert.equal(x.subjects.length, 4); assert.equal(x.summary.result, 'PASS'); assert.ok(x.heldOn); }
      assert.notDeepEqual(t.semesters[0].subjects.map((x) => x.code), t.semesters[1].subjects.map((x) => x.code));
      assert.equal(sem.cumulative.attemptedCredits, t.semesters.reduce((a, x) => a + x.summary.credits, 0));
      assert.equal(sem.cumulative.earnedPoints, t.semesters.reduce((a, x) => a + x.summary.earnedPoints, 0));
      assert.equal(t.semesters[0].cumulative.cpi, t.semesters[0].summary.spi);
    });
    test('the mid-sem section lists each subject out of 30 with a total, and practical never appears', async () => {
      const t = await transcript(); const sem = t.semesters.find((x) => x.semester === 3);
      assert.equal(sem.mid.subjects.length, 4);
      assert.ok(sem.mid.subjects.every((x) => x.max === 30));
      assert.equal(sem.mid.obtained, sem.mid.subjects.reduce((a, x) => a + Number(x.obtained), 0)); assert.equal(sem.mid.max, 120);
      assert.ok(!JSON.stringify(t).toLowerCase().includes('practical'));
      assert.ok(sem.subjects.every((x) => !('university' in x)), 'university marks are not on the marksheet');
    });
    test('a semester with only mid-sem released: result AWAITED, mid-sem section present, no SPI claimed', async () => {
      const t = await transcript(s5); const sem = t.semesters.find((x) => x.semester === 5);
      assert.deepEqual(t.semesters.map((x) => x.semester), [1, 2, 3, 4, 5]); // semesters 1-4 are already on record
      assert.ok(sem, 'semester 5 present'); assert.equal(sem.summary.result, 'AWAITED'); assert.equal(sem.summary.credits, 0);
      assert.ok(sem.mid.subjects.length > 0); assert.ok(sem.subjects.every((x) => x.grade === null));
    });
    test('an earlier-semester subject with marks joins the cumulative performance', async () => {
      const before = (await transcript()).semesters;
      const { rows: [sp] } = await pool.query('SELECT dept_id FROM student_profiles WHERE user_id = $1', [s3.user.id]);
      const { rows: [sub] } = await pool.query(`INSERT INTO subjects (dept_id, code, name, semester, credits, weekly_periods) VALUES ($1,'CS2X1','Extra Earlier Course',2,3,0) RETURNING id`, [sp.dept_id]);
      try {
        for (const [name, kind, max, got] of [['Mid-Sem', 'midterm', 30, 20], ['University (Final) Exam', 'endsem', 70, 50]]) {
          const { rows: [e] } = await pool.query(`INSERT INTO exams (name, subject_id, kind, exam_date, max_marks, published) VALUES ($1,$2,$3,'2026-05-10',$4,true) RETURNING id`, [name, sub.id, kind, max]);
          await pool.query('INSERT INTO marks (exam_id, student_id, marks) VALUES ($1,$2,$3)', [e.id, s3.user.id, got]);
        }
        const after = (await transcript()).semesters; // 70 / 100 → 105 / 150 → A-, 8 points, 3 credits → +24 points, +3 credits in semester 2
        const b2 = before.find((x) => x.semester === 2); const a2 = after.find((x) => x.semester === 2);
        assert.equal(a2.summary.earnedPoints, b2.summary.earnedPoints + 24); assert.equal(a2.summary.credits, b2.summary.credits + 3);
        const b3 = before.find((x) => x.semester === 3); const a3 = after.find((x) => x.semester === 3);
        assert.equal(a3.summary.earnedPoints, b3.summary.earnedPoints); // the semester's own SPI is unaffected …
        assert.equal(a3.cumulative.earnedPoints, b3.cumulative.earnedPoints + 24); // … but the cumulative performance counts it
      } finally { await pool.query('DELETE FROM subjects WHERE id = $1', [sub.id]); }
    });
    test('a student only ever sees their own transcript; other roles are refused', async () => {
      assert.equal((await api('GET', '/api/student/transcript', { token: prof.token })).status, 403);
      assert.equal((await api('GET', '/api/student/transcript')).status, 401);
    });
  });
  describe('the complete student record (every semester, teachers, class teacher, everything else)', () => {
    const record = (who, id = s3.user.id) => api('GET', `/api/mentor/students/${id}/record`, { token: who.token });
    test('admin: profile, 3 semesters each with year, division, class teacher and a teacher per subject, plus fees and campus data', async () => {
      const r = await record(admin); assert.equal(r.status, 200, JSON.stringify(r.body));
      const d = r.body;
      assert.equal(d.student.enrollmentNo, '24CSE0001'); assert.ok(d.student.guardian.phone && d.student.address && d.student.classTeacher);
      assert.deepEqual(d.semesters.map((x) => x.semester), [1, 2, 3]);
      for (const x of d.semesters) {
        assert.match(x.academicYear, /^\d{4}-\d{2}$/); assert.ok(x.division); assert.ok(x.classTeacher, `class teacher of semester ${x.semester}`);
        for (const y of x.subjects) { assert.ok(y.teacher, `${y.code} has a teacher`); assert.ok(y.grade); assert.ok(y.mid && y.university && y.total, 'full breakdown for staff'); }
      }
      assert.ok(d.semesters.at(-1).current && !d.semesters[0].current);
      assert.equal(d.overview.semestersOnRecord, 3); assert.equal(d.overview.cpi, d.semesters.at(-1).cumulative.cpi);
      assert.ok(Array.isArray(d.fees.invoices) && d.fees.invoices.length > 0); assert.ok('hostel' in d && 'library' in d && 'transport' in d && 'placements' in d && 'parents' in d);
    });
    test('the class teacher of the division can open it; another subject teacher, a student and a parent-less role cannot', async () => {
      const dv = (await pool.query('SELECT dv.mentor_id FROM student_profiles sp JOIN divisions dv ON dv.id=sp.division_id WHERE sp.user_id=$1', [s3.user.id])).rows[0];
      const mentor = await login((await pool.query('SELECT login_id FROM users WHERE id=$1', [dv.mentor_id])).rows[0].login_id);
      assert.equal((await record(mentor)).status, 200);
      const other = (await pool.query(`SELECT u.login_id FROM subject_teachers st JOIN users u ON u.id=st.professor_id WHERE st.division_id=(SELECT division_id FROM student_profiles WHERE user_id=$1) AND st.professor_id <> $2 LIMIT 1`, [s3.user.id, dv.mentor_id])).rows[0];
      assert.equal((await record(await login(other.login_id))).status, 403);
      assert.equal((await record(s3)).status, 403); assert.equal((await record(s5, s3.user.id)).status, 403);
      assert.equal((await api('GET', `/api/mentor/students/${s3.user.id}/record`)).status, 401);
    });
    test('the semester-5 student has semesters 1–5 on record, and finished semesters keep their own class teacher', async () => {
      const d = (await record(admin, s5.user.id)).body;
      assert.deepEqual(d.semesters.map((x) => x.semester), [1, 2, 3, 4, 5]);
      assert.equal(d.semesters.at(-1).summary.result, 'AWAITED');
      assert.ok(d.semesters.slice(0, 4).every((x) => x.summary.result === 'PASS' && x.classTeacher));
    });
    test('admin student directory filters by department, semester and name', async () => {
      const all = (await api('GET', '/api/admin/students', { token: admin.token })).body; assert.equal(all.length, 737); // 90 + the 647 Computer Engineering 7th-semester students
      const s = (await api('GET', '/api/admin/students?semester=5', { token: admin.token })).body; assert.equal(s.length, 30); assert.ok(s.every((x) => x.semester === 5));
      const n = (await api('GET', '/api/admin/students?q=24CSE0001', { token: admin.token })).body; assert.equal(n.length, 1);
      assert.equal((await api('GET', '/api/admin/students', { token: s3.token })).status, 403);
    });
  });
});
