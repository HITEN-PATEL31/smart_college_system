import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction, audit } from '../db.js';
import { asyncHandler, HttpError, badRequest, notFound, conflict, likeEscape } from '../utils.js';
import { authenticate, invalidateAuthCache } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { userLimiter, uploadImage } from '../middleware/limits.js';
import { validate, idParam, uuidParam, strictObj, dateStr, timeStr, pageQuery } from '../middleware/validate.js';
import { createUser, verifyUsers, resetTempPassword } from '../services/onboardingService.js';
import { getSettings, updateSettings, requireModule, saveImage, getGrading } from '../services/themeService.js';
import { allocateSeats } from '../lib/academics.js';

const r = Router();
r.use(authenticate(), requireRole('admin'), userLimiter);

const phone = z.string().regex(/^\+?\d{7,15}$/, 'Invalid phone').optional();
const optText = (n = 200) => z.string().trim().max(n).optional();

/* ============================== Settings ================================= */
r.get('/settings', asyncHandler(async (_req, res) => res.json(await getSettings())));
r.put('/settings', asyncHandler(async (req, res) => res.json(await updateSettings(req.body, req.user.id))));

const ASSET_KEYS = { logo: ['branding', 'logoUrl', false], favicon: ['branding', 'faviconUrl', true], banner: ['login', 'bannerUrl', false] };
r.post(
  '/settings/asset/:kind',
  validate({ params: z.object({ kind: z.enum(['logo', 'favicon', 'banner']) }) }),
  uploadImage,
  asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('No file uploaded');
    const [group, field, allowIco] = ASSET_KEYS[req.params.kind];
    const url = await saveImage(req.file.buffer, 'branding', { allowIco });
    const settings = await updateSettings({ [group]: { [field]: url } }, req.user.id);
    res.json({ url, settings });
  }),
);

/* ============================== Analytics ================================ */
r.get(
  '/analytics',
  requireModule('admin', 'analytics'),
  asyncHandler(async (_req, res) => {
    const [counts, byDept, trend, fees, recent, pending] = await Promise.all([
      query(`SELECT count(*) FILTER (WHERE role='student' AND status='active') AS students,
                    count(*) FILTER (WHERE role='professor' AND status='active') AS professors,
                    count(*) FILTER (WHERE status='pending') AS pending,
                    (SELECT count(*) FROM subjects) AS subjects
               FROM users`),
      query(`SELECT d.code, d.name, count(sp.user_id) AS students
               FROM departments d LEFT JOIN student_profiles sp ON sp.dept_id = d.id
              GROUP BY d.id ORDER BY d.code`),
      query(`SELECT s.session_date AS date,
                    round(100.0 * count(*) FILTER (WHERE r.status='P') / NULLIF(count(*),0), 1) AS pct
               FROM attendance_sessions s JOIN attendance_records r ON r.session_id = s.id
              WHERE s.session_date >= current_date - 14
              GROUP BY s.session_date ORDER BY s.session_date`),
      query(`SELECT COALESCE(sum(amount),0) AS billed, COALESCE(sum(paid_amount),0) AS collected FROM fee_invoices`),
      query(`SELECT p.receipt_no, p.amount, p.mode, p.created_at, u.full_name
               FROM payments p JOIN fee_invoices i ON i.id = p.invoice_id JOIN users u ON u.id = i.student_id
              ORDER BY p.created_at DESC LIMIT 6`),
      query(`SELECT id, full_name, role, login_id, created_at FROM users WHERE status='pending' ORDER BY created_at DESC LIMIT 6`),
    ]);
    res.json({
      counts: counts.rows[0],
      byDept: byDept.rows,
      attendanceTrend: trend.rows.map((t) => ({ date: t.date, pct: Number(t.pct) })),
      fees: fees.rows[0],
      recentPayments: recent.rows,
      pendingUsers: pending.rows,
    });
  }),
);

/* ============================ Users & onboarding ========================= */
r.get(
  '/users',
  validate({
    query: z.object({
      role: z.enum(['admin', 'professor', 'student', 'accountant', 'lab_assistant']).optional(),
      status: z.enum(['pending', 'active', 'suspended']).optional(),
      q: z.string().trim().max(80).optional(),
      deptId: z.coerce.number().int().positive().optional(),
      ...pageQuery,
    }),
  }),
  asyncHandler(async (req, res) => {
    const { role, status, q, deptId, page, pageSize } = req.query;
    const params = [];
    const where = [];
    const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
    if (role) add('u.role = ?', role);
    if (status) add('u.status = ?', status);
    if (deptId) add('COALESCE(sp.dept_id, pp.dept_id, la.dept_id) = ?', deptId);
    if (q) {
      params.push(`%${likeEscape(q.toLowerCase())}%`);
      const n = params.length;
      where.push(`(lower(u.full_name) LIKE $${n} ESCAPE '\\' OR lower(u.login_id) LIKE $${n} ESCAPE '\\' OR lower(u.email) LIKE $${n} ESCAPE '\\')`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const from = `FROM users u LEFT JOIN student_profiles sp ON sp.user_id=u.id LEFT JOIN professor_profiles pp ON pp.user_id=u.id LEFT JOIN lab_assistant_profiles la ON la.user_id=u.id
                  LEFT JOIN departments d ON d.id = COALESCE(sp.dept_id, pp.dept_id, la.dept_id) ${w}`;
    const [total, items] = await Promise.all([
      query(`SELECT count(*) ${from}`, params),
      query(
        `SELECT u.id, u.role, u.login_id, u.email, u.full_name, u.phone, u.status, u.must_change_password, u.created_at, u.last_login_at,
                d.code AS dept_code, sp.semester, sp.batch_year, COALESCE(pp.designation, la.designation) AS designation
           ${from} ORDER BY u.created_at DESC, u.full_name LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        params,
      ),
    ]);
    res.json({ items: items.rows, total: total.rows[0].count, page, pageSize });
  }),
);

const createUserBody = strictObj({
  role: z.enum(['admin', 'professor', 'student', 'accountant', 'lab_assistant']),
  joiningDate: dateStr.optional(),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(160).optional(),
  phone,
  loginId: z.string().trim().regex(/^[A-Za-z0-9._-]{3,32}$/, '3-32 letters, digits, . _ -').optional(),
  deptId: z.number().int().positive().optional(),
  semester: z.number().int().min(1).max(12).optional(),
  batchYear: z.number().int().min(1990).max(2100).optional(),
  dob: dateStr.optional(),
  guardianName: optText(120),
  guardianPhone: phone,
  address: optText(300),
  bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']).optional(),
  designation: optText(60),
});

r.post(
  '/users',
  validate({ body: createUserBody }),
  asyncHandler(async (req, res) => {
    const out = await withTransaction((c) => createUser(c, { ...req.body, createdBy: req.user.id }));
    await audit(req.user.id, 'user.create', 'user', out.id, { role: out.role });
    // tempPassword is shown exactly once; only its hash is stored.
    res.status(201).json({ id: out.id, loginId: out.loginId, role: out.role, fullName: out.fullName, tempPassword: out.tempPassword, status: 'pending' });
  }),
);

r.post(
  '/users/verify',
  validate({ body: strictObj({ ids: z.array(z.string().uuid()).min(1).max(1000) }) }),
  asyncHandler(async (req, res) => {
    const verified = await withTransaction((c) => verifyUsers(c, req.body.ids, req.user.id));
    verified.forEach(invalidateAuthCache);
    await audit(req.user.id, 'user.verify', 'user', null, { count: verified.length });
    res.json({ verified: verified.length, skipped: req.body.ids.length - verified.length });
  }),
);

r.post(
  '/users/:id/reset-password',
  validate({ params: uuidParam }),
  asyncHandler(async (req, res) => {
    if (req.params.id === req.user.id) throw badRequest('Use Change Password for your own account');
    const temp = await withTransaction((c) => resetTempPassword(c, req.params.id));
    invalidateAuthCache(req.params.id);
    await audit(req.user.id, 'user.reset_password', 'user', req.params.id);
    res.json({ tempPassword: temp });
  }),
);

r.patch(
  '/users/:id/status',
  validate({ params: uuidParam, body: strictObj({ status: z.enum(['active', 'suspended']) }) }),
  asyncHandler(async (req, res) => {
    if (req.params.id === req.user.id) throw badRequest('You cannot change your own status');
    const { rowCount } = await query(
      `UPDATE users SET status=$2, token_version=token_version+1, updated_at=now()
        WHERE id=$1 AND status <> 'pending'`,
      [req.params.id, req.body.status],
    );
    if (!rowCount) throw conflict('User not found or still pending verification');
    invalidateAuthCache(req.params.id);
    await audit(req.user.id, `user.${req.body.status}`, 'user', req.params.id);
    res.json({ ok: true });
  }),
);

r.patch(
  '/users/:id',
  validate({
    params: uuidParam,
    body: strictObj({
      fullName: z.string().trim().min(2).max(120).optional(),
      email: z.string().trim().email().max(160).nullable().optional(),
      phone: phone.nullable(),
      semester: z.number().int().min(1).max(12).optional(),
      deptId: z.number().int().positive().optional(),
      designation: optText(60),
      address: optText(300),
    }),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    await withTransaction(async (c) => {
      const { rows } = await c.query('SELECT role FROM users WHERE id=$1 FOR UPDATE', [req.params.id]);
      if (!rows[0]) throw notFound('User not found');
      await c.query(
        `UPDATE users SET full_name=COALESCE($2,full_name), email=CASE WHEN $3::boolean THEN $4 ELSE email END,
                phone=CASE WHEN $5::boolean THEN $6 ELSE phone END, updated_at=now() WHERE id=$1`,
        [req.params.id, b.fullName ?? null, 'email' in b, b.email ?? null, 'phone' in b, b.phone ?? null],
      );
      if (rows[0].role === 'student') {
        await c.query('UPDATE student_profiles SET semester=COALESCE($2,semester), dept_id=COALESCE($3,dept_id), address=COALESCE($4,address) WHERE user_id=$1', [req.params.id, b.semester ?? null, b.deptId ?? null, b.address ?? null]);
      } else if (rows[0].role === 'professor') {
        await c.query('UPDATE professor_profiles SET dept_id=COALESCE($2,dept_id), designation=COALESCE($3,designation) WHERE user_id=$1', [req.params.id, b.deptId ?? null, b.designation ?? null]);
      }
    });
    invalidateAuthCache(req.params.id);
    res.json({ ok: true });
  }),
);

/* ================================= Students ================================== */
// Directory of students (search / department / semester) — each row opens the complete record
r.get('/students', validate({ query: z.object({ deptId: z.coerce.number().int().positive().optional(), semester: z.coerce.number().int().min(1).max(12).optional(), q: z.string().trim().max(60).optional() }) }), asyncHandler(async (req, res) => {
  const { deptId, semester, q } = req.query;
  const like = q ? `%${likeEscape(q.toLowerCase())}%` : null;
  const { rows } = await query(
    `SELECT u.id, u.full_name, u.status, sp.academic_remark, sp.detained, sp.detained_note, sp.enrollment_no, sp.semester, sp.batch_year, d.code AS dept_code, dv.name AS division_name, mu.full_name AS class_teacher
       FROM student_profiles sp JOIN users u ON u.id = sp.user_id JOIN departments d ON d.id = sp.dept_id
       LEFT JOIN divisions dv ON dv.id = sp.division_id LEFT JOIN users mu ON mu.id = dv.mentor_id
      WHERE ($1::int IS NULL OR sp.dept_id = $1) AND ($2::int IS NULL OR sp.semester = $2)
        AND ($3::text IS NULL OR lower(u.full_name) LIKE $3 ESCAPE '\\' OR lower(sp.enrollment_no) LIKE $3 ESCAPE '\\')
      ORDER BY d.code, sp.semester, sp.enrollment_no LIMIT 2000`, [deptId ?? null, semester ?? null, like]);
  res.json(rows);
}));

/* ================================= Teachers ================================== */
// Everything about the teaching staff in one list: who they are, what they teach (per division), whose class teacher they are
r.get('/teachers', validate({ query: z.object({ deptId: z.coerce.number().int().positive().optional(), q: z.string().trim().max(60).optional(), status: z.enum(['pending', 'active', 'suspended']).optional() }) }), asyncHandler(async (req, res) => {
  const { deptId, q, status } = req.query;
  const { rows } = await query(
    `SELECT u.id, u.full_name, u.login_id, u.email, u.phone, u.status, d.id AS dept_id, d.code AS dept_code, pp.designation, to_char(pp.joining_date,'YYYY-MM-DD') AS joining_date, c.name AS cabin,
            COALESCE((SELECT json_agg(json_build_object('subjectId', s.id, 'code', s.code, 'name', s.name, 'class', sd.code || ' S' || s.semester, 'division', dv.name, 'divisionId', dv.id) ORDER BY sd.code, s.semester, s.code, dv.name)
                        FROM subject_teachers st JOIN subjects s ON s.id=st.subject_id JOIN divisions dv ON dv.id=st.division_id JOIN departments sd ON sd.id=s.dept_id WHERE st.professor_id=u.id), '[]') AS teaching,
            COALESCE((SELECT json_agg(json_build_object('id', dv.id, 'label', md.code || ' S' || dv.semester || '-' || dv.name, 'students', (SELECT count(*) FROM student_profiles sp WHERE sp.division_id=dv.id)) ORDER BY md.code, dv.semester, dv.name)
                        FROM divisions dv JOIN departments md ON md.id=dv.dept_id WHERE dv.mentor_id=u.id), '[]') AS class_teacher_of,
            (SELECT count(*) FROM timetable_slots t WHERE t.professor_id=u.id)::int AS weekly_periods
       FROM users u JOIN professor_profiles pp ON pp.user_id=u.id JOIN departments d ON d.id=pp.dept_id LEFT JOIN cabins c ON c.id=pp.cabin_id
      WHERE u.role='professor' AND ($1::int IS NULL OR d.id=$1) AND ($3::text IS NULL OR u.status=$3)
        AND ($2::text IS NULL OR lower(u.full_name) LIKE $2 ESCAPE '\\' OR lower(u.login_id) LIKE $2 ESCAPE '\\')
      ORDER BY d.code, u.full_name`,
    [deptId ?? null, q ? `%${likeEscape(q.toLowerCase())}%` : null, status ?? null]);
  res.json(rows);
}));

/* ============================ Master data CRUD =========================== */
r.get('/departments', asyncHandler(async (_req, res) => res.json((await query('SELECT id, code, name FROM departments ORDER BY code')).rows)));
r.post(
  '/departments',
  validate({ body: strictObj({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/), name: z.string().trim().min(2).max(120) }) }),
  asyncHandler(async (req, res) => {
    const { rows } = await query('INSERT INTO departments (code,name) VALUES ($1,$2) RETURNING *', [req.body.code, req.body.name]);
    res.status(201).json(rows[0]);
  }),
);
r.put(
  '/departments/:id',
  validate({ params: idParam, body: strictObj({ name: z.string().trim().min(2).max(120) }) }),
  asyncHandler(async (req, res) => {
    const { rows } = await query('UPDATE departments SET name=$2 WHERE id=$1 RETURNING *', [req.params.id, req.body.name]);
    if (!rows[0]) throw notFound();
    res.json(rows[0]);
  }),
);
r.delete('/departments/:id', validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM departments WHERE id=$1', [req.params.id]);
  if (!rowCount) throw notFound();
  res.json({ ok: true });
}));

r.get(
  '/subjects',
  validate({ query: z.object({ deptId: z.coerce.number().int().positive().optional(), semester: z.coerce.number().int().min(1).max(12).optional() }) }),
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT s.id, s.code, s.name, s.semester, s.credits, s.weekly_periods, s.kind, s.syllabus_url, s.l_hours, s.t_hours, s.p_hours, s.dept_id, d.code AS dept_code, s.professor_id, u.full_name AS professor_name,
              COALESCE((SELECT json_agg(json_build_object('divisionId', t.division_id, 'division', dv.name, 'professorId', t.professor_id, 'professorName', tu.full_name, 'overridden', a.professor_id IS NOT NULL) ORDER BY dv.name)
                          FROM subject_teachers t JOIN divisions dv ON dv.id=t.division_id JOIN users tu ON tu.id=t.professor_id
                          LEFT JOIN subject_division_professors a ON a.subject_id=t.subject_id AND a.division_id=t.division_id WHERE t.subject_id=s.id), '[]') AS teachers
         FROM subjects s JOIN departments d ON d.id=s.dept_id LEFT JOIN users u ON u.id=s.professor_id
        WHERE ($1::int IS NULL OR s.dept_id=$1) AND ($2::int IS NULL OR s.semester=$2)
        ORDER BY d.code, s.semester, s.code`,
      [req.query.deptId ?? null, req.query.semester ?? null],
    );
    res.json(rows);
  }),
);
const subjectBody = strictObj({
  deptId: z.number().int().positive(),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,12}$/),
  name: z.string().trim().min(2).max(120),
  semester: z.number().int().min(1).max(12),
  credits: z.number().min(0.5).max(12),
  weeklyPeriods: z.number().int().min(0).max(12).default(3),
  professorId: z.string().uuid().nullable().optional(),
  syllabusUrl: z.string().trim().max(400).regex(/^https:\/\//, 'Must be an https:// link').nullable().optional(),
});
async function assertProfessor(id) {
  if (!id) return;
  const { rowCount } = await query("SELECT 1 FROM users WHERE id=$1 AND role='professor'", [id]);
  if (!rowCount) throw badRequest('professorId is not a professor');
}
r.post('/subjects', validate({ body: subjectBody }), asyncHandler(async (req, res) => {
  const b = req.body;
  await assertProfessor(b.professorId);
  const { rows } = await query('INSERT INTO subjects (dept_id,code,name,semester,credits,professor_id,weekly_periods,syllabus_url) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [b.deptId, b.code, b.name, b.semester, b.credits, b.professorId ?? null, b.weeklyPeriods, b.syllabusUrl ?? null]);
  res.status(201).json(rows[0]);
}));
r.put('/subjects/:id', validate({ params: idParam, body: subjectBody }), asyncHandler(async (req, res) => {
  const b = req.body;
  await assertProfessor(b.professorId);
  const rows = await withTransaction(async (c) => {
    const prev = await c.query('SELECT professor_id FROM subjects WHERE id=$1 FOR UPDATE', [req.params.id]);
    const out = await c.query('UPDATE subjects SET dept_id=$2,code=$3,name=$4,semester=$5,credits=$6,professor_id=$7,weekly_periods=$8,syllabus_url=COALESCE($9, syllabus_url) WHERE id=$1 RETURNING *', [req.params.id, b.deptId, b.code, b.name, b.semester, b.credits, b.professorId ?? null, b.weeklyPeriods, b.syllabusUrl ?? null]);
    // a new default teacher invalidates timetable slots of the divisions that follow the default (they were booked against the old teacher)
    if (prev.rows[0] && prev.rows[0].professor_id !== (b.professorId ?? null)) {
      await c.query('DELETE FROM timetable_slots t WHERE t.subject_id=$1 AND NOT EXISTS (SELECT 1 FROM subject_division_professors a WHERE a.subject_id=t.subject_id AND a.division_id=t.division_id)', [req.params.id]);
    }
    return out.rows;
  });
  if (!rows[0]) throw notFound();
  res.json(rows[0]);
}));
r.delete('/subjects/:id', validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM subjects WHERE id=$1', [req.params.id]);
  if (!rowCount) throw notFound();
  res.json({ ok: true });
}));

/* ------------------------------- Cabins ---------------------------------- */
r.get('/cabins', requireModule('admin', 'cabins'), asyncHandler(async (_req, res) => {
  const { rows } = await query(
    `SELECT c.id, c.name, c.building, c.floor, pp.user_id AS professor_id, u.full_name AS professor_name,
            COALESCE((SELECT json_agg(json_build_object('weekday',h.weekday,'start',to_char(h.start_time,'HH24:MI'),'end',to_char(h.end_time,'HH24:MI')) ORDER BY h.weekday,h.start_time)
                        FROM cabin_hours h WHERE h.professor_id = pp.user_id), '[]') AS hours
       FROM cabins c LEFT JOIN professor_profiles pp ON pp.cabin_id=c.id LEFT JOIN users u ON u.id=pp.user_id ORDER BY c.name`,
  );
  res.json(rows);
}));
r.post('/cabins', requireModule('admin', 'cabins'), validate({ body: strictObj({ name: z.string().trim().min(1).max(40), building: optText(60), floor: optText(20) }) }), asyncHandler(async (req, res) => {
  const { rows } = await query('INSERT INTO cabins (name,building,floor) VALUES ($1,$2,$3) RETURNING *', [req.body.name, req.body.building ?? null, req.body.floor ?? null]);
  res.status(201).json(rows[0]);
}));
r.delete('/cabins/:id', requireModule('admin', 'cabins'), validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM cabins WHERE id=$1', [req.params.id]);
  if (!rowCount) throw notFound();
  res.json({ ok: true });
}));
r.put('/professors/:id/cabin', requireModule('admin', 'cabins'), validate({ params: uuidParam, body: strictObj({ cabinId: z.number().int().positive().nullable() }) }), asyncHandler(async (req, res) => {
  await withTransaction(async (c) => {
    if (req.body.cabinId) {
      const { rows } = await c.query('SELECT user_id FROM professor_profiles WHERE cabin_id=$1 AND user_id<>$2 FOR UPDATE', [req.body.cabinId, req.params.id]);
      if (rows[0]) throw conflict('That cabin is already assigned to another professor');
    }
    const { rowCount } = await c.query('UPDATE professor_profiles SET cabin_id=$2 WHERE user_id=$1', [req.params.id, req.body.cabinId]);
    if (!rowCount) throw notFound('Professor not found');
  });
  res.json({ ok: true });
}));
r.get('/professors', asyncHandler(async (_req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.full_name, u.login_id, d.code AS dept_code, pp.cabin_id FROM users u
       JOIN professor_profiles pp ON pp.user_id=u.id JOIN departments d ON d.id=pp.dept_id WHERE u.status='active' ORDER BY u.full_name`,
  );
  res.json(rows);
}));

/* ------------------------------ Exam halls -------------------------------- */
r.get('/halls', asyncHandler(async (_req, res) => res.json((await query('SELECT id,name,rows_count AS rows,cols_count AS cols FROM exam_halls ORDER BY name')).rows)));
r.post('/halls', requireModule('admin', 'seating'), validate({ body: strictObj({ name: z.string().trim().min(2).max(60), rows: z.number().int().min(1).max(60), cols: z.number().int().min(1).max(60) }) }), asyncHandler(async (req, res) => {
  const { rows } = await query('INSERT INTO exam_halls (name,rows_count,cols_count) VALUES ($1,$2,$3) RETURNING id,name,rows_count AS rows,cols_count AS cols', [req.body.name, req.body.rows, req.body.cols]);
  res.status(201).json(rows[0]);
}));
r.delete('/halls/:id', requireModule('admin', 'seating'), validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM exam_halls WHERE id=$1', [req.params.id]);
  if (!rowCount) throw notFound();
  res.json({ ok: true });
}));

/* -------------------------------- Exams ----------------------------------- */
r.get('/exams', asyncHandler(async (_req, res) => {
  const { rows } = await query(
    `SELECT e.id, e.name, e.kind, e.exam_date, to_char(e.start_time,'HH24:MI') AS start_time, e.max_marks, e.published,
            s.id AS subject_id, s.code AS subject_code, s.name AS subject_name, s.semester, d.code AS dept_code,
            (SELECT count(*) FROM seat_allocations a WHERE a.exam_id=e.id) AS seated,
            (SELECT count(*) FROM marks m WHERE m.exam_id=e.id) AS marks_entered
       FROM exams e JOIN subjects s ON s.id=e.subject_id JOIN departments d ON d.id=s.dept_id
      ORDER BY e.exam_date DESC, e.id DESC LIMIT 500`,
  );
  res.json(rows);
}));
r.post('/exams', validate({ body: strictObj({ name: z.string().trim().min(2).max(80), subjectId: z.number().int().positive(), kind: z.enum(['internal', 'midterm', 'endsem', 'practical']), examDate: dateStr, startTime: timeStr.optional(), maxMarks: z.number().positive().max(1000) }) }), asyncHandler(async (req, res) => {
  const b = req.body;
  const { rows } = await query('INSERT INTO exams (name,subject_id,kind,exam_date,start_time,max_marks) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [b.name, b.subjectId, b.kind, b.examDate, b.startTime ?? null, b.maxMarks]);
  res.status(201).json(rows[0]);
}));
// One click: the standard Mid-Sem + University (Final) (+ Practical) exams for a whole class, maximums from the grading structure (30 / 70 / 50).
// A subject gets at most ONE exam of each kind — "university exam" and "final exam" are the same thing.
r.post('/exams/standard', validate({ body: strictObj({ subjectIds: z.array(z.number().int().positive()).min(1).max(100), midDate: dateStr, universityDate: dateStr, practicalDate: dateStr.nullable().optional() }) }), asyncHandler(async (req, res) => {
  const { subjectIds, midDate, universityDate, practicalDate } = req.body;
  const { structure } = await getGrading();
  const want = [['Mid-Sem', 'midterm', midDate, structure.mid], ['University (Final) Exam', 'endsem', universityDate, structure.university], ...(practicalDate ? [['Practical', 'practical', practicalDate, structure.practical]] : [])];
  const created = await withTransaction(async (c) => {
    let n = 0;
    for (const [name, kind, date, max] of want) {
      if (!(max > 0)) continue;
      const r2 = await c.query(
        `INSERT INTO exams (name, subject_id, kind, exam_date, max_marks) SELECT $1, s.id, $2, $3, $4 FROM subjects s
          WHERE s.id = ANY($5::int[]) AND NOT EXISTS (SELECT 1 FROM exams x WHERE x.subject_id = s.id AND x.kind = $2) ON CONFLICT (subject_id, name) DO NOTHING`, [name, kind, date, max, subjectIds]);
      n += r2.rowCount;
    }
    return n;
  });
  await audit(req.user.id, 'exam.standard', 'subjects', subjectIds.length, { created });
  res.status(201).json({ created, structure });
}));
r.post('/exams/:id/publish', validate({ params: idParam, body: strictObj({ published: z.boolean() }) }), asyncHandler(async (req, res) => {
  const { rowCount } = await query('UPDATE exams SET published=$2 WHERE id=$1', [req.params.id, req.body.published]);
  if (!rowCount) throw notFound();
  await audit(req.user.id, req.body.published ? 'exam.publish' : 'exam.unpublish', 'exam', req.params.id);
  res.json({ ok: true });
}));

/* ----------------------- Interactive seating builder ---------------------- */
async function loadSeating(examId) {
  const { rows: ex } = await query(
    `SELECT e.id, e.name, e.exam_date, s.dept_id, s.semester, s.name AS subject_name, d.code AS dept_code
       FROM exams e JOIN subjects s ON s.id=e.subject_id JOIN departments d ON d.id=s.dept_id WHERE e.id=$1`, [examId]);
  if (!ex[0]) throw notFound('Exam not found');
  const [halls, seats, duties, cohort] = await Promise.all([
    query('SELECT id,name,rows_count AS rows,cols_count AS cols FROM exam_halls ORDER BY name'),
    query(`SELECT a.hall_id, a.seat_row AS row, a.seat_col AS col, a.student_id, u.full_name, sp.enrollment_no
             FROM seat_allocations a JOIN users u ON u.id=a.student_id JOIN student_profiles sp ON sp.user_id=a.student_id WHERE a.exam_id=$1`, [examId]),
    query(`SELECT x.hall_id, x.professor_id, u.full_name FROM exam_duties x JOIN users u ON u.id=x.professor_id WHERE x.exam_id=$1`, [examId]),
    query(`SELECT count(*) FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.dept_id=$1 AND sp.semester=$2 AND u.status='active'`, [ex[0].dept_id, ex[0].semester]),
  ]);
  return { exam: ex[0], halls: halls.rows, seats: seats.rows, duties: duties.rows, cohortSize: cohort.rows[0].count };
}
r.get('/exams/:id/seating', requireModule('admin', 'seating'), validate({ params: idParam }), asyncHandler(async (req, res) => res.json(await loadSeating(req.params.id))));

r.post(
  '/exams/:id/seating/auto',
  requireModule('admin', 'seating'),
  validate({ params: idParam, body: strictObj({ hallIds: z.array(z.number().int().positive()).min(1).max(30), spread: z.boolean().default(true) }) }),
  asyncHandler(async (req, res) => {
    const result = await withTransaction(async (c) => {
      const { rows: ex } = await c.query('SELECT e.id, s.dept_id, s.semester FROM exams e JOIN subjects s ON s.id=e.subject_id WHERE e.id=$1 FOR UPDATE OF e', [req.params.id]);
      if (!ex[0]) throw notFound('Exam not found');
      const { rows: halls } = await c.query('SELECT id, rows_count AS rows, cols_count AS cols FROM exam_halls WHERE id = ANY($1::int[])', [req.body.hallIds]);
      const order = new Map(req.body.hallIds.map((id, i) => [id, i]));
      halls.sort((a, b) => order.get(a.id) - order.get(b.id));
      if (halls.length !== new Set(req.body.hallIds).size) throw badRequest('Unknown hall selected');
      const { rows: students } = await c.query(
        `SELECT sp.user_id AS id, sp.dept_id AS "group" FROM student_profiles sp JOIN users u ON u.id=sp.user_id
          WHERE sp.dept_id=$1 AND sp.semester=$2 AND u.status='active' ORDER BY sp.enrollment_no`, [ex[0].dept_id, ex[0].semester]);
      const plan = allocateSeats(students, halls, { spread: req.body.spread });
      await c.query('DELETE FROM seat_allocations WHERE exam_id=$1', [req.params.id]);
      if (plan.allocations.length) {
        await c.query(
          `INSERT INTO seat_allocations (exam_id, hall_id, seat_row, seat_col, student_id)
           SELECT $1, * FROM unnest($2::int[], $3::int[], $4::int[], $5::uuid[])`,
          [req.params.id, plan.allocations.map((a) => a.hallId), plan.allocations.map((a) => a.row), plan.allocations.map((a) => a.col), plan.allocations.map((a) => a.studentId)],
        );
      }
      return { placed: plan.allocations.length, unplaced: plan.unplaced.length };
    });
    await audit(req.user.id, 'seating.auto', 'exam', req.params.id, result);
    res.json({ ...result, ...(await loadSeating(req.params.id)) });
  }),
);

const seatRef = z.object({ hallId: z.number().int().positive(), row: z.number().int().min(1), col: z.number().int().min(1) }).strict();
r.post(
  '/exams/:id/seating/move',
  requireModule('admin', 'seating'),
  validate({ params: idParam, body: strictObj({ from: seatRef, to: seatRef }) }),
  asyncHandler(async (req, res) => {
    const { from, to } = req.body;
    await withTransaction(async (c) => {
      const { rows: hall } = await c.query('SELECT rows_count, cols_count FROM exam_halls WHERE id=$1', [to.hallId]);
      if (!hall[0] || to.row > hall[0].rows_count || to.col > hall[0].cols_count) throw badRequest('Target seat is outside the hall');
      // Lock both seats in a stable order to avoid deadlocks between concurrent moves
      const { rows } = await c.query(
        `SELECT hall_id, seat_row, seat_col, student_id FROM seat_allocations
          WHERE exam_id=$1 AND ((hall_id=$2 AND seat_row=$3 AND seat_col=$4) OR (hall_id=$5 AND seat_col=$7 AND seat_row=$6))
          ORDER BY hall_id, seat_row, seat_col FOR UPDATE`,
        [req.params.id, from.hallId, from.row, from.col, to.hallId, to.row, to.col],
      );
      const a = rows.find((s) => s.hall_id === from.hallId && s.seat_row === from.row && s.seat_col === from.col);
      const b = rows.find((s) => s.hall_id === to.hallId && s.seat_row === to.row && s.seat_col === to.col);
      if (!a) throw notFound('Source seat is empty');
      await c.query('DELETE FROM seat_allocations WHERE exam_id=$1 AND student_id = ANY($2::uuid[])', [req.params.id, [a.student_id, b?.student_id].filter(Boolean)]);
      const ins = [[to, a.student_id]];
      if (b) ins.push([from, b.student_id]);
      for (const [seat, sid] of ins) {
        await c.query('INSERT INTO seat_allocations (exam_id,hall_id,seat_row,seat_col,student_id) VALUES ($1,$2,$3,$4,$5)', [req.params.id, seat.hallId, seat.row, seat.col, sid]);
      }
    });
    res.json(await loadSeating(req.params.id));
  }),
);

r.put(
  '/exams/:id/duties',
  requireModule('admin', 'seating'),
  validate({ params: idParam, body: strictObj({ duties: z.array(z.object({ hallId: z.number().int().positive(), professorId: z.string().uuid() }).strict()).max(200) }) }),
  asyncHandler(async (req, res) => {
    await withTransaction(async (c) => {
      await c.query('DELETE FROM exam_duties WHERE exam_id=$1', [req.params.id]);
      if (req.body.duties.length) {
        await c.query(
          `INSERT INTO exam_duties (exam_id,hall_id,professor_id)
           SELECT $1, h, p FROM unnest($2::int[], $3::uuid[]) AS t(h,p) ON CONFLICT DO NOTHING`,
          [req.params.id, req.body.duties.map((d) => d.hallId), req.body.duties.map((d) => d.professorId)],
        );
      }
    });
    res.json(await loadSeating(req.params.id));
  }),
);

export default r;
