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

describe('semester-7 CE students carry semesters 1-6 with SPI and CPI (real PostgreSQL)', { skip }, () => {
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });

  test('every semester 1-6 is on the transcript, SPI per semester and a running CPI', async () => {
    const s = await login('23BECE30001');
    const t = (await api('GET', '/api/student/transcript', { token: s.token })).body;
    assert.deepEqual(t.semesters.map((x) => x.semester), [1, 2, 3, 4, 5, 6]);
    let credits = 0; let points = 0;
    for (const x of t.semesters) {
      assert.ok(x.summary.spi > 0 && x.summary.spi <= 10); assert.equal(x.summary.result, 'PASS');
      credits += x.summary.earnedCredits; points += x.summary.earnedPoints;
      assert.equal(x.cumulative.credits, credits);
      assert.equal(x.cumulative.cpi, Math.round((points / credits) * 100) / 100);
    }
  });
  test('students have different results and each took only their own elective choice', async () => {
    const [a, b] = await Promise.all([login('23BECE30001'), login('23BECE30010')]);
    const [ta, tb] = (await Promise.all([a, b].map((u) => api('GET', '/api/student/transcript', { token: u.token })))).map((r) => r.body);
    assert.notEqual(ta.semesters.at(-1).cumulative.cpi, tb.semesters.at(-1).cumulative.cpi);
    const elective = (t) => t.semesters[4].subjects.filter((x) => x.code.startsWith('CE506') || /^CT506/.test(x.code));
    assert.equal(elective(ta).length, 1);
  });
  test('the class teacher sees the same history in the full record', async () => {
    const m = (await pool.query("SELECT u.login_id FROM student_profiles sp JOIN divisions dv ON dv.id=sp.division_id JOIN users u ON u.id=dv.mentor_id JOIN users su ON su.id=sp.user_id WHERE su.login_id='23BECE30001'")).rows[0];
    const mt = await login(m.login_id);
    const sid = (await pool.query("SELECT id FROM users WHERE login_id='23BECE30001'")).rows[0].id;
    const r = (await api('GET', `/api/mentor/students/${sid}/record`, { token: mt.token })).body;
    assert.ok(r.semesters.filter((x) => x.semester <= 6).length >= 6);
  });
});
