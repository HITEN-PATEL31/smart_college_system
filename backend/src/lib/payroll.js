// Pure payroll maths (no I/O). All money is rounded to 2 decimals at each step, exactly like the stored payslips.
export const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Monthly figures of a salary structure. pf = % of basic, tax = % of gross. */
export function computeStructure(s) {
  const gross = r2(s.basic + s.hra + s.da + s.otherAllowance);
  const pf = r2((s.basic * s.pfPercent) / 100);
  const tax = r2((gross * s.taxPercent) / 100);
  const deductions = r2(pf + tax + s.otherDeduction);
  return { gross, pf, tax, deductions, net: r2(gross - deductions) };
}

/** Default structure for a rank's pay scale (HRA and DA are % of basic). */
export function structureFromRank(rank, keep = {}) {
  const basic = r2(rank.base_salary ?? rank.baseSalary);
  return {
    basic,
    hra: r2((basic * (rank.hra_percent ?? rank.hraPercent)) / 100),
    da: r2((basic * (rank.da_percent ?? rank.daPercent)) / 100),
    otherAllowance: keep.otherAllowance ?? 0,
    pfPercent: keep.pfPercent ?? 12,
    taxPercent: keep.taxPercent ?? 0,
    otherDeduction: keep.otherDeduction ?? 0,
  };
}

/**
 * One month's payslip from a structure plus one-off adjustments.
 *  lopDays: unpaid-leave days, deducted pro rata over `daysInMonth` (default 30)
 *  bonus:   added to gross (taxed)         adhocDeduction: subtracted after tax
 * Throws RangeError if the result would be negative.
 */
export function computePayslip(s, { lopDays = 0, bonus = 0, adhocDeduction = 0, daysInMonth = 30 } = {}) {
  if (lopDays < 0 || lopDays > daysInMonth) throw new RangeError('Unpaid leave days must be between 0 and the days in the month');
  if (bonus < 0 || adhocDeduction < 0) throw new RangeError('Bonus and deduction cannot be negative');
  const structureGross = r2(s.basic + s.hra + s.da + s.otherAllowance);
  const lopAmount = r2((structureGross * lopDays) / daysInMonth);
  const gross = r2(structureGross - lopAmount + bonus);
  const pf = r2((s.basic * s.pfPercent) / 100);
  const tax = r2((gross * s.taxPercent) / 100);
  const deductions = r2(pf + tax + s.otherDeduction + adhocDeduction);
  const net = r2(gross - deductions);
  if (net < 0) throw new RangeError('Deductions exceed the earnings — net pay would be negative');
  return { gross, pf, tax, deductions, net, lopAmount };
}

export const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
export const daysInMonthOf = (m) => new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();

/** Fields that changed between two structures (for the audit trail). */
export function diffStructure(a, b) {
  const out = {};
  for (const k of Object.keys(b)) if (a?.[k] === undefined || Number(a[k]) !== Number(b[k])) out[k] = { from: a?.[k] ?? null, to: b[k] };
  return out;
}

/* ------------------------- seniority & yearly increments ------------------------- */
/** Completed years of service on `asOf` (both 'YYYY-MM-DD'). */
export function yearsOfService(joining, asOf) {
  const j = new Date(`${String(joining).slice(0, 10)}T00:00:00Z`); const a = new Date(`${String(asOf).slice(0, 10)}T00:00:00Z`);
  let y = a.getUTCFullYear() - j.getUTCFullYear();
  if (a.getUTCMonth() < j.getUTCMonth() || (a.getUTCMonth() === j.getUTCMonth() && a.getUTCDate() < j.getUTCDate())) y--;
  return Math.max(0, y);
}
/** Seniority label from years of service: recently joined = Junior, 10+ years = Senior. */
export const seniority = (years) => (years < 3 ? 'Junior' : years < 10 ? 'Mid-level' : 'Senior');

/** Entry scale of a rank compounded by the yearly increment for each completed year (what a veteran earns). */
export function structureForExperience(rank, years, keep = {}) {
  const inc = Number(rank.increment_percent ?? rank.incrementPercent ?? 0) / 100;
  const factor = (1 + inc) ** Math.min(Math.max(years, 0), 45);
  const basic = r2(Number(rank.base_salary ?? rank.baseSalary) * factor);
  return {
    basic,
    hra: r2((basic * (rank.hra_percent ?? rank.hraPercent)) / 100),
    da: r2((basic * (rank.da_percent ?? rank.daPercent)) / 100),
    otherAllowance: keep.otherAllowance ?? 0, pfPercent: keep.pfPercent ?? 12, taxPercent: keep.taxPercent ?? 0, otherDeduction: keep.otherDeduction ?? 0,
  };
}

/** One yearly increment: basic, HRA and DA grow by the same percentage; other allowance and deductions stay. */
export function applyIncrement(s, percent) {
  const f = 1 + percent / 100;
  return { ...s, basic: r2(s.basic * f), hra: r2(s.hra * f), da: r2(s.da * f) };
}
/** Eligible once a full year of service is completed by the effective date. */
export const incrementEligible = (joining, effective) => yearsOfService(joining, effective) >= 1;
