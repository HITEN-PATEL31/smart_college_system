import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction, audit } from '../db.js';
import { asyncHandler, HttpError, badRequest } from '../utils.js';
import { authenticate } from '../middleware/auth.js';
import { requireRole, assertExamAccess } from '../middleware/rbac.js';
import { userLimiter, uploadExcel, limiter } from '../middleware/limits.js';
import { validate } from '../middleware/validate.js';
import { buildTemplate, parseWorkbook } from '../services/excelService.js';
import { createUser, prepareCredentials } from '../services/onboardingService.js';
import { requireModule } from '../services/themeService.js';

const r = Router();
r.use(authenticate(), userLimiter);

const kindParam = z.object({ kind: z.enum(['students', 'professors', 'marks']) });
const importLimiter = limiter({ windowMs: 60_000, limit: 10, keyGenerator: (req) => req.user.id, message: { error: 'Too many imports, wait a minute.' } });

// Everyone allowed to import a kind may also download its template
const roleGuard = (req, _res, next) => {
  const { kind } = req.params;
  const ok = kind === 'marks' ? ['admin', 'professor'] : ['admin'];
  if (!ok.includes(req.user.role)) return next(new HttpError(403, 'You do not have access to this resource', { code: 'ROLE_FORBIDDEN' }));
  next();
};

r.get(
  '/template/:kind',
  validate({ params: kindParam }),
  roleGuard,
  asyncHandler(async (req, res) => {
    const buf = buildTemplate(req.params.kind);
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${req.params.kind}_template.xlsx"`,
      'Cache-Control': 'no-store',
    });
    res.send(buf);
  }),
);

/**
 * POST /api/excel/import/:kind  (multipart, field "file")
 * All-or-nothing: if ANY row is invalid, nothing is written and every error is returned.
 *   ?dryRun=1  validates only.
 *   marks:  ?examId=<id> required.
 */
r.post(
  '/import/:kind',
  importLimiter,
  validate({ params: kindParam, query: z.object({ examId: z.coerce.number().int().positive().optional(), dryRun: z.enum(['0', '1']).default('0') }) }),
  roleGuard,
  (req, res, next) => {
    // module toggle for admin imports
    if (req.params.kind === 'marks') return next();
    return requireModule('admin', 'excel')(req, res, next);
  },
  uploadExcel,
  asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('No file uploaded (field name must be "file")');
    const kind = req.params.kind;
    const dryRun = req.query.dryRun === '1';
    const { rows, errors } = parseWorkbook(req.file.buffer, kind);

    /* ------------------------------ marks ------------------------------ */
    if (kind === 'marks') {
      if (!req.query.examId) throw badRequest('examId query parameter is required');
      const exam = await assertExamAccess(req.user, req.query.examId);
      const { rows: stu } = await query(
        `SELECT lower(sp.enrollment_no) AS e, sp.user_id FROM student_profiles sp JOIN users u ON u.id=sp.user_id
          WHERE sp.dept_id=$1 AND sp.semester=$2 AND u.status='active' AND ($3::int[] IS NULL OR sp.division_id = ANY($3::int[]))`, [exam.dept_id, exam.semester, exam.scopeIds]);
      const map = new Map(stu.map((s) => [s.e, s.user_id]));
      const good = [];
      for (const row of rows) {
        const id = map.get(row.enrollment_no.toLowerCase());
        if (!id) errors.push({ row: row.row, field: 'enrollment_no', message: `${row.enrollment_no} is not an active student in your division(s) of this subject` });
        else if (row.marks > exam.max_marks) errors.push({ row: row.row, field: 'marks', message: `Exceeds maximum ${exam.max_marks}` });
        else good.push({ id, marks: row.marks });
      }
      if (errors.length) return res.status(422).json({ error: 'Import rejected — fix the listed rows', errors });
      if (dryRun) return res.json({ dryRun: true, valid: good.length });
      await withTransaction((c) =>
        c.query(
          `INSERT INTO marks (exam_id, student_id, marks, entered_by)
           SELECT $1, s, m, $4 FROM unnest($2::uuid[], $3::numeric[]) AS t(s, m)
           ON CONFLICT (exam_id, student_id) DO UPDATE SET marks = EXCLUDED.marks, entered_by = EXCLUDED.entered_by, updated_at = now()`,
          [exam.id, good.map((g) => g.id), good.map((g) => g.marks), req.user.id],
        ),
      );
      await audit(req.user.id, 'marks.import', 'exam', exam.id, { rows: good.length });
      return res.json({ imported: good.length });
    }

    /* ------------------- students / professors onboarding ------------------- */
    const { rows: depts } = await query('SELECT id, code FROM departments');
    const deptMap = new Map(depts.map((d) => [d.code, d.id]));
    for (const row of rows) if (!deptMap.has(row.department_code)) errors.push({ row: row.row, field: 'department_code', message: `Unknown department ${row.department_code}` });
    const emails = rows.map((r2) => r2.email?.toLowerCase()).filter(Boolean);
    if (emails.length) {
      const { rows: dup } = await query('SELECT lower(email) AS email FROM users WHERE lower(email) = ANY($1::text[])', [emails]);
      const taken = new Set(dup.map((d) => d.email));
      for (const row of rows) if (row.email && taken.has(row.email.toLowerCase())) errors.push({ row: row.row, field: 'email', message: `${row.email} already exists` });
    }
    if (errors.length) return res.status(422).json({ error: 'Import rejected — fix the listed rows', errors });
    if (dryRun) return res.json({ dryRun: true, valid: rows.length });

    const creds = [];
    for (let i = 0; i < rows.length; i++) creds.push(await prepareCredentials());
    const created = await withTransaction(async (c) => {
      const out = [];
      for (const [i, row] of rows.entries()) {
        const base = { role: kind === 'students' ? 'student' : 'professor', fullName: row.full_name, email: row.email, phone: row.phone, deptId: deptMap.get(row.department_code), createdBy: req.user.id, credentials: creds[i] };
        const u = await createUser(c, kind === 'students'
          ? { ...base, semester: row.semester, batchYear: row.batch_year, dob: row.dob, guardianName: row.guardian_name, guardianPhone: row.guardian_phone, address: row.address }
          : { ...base, designation: row.designation, joiningDate: row.joining_date });
        out.push({ row: row.row, fullName: u.fullName, loginId: u.loginId, tempPassword: u.tempPassword });
      }
      return out;
    });
    await audit(req.user.id, `import.${kind}`, 'user', null, { rows: created.length });
    // Credentials are returned ONCE here; accounts stay 'pending' until verified.
    res.status(201).json({ imported: created.length, credentials: created });
  }),
);

export default r;
