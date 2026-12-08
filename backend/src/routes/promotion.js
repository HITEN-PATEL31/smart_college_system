import { Router } from 'express';
import { z } from 'zod';
import { query, pool, withTransaction, audit } from '../db.js';
import { asyncHandler } from '../utils.js';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { userLimiter } from '../middleware/limits.js';
import { validate, strictObj } from '../middleware/validate.js';
import * as p from '../services/promotionService.js';

const r = Router();
r.use(authenticate(), requireRole('admin'), userLimiter);
const num = z.coerce.number().int().positive();
const reason = z.string().trim().min(3).max(200);

r.get('/classes', asyncHandler(async (_req, res) => res.json({ classes: await p.classes(pool), maxFailed: await p.maxFailed(pool) })));
r.put('/settings', validate({ body: strictObj({ maxFailed: z.number().int().min(0).max(20) }) }), asyncHandler(async (req, res) => {
  await query('UPDATE promotion_settings SET max_failed=$1', [req.body.maxFailed]);
  await audit(req.user.id, 'promotion.settings', 'promotion', null, req.body);
  res.json({ ok: true });
}));
r.get('/preview', validate({ query: z.object({ deptId: num, semester: num.max(12) }) }), asyncHandler(async (req, res) => res.json(await p.preview(pool, req.query.deptId, req.query.semester))));
r.post('/apply', validate({ body: strictObj({ deptId: z.number().int().positive(), semester: z.number().int().min(1).max(12), decisions: z.array(strictObj({ studentId: z.string().uuid(), action: z.enum(['promote', 'detain']), reason: reason.optional() })).min(1).max(1000) }) }), asyncHandler(async (req, res) => {
  const out = await withTransaction((c) => p.apply(c, req.user.id, req.body));
  await audit(req.user.id, 'promotion.apply', 'class', `${req.body.deptId}/${req.body.semester}`, out);
  res.json(out);
}));
r.post('/demote', validate({ body: strictObj({ studentId: z.string().uuid(), reason }) }), asyncHandler(async (req, res) => {
  const out = await withTransaction((c) => p.demote(c, req.user.id, req.body));
  await audit(req.user.id, 'promotion.demote', 'student', req.body.studentId, { ...out, reason: req.body.reason });
  res.json(out);
}));
r.get('/history', validate({ query: z.object({ deptId: num.optional() }) }), asyncHandler(async (req, res) => res.json(await p.recent(pool, req.query.deptId))));

export default r;
