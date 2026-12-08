import { Router } from 'express';
import { z } from 'zod';
import { query, audit } from '../db.js';
import { asyncHandler, forbidden, notFound } from '../utils.js';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { userLimiter } from '../middleware/limits.js';
import { validate, idParam, uuidParam, strictObj } from '../middleware/validate.js';
import * as m from '../services/mentorService.js';
import { studentRecord } from '../services/studentRecordService.js';
import { revealAadhaar } from '../services/studentDetailsService.js';
import { percent } from '../lib/academics.js';

const r = Router();
r.use(authenticate(), requireRole('professor', 'admin'), userLimiter);

/** Divisions this user is class teacher of (admin: all). */
r.get('/divisions', asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT dv.id, dv.name, dv.semester, d.code AS dept_code,
            (SELECT count(*) FROM student_profiles sp WHERE sp.division_id=dv.id)::int AS students,
            ((SELECT count(*) FROM student_info_requests q WHERE q.division_id=dv.id AND q.status='pending') + (SELECT count(*) FROM division_access_requests q WHERE q.division_id=dv.id AND q.status='pending'))::int AS pending_requests
       FROM divisions dv JOIN departments d ON d.id=dv.dept_id WHERE ($1::boolean OR dv.mentor_id=$2) ORDER BY d.code, dv.semester, dv.name`, [req.user.role === 'admin', req.user.id]);
  res.json(rows);
}));

// The class teacher / admin see everything; a professor with an approved division request sees names, attendance and the approved fields.
r.get('/divisions/:id/students', validate({ params: idParam }), asyncHandler(async (req, res) => {
  res.json(await m.divisionStudents({ query }, req.user, req.params.id));
}));

/** One student — the response contains exactly what this user is allowed to see. */
r.get('/students/:id', validate({ params: uuidParam }), asyncHandler(async (req, res) => {
  res.json(await m.dossier({ query }, req.user, req.params.id));
}));

/** The complete record (every semester, teachers, class teacher, fees, hostel, library …): admin or the student's class teacher only. */
r.get('/students/:id/record', validate({ params: uuidParam }), asyncHandler(async (req, res) => {
  res.json(await studentRecord({ query }, req.user, req.params.id));
}));

/** The full Aadhaar number: admin or the student's class teacher only, and every look is written to the audit log. */
r.get('/students/:id/aadhaar', validate({ params: uuidParam }), asyncHandler(async (req, res) => {
  const { level } = await m.accessFor({ query }, req.user, req.params.id);
  if (level !== 'admin' && level !== 'mentor') throw forbidden('Only the class teacher or an administrator can view this', 'NOT_YOUR_STUDENT');
  const number = await revealAadhaar({ query }, req.params.id);
  await audit(req.user.id, 'student.aadhaar.view', 'users', req.params.id, {});
  res.json({ aadhaar: number ? number.replace(/(\d{4})(\d{4})(\d{4})/, '$1 $2 $3') : null });
}));

/* ------------------------------ requests for more information ------------------------------ */
r.post('/requests', validate({ body: strictObj({ studentId: z.string().uuid(), fields: z.array(z.enum(m.FIELDS)).min(1).max(5), reason: z.string().trim().min(5).max(300) }) }), asyncHandler(async (req, res) => {
  const out = await m.createRequest({ query }, req.user, req.body);
  await audit(req.user.id, 'studentinfo.request', 'student', req.body.studentId, { fields: req.body.fields });
  res.status(201).json(out);
}));
r.get('/requests/mine', asyncHandler(async (req, res) => res.json(await m.myRequests({ query }, req.user.id))));
r.get('/requests/inbox', asyncHandler(async (req, res) => res.json(await m.inbox({ query }, req.user))));
r.get('/requests/shared', asyncHandler(async (req, res) => res.json(await m.shared({ query }, req.user))));
r.post('/requests/:id/decide', validate({ params: idParam, body: strictObj({ approve: z.boolean(), days: z.number().int().min(1).max(30).default(7), note: z.string().trim().max(200).optional() }) }), asyncHandler(async (req, res) => {
  const out = await m.decide({ query }, req.user, req.params.id, req.body);
  await audit(req.user.id, req.body.approve ? 'studentinfo.approve' : 'studentinfo.deny', 'student', out.student_id, { requestId: out.id, requester: out.requester_id, days: req.body.approve ? req.body.days : undefined });
  res.json({ ok: true });
}));
r.post('/requests/:id/revoke', validate({ params: idParam }), asyncHandler(async (req, res) => {
  const out = await m.revoke({ query }, req.user, req.params.id);
  await audit(req.user.id, 'studentinfo.revoke', 'request', out.id);
  res.json({ ok: true });
}));

/* ------------------------------ division-wide requests: ask another division's class teacher ------------------------------ */
r.get('/directory', asyncHandler(async (req, res) => res.json(await m.divisionDirectory({ query }, req.user))));
r.post('/division-requests', validate({ body: strictObj({ divisionId: z.number().int().positive(), fields: z.array(z.enum(m.FIELDS)).max(5).default([]), reason: z.string().trim().min(5).max(300) }) }), asyncHandler(async (req, res) => {
  const out = await m.createDivisionRequest({ query }, req.user, req.body);
  await audit(req.user.id, 'divisionaccess.request', 'division', String(req.body.divisionId), { fields: req.body.fields, classTeacher: out.mentorId });
  res.status(201).json({ id: out.id });
}));
r.get('/division-requests/mine', asyncHandler(async (req, res) => res.json(await m.myDivisionRequests({ query }, req.user.id))));
r.get('/division-requests/inbox', asyncHandler(async (req, res) => res.json(await m.divisionInbox({ query }, req.user))));
r.get('/division-requests/shared', asyncHandler(async (req, res) => res.json(await m.divisionShared({ query }, req.user))));
r.post('/division-requests/:id/decide', validate({ params: idParam, body: strictObj({ approve: z.boolean(), days: z.number().int().min(1).max(30).default(7), note: z.string().trim().max(200).optional(), fields: z.array(z.enum(m.FIELDS)).max(5).optional() }) }), asyncHandler(async (req, res) => {
  const out = await m.decideDivision({ query }, req.user, req.params.id, req.body);
  await audit(req.user.id, req.body.approve ? 'divisionaccess.approve' : 'divisionaccess.deny', 'division', String(out.division_id), { requestId: out.id, requester: out.requester_id, days: req.body.approve ? req.body.days : undefined, fields: req.body.fields });
  res.json({ ok: true });
}));
r.post('/division-requests/:id/revoke', validate({ params: idParam }), asyncHandler(async (req, res) => {
  const out = await m.revokeDivision({ query }, req.user, req.params.id);
  await audit(req.user.id, 'divisionaccess.revoke', 'division_request', String(out.id));
  res.json({ ok: true });
}));

export default r;
