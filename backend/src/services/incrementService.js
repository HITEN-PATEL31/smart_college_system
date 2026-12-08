// Yearly salary increments: preview / apply a cycle, and the hourly auto-apply job.
import { withTransaction, audit } from '../db.js';
import { notFound } from '../utils.js';
import { applyIncrement, incrementEligible, yearsOfService, computeStructure, r2 } from '../lib/payroll.js';

const ELIGIBLE_SQL = `
  SELECT u.id, u.full_name, u.login_id, sd.staff_type, sd.joining_date, k.name AS rank_name, k.increment_percent,
         s.basic, s.hra, s.da, s.other_allowance, s.pf_percent, s.tax_percent, s.other_deduction
    FROM staff_directory sd JOIN users u ON u.id=sd.user_id AND u.status='active'
    JOIN faculty_ranks k ON k.id=sd.rank_id JOIN salary_structures s ON s.professor_id=sd.user_id
   WHERE NOT EXISTS (SELECT 1 FROM increment_log l WHERE l.cycle_id=$1 AND l.user_id=u.id) AND k.increment_percent > 0`;
const structOf = (x) => ({ basic: x.basic, hra: x.hra, da: x.da, otherAllowance: x.other_allowance, pfPercent: x.pf_percent, taxPercent: x.tax_percent, otherDeduction: x.other_deduction });

async function plan(c, cycle) {
  const { rows } = await c.query(ELIGIBLE_SQL, [cycle.id]);
  const out = [];
  for (const x of rows) {
    if (!incrementEligible(x.joining_date, cycle.effective_date)) continue;
    const before = structOf(x); const after = applyIncrement(before, x.increment_percent);
    out.push({ id: x.id, fullName: x.full_name, loginId: x.login_id, staffType: x.staff_type, rankName: x.rank_name, years: yearsOfService(x.joining_date, cycle.effective_date), percent: x.increment_percent, before, after, oldNet: computeStructure(before).net, newNet: computeStructure(after).net });
  }
  return out;
}

export async function previewCycle(c, cycleId) {
  const cycle = (await c.query('SELECT * FROM increment_cycles WHERE id=$1', [cycleId])).rows[0];
  if (!cycle) throw notFound('Increment cycle not found');
  const rows = cycle.status === 'applied' ? [] : await plan(c, cycle);
  const extra = r2(rows.reduce((a, x) => a + (x.newNet - x.oldNet), 0));
  return { cycle, staff: rows, count: rows.length, monthlyIncrease: extra };
}

/** Applies a cycle once. Concurrency-safe: row lock + status check + (cycle, user) uniqueness. */
export async function applyCycle(c, cycleId, userId = null) {
  const cycle = (await c.query('SELECT * FROM increment_cycles WHERE id=$1 FOR UPDATE', [cycleId])).rows[0];
  if (!cycle) throw notFound('Increment cycle not found');
  if (cycle.status === 'applied') return { alreadyApplied: true, summary: cycle.summary };
  const rows = await plan(c, cycle);
  if (rows.length) {
    const ids = rows.map((x) => x.id);
    await c.query(
      `UPDATE salary_structures s SET basic=t.b, hra=t.h, da=t.d, version=s.version+1, updated_by=$5, updated_at=now()
         FROM unnest($1::uuid[], $2::numeric[], $3::numeric[], $4::numeric[]) AS t(id, b, h, d) WHERE s.professor_id=t.id`,
      [ids, rows.map((x) => x.after.basic), rows.map((x) => x.after.hra), rows.map((x) => x.after.da), userId]);
    await c.query(
      `INSERT INTO salary_revisions (professor_id, old_values, new_values, reason, changed_by)
       SELECT t.id, jsonb_build_object('basic', t.ob, 'hra', t.oh, 'da', t.od), jsonb_build_object('basic', t.nb, 'hra', t.nh, 'da', t.nd), t.reason, $9
         FROM unnest($1::uuid[], $2::numeric[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::text[]) AS t(id, ob, oh, od, nb, nh, nd, reason)`,
      [ids, rows.map((x) => x.before.basic), rows.map((x) => x.before.hra), rows.map((x) => x.before.da), rows.map((x) => x.after.basic), rows.map((x) => x.after.hra), rows.map((x) => x.after.da),
        rows.map((x) => `${cycle.name} (+${x.percent}% for ${x.years} completed years)`), userId]);
    await c.query(
      `INSERT INTO increment_log (cycle_id, user_id, old_basic, new_basic, percent)
       SELECT $1, t.id, t.o, t.n, t.p FROM unnest($2::uuid[], $3::numeric[], $4::numeric[], $5::numeric[]) AS t(id, o, n, p)`,
      [cycle.id, ids, rows.map((x) => x.before.basic), rows.map((x) => x.after.basic), rows.map((x) => x.percent)]);
  }
  const summary = { staff: rows.length, monthlyIncrease: r2(rows.reduce((a, x) => a + (x.newNet - x.oldNet), 0)) };
  await c.query("UPDATE increment_cycles SET status='applied', applied_at=now(), applied_by=$2, summary=$3 WHERE id=$1", [cycle.id, userId, JSON.stringify(summary)]);
  await audit(userId, 'increment.apply', 'cycle', cycle.id, summary, c);
  return { alreadyApplied: false, summary };
}

export async function runDueIncrements(pool) {
  const { rows } = await pool.query("SELECT id FROM increment_cycles WHERE status='scheduled' AND auto_apply AND effective_date <= current_date ORDER BY effective_date");
  const done = [];
  for (const t of rows) {
    try {
      const out = await withTransaction(async (c) => ((await c.query("SELECT pg_try_advisory_xact_lock(hashtext('inc-' || $1::text)) ok", [t.id])).rows[0].ok ? applyCycle(c, t.id, null) : null));
      if (out && !out.alreadyApplied) done.push({ id: t.id, ...out.summary });
    } catch (e) { console.error(`[increments] cycle ${t.id} failed:`, e.message); }
  }
  return done;
}
