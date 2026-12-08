// Semesters per department, linking subjects, elective choice groups and student choices (real PostgreSQL)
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

describe('semesters, subject links and elective choices (real PostgreSQL)', { skip }, () => {
  let admin; let s3; let cseId; let meId; let plan5; let group;
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    [admin, s3] = await Promise.all([login('admin'), login('24CSE0001')]);
    cseId = (await pool.query("SELECT id FROM departments WHERE code='CSE'")).rows[0].id;
    meId = (await pool.query("SELECT id FROM departments WHERE code='ME'")).rows[0].id;
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });

  const get = (url, who = admin) => api('GET', url, { token: who.token });
  const detail5 = async () => (await get(`/api/admin/semesters/${plan5}`)).body;

  describe('admin: semesters per department', () => {
    test('every department has semesters 1–8; only the admin may use this', async () => {
      const all = (await get('/api/admin/semesters')).body;
      assert.equal(all.length, 32); // 4 departments × 8
      const cse = (await get(`/api/admin/semesters?deptId=${cseId}`)).body;
      assert.deepEqual(cse.map((x) => x.semester), [1, 2, 3, 4, 5, 6, 7, 8]);
      plan5 = cse.find((x) => x.semester === 5).id;
      assert.equal(cse.find((x) => x.semester === 5).groups, 1);
      assert.equal((await get('/api/admin/semesters', s3)).status, 403);
    });
    test('bulk create is repeatable; an empty semester can be removed, a used one cannot', async () => {
      const r = await api('POST', '/api/admin/semesters', { token: admin.token, body: { deptId: meId, from: 8, to: 10 } });
      assert.equal(r.status, 201); assert.equal(r.body.created, 2);
      assert.equal((await api('POST', '/api/admin/semesters', { token: admin.token, body: { deptId: meId, from: 8, to: 10 } })).body.created, 0);
      const id = (await get(`/api/admin/semesters?deptId=${meId}`)).body.find((x) => x.semester === 10).id;
      assert.equal((await api('DELETE', `/api/admin/semesters/${id}`, { token: admin.token })).status, 200);
      const used = (await get(`/api/admin/semesters?deptId=${meId}`)).body.find((x) => x.semester === 3).id;
      assert.equal((await api('DELETE', `/api/admin/semesters/${used}`, { token: admin.token })).status, 409);
      assert.equal((await api('POST', '/api/admin/semesters', { token: admin.token, body: { deptId: meId, from: 5, to: 2 } })).status, 400);
    });
    test('semester 5 shows its compulsory subjects and the choice group with its options and seats', async () => {
      const d = await detail5();
      assert.deepEqual(d.core.map((x) => x.code), ['CS501', 'CS502', 'CS503']);
      assert.equal(d.groups.length, 1); group = d.groups[0];
      assert.equal(group.pick_count, 1); assert.deepEqual(group.options.map((x) => x.code), ['CS5E1', 'CS5E2']);
      assert.equal(group.options.find((x) => x.code === 'CS5E1').chosen, 6);
      assert.ok(d.available.length > 0 && d.available.every((x) => x.semester !== 5));
    });
  });

  describe('linking subjects created in the Subjects tab', () => {
    let subjectId;
    test('a new subject is linked as a compulsory subject, then as a choice option, then back', async () => {
      const mk = await api('POST', '/api/admin/subjects', { token: admin.token, body: { deptId: cseId, code: 'CS7T1', name: 'Test Subject', semester: 7, credits: 3, weeklyPeriods: 0 } });
      assert.equal(mk.status, 201, JSON.stringify(mk.body)); subjectId = mk.body.id;
      let r = await api('POST', `/api/admin/semesters/${plan5}/link`, { token: admin.token, body: { subjectId } });
      assert.equal(r.status, 200); assert.equal(r.body.moved, true); assert.equal(r.body.semester, 5); assert.equal(r.body.kind, 'core');
      r = await api('POST', `/api/admin/semesters/${plan5}/link`, { token: admin.token, body: { subjectId, groupId: group.id, maxSeats: 3 } });
      assert.equal(r.body.kind, 'elective'); assert.equal(r.body.group_id, group.id); assert.equal(r.body.max_seats, 3); assert.equal(r.body.moved, false);
      assert.equal((await detail5()).groups[0].options.length, 3);
      r = await api('POST', `/api/admin/semesters/${plan5}/link`, { token: admin.token, body: { subjectId } });
      assert.equal(r.body.kind, 'core'); assert.equal(r.body.group_id, null);
    });
    test('guards: another department’s subject, a subject that already has marks, a group of another semester', async () => {
      const other = (await pool.query("SELECT id FROM subjects WHERE code='EC301'")).rows[0].id;
      assert.equal((await api('POST', `/api/admin/semesters/${plan5}/link`, { token: admin.token, body: { subjectId: other } })).status, 400);
      const withMarks = (await pool.query("SELECT id FROM subjects WHERE code='CS301'")).rows[0].id; // semester 3 has published marks
      assert.equal((await api('POST', `/api/admin/semesters/${plan5}/link`, { token: admin.token, body: { subjectId: withMarks } })).status, 409);
      const plan3 = (await get(`/api/admin/semesters?deptId=${cseId}`)).body.find((x) => x.semester === 3).id;
      assert.equal((await api('POST', `/api/admin/semesters/${plan3}/link`, { token: admin.token, body: { subjectId, groupId: group.id } })).status, 404);
    });
    test('groups: create, change pick count (never above the options), duplicate name, delete only when nobody chose', async () => {
      const g = await api('POST', `/api/admin/semesters/${plan5}/groups`, { token: admin.token, body: { name: 'Open Elective', pickCount: 1 } });
      assert.equal(g.status, 201);
      assert.equal((await api('POST', `/api/admin/semesters/${plan5}/groups`, { token: admin.token, body: { name: 'Open Elective', pickCount: 1 } })).status, 409);
      assert.equal((await api('PATCH', `/api/admin/semesters/${plan5}/groups/${group.id}`, { token: admin.token, body: { pickCount: 4 } })).status, 400);
      assert.equal((await api('DELETE', `/api/admin/semesters/${plan5}/groups/${group.id}`, { token: admin.token })).status, 409); // students already chose
      assert.equal((await api('DELETE', `/api/admin/semesters/${plan5}/groups/${g.body.id}`, { token: admin.token })).status, 200);
      await pool.query('DELETE FROM subjects WHERE id=$1', [subjectId]);
    });
  });

  describe('students choose between subjects', () => {
    let stu; let holder;
    before(async () => {
      const rows = (await pool.query(`SELECT u.login_id, EXISTS (SELECT 1 FROM registrations r JOIN subjects s ON s.id=r.subject_id WHERE r.student_id=u.id AND s.code='CS5E1') AS has
                                        FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.dept_id=$1 AND sp.semester=5 ORDER BY sp.enrollment_no`, [cseId])).rows;
      stu = await login(rows.find((x) => !x.has).login_id); holder = await login(rows.find((x) => x.has).login_id);
    });
    const sub = async (code) => (await pool.query('SELECT id FROM subjects WHERE code=$1', [code])).rows[0].id;
    test('the student sees the group, the options with teacher and seats left, and that nothing is chosen yet', async () => {
      const d = (await get('/api/student/electives', stu)).body;
      assert.equal(d.semester, 5); assert.equal(d.core.subjects, 3);
      const g = d.groups[0]; assert.equal(g.chosen, 0); assert.equal(g.complete, false);
      assert.equal(g.options.find((o) => o.code === 'CS5E1').left, 0); assert.equal(g.options.find((o) => o.code === 'CS5E2').left, 8);
      assert.ok(g.options.every((o) => o.professor));
    });
    test('a full subject is refused, a wrong count is refused, a valid choice joins the roster', async () => {
      const post = (ids, who = stu) => api('POST', '/api/student/electives', { token: who.token, body: { groupId: group.id, subjectIds: ids } });
      assert.equal((await post([await sub('CS5E1')])).status, 409);
      assert.equal((await post([await sub('CS5E1'), await sub('CS5E2')])).status, 400); // pick 1, not 2
      assert.equal((await post([await sub('CS503')])).status, 400);                      // not in the group
      assert.equal((await post([await sub('CS5E2')])).status, 200);
      const inRoster = (await pool.query("SELECT 1 FROM subject_roster r JOIN subjects s ON s.id=r.subject_id JOIN users u ON u.id=r.student_id WHERE u.login_id=$1 AND s.code='CS5E2'", [stu.user.loginId ?? stu.user.login_id])).rowCount;
      assert.equal(inRoster, 1);
      assert.equal((await get('/api/student/electives', stu)).body.groups[0].complete, true);
    });
    test('a student can change their choice while the group is open; the freed seat is released', async () => {
      const r = await api('POST', '/api/student/electives', { token: holder.token, body: { groupId: group.id, subjectIds: [await sub('CS5E2')] } });
      assert.equal(r.status, 200); assert.equal(r.body.dropped, 1); assert.equal(r.body.added, 1);
      const g = (await get('/api/student/electives', stu)).body.groups[0];
      assert.equal(g.options.find((o) => o.code === 'CS5E1').left, 1);
    });
    test('closed group: no changes; a student of another semester cannot touch it; only students may choose', async () => {
      assert.equal((await api('PATCH', `/api/admin/semesters/${plan5}/groups/${group.id}`, { token: admin.token, body: { open: false } })).status, 200);
      assert.equal((await api('POST', '/api/student/electives', { token: stu.token, body: { groupId: group.id, subjectIds: [await sub('CS5E1')] } })).status, 409);
      assert.equal((await api('POST', '/api/student/electives', { token: s3.token, body: { groupId: group.id, subjectIds: [await sub('CS5E1')] } })).status, 404);
      assert.equal((await api('POST', '/api/student/electives', { token: admin.token, body: { groupId: group.id, subjectIds: [1] } })).status, 403);
      await api('PATCH', `/api/admin/semesters/${plan5}/groups/${group.id}`, { token: admin.token, body: { open: true } });
    });
    test('seats are never over-booked when students choose at the same moment', async () => {
      const cs5e1 = await sub('CS5E1'); // one seat is free now
      const rows = (await pool.query(`SELECT u.login_id FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.dept_id=$1 AND sp.semester=5
                                        AND NOT EXISTS (SELECT 1 FROM registrations r JOIN subjects s ON s.id=r.subject_id WHERE r.student_id=u.id AND s.group_id=$2) LIMIT 4`, [cseId, group.id])).rows;
      const who = await Promise.all(rows.map((x) => login(x.login_id)));
      const res = await Promise.all(who.map((w) => api('POST', '/api/student/electives', { token: w.token, body: { groupId: group.id, subjectIds: [cs5e1] } })));
      assert.equal(res.filter((x) => x.status === 200).length, 1, JSON.stringify(res.map((x) => x.status)));
      const n = (await pool.query("SELECT count(*)::int AS n FROM registrations WHERE subject_id=$1 AND status='registered'", [cs5e1])).rows[0].n;
      assert.equal(n, 6);
    });
  });
  describe('Computer Engineering 7th semester (modelled on the elective sheet)', () => {
    test('9 divisions A–G, P, Q with the sheet’s sizes, a class teacher each, and enrolment numbers like 23BECE30001', async () => {
      const rows = (await pool.query(`SELECT dv.name, count(sp.user_id)::int AS n, count(*) FILTER (WHERE sp.enrollment_no LIKE '224SBECE%')::int AS lateral_entry, dv.mentor_id IS NOT NULL AS has_mentor
                                        FROM divisions dv JOIN departments d ON d.id = dv.dept_id AND d.code = 'CE' LEFT JOIN student_profiles sp ON sp.division_id = dv.id WHERE dv.semester = 7 GROUP BY dv.id ORDER BY dv.name`)).rows;
      assert.deepEqual(rows.map((r) => [r.name, r.n, r.lateral_entry]), [['A', 72, 12], ['B', 73, 10], ['C', 73, 11], ['D', 74, 7], ['E', 73, 9], ['F', 66, 12], ['G', 73, 0], ['P', 72, 3], ['Q', 71, 4]]);
      assert.ok(rows.every((r) => r.has_mentor));
      const bad = (await pool.query(`SELECT count(*)::int AS n FROM student_profiles sp JOIN departments d ON d.id = sp.dept_id WHERE d.code = 'CE' AND sp.enrollment_no !~* '^(2[0-9]|2[0-9]{2}S)BECE3[0-9]{4}$'`)).rows[0].n;
      assert.equal(bad, 0);
    });
    test('two elective choices per student: Subject 1 is NLP or BT, Subject 2 is IP or DS (six have not chosen yet)', async () => {
      const per = Object.fromEntries((await pool.query(`SELECT s.code, count(*)::int AS n FROM registrations r JOIN subjects s ON s.id = r.subject_id WHERE s.code IN ('CT703A-N','CT703B-N','CT703C-N','CT703D-N','CT704A-N','CT704B-N','CT704C-N') GROUP BY s.code`)).rows.map((x) => [x.code, x.n]));
      assert.deepEqual(per, { 'CT703C-N': 490, 'CT703D-N': 151, 'CT704C-N': 245, 'CT704A-N': 396 }); // NLP, BT (Elective 4); IP, DS = Distributed Systems (Elective 5)
      const groups = (await get(`/api/admin/semesters?deptId=${(await pool.query("SELECT id FROM departments WHERE code='CE'")).rows[0].id}`)).body.find((x) => x.semester === 7);
      assert.equal(groups.groups, 2); assert.equal(groups.students, 647);
      const none = (await pool.query(`SELECT count(*)::int AS n FROM student_profiles sp JOIN departments d ON d.id = sp.dept_id AND d.code = 'CE' WHERE NOT EXISTS (SELECT 1 FROM registrations r WHERE r.student_id = sp.user_id)`)).rows[0].n;
      assert.equal(none, 6); // as listed: five carry a remark (detained / dropped / admission cancelled), one simply has not chosen
      const twice = (await pool.query(`SELECT count(*)::int AS n FROM (SELECT student_id FROM registrations r JOIN subjects s ON s.id=r.subject_id WHERE s.code LIKE 'CT70_-N' AND s.group_id IS NOT NULL GROUP BY student_id HAVING count(*) <> 2) x`)).rows[0].n;
      assert.equal(twice, 0);
    });
    test('names, enrolment numbers and remarks are exactly the sheet’s', async () => {
      const q = async (en) => (await pool.query('SELECT u.full_name, u.status, sp.academic_remark, sp.semester, dv.name AS division FROM student_profiles sp JOIN users u ON u.id=sp.user_id JOIN divisions dv ON dv.id=sp.division_id WHERE sp.enrollment_no=$1', [en])).rows[0];
      assert.deepEqual(await q('23BECE30001'), { full_name: 'ANUJ', status: 'active', academic_remark: null, semester: 7, division: 'A' });
      assert.equal((await q('23BECE30002')).full_name, 'ARYAN JHA');
      assert.equal((await q('23BECE30003')).full_name, 'ACHARYA HARIOM HITESHKUMAR');
      assert.equal((await q('224SBECE30051')).status, 'suspended'); assert.equal((await q('224SBECE30051')).academic_remark, 'Admission Cancelled');
      assert.equal((await q('23BECE30278')).academic_remark, 'Detain in 7th Sem');
      assert.equal((await q('22BECE30268')).academic_remark, 'Dropped and continue 5th sem');
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM student_profiles WHERE academic_remark IS NOT NULL")).rows[0].n, 6);
    });
    test('a CE student signs in and sees both choices already made; one who has not chosen can still choose', async () => {
      const st = (await pool.query(`SELECT u.login_id FROM student_profiles sp JOIN users u ON u.id = sp.user_id JOIN registrations r ON r.student_id = u.id JOIN subjects s ON s.id = r.subject_id AND s.code = 'CT703C-N' WHERE sp.enrollment_no LIKE '23BECE%' LIMIT 1`)).rows[0];
      const me = await login(st.login_id);
      const d = (await get('/api/student/electives', me)).body;
      assert.equal(d.semester, 7); assert.equal(d.groups.length, 2); assert.ok(d.groups.every((g) => g.complete));
      assert.ok(d.groups[0].options.find((o) => o.code === 'CT703C-N').mine);
      const nc = (await pool.query(`SELECT u.login_id FROM student_profiles sp JOIN users u ON u.id = sp.user_id JOIN departments d ON d.id = sp.dept_id AND d.code='CE' WHERE NOT EXISTS (SELECT 1 FROM registrations r WHERE r.student_id = sp.user_id) AND sp.academic_remark IS NULL LIMIT 1`)).rows[0];
      const you = await login(nc.login_id);
      const g1 = (await get('/api/student/electives', you)).body.groups[0];
      assert.equal(g1.chosen, 0);
      const r = await api('POST', '/api/student/electives', { token: you.token, body: { groupId: g1.id, subjectIds: [g1.options[0].id] } });
      assert.equal(r.status, 200);
    });
  });
  describe('Computer Engineering curriculum, semesters 4–8 (from the “subject syllabus” folder)', () => {
    let ce;
    before(async () => { ce = (await pool.query("SELECT id FROM departments WHERE code='CE'")).rows[0].id; });
    const plan = async (sem) => (await get(`/api/admin/semesters?deptId=${ce}`)).body.find((x) => x.semester === sem);
    test('50 subjects over semesters 4–8; compulsory credits plus one pick per choice group add up to 23/24/24/24/24', async () => {
      const rows = (await pool.query(`SELECT s.semester, s.kind, s.group_id, s.credits::float AS credits FROM subjects s WHERE s.dept_id = $1 AND s.semester BETWEEN 4 AND 8`, [ce])).rows;
      assert.equal(rows.length, 50);
      const credits = (sem) => { const r = rows.filter((x) => x.semester === sem); const core = r.filter((x) => x.kind === 'core').reduce((a, x) => a + x.credits, 0);
        const groups = [...new Set(r.filter((x) => x.group_id).map((x) => x.group_id))].map((g) => r.find((x) => x.group_id === g).credits); return core + groups.reduce((a, c) => a + c, 0); };
      assert.deepEqual([4, 5, 6, 7, 8].map(credits), [23, 24, 24, 24, 24]);
    });
    test('choice groups: Elective 1 (sem 5), Elective 2 + 3 (sem 6), Elective 4 + 5 (sem 7), Elective 6 (sem 8) with their options', async () => {
      const g = (await pool.query(`SELECT g.semester, g.name, g.pick_count, count(s.id)::int AS n FROM elective_groups g LEFT JOIN subjects s ON s.group_id = g.id WHERE g.dept_id = $1 GROUP BY g.id ORDER BY g.semester, g.name`, [ce])).rows;
      assert.deepEqual(g.map((x) => [x.semester, x.name, x.pick_count, x.n]), [[5, 'Elective 1', 1, 5], [6, 'Elective 2', 1, 5], [6, 'Elective 3', 1, 6], [7, 'Elective 4', 1, 4], [7, 'Elective 5', 1, 3], [8, 'Elective 6', 1, 5]]);
      const d5 = (await get(`/api/admin/semesters/${(await plan(5)).id}`)).body;
      assert.deepEqual(d5.core.map((x) => x.code), ['CE502-N', 'CE503-N', 'CE504-N', 'CE505-N', 'CT501-N']);
      assert.deepEqual(d5.groups[0].options.map((x) => x.code), ['CE506E-N', 'CT506A-N', 'CT506B-N', 'CT506C-N', 'CT506D-N']);
    });
    test('each subject carries its credits, L-T-P hours and a syllabus link to the PDF', async () => {
      const d = (await get(`/api/admin/semesters/${(await plan(4)).id}`)).body;
      const os = d.core.find((x) => x.code === 'CT404-N');
      assert.equal(os.name, 'Operating Systems'); assert.equal(os.credits, 6); assert.deepEqual([os.l_hours, os.t_hours, os.p_hours], [4, 0, 4]);
      assert.match(os.syllabus_url, /^https:\/\/drive\.google\.com\/file\/d\/[\w-]+\/view$/);
      const pom = d.core.find((x) => x.code === 'CC301-N'); assert.equal(pom.name, 'Principles of Management'); assert.equal(pom.credits, 2); assert.deepEqual([pom.l_hours, pom.t_hours, pom.p_hours], [3, 0, 0]);
      const all = (await pool.query('SELECT count(*)::int AS n FROM subjects WHERE dept_id=$1 AND semester BETWEEN 4 AND 8 AND syllabus_url IS NOT NULL', [ce])).rows[0].n; assert.equal(all, 50);
      const scheme = (await pool.query("SELECT scheme FROM subjects WHERE code='CT705-N'")).rows[0].scheme;
      assert.deepEqual(scheme, { lecture: 0, tutorial: 0, practical: 10, theoryMarks: 0, midSemMarks: 0, ciaMarks: 100, practicalMarks: 200, totalMarks: 300 });
    });
    test('semester 7: Compiler Design, Cyber Security and Project 2 are compulsory; the sheet’s NLP/BT and IP/DS are the options', async () => {
      const d = (await get(`/api/admin/semesters/${(await plan(7)).id}`)).body;
      assert.deepEqual(d.core.map((x) => x.code), ['CE701-N', 'CT702-N', 'CT705-N']);
      assert.deepEqual(d.groups.map((g) => [g.name, g.options.map((o) => o.name)]), [
        ['Elective 4', ['High Performance Computing', 'Computational Number Theory', 'Natural Language Processing', 'Blockchain Technology']],
        ['Elective 5', ['Distributed Systems', 'Quantum Computing', 'Image Processing']]]);
    });
    test('the student sees compulsory subjects and choices with teacher, hours and syllabus link', async () => {
      const st = await login((await pool.query("SELECT u.login_id FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.enrollment_no='23BECE30001'")).rows[0].login_id);
      const d = (await get('/api/student/electives', st)).body;
      assert.equal(d.semester, 7); assert.deepEqual(d.core.list.map((x) => x.code), ['CE701-N', 'CT702-N', 'CT705-N']); assert.equal(d.core.credits, 14);
      assert.ok(d.core.list.every((x) => /^https:\/\/drive\.google\.com\//.test(x.syllabus_url)));
      const nlp = d.groups[0].options.find((o) => o.code === 'CT703C-N');
      assert.equal(nlp.mine, true); assert.match(nlp.syllabusUrl, /^https:\/\//); assert.deepEqual([nlp.l, nlp.t, nlp.p], [4, 0, 2]); assert.ok(nlp.professor);
      assert.ok(d.groups.every((g) => g.complete));
    });
    test('admin can attach a syllabus link to any subject (https only)', async () => {
      const id = (await pool.query("SELECT id FROM subjects WHERE code='CS301'")).rows[0].id;
      const cur = (await pool.query('SELECT dept_id, code, name, semester, credits::float AS credits, weekly_periods FROM subjects WHERE id=$1', [id])).rows[0];
      const body = { deptId: cur.dept_id, code: cur.code, name: cur.name, semester: cur.semester, credits: cur.credits, weeklyPeriods: cur.weekly_periods };
      assert.equal((await api('PUT', `/api/admin/subjects/${id}`, { token: admin.token, body: { ...body, syllabusUrl: 'http://insecure.example/x.pdf' } })).status, 400);
      const ok = await api('PUT', `/api/admin/subjects/${id}`, { token: admin.token, body: { ...body, syllabusUrl: 'https://example.edu/syllabus/cs301.pdf' } });
      assert.equal(ok.status, 200); assert.equal(ok.body.syllabus_url, 'https://example.edu/syllabus/cs301.pdf');
      const list = (await get(`/api/admin/subjects?deptId=${cur.dept_id}&semester=3`)).body.find((x) => x.code === 'CS301'); assert.equal(list.syllabus_url, 'https://example.edu/syllabus/cs301.pdf');
    });
  });
  describe('how many subjects each student picks from a group', () => {
    test('raise it to 2: the student must now pick two; lowering it again is refused while someone holds two', async () => {
      const patch = (b) => api('PATCH', `/api/admin/semesters/${plan5}/groups/${group.id}`, { token: admin.token, body: b });
      const holderLogin = (await pool.query(`SELECT u.login_id FROM registrations r JOIN subjects s ON s.id=r.subject_id AND s.code='CS5E1' JOIN users u ON u.id=r.student_id ORDER BY u.login_id LIMIT 1`)).rows[0].login_id;
      const holder = await login(holderLogin);
      const ids = (await pool.query("SELECT code, id FROM subjects WHERE code IN ('CS5E1','CS5E2')")).rows; const id = (c) => ids.find((x) => x.code === c).id;
      try {
        assert.equal((await patch({ pickCount: 2 })).status, 200);
        const g = (await get('/api/student/electives', holder)).body.groups[0];
        assert.equal(g.pick_count, 2); assert.equal(g.complete, false); assert.equal(g.chosen, 1);                      // has 1 of the 2 now required
        const post = (subjectIds) => api('POST', '/api/student/electives', { token: holder.token, body: { groupId: group.id, subjectIds } });
        assert.equal((await post([id('CS5E1')])).status, 400);                                                          // one is no longer enough
        assert.equal((await post([id('CS5E1'), id('CS5E2')])).status, 200);
        assert.equal((await get('/api/student/electives', holder)).body.groups[0].complete, true);
        assert.equal((await patch({ pickCount: 1 })).status, 409);                                                      // a student already holds 2
        assert.equal((await patch({ pickCount: 3 })).status, 400);                                                      // the group only has 2 subjects
        assert.equal((await patch({ name: 'Professional Elective A', pickCount: 2 })).status, 200);                    // rename works too
      } finally {
        await pool.query("DELETE FROM registrations WHERE student_id=(SELECT id FROM users WHERE login_id=$1) AND subject_id=$2", [holderLogin, id('CS5E2')]);
        await patch({ name: 'Professional Elective I', pickCount: 1 });
      }
      assert.equal((await patch({ pickCount: 1 })).status, 200);
    });
  });
});
