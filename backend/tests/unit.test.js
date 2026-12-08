import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';

process.env.JWT_ACCESS_SECRET ||= 'unit-test-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET ||= 'unit-test-refresh-secret-0123456789abcdef';
process.env.BCRYPT_ROUNDS = '4';

const { gradeFromPercent, computeGpa, attendanceProjection, ledgerSummary, assertPayable, allocateSeats, percent } = await import('../src/lib/academics.js');
const { formatEnrollmentNo, generateTempPassword, PASSWORD_RULE } = await import('../src/services/onboardingService.js');
const { buildTemplate, parseWorkbook, safeCell, KINDS } = await import('../src/services/excelService.js');
const { settingsPatchSchema, sniffImage } = await import('../src/services/themeService.js');
const { requireRole } = await import('../src/middleware/rbac.js');

describe('enrollment number generator', () => {
  test('formats YY + DEPT + 4-digit sequence', () => {
    assert.equal(formatEnrollmentNo({ year: 2025, deptCode: 'cse', seq: 7 }), '25CSE0007');
    assert.equal(formatEnrollmentNo({ year: 2024, deptCode: 'ME', seq: 1234 }), '24ME1234');
  });
  test('rejects out-of-range sequences', () => {
    assert.throws(() => formatEnrollmentNo({ year: 2025, deptCode: 'CSE', seq: 0 }), RangeError);
    assert.throws(() => formatEnrollmentNo({ year: 2025, deptCode: 'CSE', seq: 10000 }), RangeError);
  });
});

describe('temporary password generator', () => {
  test('is strong, policy-compliant and unique', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i++) {
      const p = generateTempPassword();
      assert.equal(p.length, 12);
      assert.match(p, PASSWORD_RULE);
      assert.doesNotMatch(p, /[0OIl1]/); // no ambiguous characters
      seen.add(p);
    }
    assert.equal(seen.size, 200);
  });
});

describe('GPA', () => {
  test('grade boundaries', () => {
    assert.deepEqual(gradeFromPercent(90), { letter: 'O', points: 10 });
    assert.deepEqual(gradeFromPercent(89.99), { letter: 'A+', points: 9 });
    assert.deepEqual(gradeFromPercent(40), { letter: 'C', points: 5 });
    assert.deepEqual(gradeFromPercent(39.9), { letter: 'F', points: 0 });
    assert.deepEqual(gradeFromPercent(NaN), { letter: 'F', points: 0 });
  });
  test('credit weighted GPA', () => {
    // 4cr @ 90% (10) + 2cr @ 60% (7)  =>  (40 + 14) / 6 = 9
    assert.equal(computeGpa([{ credits: 4, obtained: 90, max: 100 }, { credits: 2, obtained: 60, max: 100 }]), 9);
    assert.equal(computeGpa([]), 0);
    assert.equal(computeGpa([{ credits: 3, obtained: 5, max: 0 }]), 0); // invalid max ignored, no NaN
  });
});

describe('attendance calculator', () => {
  test('how many classes can still be skipped', () => {
    const p = attendanceProjection(18, 20, 75); // 90%
    assert.equal(p.safe, true);
    assert.equal(p.canSkip, 4); // 18/24 = 75%
    assert.equal(Math.round((18 / (20 + p.canSkip)) * 100), 75);
    assert.ok(18 / (20 + p.canSkip + 1) < 0.75);
  });
  test('how many classes must be attended to recover', () => {
    const p = attendanceProjection(10, 20, 75); // 50%
    assert.equal(p.safe, false);
    assert.equal(p.mustAttend, 20); // 30/40
    assert.ok((10 + p.mustAttend) / (20 + p.mustAttend) >= 0.75);
    assert.ok((10 + p.mustAttend - 1) / (20 + p.mustAttend - 1) < 0.75);
  });
  test('edge cases', () => {
    assert.equal(attendanceProjection(0, 0).safe, true);
    assert.equal(attendanceProjection(20, 20, 100).canSkip, 0);
    assert.equal(attendanceProjection(19, 20, 100).mustAttend, Infinity);
    assert.equal(percent(1, 3), 33.33);
  });
});

describe('fee ledger', () => {
  const invoices = [
    { amount: 1000, paid_amount: 1000, due_date: '2026-01-01' },
    { amount: 500, paid_amount: 100, due_date: '2026-01-01' },
    { amount: 700, paid_amount: 0, due_date: '2099-01-01' },
  ];
  test('summary splits outstanding and overdue', () => {
    assert.deepEqual(ledgerSummary(invoices, '2026-06-01'), { billed: 2200, paid: 1100, outstanding: 1100, overdue: 400 });
  });
  test('floating point safe', () => {
    assert.equal(ledgerSummary([{ amount: 0.3, paid_amount: 0.1, due_date: '2020-01-01' }], '2026-01-01').outstanding, 0.2);
  });
  test('payment validation blocks over-payment & bad amounts', () => {
    const inv = { amount: 1000, paid_amount: 400 };
    assert.equal(assertPayable(inv, 600), 600);
    assert.throws(() => assertPayable(inv, 600.01), /exceeds/);
    assert.throws(() => assertPayable(inv, 0), /positive/);
    assert.throws(() => assertPayable(inv, -5), /positive/);
    assert.throws(() => assertPayable(inv, 1.005), /decimals/);
    assert.throws(() => assertPayable({ amount: 10, paid_amount: 10 }, 1), /fully paid/);
  });
});

describe('seating algorithm', () => {
  const halls = [{ id: 1, rows: 4, cols: 12 }, { id: 2, rows: 4, cols: 12 }];
  const students = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, group: i % 2 }));
  test('places everyone exactly once with no seat collisions', () => {
    const { allocations, unplaced } = allocateSeats(students, halls);
    assert.equal(allocations.length, 30);
    assert.equal(unplaced.length, 0);
    assert.equal(new Set(allocations.map((a) => `${a.hallId}-${a.row}-${a.col}`)).size, 30);
    assert.equal(new Set(allocations.map((a) => a.studentId)).size, 30);
  });
  test('spread leaves a gap column when capacity allows', () => {
    const { allocations } = allocateSeats(students, halls, { spread: true });
    assert.ok(allocations.every((a) => a.col % 2 === 1));
  });
  test('falls back to dense seating when halls are tight, and reports overflow', () => {
    const { allocations, unplaced } = allocateSeats(students, [{ id: 1, rows: 4, cols: 6 }]); // 24 seats, dense fallback
    assert.equal(allocations.length, 24);
    assert.equal(unplaced.length, 6);
  });
  test('alternates groups so neighbours differ', () => {
    const { allocations } = allocateSeats(students.slice(0, 10), [{ id: 1, rows: 1, cols: 20 }], { spread: false });
    const grp = new Map(students.map((s) => [s.id, s.group]));
    for (let i = 1; i < allocations.length; i++) assert.notEqual(grp.get(allocations[i].studentId), grp.get(allocations[i - 1].studentId));
  });
});

describe('Excel service', () => {
  const wbBuffer = (kind, rows) => {
    const ws = XLSX.utils.aoa_to_sheet([KINDS[kind].columns, ...rows]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, KINDS[kind].sheet);
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  };
  test('generated template round-trips through the parser', () => {
    const { rows, errors } = parseWorkbook(buildTemplate('students'), 'students');
    assert.equal(errors.length, 0);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].department_code, 'CSE');
  });
  test('valid rows are normalised', () => {
    const { rows, errors } = parseWorkbook(wbBuffer('students', [['  Ana  Roy ', 'a@x.io', '98765 43210', 'cse', '3', '2024', '', '', '', '']]), 'students');
    assert.equal(errors.length, 0);
    assert.equal(rows[0].full_name, 'Ana  Roy');
    assert.equal(rows[0].phone, '9876543210');
    assert.equal(rows[0].department_code, 'CSE');
    assert.equal(rows[0].semester, 3);
  });
  test('reports every bad row with row number & field', () => {
    const { errors } = parseWorkbook(wbBuffer('students', [['', 'not-an-email', '12', 'CSE', 99, 2024, '', '', '', ''], ['Ok Name', 'ok@x.io', '', 'CSE', 3, 2024, '', '', '', '']]), 'students');
    const fields = errors.map((e) => e.field);
    assert.ok(errors.every((e) => e.row === 2));
    for (const f of ['full_name', 'email', 'phone', 'semester']) assert.ok(fields.includes(f), `missing error for ${f}`);
  });
  test('flags duplicates inside the file', () => {
    const row = ['A B', 'dup@x.io', '', 'CSE', 3, 2024, '', '', '', ''];
    const { errors } = parseWorkbook(wbBuffer('students', [row, row]), 'students');
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /Duplicate/);
  });
  test('rejects wrong header, non-xlsx and oversized sheets', () => {
    const bad = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(bad, XLSX.utils.aoa_to_sheet([['name'], ['x']]), 'Students');
    assert.throws(() => parseWorkbook(XLSX.write(bad, { type: 'buffer', bookType: 'xlsx' }), 'students'), /Missing column/);
    assert.throws(() => parseWorkbook(Buffer.from('a,b,c\n1,2,3'), 'students'), /valid \.xlsx/);
    assert.throws(() => parseWorkbook(buildTemplate('marks'), 'marks', { maxRows: 0 }), /Too many rows/);
  });
  test('marks sheet parses numbers; formulas are never evaluated', () => {
    const ws = XLSX.utils.aoa_to_sheet([['enrollment_no', 'marks'], ['25CSE0001', 12.5]]);
    ws.B3 = { t: 'n', f: '1+1' };
    ws['!ref'] = 'A1:B3';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Marks');
    const { rows } = parseWorkbook(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'marks');
    assert.equal(rows[0].marks, 12.5);
  });
  test('csv-injection guard', () => {
    assert.equal(safeCell('=HYPERLINK("http://evil")'), `'=HYPERLINK("http://evil")`);
    assert.equal(safeCell('+1'), "'+1");
    assert.equal(safeCell('Normal'), 'Normal');
  });
});

describe('white-label settings validation', () => {
  const ok = (v) => settingsPatchSchema.safeParse(v).success;
  test('accepts valid patches', () => {
    assert.ok(ok({ theme: { primary: '#0f766e' }, branding: { collegeName: 'ABC College' }, modules: { student: { fees: false } } }));
  });
  test('rejects script-ish URLs, bad colours and unknown keys', () => {
    assert.ok(!ok({ branding: { logoUrl: 'javascript:alert(1)' } }));
    assert.ok(!ok({ branding: { logoUrl: 'https://evil.example/x.png' } }));
    assert.ok(!ok({ branding: { logoUrl: '/uploads/branding/../../etc/passwd' } }));
    assert.ok(!ok({ theme: { primary: 'red' } }));
    assert.ok(!ok({ theme: { primary: '#12345' } }));
    assert.ok(!ok({ evil: { x: 1 } }));
    assert.ok(!ok({ modules: { student: { hacking: true } } }));
  });
  test('image sniffing ignores extension and rejects SVG/HTML', () => {
    assert.equal(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))?.ext, 'png');
    assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
    assert.equal(sniffImage(Buffer.from('<html><script>')), null);
  });
});

describe('RBAC guard', () => {
  const run = (user, roles) => {
    let result;
    requireRole(...roles)({ user }, {}, (e) => { result = e; });
    return result;
  };
  test('allows listed roles only', () => {
    assert.equal(run({ role: 'admin' }, ['admin']), undefined);
    assert.equal(run({ role: 'student' }, ['admin', 'professor'])?.status, 403);
    assert.equal(run(undefined, ['admin'])?.status, 401);
  });
});
