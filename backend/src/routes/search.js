import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { asyncHandler, likeEscape } from '../utils.js';
import { authenticate } from '../middleware/auth.js';
import { userLimiter } from '../middleware/limits.js';
import { validate } from '../middleware/validate.js';

const r = Router();
r.use(authenticate(), userLimiter);

// Role-scoped global search for the Ctrl+K palette. Never returns data a role could not already open.
r.get(
  '/',
  validate({ query: z.object({ q: z.string().trim().min(2).max(60) }) }),
  asyncHandler(async (req, res) => {
    const like = `%${likeEscape(req.query.q.toLowerCase())}%`;
    const { role, id } = req.user;
    const out = [];

    if (role === 'admin' || role === 'accountant') {
      const { rows } = await query(
        `SELECT u.id, u.full_name, u.role, u.login_id FROM users u
          WHERE ($2::boolean OR u.role='student') AND (lower(u.full_name) LIKE $1 ESCAPE '\\' OR lower(u.login_id) LIKE $1 ESCAPE '\\') ORDER BY u.full_name LIMIT 8`, [like, role === 'admin']);
      for (const u of rows) out.push({ type: u.role, label: u.full_name, sub: u.login_id, to: role === 'admin' ? `/admin/users?q=${encodeURIComponent(u.login_id)}` : `/accountant/collection?q=${encodeURIComponent(u.login_id)}` });
    }
    if (role === 'professor') {
      const { rows } = await query(
        `SELECT DISTINCT u.full_name, sp.enrollment_no FROM subject_teachers st JOIN subjects s ON s.id=st.subject_id JOIN student_profiles sp ON sp.division_id=st.division_id JOIN users u ON u.id=sp.user_id
          WHERE st.professor_id=$2 AND (lower(u.full_name) LIKE $1 ESCAPE '\\' OR lower(sp.enrollment_no) LIKE $1 ESCAPE '\\') LIMIT 8`, [like, id]);
      for (const s of rows) out.push({ type: 'student', label: s.full_name, sub: s.enrollment_no, to: '/professor/marks' });
    }
    if (role !== 'accountant') {
      const { rows } = await query(
        `SELECT s.code, s.name FROM subjects s
          WHERE ($2::boolean OR s.professor_id=$3 OR EXISTS (SELECT 1 FROM subject_teachers st WHERE st.subject_id=s.id AND st.professor_id=$3) OR EXISTS (SELECT 1 FROM student_profiles sp WHERE sp.user_id=$3 AND sp.dept_id=s.dept_id AND sp.semester=s.semester))
            AND (lower(s.name) LIKE $1 ESCAPE '\\' OR lower(s.code) LIKE $1 ESCAPE '\\') ORDER BY s.code LIMIT 6`, [like, role === 'admin', id]);
      const to = { admin: '/admin/master', professor: '/professor/attendance', student: '/student/attendance' }[role];
      for (const s of rows) out.push({ type: 'subject', label: s.name, sub: s.code, to });
    }
    res.json(out);
  }),
);

export default r;
