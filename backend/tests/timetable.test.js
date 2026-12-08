import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPeriods, isAvailable, availabilityFromRows, generateTimetable, validatePlacement, analyzeTimetable, previewAvailabilityImpact, suggestMoves, DEFAULT_CONFIG,
} from '../src/lib/timetable.js';

const cfg = DEFAULT_CONFIG;
const periods = buildPeriods(cfg);
const mkDivs = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, size: 40 }));
const rooms = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, capacity: 60 }));

/** Verifies the three hard constraints on a finished set of slots. */
function assertNoClashes(slots) {
  const seen = { d: new Set(), p: new Set(), r: new Set() };
  for (const x of slots) {
    const kd = `${x.divisionId}|${x.weekday}|${x.period}`; const kp = `${x.professorId}|${x.weekday}|${x.period}`; const kr = `${x.roomId}|${x.weekday}|${x.period}`;
    assert.ok(!seen.d.has(kd), `division clash ${kd}`); assert.ok(!seen.p.has(kp), `professor clash ${kp}`); if (x.roomId) assert.ok(!seen.r.has(kr), `room clash ${kr}`);
    seen.d.add(kd); seen.p.add(kp); seen.r.add(kr);
  }
}

describe('period grid', () => {
  test('default grid is 09:00–15:30 with a break after period 4', () => {
    assert.deepEqual(periods.map((p) => [p.start, p.end]), [['09:00', '09:50'], ['09:50', '10:40'], ['10:40', '11:30'], ['11:30', '12:20'], ['13:00', '13:50'], ['13:50', '14:40'], ['14:40', '15:30']]);
  });
  test('grid follows the admin config', () => {
    const p = buildPeriods({ periodsPerDay: 4, startTime: '08:30', periodMinutes: 60, breaks: [], workingDays: [1] });
    assert.deepEqual(p.map((x) => x.start), ['08:30', '09:30', '10:30', '11:30']);
    assert.equal(p[3].end, '12:30');
  });
});

describe('professor availability windows', () => {
  const av = availabilityFromRows([{ professorId: 'p', weekday: 2, start: '09:00', end: '13:00' }]);
  test('only whole periods inside the window count', () => {
    assert.equal(isAvailable(av, 'p', 2, periods[3]), true); // 11:30–12:20
    assert.equal(isAvailable(av, 'p', 2, periods[4]), false); // 13:00–13:50
    assert.equal(isAvailable(av, 'p', 3, periods[0]), false); // no row for Wednesday = day off
    assert.equal(isAvailable(av, 'someone-else', 3, periods[6]), true); // no entry at all = always available
  });
  test('window ending mid-period excludes that period', () => {
    const a = availabilityFromRows([{ professorId: 'p', weekday: 1, start: '09:00', end: '12:00' }]);
    assert.equal(isAvailable(a, 'p', 1, periods[2]), true);
    assert.equal(isAvailable(a, 'p', 1, periods[3]), false);
  });
});

describe('generator', () => {
  // 2 divisions × 4 subjects, teachers shared between divisions
  const lessons = [];
  for (const d of [1, 2]) for (const [i, s] of [[1, 4], [2, 4], [3, 3], [4, 3]]) lessons.push({ divisionId: d, subjectId: i, professorId: `prof${i}`, count: s, credits: s });

  test('places every lecture with no division / professor / room clash', () => {
    const r = generateTimetable({ divisions: mkDivs(2), lessons, rooms, seed: 3 });
    assert.equal(r.unplaced.length, 0);
    assert.equal(r.slots.length, 28);
    assertNoClashes(r.slots);
  });
  test('is deterministic for a seed and different for another', () => {
    const a = generateTimetable({ divisions: mkDivs(2), lessons, rooms, seed: 5 });
    const b = generateTimetable({ divisions: mkDivs(2), lessons, rooms, seed: 5 });
    const c = generateTimetable({ divisions: mkDivs(2), lessons, rooms, seed: 6 });
    assert.deepEqual(a.slots, b.slots);
    assert.notDeepEqual(a.slots, c.slots);
  });
  test('respects each professor’s availability window', () => {
    const availability = availabilityFromRows([1, 2, 3, 4, 5].map((d) => ({ professorId: 'prof1', weekday: d, start: '09:00', end: '13:00' })));
    const r = generateTimetable({ divisions: mkDivs(2), lessons, rooms, availability, seed: 2 });
    assert.equal(r.unplaced.length, 0);
    for (const x of r.slots.filter((s) => s.professorId === 'prof1')) assert.ok(x.period <= 4, `prof1 placed in period ${x.period}`);
    for (const x of r.slots) assert.ok(isAvailable(availability, x.professorId, x.weekday, periods[x.period - 1]));
  });
  test('a professor on a day off is never scheduled that day', () => {
    const availability = availabilityFromRows([1, 2, 3, 4].map((d) => ({ professorId: 'prof2', weekday: d, start: '09:00', end: '15:30' })));
    const r = generateTimetable({ divisions: mkDivs(2), lessons, rooms, availability, seed: 2 });
    assert.ok(r.slots.filter((s) => s.professorId === 'prof2').every((s) => s.weekday !== 5));
  });
  test('reports lectures that cannot be placed instead of breaking a rule', () => {
    const availability = availabilityFromRows([{ professorId: 'prof1', weekday: 1, start: '09:00', end: '10:40' }]); // only 2 usable periods/week
    const r = generateTimetable({ divisions: mkDivs(2), lessons, rooms, availability, seed: 1 });
    const missing = r.unplaced.filter((u) => u.subjectId === 1).reduce((a, u) => a + u.missing, 0);
    assert.equal(missing, 8 - 2);
    assertNoClashes(r.slots);
  });
  test('keeps fixed/locked slots and plans around them', () => {
    const fixed = [{ divisionId: 1, subjectId: 1, professorId: 'prof1', weekday: 1, period: 1, roomId: 1 }];
    const r = generateTimetable({ divisions: mkDivs(2), lessons: lessons.map((l) => (l.divisionId === 1 && l.subjectId === 1 ? { ...l, count: 3 } : l)), rooms, fixed, seed: 4 });
    assertNoClashes([...fixed, ...r.slots]);
    assert.ok(!r.slots.some((s) => s.divisionId === 1 && s.weekday === 1 && s.period === 1));
    assert.ok(!r.slots.some((s) => s.professorId === 'prof1' && s.weekday === 1 && s.period === 1));
  });
  test('few free periods and no repeats per day for a normal load', () => {
    const r = generateTimetable({ divisions: mkDivs(2), lessons, rooms, seed: 9 });
    const an = analyzeTimetable({ slots: r.slots.map((x, i) => ({ ...x, id: i + 1 })), config: cfg, availability: new Map(), subjects: new Map([1, 2, 3, 4].map((i) => [i, { name: `S${i}`, credits: 3 }])), professors: new Map(), divisions: new Map([[1, { label: 'A' }], [2, { label: 'B' }]]), requirements: lessons.map((l) => ({ divisionId: l.divisionId, subjectId: l.subjectId, weekly: l.count })) });
    assert.equal(an.filter((x) => x.type === 'unscheduled').length, 0);
    assert.equal(an.filter((x) => x.type === 'repeat').length, 0);
  });
  test('rooms: capacity is honoured and exhaustion is reported', () => {
    const small = [{ id: 1, capacity: 10 }];
    const r = generateTimetable({ divisions: [{ id: 1, size: 40 }], lessons: [{ divisionId: 1, subjectId: 1, professorId: 'p', count: 2, credits: 3 }], rooms: small, seed: 1 });
    assert.equal(r.slots.length, 0);
    assert.equal(r.unplaced[0].missing, 2);
  });
});

describe('manual placement validation', () => {
  const slots = [{ id: 1, divisionId: 1, weekday: 1, period: 1, subjectId: 1, professorId: 'p', roomId: 1 }];
  test('detects division, professor and room clashes', () => {
    const codes = (candidate) => validatePlacement({ slots, candidate, config: cfg, availability: new Map() }).map((x) => x.code);
    assert.deepEqual(codes({ divisionId: 1, weekday: 1, period: 1, professorId: 'q', roomId: null }), ['DIVISION_BUSY']);
    assert.deepEqual(codes({ divisionId: 2, weekday: 1, period: 1, professorId: 'p', roomId: null }), ['PROFESSOR_BUSY']);
    assert.deepEqual(codes({ divisionId: 2, weekday: 1, period: 1, professorId: 'q', roomId: 1 }), ['ROOM_BUSY']);
    assert.deepEqual(codes({ divisionId: 2, weekday: 1, period: 2, professorId: 'p', roomId: 1 }), []);
  });
  test('moving a slot onto itself is allowed (ignoreSlotId)', () => {
    assert.deepEqual(validatePlacement({ slots, candidate: { divisionId: 1, weekday: 1, period: 1, professorId: 'p', roomId: 1 }, config: cfg, availability: new Map(), ignoreSlotId: 1 }), []);
  });
  test('unavailability is a soft warning; non-working day and bad period are hard', () => {
    const av = availabilityFromRows([{ professorId: 'p', weekday: 1, start: '09:00', end: '10:00' }]);
    const v = validatePlacement({ slots: [], candidate: { divisionId: 1, weekday: 1, period: 4, professorId: 'p' }, config: cfg, availability: av });
    assert.equal(v[0].code, 'PROFESSOR_UNAVAILABLE'); assert.equal(v[0].soft, true);
    assert.equal(validatePlacement({ slots: [], candidate: { divisionId: 1, weekday: 0, period: 1, professorId: 'p' }, config: cfg, availability: new Map() })[0].code, 'NOT_WORKING_DAY');
    assert.equal(validatePlacement({ slots: [], candidate: { divisionId: 1, weekday: 1, period: 99, professorId: 'p' }, config: cfg, availability: new Map() })[0].code, 'BAD_PERIOD');
  });
});

describe('smart assistant', () => {
  const subjects = new Map([[1, { name: 'Maths', credits: 4 }], [2, { name: 'Physics', credits: 3 }]]);
  const professors = new Map([['p', 'Dr. P']]);
  const divisions = new Map([[1, { label: 'CSE S3-A', size: 30 }]]);
  const base = { config: cfg, subjects, professors, divisions, rooms: [] };

  test('flags a lecture outside the professor’s window and proposes a valid move', () => {
    const slots = [{ id: 1, divisionId: 1, weekday: 2, period: 6, subjectId: 1, professorId: 'p', roomId: null }];
    const availability = availabilityFromRows([1, 2, 3, 4, 5].map((d) => ({ professorId: 'p', weekday: d, start: '09:00', end: '13:00' })));
    const out = analyzeTimetable({ ...base, slots, availability });
    const a = out.find((x) => x.type === 'availability');
    assert.equal(a.severity, 'high');
    assert.ok(a.fix);
    assert.ok(a.fix.period <= 4, 'suggested move must be inside the window');
    assert.equal(validatePlacement({ slots, candidate: { divisionId: 1, weekday: a.fix.weekday, period: a.fix.period, professorId: 'p' }, config: cfg, availability, ignoreSlotId: 1 }).length, 0);
  });
  test('finds gaps, split repeats, unscheduled lectures and heavy subjects in the last period', () => {
    const slots = [
      { id: 1, divisionId: 1, weekday: 1, period: 1, subjectId: 2, professorId: 'p' },
      { id: 2, divisionId: 1, weekday: 1, period: 4, subjectId: 2, professorId: 'p' }, // gap + split repeat
      { id: 3, divisionId: 1, weekday: 2, period: 7, subjectId: 1, professorId: 'p' }, // heavy in last period
    ];
    const types = analyzeTimetable({ ...base, slots, availability: new Map(), requirements: [{ divisionId: 1, subjectId: 1, weekly: 4 }] }).map((x) => x.type);
    for (const t of ['gap', 'repeat', 'unscheduled', 'tip']) assert.ok(types.includes(t), `expected a ${t} suggestion`);
  });
  test('professor view: workload warnings and window tips only for that professor', () => {
    const slots = [1, 2, 3, 4].map((p) => ({ id: p, divisionId: 1, weekday: 1, period: p, subjectId: 2, professorId: 'p' }));
    const out = analyzeTimetable({ ...base, slots: [...slots, { id: 9, divisionId: 1, weekday: 3, period: 2, subjectId: 2, professorId: 'other' }], availability: new Map(), professorId: 'p' });
    assert.ok(out.some((x) => x.type === 'workload' && /back-to-back/.test(x.message)));
    assert.ok(out.every((x) => !x.professorId || x.professorId === 'p'));
    assert.ok(out.some((x) => /window/i.test(x.message)));
  });
  test('availability what-if lists affected lectures with alternatives that fit the new window', () => {
    const slots = [{ id: 1, divisionId: 1, weekday: 1, period: 6, subjectId: 1, professorId: 'p', roomId: null }, { id: 2, divisionId: 1, weekday: 1, period: 1, subjectId: 2, professorId: 'p', roomId: null }];
    const proposed = new Map([1, 2, 3, 4, 5].map((d) => [d, { startMin: 540, endMin: 780 }]));
    const c = previewAvailabilityImpact({ professorId: 'p', proposed, slots, config: cfg, availability: new Map(), rooms: [], subjects });
    assert.equal(c.length, 1);
    assert.equal(c[0].slotId, 1);
    assert.ok(c[0].alternatives.length > 0 && c[0].alternatives.every((a) => a.period <= 4));
    assert.equal(previewAvailabilityImpact({ professorId: 'p', proposed: new Map(), slots, config: cfg, availability: new Map(), rooms: [], subjects }).length, 0);
  });
  test('suggestMoves never proposes an occupied or clashing slot', () => {
    const slots = [{ id: 1, divisionId: 1, weekday: 1, period: 1, subjectId: 1, professorId: 'p' }, { id: 2, divisionId: 1, weekday: 1, period: 2, subjectId: 2, professorId: 'p' }, { id: 3, divisionId: 2, weekday: 2, period: 1, subjectId: 1, professorId: 'p' }];
    for (const m of suggestMoves({ slot: slots[0], slots, config: cfg, availability: new Map(), limit: 50 })) {
      assert.ok(!(m.weekday === 1 && m.period === 2), 'division busy');
      assert.ok(!(m.weekday === 2 && m.period === 1), 'professor busy');
    }
  });
});
