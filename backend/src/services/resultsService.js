// What a student (or, with more detail, their class teacher) sees as "results".
//
//   Student:  Mid-Sem marks (e.g. 15 / 30), University marks (e.g. 52 / 70, optional) and the FINAL GRADE.
//             The practical marks — and, by default, the 150 total — are never sent; they only feed the grade.
//   Staff:    the same plus the practical component and the total, for the class teacher / admin.
// A grade is produced only when every component exam of the subject is published AND marked.
import { subjectResult, gradedGpa, summarizeSemester, cumulative, COMPONENT_OF_KIND } from '../lib/grading.js';
import { getGrading } from './themeService.js';

/** Bands for the legend, in marks and in percent of the total (150 marks = 100 %). */
export function bandsOf(scale, totalMarks) {
  const sorted = [...scale].sort((a, b) => b.min - a.min);
  const pct = (m) => Math.round((m / totalMarks) * 1000) / 10;
  return sorted.map((b, i) => {
    const to = i === 0 ? totalMarks : (Number.isInteger(sorted[i - 1].min) ? sorted[i - 1].min - 1 : sorted[i - 1].min);
    const fromPct = pct(b.min);
    const toPct = i === 0 ? 100 : (Number.isInteger(sorted[i - 1].min) && Number.isInteger(pct(sorted[i - 1].min)) ? pct(sorted[i - 1].min) - 1 : pct(sorted[i - 1].min));
    return { grade: b.grade, points: b.points, from: b.min, to, fromPct, toPct };
  });
}

export async function loadResults(db, studentId, { viewer = 'student', history = false } = {}) {
  const grading = await getGrading();
  // history = also subjects of earlier semesters the student has marks for (used by the statement of marks)
  const { rows } = await db.query(
    `SELECT s.id AS subject_id, s.code, s.name, s.credits, s.semester, e.id AS exam_id, e.name AS exam_name, e.kind, e.exam_date, e.max_marks, e.published, m.marks
       FROM subjects s JOIN exams e ON e.subject_id = s.id LEFT JOIN marks m ON m.exam_id = e.id AND m.student_id = $1
      WHERE s.id IN (SELECT subject_id FROM subject_roster WHERE student_id = $1
                     ${history ? 'UNION SELECT e2.subject_id FROM marks m2 JOIN exams e2 ON e2.id = m2.exam_id WHERE m2.student_id = $1' : ''})
      ORDER BY s.code, e.exam_date, e.id`, [studentId]);
  const by = new Map();
  for (const x of rows) {
    if (!by.has(x.subject_id)) by.set(x.subject_id, { id: x.subject_id, code: x.code, name: x.name, credits: Number(x.credits), semester: x.semester, exams: [] });
    by.get(x.subject_id).exams.push({ name: x.exam_name, kind: x.kind, date: x.exam_date, max: Number(x.max_marks), marks: x.marks, published: x.published });
  }
  const staff = viewer !== 'student';
  const subjects = [];
  for (const s of by.values()) {
    if (!s.exams.some((e) => e.published)) continue; // nothing released for this subject yet
    const comp = s.exams.filter((e) => COMPONENT_OF_KIND[e.kind]);
    const allPublished = comp.length > 0 && comp.every((e) => e.published);
    const res = subjectResult(comp, grading);
    const graded = allPublished && res.complete;
    const get = (kind) => s.exams.find((e) => e.kind === kind && e.published && e.marks != null);
    const out = {
      subjectId: s.id, code: s.code, name: s.name, credits: s.credits, semester: s.semester,
      heldOn: (s.exams.find((e) => e.kind === 'endsem' && e.published) || {}).date || null,
      mid: get('midterm') ? { obtained: get('midterm').marks, max: get('midterm').max } : null,
      university: get('endsem') && (grading.showUniversityMarks || staff) ? { obtained: get('endsem').marks, max: get('endsem').max } : null,
      others: s.exams.filter((e) => !COMPONENT_OF_KIND[e.kind] && e.published && e.marks != null).map((e) => ({ name: e.name, obtained: e.marks, max: e.max })),
      grade: graded ? res.grade : null, points: graded ? res.points : null,
      status: graded ? 'graded' : allPublished ? 'pending' : 'awaiting', // pending = marks still being entered; awaiting = not released yet
    };
    if (staff) { // class teacher / admin: the full breakdown including the practical
      const pr = s.exams.find((e) => e.kind === 'practical');
      out.practical = pr && pr.marks != null ? { obtained: pr.marks, max: pr.max } : null;
      out.total = res.complete ? res.total : null; out.score = res.score;
    } else if (grading.showTotal && graded) out.total = res.total;
    subjects.push(out);
  }
  return { gpa: gradedGpa(subjects.map((x) => ({ credits: x.credits, points: x.points }))), subjects, bands: bandsOf(grading.scale, grading.totalMarks), totalMarks: grading.totalMarks, structure: staff ? grading.structure : undefined };
}

const ymd = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

/**
 * Statement of marks / grade for a student: one block per semester (university layout) with the graded subjects,
 * SPI, cumulative CPI up to that semester and a separate Mid-Semester section. Practical marks are never included.
 */
export async function transcript(db, studentId, { viewer = 'student' } = {}) {
  const staff = viewer !== 'student';
  const grading = await getGrading();
  const { rows: [p] } = await db.query(
    `SELECT u.full_name, u.photo_url, sp.enrollment_no, sp.semester, sp.batch_year, d.code AS dept_code, d.name AS dept_name,
            pr.name AS program, dv.name AS division
       FROM users u JOIN student_profiles sp ON sp.user_id = u.id JOIN departments d ON d.id = sp.dept_id
       LEFT JOIN programs pr ON pr.id = sp.program_id LEFT JOIN divisions dv ON dv.id = sp.division_id
      WHERE u.id = $1`, [studentId]);
  const res = await loadResults(db, studentId, { viewer, history: true });
  const midRows = await db.query(
    `SELECT s.id, e.max_marks, m.marks FROM exams e JOIN subjects s ON s.id = e.subject_id
       JOIN marks m ON m.exam_id = e.id AND m.student_id = $1 WHERE e.kind = 'midterm' AND e.published`, [studentId]);
  const midBySubject = new Map(midRows.rows.map((r) => [r.id, r]));
  const sems = new Map();
  for (const s of res.subjects) {
    if (!sems.has(s.semester)) sems.set(s.semester, []);
    sems.get(s.semester).push(s);
  }
  const ordered = [...sems.keys()].sort((a, b) => a - b);
  const summaries = [];
  const semesters = ordered.map((sem) => {
    const list = sems.get(sem);
    const summary = summarizeSemester(list.map((x) => ({ credits: x.credits, points: x.points })));
    summaries.push(summary);
    let held = list.map((x) => x.heldOn).filter(Boolean).map(ymd).sort().pop() || null;
    // demo exams are shared by all batches: never show an exam month from before this student was admitted
    if (held && p?.batch_year && held < `${p.batch_year}-07-01`) held = sem % 2 ? `${p.batch_year + (sem - 1) / 2}-11-15` : `${p.batch_year + sem / 2}-05-15`;
    const mid = list.filter((x) => x.mid).map((x) => ({ code: x.code, name: x.name, obtained: x.mid.obtained, max: x.mid.max }));
    return {
      semester: sem, heldOn: held,
      subjects: list.map((x) => ({ subjectId: x.subjectId, code: x.code, name: x.name, credits: x.credits, grade: x.grade, points: x.points, status: x.status,
        // class teacher / admin only: the full breakdown behind the grade
        ...(staff && { mid: x.mid, university: x.university, practical: x.practical, total: x.total, score: x.score }) })),
      summary, cumulative: cumulative(summaries),
      mid: { subjects: mid, obtained: mid.reduce((a, x) => a + Number(x.obtained), 0), max: mid.reduce((a, x) => a + Number(x.max), 0) },
    };
  });
  return {
    student: p ? { name: p.full_name, enrollmentNo: p.enrollment_no, programme: p.program || p.dept_name, department: p.dept_code, semester: p.semester, batchYear: p.batch_year, division: p.division, photoUrl: p.photo_url } : null,
    semesters, bands: res.bands, totalMarks: res.totalMarks, issuedOn: new Date().toISOString().slice(0, 10),
  };
}
