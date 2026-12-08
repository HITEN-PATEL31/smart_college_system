// Timetable module: permissions, isolation (students/professors), generator invariants and races against real PostgreSQL.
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
  let json = null; try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
};
const login = async (id) => { const r = await api('POST', '/api/auth/login', { body: { identifier: id, password: 'Demo@12345' } }); assert.equal(r.status, 200, `login ${id}`); return { token: r.body.accessToken, user: r.body.user }; };

describe('timetable (real PostgreSQL)', { skip }, () => {
  let admin; let coord; let prof2; let prof3; let stuA; let stuB; let classes;

  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    [admin, coord, prof2, prof3] = await Promise.all(['admin', 'EMP1001', 'EMP1002', 'EMP1003'].map(login));
    // two students of the same class but different divisions
    const { rows } = await pool.query(`SELECT u.login_id, sp.division_id FROM student_profiles sp JOIN users u ON u.id=sp.user_id
        JOIN divisions dv ON dv.id=sp.division_id WHERE dv.name IN ('A','B') AND sp.dept_id=1 AND sp.semester=3 ORDER BY dv.name, u.login_id`);
    const a = rows.find((x) => x.division_id === rows[0].division_id); const b = rows.find((x) => x.division_id !== rows[0].division_id);
    [stuA, stuB] = await Promise.all([login(a.login_id), login(b.login_id)]);
    classes = (await api('GET', '/api/timetable/classes', { token: admin.token })).body;
    // generate every class as admin
    for (const c of classes) {
      const r = await api('POST', '/api/timetable/generate', { token: admin.token, body: { deptId: c.deptId, semester: c.semester, commit: true, seed: 11 } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.unplaced.length, 0, 'demo data should be fully schedulable');
    }
  });
  after(async () => {
    await new Promise((r) => server?.close(r));
    const { pool: appPool } = await import('../src/db.js');
    await appPool.end(); await pool?.end();
  });

  describe('generated data invariants (checked in SQL)', () => {
    test('no professor, division or room is double-booked', async () => {
      for (const sql of [
        'SELECT professor_id FROM timetable_slots GROUP BY professor_id, weekday, period HAVING count(*) > 1',
        'SELECT division_id FROM timetable_slots GROUP BY division_id, weekday, period HAVING count(*) > 1',
        'SELECT room_id FROM timetable_slots WHERE room_id IS NOT NULL GROUP BY room_id, weekday, period HAVING count(*) > 1',
      ]) assert.equal((await pool.query(sql)).rowCount, 0);
    });
    test('each division gets exactly the weekly periods of every subject', async () => {
      const { rows } = await pool.query(`SELECT dv.id, s.code, s.weekly_periods AS need, count(t.id)::int AS have FROM divisions dv JOIN subjects s ON s.dept_id=dv.dept_id AND s.semester=dv.semester
          LEFT JOIN timetable_slots t ON t.division_id=dv.id AND t.subject_id=s.id GROUP BY dv.id, s.id HAVING count(t.id) <> s.weekly_periods`);
      assert.equal(rows.length, 0, JSON.stringify(rows));
    });
    test('availability windows are respected (EMP1002 teaches only until 13:00; EMP1004 never on Friday)', async () => {
      const a = await pool.query(`SELECT max(period) m FROM timetable_slots t JOIN users u ON u.id=t.professor_id WHERE u.login_id='EMP1002'`);
      assert.ok(a.rows[0].m <= 4);
      const b = await pool.query(`SELECT count(*)::int n FROM timetable_slots t JOIN users u ON u.id=t.professor_id WHERE u.login_id='EMP1004' AND t.weekday=5`);
      assert.equal(b.rows[0].n, 0);
    });
    test('different divisions of one class have different timetables', async () => {
      const a = (await api('GET', '/api/timetable/me', { token: stuA.token })).body; const b = (await api('GET', '/api/timetable/me', { token: stuB.token })).body;
      assert.notEqual(a.division.id, b.division.id);
      const sig = (t) => t.slots.map((s) => `${s.weekday}${s.period}${s.subjectId}`).join();
      assert.notEqual(sig(a), sig(b));
    });
  });

  describe('who sees what', () => {
    test('a student only ever receives their own division’s slots', async () => {
      const r = await api('GET', '/api/timetable/me', { token: stuA.token });
      assert.equal(r.status, 200);
      assert.ok(r.body.slots.length > 0);
      assert.ok(r.body.slots.every((s) => s.divisionId === r.body.division.id));
      const { rows } = await pool.query('SELECT division_id FROM student_profiles WHERE user_id=$1', [stuA.user.id]);
      assert.equal(r.body.division.id, rows[0].division_id);
    });
    test('a student without a division gets an empty timetable, not someone else’s', async () => {
      await pool.query('UPDATE student_profiles SET division_id=NULL WHERE user_id=$1', [stuB.user.id]);
      const r = await api('GET', '/api/timetable/me', { token: stuB.token });
      assert.equal(r.body.division, null); assert.equal(r.body.slots.length, 0);
    });
    test('a professor only receives lectures they teach', async () => {
      const r = await api('GET', '/api/timetable/me', { token: prof3.token });
      assert.ok(r.body.slots.length > 0);
      assert.ok(r.body.slots.every((s) => s.professorId === prof3.user.id));
    });
    test('students cannot use any manager endpoint', async () => {
      for (const [m, u, b] of [['GET', '/api/timetable/classes'], ['GET', `/api/timetable/slots?divisionId=1`], ['POST', '/api/timetable/generate', { deptId: 1, semester: 3, commit: true }], ['GET', '/api/timetable/permissions'], ['PUT', '/api/timetable/config', {}]]) {
        assert.equal((await api(m, u, { token: stuA.token, body: b })).status, 403, `${m} ${u}`);
      }
    });
  });

  describe('permission granted by the admin', () => {
    const preview = (token, deptId) => api('POST', '/api/timetable/generate', { token, body: { deptId, semester: 3, commit: false } });
    test('a professor without permission cannot generate or edit', async () => {
      assert.equal((await preview(prof3.token, 1)).status, 403);
      assert.equal((await api('GET', '/api/timetable/classes', { token: prof3.token })).status, 403);
      assert.deepEqual((await api('GET', '/api/timetable/permissions/me', { token: prof3.token })).body.canManage, false);
    });
    test('a professor granted CSE can manage CSE only', async () => {
      assert.equal((await api('GET', '/api/timetable/permissions/me', { token: coord.token })).body.canManage, true);
      assert.equal((await preview(coord.token, 1)).status, 200); // CSE
      assert.equal((await preview(coord.token, 2)).status, 403); // ECE
      const classesSeen = (await api('GET', '/api/timetable/classes', { token: coord.token })).body;
      assert.ok(classesSeen.length > 0 && classesSeen.every((c) => c.deptCode === 'CSE'));
    });
    test('only the admin can grant / revoke; revocation takes effect immediately', async () => {
      assert.equal((await api('POST', '/api/timetable/permissions', { token: coord.token, body: { professorId: prof3.user.id, deptId: 1 } })).status, 403);
      const g = await api('POST', '/api/timetable/permissions', { token: admin.token, body: { professorId: prof3.user.id, deptId: 1 } });
      assert.equal(g.status, 201);
      assert.equal((await preview(prof3.token, 1)).status, 200);
      const list = (await api('GET', '/api/timetable/permissions', { token: admin.token })).body;
      const mine = list.find((p) => p.professor_id === prof3.user.id);
      assert.equal((await api('DELETE', `/api/timetable/permissions/${mine.id}`, { token: admin.token })).status, 200);
      assert.equal((await preview(prof3.token, 1)).status, 403);
    });
    test('permission cannot be granted to a non-professor', async () => {
      assert.equal((await api('POST', '/api/timetable/permissions', { token: admin.token, body: { professorId: stuA.user.id, deptId: 1 } })).status, 400);
    });
  });

  describe('professor sets their own availability', () => {
    const windows = (end) => [1, 2, 3, 4, 5].map((d) => ({ weekday: d, start: '09:00', end }));
    test('what-if shows affected lectures with alternatives; saving never moves anything silently', async () => {
      const before = (await pool.query('SELECT count(*)::int n FROM timetable_slots')).rows[0].n;
      const w = windows('11:30'); // only periods 1-3
      const p = await api('POST', '/api/timetable/availability/preview', { token: prof3.token, body: { windows: w } });
      assert.equal(p.status, 200);
      assert.ok(p.body.conflicts.length > 0, 'EMP1003 teaches beyond 11:30');
      assert.ok(p.body.conflicts.every((c) => c.period > 3));
      const s = await api('PUT', '/api/timetable/availability/me', { token: prof3.token, body: { windows: w } });
      assert.equal(s.status, 200);
      assert.equal(s.body.conflicts.length, p.body.conflicts.length);
      assert.equal((await pool.query('SELECT count(*)::int n FROM timetable_slots')).rows[0].n, before);
      assert.equal((await api('GET', '/api/timetable/availability/me', { token: prof3.token })).body.restricted, true);
    });
    test('the manager’s assistant flags those lectures and each proposed fix is applicable', async () => {
      const dept = (await pool.query(`SELECT dv.dept_id, dv.semester FROM timetable_slots t JOIN divisions dv ON dv.id=t.division_id WHERE t.professor_id=$1 LIMIT 1`, [prof3.user.id])).rows[0];
      const sug = (await api('GET', `/api/timetable/suggestions?deptId=${dept.dept_id}&semester=${dept.semester}`, { token: admin.token })).body.suggestions.filter((x) => x.type === 'availability');
      assert.ok(sug.length > 0);
      // every proposed fix must be applicable and inside the new window; a lecture with no free alternative has fix = null
      const fixes = sug.filter((x) => x.fix);
      assert.ok(sug.every((x) => x.fix === null || x.fix.period <= 3));
      for (const f of fixes.slice(0, 2)) {
        const r = await api('POST', `/api/timetable/slots/${f.fix.slotId}/move`, { token: admin.token, body: { weekday: f.fix.weekday, period: f.fix.period, roomId: f.fix.roomId } });
        assert.ok([200, 409].includes(r.status), JSON.stringify(r.body)); // 409 only if an earlier fix just took that slot
      }
    });
    test('professor assistant returns only their own suggestions', async () => {
      const r = await api('GET', '/api/timetable/suggestions/me', { token: prof3.token });
      assert.equal(r.status, 200);
      assert.equal(r.body.engine, 'rule-based');
      assert.ok(r.body.suggestions.every((x) => !x.professorId || x.professorId === prof3.user.id));
      assert.equal((await api('GET', '/api/timetable/suggestions/me', { token: stuA.token })).status, 403);
    });
    test('re-generation honours the new window', async () => {
      const dept = (await pool.query(`SELECT DISTINCT dv.dept_id, dv.semester FROM timetable_slots t JOIN divisions dv ON dv.id=t.division_id WHERE t.professor_id=$1`, [prof3.user.id])).rows;
      for (const d of dept) {
        const r = await api('POST', '/api/timetable/generate', { token: admin.token, body: { deptId: d.dept_id, semester: d.semester, commit: true } });
        assert.equal(r.status, 200);
      }
      const { rows } = await pool.query('SELECT max(period) m FROM timetable_slots WHERE professor_id=$1', [prof3.user.id]);
      assert.ok(rows[0].m <= 3);
    });
    test('windows are validated', async () => {
      for (const bad of [[{ weekday: 1, start: '12:00', end: '09:00' }], [{ weekday: 9, start: '09:00', end: '10:00' }], [{ weekday: 1, start: '09:00', end: '10:00' }, { weekday: 1, start: '11:00', end: '12:00' }], [{ weekday: 1, start: '9am', end: '10:00' }]]) {
        assert.equal((await api('PUT', '/api/timetable/availability/me', { token: prof3.token, body: { windows: bad } })).status, 400);
      }
      assert.equal((await api('PUT', '/api/timetable/availability/me', { token: prof3.token, body: { windows: [] } })).status, 200); // clearing = fully available
    });
  });

  describe('manual edits and races', () => {
    test('double-booking a professor / division / room is refused with a clear reason', async () => {
      const { rows } = await pool.query(`SELECT * FROM timetable_slots ORDER BY id LIMIT 1`);
      const s = rows[0];
      const sibling = (await pool.query('SELECT id FROM divisions WHERE id <> $1 AND dept_id=(SELECT dept_id FROM divisions WHERE id=$1) AND semester=(SELECT semester FROM divisions WHERE id=$1) LIMIT 1', [s.division_id])).rows[0];
      // same professor, other division, same period
      const prof = await api('PUT', '/api/timetable/slots', { token: admin.token, body: { divisionId: sibling.id, weekday: s.weekday, period: s.period, subjectId: s.subject_id } });
      assert.equal(prof.status, 409);
      assert.ok(['PROFESSOR_BUSY', 'DIVISION_BUSY'].includes(prof.body.code), prof.body.code);
      // same division, same period
      const div = await api('PUT', '/api/timetable/slots', { token: admin.token, body: { divisionId: s.division_id, weekday: s.weekday, period: s.period, subjectId: s.subject_id } });
      assert.equal(div.status, 409); assert.equal(div.body.code, 'DIVISION_BUSY');
    });
    test('a subject from another class cannot be put on a division', async () => {
      const s = (await pool.query('SELECT division_id FROM timetable_slots LIMIT 1')).rows[0];
      const other = (await pool.query('SELECT id FROM subjects WHERE semester=5 LIMIT 1')).rows[0];
      assert.equal((await api('PUT', '/api/timetable/slots', { token: admin.token, body: { divisionId: s.division_id, weekday: 1, period: 1, subjectId: other.id } })).status, 400);
    });
    test('parallel bookings of one professor at the same period: exactly one wins (DB constraint)', async () => {
      // a professor with no availability limits who teaches two different (subject, division) pairs
      const pairs = (await pool.query(`SELECT t.subject_id, t.division_id, t.professor_id FROM subject_teachers t JOIN users u ON u.id=t.professor_id
          WHERE u.login_id='EMP1005' AND NOT EXISTS (SELECT 1 FROM professor_availability a WHERE a.professor_id=u.id) ORDER BY t.division_id, t.subject_id LIMIT 2`)).rows;
      assert.equal(pairs.length, 2);
      assert.notEqual(pairs[0].division_id, pairs[1].division_id);
      const prof = pairs[0].professor_id;
      await pool.query('DELETE FROM timetable_slots WHERE (subject_id, division_id) IN (($1,$2),($3,$4))', [pairs[0].subject_id, pairs[0].division_id, pairs[1].subject_id, pairs[1].division_id]);
      const free = (await pool.query(`SELECT w, p FROM generate_series(1,5) w, generate_series(1,7) p WHERE NOT EXISTS (SELECT 1 FROM timetable_slots t WHERE t.professor_id=$1 AND t.weekday=w AND t.period=p)
          AND NOT EXISTS (SELECT 1 FROM timetable_slots t WHERE t.division_id = ANY($2::int[]) AND t.weekday=w AND t.period=p) LIMIT 1`, [prof, pairs.map((x) => x.division_id)])).rows[0];
      assert.ok(free, 'a free period must exist');
      const body = (x) => ({ divisionId: x.division_id, weekday: free.w, period: free.p, subjectId: x.subject_id });
      const rs = await Promise.all(pairs.flatMap((x) => [0, 1].map(() => api('PUT', '/api/timetable/slots', { token: admin.token, body: body(x) }))));
      assert.equal(rs.filter((r) => r.status === 201).length, 1, rs.map((r) => r.status).join());
      assert.ok(rs.filter((r) => r.status !== 201).every((r) => r.status === 409));
      assert.equal((await pool.query('SELECT count(*)::int n FROM timetable_slots WHERE professor_id=$1 AND weekday=$2 AND period=$3', [prof, free.w, free.p])).rows[0].n, 1);
    });
    test('concurrent generation for different classes never produces a clash', async () => {
      const rs = await Promise.all(classes.map((c) => api('POST', '/api/timetable/generate', { token: admin.token, body: { deptId: c.deptId, semester: c.semester, commit: true } })));
      assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
      assert.equal((await pool.query('SELECT 1 FROM timetable_slots GROUP BY professor_id, weekday, period HAVING count(*)>1')).rowCount, 0);
    });
    test('locked slots survive re-generation', async () => {
      const s = (await pool.query('SELECT t.id, dv.dept_id, dv.semester, t.weekday, t.period FROM timetable_slots t JOIN divisions dv ON dv.id=t.division_id ORDER BY t.id LIMIT 1')).rows[0];
      assert.equal((await api('POST', `/api/timetable/slots/${s.id}/lock`, { token: admin.token, body: { locked: true } })).status, 200);
      await api('POST', '/api/timetable/generate', { token: admin.token, body: { deptId: s.dept_id, semester: s.semester, commit: true } });
      const after = (await pool.query('SELECT weekday, period, locked FROM timetable_slots WHERE id=$1', [s.id])).rows[0];
      assert.deepEqual(after, { weekday: s.weekday, period: s.period, locked: true });
    });
    test('changing a subject’s default professor clears only the slots of divisions that follow the default', async () => {
      const sub = (await pool.query('SELECT s.* FROM subjects s WHERE EXISTS (SELECT 1 FROM timetable_slots t WHERE t.subject_id=s.id) AND s.kind=\'core\' ORDER BY s.id LIMIT 1')).rows[0];
      const before = (await pool.query('SELECT division_id, professor_id FROM timetable_slots WHERE subject_id=$1', [sub.id])).rows;
      const overridden = new Set((await pool.query('SELECT division_id FROM subject_division_professors WHERE subject_id=$1', [sub.id])).rows.map((x) => x.division_id));
      assert.ok(before.some((x) => overridden.has(x.division_id)) && before.some((x) => !overridden.has(x.division_id)), 'demo has one overridden and one default division');
      const other = (await pool.query("SELECT id FROM users WHERE role='professor' AND id <> $1 AND id NOT IN (SELECT professor_id FROM subject_division_professors WHERE subject_id=$2) LIMIT 1", [sub.professor_id, sub.id])).rows[0];
      const r = await api('PUT', `/api/admin/subjects/${sub.id}`, { token: admin.token, body: { deptId: sub.dept_id, code: sub.code, name: sub.name, semester: sub.semester, credits: Number(sub.credits), weeklyPeriods: sub.weekly_periods, professorId: other.id } });
      assert.equal(r.status, 200);
      const after = (await pool.query('SELECT division_id FROM timetable_slots WHERE subject_id=$1', [sub.id])).rows;
      assert.ok(after.length > 0 && after.every((x) => overridden.has(x.division_id)), 'only overridden divisions keep their slots');
    });
  });

  describe('configuration', () => {
    test('anyone signed in can read the grid; only the admin can change it; bad configs are rejected', async () => {
      assert.equal((await api('GET', '/api/timetable/config', { token: stuA.token })).status, 200);
      const good = { periodsPerDay: 6, startTime: '09:00', periodMinutes: 60, breaks: [{ afterPeriod: 3, minutes: 30 }], workingDays: [1, 2, 3, 4, 5, 6] };
      assert.equal((await api('PUT', '/api/timetable/config', { token: coord.token, body: good })).status, 403);
      for (const bad of [{ ...good, periodsPerDay: 0 }, { ...good, startTime: '9' }, { ...good, breaks: [{ afterPeriod: 6, minutes: 10 }] }, { ...good, workingDays: [1, 1] }, { ...good, periodMinutes: 180, periodsPerDay: 12 }, { ...good, extra: 1 }]) {
        assert.equal((await api('PUT', '/api/timetable/config', { token: admin.token, body: bad })).status, 400, JSON.stringify(bad));
      }
      const ok = await api('PUT', '/api/timetable/config', { token: admin.token, body: good });
      assert.equal(ok.status, 200);
      const cfg = (await api('GET', '/api/timetable/config', { token: admin.token })).body;
      assert.equal(cfg.periods.length, 6);
      assert.equal(cfg.periods[3].start, '12:30'); // 3 × 60 min + 30 min break after P3
      // slots beyond the new grid are dropped, never left dangling
      assert.equal((await pool.query('SELECT count(*)::int n FROM timetable_slots WHERE period > 6')).rows[0].n, 0);
    });
    test('the admin can switch the timetable off per portal (enforced on the server)', async () => {
      await api('PUT', '/api/admin/settings', { token: admin.token, body: { modules: { student: { timetable: false } } } });
      const r = await api('GET', '/api/timetable/me', { token: stuA.token });
      assert.equal(r.status, 403); assert.equal(r.body.code, 'MODULE_DISABLED');
      await api('PUT', '/api/admin/settings', { token: admin.token, body: { modules: { student: { timetable: true } } } });
      assert.equal((await api('GET', '/api/timetable/me', { token: stuA.token })).status, 200);
    });
  });
});
