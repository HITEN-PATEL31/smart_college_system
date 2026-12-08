import { Router } from 'express';
import { z } from 'zod';
import { pool, query, withTransaction, audit } from '../db.js';
import { asyncHandler, HttpError, badRequest, notFound, conflict, forbidden } from '../utils.js';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { userLimiter } from '../middleware/limits.js';
import { idempotent } from '../middleware/idempotency.js';
import { validate, idParam, uuidParam, strictObj } from '../middleware/validate.js';
import { requireModule } from '../services/themeService.js';
import { computeStructure, computePayslip, structureForExperience, isMonth, daysInMonthOf, diffStructure, r2, yearsOfService, seniority } from '../lib/payroll.js';
import { previewCycle, applyCycle } from '../services/incrementService.js';

/**
 * Who may do what (salary data is the most sensitive data in the system):
 *   admin       — sees everything, ADJUSTS salaries/ranks/payslips, creates payroll runs. Cannot disburse.
 *   accountant  — sees all salaries, creates runs, DISBURSES (marks paid). Cannot change any amount.
 *   professor / lab assistant — see only their own salary and payslips.
 *   student     — nothing.
 */
const r = Router();
r.use(authenticate(), userLimiter);
r.use((req, res, next) => {
  const m = { admin: ['admin', 'payroll'], accountant: ['accountant', 'payroll'], professor: ['professor', 'salary'], lab_assistant: ['labAssistant', 'salary'] }[req.user.role];
  if (!m) return next(forbidden('You do not have access to this resource', 'ROLE_FORBIDDEN'));
  return requireModule(...m)(req, res, next);
});
const finance = requireRole('admin', 'accountant');
const adminOnly = requireRole('admin');
const accountantOnly = requireRole('accountant');

const money = z.number().min(0).max(100_000_000);
const pct = (max = 100) => z.number().min(0).max(max);
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(300);

const toStructure = (row) => row && ({
  basic: row.basic, hra: row.hra, da: row.da, otherAllowance: row.other_allowance,
  pfPercent: row.pf_percent, taxPercent: row.tax_percent, otherDeduction: row.other_deduction,
});

/* =================================== ranks =================================== */
r.get('/ranks', finance, asyncHandler(async (_req, res) => {
  const { rows } = await query(
    `SELECT k.*, (SELECT count(*) FROM staff_directory sd WHERE sd.rank_id=k.id)::int AS holders FROM faculty_ranks k ORDER BY k.staff_type, k.level DESC, k.name`);
  res.json(rows);
}));
const rankBody = strictObj({
  name: z.string().trim().min(2).max(60), staffType: z.enum(['faculty', 'lab']).default('faculty'), level: z.number().int().min(1).max(20), isHead: z.boolean(),
  baseSalary: money, hraPercent: pct(), daPercent: pct(), incrementPercent: pct(30).default(3), active: z.boolean().default(true),
});
r.post('/ranks', adminOnly, validate({ body: rankBody }), asyncHandler(async (req, res) => {
  const b = req.body;
  const { rows } = await query('INSERT INTO faculty_ranks (name, staff_type, level, is_head, base_salary, hra_percent, da_percent, increment_percent, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id', [b.name, b.staffType, b.level, b.isHead, b.baseSalary, b.hraPercent, b.daPercent, b.incrementPercent, b.active]);
  await audit(req.user.id, 'rank.create', 'rank', rows[0].id, b);
  res.status(201).json(rows[0]);
}));
// Changing a rank's scale does NOT touch anyone's current salary — use "apply scale" per professor.
r.put('/ranks/:id', adminOnly, validate({ params: idParam, body: rankBody }), asyncHandler(async (req, res) => {
  const b = req.body;
  const { rowCount } = await query('UPDATE faculty_ranks SET name=$2, staff_type=$3, level=$4, is_head=$5, base_salary=$6, hra_percent=$7, da_percent=$8, increment_percent=$9, active=$10 WHERE id=$1', [req.params.id, b.name, b.staffType, b.level, b.isHead, b.baseSalary, b.hraPercent, b.daPercent, b.incrementPercent, b.active]);
  if (!rowCount) throw notFound();
  await audit(req.user.id, 'rank.update', 'rank', req.params.id, b);
  res.json({ ok: true });
}));
r.delete('/ranks/:id', adminOnly, validate({ params: idParam }), asyncHandler(async (req, res) => {
  const used = await query('SELECT 1 FROM staff_directory WHERE rank_id=$1 LIMIT 1', [req.params.id]);
  if (used.rowCount) throw conflict('Some staff still hold this rank — reassign them first', 'RANK_IN_USE');
  const { rowCount } = await query('DELETE FROM faculty_ranks WHERE id=$1', [req.params.id]);
  if (!rowCount) throw notFound();
  res.json({ ok: true });
}));

/* ================================== staff pay ================================= */
const STAFF_SQL = `
  SELECT u.id, u.role, u.full_name, u.login_id, u.status, d.code AS dept_code, d.id AS dept_id, sd.staff_type, sd.joining_date,
         k.id AS rank_id, k.name AS rank_name, k.level AS rank_level, k.is_head, k.increment_percent,
         s.basic, s.hra, s.da, s.other_allowance, s.pf_percent, s.tax_percent, s.other_deduction, s.version, s.updated_at
    FROM users u JOIN staff_directory sd ON sd.user_id=u.id JOIN departments d ON d.id=sd.dept_id
    LEFT JOIN faculty_ranks k ON k.id=sd.rank_id LEFT JOIN salary_structures s ON s.professor_id=u.id`;
const today = () => new Date().toISOString().slice(0, 10);
const shapeStaff = (x) => {
  const years = yearsOfService(x.joining_date, today());
  return {
    id: x.id, fullName: x.full_name, loginId: x.login_id, status: x.status, deptId: x.dept_id, deptCode: x.dept_code, staffType: x.staff_type,
    joiningDate: x.joining_date, yearsOfService: years, seniority: seniority(years),
    rank: x.rank_id ? { id: x.rank_id, name: x.rank_name, level: x.rank_level, isHead: x.is_head, incrementPercent: x.increment_percent } : null,
    structure: x.version ? { ...toStructure(x), version: x.version, ...computeStructure(toStructure(x)) } : null,
  };
};

r.get('/staff', finance, validate({ query: z.object({ type: z.enum(['faculty', 'lab']).optional(), q: z.string().trim().max(60).optional(), deptId: z.coerce.number().int().positive().optional(), rankId: z.coerce.number().int().positive().optional() }) }), asyncHandler(async (req, res) => {
  const { q, deptId, rankId, type } = req.query;
  const { rows } = await query(
    `${STAFF_SQL} WHERE ($4::text IS NULL OR sd.staff_type=$4) AND ($1::text IS NULL OR lower(u.full_name) LIKE $1 ESCAPE '\\' OR lower(u.login_id) LIKE $1 ESCAPE '\\')
        AND ($2::int IS NULL OR d.id=$2) AND ($3::int IS NULL OR k.id=$3) ORDER BY sd.staff_type, d.code, sd.joining_date, u.full_name`,
    [q ? `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null, deptId ?? null, rankId ?? null, type ?? null]);
  const staff = rows.map(shapeStaff);
  res.json({ staff, totals: { staff: staff.length, faculty: staff.filter((x) => x.staffType === 'faculty').length, lab: staff.filter((x) => x.staffType === 'lab').length, monthlyGross: r2(staff.reduce((a, x) => a + (x.structure?.gross || 0), 0)), monthlyNet: r2(staff.reduce((a, x) => a + (x.structure?.net || 0), 0)), withoutStructure: staff.filter((x) => !x.structure && x.status === 'active').length } });
}));

r.get('/staff/:id', finance, validate({ params: uuidParam }), asyncHandler(async (req, res) => {
  const { rows } = await query(`${STAFF_SQL} WHERE u.id=$1`, [req.params.id]);
  if (!rows[0]) throw notFound('Staff member not found');
  const rev = await query(
    `SELECT v.id, v.old_values, v.new_values, v.reason, v.created_at, a.full_name AS changed_by FROM salary_revisions v LEFT JOIN users a ON a.id=v.changed_by WHERE v.professor_id=$1 ORDER BY v.created_at DESC, v.id DESC LIMIT 50`, [req.params.id]);
  res.json({ ...shapeStaff(rows[0]), revisions: rev.rows });
}));

const structureBody = strictObj({
  basic: money, hra: money, da: money, otherAllowance: money, pfPercent: pct(), taxPercent: pct(60), otherDeduction: money,
  reason, expectedVersion: z.number().int().min(0), // 0 = "this professor has no structure yet"
});
/** Admin adjusts salary. Optimistic locking: a stale form can never overwrite a newer change. */
r.put('/staff/:id/structure', adminOnly, validate({ params: uuidParam, body: structureBody }), asyncHandler(async (req, res) => {
  const { reason: why, expectedVersion, ...next } = req.body;
  const calc = computeStructure(next);
  if (calc.net < 0) throw badRequest('Deductions exceed the earnings — net pay would be negative');
  const out = await withTransaction(async (c) => {
    const prof = await c.query('SELECT 1 FROM staff_directory WHERE user_id=$1', [req.params.id]);
    if (!prof.rowCount) throw notFound('Staff member not found');
    const cur = (await c.query('SELECT * FROM salary_structures WHERE professor_id=$1 FOR UPDATE', [req.params.id])).rows[0];
    if ((cur?.version ?? 0) !== expectedVersion) throw conflict('This salary was changed by someone else. Reload and try again.', 'STALE_VERSION');
    const vals = [req.params.id, next.basic, next.hra, next.da, next.otherAllowance, next.pfPercent, next.taxPercent, next.otherDeduction, req.user.id];
    if (cur) await c.query('UPDATE salary_structures SET basic=$2, hra=$3, da=$4, other_allowance=$5, pf_percent=$6, tax_percent=$7, other_deduction=$8, updated_by=$9, version=version+1, updated_at=now() WHERE professor_id=$1', vals);
    else await c.query('INSERT INTO salary_structures (professor_id, basic, hra, da, other_allowance, pf_percent, tax_percent, other_deduction, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', vals);
    await c.query('INSERT INTO salary_revisions (professor_id, old_values, new_values, reason, changed_by) VALUES ($1,$2,$3,$4,$5)', [req.params.id, cur ? JSON.stringify(toStructure(cur)) : null, JSON.stringify(next), why, req.user.id]);
    return { version: (cur?.version ?? 0) + 1, ...calc };
  });
  await audit(req.user.id, 'salary.adjust', 'user', req.params.id, { changed: Object.keys(diffStructure(null, next)).length, reason: why });
  res.json(out);
}));

/** Assign a rank, optionally resetting pay to that rank's scale AT THEIR YEARS OF SERVICE (veterans earn more). One head per department. */
r.put('/staff/:id/rank', adminOnly, validate({ params: uuidParam, body: strictObj({ rankId: z.number().int().positive().nullable(), applyScale: z.boolean().default(false), reason: reason.optional(), expectedVersion: z.number().int().min(0).optional() }) }), asyncHandler(async (req, res) => {
  const { rankId, applyScale } = req.body;
  if (applyScale && (!req.body.reason || req.body.expectedVersion === undefined)) throw badRequest('Applying a pay scale needs a reason and expectedVersion');
  const out = await withTransaction(async (c) => {
    const sd = (await c.query('SELECT user_id, staff_type, dept_id, joining_date FROM staff_directory WHERE user_id=$1', [req.params.id])).rows[0];
    if (!sd) throw notFound('Staff member not found');
    const table = sd.staff_type === 'lab' ? 'lab_assistant_profiles' : 'professor_profiles';
    await c.query(`SELECT 1 FROM ${table} WHERE user_id=$1 FOR UPDATE`, [req.params.id]);
    let rank = null;
    if (rankId) {
      rank = (await c.query('SELECT * FROM faculty_ranks WHERE id=$1 AND active', [rankId])).rows[0];
      if (!rank) throw badRequest('Unknown or inactive rank');
      if (rank.staff_type !== sd.staff_type) throw badRequest(`${rank.name} is a ${rank.staff_type === 'lab' ? 'lab staff' : 'faculty'} rank and cannot be given to ${sd.staff_type === 'lab' ? 'a lab assistant' : 'a professor'}`);
      if (rank.is_head) {
        await c.query("SELECT pg_advisory_xact_lock(hashtext('hod-' || $1::text))", [sd.dept_id]);
        const other = await c.query('SELECT u.full_name FROM staff_directory p JOIN users u ON u.id=p.user_id WHERE p.dept_id=$1 AND p.rank_id=$2 AND p.user_id<>$3', [sd.dept_id, rankId, req.params.id]);
        if (other.rowCount) throw conflict(`${other.rows[0].full_name} is already ${rank.name} of this department`, 'HEAD_EXISTS');
      }
    }
    await c.query(`UPDATE ${table} SET rank_id=$2, designation=COALESCE($3, designation) WHERE user_id=$1`, [req.params.id, rankId, rank?.name ?? null]);
    let structure = null;
    if (rank && applyScale) {
      const cur = (await c.query('SELECT * FROM salary_structures WHERE professor_id=$1 FOR UPDATE', [req.params.id])).rows[0];
      if ((cur?.version ?? 0) !== req.body.expectedVersion) throw conflict('This salary was changed by someone else. Reload and try again.', 'STALE_VERSION');
      const years = yearsOfService(sd.joining_date, today());
      const nx = structureForExperience(rank, years, cur ? toStructure(cur) : {});
      const vals = [req.params.id, nx.basic, nx.hra, nx.da, nx.otherAllowance, nx.pfPercent, nx.taxPercent, nx.otherDeduction, req.user.id];
      if (cur) await c.query('UPDATE salary_structures SET basic=$2, hra=$3, da=$4, other_allowance=$5, pf_percent=$6, tax_percent=$7, other_deduction=$8, updated_by=$9, version=version+1, updated_at=now() WHERE professor_id=$1', vals);
      else await c.query('INSERT INTO salary_structures (professor_id, basic, hra, da, other_allowance, pf_percent, tax_percent, other_deduction, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', vals);
      await c.query('INSERT INTO salary_revisions (professor_id, old_values, new_values, reason, changed_by) VALUES ($1,$2,$3,$4,$5)', [req.params.id, cur ? JSON.stringify(toStructure(cur)) : null, JSON.stringify(nx), `${req.body.reason} (rank: ${rank.name}, ${years} yrs of service)`, req.user.id]);
      structure = { ...nx, ...computeStructure(nx), version: (cur?.version ?? 0) + 1, yearsOfService: years };
    }
    return { rank: rank && { id: rank.id, name: rank.name }, structure };
  });
  await audit(req.user.id, 'rank.assign', 'user', req.params.id, { rankId, applyScale });
  res.json(out);
}));

/** Changing the joining date re-bases seniority (admin only, reason required, audited). */
r.put('/staff/:id/joining-date', adminOnly, validate({ params: uuidParam, body: strictObj({ joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason }) }), asyncHandler(async (req, res) => {
  if (req.body.joiningDate > today()) throw badRequest('Joining date cannot be in the future');
  const sd = (await query('SELECT staff_type FROM staff_directory WHERE user_id=$1', [req.params.id])).rows[0];
  if (!sd) throw notFound('Staff member not found');
  await query(`UPDATE ${sd.staff_type === 'lab' ? 'lab_assistant_profiles' : 'professor_profiles'} SET joining_date=$2 WHERE user_id=$1`, [req.params.id, req.body.joiningDate]);
  await audit(req.user.id, 'staff.joining_date', 'user', req.params.id, { joiningDate: req.body.joiningDate, reason: req.body.reason });
  res.json({ ok: true, yearsOfService: yearsOfService(req.body.joiningDate, today()) });
}));

/* ================================ yearly increments ================================ */
r.get('/increments', finance, asyncHandler(async (_req, res) => {
  res.json((await query('SELECT id, name, effective_date, auto_apply, status, applied_at, summary FROM increment_cycles ORDER BY effective_date DESC')).rows);
}));
r.post('/increments', adminOnly, validate({ body: strictObj({ name: z.string().trim().min(3).max(60), effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), autoApply: z.boolean() }) }), asyncHandler(async (req, res) => {
  const { rows } = await query('INSERT INTO increment_cycles (name, effective_date, auto_apply) VALUES ($1,$2,$3) RETURNING id', [req.body.name, req.body.effectiveDate, req.body.autoApply]);
  await audit(req.user.id, 'increment.create', 'cycle', rows[0].id, req.body);
  res.status(201).json(rows[0]);
}));
r.delete('/increments/:id', adminOnly, validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rowCount } = await query("DELETE FROM increment_cycles WHERE id=$1 AND status='scheduled'", [req.params.id]);
  if (!rowCount) throw notFound('Cycle not found or already applied');
  res.json({ ok: true });
}));
r.get('/increments/:id/preview', finance, validate({ params: idParam }), asyncHandler(async (req, res) => res.json(await previewCycle(pool, req.params.id))));
// Increments change everyone's pay for good, so applying needs an explicit confirmation and is admin-only.
r.post('/increments/:id/apply', adminOnly, validate({ params: idParam, body: strictObj({ confirm: z.literal(true) }) }), asyncHandler(async (req, res) => {
  res.json(await withTransaction((c) => applyCycle(c, req.params.id, req.user.id)));
}));

/* =============================== payroll runs & slips ============================== */
const RUN_SQL = `SELECT pr.id, pr.month, pr.status, pr.created_at, pr.closed_at,
                        count(p.id)::int AS slips, count(p.id) FILTER (WHERE p.status='paid')::int AS paid,
                        COALESCE(sum(p.net),0) AS total_net, COALESCE(sum(p.net) FILTER (WHERE p.status='paid'),0) AS paid_net, COALESCE(sum(p.gross),0) AS total_gross
                   FROM payroll_runs pr LEFT JOIN payslips p ON p.run_id=pr.id`;
r.get('/runs', finance, asyncHandler(async (_req, res) => {
  const { rows } = await query(`${RUN_SQL} GROUP BY pr.id ORDER BY pr.month DESC LIMIT 60`);
  res.json(rows);
}));

/** Create the month's payroll from every active professor's current structure. One run per month. */
r.post('/runs', finance, validate({ body: strictObj({ month: z.string().refine(isMonth, 'Use YYYY-MM') }) }), asyncHandler(async (req, res) => {
  const { month } = req.body;
  const out = await withTransaction(async (c) => {
    const run = await c.query('INSERT INTO payroll_runs (month, created_by) VALUES ($1,$2) ON CONFLICT (month) DO NOTHING RETURNING id', [month, req.user.id]);
    if (!run.rowCount) throw conflict(`Payroll for ${month} already exists`, 'RUN_EXISTS');
    const { rows } = await c.query(`${STAFF_SQL} WHERE u.status='active'`);
    const slips = []; const missing = [];
    for (const x of rows) {
      if (!x.version) { missing.push({ id: x.id, fullName: x.full_name }); continue; }
      const st = toStructure(x); const calc = computePayslip(st, { daysInMonth: daysInMonthOf(month) });
      slips.push({ x, st, calc });
    }
    if (slips.length) {
      await c.query(
        `INSERT INTO payslips (run_id, professor_id, rank_name, basic, hra, da, other_allowance, pf, tax, other_deduction, pf_percent, tax_percent, gross, deductions, net, updated_by)
         SELECT $1, * FROM unnest($2::uuid[], $3::text[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::numeric[], $9::numeric[], $10::numeric[], $11::numeric[], $12::numeric[], $13::numeric[], $14::numeric[], $15::numeric[], $16::uuid[])`,
        [run.rows[0].id, slips.map((s) => s.x.id), slips.map((s) => s.x.rank_name), slips.map((s) => s.st.basic), slips.map((s) => s.st.hra), slips.map((s) => s.st.da), slips.map((s) => s.st.otherAllowance),
          slips.map((s) => s.calc.pf), slips.map((s) => s.calc.tax), slips.map((s) => s.st.otherDeduction), slips.map((s) => s.st.pfPercent), slips.map((s) => s.st.taxPercent),
          slips.map((s) => s.calc.gross), slips.map((s) => s.calc.deductions), slips.map((s) => s.calc.net), slips.map(() => req.user.id)]);
    }
    return { id: run.rows[0].id, month, payslips: slips.length, missingStructure: missing };
  });
  await audit(req.user.id, 'payroll.create', 'run', out.id, { month, payslips: out.payslips });
  res.status(201).json(out);
}));

const SLIP_SQL = `SELECT p.*, u.full_name, u.login_id, d.code AS dept_code, sd.staff_type, sd.joining_date, pr.month, pr.status AS run_status, pb.full_name AS paid_by_name
                    FROM payslips p JOIN users u ON u.id=p.professor_id JOIN staff_directory sd ON sd.user_id=u.id JOIN departments d ON d.id=sd.dept_id
                    JOIN payroll_runs pr ON pr.id=p.run_id LEFT JOIN users pb ON pb.id=p.paid_by`;
r.get('/runs/:id', finance, validate({ params: idParam }), asyncHandler(async (req, res) => {
  const run = (await query(`${RUN_SQL} WHERE pr.id=$1 GROUP BY pr.id`, [req.params.id])).rows[0];
  if (!run) throw notFound('Payroll run not found');
  const { rows } = await query(`${SLIP_SQL} WHERE p.run_id=$1 ORDER BY d.code, u.full_name`, [req.params.id]);
  res.json({ run, payslips: rows });
}));

const closeRunIfDone = (c, runId) => c.query("UPDATE payroll_runs SET status='closed', closed_at=now() WHERE id=$1 AND status='open' AND NOT EXISTS (SELECT 1 FROM payslips WHERE run_id=$1 AND status='pending')", [runId]);

/** Admin: one-off adjustments on a PENDING payslip (unpaid leave, bonus, extra deduction) or re-pull the current structure. */
r.patch('/payslips/:id', adminOnly, validate({ params: idParam, body: strictObj({
  lopDays: z.number().min(0).max(31).optional(), bonus: money.optional(), adhocDeduction: money.optional(), note: z.string().trim().max(200).nullable().optional(),
  recalculate: z.boolean().optional(), reason,
}) }), asyncHandler(async (req, res) => {
  const b = req.body;
  const out = await withTransaction(async (c) => {
    const p = (await c.query(`SELECT p.*, pr.month FROM payslips p JOIN payroll_runs pr ON pr.id=p.run_id WHERE p.id=$1 FOR UPDATE OF p`, [req.params.id])).rows[0];
    if (!p) throw notFound('Payslip not found');
    if (p.status === 'paid') throw conflict('This payslip is already paid and can no longer be changed', 'ALREADY_PAID');
    let st = toStructure(p); let rankName = p.rank_name;
    if (b.recalculate) {
      const cur = (await c.query(`${STAFF_SQL} WHERE u.id=$1`, [p.professor_id])).rows[0];
      if (!cur?.version) throw badRequest('This professor has no salary structure');
      st = toStructure(cur); rankName = cur.rank_name;
    }
    const adj = { lopDays: b.lopDays ?? p.lop_days, bonus: b.bonus ?? p.bonus, adhocDeduction: b.adhocDeduction ?? p.adhoc_deduction };
    let calc;
    try { calc = computePayslip(st, { ...adj, daysInMonth: daysInMonthOf(p.month) }); } catch (e) { throw badRequest(e.message); }
    await c.query(
      `UPDATE payslips SET rank_name=$2, basic=$3, hra=$4, da=$5, other_allowance=$6, pf_percent=$7, tax_percent=$8, other_deduction=$9, pf=$10, tax=$11, gross=$12, deductions=$13, net=$14,
              lop_days=$15, bonus=$16, adhoc_deduction=$17, note=$18, updated_by=$19, updated_at=now() WHERE id=$1`,
      [p.id, rankName, st.basic, st.hra, st.da, st.otherAllowance, st.pfPercent, st.taxPercent, st.otherDeduction, calc.pf, calc.tax, calc.gross, calc.deductions, calc.net,
        adj.lopDays, adj.bonus, adj.adhocDeduction, b.note === undefined ? p.note : b.note, req.user.id]);
    await c.query('INSERT INTO salary_revisions (professor_id, old_values, new_values, reason, changed_by) VALUES ($1,$2,$3,$4,$5)',
      [p.professor_id, JSON.stringify({ payslip: p.id, month: p.month, net: p.net }), JSON.stringify({ payslip: p.id, month: p.month, net: calc.net, ...adj, recalculated: !!b.recalculate }), `Payslip ${p.month}: ${b.reason}`, req.user.id]);
    return { id: p.id, ...calc };
  });
  await audit(req.user.id, 'payslip.adjust', 'payslip', req.params.id, { reason: b.reason });
  res.json(out);
}));

const payBody = strictObj({ mode: z.enum(['bank_transfer', 'cash', 'cheque', 'upi']), reference: z.string().trim().max(80).optional() });
/** Accountant disburses one payslip. Atomic pending→paid; a double click or retry can never pay twice. */
r.post('/payslips/:id/pay', accountantOnly, idempotent('payroll.pay'), validate({ params: idParam, body: payBody }), asyncHandler(async (req, res) => {
  const out = await withTransaction(async (c) => {
    const { rows } = await c.query(
      `UPDATE payslips SET status='paid', paid_at=now(), paid_by=$2, payment_mode=$3, reference=$4, updated_at=now() WHERE id=$1 AND status='pending' RETURNING id, run_id, net, paid_at`,
      [req.params.id, req.user.id, req.body.mode, req.body.reference ?? null]);
    if (!rows[0]) {
      const ex = await c.query('SELECT status FROM payslips WHERE id=$1', [req.params.id]);
      throw ex.rowCount ? conflict('This salary has already been paid', 'ALREADY_PAID') : notFound('Payslip not found');
    }
    await closeRunIfDone(c, rows[0].run_id);
    return rows[0];
  });
  await audit(req.user.id, 'payroll.pay', 'payslip', out.id, { net: out.net, mode: req.body.mode });
  res.status(201).json({ id: out.id, net: out.net, paidAt: out.paid_at });
}));

r.post('/runs/:id/pay-all', accountantOnly, validate({ params: idParam, body: payBody }), asyncHandler(async (req, res) => {
  const out = await withTransaction(async (c) => {
    const { rows } = await c.query(
      `UPDATE payslips SET status='paid', paid_at=now(), paid_by=$2, payment_mode=$3, reference=$4, updated_at=now() WHERE run_id=$1 AND status='pending' RETURNING net`,
      [req.params.id, req.user.id, req.body.mode, req.body.reference ?? null]);
    await closeRunIfDone(c, Number(req.params.id));
    return { paid: rows.length, total: r2(rows.reduce((a, x) => a + x.net, 0)) };
  });
  await audit(req.user.id, 'payroll.pay_all', 'run', req.params.id, out);
  res.json(out);
}));

/* ============================ professor: own salary only ============================ */
r.get('/me', requireRole('professor', 'lab_assistant'), asyncHandler(async (req, res) => {
  const { rows } = await query(`${STAFF_SQL} WHERE u.id=$1`, [req.user.id]);
  const slips = await query(`${SLIP_SQL} WHERE p.professor_id=$1 ORDER BY pr.month DESC LIMIT 36`, [req.user.id]);
  res.json({ ...shapeStaff(rows[0]), payslips: slips.rows });
}));
r.get('/me/payslips/:id', requireRole('professor', 'lab_assistant'), validate({ params: idParam }), asyncHandler(async (req, res) => {
  const { rows } = await query(`${SLIP_SQL} WHERE p.id=$1 AND p.professor_id=$2`, [req.params.id, req.user.id]);
  if (!rows[0]) throw notFound('Payslip not found'); // other people's payslips look identical to non-existent ones
  res.json(rows[0]);
}));

export default r;
