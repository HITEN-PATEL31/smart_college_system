import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction, audit } from '../db.js';
import { asyncHandler } from '../utils.js';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { userLimiter } from '../middleware/limits.js';
import { validate, idParam, strictObj } from '../middleware/validate.js';
import * as sem from '../services/semesterService.js';

const r = Router();
r.use(authenticate(), requireRole('admin'), userLimiter);

const gid = z.object({ id: z.coerce.number().int().positive(), gid: z.coerce.number().int().positive() });

r.get('/', validate({ query: z.object({ deptId: z.coerce.number().int().positive().optional() }) }), asyncHandler(async (req, res) => res.json(await sem.overview({ query }, req.query.deptId))));

// "Semesters 1 to 8 for this department" in one go (safe to repeat)
r.post('/', validate({ body: strictObj({ deptId: z.number().int().positive(), from: z.number().int().min(1).max(12).default(1), to: z.number().int().min(1).max(12) }) }), asyncHandler(async (req, res) => {
  const out = await sem.createSemesters({ query }, req.body);
  await audit(req.user.id, 'semester.create', 'departments', req.body.deptId, req.body);
  res.status(201).json(out);
}));
r.delete('/:id', validate({ params: idParam }), asyncHandler(async (req, res) => { await sem.deleteSemester({ query }, req.params.id); res.json({ ok: true }); }));
r.get('/:id', validate({ params: idParam }), asyncHandler(async (req, res) => res.json(await sem.detail({ query }, req.params.id))));

// elective groups ("choose 1 of these 3")
const groupBody = strictObj({ name: z.string().trim().min(2).max(80), pickCount: z.number().int().min(1).max(6).default(1) });
r.post('/:id/groups', validate({ params: idParam, body: groupBody }), asyncHandler(async (req, res) => {
  const g = await withTransaction((c) => sem.createGroup(c, req.params.id, req.body));
  await audit(req.user.id, 'semester.group.create', 'elective_groups', g.id, req.body);
  res.status(201).json(g);
}));
r.patch('/:id/groups/:gid', validate({ params: gid, body: strictObj({ name: z.string().trim().min(2).max(80).optional(), pickCount: z.number().int().min(1).max(6).optional(), open: z.boolean().optional() }) }), asyncHandler(async (req, res) => {
  const g = await withTransaction((c) => sem.updateGroup(c, req.params.id, req.params.gid, req.body));
  await audit(req.user.id, 'semester.group.update', 'elective_groups', g.id, req.body);
  res.json(g);
}));
r.delete('/:id/groups/:gid', validate({ params: gid }), asyncHandler(async (req, res) => {
  await withTransaction((c) => sem.deleteGroup(c, req.params.id, req.params.gid));
  await audit(req.user.id, 'semester.group.delete', 'elective_groups', req.params.gid, {});
  res.json({ ok: true });
}));

// link a subject from the Subjects tab to this semester (compulsory, or an option of an elective group)
r.post('/:id/link', validate({ params: idParam, body: strictObj({ subjectId: z.number().int().positive(), groupId: z.number().int().positive().nullable().default(null), maxSeats: z.number().int().min(1).max(500).nullable().default(null) }) }), asyncHandler(async (req, res) => {
  const out = await withTransaction((c) => sem.linkSubject(c, req.params.id, req.body));
  await audit(req.user.id, 'semester.link', 'subjects', out.id, { ...req.body, moved: out.moved });
  res.json(out);
}));

export default r;
