// Class-teacher (mentor) access model.
//   mentor / admin  → full student details for the division
//   subject teacher → name + enrollment no + attendance in THEIR subjects only; anything else needs the mentor's approval
//   guest           → a professor with no link to the division whose class teacher approved a division request (baseline + approved fields, time-limited)
//   everyone else   → nothing
import { badRequest, conflict, forbidden, notFound } from '../utils.js';
import { percent } from '../lib/academics.js';
import { loadResults } from './resultsService.js';

export const FIELDS = ['contact', 'guardian', 'address', 'photo', 'academics'];
export const FIELD_LABEL = { contact: 'Phone & email', guardian: 'Guardian name & phone', address: 'Home address', photo: 'Photo', academics: 'Full attendance & marks' };

/** How may this user see this student? → { level: 'admin'|'mentor'|'teacher', student } (403 otherwise) */
export async function accessFor(db, user, studentId) {
  const { rows } = await db.query(
    `SELECT u.id, u.full_name, u.status, u.phone, u.email, u.photo_url, sp.enrollment_no, sp.semester, sp.dept_id, sp.division_id, sp.dob, sp.blood_group, sp.guardian_name, sp.guardian_phone, sp.address,
            d.code AS dept_code, dv.name AS division_name, dv.mentor_id, mu.full_name AS mentor_name
       FROM student_profiles sp JOIN users u ON u.id = sp.user_id JOIN departments d ON d.id = sp.dept_id
       LEFT JOIN divisions dv ON dv.id = sp.division_id LEFT JOIN users mu ON mu.id = dv.mentor_id WHERE sp.user_id = $1`, [studentId]);
  const student = rows[0];
  if (!student) throw notFound('Student not found');
  if (user.role === 'admin') return { level: 'admin', student };
  if (student.mentor_id === user.id) return { level: 'mentor', student };
  if (student.division_id) {
    const t = await db.query('SELECT 1 FROM subject_teachers WHERE division_id=$1 AND professor_id=$2 LIMIT 1', [student.division_id, user.id]);
    if (t.rowCount) return { level: 'teacher', student };
    if ((await divisionGrant(db, user.id, student.division_id)).active) return { level: 'guest', student };
  }
  throw forbidden('You do not teach this student', 'NOT_YOUR_STUDENT');
}

async function attendanceBySubject(db, student, subjectIds) {
  const { rows } = await db.query(
    `SELECT s.id, s.code, s.name, count(r.*) FILTER (WHERE r.status IN ('P','L'))::int AS attended, count(r.*)::int AS total
       FROM subjects s LEFT JOIN attendance_sessions a ON a.subject_id = s.id AND (a.division_id IS NULL OR a.division_id = $2)
       LEFT JOIN attendance_records r ON r.session_id = a.id AND r.student_id = $1
      WHERE s.id = ANY($3::int[]) GROUP BY s.id ORDER BY s.code`, [student.id, student.division_id, subjectIds]);
  return rows.map((x) => ({ ...x, pct: percent(x.attended, x.total) }));
}

// the class teacher sees the full breakdown (mid, university, practical, total, grade); a subject teacher with approved "academics" gets the student's own view
const marksFor = (db, student, viewer = 'staff') => loadResults(db, student.id, { viewer });

/** Approved, unexpired fields this requester may currently see for this student. */
export async function grantedFields(db, requesterId, studentId) {
  const { rows } = await db.query(
    `SELECT fields, expires_at FROM student_info_requests WHERE requester_id=$1 AND student_id=$2 AND status='approved' AND expires_at > now()
     UNION ALL
     SELECT q.fields, q.expires_at FROM division_access_requests q JOIN student_profiles sp ON sp.division_id = q.division_id
      WHERE q.requester_id=$1 AND sp.user_id=$2 AND q.status='approved' AND q.expires_at > now()`, [requesterId, studentId]);
  return { fields: [...new Set(rows.flatMap((r) => r.fields))], expiresAt: rows.map((r) => r.expires_at).sort().at(-1) ?? null };
}

/** Active (approved, unexpired) division-wide approval for this professor. */
export async function divisionGrant(db, requesterId, divisionId) {
  const { rows } = await db.query("SELECT fields, expires_at FROM division_access_requests WHERE requester_id=$1 AND division_id=$2 AND status='approved' AND expires_at > now()", [requesterId, divisionId]);
  return { active: rows.length > 0, fields: [...new Set(rows.flatMap((r) => r.fields))], expiresAt: rows.map((r) => r.expires_at).sort().at(-1) ?? null };
}

/** The student record as this user is entitled to see it — nothing more is ever put in the response. */
export async function dossier(db, user, studentId) {
  const { level, student: s } = await accessFor(db, user, studentId);
  const classSubjects = (await db.query('SELECT id FROM subjects WHERE dept_id=$1 AND semester=$2', [s.dept_id, s.semester])).rows.map((x) => x.id);
  const out = {
    access: level,
    student: { id: s.id, fullName: s.full_name, enrollmentNo: s.enrollment_no, deptCode: s.dept_code, semester: s.semester, division: s.division_id ? { id: s.division_id, name: s.division_name } : null, classTeacher: s.mentor_name ?? null },
  };
  if (level === 'teacher' || level === 'guest') {
    // a subject teacher sees attendance only in the subjects they teach this student; an approved visitor sees the whole class's attendance
    const mine = level === 'guest' ? classSubjects : (await db.query('SELECT subject_id FROM subject_teachers WHERE division_id=$1 AND professor_id=$2', [s.division_id, user.id])).rows.map((x) => x.subject_id);
    out.attendance = await attendanceBySubject(db, s, mine);
    const g = await grantedFields(db, user.id, studentId);
    out.granted = g.fields; out.grantExpiresAt = g.expiresAt;
    const pend = (await db.query("SELECT id, fields, reason, created_at FROM student_info_requests WHERE requester_id=$1 AND student_id=$2 AND status='pending'", [user.id, studentId])).rows[0];
    out.pendingRequest = pend ?? null;
    if (g.fields.includes('contact')) out.contact = { phone: s.phone, email: s.email };
    if (g.fields.includes('guardian')) out.guardian = { name: s.guardian_name, phone: s.guardian_phone };
    if (g.fields.includes('address')) out.address = s.address;
    if (g.fields.includes('photo')) out.photoUrl = s.photo_url;
    if (g.fields.includes('academics')) { out.attendance = await attendanceBySubject(db, s, classSubjects); out.marks = await marksFor(db, s, 'student'); }
    return out;
  }
  // mentor or admin: the whole picture
  out.granted = FIELDS;
  out.contact = { phone: s.phone, email: s.email };
  out.guardian = { name: s.guardian_name, phone: s.guardian_phone };
  out.address = s.address; out.photoUrl = s.photo_url;
  out.personal = { dob: s.dob, bloodGroup: s.blood_group };
  out.attendance = await attendanceBySubject(db, s, classSubjects);
  out.marks = await marksFor(db, s);
  out.fees = (await db.query('SELECT COALESCE(sum(amount - paid_amount),0) AS outstanding FROM fee_invoices WHERE student_id=$1', [studentId])).rows[0];
  return out;
}

/* ------------------------------ information requests ------------------------------ */
export async function createRequest(db, user, { studentId, fields, reason }) {
  const { level, student } = await accessFor(db, user, studentId);
  if (level === 'mentor') throw badRequest('You are this student’s class teacher — you already have full access');
  if (level === 'admin') throw badRequest('Administrators already have full access');
  if (!student.mentor_id) throw conflict('This division has no class teacher yet — ask the administrator to assign one', 'NO_MENTOR');
  const f = [...new Set(fields)];
  if (!f.length || f.some((x) => !FIELDS.includes(x))) throw badRequest('Choose what you need: ' + FIELDS.join(', '));
  try {
    const { rows } = await db.query('INSERT INTO student_info_requests (requester_id, student_id, division_id, fields, reason) VALUES ($1,$2,$3,$4,$5) RETURNING id', [user.id, studentId, student.division_id, f, reason.trim()]);
    return { id: rows[0].id };
  } catch (e) { if (e.code === '23505') throw conflict('You already have a pending request for this student', 'DUPLICATE'); throw e; }
}

const REQ_SQL = `SELECT r.id, r.fields, r.reason, r.status, r.created_at, r.decided_at, r.expires_at, r.decision_note,
                        ru.full_name AS requester_name, su.full_name AS student_name, sp.enrollment_no, dv.name AS division_name, d.code AS dept_code, dv.semester, mu.full_name AS mentor_name
                   FROM student_info_requests r JOIN users ru ON ru.id = r.requester_id JOIN users su ON su.id = r.student_id JOIN student_profiles sp ON sp.user_id = r.student_id
                   LEFT JOIN divisions dv ON dv.id = r.division_id LEFT JOIN departments d ON d.id = dv.dept_id LEFT JOIN users mu ON mu.id = dv.mentor_id`;
export const myRequests = async (db, userId) => (await db.query(`${REQ_SQL} WHERE r.requester_id=$1 ORDER BY r.created_at DESC LIMIT 100`, [userId])).rows;
/** Requests waiting on this class teacher (admin: everyone's). */
export const inbox = async (db, user) => (await db.query(`${REQ_SQL} WHERE r.status='pending' AND ($1::boolean OR dv.mentor_id=$2) ORDER BY r.created_at`, [user.role === 'admin', user.id])).rows;
/** Currently active approvals in this class teacher's divisions (so they can be revoked). */
export const shared = async (db, user) => (await db.query(`${REQ_SQL} WHERE r.status='approved' AND r.expires_at > now() AND ($1::boolean OR dv.mentor_id=$2) ORDER BY r.expires_at`, [user.role === 'admin', user.id])).rows;

export async function decide(db, user, id, { approve, days = 7, note = null }) {
  const { rows } = await db.query(
    `UPDATE student_info_requests r SET status=$3, decided_by=$2, decided_at=now(), decision_note=$4, expires_at = CASE WHEN $3='approved' THEN now() + ($5 || ' days')::interval END
       FROM divisions dv WHERE r.id=$1 AND r.status='pending' AND dv.id=r.division_id AND ($6::boolean OR dv.mentor_id=$2) RETURNING r.id, r.requester_id, r.student_id`,
    [id, user.id, approve ? 'approved' : 'denied', note, String(days), user.role === 'admin']);
  if (!rows[0]) throw notFound('Request not found, already decided, or not for your division'); // same answer for "not yours" — no probing
  return rows[0];
}
export async function revoke(db, user, id) {
  const { rows } = await db.query(
    `UPDATE student_info_requests r SET status='revoked', decided_by=$2, decided_at=now() FROM divisions dv
      WHERE r.id=$1 AND r.status='approved' AND dv.id=r.division_id AND ($3::boolean OR dv.mentor_id=$2) RETURNING r.id`, [id, user.id, user.role === 'admin']);
  if (!rows[0]) throw notFound('Active approval not found for your division');
  return rows[0];
}

/* ------------------------------ division-wide requests (professor → another division's class teacher) ------------------------------ */
/** Every division, with its class teacher and what this professor's request status is. */
export async function divisionDirectory(db, user) {
  const { rows } = await db.query(
    `SELECT dv.id, dv.name, dv.semester, d.code AS dept_code, dv.mentor_id, mu.full_name AS mentor_name,
            (SELECT count(*) FROM student_profiles sp WHERE sp.division_id = dv.id)::int AS students
       FROM divisions dv JOIN departments d ON d.id = dv.dept_id LEFT JOIN users mu ON mu.id = dv.mentor_id
      WHERE dv.mentor_id IS DISTINCT FROM $1 ORDER BY d.code, dv.semester, dv.name`, [user.id]);
  const mine = (await db.query(
    `SELECT DISTINCT ON (division_id) division_id, status, fields, expires_at FROM division_access_requests
      WHERE requester_id = $1 AND (status = 'pending' OR (status = 'approved' AND expires_at > now())) ORDER BY division_id, (status = 'pending') DESC, created_at DESC`, [user.id])).rows;
  const by = new Map(mine.map((x) => [x.division_id, x]));
  return rows.map((d) => ({ ...d, request: by.get(d.id) ? { status: by.get(d.id).status, fields: by.get(d.id).fields, expiresAt: by.get(d.id).expires_at } : null }));
}

export async function createDivisionRequest(db, user, { divisionId, fields, reason }) {
  if (user.role === 'admin') throw badRequest('Administrators already have full access');
  const dv = (await db.query('SELECT id, mentor_id FROM divisions WHERE id=$1', [divisionId])).rows[0];
  if (!dv) throw notFound('Division not found');
  if (!dv.mentor_id) throw conflict('This division has no class teacher yet — ask the administrator to assign one', 'NO_MENTOR');
  if (dv.mentor_id === user.id) throw badRequest('You are this division’s class teacher — you already have full access');
  const f = [...new Set(fields)];
  if (f.some((x) => !FIELDS.includes(x))) throw badRequest('Unknown field requested');
  try {
    const { rows } = await db.query('INSERT INTO division_access_requests (requester_id, division_id, fields, reason) VALUES ($1,$2,$3,$4) RETURNING id', [user.id, divisionId, f, reason.trim()]);
    return { id: rows[0].id, mentorId: dv.mentor_id };
  } catch (e) { if (e.code === '23505') throw conflict('You already have a pending request for this division', 'DUPLICATE'); throw e; }
}

const DIV_REQ_SQL = `SELECT r.id, r.fields, r.reason, r.status, r.created_at, r.decided_at, r.expires_at, r.decision_note,
                            ru.full_name AS requester_name, dv.name AS division_name, d.code AS dept_code, dv.semester, mu.full_name AS mentor_name,
                            (SELECT count(*) FROM student_profiles sp WHERE sp.division_id = dv.id)::int AS students
                       FROM division_access_requests r JOIN users ru ON ru.id = r.requester_id JOIN divisions dv ON dv.id = r.division_id
                       JOIN departments d ON d.id = dv.dept_id LEFT JOIN users mu ON mu.id = dv.mentor_id`;
export const myDivisionRequests = async (db, userId) => (await db.query(`${DIV_REQ_SQL} WHERE r.requester_id=$1 ORDER BY r.created_at DESC LIMIT 100`, [userId])).rows;
export const divisionInbox = async (db, user) => (await db.query(`${DIV_REQ_SQL} WHERE r.status='pending' AND ($1::boolean OR dv.mentor_id=$2) ORDER BY r.created_at`, [user.role === 'admin', user.id])).rows;
export const divisionShared = async (db, user) => (await db.query(`${DIV_REQ_SQL} WHERE r.status='approved' AND r.expires_at > now() AND ($1::boolean OR dv.mentor_id=$2) ORDER BY r.expires_at`, [user.role === 'admin', user.id])).rows;

/** The class teacher approves (optionally narrowing what was asked for) or declines. Another teacher's division answers "not found". */
export async function decideDivision(db, user, id, { approve, days = 7, note = null, fields = null }) {
  const cur = (await db.query(
    `SELECT r.fields FROM division_access_requests r JOIN divisions dv ON dv.id = r.division_id
      WHERE r.id=$1 AND r.status='pending' AND ($3::boolean OR dv.mentor_id=$2)`, [id, user.id, user.role === 'admin'])).rows[0];
  if (!cur) throw notFound('Request not found, already decided, or not for your division');
  if (fields && fields.some((x) => !cur.fields.includes(x))) throw badRequest('You can only share what was asked for');
  const { rows } = await db.query(
    `UPDATE division_access_requests SET status=$3, decided_by=$2, decided_at=now(), decision_note=$4, fields=$6,
            expires_at = CASE WHEN $3='approved' THEN now() + ($5 || ' days')::interval END
      WHERE id=$1 AND status='pending' RETURNING id, requester_id, division_id`,
    [id, user.id, approve ? 'approved' : 'denied', note, String(days), fields ?? cur.fields]);
  if (!rows[0]) throw notFound('Request not found, already decided, or not for your division');
  return rows[0];
}
export async function revokeDivision(db, user, id) {
  const { rows } = await db.query(
    `UPDATE division_access_requests r SET status='revoked', decided_by=$2, decided_at=now() FROM divisions dv
      WHERE r.id=$1 AND r.status='approved' AND dv.id=r.division_id AND ($3::boolean OR dv.mentor_id=$2) RETURNING r.id`, [id, user.id, user.role === 'admin']);
  if (!rows[0]) throw notFound('Active approval not found for your division');
  return rows[0];
}

/** Students of a division: everything for its class teacher / admin; names, enrolment and attendance (plus approved fields) for an approved visitor. */
export async function divisionStudents(db, user, divisionId) {
  const dv = (await db.query('SELECT id, name, mentor_id FROM divisions WHERE id=$1', [divisionId])).rows[0];
  if (!dv) throw notFound('Division not found');
  const full = user.role === 'admin' || dv.mentor_id === user.id;
  const g = full ? { active: true, fields: FIELDS, expiresAt: null } : await divisionGrant(db, user.id, divisionId);
  if (!g.active) throw notFound('Division not found'); // not yours and not approved = does not exist for you
  const { rows } = await db.query(
    `SELECT u.id, u.full_name, sp.enrollment_no, u.phone, sp.guardian_phone,
            count(r.*) FILTER (WHERE r.status IN ('P','L'))::int AS attended, count(r.*)::int AS total
       FROM student_profiles sp JOIN users u ON u.id=sp.user_id LEFT JOIN attendance_records r ON r.student_id=sp.user_id
      WHERE sp.division_id=$1 GROUP BY u.id, sp.enrollment_no, sp.guardian_phone ORDER BY sp.enrollment_no`, [dv.id]);
  return {
    division: { id: dv.id, name: dv.name }, access: full ? (user.role === 'admin' ? 'admin' : 'mentor') : 'guest', grantExpiresAt: g.expiresAt, granted: g.fields,
    students: rows.map((x) => ({ id: x.id, full_name: x.full_name, enrollment_no: x.enrollment_no, attended: x.attended, total: x.total, attendancePct: percent(x.attended, x.total),
      phone: g.fields.includes('contact') ? x.phone : null, guardian_phone: g.fields.includes('guardian') ? x.guardian_phone : null })),
  };
}
