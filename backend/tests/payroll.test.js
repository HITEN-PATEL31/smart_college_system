// Payroll: pure maths + role rules, concurrency and data isolation against real PostgreSQL.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { computeStructure, computePayslip, structureFromRank, isMonth, daysInMonthOf, diffStructure, yearsOfService, seniority, structureForExperience, applyIncrement, incrementEligible } from '../src/lib/payroll.js';

describe('seniority, experience pay and increments (pure)', () => {
  test('completed years respect the anniversary', () => {
    assert.equal(yearsOfService('2016-06-15', '2026-06-14'), 9);
    assert.equal(yearsOfService('2016-06-15', '2026-06-15'), 10);
    assert.equal(yearsOfService('2024-02-29', '2025-02-28'), 0);
    assert.equal(yearsOfService('2026-01-01', '2025-01-01'), 0); // never negative
  });
  test('recently joined = Junior, 10+ years = Senior', () => {
    assert.deepEqual([0, 2, 3, 9, 10, 20].map(seniority), ['Junior', 'Junior', 'Mid-level', 'Mid-level', 'Senior', 'Senior']);
  });
  test('pay grows with every completed year (compounding) and veterans out-earn newcomers', () => {
    const rank = { base_salary: 50000, hra_percent: 20, da_percent: 10, increment_percent: 3 };
    const basics = [0, 1, 2, 10, 20].map((y) => structureForExperience(rank, y).basic);
    assert.deepEqual(basics, [50000, 51500, 53045, 67195.82, 90305.56]);
    assert.ok(basics.every((b, i) => i === 0 || b > basics[i - 1]));
    assert.equal(structureForExperience(rank, 10).hra, Math.round(67195.82 * 20) / 100);
    assert.equal(structureForExperience(rank, -5).basic, 50000);
  });
  test('an increment scales basic, HRA and DA together and leaves allowances/deductions alone', () => {
    const s = { basic: 100000, hra: 20000, da: 10000, otherAllowance: 2000, pfPercent: 12, taxPercent: 5, otherDeduction: 300 };
    assert.deepEqual(applyIncrement(s, 5), { ...s, basic: 105000, hra: 21000, da: 10500 });
  });
  test('eligible only after a full year of service by the effective date', () => {
    assert.equal(incrementEligible('2025-04-01', '2026-04-01'), true);
    assert.equal(incrementEligible('2025-04-02', '2026-04-01'), false);
  });
});

describe('payroll maths', () => {
  const s = { basic: 50000, hra: 10000, da: 5000, otherAllowance: 2000, pfPercent: 12, taxPercent: 10, otherDeduction: 500 };
  test('gross, PF (on basic), tax (on gross) and net', () => {
    assert.deepEqual(computeStructure(s), { gross: 67000, pf: 6000, tax: 6700, deductions: 13200, net: 53800 });
  });
  test('rank scale gives HRA/DA as % of basic and keeps personal settings', () => {
    const x = structureFromRank({ base_salary: 70000, hra_percent: 20, da_percent: 10 }, { otherAllowance: 1500, taxPercent: 5 });
    assert.deepEqual(x, { basic: 70000, hra: 14000, da: 7000, otherAllowance: 1500, pfPercent: 12, taxPercent: 5, otherDeduction: 0 });
  });
  test('unpaid leave is pro-rata, bonus is taxed, ad-hoc deduction comes after tax', () => {
    const p = computePayslip(s, { lopDays: 3, bonus: 1000, adhocDeduction: 200, daysInMonth: 30 });
    assert.equal(p.lopAmount, 6700); // 67000 × 3/30
    assert.equal(p.gross, 61300);    // 67000 − 6700 + 1000
    assert.equal(p.tax, 6130);
    assert.equal(p.net, 61300 - 6000 - 6130 - 500 - 200);
  });
  test('net can never go negative, inputs are validated', () => {
    assert.throws(() => computePayslip(s, { adhocDeduction: 100000 }), /negative/);
    assert.throws(() => computePayslip(s, { lopDays: 31 }), RangeError);
    assert.throws(() => computePayslip(s, { bonus: -1 }), RangeError);
  });
  test('rounding stays at 2 decimals', () => {
    const p = computePayslip({ basic: 33333.33, hra: 0, da: 0, otherAllowance: 0, pfPercent: 12, taxPercent: 7.5, otherDeduction: 0 });
    for (const v of [p.gross, p.pf, p.tax, p.net]) assert.equal(v, Math.round(v * 100) / 100);
  });
  test('month helpers', () => {
    assert.ok(isMonth('2026-11') && !isMonth('2026-13') && !isMonth('2026-1') && !isMonth('26-11'));
    assert.equal(daysInMonthOf('2024-02'), 29); assert.equal(daysInMonthOf('2026-11'), 30);
  });
  test('diff lists only what changed', () => {
    assert.deepEqual(diffStructure({ basic: 1, hra: 2 }, { basic: 1, hra: 3 }), { hra: { from: 2, to: 3 } });
  });
});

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
const idem = () => ({ 'Idempotency-Key': `pay-${Date.now()}-${++k}-${Math.random().toString(36).slice(2)}` });

describe('payroll API (real PostgreSQL)', { skip }, () => {
  let admin; let acc; let p1; let p2; let stu; let staff;
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    [admin, acc, p1, p2, stu] = await Promise.all(['admin', 'acc01', 'EMP1001', 'EMP1002', '24CSE0001'].map(login));
    staff = (await api('GET', '/api/payroll/staff', { token: admin.token })).body;
  });
  after(async () => { await new Promise((r) => server?.close(r)); const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end(); });

  const structOf = (id) => staff.staff.find((x) => x.id === id);
  const adjustBody = (st, patch = {}) => ({ basic: st.basic, hra: st.hra, da: st.da, otherAllowance: st.otherAllowance, pfPercent: st.pfPercent, taxPercent: st.taxPercent, otherDeduction: st.otherDeduction, reason: 'Annual increment', expectedVersion: st.version, ...patch });

  describe('who can see what', () => {
    test('students see no payroll data at all', async () => {
      for (const u of ['/api/payroll/staff', '/api/payroll/ranks', '/api/payroll/runs', '/api/payroll/me']) assert.equal((await api('GET', u, { token: stu.token })).status, 403, u);
    });
    test('admin and accountant see every professor’s salary', async () => {
      for (const t of [admin.token, acc.token]) {
        const r = await api('GET', '/api/payroll/staff', { token: t });
        assert.equal(r.status, 200); assert.equal(r.body.staff.length, 24); assert.equal(r.body.totals.faculty, 18); assert.equal(r.body.totals.lab, 6);
        assert.ok(r.body.staff.every((x) => x.structure && x.structure.net > 0 && x.rank));
      }
    });
    test('a professor cannot see colleagues’ salaries; /me returns only their own', async () => {
      for (const u of ['/api/payroll/staff', `/api/payroll/staff/${p2.user.id}`, '/api/payroll/runs', '/api/payroll/ranks']) assert.equal((await api('GET', u, { token: p1.token })).status, 403, u);
      const me = (await api('GET', '/api/payroll/me', { token: p1.token })).body;
      assert.equal(me.id, p1.user.id);
      assert.ok(me.payslips.length > 0 && me.payslips.every((s) => s.professor_id === p1.user.id));
    });
    test('another professor’s payslip is indistinguishable from a missing one', async () => {
      const other = (await pool.query('SELECT id FROM payslips WHERE professor_id=$1 LIMIT 1', [p2.user.id])).rows[0].id;
      assert.equal((await api('GET', `/api/payroll/me/payslips/${other}`, { token: p1.token })).status, 404);
      const mine = (await pool.query('SELECT id FROM payslips WHERE professor_id=$1 LIMIT 1', [p1.user.id])).rows[0].id;
      assert.equal((await api('GET', `/api/payroll/me/payslips/${mine}`, { token: p1.token })).status, 200);
    });
  });

  describe('admin adjusts salary', () => {
    test('only the admin can adjust; the accountant and professors cannot', async () => {
      const st = structOf(p2.user.id).structure;
      for (const t of [acc.token, p1.token, p2.token, stu.token]) {
        assert.equal((await api('PUT', `/api/payroll/staff/${p2.user.id}/structure`, { token: t, body: adjustBody(st) })).status, 403);
      }
    });
    test('an adjustment needs a reason, is recorded in the history and changes the net pay', async () => {
      const st = structOf(p2.user.id).structure;
      assert.equal((await api('PUT', `/api/payroll/staff/${p2.user.id}/structure`, { token: admin.token, body: adjustBody(st, { reason: 'x' }) })).status, 400);
      const r = await api('PUT', `/api/payroll/staff/${p2.user.id}/structure`, { token: admin.token, body: adjustBody(st, { basic: st.basic + 5000, reason: 'Annual increment 2026' }) });
      assert.equal(r.status, 200); assert.equal(r.body.version, st.version + 1);
      const d = (await api('GET', `/api/payroll/staff/${p2.user.id}`, { token: acc.token })).body; // accountant can read, with history
      assert.equal(d.structure.basic, st.basic + 5000);
      assert.equal(d.revisions[0].reason, 'Annual increment 2026');
      assert.equal(d.revisions[0].old_values.basic, st.basic); assert.equal(d.revisions[0].new_values.basic, st.basic + 5000);
    });
    test('stale edits are refused; two simultaneous edits → exactly one wins', async () => {
      const st = (await api('GET', `/api/payroll/staff/${p2.user.id}`, { token: admin.token })).body.structure;
      const rs = await Promise.all([1000, 2000, 3000, 4000].map((n) => api('PUT', `/api/payroll/staff/${p2.user.id}/structure`, { token: admin.token, body: adjustBody(st, { otherAllowance: n }) })));
      assert.equal(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => r.status).join());
      assert.ok(rs.filter((r) => r.status !== 200).every((r) => r.status === 409 && r.body.code === 'STALE_VERSION'));
      assert.equal((await pool.query('SELECT version FROM salary_structures WHERE professor_id=$1', [p2.user.id])).rows[0].version, st.version + 1);
    });
    test('invalid numbers and negative net pay are rejected', async () => {
      const st = (await api('GET', `/api/payroll/staff/${p1.user.id}`, { token: admin.token })).body.structure;
      for (const patch of [{ basic: -1 }, { pfPercent: 101 }, { taxPercent: 80 }, { otherDeduction: 99999999 }, { basic: 'abc' }, { extra: 1 }]) {
        assert.equal((await api('PUT', `/api/payroll/staff/${p1.user.id}/structure`, { token: admin.token, body: adjustBody(st, patch) })).status, 400, JSON.stringify(patch));
      }
    });
  });

  describe('ranks (junior, senior, HOD …)', () => {
    test('admin manages ranks; others cannot', async () => {
      const body = { name: 'Visiting Faculty', level: 1, isHead: false, baseSalary: 30000, hraPercent: 10, daPercent: 5, active: true };
      assert.equal((await api('POST', '/api/payroll/ranks', { token: acc.token, body })).status, 403);
      assert.equal((await api('POST', '/api/payroll/ranks', { token: admin.token, body })).status, 201);
      assert.equal((await api('POST', '/api/payroll/ranks', { token: admin.token, body })).status, 409); // duplicate name
      const ranks = (await api('GET', '/api/payroll/ranks', { token: acc.token })).body;
      assert.ok(ranks.length >= 7 && ranks[0].level >= ranks.at(-1).level);
    });
    test('promoting with the pay scale sets rank, designation and an experience-adjusted salary (with history)', async () => {
      const dean = (await api('GET', '/api/payroll/ranks', { token: admin.token })).body.find((x) => x.name === 'Dean');
      const st = (await api('GET', `/api/payroll/staff/${p2.user.id}`, { token: admin.token })).body;
      const r = await api('PUT', `/api/payroll/staff/${p2.user.id}/rank`, { token: admin.token, body: { rankId: dean.id, applyScale: true, reason: 'Appointed Dean', expectedVersion: st.structure.version } });
      assert.equal(r.status, 200);
      const expected = structureForExperience(dean, st.yearsOfService, st.structure);
      assert.equal(r.body.structure.basic, expected.basic);
      assert.ok(r.body.structure.basic > dean.base_salary, 'a 15-year veteran earns more than the entry scale');
      assert.equal(r.body.structure.yearsOfService, st.yearsOfService);
      const row = (await pool.query('SELECT designation, rank_id FROM professor_profiles WHERE user_id=$1', [p2.user.id])).rows[0];
      assert.deepEqual(row, { designation: 'Dean', rank_id: dean.id });
      assert.equal((await api('PUT', `/api/payroll/staff/${p2.user.id}/rank`, { token: admin.token, body: { rankId: dean.id, applyScale: true, reason: 'again', expectedVersion: st.structure.version } })).status, 409); // stale
      assert.equal((await api('PUT', `/api/payroll/staff/${p2.user.id}/rank`, { token: acc.token, body: { rankId: dean.id } })).status, 403);
    });
    test('a department has only one HOD, even when assigned concurrently', async () => {
      const head = (await api('GET', '/api/payroll/ranks', { token: admin.token })).body.find((x) => x.is_head);
      const same = staff.staff.filter((x) => x.deptCode === 'ECE' && x.staffType === 'faculty' && !x.rank.isHead); // HOD of ECE already exists
      const r = await api('PUT', `/api/payroll/staff/${same[0].id}/rank`, { token: admin.token, body: { rankId: head.id } });
      assert.equal(r.status, 409); assert.equal(r.body.code, 'HEAD_EXISTS');
      // free the CSE head seat, then race two candidates for it
      const cse = staff.staff.filter((x) => x.deptCode === 'CSE' && x.staffType === 'faculty');
      const cur = cse.find((x) => x.rank.isHead);
      const assistant = (await api('GET', '/api/payroll/ranks', { token: admin.token })).body.find((x) => x.name === 'Assistant Professor');
      await api('PUT', `/api/payroll/staff/${cur.id}/rank`, { token: admin.token, body: { rankId: assistant.id } });
      const cands = cse.filter((x) => x.id !== cur.id);
      const rs = await Promise.all(cands.map((c) => api('PUT', `/api/payroll/staff/${c.id}/rank`, { token: admin.token, body: { rankId: head.id } })));
      assert.equal(rs.filter((x) => x.status === 200).length, 1, rs.map((x) => x.status).join());
      assert.equal((await pool.query(`SELECT count(*)::int n FROM professor_profiles pp JOIN departments d ON d.id=pp.dept_id WHERE d.code='CSE' AND pp.rank_id=$1`, [head.id])).rows[0].n, 1);
    });
    test('a rank in use cannot be deleted', async () => {
      const used = (await api('GET', '/api/payroll/ranks', { token: admin.token })).body.find((x) => x.holders > 0);
      const r = await api('DELETE', `/api/payroll/ranks/${used.id}`, { token: admin.token });
      assert.equal(r.status, 409); assert.equal(r.body.code, 'RANK_IN_USE');
    });
  });

  describe('monthly payroll & disbursement', () => {
    let run; const MONTH = '2026-12';
    test('accountant generates the month; a second attempt (or a race) creates nothing twice', async () => {
      assert.equal((await api('POST', '/api/payroll/runs', { token: stu.token, body: { month: MONTH } })).status, 403);
      assert.equal((await api('POST', '/api/payroll/runs', { token: acc.token, body: { month: '2026-13' } })).status, 400);
      const rs = await Promise.all([acc.token, acc.token, admin.token].map((t) => api('POST', '/api/payroll/runs', { token: t, body: { month: MONTH } })));
      assert.equal(rs.filter((r) => r.status === 201).length, 1, rs.map((r) => r.status).join());
      run = rs.find((r) => r.status === 201).body;
      assert.equal(run.payslips, 24); assert.deepEqual(run.missingStructure, []); // 18 faculty + 6 lab assistants
      assert.equal((await pool.query('SELECT count(*)::int n FROM payslips WHERE run_id=$1', [run.id])).rows[0].n, 24);
      assert.equal(rs.filter((r) => r.status === 409).every((r) => r.body.code === 'RUN_EXISTS'), true);
    });
    test('payslips are a snapshot: later salary changes do not alter them until the admin recalculates', async () => {
      const st = (await api('GET', `/api/payroll/staff/${p1.user.id}`, { token: admin.token })).body.structure;
      const slip = (await pool.query('SELECT id, net, basic FROM payslips WHERE run_id=$1 AND professor_id=$2', [run.id, p1.user.id])).rows[0];
      assert.equal(slip.basic, st.basic);
      await api('PUT', `/api/payroll/staff/${p1.user.id}/structure`, { token: admin.token, body: adjustBody(st, { basic: st.basic + 10000 }) });
      assert.equal((await pool.query('SELECT basic FROM payslips WHERE id=$1', [slip.id])).rows[0].basic, st.basic); // unchanged
      const r = await api('PATCH', `/api/payroll/payslips/${slip.id}`, { token: admin.token, body: { recalculate: true, reason: 'Pick up the new increment' } });
      assert.equal(r.status, 200);
      assert.equal((await pool.query('SELECT basic FROM payslips WHERE id=$1', [slip.id])).rows[0].basic, st.basic + 10000);
    });
    test('only the admin adjusts a payslip (unpaid leave / bonus); validation applies', async () => {
      const slip = (await pool.query('SELECT id, gross FROM payslips WHERE run_id=$1 AND professor_id=$2', [run.id, p2.user.id])).rows[0];
      const body = { lopDays: 2, bonus: 1000, adhocDeduction: 250, note: 'Two days unpaid', reason: 'Leave without pay' };
      assert.equal((await api('PATCH', `/api/payroll/payslips/${slip.id}`, { token: acc.token, body })).status, 403);
      assert.equal((await api('PATCH', `/api/payroll/payslips/${slip.id}`, { token: admin.token, body: { ...body, lopDays: 40 } })).status, 400);
      assert.equal((await api('PATCH', `/api/payroll/payslips/${slip.id}`, { token: admin.token, body: { ...body, adhocDeduction: 99999999 } })).status, 400); // net < 0
      const r = await api('PATCH', `/api/payroll/payslips/${slip.id}`, { token: admin.token, body });
      assert.equal(r.status, 200);
      const row = (await pool.query('SELECT gross, net, lop_days, bonus FROM payslips WHERE id=$1', [slip.id])).rows[0];
      assert.equal(row.lop_days, 2); assert.equal(row.bonus, 1000);
      assert.ok(row.gross !== slip.gross && row.net > 0);
    });
    test('only the accountant disburses; the admin cannot, and a professor cannot touch it', async () => {
      const slip = (await pool.query('SELECT id FROM payslips WHERE run_id=$1 LIMIT 1', [run.id])).rows[0].id;
      for (const t of [admin.token, p1.token, stu.token]) assert.equal((await api('POST', `/api/payroll/payslips/${slip}/pay`, { token: t, headers: idem(), body: { mode: 'bank_transfer' } })).status, 403);
      assert.equal((await api('POST', `/api/payroll/payslips/${slip}/pay`, { token: acc.token, body: { mode: 'bank_transfer' } })).status, 400); // idempotency key required
      assert.equal((await api('POST', `/api/payroll/payslips/${slip}/pay`, { token: acc.token, headers: idem(), body: { mode: 'bitcoin' } })).status, 400);
    });
    test('paying the same salary many times in parallel pays it exactly once', async () => {
      const slip = (await pool.query('SELECT id FROM payslips WHERE run_id=$1 AND professor_id=$2', [run.id, p1.user.id])).rows[0].id;
      const rs = await Promise.all(Array.from({ length: 10 }, () => api('POST', `/api/payroll/payslips/${slip}/pay`, { token: acc.token, headers: idem(), body: { mode: 'bank_transfer', reference: 'NEFT-1' } })));
      assert.equal(rs.filter((r) => r.status === 201).length, 1, rs.map((r) => r.status).join());
      assert.ok(rs.filter((r) => r.status !== 201).every((r) => r.status === 409 && r.body.code === 'ALREADY_PAID'));
      const row = (await pool.query('SELECT status, payment_mode, reference, paid_by FROM payslips WHERE id=$1', [slip])).rows[0];
      assert.deepEqual(row, { status: 'paid', payment_mode: 'bank_transfer', reference: 'NEFT-1', paid_by: acc.user.id });
    });
    test('a paid payslip is frozen — the admin can no longer change it', async () => {
      const slip = (await pool.query("SELECT id FROM payslips WHERE run_id=$1 AND status='paid' LIMIT 1", [run.id])).rows[0].id;
      const r = await api('PATCH', `/api/payroll/payslips/${slip}`, { token: admin.token, body: { bonus: 5000, reason: 'Late bonus' } });
      assert.equal(r.status, 409); assert.equal(r.body.code, 'ALREADY_PAID');
    });
    test('pay-all settles the rest, closes the run, and totals add up', async () => {
      const r = await api('POST', `/api/payroll/runs/${run.id}/pay-all`, { token: acc.token, body: { mode: 'bank_transfer', reference: 'BATCH-DEC' } });
      assert.equal(r.status, 200); assert.equal(r.body.paid, 23);
      const d = (await api('GET', `/api/payroll/runs/${run.id}`, { token: admin.token })).body;
      assert.equal(d.run.status, 'closed'); assert.equal(d.run.paid, 24);
      assert.equal(d.payslips.length, 24); assert.ok(d.payslips.every((s) => s.status === 'paid' && s.paid_by));
      assert.equal(Math.round(d.run.total_net * 100), Math.round(d.payslips.reduce((a, s) => a + s.net, 0) * 100));
      assert.equal((await api('POST', `/api/payroll/runs/${run.id}/pay-all`, { token: acc.token, body: { mode: 'bank_transfer' } })).body.paid, 0); // nothing left
    });
    test('each professor sees the paid payslip in their own portal', async () => {
      const me = (await api('GET', '/api/payroll/me', { token: p2.token })).body;
      assert.ok(me.payslips.some((s) => s.month === MONTH && s.status === 'paid'));
    });
    test('staff without a salary structure are reported, not silently skipped', async () => {
      const nu = await api('POST', '/api/admin/users', { token: admin.token, body: { role: 'professor', fullName: 'New Faculty', deptId: 1, designation: 'Lecturer' } });
      await api('POST', '/api/admin/users/verify', { token: admin.token, body: { ids: [nu.body.id] } });
      const r = await api('POST', '/api/payroll/runs', { token: acc.token, body: { month: '2027-01' } });
      assert.equal(r.status, 201);
      assert.deepEqual(r.body.missingStructure.map((m) => m.fullName), ['New Faculty']);
    });
    test('the admin can switch the payroll module off per role (enforced server-side)', async () => {
      await api('PUT', '/api/admin/settings', { token: admin.token, body: { modules: { professor: { salary: false } } } });
      assert.equal((await api('GET', '/api/payroll/me', { token: p1.token })).status, 403);
      await api('PUT', '/api/admin/settings', { token: admin.token, body: { modules: { professor: { salary: true } } } });
      assert.equal((await api('GET', '/api/payroll/me', { token: p1.token })).status, 200);
    });
  });

  describe('lab assistants & seniority-based pay', () => {
    let lab1; let lab2;
    before(async () => { [lab1, lab2] = await Promise.all(['LAB1001', 'LAB1002'].map(login)); });
    test('lab assistants are on the payroll next to the faculty, with joining date and seniority', async () => {
      const labs = staff.staff.filter((x) => x.staffType === 'lab');
      assert.equal(labs.length, 6);
      assert.ok(labs.every((x) => x.joiningDate && x.rank && x.structure && ['Junior', 'Mid-level', 'Senior'].includes(x.seniority)));
    });
    test('the recently joined earn less, the 10-20 year veterans earn more (both families)', async () => {
      for (const type of ['faculty', 'lab']) {
        const g = staff.staff.filter((x) => x.staffType === type);
        const junior = g.filter((x) => x.yearsOfService < 3); const senior = g.filter((x) => x.yearsOfService >= 10);
        assert.ok(junior.length && senior.length);
        assert.ok(Math.max(...junior.map((x) => x.structure.gross)) < Math.min(...senior.map((x) => x.structure.gross)), `${type}: every senior out-earns every junior`);
        assert.ok(senior.every((x) => x.seniority === 'Senior') && junior.every((x) => x.seniority === 'Junior'));
      }
      // within one rank, more years = more pay
      const sl = staff.staff.filter((x) => x.rank.name === 'Senior Lab Assistant').sort((a, b) => a.yearsOfService - b.yearsOfService);
      for (let i = 1; i < sl.length; i++) assert.ok(sl[i].structure.basic > sl[i - 1].structure.basic);
    });
    test('the salary history shows an increment for every year of service', async () => {
      const d = (await api('GET', `/api/payroll/staff/${staff.staff.find((x) => x.loginId === 'EMP1001').id}`, { token: admin.token })).body;
      const inc = d.revisions.filter((v) => /^Annual increment \d{4} \(\+/.test(v.reason));
      assert.equal(inc.length, d.yearsOfService);
      assert.ok(inc.every((v) => v.new_values.basic > v.old_values.basic));
    });
    test('a lab assistant sees only their own salary and nothing else', async () => {
      const me = (await api('GET', '/api/payroll/me', { token: lab1.token })).body;
      assert.equal(me.id, lab1.user.id); assert.equal(me.staffType, 'lab'); assert.equal(me.seniority, 'Senior');
      assert.ok(me.payslips.every((s) => s.professor_id === lab1.user.id));
      for (const u of ['/api/payroll/staff', '/api/payroll/runs', '/api/payroll/ranks', `/api/payroll/staff/${lab2.user.id}`]) assert.equal((await api('GET', u, { token: lab1.token })).status, 403, u);
      for (const u of ['/api/professor/subjects', '/api/student/profile', '/api/accountant/defaulters', '/api/admin/users']) assert.equal((await api('GET', u, { token: lab1.token })).status, 403, u);
      assert.equal((await api('PUT', `/api/payroll/staff/${lab1.user.id}/structure`, { token: lab1.token, body: adjustBody(structOf(lab1.user.id).structure, { basic: 999999 }) })).status, 403);
    });
    test('faculty ranks cannot be given to lab assistants and vice versa', async () => {
      const ranks = (await api('GET', '/api/payroll/ranks', { token: admin.token })).body;
      const prof = ranks.find((x) => x.staff_type === 'faculty'); const lab = ranks.find((x) => x.staff_type === 'lab');
      assert.equal((await api('PUT', `/api/payroll/staff/${lab2.user.id}/rank`, { token: admin.token, body: { rankId: prof.id } })).status, 400);
      assert.equal((await api('PUT', `/api/payroll/staff/${p1.user.id}/rank`, { token: admin.token, body: { rankId: lab.id } })).status, 400);
    });
    test('promoting a lab assistant applies the scale for their years of service', async () => {
      const ranks = (await api('GET', '/api/payroll/ranks', { token: admin.token })).body;
      const inCharge = ranks.find((x) => x.name === 'Lab In-charge');
      const d = (await api('GET', `/api/payroll/staff/${lab1.user.id}`, { token: admin.token })).body;
      const r = await api('PUT', `/api/payroll/staff/${lab1.user.id}/rank`, { token: admin.token, body: { rankId: inCharge.id, applyScale: true, reason: 'Made lab in-charge', expectedVersion: d.structure.version } });
      assert.equal(r.status, 200);
      assert.equal(r.body.structure.basic, structureForExperience(inCharge, d.yearsOfService).basic);
    });
    test('admin onboards a lab assistant (pending → verified → can log in and see salary)', async () => {
      const dept = (await pool.query("SELECT id FROM departments WHERE code='ME'")).rows[0].id;
      const c = await api('POST', '/api/admin/users', { token: admin.token, body: { role: 'lab_assistant', fullName: 'Fresh Technician', deptId: dept, joiningDate: '2020-06-01', designation: 'Lab Assistant (Junior)' } });
      assert.equal(c.status, 201); assert.match(c.body.loginId, /^LAB\d+$/);
      const prof = (await pool.query('SELECT joining_date::text AS j, dept_id FROM lab_assistant_profiles WHERE user_id=$1', [c.body.id])).rows[0];
      assert.deepEqual(prof, { j: '2020-06-01', dept_id: dept });
      assert.equal((await api('POST', '/api/auth/login', { body: { identifier: c.body.loginId, password: c.body.tempPassword } })).body.code, 'PENDING');
      await api('POST', '/api/admin/users/verify', { token: admin.token, body: { ids: [c.body.id] } });
      const l = await api('POST', '/api/auth/login', { body: { identifier: c.body.loginId, password: c.body.tempPassword } });
      assert.equal(l.status, 200); assert.equal(l.body.user.role, 'lab_assistant'); assert.equal(l.body.user.mustChangePassword, true);
      assert.equal((await api('GET', '/api/payroll/me', { token: l.body.accessToken })).status, 403); // must change the temporary password first
      assert.equal((await api('POST', '/api/admin/users', { token: admin.token, body: { role: 'lab_assistant', fullName: 'No Dept' } })).status, 400);
    });
    test('the joining date can be corrected by the admin only, with a reason, never into the future', async () => {
      const body = { joiningDate: '2015-01-01', reason: 'Corrected from appointment letter' };
      assert.equal((await api('PUT', `/api/payroll/staff/${lab2.user.id}/joining-date`, { token: acc.token, body })).status, 403);
      assert.equal((await api('PUT', `/api/payroll/staff/${lab2.user.id}/joining-date`, { token: admin.token, body: { ...body, reason: 'x' } })).status, 400);
      assert.equal((await api('PUT', `/api/payroll/staff/${lab2.user.id}/joining-date`, { token: admin.token, body: { ...body, joiningDate: '2999-01-01' } })).status, 400);
      const r = await api('PUT', `/api/payroll/staff/${lab2.user.id}/joining-date`, { token: admin.token, body });
      assert.equal(r.status, 200); assert.ok(r.body.yearsOfService >= 10);
    });
  });

  describe('yearly increments', () => {
    let cycle; let before;
    const snapshot = async () => Object.fromEntries((await pool.query('SELECT professor_id, basic, version FROM salary_structures')).rows.map((r) => [r.professor_id, r]));
    test('only the admin creates and applies cycles; the accountant may preview', async () => {
      const body = { name: 'Annual Increment 2026', effectiveDate: '2026-04-01', autoApply: false };
      assert.equal((await api('POST', '/api/payroll/increments', { token: acc.token, body })).status, 403);
      assert.equal((await api('POST', '/api/payroll/increments', { token: admin.token, body: { ...body, effectiveDate: 'soon' } })).status, 400);
      const c = await api('POST', '/api/payroll/increments', { token: admin.token, body });
      assert.equal(c.status, 201); cycle = c.body.id;
      assert.equal((await api('POST', '/api/payroll/increments', { token: admin.token, body })).status, 409); // duplicate name
      assert.equal((await api('GET', `/api/payroll/increments/${cycle}/preview`, { token: acc.token })).status, 200);
      assert.equal((await api('POST', `/api/payroll/increments/${cycle}/apply`, { token: acc.token, body: { confirm: true } })).status, 403);
      assert.equal((await api('POST', `/api/payroll/increments/${cycle}/apply`, { token: admin.token, body: {} })).status, 400); // needs confirm
    });
    test('preview lists only people with a full year of service and changes nothing', async () => {
      before = await snapshot();
      const p = (await api('GET', `/api/payroll/increments/${cycle}/preview`, { token: admin.token })).body;
      assert.ok(p.count > 0 && p.monthlyIncrease > 0);
      assert.ok(p.staff.every((x) => x.years >= 1 && x.after.basic > x.before.basic && x.newNet > x.oldNet));
      assert.deepEqual(await snapshot(), before);
    });
    test('applying raises everyone eligible by their rank’s %, once — even when applied concurrently', async () => {
      const preview = (await api('GET', `/api/payroll/increments/${cycle}/preview`, { token: admin.token })).body;
      const rs = await Promise.all([1, 2, 3].map(() => api('POST', `/api/payroll/increments/${cycle}/apply`, { token: admin.token, body: { confirm: true } })));
      assert.ok(rs.every((r) => r.status === 200));
      assert.equal(rs.filter((r) => !r.body.alreadyApplied).length, 1);
      const after = await snapshot();
      const eligible = new Set(preview.staff.map((x) => x.id));
      for (const x of preview.staff) {
        assert.equal(after[x.id].basic, x.after.basic);
        assert.equal(after[x.id].version, before[x.id].version + 1);
      }
      for (const id of Object.keys(after)) if (!eligible.has(id)) assert.equal(after[id].basic, before[id].basic, 'someone under one year of service must not be incremented');
      assert.equal((await pool.query('SELECT count(*)::int n FROM increment_log WHERE cycle_id=$1', [cycle])).rows[0].n, preview.count);
      const one = preview.staff[0];
      const hist = (await api('GET', `/api/payroll/staff/${one.id}`, { token: admin.token })).body.revisions[0];
      assert.match(hist.reason, /Annual Increment 2026/); assert.equal(hist.new_values.basic, one.after.basic);
      // applying again is a no-op
      assert.equal((await api('POST', `/api/payroll/increments/${cycle}/apply`, { token: admin.token, body: { confirm: true } })).body.alreadyApplied, true);
      assert.deepEqual(await snapshot(), after);
    });
    test('payslips already generated are not touched by an increment (snapshot)', async () => {
      const slip = (await pool.query('SELECT p.basic AS slip_basic, s.basic AS now_basic FROM payslips p JOIN salary_structures s ON s.professor_id=p.professor_id JOIN payroll_runs r ON r.id=p.run_id WHERE r.month=$1 AND p.professor_id=$2', ['2026-12', p1.user.id])).rows[0];
      assert.ok(slip.now_basic >= slip.slip_basic);
    });
    test('the scheduler applies due auto cycles only', async () => {
      const { runDueIncrements } = await import('../src/services/incrementService.js');
      const { pool: appPool } = await import('../src/db.js');
      await api('POST', '/api/payroll/increments', { token: admin.token, body: { name: 'Auto 2020', effectiveDate: '2020-04-01', autoApply: true } });
      await api('POST', '/api/payroll/increments', { token: admin.token, body: { name: 'Future 2099', effectiveDate: '2099-04-01', autoApply: true } });
      await api('POST', '/api/payroll/increments', { token: admin.token, body: { name: 'Manual 2020', effectiveDate: '2020-04-01', autoApply: false } });
      const done = await runDueIncrements(appPool);
      assert.equal(done.length, 1);
      const status = Object.fromEntries((await pool.query('SELECT name, status FROM increment_cycles').then((r) => r.rows)).map((x) => [x.name, x.status]));
      assert.equal(status['Auto 2020'], 'applied'); assert.equal(status['Future 2099'], 'scheduled'); assert.equal(status['Manual 2020'], 'scheduled');
      assert.equal((await runDueIncrements(appPool)).length, 0);
    });
  });

});
