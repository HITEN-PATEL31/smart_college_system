import { query } from '../db.js';
import { HttpError, badRequest, forbidden, notFound } from '../utils.js';

/** Role guard. Must run after authenticate(). */
export const requireRole =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'Authentication required'));
    if (!roles.includes(req.user.role)) return next(forbidden('You do not have access to this resource', 'ROLE_FORBIDDEN'));
    next();
  };

/* ------------------- Resource-ownership guards (anti-IDOR) ------------------- */

/**
 * Subjects are taught per DIVISION: a professor may only act on the divisions they teach (admins: all).
 * Returns the subject plus { divisions, teachable, divisionId, scopeIds }:
 *   divisions   all divisions of the subject's class      teachable  the ones this user may act on
 *   divisionId  the chosen division (given, or the only teachable one) — null if several remain
 *   scopeIds    divisions whose students this user may see (null = the whole class: subject has no divisions yet)
 */
export async function assertSubjectAccess(user, subjectId, divisionId = null) {
  const { rows } = await query('SELECT id, dept_id, semester, professor_id, code, name, credits, kind FROM subjects WHERE id = $1', [subjectId]);
  const subject = rows[0];
  if (!subject) throw notFound('Subject not found');
  const divisions = (await query('SELECT id, name FROM divisions WHERE dept_id=$1 AND semester=$2 ORDER BY name', [subject.dept_id, subject.semester])).rows;
  if (!divisions.length) {
    if (user.role !== 'admin' && subject.professor_id !== user.id) throw forbidden('This subject is not assigned to you', 'NOT_OWNER');
    return { ...subject, divisions, teachable: [], divisionId: null, scopeIds: null };
  }
  const teachable = user.role === 'admin' ? divisions.map((d) => d.id)
    : (await query('SELECT division_id FROM subject_teachers WHERE subject_id=$1 AND professor_id=$2', [subjectId, user.id])).rows.map((x) => x.division_id);
  if (!teachable.length) throw forbidden('This subject is not assigned to you', 'NOT_OWNER');
  if (divisionId != null && !teachable.includes(Number(divisionId))) throw forbidden('You do not teach this subject in that division', 'NOT_OWNER');
  const chosen = divisionId != null ? Number(divisionId) : teachable.length === 1 ? teachable[0] : null;
  return { ...subject, divisions, teachable, divisionId: chosen, scopeIds: chosen ? [chosen] : teachable };
}

/** For actions that need exactly one division (attendance): fails clearly when several are possible. */
export function requireDivision(subject) {
  if (subject.divisions.length && subject.divisionId == null) throw badRequest('Choose a division — you teach this subject in more than one');
  return subject.divisionId;
}

/** Active students the caller may see for this subject: the class, narrowed to the divisions in scope. */
export async function classRoster(db, subject) {
  const { rows } = await db.query(
    `SELECT u.id, u.full_name, sp.enrollment_no, sp.division_id, dv.name AS division_name
       FROM student_profiles sp JOIN users u ON u.id=sp.user_id LEFT JOIN divisions dv ON dv.id=sp.division_id
      WHERE sp.dept_id=$1 AND sp.semester=$2 AND u.status='active' AND ($3::int[] IS NULL OR sp.division_id = ANY($3::int[]))
      ORDER BY sp.enrollment_no`, [subject.dept_id, subject.semester, subject.scopeIds]);
  return rows;
}

/** Professors may only touch exams of subjects (and divisions) they teach (admins bypass). */
export async function assertExamAccess(user, examId) {
  const { rows } = await query(
    `SELECT e.*, s.professor_id, s.dept_id, s.semester, s.credits, s.name AS subject_name
       FROM exams e JOIN subjects s ON s.id = e.subject_id WHERE e.id = $1`,
    [examId],
  );
  const exam = rows[0];
  if (!exam) throw notFound('Exam not found');
  const scope = await assertSubjectAccess(user, exam.subject_id);
  return { ...exam, scopeIds: scope.scopeIds, divisions: scope.divisions };
}
