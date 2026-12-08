// Online payments (gateway signatures, webhook, no client-side "mark paid") and semester-start fee generation.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL && 'TEST_DATABASE_URL is not set';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_URL || process.env.DATABASE_URL;
process.env.RATE_LIMIT_DISABLED = '1';
process.env.BCRYPT_ROUNDS = '4';
process.env.AUTH_CACHE_TTL_MS = '0';
process.env.PAYMENT_PROVIDER = 'razorpay'; // real-gateway code paths (orders are inserted directly: no network in tests)
process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
process.env.RAZORPAY_KEY_SECRET = 'test_key_secret_123';
process.env.RAZORPAY_WEBHOOK_SECRET = 'test_webhook_secret_456';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const KEY = process.env.RAZORPAY_KEY_SECRET; const WH = process.env.RAZORPAY_WEBHOOK_SECRET;
const sign = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
let server; let base; let pool;
let n = 0;

const api = async (method, url, { token, body, raw, headers = {} } = {}) => {
  const res = await fetch(base + url, { method, headers: { ...(body || raw ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, body: json };
};
const login = async (id) => { const r = await api('POST', '/api/auth/login', { body: { identifier: id, password: 'Demo@12345' } }); assert.equal(r.status, 200); return { token: r.body.accessToken, user: r.body.user }; };

describe('online fees & semester start (real PostgreSQL)', { skip }, () => {
  let admin; let acc;
  before(async () => {
    pool = new pg.Pool({ connectionString: TEST_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await pool.query(fs.readFileSync(path.join(root, 'database/college_portal.sql'), 'utf8'));
    const { createApp } = await import('../src/app.js');
    server = http.createServer(createApp());
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
    [admin, acc] = await Promise.all([login('admin'), login('acc01')]);
  });
  after(async () => {
    await new Promise((r) => server?.close(r));
    const { pool: p } = await import('../src/db.js'); await p.end(); await pool?.end();
  });

  /** A student with an unpaid invoice + a pending gateway order for it (as the gateway would have created). */
  async function fixture(amount) {
    const { rows } = await pool.query(`SELECT i.id, i.amount, i.paid_amount, u.id AS uid, u.login_id FROM fee_invoices i JOIN users u ON u.id=i.student_id
        WHERE i.paid_amount = 0 AND u.status='active' AND NOT EXISTS (SELECT 1 FROM payment_orders o WHERE o.invoice_id=i.id) ORDER BY i.id LIMIT 1 OFFSET $1`, [n++]);
    const inv = rows[0];
    const orderRef = `order_test_${crypto.randomUUID().slice(0, 12)}`;
    const o = (await pool.query(`INSERT INTO payment_orders (invoice_id, student_id, amount, provider, provider_order_id) VALUES ($1,$2,$3,'razorpay',$4) RETURNING id`, [inv.id, inv.uid, amount ?? 1000, orderRef])).rows[0];
    return { inv, student: await login(inv.login_id), orderId: o.id, orderRef, amount: amount ?? 1000 };
  }
  const invoiceNow = async (id) => (await pool.query('SELECT amount, paid_amount FROM fee_invoices WHERE id=$1', [id])).rows[0];
  const webhook = (payload, secret = WH) => { const raw = JSON.stringify(payload); return api('POST', '/api/payments/webhook/razorpay', { raw, headers: { 'X-Razorpay-Signature': sign(secret, raw) } }); };
  const captured = (orderRef, payId, paise) => ({ event: 'payment.captured', payload: { payment: { entity: { id: payId, order_id: orderRef, amount: paise } } } });

  describe('student checkout verification', () => {
    test('a valid gateway signature credits the invoice and issues a receipt', async () => {
      const f = await fixture(1000);
      const payId = 'pay_ok_1';
      const r = await api('POST', '/api/student/payments/verify', { token: f.student.token, body: { orderId: f.orderId, paymentId: payId, signature: sign(KEY, `${f.orderRef}|${payId}`) } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.match(r.body.receiptNo, /^RCP-/);
      assert.equal((await invoiceNow(f.inv.id)).paid_amount, 1000);
      const p = (await pool.query('SELECT mode, verified, amount FROM payments WHERE receipt_no=$1', [r.body.receiptNo])).rows[0];
      assert.deepEqual(p, { mode: 'online', verified: true, amount: 1000 });
    });
    test('forged / wrong-order / empty signatures never credit anything', async () => {
      const f = await fixture(1000);
      const other = await fixture(500);
      for (const sig of ['deadbeef'.repeat(8), sign('wrong-secret', `${f.orderRef}|pay_x`), sign(KEY, `${other.orderRef}|pay_x`), 'short-sig-value']) {
        const r = await api('POST', '/api/student/payments/verify', { token: f.student.token, body: { orderId: f.orderId, paymentId: 'pay_x', signature: sig } });
        assert.equal(r.status, 400, sig);
      }
      assert.equal((await invoiceNow(f.inv.id)).paid_amount, 0);
      assert.equal((await pool.query('SELECT count(*)::int n FROM payments WHERE invoice_id=$1', [f.inv.id])).rows[0].n, 0);
    });
    test('a student cannot verify (or even see) another student’s order', async () => {
      const f = await fixture(1000); const other = await fixture(500);
      const payId = 'pay_steal';
      const r = await api('POST', '/api/student/payments/verify', { token: other.student.token, body: { orderId: f.orderId, paymentId: payId, signature: sign(KEY, `${f.orderRef}|${payId}`) } });
      assert.equal(r.status, 404);
      assert.equal((await invoiceNow(f.inv.id)).paid_amount, 0);
    });
    test('verifying the same payment many times in parallel credits it exactly once', async () => {
      const f = await fixture(700);
      const payId = 'pay_dup';
      const body = { orderId: f.orderId, paymentId: payId, signature: sign(KEY, `${f.orderRef}|${payId}`) };
      const rs = await Promise.all(Array.from({ length: 10 }, () => api('POST', '/api/student/payments/verify', { token: f.student.token, body })));
      assert.ok(rs.every((r) => r.status === 201));
      assert.equal(new Set(rs.map((r) => r.body.receiptNo)).size, 1);
      assert.equal((await invoiceNow(f.inv.id)).paid_amount, 700);
      assert.equal((await pool.query('SELECT count(*)::int n FROM payments WHERE invoice_id=$1', [f.inv.id])).rows[0].n, 1);
    });
    test('there is no way for the client to declare an invoice paid', async () => {
      const f = await fixture(1000);
      assert.equal((await api('POST', `/api/student/fees/${f.inv.id}/pay`, { token: f.student.token, headers: { 'Idempotency-Key': 'abcdefgh1234' }, body: { amount: 1000 } })).status, 404);
      assert.equal((await api('POST', `/api/student/payments/mock/${f.orderId}/complete`, { token: f.student.token, body: { outcome: 'success' } })).status, 403); // test gateway off when provider=razorpay
      assert.equal((await invoiceNow(f.inv.id)).paid_amount, 0);
    });
    test('if the invoice was settled at the counter meanwhile, the online payment is flagged for refund, not applied', async () => {
      const f = await fixture(1000);
      await pool.query('UPDATE fee_invoices SET paid_amount = amount - 200 WHERE id=$1', [f.inv.id]); // only 200 outstanding now
      const payId = 'pay_late';
      const r = await api('POST', '/api/student/payments/verify', { token: f.student.token, body: { orderId: f.orderId, paymentId: payId, signature: sign(KEY, `${f.orderRef}|${payId}`) } });
      assert.equal(r.status, 409); assert.equal(r.body.code, 'NEEDS_REFUND');
      const inv = await invoiceNow(f.inv.id);
      assert.equal(inv.paid_amount, inv.amount - 200);
      const list = await api('GET', '/api/accountant/orders/problems', { token: acc.token });
      assert.ok(list.body.some((o) => o.id === f.orderId));
    });
  });

  describe('gateway webhook', () => {
    test('rejects missing / wrong signatures and tampered bodies', async () => {
      const f = await fixture(1000);
      const raw = JSON.stringify(captured(f.orderRef, 'pay_wh0', 100000));
      assert.equal((await api('POST', '/api/payments/webhook/razorpay', { raw })).status, 400);
      assert.equal((await api('POST', '/api/payments/webhook/razorpay', { raw, headers: { 'X-Razorpay-Signature': sign('nope', raw) } })).status, 400);
      const tampered = raw.replace('100000', '1');
      assert.equal((await api('POST', '/api/payments/webhook/razorpay', { raw: tampered, headers: { 'X-Razorpay-Signature': sign(WH, raw) } })).status, 400);
      assert.equal((await invoiceNow(f.inv.id)).paid_amount, 0);
    });
    test('a signed payment.captured credits the invoice even if the student closed the tab; retries are harmless', async () => {
      const f = await fixture(1500);
      assert.equal((await webhook(captured(f.orderRef, 'pay_wh1', 150000))).status, 200);
      assert.equal((await webhook(captured(f.orderRef, 'pay_wh1', 150000))).status, 200); // gateway retry
      assert.equal((await webhook({ event: 'order.paid', payload: { payment: { entity: { id: 'pay_wh1', order_id: f.orderRef, amount: 150000 } } } })).status, 200);
      assert.equal((await invoiceNow(f.inv.id)).paid_amount, 1500);
      assert.equal((await pool.query('SELECT count(*)::int n FROM payments WHERE invoice_id=$1', [f.inv.id])).rows[0].n, 1);
      // and the student's own verify call afterwards just replays the same receipt
      const v = await api('POST', '/api/student/payments/verify', { token: f.student.token, body: { orderId: f.orderId, paymentId: 'pay_wh1', signature: sign(KEY, `${f.orderRef}|pay_wh1`) } });
      assert.equal(v.status, 201);
      assert.equal((await invoiceNow(f.inv.id)).paid_amount, 1500);
    });
    test('amount mismatch between gateway and order is rejected', async () => {
      const f = await fixture(1000);
      assert.equal((await webhook(captured(f.orderRef, 'pay_wh2', 100))).status, 200);
      assert.equal((await invoiceNow(f.inv.id)).paid_amount, 0);
      assert.equal((await pool.query('SELECT status FROM payment_orders WHERE id=$1', [f.orderId])).rows[0].status, 'failed');
    });
    test('unknown orders are ignored without error; payment.failed marks the order failed', async () => {
      assert.equal((await webhook(captured('order_unknown', 'pay_x', 100))).status, 200);
      const f = await fixture(1000);
      await webhook({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_f', order_id: f.orderRef, error_description: 'bank declined' } } } });
      assert.equal((await pool.query('SELECT status FROM payment_orders WHERE id=$1', [f.orderId])).rows[0].status, 'failed');
    });
  });

  describe('fee templates & semester start', () => {
    let term;
    test('only accountants/admins manage templates and terms', async () => {
      const stu = await login('24CSE0001'); const prof = await login('EMP1003');
      for (const t of [stu.token, prof.token]) {
        assert.equal((await api('GET', '/api/accountant/templates', { token: t })).status, 403);
        assert.equal((await api('POST', '/api/accountant/terms', { token: t, body: { name: 'Hack', startDate: '2027-01-01', autoStart: true, promoteStudents: true } })).status, 403);
      }
    });
    test('templates validate input', async () => {
      const bad = { name: 'X', deptId: null, semester: 13, amount: 100, dueDays: 10 };
      assert.equal((await api('POST', '/api/accountant/templates', { token: acc.token, body: bad })).status, 400);
      assert.equal((await api('POST', '/api/accountant/templates', { token: acc.token, body: { ...bad, name: 'Hostel Fee', semester: null, amount: -5 } })).status, 400);
      const ok = await api('POST', '/api/accountant/templates', { token: acc.token, body: { name: 'Exam Fee', deptId: null, semester: null, amount: 1500, dueDays: 20 } });
      assert.equal(ok.status, 201);
      assert.equal((await api('POST', '/api/accountant/templates', { token: acc.token, body: { name: 'Exam Fee', deptId: null, semester: null, amount: 1500, dueDays: 20 } })).status, 409); // duplicate
    });
    test('preview shows promotions, graduates, invoices and money — and writes nothing', async () => {
      const t = (await api('GET', '/api/accountant/terms', { token: acc.token })).body[0];
      term = t;
      const before = (await pool.query('SELECT (SELECT count(*) FROM fee_invoices)::int i, (SELECT count(*) FROM fee_structures)::int s, (SELECT sum(semester) FROM student_profiles)::int sem')).rows[0];
      const p = (await api('GET', `/api/accountant/terms/${t.id}/preview`, { token: acc.token })).body;
      assert.equal(p.promoting, 735); // 737 students minus the 2 whose admission is cancelled (suspended) assert.equal(p.graduating, 0);
      assert.ok(p.invoices > 0 && p.amount > 0 && p.lines.length > 0);
      assert.ok(p.lines.every((l) => [4, 6, 8].includes(l.semester)), 'sem 3→4, 5→6 and 7→8');
      assert.deepEqual((await pool.query('SELECT (SELECT count(*) FROM fee_invoices)::int i, (SELECT count(*) FROM fee_structures)::int s, (SELECT sum(semester) FROM student_profiles)::int sem')).rows[0], before);
    });
    test('starting needs explicit confirmation, then promotes, bills each class once and is idempotent', async () => {
      assert.equal((await api('POST', `/api/accountant/terms/${term.id}/start`, { token: acc.token, body: {} })).status, 400);
      const pre = (await api('GET', `/api/accountant/terms/${term.id}/preview`, { token: acc.token })).body;
      const nameBefore = new Map((await pool.query('SELECT sp.user_id, dv.name FROM student_profiles sp JOIN divisions dv ON dv.id=sp.division_id')).rows.map((x) => [x.user_id, x.name]));
      const [r1, r2] = await Promise.all([1, 2].map(() => api('POST', `/api/accountant/terms/${term.id}/start`, { token: acc.token, body: { confirm: true } })));
      assert.equal(r1.status, 200); assert.equal(r2.status, 200);
      assert.equal([r1, r2].filter((r) => r.body.alreadyStarted).length, 1, 'exactly one of two concurrent starts does the work');
      const s = [r1, r2].find((r) => !r.body.alreadyStarted).body.summary;
      assert.equal(s.promoted, 735);
      assert.equal(s.invoices, pre.invoices);
      assert.equal(s.amount, pre.amount);
      // students moved up and kept their division (A stays A) — the division of the NEW semester
      assert.equal((await pool.query('SELECT count(*)::int n FROM student_profiles WHERE semester IN (4,6)')).rows[0].n, 90);
      const after = (await pool.query('SELECT sp.user_id, sp.semester, dv.name, dv.semester AS dv_sem FROM student_profiles sp JOIN divisions dv ON dv.id=sp.division_id')).rows;
      assert.equal(after.length, nameBefore.size, 'nobody lost their division');
      assert.ok(after.every((x) => x.name === nameBefore.get(x.user_id) && x.dv_sem === x.semester), 'same name, now the division of the new semester (the 2 suspended students stay as they were)');
      // invoices: new-semester structures with due date = start + due days
      const { rows } = await pool.query(`SELECT f.name, to_char(f.due_date,'YYYY-MM-DD') AS due, f.semester, count(i.id)::int n FROM fee_structures f JOIN fee_invoices i ON i.structure_id=f.id WHERE f.term_id=$1 GROUP BY f.id ORDER BY f.name, f.semester`, [term.id]);
      assert.ok(rows.length > 0 && rows.every((r) => r.name.endsWith('Even Semester 2027')));
      assert.ok(rows.filter((r) => r.name.startsWith('Tuition')).every((r) => r.due === '2027-02-04')); // 2027-01-05 + 30 days
      assert.ok(rows.filter((r) => r.name.startsWith('Lab')).every((r) => r.due === '2027-01-20')); // + 15 days
      // a second start is a no-op: nothing double-billed
      const again = await api('POST', `/api/accountant/terms/${term.id}/start`, { token: acc.token, body: { confirm: true } });
      assert.equal(again.body.alreadyStarted, true);
      assert.equal((await pool.query('SELECT count(*)::int n FROM fee_invoices i JOIN fee_structures f ON f.id=i.structure_id WHERE f.term_id=$1', [term.id])).rows[0].n, pre.invoices);
      // each student has exactly one invoice per new fee
      assert.equal((await pool.query('SELECT 1 FROM fee_invoices GROUP BY student_id, structure_id HAVING count(*)>1')).rowCount, 0);
    });
    test('students see the new invoices (with their due dates) in the fee portal', async () => {
      const stu = await login('24CSE0001');
      const f = await api('GET', '/api/student/fees', { token: stu.token });
      assert.ok(f.body.invoices.some((i) => i.name.includes('Even Semester 2027') && i.due_date >= '2027-01-05'));
    });
    test('auto-start: due terms are started by the scheduler; future terms are not; graduates are not promoted or billed', async () => {
      const { runDueTerms } = await import('../src/services/feeService.js');
      const { pool: appPool } = await import('../src/db.js');
      await pool.query("UPDATE student_profiles SET semester = 8 WHERE user_id = (SELECT user_id FROM student_profiles ORDER BY enrollment_no LIMIT 1)");
      const grad = (await pool.query('SELECT user_id FROM student_profiles WHERE semester=8')).rows[0].user_id;
      const past = (await api('POST', '/api/accountant/terms', { token: acc.token, body: { name: 'Odd Semester 2027', startDate: '2020-01-01', autoStart: true, promoteStudents: true, maxSemester: 8 } })).body.id;
      const later = (await api('POST', '/api/accountant/terms', { token: acc.token, body: { name: 'Far Future', startDate: '2099-01-01', autoStart: true, promoteStudents: true } })).body.id;
      const manual = (await api('POST', '/api/accountant/terms', { token: acc.token, body: { name: 'Manual Only', startDate: '2020-01-01', autoStart: false, promoteStudents: false } })).body.id;
      const started = await runDueTerms(appPool);
      assert.deepEqual(started.map((s) => s.id), [past]);
      const st = async (id) => (await pool.query('SELECT status FROM academic_terms WHERE id=$1', [id])).rows[0].status;
      assert.equal(await st(later), 'scheduled'); assert.equal(await st(manual), 'scheduled');
      assert.equal((await pool.query('SELECT semester FROM student_profiles WHERE user_id=$1', [grad])).rows[0].semester, 8);
      assert.equal((await pool.query('SELECT count(*)::int n FROM fee_invoices i JOIN fee_structures f ON f.id=i.structure_id WHERE i.student_id=$1 AND f.term_id=$2', [grad, past])).rows[0].n, 0);
      assert.equal((await runDueTerms(appPool)).length, 0); // nothing left to do
    });
    test('started terms cannot be deleted; scheduled ones can', async () => {
      const list = (await api('GET', '/api/accountant/terms', { token: acc.token })).body;
      const started = list.find((t) => t.status === 'started'); const sched = list.find((t) => t.name === 'Far Future');
      assert.equal((await api('DELETE', `/api/accountant/terms/${started.id}`, { token: acc.token })).status, 404);
      assert.equal((await api('DELETE', `/api/accountant/terms/${sched.id}`, { token: admin.token })).status, 200);
    });
  });
});
