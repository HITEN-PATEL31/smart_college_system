// Promotion of one class (department + semester) after its final results: preview → admin decides → apply. Demotion reverses it.
import { badRequest, notFound } from '../utils.js';
import { subjectResult, summarizeSemester, COMPONENT_OF_KIND } from '../lib/grading.js';
import { percent } from '../lib/academics.js';
import { getGrading } from './themeService.js';

export const maxFailed = async (db) => (await db.query('SELECT max_failed FROM promotion_settings')).rows[0]?.max_failed ?? 2;

/** Every class that has students, with the length of its programme. */
export const classes = async (db) => (await db.query(
  `SELECT d.id AS "deptId", d.code AS "deptCode", sp.semester, count(*)::int AS students, count(*) FILTER (WHERE sp.detained)::int AS detained
     FROM student_profiles sp JOIN users u ON u.id = sp.user_id AND u.status = 'active' JOIN departments d ON d.id = sp.dept_id
    WHERE sp.graduated_at IS NULL GROUP BY d.id, d.code, sp.semester ORDER BY d.code, sp.semester`)).rows;

/** Each student of the class with SPI, uncleared failed subjects, missing results and the suggested decision. */
export async function preview(db, deptId, semester) {
  const grading = await getGrading();
  const limit = await maxFailed(db);
  const { rows: students } = await db.query(
    `SELECT u.id, u.full_name, sp.enrollment_no, sp.detained, dv.name AS division, COALESCE(pr.duration_semesters, 8)::int AS duration
       FROM student_profiles sp JOIN users u ON u.id = sp.user_id AND u.status = 'active' LEFT JOIN divisions dv ON dv.id = sp.division_id LEFT JOIN programs pr ON pr.id = sp.program_id
      WHERE sp.dept_id = $1 AND sp.semester = $2 AND sp.graduated_at IS NULL ORDER BY sp.enrollment_no`, [deptId, semester]);
  const ids = students.map((s) => s.id);
  if (!ids.length) return { maxFailed: limit, students: [] };
  // subjects of the running semester (roster) plus every earlier subject the student has marks in
  const { rows } = await db.query(
    `WITH taken AS (
       SELECT student_id, subject_id FROM subject_roster WHERE student_id = ANY($1::uuid[])
       UNION SELECT m.student_id, e.subject_id FROM marks m JOIN exams e ON e.id = m.exam_id WHERE m.student_id = ANY($1::uuid[]))
     SELECT t.student_id, s.id AS subject_id, s.code, s.credits, s.semester, e.kind, e.max_marks, e.published, m.marks
       FROM taken t JOIN subjects s ON s.id = t.subject_id AND s.semester <= $2
       LEFT JOIN exams e ON e.subject_id = s.id LEFT JOIN marks m ON m.exam_id = e.id AND m.student_id = t.student_id`, [ids, semester]);
  const by = new Map();
  for (const x of rows) {
    const mine = by.get(x.student_id) ?? by.set(x.student_id, new Map()).get(x.student_id);
    const sub = mine.get(x.subject_id) ?? mine.set(x.subject_id, { code: x.code, credits: Number(x.credits), semester: x.semester, exams: [] }).get(x.subject_id);
    if (x.kind && COMPONENT_OF_KIND[x.kind]) sub.exams.push({ kind: x.kind, max: Number(x.max_marks), marks: x.marks, published: x.published });
  }
  const att = new Map((await db.query(
    `SELECT r.student_id, count(*) FILTER (WHERE r.status IN ('P','L'))::int AS a, count(*)::int AS t FROM attendance_records r
       JOIN attendance_sessions x ON x.id = r.session_id JOIN subjects s ON s.id = x.subject_id AND s.semester = $2 WHERE r.student_id = ANY($1::uuid[]) GROUP BY r.student_id`, [ids, semester])).rows.map((x) => [x.student_id, percent(x.a, x.t)]));
  const due = new Map((await db.query('SELECT student_id, sum(amount - paid_amount) AS due FROM fee_invoices WHERE student_id = ANY($1::uuid[]) GROUP BY student_id', [ids])).rows.map((x) => [x.student_id, Number(x.due)]));

  return {
    maxFailed: limit,
    students: students.map((s) => {
      const failed = []; const missing = []; const current = [];
      for (const sub of by.get(s.id)?.values() ?? []) {
        const res = subjectResult(sub.exams, grading);
        const graded = res.complete && sub.exams.every((e) => e.published);
        if (sub.semester === semester) { current.push({ credits: sub.credits, points: graded ? res.points : null }); if (!graded) missing.push(sub.code); }
        if (graded && res.points === 0) failed.push(sub.code);
      }
      const noResult = missing.length > 0 || current.length === 0;
      const final = semester >= s.duration;
      const suggested = noResult ? 'wait' : final ? (failed.length ? 'wait' : 'promote') : failed.length > limit ? 'detain' : 'promote';
      return {
        id: s.id, name: s.full_name, enrollmentNo: s.enrollment_no, division: s.division, detained: s.detained, final,
        spi: noResult ? null : summarizeSemester(current).spi, failed: failed.sort(), missing: missing.sort(), suggested,
        attendancePct: att.get(s.id) ?? null, feeDue: due.get(s.id) ?? 0,
      };
    }),
  };
}

const record = (c, o) => c.query(
  'INSERT INTO promotions (student_id, from_semester, to_semester, action, failed, spi, reason, decided_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
  [o.studentId, o.from, o.to, o.action, o.failed ?? [], o.spi ?? null, o.reason || null, o.by]);

/** Move a student to `semester`, keeping the division name (the division is created, with the same class teacher, if the class has none yet). */
async function moveTo(c, studentId, semester) {
  const cur = (await c.query('SELECT sp.dept_id, dv.name, dv.mentor_id FROM student_profiles sp LEFT JOIN divisions dv ON dv.id = sp.division_id WHERE sp.user_id = $1', [studentId])).rows[0];
  let divisionId = null;
  if (cur.name) {
    await c.query('INSERT INTO divisions (dept_id, semester, name, mentor_id) VALUES ($1,$2,$3,$4) ON CONFLICT (dept_id, semester, name) DO NOTHING', [cur.dept_id, semester, cur.name, cur.mentor_id]);
    divisionId = (await c.query('SELECT id FROM divisions WHERE dept_id=$1 AND semester=$2 AND name=$3', [cur.dept_id, semester, cur.name])).rows[0].id;
  }
  await c.query('UPDATE student_profiles SET semester=$2, division_id=$3, detained=false, detained_at=NULL, detained_note=NULL WHERE user_id=$1', [studentId, semester, divisionId]);
}

/** Applies the admin's decisions. Results are recomputed here; going against the suggestion needs a reason. Students not listed stay untouched. */
export async function apply(c, adminId, { deptId, semester, decisions }) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('timetable'))");
  const now = new Map((await preview(c, deptId, semester)).students.map((s) => [s.id, s]));
  const out = { promoted: 0, graduated: 0, detained: 0 };
  for (const d of decisions) {
    const s = now.get(d.studentId);
    if (!s) throw badRequest('A selected student is no longer in this class — reload the list');
    if (d.action !== s.suggested && !d.reason) throw badRequest(`Give a reason for ${s.name}: the results suggest "${s.suggested}"`);
    const base = { studentId: s.id, from: semester, failed: s.failed, spi: s.spi, reason: d.reason, by: adminId };
    if (d.action === 'detain') {
      await c.query('UPDATE student_profiles SET detained=true, detained_at=now(), detained_note=$2 WHERE user_id=$1', [s.id, d.reason || `${s.failed.length} failed subjects`]);
      await record(c, { ...base, to: semester, action: 'detained' }); out.detained += 1;
      continue;
    }
    await c.query(
      `INSERT INTO student_semester_history (student_id, semester, academic_year, division_name, mentor_id)
       SELECT sp.user_id, $2::int, (sp.batch_year + ($2::int - 1) / 2) || '-' || right((sp.batch_year + ($2::int - 1) / 2 + 1)::text, 2), dv.name, dv.mentor_id
         FROM student_profiles sp LEFT JOIN divisions dv ON dv.id = sp.division_id WHERE sp.user_id = $1
       ON CONFLICT (student_id, semester) DO UPDATE SET division_name = EXCLUDED.division_name, mentor_id = EXCLUDED.mentor_id`, [s.id, semester]);
    if (s.final) {
      await c.query('UPDATE student_profiles SET graduated_at=now(), detained=false WHERE user_id=$1', [s.id]);
      await record(c, { ...base, to: semester, action: 'graduated' }); out.graduated += 1;
    } else {
      await moveTo(c, s.id, semester + 1);
      await record(c, { ...base, to: semester + 1, action: 'promoted' }); out.promoted += 1;
    }
  }
  return out;
}

/** Send a student back: a graduate returns to the final semester, anyone else goes one semester down. */
export async function demote(c, adminId, { studentId, reason }) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('timetable'))");
  const s = (await c.query('SELECT semester, graduated_at FROM student_profiles WHERE user_id=$1 FOR UPDATE', [studentId])).rows[0];
  if (!s) throw notFound('Student not found');
  let to = s.semester;
  if (s.graduated_at) await c.query('UPDATE student_profiles SET graduated_at=NULL WHERE user_id=$1', [studentId]);
  else {
    if (s.semester <= 1) throw badRequest('A semester 1 student cannot be demoted');
    to = s.semester - 1;
    await moveTo(c, studentId, to);
  }
  await c.query('DELETE FROM student_semester_history WHERE student_id=$1 AND semester >= $2', [studentId, to]);
  await record(c, { studentId, from: s.semester, to, action: 'demoted', reason, by: adminId });
  return { semester: to };
}

export const recent = async (db, deptId) => (await db.query(
  `SELECT p.id, p.student_id, p.from_semester, p.to_semester, p.action, p.failed, p.reason, p.created_at, u.full_name, sp.enrollment_no, sp.semester AS current_semester
     FROM promotions p JOIN users u ON u.id = p.student_id JOIN student_profiles sp ON sp.user_id = p.student_id
    WHERE ($1::int IS NULL OR sp.dept_id = $1) ORDER BY p.id DESC LIMIT 200`, [deptId ?? null])).rows;
