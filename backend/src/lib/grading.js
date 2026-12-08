// Result structure: a subject is worth 150 marks = Mid-Sem 30 + University (final) 70 + Practical 50.
// Students see their mid-sem marks and the final GRADE; the practical marks are only used to calculate the grade.
export const DEFAULT_GRADING = {
  totalMarks: 150,
  structure: { mid: 30, university: 70, practical: 50 },
  // 150 marks = 100 %. A mark falls into the highest band whose `min` it reaches: 90 % (135) A+, 80 % (120) A, 70 % (105) A- ...
  scale: [
    { grade: 'A+', min: 135, points: 10 }, { grade: 'A', min: 120, points: 9 }, { grade: 'A-', min: 105, points: 8 },
    { grade: 'B+', min: 90, points: 7 }, { grade: 'B', min: 75, points: 6 }, { grade: 'B-', min: 60, points: 5 }, { grade: 'F', min: 0, points: 0 },
  ],
  showUniversityMarks: false, // university marks are not shown on the marksheet (they only feed the grade)
  showTotal: false,          // show "Total: 128 / 150" (reveals the practical marks by subtraction, so off by default)
};

/** exam kind → component of the 150 */
export const COMPONENT_OF_KIND = { midterm: 'mid', endsem: 'university', practical: 'practical' };

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Highest band whose minimum the score reaches. */
export function gradeFor(score, scale = DEFAULT_GRADING.scale) {
  const sorted = [...scale].sort((a, b) => b.min - a.min);
  const s = Number.isFinite(score) ? r2(score) : -1;
  return sorted.find((b) => s >= b.min) ?? sorted.at(-1);
}

/** Brings a subject whose components add up to something other than `totalMarks` (e.g. no practical: 100) onto the 150 scale. */
export const scaleScore = (obtained, max, totalMarks = DEFAULT_GRADING.totalMarks) => (max > 0 ? r2((obtained / max) * totalMarks) : 0);

/**
 * One subject's result from its exams.
 *   exams: [{ kind, max, marks }]  (marks = null when not entered). Only midterm / endsem / practical count towards the grade.
 * `complete` = every component the subject has is marked; only then is a grade produced.
 */
export function subjectResult(exams, { totalMarks = DEFAULT_GRADING.totalMarks, scale = DEFAULT_GRADING.scale } = {}) {
  const components = {};
  for (const e of exams) {
    const c = COMPONENT_OF_KIND[e.kind];
    if (c) components[c] = { max: Number(e.max), obtained: e.marks == null ? null : Number(e.marks) };
  }
  const present = Object.values(components);
  const complete = present.length > 0 && present.every((c) => c.obtained !== null);
  const max = present.reduce((a, c) => a + c.max, 0);
  const obtained = present.reduce((a, c) => a + (c.obtained ?? 0), 0);
  if (!complete) return { components, complete: false, total: { obtained, max }, score: null, grade: null, points: null };
  const score = scaleScore(obtained, max, totalMarks);
  const g = gradeFor(score, scale);
  return { components, complete: true, total: { obtained: r2(obtained), max }, score, grade: g.grade, points: g.points };
}

/** Credit-weighted GPA (10-point) over graded subjects: items = [{ credits, points }]. */
export function gradedGpa(items) {
  let credits = 0; let weighted = 0;
  for (const it of items) { if (it.points == null || !(it.credits > 0)) continue; credits += it.credits; weighted += it.credits * it.points; }
  return credits ? r2(weighted / credits) : 0;
}

/** Validation used by the settings screen: bands must be unique, start at 0, and the structure must add up. */
export function validateGrading(g) {
  const errs = [];
  const mins = g.scale.map((b) => b.min);
  if (new Set(mins).size !== mins.length) errs.push('Two grades share the same minimum mark');
  if (!mins.includes(0)) errs.push('The lowest grade must start at 0 so every mark gets a grade');
  if (new Set(g.scale.map((b) => b.grade.toLowerCase())).size !== g.scale.length) errs.push('Grade names must be unique');
  if (mins.some((m) => m > g.totalMarks)) errs.push('A grade minimum is above the total marks');
  const sum = g.structure.mid + g.structure.university + g.structure.practical;
  if (sum !== g.totalMarks) errs.push(`Mid-sem + university + practical = ${sum}, but the total is ${g.totalMarks}`);
  return errs;
}

/**
 * Semester summary as printed on a university statement of marks:
 *   Credits = credits of the graded subjects, Earned grade points = Σ credit × grade point, SPI = earned grade points / credits.
 *   items: [{ credits, points }]  (points = null when the subject has no grade yet)
 * result: 'AWAITED' until every subject is graded, then 'FAIL' if any grade has 0 points, otherwise 'PASS'.
 */
export function summarizeSemester(items) {
  const graded = items.filter((i) => i.points != null && i.credits > 0);
  const credits = graded.reduce((a, i) => a + i.credits, 0);
  const earnedPoints = graded.reduce((a, i) => a + i.credits * i.points, 0);
  const earnedCredits = graded.filter((i) => i.points > 0).reduce((a, i) => a + i.credits, 0);
  const allGraded = items.length > 0 && graded.length === items.length;
  return {
    credits, earnedPoints: r2(earnedPoints), earnedCredits, spi: credits ? r2(earnedPoints / credits) : 0,
    result: !allGraded ? 'AWAITED' : graded.some((i) => i.points === 0) ? 'FAIL' : 'PASS',
  };
}

/** Cumulative performance over several semesters' summaries: CPI = total earned grade points / total credits. */
export function cumulative(summaries) {
  const credits = summaries.reduce((a, s) => a + s.credits, 0);
  const earnedPoints = summaries.reduce((a, s) => a + s.earnedPoints, 0);
  return { credits: summaries.reduce((a, s) => a + s.earnedCredits, 0), attemptedCredits: credits, earnedPoints: r2(earnedPoints), cpi: credits ? r2(earnedPoints / credits) : 0 };
}

/** Percentage-style bands (A+ 90–100% … F <40%) expressed on a given total, e.g. for the university sheet scheme. */
export const percentScale = (total = 150) => [['A+', 90, 10], ['A', 80, 9], ['A-', 70, 8], ['B+', 60, 7], ['B', 50, 6], ['B-', 40, 5], ['F', 0, 0]].map(([grade, pct, points]) => ({ grade, min: Math.round((pct / 100) * total), points }));
