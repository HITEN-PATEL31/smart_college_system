import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_GRADING, gradeFor, scaleScore, subjectResult, gradedGpa, validateGrading, summarizeSemester, cumulative, percentScale } from '../src/lib/grading.js';

const exams = (mid, uni, prac) => [{ kind: 'midterm', max: 30, marks: mid }, { kind: 'endsem', max: 70, marks: uni }, ...(prac === undefined ? [] : [{ kind: 'practical', max: 50, marks: prac }])];

describe('150-mark structure and grade bands', () => {
  test('structure adds up to 150', () => {
    const s = DEFAULT_GRADING.structure; assert.equal(s.mid + s.university + s.practical, DEFAULT_GRADING.totalMarks);
  });
  test('150 marks = 100 %: 135+ (90 %) A+, 120–134 A, 105–119 A-, 90 B+, 75 B, 60 B-, below 60 F', () => {
    const g = (x) => gradeFor(x).grade;
    assert.deepEqual([150, 145, 135].map(g), ['A+', 'A+', 'A+']);
    assert.deepEqual([134.5, 134, 125, 120].map(g), ['A', 'A', 'A', 'A']);   // 134.5 is not lost between the bands
    assert.deepEqual([119.5, 110, 105].map(g), ['A-', 'A-', 'A-']);
    assert.deepEqual([104, 90].map(g), ['B+', 'B+']); assert.deepEqual([89, 75].map(g), ['B', 'B']); assert.deepEqual([74, 60].map(g), ['B-', 'B-']); assert.deepEqual([59.5, 0].map(g), ['F', 'F']);
  });
  test('a custom scale is honoured regardless of the order it is stored in', () => {
    const scale = [{ grade: 'F', min: 0, points: 0 }, { grade: 'P', min: 50, points: 5 }, { grade: 'D', min: 100, points: 10 }];
    assert.equal(gradeFor(100, scale).grade, 'D'); assert.equal(gradeFor(99.9, scale).grade, 'P'); assert.equal(gradeFor(3, scale).grade, 'F');
  });
  test('mid 15/30 + university 50/70 + practical 45/50 = 110/150 → A-', () => {
    const r = subjectResult(exams(15, 50, 45));
    assert.equal(r.complete, true); assert.deepEqual(r.total, { obtained: 110, max: 150 }); assert.equal(r.score, 110); assert.equal(r.grade, 'A-'); assert.equal(r.points, 8);
  });
  test('topper: 29 + 68 + 49 = 146 → A+;  80% = 120 → A;  one mark short of A → A-', () => {
    assert.equal(subjectResult(exams(29, 68, 49)).grade, 'A+');
    assert.equal(subjectResult(exams(24, 56, 40)).grade, 'A');    // 120
    assert.equal(subjectResult(exams(24, 56, 39)).grade, 'A-');   // 119
  });
  test('the grade needs every component: a missing practical (or university) mark means no grade yet', () => {
    const r = subjectResult(exams(20, 60, null));
    assert.equal(r.complete, false); assert.equal(r.grade, null); assert.equal(r.points, null);
    assert.equal(subjectResult(exams(20, null, 40)).grade, null);
  });
  test('a theory-only subject (no practical, 100 marks) is scaled onto the 150 scale', () => {
    assert.equal(scaleScore(93, 100), 139.5);
    const r = subjectResult(exams(28, 66)); // 94/100 → 141
    assert.equal(r.score, 141); assert.equal(r.grade, 'A+'); assert.equal(r.total.max, 100);
  });
  test('other exam kinds (internal tests) do not change the grade', () => {
    const r = subjectResult([...exams(15, 50, 45), { kind: 'internal', max: 20, marks: 20 }]);
    assert.equal(r.total.max, 150); assert.equal(r.grade, 'A-');
  });
  test('GPA is credit-weighted over graded subjects only', () => {
    assert.equal(gradedGpa([{ credits: 4, points: 10 }, { credits: 2, points: 7 }, { credits: 3, points: null }]), 9); // (40 + 14) / 6
    assert.equal(gradedGpa([]), 0);
  });
  test('validation: unique minimums, starts at 0, structure adds up', () => {
    assert.deepEqual(validateGrading(DEFAULT_GRADING), []);
    assert.equal(validateGrading({ ...DEFAULT_GRADING, scale: [{ grade: 'A', min: 50, points: 9 }, { grade: 'B', min: 50, points: 8 }] }).length, 2);
    assert.match(validateGrading({ ...DEFAULT_GRADING, structure: { mid: 30, university: 70, practical: 40 } })[0], /= 140/);
  });
});

describe('statement of marks: SPI / CPI', () => {
  // the layout we were given: 5 subjects (credits 5,5,4,4,6) graded B, A-, A-, A-, B+ with points 6,8,8,8,7
  const sem = [{ credits: 5, points: 6 }, { credits: 5, points: 8 }, { credits: 4, points: 8 }, { credits: 4, points: 8 }, { credits: 6, points: 7 }];
  test('credits 24, earned grade points 176, SPI 7.33', () => {
    const s = summarizeSemester(sem);
    assert.equal(s.credits, 24); assert.equal(s.earnedPoints, 176); assert.equal(s.spi, 7.33); assert.equal(s.earnedCredits, 24); assert.equal(s.result, 'PASS');
  });
  test('cumulative: 74 credits, 554 grade points → CPI 7.49', () => {
    const earlier = { credits: 50, earnedCredits: 50, earnedPoints: 378 };
    const c = cumulative([earlier, summarizeSemester(sem)]);
    assert.equal(c.credits, 74); assert.equal(c.earnedPoints, 554); assert.equal(c.cpi, 7.49);
  });
  test('result: AWAITED until every subject is graded; FAIL when any grade carries 0 points', () => {
    assert.equal(summarizeSemester([...sem, { credits: 3, points: null }]).result, 'AWAITED');
    const f = summarizeSemester([...sem, { credits: 3, points: 0 }]);
    assert.equal(f.result, 'FAIL'); assert.equal(f.credits, 27); assert.equal(f.earnedCredits, 24); assert.equal(f.spi, 6.52); // 176 / 27
    assert.equal(summarizeSemester([]).result, 'AWAITED');
  });
  test('the percentage scheme (A+ 90–100% … F <40%) maps onto 150 marks', () => {
    const sc = percentScale(150);
    assert.deepEqual(sc.map((b) => [b.grade, b.min]), [['A+', 135], ['A', 120], ['A-', 105], ['B+', 90], ['B', 75], ['B-', 60], ['F', 0]]);
    assert.deepEqual(validateGrading({ ...DEFAULT_GRADING, scale: sc }), []);
    assert.equal(gradeFor(135, sc).grade, 'A+'); assert.equal(gradeFor(134.5, sc).grade, 'A'); assert.equal(gradeFor(59, sc).grade, 'F');
  });
});
