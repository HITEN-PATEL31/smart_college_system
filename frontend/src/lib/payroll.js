// Client-side mirror of backend/src/lib/payroll.js (used only for the live "net pay" preview; the server recomputes everything).
export const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export function computeStructure(s) {
  const n = (k) => Number(s[k]) || 0;
  const gross = r2(n('basic') + n('hra') + n('da') + n('otherAllowance'));
  const pf = r2((n('basic') * n('pfPercent')) / 100);
  const tax = r2((gross * n('taxPercent')) / 100);
  const deductions = r2(pf + tax + n('otherDeduction'));
  return { gross, pf, tax, deductions, net: r2(gross - deductions) };
}
export const monthLabel = (m) => (m ? new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : '');
export const MODES = { bank_transfer: 'Bank transfer', cash: 'Cash', cheque: 'Cheque', upi: 'UPI' };

/** Mirror of the server's experience pay: entry scale compounded by the yearly increment (preview only). */
export const basicForExperience = (rank, years) => r2(Number(rank.base_salary) * (1 + Number(rank.increment_percent) / 100) ** Math.min(Math.max(years, 0), 45));
export const SENIORITY_TONE = { Junior: 'neutral', 'Mid-level': 'primary', Senior: 'accent' };
