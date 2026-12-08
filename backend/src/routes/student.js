import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction, audit } from '../db.js';
import { asyncHandler, HttpError, badRequest, notFound, today } from '../utils.js';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { userLimiter, uploadImage } from '../middleware/limits.js';
import { idempotent } from '../middleware/idempotency.js';
import { validate, idParam, strictObj } from '../middleware/validate.js';
import { requireModule, saveImage } from '../services/themeService.js';
import { loadResults, transcript } from '../services/resultsService.js';
import { studentElectives, chooseElectives } from '../services/semesterService.js';
import { detailsSchema, draftSchema, getDetails, saveDetails, saveDraft, setParentPhoto } from '../services/studentDetailsService.js';
import { config } from '../config.js';
import { createGatewayOrder, publicConfig, settleOrder, failOrder, verifyCheckoutSignature } from '../services/paymentService.js';
import { attendanceProjection, percent, gradeFromPercent, computeGpa, ledgerSummary, assertPayable } from '../lib/academics.js';

const r = Router();
// Every query below is scoped to req.user.id — students can never address another student's rows.
r.use(authenticate(), requireRole('student'), userLimiter);

r.get('/profile', requireModule('student', 'profile'), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.full_name, u.email, u.phone, u.photo_url, u.login_id, u.created_at,
            sp.enrollment_no, sp.semester, sp.batch_year, sp.dob, sp.guardian_name, sp.guardian_phone, sp.address, sp.blood_group,
            d.code AS dept_code, d.name AS dept_name, dv.name AS division_name, mu.full_name AS class_teacher, c.name AS class_teacher_cabin
       FROM users u JOIN student_profiles sp ON sp.user_id=u.id JOIN departments d ON d.id=sp.dept_id
       LEFT JOIN divisions dv ON dv.id=sp.division_id LEFT JOIN users mu ON mu.id=dv.mentor_id
       LEFT JOIN professor_profiles mp ON mp.user_id=dv.mentor_id LEFT JOIN cabins c ON c.id=mp.cabin_id WHERE u.id=$1`, [req.user.id]);
  res.json(rows[0]);
}));

r.patch(
  '/profile',
  requireModule('student', 'profile'),
  validate({ body: strictObj({
    phone: z.string().regex(/^\+?\d{7,15}$/).optional(),
    address: z.string().trim().max(300).optional(),
    guardianName: z.string().trim().max(120).optional(),
    guardianPhone: z.string().regex(/^\+?\d{7,15}$/).optional(),
  }) }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    await withTransaction(async (c) => {
      await c.query('UPDATE users SET phone=COALESCE($2,phone), updated_at=now() WHERE id=$1', [req.user.id, b.phone ?? null]);
      await c.query('UPDATE student_profiles SET address=COALESCE($2,address), guardian_name=COALESCE($3,guardian_name), guardian_phone=COALESCE($4,guardian_phone) WHERE user_id=$1',
        [req.user.id, b.address ?? null, b.guardianName ?? null, b.guardianPhone ?? null]);
    });
    res.json({ ok: true });
  }),
);

r.post('/profile/photo', requireModule('student', 'profile'), uploadImage, asyncHandler(async (req, res) => {
  if (!req.file) throw badRequest('No file uploaded');
  const url = await saveImage(req.file.buffer, 'photos');
  await query('UPDATE users SET photo_url=$2, updated_at=now() WHERE id=$1', [req.user.id, url]);
  res.json({ photoUrl: url });
}));

/* ------------------- Personal & parent details (asked once, on first login) ------------------- */
r.get('/details', asyncHandler(async (req, res) => res.json(await getDetails({ query }, req.user.id))));
r.put('/details', validate({ body: detailsSchema }), asyncHandler(async (req, res) => {
  const out = await withTransaction((c) => saveDetails(c, req.user.id, req.body));
  await audit(req.user.id, 'student.details.save', 'users', req.user.id, { fields: Object.keys(req.body).filter((k) => k !== 'aadhaar') });
  res.json(out);
}));
r.put('/details/draft', validate({ body: draftSchema }), asyncHandler(async (req, res) => { await saveDraft({ query }, req.user.id, req.body); res.json({ ok: true }); }));
r.post('/details/photo/:who', validate({ params: z.object({ who: z.enum(['father', 'mother', 'guardian']) }) }), uploadImage, asyncHandler(async (req, res) => {
  if (!req.file) throw badRequest('No file uploaded');
  const url = await saveImage(req.file.buffer, 'photos');
  await setParentPhoto({ query }, req.user.id, req.params.who, url);
  res.json({ photoUrl: url });
}));

/* ------------------------ Attendance + calculator ------------------------ */
r.get(
  '/attendance',
  requireModule('student', 'attendance'),
  validate({ query: z.object({ target: z.coerce.number().min(1).max(100).default(75) }) }),
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT s.id AS subject_id, s.code, s.name,
              count(r.*) FILTER (WHERE r.status IN ('P','L')) AS attended,
              count(r.*) FILTER (WHERE r.status = 'P') AS present,
              count(r.*) FILTER (WHERE r.status = 'L') AS leave,
              count(r.*) AS total
         FROM student_profiles sp JOIN subjects s ON s.dept_id=sp.dept_id AND s.semester=sp.semester
         LEFT JOIN attendance_sessions a ON a.subject_id=s.id
         LEFT JOIN attendance_records r ON r.session_id=a.id AND r.student_id=sp.user_id
        WHERE sp.user_id=$1 GROUP BY s.id ORDER BY s.code`, [req.user.id]);
    const subjects = rows.map((x) => ({
      ...x,
      projection: attendanceProjection(x.attended, x.total, req.query.target),
      pct: percent(x.attended, x.total),
    })).map((x) => ({ ...x, projection: { ...x.projection, mustAttend: Number.isFinite(x.projection.mustAttend) ? x.projection.mustAttend : null } }));
    const attended = rows.reduce((a, x) => a + x.attended, 0);
    const total = rows.reduce((a, x) => a + x.total, 0);
    res.json({ target: req.query.target, overall: percent(attended, total), subjects });
  }),
);

r.get('/attendance/:subjectId/log', requireModule('student', 'attendance'), validate({ params: z.object({ subjectId: z.coerce.number().int().positive() }) }), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT a.session_date AS date, a.slot, r.status FROM attendance_records r JOIN attendance_sessions a ON a.id=r.session_id
      WHERE r.student_id=$1 AND a.subject_id=$2 ORDER BY a.session_date DESC, a.slot LIMIT 120`, [req.user.id, req.params.subjectId]);
  res.json(rows);
}));

/* ------------------------------- Marksheet ------------------------------- */
r.get('/marks', requireModule('student', 'marks'), asyncHandler(async (req, res) => res.json(await loadResults({ query }, req.user.id, { viewer: 'student' }))));

r.get('/transcript', requireModule('student', 'marks'), asyncHandler(async (req, res) => res.json(await transcript({ query }, req.user.id))));

/* ------------------------------ Elective choices ------------------------------ */
r.get('/electives', asyncHandler(async (req, res) => res.json(await studentElectives({ query }, req.user.id))));
r.post('/electives', validate({ body: strictObj({ groupId: z.number().int().positive(), subjectIds: z.array(z.number().int().positive()).min(1).max(6) }) }), asyncHandler(async (req, res) => {
  const out = await withTransaction((c) => chooseElectives(c, req.user.id, req.body));
  await audit(req.user.id, 'elective.choose', 'elective_groups', req.body.groupId, req.body);
  res.json(out);
}));

/* --------------------------- Seat & cabin finder -------------------------- */
r.get('/seats', requireModule('student', 'seatCabin'), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT e.id AS exam_id, e.name AS exam_name, e.exam_date, to_char(e.start_time,'HH24:MI') AS start_time, s.code, s.name AS subject_name,
            h.name AS hall_name, h.rows_count AS rows, h.cols_count AS cols, a.seat_row AS row, a.seat_col AS col
       FROM seat_allocations a JOIN exams e ON e.id=a.exam_id JOIN subjects s ON s.id=e.subject_id JOIN exam_halls h ON h.id=a.hall_id
      WHERE a.student_id=$1 AND e.exam_date >= current_date - 1 ORDER BY e.exam_date, e.start_time`, [req.user.id]);
  res.json(rows);
}));

r.get('/cabins', requireModule('student', 'seatCabin'), asyncHandler(async (req, res) => {
  // each subject's professor FOR THE STUDENT'S OWN DIVISION (falls back to the subject's default teacher)
  const { rows } = await query(
    `SELECT u.id, u.full_name, pp.designation, s.code AS subject_code, s.name AS subject_name, c.name AS cabin, c.building, c.floor,
            COALESCE((SELECT json_agg(json_build_object('weekday',h.weekday,'start',to_char(h.start_time,'HH24:MI'),'end',to_char(h.end_time,'HH24:MI')) ORDER BY h.weekday,h.start_time)
                        FROM cabin_hours h WHERE h.professor_id=u.id),'[]') AS hours
       FROM student_profiles sp JOIN subjects s ON s.dept_id=sp.dept_id AND s.semester=sp.semester
       JOIN users u ON u.id = COALESCE((SELECT a.professor_id FROM subject_division_professors a WHERE a.subject_id=s.id AND a.division_id=sp.division_id), s.professor_id)
       JOIN professor_profiles pp ON pp.user_id=u.id LEFT JOIN cabins c ON c.id=pp.cabin_id
      WHERE sp.user_id=$1 ORDER BY u.full_name, s.code`, [req.user.id]);
  res.json(rows);
}));

/* ---------------------------------- Fees --------------------------------- */
async function feeOverview(studentId) {
  const { rows } = await query(
    `SELECT i.id, f.name, i.amount, i.paid_amount, i.due_date,
            COALESCE((SELECT json_agg(json_build_object('id',p.id,'receiptNo',p.receipt_no,'amount',p.amount,'mode',p.mode,'verified',p.verified,'at',p.created_at) ORDER BY p.created_at DESC)
                        FROM payments p WHERE p.invoice_id=i.id),'[]') AS payments
       FROM fee_invoices i JOIN fee_structures f ON f.id=i.structure_id WHERE i.student_id=$1 ORDER BY i.due_date, i.id`, [studentId]);
  return { summary: ledgerSummary(rows, today()), invoices: rows.map((x) => ({ ...x, outstanding: Math.round((x.amount - x.paid_amount) * 100) / 100, overdue: x.amount > x.paid_amount && x.due_date < today() })) };
}
r.get('/fees', requireModule('student', 'fees'), asyncHandler(async (req, res) => res.json(await feeOverview(req.user.id))));

/* ------------------------------ Online payment -------------------------------
 * 1) POST /fees/:id/orders      creates a gateway order (amount validated against the outstanding balance)
 * 2) the student pays at the gateway (Razorpay checkout, or the built-in test gateway in development)
 * 3) POST /payments/verify      signature is verified server-side, THEN the invoice is credited
 *    (the gateway webhook at /api/payments/webhook/razorpay does the same, so a closed tab never loses a payment)
 * There is no endpoint that lets the client declare an invoice paid.
 */
r.get('/payments/config', requireModule('student', 'fees'), (_req, res) => res.json(publicConfig()));

r.post(
  '/fees/:id/orders',
  requireModule('student', 'fees'),
  idempotent('student.fees.order'),
  validate({ params: idParam, body: strictObj({ amount: z.number().positive().max(10_000_000) }) }),
  asyncHandler(async (req, res) => {
    const { rows } = await query('SELECT id, amount, paid_amount FROM fee_invoices WHERE id=$1 AND student_id=$2', [req.params.id, req.user.id]);
    if (!rows[0]) throw notFound('Invoice not found'); // same answer for other students' invoices → no enumeration
    try { assertPayable(rows[0], req.body.amount); } catch (e) { throw badRequest(e.message); }
    const gw = await createGatewayOrder({ amount: req.body.amount, receipt: `inv${rows[0].id}`, notes: { invoiceId: String(rows[0].id) } });
    const { rows: o } = await query(
      `INSERT INTO payment_orders (invoice_id, student_id, amount, provider, provider_order_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [rows[0].id, req.user.id, req.body.amount, config.payments.provider, gw.providerOrderId]);
    res.status(201).json({ orderId: o[0].id, providerOrderId: gw.providerOrderId, amount: req.body.amount, currency: 'INR', ...publicConfig() });
  }),
);

const settleResponse = (r) => {
  if (r.outcome === 'needs_refund') throw new HttpError(409, 'This invoice was already settled while you were paying. Your payment will be refunded — contact the accounts office.', { code: 'NEEDS_REFUND' });
  if (r.outcome === 'failed') throw new HttpError(409, `Payment could not be applied (${r.reason})`, { code: 'PAYMENT_FAILED' });
  return { receiptNo: r.receiptNo, amount: r.amount };
};
const ownOrder = async (id, studentId) => {
  const { rows } = await query('SELECT * FROM payment_orders WHERE id=$1 AND student_id=$2', [id, studentId]);
  if (!rows[0]) throw notFound('Order not found');
  return rows[0];
};

r.post(
  '/payments/verify',
  requireModule('student', 'fees'),
  validate({ body: strictObj({ orderId: z.number().int().positive(), paymentId: z.string().min(5).max(80), signature: z.string().min(10).max(200) }) }),
  asyncHandler(async (req, res) => {
    const o = await ownOrder(req.body.orderId, req.user.id);
    if (o.provider !== 'razorpay') throw badRequest('Not a gateway order');
    if (!verifyCheckoutSignature({ orderId: o.provider_order_id, paymentId: req.body.paymentId, signature: req.body.signature, secret: config.payments.razorpay.keySecret })) {
      await audit(req.user.id, 'payment.bad_signature', 'order', o.id);
      throw new HttpError(400, 'Payment signature could not be verified', { code: 'BAD_SIGNATURE' });
    }
    const out = await withTransaction((c) => settleOrder(c, { provider: 'razorpay', providerOrderId: o.provider_order_id, providerPaymentId: req.body.paymentId }));
    await audit(req.user.id, 'fee.pay', 'invoice', o.invoice_id, { order: o.id, outcome: out.outcome });
    res.status(201).json(settleResponse(out));
  }),
);

// Built-in TEST gateway: lets you complete / fail an order without a real provider. Never available in production.
r.post(
  '/payments/mock/:id/complete',
  requireModule('student', 'fees'),
  validate({ params: idParam, body: strictObj({ outcome: z.enum(['success', 'failure']) }) }),
  asyncHandler(async (req, res) => {
    if (!publicConfig().mockAvailable) throw new HttpError(403, 'The test gateway is disabled', { code: 'MOCK_DISABLED' });
    const o = await ownOrder(req.params.id, req.user.id);
    if (o.provider !== 'mock') throw badRequest('Not a test order');
    if (req.body.outcome === 'failure') {
      await withTransaction((c) => failOrder(c, { provider: 'mock', providerOrderId: o.provider_order_id, reason: 'cancelled by user' }));
      throw new HttpError(402, 'Payment cancelled', { code: 'PAYMENT_CANCELLED' });
    }
    const out = await withTransaction((c) => settleOrder(c, { provider: 'mock', providerOrderId: o.provider_order_id, providerPaymentId: `mockpay_${o.id}` }));
    await audit(req.user.id, 'fee.pay', 'invoice', o.invoice_id, { order: o.id, outcome: out.outcome, mock: true });
    res.status(201).json(settleResponse(out));
  }),
);

/* The admin's latest promotion decision about this student, until they dismiss it */
r.get('/promotion', asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT id, action, from_semester, to_semester, created_at, seen_at FROM promotions WHERE student_id=$1 ORDER BY id DESC LIMIT 1', [req.user.id]);
  res.json(rows[0] && !rows[0].seen_at ? rows[0] : null);
}));
r.post('/promotion/:id/seen', validate({ params: idParam }), asyncHandler(async (req, res) => {
  await query('UPDATE promotions SET seen_at=now() WHERE id=$1 AND student_id=$2', [req.params.id, req.user.id]);
  res.json({ ok: true });
}));

export default r;
