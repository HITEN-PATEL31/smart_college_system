// Semesters of a department's programme, the subjects linked to each, and elective (choice) groups.
//   admin   : create semesters, link subjects (core or into an elective group), manage groups
//   student : choose `pick_count` subjects from each open elective group of their own semester
import { badRequest, conflict, notFound } from '../utils.js';

const LOCK_TT = "SELECT pg_advisory_xact_lock(hashtext('timetable'))";

export async function overview(db, deptId) {
  const { rows } = await db.query(
    `SELECT p.id, p.dept_id, d.code AS dept_code, p.semester, p.title,
            (SELECT count(*) FROM subjects s WHERE s.dept_id = p.dept_id AND s.semester = p.semester)::int AS subjects,
            (SELECT COALESCE(sum(s.credits), 0) FROM subjects s WHERE s.dept_id = p.dept_id AND s.semester = p.semester AND s.kind = 'core') AS core_credits,
            (SELECT count(*) FROM elective_groups g WHERE g.dept_id = p.dept_id AND g.semester = p.semester)::int AS groups,
            (SELECT count(*) FROM student_profiles sp WHERE sp.dept_id = p.dept_id AND sp.semester = p.semester)::int AS students
       FROM semester_plans p JOIN departments d ON d.id = p.dept_id WHERE ($1::int IS NULL OR p.dept_id = $1) ORDER BY d.code, p.semester`, [deptId ?? null]);
  return rows.map((r) => ({ ...r, core_credits: Number(r.core_credits) }));
}

export async function createSemesters(db, { deptId, from, to }) {
  if (to < from) throw badRequest('“To” must not be before “From”');
  const d = await db.query('SELECT 1 FROM departments WHERE id=$1', [deptId]);
  if (!d.rowCount) throw notFound('Department not found');
  const { rowCount } = await db.query('INSERT INTO semester_plans (dept_id, semester) SELECT $1, g FROM generate_series($2::int, $3::int) g ON CONFLICT DO NOTHING', [deptId, from, to]);
  return { created: rowCount, total: to - from + 1 };
}

export async function deleteSemester(db, id) {
  const p = (await db.query('SELECT * FROM semester_plans WHERE id=$1', [id])).rows[0];
  if (!p) throw notFound('Semester not found');
  const used = (await db.query(
    `SELECT (SELECT count(*) FROM subjects WHERE dept_id=$1 AND semester=$2) AS s, (SELECT count(*) FROM student_profiles WHERE dept_id=$1 AND semester=$2) AS st,
            (SELECT count(*) FROM elective_groups WHERE dept_id=$1 AND semester=$2) AS g`, [p.dept_id, p.semester])).rows[0];
  if (+used.s || +used.st || +used.g) throw conflict('This semester still has subjects, elective groups or students — move or remove them first', 'SEMESTER_IN_USE');
  await db.query('DELETE FROM semester_plans WHERE id=$1', [id]);
}

export async function detail(db, id) {
  const p = (await db.query('SELECT p.*, d.code AS dept_code, d.name AS dept_name FROM semester_plans p JOIN departments d ON d.id = p.dept_id WHERE p.id=$1', [id])).rows[0];
  if (!p) throw notFound('Semester not found');
  const subjects = (await db.query(
    `SELECT s.id, s.code, s.name, s.credits, s.kind, s.group_id, s.max_seats, s.weekly_periods, s.syllabus_url, s.l_hours, s.t_hours, s.p_hours, u.full_name AS professor,
            (SELECT count(*) FROM registrations r WHERE r.subject_id = s.id AND r.status = 'registered')::int AS chosen
       FROM subjects s LEFT JOIN users u ON u.id = s.professor_id WHERE s.dept_id=$1 AND s.semester=$2 ORDER BY s.code`, [p.dept_id, p.semester])).rows.map((x) => ({ ...x, credits: Number(x.credits) }));
  const groups = (await db.query('SELECT id, name, pick_count, open FROM elective_groups WHERE dept_id=$1 AND semester=$2 ORDER BY name', [p.dept_id, p.semester])).rows;
  const available = (await db.query(
    'SELECT id, code, name, credits, semester FROM subjects WHERE dept_id=$1 AND semester <> $2 ORDER BY semester, code', [p.dept_id, p.semester])).rows.map((x) => ({ ...x, credits: Number(x.credits) }));
  const students = (await db.query('SELECT count(*)::int AS n FROM student_profiles WHERE dept_id=$1 AND semester=$2', [p.dept_id, p.semester])).rows[0].n;
  return {
    id: p.id, deptId: p.dept_id, deptCode: p.dept_code, deptName: p.dept_name, semester: p.semester, students,
    core: subjects.filter((x) => x.kind === 'core'),
    groups: groups.map((g) => ({ ...g, options: subjects.filter((x) => x.group_id === g.id) })),
    ungroupedElectives: subjects.filter((x) => x.kind === 'elective' && !x.group_id),
    available,
  };
}

async function groupOf(c, planId, groupId) {
  const g = (await c.query('SELECT g.* FROM elective_groups g JOIN semester_plans p ON p.dept_id=g.dept_id AND p.semester=g.semester WHERE g.id=$1 AND p.id=$2', [groupId, planId])).rows[0];
  if (!g) throw notFound('Elective group not found in this semester');
  return g;
}

export async function createGroup(c, planId, { name, pickCount }) {
  const p = (await c.query('SELECT * FROM semester_plans WHERE id=$1', [planId])).rows[0];
  if (!p) throw notFound('Semester not found');
  try {
    return (await c.query('INSERT INTO elective_groups (dept_id, semester, name, pick_count) VALUES ($1,$2,$3,$4) RETURNING *', [p.dept_id, p.semester, name, pickCount])).rows[0];
  } catch (e) { if (e.code === '23505') throw conflict('This semester already has an elective group with that name', 'DUPLICATE'); throw e; }
}

export async function updateGroup(c, planId, groupId, patch) {
  const g = await groupOf(c, planId, groupId);
  const opts = (await c.query('SELECT count(*)::int AS n FROM subjects WHERE group_id=$1', [groupId])).rows[0].n;
  const pick = patch.pickCount ?? g.pick_count;
  if (opts > 0 && pick > opts) throw badRequest(`Students pick ${pick} but the group only has ${opts} subject${opts > 1 ? 's' : ''}`);
  if (pick < g.pick_count) { // asking for fewer: nobody may already hold more than that
    const most = (await c.query("SELECT COALESCE(max(n), 0)::int AS m FROM (SELECT count(*) AS n FROM registrations r JOIN subjects s ON s.id=r.subject_id WHERE s.group_id=$1 AND r.status='registered' GROUP BY r.student_id) x", [groupId])).rows[0].m;
    if (most > pick) throw conflict(`Some students already chose ${most} subjects from this group — they would have to be reduced first`, 'GROUP_IN_USE');
  }
  try {
    return (await c.query('UPDATE elective_groups SET name=$2, pick_count=$3, open=$4 WHERE id=$1 RETURNING *', [groupId, patch.name ?? g.name, pick, patch.open ?? g.open])).rows[0];
  } catch (e) { if (e.code === '23505') throw conflict('This semester already has an elective group with that name', 'DUPLICATE'); throw e; }
}

export async function deleteGroup(c, planId, groupId) {
  await groupOf(c, planId, groupId);
  const chosen = (await c.query("SELECT count(*)::int AS n FROM registrations r JOIN subjects s ON s.id=r.subject_id WHERE s.group_id=$1 AND r.status='registered'", [groupId])).rows[0].n;
  if (chosen) throw conflict(`${chosen} student choice${chosen > 1 ? 's' : ''} exist — close the group instead of deleting it`, 'GROUP_IN_USE');
  await c.query("UPDATE subjects SET group_id=NULL, kind='core', max_seats=NULL WHERE group_id=$1", [groupId]);
  await c.query('DELETE FROM elective_groups WHERE id=$1', [groupId]);
}

/**
 * Link an existing subject (created in the Subjects tab) to this semester: as a compulsory subject (groupId null)
 * or as one of the options of an elective group. A subject of another semester is moved here — refused when it already has marks or attendance.
 */
export async function linkSubject(c, planId, { subjectId, groupId = null, maxSeats = null }) {
  await c.query(LOCK_TT);
  const p = (await c.query('SELECT * FROM semester_plans WHERE id=$1', [planId])).rows[0];
  if (!p) throw notFound('Semester not found');
  const s = (await c.query('SELECT * FROM subjects WHERE id=$1 FOR UPDATE', [subjectId])).rows[0];
  if (!s) throw notFound('Subject not found');
  if (s.dept_id !== p.dept_id) throw badRequest('That subject belongs to another department');
  if (groupId) await groupOf(c, planId, groupId);
  const moving = s.semester !== p.semester;
  if (moving) {
    const used = (await c.query(
      `SELECT (SELECT count(*) FROM marks m JOIN exams e ON e.id=m.exam_id WHERE e.subject_id=$1) AS marks, (SELECT count(*) FROM attendance_sessions WHERE subject_id=$1) AS att`, [subjectId])).rows[0];
    if (+used.marks || +used.att) throw conflict(`${s.code} already has marks or attendance in semester ${s.semester}, so it cannot be moved`, 'SUBJECT_HAS_RECORDS');
    await c.query('DELETE FROM timetable_slots WHERE subject_id=$1', [subjectId]);
    await c.query('DELETE FROM subject_division_professors WHERE subject_id=$1', [subjectId]);
  }
  if (moving || (s.kind === 'elective') !== !!groupId) await c.query('DELETE FROM registrations WHERE subject_id=$1', [subjectId]); // choices belonged to the old arrangement
  const kind = groupId ? 'elective' : 'core';
  const out = (await c.query('UPDATE subjects SET semester=$2, kind=$3, group_id=$4, max_seats=$5, weekly_periods = CASE WHEN $3=\'elective\' THEN 0 ELSE weekly_periods END WHERE id=$1 RETURNING id, code, semester, kind, group_id, max_seats',
    [subjectId, p.semester, kind, groupId, groupId ? maxSeats : null])).rows[0];
  return { ...out, moved: moving };
}

/* ------------------------------------ student choice ------------------------------------ */
export async function studentElectives(db, studentId) {
  const sp = (await db.query('SELECT dept_id, semester FROM student_profiles WHERE user_id=$1', [studentId])).rows[0];
  if (!sp) throw notFound('Student not found');
  const groups = (await db.query('SELECT id, name, pick_count, open FROM elective_groups WHERE dept_id=$1 AND semester=$2 ORDER BY name', [sp.dept_id, sp.semester])).rows;
  const subs = (await db.query(
    `SELECT s.id, s.code, s.name, s.credits, s.group_id, s.max_seats, s.syllabus_url, s.l_hours, s.t_hours, s.p_hours, u.full_name AS professor,
            (SELECT count(*) FROM registrations r WHERE r.subject_id = s.id AND r.status = 'registered')::int AS taken,
            EXISTS (SELECT 1 FROM registrations r WHERE r.subject_id = s.id AND r.student_id = $3 AND r.status = 'registered') AS mine
       FROM subjects s LEFT JOIN users u ON u.id = s.professor_id WHERE s.dept_id=$1 AND s.semester=$2 AND s.group_id IS NOT NULL ORDER BY s.code`, [sp.dept_id, sp.semester, studentId])).rows;
  const coreRows = (await db.query("SELECT code, name, credits, syllabus_url, l_hours, t_hours, p_hours FROM subjects WHERE dept_id=$1 AND semester=$2 AND kind='core' ORDER BY code", [sp.dept_id, sp.semester])).rows.map((x) => ({ ...x, credits: Number(x.credits) }));
  const core = { n: coreRows.length, c: coreRows.reduce((a, x) => a + x.credits, 0) };
  return {
    semester: sp.semester, core: { subjects: core.n, credits: core.c, list: coreRows },
    groups: groups.map((g) => {
      const options = subs.filter((x) => x.group_id === g.id).map((x) => ({ id: x.id, code: x.code, name: x.name, credits: Number(x.credits), professor: x.professor, syllabusUrl: x.syllabus_url, l: x.l_hours, t: x.t_hours, p: x.p_hours, seats: x.max_seats, left: x.max_seats == null ? null : Math.max(0, x.max_seats - x.taken), mine: x.mine }));
      return { ...g, options, chosen: options.filter((o) => o.mine).length, complete: options.filter((o) => o.mine).length === Math.min(g.pick_count, options.length) };
    }),
  };
}

export async function chooseElectives(c, studentId, { groupId, subjectIds }) {
  const sp = (await c.query('SELECT dept_id, semester FROM student_profiles WHERE user_id=$1', [studentId])).rows[0];
  if (!sp) throw notFound('Student not found');
  await c.query("SELECT pg_advisory_xact_lock(hashtext('elective:' || $1::text))", [groupId]);
  const g = (await c.query('SELECT * FROM elective_groups WHERE id=$1 AND dept_id=$2 AND semester=$3', [groupId, sp.dept_id, sp.semester])).rows[0];
  if (!g) throw notFound('This choice is not part of your semester');
  if (!g.open) throw conflict('Choosing is closed for this group — ask the administrator', 'GROUP_CLOSED');
  const ids = [...new Set(subjectIds)];
  const options = (await c.query('SELECT id, code, max_seats FROM subjects WHERE group_id=$1', [groupId])).rows;
  const need = Math.min(g.pick_count, options.length);
  if (ids.length !== need) throw badRequest(`Choose exactly ${need} subject${need > 1 ? 's' : ''} from “${g.name}”`);
  if (ids.some((id) => !options.some((o) => o.id === id))) throw badRequest('Choose only from the subjects listed in this group');
  const mine = (await c.query("SELECT subject_id FROM registrations WHERE student_id=$1 AND status='registered' AND subject_id = ANY($2::int[])", [studentId, options.map((o) => o.id)])).rows.map((x) => x.subject_id);
  const dropped = mine.filter((id) => !ids.includes(id)); const added = ids.filter((id) => !mine.includes(id));
  if (dropped.length) {
    const marked = (await c.query('SELECT 1 FROM marks m JOIN exams e ON e.id=m.exam_id WHERE m.student_id=$1 AND e.subject_id = ANY($2::int[]) LIMIT 1', [studentId, dropped])).rowCount;
    if (marked) throw conflict('You already have marks in a subject you want to drop — it can no longer be changed', 'HAS_MARKS');
  }
  for (const id of added) {
    const o = options.find((x) => x.id === id);
    if (o.max_seats != null) {
      const taken = (await c.query("SELECT count(*)::int AS n FROM registrations WHERE subject_id=$1 AND status='registered'", [id])).rows[0].n;
      if (taken >= o.max_seats) throw conflict(`${o.code} is full`, 'SUBJECT_FULL');
    }
  }
  if (dropped.length) await c.query('DELETE FROM registrations WHERE student_id=$1 AND subject_id = ANY($2::int[])', [studentId, dropped]);
  for (const id of added) await c.query("INSERT INTO registrations (student_id, subject_id, status) VALUES ($1,$2,'registered') ON CONFLICT (student_id, subject_id) DO UPDATE SET status='registered'", [studentId, id]);
  return { chosen: ids, added: added.length, dropped: dropped.length };
}
