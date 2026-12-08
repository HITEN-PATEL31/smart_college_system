import { Router } from 'express';
import { z } from 'zod';
import { pool, query, withTransaction, audit } from '../db.js';
import { asyncHandler, badRequest, notFound, likeEscape, today } from '../utils.js';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { userLimiter } from '../middleware/limits.js';
import { idempotent } from '../middleware/idempotency.js';
import { validate, idParam, uuidParam, strictObj, dateStr, pageQuery } from '../middleware/validate.js';
import { requireModule } from '../services/themeService.js';
import { assertPayable, ledgerSummary } from '../lib/academics.js';
import { previewTerm, startTerm } from '../services/feeService.js';

const r = Router();
r.use(authenticate(), requireRole('accountant', 'admin'), userLimiter);

r.get('/departments', asyncHandler(async (_req, res) => res.json((await query('SELECT id, code, name FROM departments ORDER BY code')).rows)));

/* ---------------------------- Fee structures ----------------------------- */
r.get('/structures', requireModule('accountant', 'structures'), asyncHandler(async (_req, res) => {
  const { rows } = await query(
    `SELECT f.id, f.name, f.semester, f.amount, f.due_date, d.code AS dept_code, f.dept_id,
            (SELECT count(*) FROM fee_invoices i WHERE i.structure_id=f.id) AS invoices,
            (SELECT COALESCE(sum(paid_amount),0) FROM fee_invoices i WHERE i.structure_id=f.id) AS collected
       FROM fee_structures f JOIN departments d ON d.id=f.dept_id ORDER BY d.code, f.semester, f.name`);
  res.json(rows);
}));

r.post(
  '/structures',
  requireModule('accountant', 'structures'),
  validate({ body: strictObj({ name: z.string().trim().min(2).max(80), deptId: z.number().int().positive(), semester: z.number().int().min(1).max(12), amount: z.number().positive().max(10_000_000), dueDate: dateStr }) }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const { rows } = await query('INSERT INTO fee_structures (name,dept_id,semester,amount,due_date,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [b.name, b.deptId, b.semester, b.amount, b.dueDate, req.user.id]);
    res.status(201).json(rows[0]);
  }),
);

// Bills every active student of the cohort once (re-running is safe: ON CONFLICT DO NOTHING)
r.post('/structures/:id/generate', requireModule('accountant', 'structures'), validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `INSERT INTO fee_invoices (student_id, structure_id, amount, due_date)
     SELECT sp.user_id, f.id, f.amount, f.due_date FROM fee_structures f
       JOIN student_profiles sp ON sp.dept_id=f.dept_id AND sp.semester=f.semester JOIN users u ON u.id=sp.user_id AND u.status='active'
      WHERE f.id=$1
     ON CONFLICT (student_id, structure_id) DO NOTHING RETURNING id`, [req.params.id]);
  await audit(req.user.id, 'fee.generate', 'structure', req.params.id, { created: rows.length });
  res.json({ created: rows.length });
}));

/* ---------------------------- Counter collection -------------------------- */
r.get(
  '/students',
  requireModule('accountant', 'collection'),
  validate({ query: z.object({ q: z.string().trim().min(2).max(60) }) }),
  asyncHandler(async (req, res) => {
    const like = `%${likeEscape(req.query.q.toLowerCase())}%`;
    const { rows } = await query(
      `SELECT u.id, u.full_name, sp.enrollment_no, sp.semester, d.code AS dept_code,
              COALESCE((SELECT sum(i.amount - i.paid_amount) FROM fee_invoices i WHERE i.student_id=u.id),0) AS outstanding
         FROM users u JOIN student_profiles sp ON sp.user_id=u.id JOIN departments d ON d.id=sp.dept_id
        WHERE u.role='student' AND (lower(u.full_name) LIKE $1 ESCAPE '\\' OR lower(sp.enrollment_no) LIKE $1 ESCAPE '\\') ORDER BY u.full_name LIMIT 15`, [like]);
    res.json(rows);
  }),
);

r.get('/students/:id/invoices', requireModule('accountant', 'collection'), validate({ params: uuidParam }), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT i.id, f.name, i.amount, i.paid_amount, i.due_date FROM fee_invoices i JOIN fee_structures f ON f.id=i.structure_id WHERE i.student_id=$1 ORDER BY i.due_date`, [req.params.id]);
  res.json({ summary: ledgerSummary(rows, today()), invoices: rows });
}));

r.post(
  '/collect',
  requireModule('accountant', 'collection'),
  idempotent('accountant.collect'),
  validate({ body: strictObj({ invoiceId: z.number().int().positive(), amount: z.number().positive().max(10_000_000), mode: z.enum(['cash', 'card', 'upi', 'cheque']), reference: z.string().trim().max(80).optional() }) }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const out = await withTransaction(async (c) => {
      const { rows } = await c.query('SELECT id, amount, paid_amount FROM fee_invoices WHERE id=$1 FOR UPDATE', [b.invoiceId]);
      if (!rows[0]) throw notFound('Invoice not found');
      try { assertPayable(rows[0], b.amount); } catch (e) { throw badRequest(e.message); }
      const { rows: p } = await c.query(
        `INSERT INTO payments (invoice_id, amount, mode, reference, collected_by, verified, verified_by, verified_at)
         VALUES ($1,$2,$3,$4,$5,true,$5,now()) RETURNING id, receipt_no, amount, created_at`, [b.invoiceId, b.amount, b.mode, b.reference ?? null, req.user.id]);
      await c.query('UPDATE fee_invoices SET paid_amount = paid_amount + $2 WHERE id=$1', [b.invoiceId, b.amount]);
      return p[0];
    });
    await audit(req.user.id, 'fee.collect', 'invoice', b.invoiceId, { amount: b.amount, receipt: out.receipt_no });
    res.status(201).json({ receiptNo: out.receipt_no, amount: out.amount, at: out.created_at });
  }),
);

/* ------------------------------ Defaulters -------------------------------- */
r.get(
  '/defaulters',
  requireModule('accountant', 'defaulters'),
  validate({ query: z.object({ deptId: z.coerce.number().int().positive().optional(), semester: z.coerce.number().int().min(1).max(12).optional(), overdueOnly: z.enum(['0', '1']).default('1'), ...pageQuery }) }),
  asyncHandler(async (req, res) => {
    const { deptId, semester, overdueOnly, page, pageSize } = req.query;
    const { rows } = await query(
      `SELECT u.id, u.full_name, u.phone, sp.enrollment_no, sp.semester, d.code AS dept_code,
              sum(i.amount - i.paid_amount) AS due, min(i.due_date) FILTER (WHERE i.amount > i.paid_amount) AS oldest_due,
              count(*) OVER () AS total_rows
         FROM fee_invoices i JOIN users u ON u.id=i.student_id JOIN student_profiles sp ON sp.user_id=u.id JOIN departments d ON d.id=sp.dept_id
        WHERE i.amount > i.paid_amount AND ($3::boolean = false OR i.due_date < current_date)
          AND ($1::int IS NULL OR sp.dept_id=$1) AND ($2::int IS NULL OR sp.semester=$2)
        GROUP BY u.id, sp.user_id, d.code ORDER BY due DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      [deptId ?? null, semester ?? null, overdueOnly === '1']);
    const { rows: tot } = await query(
      `SELECT count(DISTINCT i.student_id) AS students, COALESCE(sum(i.amount - i.paid_amount),0) AS due
         FROM fee_invoices i JOIN student_profiles sp ON sp.user_id=i.student_id
        WHERE i.amount > i.paid_amount AND ($3::boolean = false OR i.due_date < current_date) AND ($1::int IS NULL OR sp.dept_id=$1) AND ($2::int IS NULL OR sp.semester=$2)`,
      [deptId ?? null, semester ?? null, overdueOnly === '1']);
    res.json({ totals: tot[0], items: rows.map(({ total_rows, ...x }) => x), page, pageSize });
  }),
);

/* ------------------------------- Receipts --------------------------------- */
r.get(
  '/receipts',
  requireModule('accountant', 'receipts'),
  validate({ query: z.object({ q: z.string().trim().max(60).optional(), unverified: z.enum(['0', '1']).default('0'), ...pageQuery }) }),
  asyncHandler(async (req, res) => {
    const { q, unverified, page, pageSize } = req.query;
    const like = q ? `%${likeEscape(q.toLowerCase())}%` : null;
    const { rows } = await query(
      `SELECT p.id, p.receipt_no, p.amount, p.mode, p.reference, p.verified, p.created_at, u.full_name, sp.enrollment_no, f.name AS fee_name
         FROM payments p JOIN fee_invoices i ON i.id=p.invoice_id JOIN fee_structures f ON f.id=i.structure_id
         JOIN users u ON u.id=i.student_id JOIN student_profiles sp ON sp.user_id=u.id
        WHERE ($1::text IS NULL OR lower(p.receipt_no) LIKE $1 ESCAPE '\\' OR lower(u.full_name) LIKE $1 ESCAPE '\\' OR lower(sp.enrollment_no) LIKE $1 ESCAPE '\\')
          AND ($2::boolean = false OR p.verified = false)
        ORDER BY p.created_at DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, [like, unverified === '1']);
    res.json({ items: rows, page, pageSize });
  }),
);

r.post('/receipts/:id/verify', requireModule('accountant', 'receipts'), validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rowCount } = await query('UPDATE payments SET verified=true, verified_by=$2, verified_at=now() WHERE id=$1 AND verified=false', [req.params.id, req.user.id]);
  if (!rowCount) throw notFound('Receipt not found or already verified');
  await audit(req.user.id, 'receipt.verify', 'payment', req.params.id);
  res.json({ ok: true });
}));

// Authenticity lookup by receipt number
r.get('/receipts/lookup/:receiptNo', requireModule('accountant', 'receipts'), validate({ params: z.object({ receiptNo: z.string().trim().regex(/^RCP-\d{6}-\d+$/) }) }), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT p.receipt_no, p.amount, p.mode, p.verified, p.created_at, u.full_name, sp.enrollment_no, f.name AS fee_name
       FROM payments p JOIN fee_invoices i ON i.id=p.invoice_id JOIN fee_structures f ON f.id=i.structure_id JOIN users u ON u.id=i.student_id JOIN student_profiles sp ON sp.user_id=u.id
      WHERE p.receipt_no=$1`, [req.params.receiptNo]);
  if (!rows[0]) throw notFound('No receipt with that number');
  res.json(rows[0]);
}));

/* ------------------------ Fee templates & semester start ------------------------ */
const tpl = strictObj({
  name: z.string().trim().min(2).max(80),
  deptId: z.number().int().positive().nullable(),
  semester: z.number().int().min(1).max(12).nullable(),
  amount: z.number().positive().max(10_000_000),
  dueDays: z.number().int().min(0).max(365),
  active: z.boolean().default(true),
});
r.get('/templates', requireModule('accountant', 'structures'), asyncHandler(async (_req, res) => {
  const { rows } = await query(`SELECT t.id, t.name, t.dept_id, d.code AS dept_code, t.semester, t.amount, t.due_days, t.active FROM fee_templates t LEFT JOIN departments d ON d.id=t.dept_id ORDER BY t.name, d.code NULLS FIRST, t.semester NULLS FIRST`);
  res.json(rows);
}));
r.post('/templates', requireModule('accountant', 'structures'), validate({ body: tpl }), asyncHandler(async (req, res) => {
  const b = req.body;
  const { rows } = await query('INSERT INTO fee_templates (name, dept_id, semester, amount, due_days, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [b.name, b.deptId, b.semester, b.amount, b.dueDays, b.active, req.user.id]);
  res.status(201).json(rows[0]);
}));
r.put('/templates/:id', requireModule('accountant', 'structures'), validate({ params: idParam, body: tpl }), asyncHandler(async (req, res) => {
  const b = req.body;
  const { rowCount } = await query('UPDATE fee_templates SET name=$2, dept_id=$3, semester=$4, amount=$5, due_days=$6, active=$7 WHERE id=$1', [req.params.id, b.name, b.deptId, b.semester, b.amount, b.dueDays, b.active]);
  if (!rowCount) throw notFound();
  res.json({ ok: true });
}));
r.delete('/templates/:id', requireModule('accountant', 'structures'), validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM fee_templates WHERE id=$1', [req.params.id]);
  if (!rowCount) throw notFound();
  res.json({ ok: true });
}));

r.get('/terms', requireModule('accountant', 'structures'), asyncHandler(async (_req, res) => {
  const { rows } = await query('SELECT id, name, start_date, auto_start, promote_students, max_semester, status, started_at, summary FROM academic_terms ORDER BY start_date DESC');
  res.json(rows);
}));
r.post('/terms', requireModule('accountant', 'structures'), validate({ body: strictObj({
  name: z.string().trim().min(3).max(60), startDate: dateStr, autoStart: z.boolean(), promoteStudents: z.boolean(), maxSemester: z.number().int().min(1).max(12).default(8),
}) }), asyncHandler(async (req, res) => {
  const b = req.body;
  const { rows } = await query('INSERT INTO academic_terms (name, start_date, auto_start, promote_students, max_semester) VALUES ($1,$2,$3,$4,$5) RETURNING id', [b.name, b.startDate, b.autoStart, b.promoteStudents, b.maxSemester]);
  await audit(req.user.id, 'term.create', 'term', rows[0].id, b);
  res.status(201).json(rows[0]);
}));
r.delete('/terms/:id', requireModule('accountant', 'structures'), validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rowCount } = await query("DELETE FROM academic_terms WHERE id=$1 AND status='scheduled'", [req.params.id]);
  if (!rowCount) throw notFound('Term not found or already started');
  res.json({ ok: true });
}));
r.get('/terms/:id/preview', requireModule('accountant', 'structures'), validate({ params: idParam }), asyncHandler(async (req, res) => res.json(await previewTerm(pool, req.params.id))));
// Promotion is irreversible, so starting a term by hand needs the explicit confirm flag.
r.post('/terms/:id/start', requireModule('accountant', 'structures'), validate({ params: idParam, body: strictObj({ confirm: z.literal(true) }) }), asyncHandler(async (req, res) => {
  const out = await withTransaction((c) => startTerm(c, req.params.id, req.user.id));
  res.json(out);
}));

// Online payments that reached the gateway but could not be applied (invoice already settled) — to be refunded
r.get('/orders/problems', requireModule('accountant', 'receipts'), asyncHandler(async (_req, res) => {
  const { rows } = await query(
    `SELECT o.id, o.amount, o.provider, o.provider_payment_id, o.status, o.failure_reason, o.paid_at, u.full_name, sp.enrollment_no
       FROM payment_orders o JOIN users u ON u.id=o.student_id JOIN student_profiles sp ON sp.user_id=u.id WHERE o.status='needs_refund' ORDER BY o.paid_at DESC LIMIT 100`);
  res.json(rows);
}));

export default r;
