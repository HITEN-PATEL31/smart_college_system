// Pure domain logic (no I/O) so it can be unit-tested exhaustively.

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/* ----------------------------- Grades & GPA ------------------------------ */
export function gradeFromPercent(pct) {
  if (!Number.isFinite(pct) || pct < 0) return { letter: 'F', points: 0 };
  if (pct >= 90) return { letter: 'O', points: 10 };
  if (pct >= 80) return { letter: 'A+', points: 9 };
  if (pct >= 70) return { letter: 'A', points: 8 };
  if (pct >= 60) return { letter: 'B+', points: 7 };
  if (pct >= 50) return { letter: 'B', points: 6 };
  if (pct >= 40) return { letter: 'C', points: 5 };
  return { letter: 'F', points: 0 };
}

/** items: [{ credits, obtained, max }] — credit-weighted GPA on a 10 point scale. */
export function computeGpa(items) {
  let credits = 0;
  let weighted = 0;
  for (const it of items) {
    if (!(it.max > 0) || !(it.credits > 0)) continue;
    credits += it.credits;
    weighted += it.credits * gradeFromPercent((it.obtained / it.max) * 100).points;
  }
  return credits ? round2(weighted / credits) : 0;
}

/* ------------------------------ Attendance ------------------------------- */
export const percent = (part, total) => (total > 0 ? round2((part / total) * 100) : 0);

/**
 * Attendance calculator.
 * Returns either how many further classes can be missed while staying >= target,
 * or how many consecutive classes must be attended to reach the target.
 */
export function attendanceProjection(attended, total, target = 75) {
  const t = Math.min(Math.max(Number(target) || 75, 1), 100);
  const pct = percent(attended, total);
  if (total === 0) return { pct: 0, target: t, canSkip: 0, mustAttend: 0, safe: true };
  if (attended * 100 >= t * total) {
    const canSkip = t >= 100 ? 0 : Math.floor((attended * 100) / t - total);
    return { pct, target: t, canSkip: Math.max(0, canSkip), mustAttend: 0, safe: true };
  }
  const mustAttend = t >= 100 ? Infinity : Math.ceil((t * total - 100 * attended) / (100 - t));
  return { pct, target: t, canSkip: 0, mustAttend, safe: false };
}

/* ------------------------------- Fee ledger ------------------------------ */
/** invoices: [{ amount, paid_amount, due_date }]; today: 'YYYY-MM-DD' */
export function ledgerSummary(invoices, today) {
  let billed = 0;
  let paid = 0;
  let overdue = 0;
  for (const i of invoices) {
    const due = i.amount - i.paid_amount;
    billed += i.amount;
    paid += i.paid_amount;
    if (due > 0 && i.due_date < today) overdue += due;
  }
  return { billed: round2(billed), paid: round2(paid), outstanding: round2(billed - paid), overdue: round2(overdue) };
}

/** Validates a payment against an invoice; returns the amount to apply or throws. */
export function assertPayable(invoice, amount) {
  const outstanding = round2(invoice.amount - invoice.paid_amount);
  if (!(amount > 0)) throw new RangeError('Amount must be positive');
  if (round2(amount) !== amount) throw new RangeError('Amount cannot have more than 2 decimals');
  if (outstanding <= 0) throw new RangeError('Invoice is already fully paid');
  if (amount > outstanding) throw new RangeError(`Amount exceeds outstanding balance (${outstanding})`);
  return amount;
}

/* ------------------------------ Seating plan ----------------------------- */
/**
 * Auto-allocates exam seats.
 *  students: [{ id, group }]   group = e.g. department; groups are interleaved so neighbours differ
 *  halls:    [{ id, rows, cols }]
 *  spread:   leave every second column empty when capacity allows (anti-copying gap)
 * Returns { allocations: [{hallId,row,col,studentId}], unplaced: [studentId] }
 */
export function allocateSeats(students, halls, { spread = true } = {}) {
  const seatsFor = (h, step) => {
    const out = [];
    for (let r = 1; r <= h.rows; r++) for (let c = 1; c <= h.cols; c += step) out.push({ hallId: h.id, row: r, col: c });
    return out;
  };
  const build = (step) => halls.flatMap((h) => seatsFor(h, step));
  let seats = build(spread ? 2 : 1);
  if (seats.length < students.length) seats = build(1);

  // round-robin across groups
  const groups = new Map();
  for (const s of students) {
    const k = s.group ?? '_';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s.id);
  }
  const queues = [...groups.values()];
  const ordered = [];
  while (queues.some((q) => q.length)) for (const q of queues) if (q.length) ordered.push(q.shift());

  const allocations = [];
  const n = Math.min(ordered.length, seats.length);
  for (let i = 0; i < n; i++) allocations.push({ ...seats[i], studentId: ordered[i] });
  return { allocations, unplaced: ordered.slice(n) };
}
