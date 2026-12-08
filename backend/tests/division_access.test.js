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

describe('division-wide access requests (real PostgreSQL)', { skip }, () => {
  let mentor; let visitor; let div; let stu;
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    // CSE semester 3 division A: class teacher EMP1003. EMP1004 (ECE) has no relation to it at all.
    div = (await pool.query(`SELECT dv.id, u.login_id AS mentor_login FROM divisions dv JOIN departments d ON d.id=dv.dept_id JOIN users u ON u.id=dv.mentor_id WHERE d.code='CSE' AND dv.semester=3 ORDER BY dv.name LIMIT 1`)).rows[0];
    mentor = await login(div.mentor_login); visitor = await login('EMP1004');
    stu = (await pool.query('SELECT sp.user_id AS id, u.phone FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.division_id=$1 ORDER BY sp.enrollment_no LIMIT 1', [div.id])).rows[0];
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });

  const ask = (who, body = {}) => api('POST', '/api/mentor/division-requests', { token: who.token, body: { divisionId: div.id, fields: ['contact'], reason: 'Taking the joint lab session for this division', ...body } });

  test('before any approval the other division does not exist for the visitor', async () => {
    assert.equal((await api('GET', `/api/mentor/divisions/${div.id}/students`, { token: visitor.token })).status, 404);
    assert.equal((await api('GET', `/api/mentor/students/${stu.id}`, { token: visitor.token })).status, 403);
  });
  test('the directory lists the division with its class teacher, and not the visitor’s own', async () => {
    const d = (await api('GET', '/api/mentor/directory', { token: visitor.token })).body.find((x) => x.id === div.id);
    assert.ok(d.mentor_name); assert.equal(d.request, null);
    assert.ok(!(await api('GET', '/api/mentor/directory', { token: mentor.token })).body.some((x) => x.id === div.id));
  });
  test('the class teacher cannot ask themselves; a second pending request is refused', async () => {
    assert.equal((await ask(mentor)).status, 400);
    assert.equal((await ask(visitor)).status, 201);
    assert.equal((await ask(visitor)).status, 409);
  });
  test('only that division’s class teacher sees and decides it; others get "not found"', async () => {
    const inbox = (await api('GET', '/api/mentor/division-requests/inbox', { token: mentor.token })).body;
    assert.equal(inbox.length, 1);
    assert.equal((await api('GET', '/api/mentor/division-requests/inbox', { token: visitor.token })).body.length, 0);
    assert.equal((await api('POST', `/api/mentor/division-requests/${inbox[0].id}/decide`, { token: visitor.token, body: { approve: true } })).status, 404);
    // cannot be widened beyond what was asked
    assert.equal((await api('POST', `/api/mentor/division-requests/${inbox[0].id}/decide`, { token: mentor.token, body: { approve: true, fields: ['address'] } })).status, 400);
    assert.equal((await api('POST', `/api/mentor/division-requests/${inbox[0].id}/decide`, { token: mentor.token, body: { approve: true, days: 3 } })).status, 200);
    assert.equal((await api('POST', `/api/mentor/division-requests/${inbox[0].id}/decide`, { token: mentor.token, body: { approve: true } })).status, 404); // already decided
  });
  test('after approval: names, attendance and ONLY the approved fields', async () => {
    const l = (await api('GET', `/api/mentor/divisions/${div.id}/students`, { token: visitor.token })).body;
    assert.equal(l.access, 'guest'); assert.ok(l.students.length > 0); assert.deepEqual(l.granted, ['contact']);
    assert.ok(l.students.every((s) => s.guardian_phone === null));
    const d = (await api('GET', `/api/mentor/students/${stu.id}`, { token: visitor.token })).body;
    assert.equal(d.access, 'guest'); assert.ok(d.attendance); assert.ok(d.contact);
    assert.equal(d.guardian, undefined); assert.equal(d.address, undefined); assert.equal(d.marks, undefined); assert.equal(d.fees, undefined);
    assert.equal((await api('GET', `/api/mentor/students/${stu.id}/record`, { token: visitor.token })).status, 403);
    assert.equal((await api('GET', `/api/mentor/students/${stu.id}/aadhaar`, { token: visitor.token })).status, 403);
  });
  test('the approval ends by itself', async () => {
    await pool.query("UPDATE division_access_requests SET expires_at = now() - interval '1 minute' WHERE requester_id=$1", [visitor.user.id]);
    assert.equal((await api('GET', `/api/mentor/divisions/${div.id}/students`, { token: visitor.token })).status, 404);
    assert.equal((await api('GET', `/api/mentor/students/${stu.id}`, { token: visitor.token })).status, 403);
  });
  test('the class teacher can narrow the fields and later withdraw the access', async () => {
    assert.equal((await ask(visitor, { fields: ['contact', 'guardian'] })).status, 201);
    const id = (await api('GET', '/api/mentor/division-requests/inbox', { token: mentor.token })).body[0].id;
    assert.equal((await api('POST', `/api/mentor/division-requests/${id}/decide`, { token: mentor.token, body: { approve: true, fields: ['guardian'] } })).status, 200);
    assert.deepEqual((await api('GET', `/api/mentor/divisions/${div.id}/students`, { token: visitor.token })).body.granted, ['guardian']);
    assert.equal((await api('POST', `/api/mentor/division-requests/${id}/revoke`, { token: visitor.token })).status, 404);
    assert.equal((await api('POST', `/api/mentor/division-requests/${id}/revoke`, { token: mentor.token })).status, 200);
    assert.equal((await api('GET', `/api/mentor/divisions/${div.id}/students`, { token: visitor.token })).status, 404);
  });
  test('a declined request gives no access and every decision is audited', async () => {
    assert.equal((await ask(visitor)).status, 201);
    const id = (await api('GET', '/api/mentor/division-requests/inbox', { token: mentor.token })).body[0].id;
    assert.equal((await api('POST', `/api/mentor/division-requests/${id}/decide`, { token: mentor.token, body: { approve: false, note: 'Not now' } })).status, 200);
    assert.equal((await api('GET', `/api/mentor/divisions/${div.id}/students`, { token: visitor.token })).status, 404);
    const a = (await pool.query("SELECT action FROM audit_log WHERE action LIKE 'divisionaccess.%'")).rows.map((x) => x.action);
    for (const k of ['request', 'approve', 'deny', 'revoke']) assert.ok(a.includes(`divisionaccess.${k}`), k);
  });
  test('students and non-professors cannot use it', async () => {
    const s = await login('24CSE0001');
    assert.equal((await api('GET', '/api/mentor/directory', { token: s.token })).status, 403);
    assert.equal((await api('POST', '/api/mentor/division-requests', { token: s.token, body: { divisionId: div.id, reason: 'let me in please' } })).status, 403);
  });
});
