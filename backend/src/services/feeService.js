// Semester start: promote students (optional) and turn fee templates into fee structures + invoices for every class.
import { withTransaction, audit } from '../db.js';
import { notFound } from '../utils.js';

// $1 = promoted student ids, or NULL when nobody was promoted (then every active student is billed)
const BILLABLE_CLASSES = `
  SELECT DISTINCT sp.dept_id, sp.semester FROM student_profiles sp JOIN users u ON u.id = sp.user_id
   WHERE u.status = 'active' AND sp.graduated_at IS NULL AND ($1::uuid[] IS NULL OR sp.user_id = ANY($1::uuid[]))`;

/** What starting the term would do — no writes. */
export async function previewTerm(c, termId) {
  const term = (await c.query('SELECT * FROM academic_terms WHERE id=$1', [termId])).rows[0];
  if (!term) throw notFound('Term not found');
  // promoted students land in semester+1; students already in the last semester graduate (not promoted, not billed)
  const { rows: cohorts } = await c.query(
    `SELECT sp.dept_id, d.code AS dept_code,
            CASE WHEN $1::boolean THEN sp.semester + 1 ELSE sp.semester END AS semester,
            count(*)::int AS students
       FROM student_profiles sp JOIN users u ON u.id=sp.user_id JOIN departments d ON d.id=sp.dept_id
      WHERE u.status='active' AND (NOT $1::boolean OR (sp.semester < $2 AND NOT sp.detained))
      GROUP BY 1, 2, 3 ORDER BY 2, 3`, [term.promote_students, term.max_semester]);
  const graduating = term.promote_students
    ? (await c.query("SELECT count(*)::int n FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE u.status='active' AND sp.semester >= $1 AND NOT sp.detained", [term.max_semester])).rows[0].n : 0;
  const heldBack = term.promote_students ? (await c.query("SELECT count(*)::int n FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE u.status='active' AND sp.detained")).rows[0].n : 0;
  const { rows: templates } = await c.query('SELECT * FROM fee_templates WHERE active ORDER BY name');
  let invoices = 0; let amount = 0; const lines = [];
  for (const k of cohorts) {
    for (const t of templates) {
      if ((t.dept_id && t.dept_id !== k.dept_id) || (t.semester && t.semester !== k.semester)) continue;
      invoices += k.students; amount += k.students * t.amount;
      lines.push({ deptCode: k.dept_code, semester: k.semester, fee: t.name, students: k.students, amount: t.amount, dueDate: dueDate(term.start_date, t.due_days) });
    }
  }
  return { term, promoting: term.promote_students ? cohorts.reduce((a, k) => a + k.students, 0) : 0, graduating, heldBack, invoices, amount: Math.round(amount * 100) / 100, lines, templates: templates.length };
}
const dueDate = (start, days) => { const d = new Date(`${String(start).slice(0, 10)}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

/**
 * Starts a term inside the caller's transaction. Safe to call twice (the second call is a no-op) and safe to run
 * from several server workers at once (row lock + status check).
 */
export async function startTerm(c, termId, userId = null) {
  const term = (await c.query('SELECT * FROM academic_terms WHERE id=$1 FOR UPDATE', [termId])).rows[0];
  if (!term) throw notFound('Term not found');
  if (term.status === 'started') return { alreadyStarted: true, summary: term.summary };
  await c.query("SELECT pg_advisory_xact_lock(hashtext('timetable'))"); // promotion detaches students from divisions

  let promotedIds = null; let graduating = 0; let heldBack = 0;
  if (term.promote_students) {
    // Divisions are permanent: every promoted student keeps the division name they already have (A stays A) in the next semester.
    // Detained students are held back — not promoted, division untouched until the admin chooses a new one for them.
    await c.query(
      `INSERT INTO divisions (dept_id, semester, name, mentor_id)
       SELECT DISTINCT ON (sp.dept_id, sp.semester, dv.name) sp.dept_id, sp.semester + 1, dv.name, dv.mentor_id
         FROM student_profiles sp JOIN users u ON u.id = sp.user_id JOIN divisions dv ON dv.id = sp.division_id
        WHERE u.status = 'active' AND sp.semester < $1 AND NOT sp.detained
       ON CONFLICT (dept_id, semester, name) DO NOTHING`, [term.max_semester]);
    // a division that already existed without a class teacher inherits the one it had last semester
    await c.query(
      `UPDATE divisions n SET mentor_id = o.mentor_id FROM divisions o
        WHERE n.dept_id = o.dept_id AND n.semester = o.semester + 1 AND n.name = o.name AND n.mentor_id IS NULL AND o.mentor_id IS NOT NULL`);
    const r = await c.query(
      `UPDATE student_profiles sp SET semester = sp.semester + 1,
              division_id = (SELECT n.id FROM divisions o JOIN divisions n ON n.dept_id = o.dept_id AND n.semester = o.semester + 1 AND n.name = o.name WHERE o.id = sp.division_id)
         FROM users u WHERE u.id = sp.user_id AND u.status = 'active' AND sp.semester < $1 AND NOT sp.detained RETURNING sp.user_id`, [term.max_semester]);
    promotedIds = r.rows.map((x) => x.user_id);
    graduating = (await c.query("SELECT count(*)::int n FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE u.status='active' AND sp.semester >= $1 AND NOT sp.detained AND NOT (sp.user_id = ANY($2::uuid[]))", [term.max_semester, promotedIds])).rows[0].n;
    heldBack = (await c.query("SELECT count(*)::int n FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE u.status='active' AND sp.detained")).rows[0].n;
  }

  const structures = await c.query(
    `INSERT INTO fee_structures (name, dept_id, semester, amount, due_date, created_by, term_id, template_id)
     SELECT t.name || ' — ' || $2, k.dept_id, k.semester, t.amount, $3::date + t.due_days, $4, $5, t.id
       FROM (${BILLABLE_CLASSES}) k
       JOIN fee_templates t ON t.active AND (t.dept_id IS NULL OR t.dept_id = k.dept_id) AND (t.semester IS NULL OR t.semester = k.semester)
     ON CONFLICT (name, dept_id, semester) DO NOTHING RETURNING id`,
    [promotedIds, term.name, term.start_date, userId, term.id]);

  const invoices = await c.query(
    `INSERT INTO fee_invoices (student_id, structure_id, amount, due_date)
     SELECT sp.user_id, f.id, f.amount, f.due_date
       FROM fee_structures f JOIN student_profiles sp ON sp.dept_id=f.dept_id AND sp.semester=f.semester JOIN users u ON u.id=sp.user_id AND u.status='active'
      WHERE f.term_id=$1 AND sp.graduated_at IS NULL AND ($2::uuid[] IS NULL OR sp.user_id = ANY($2::uuid[]))
     ON CONFLICT (student_id, structure_id) DO NOTHING RETURNING amount`,
    [term.id, promotedIds]);

  const summary = {
    promoted: promotedIds ? promotedIds.length : 0, graduating, heldBack, structures: structures.rowCount, invoices: invoices.rowCount,
    amount: Math.round(invoices.rows.reduce((a, r) => a + r.amount, 0) * 100) / 100,
  };
  await c.query("UPDATE academic_terms SET status='started', started_at=now(), started_by=$2, summary=$3 WHERE id=$1", [term.id, userId, JSON.stringify(summary)]);
  await audit(userId, 'term.start', 'term', term.id, summary, c);
  return { alreadyStarted: false, summary };
}

/** Called on boot and hourly: starts every auto-start term whose start date has arrived. */
export async function runDueTerms(pool) {
  const { rows } = await pool.query("SELECT id FROM academic_terms WHERE status='scheduled' AND auto_start AND start_date <= current_date ORDER BY start_date");
  const started = [];
  for (const t of rows) {
    try {
      const out = await withTransaction(async (c) => {
        // only one worker/process proceeds; the others skip instantly
        const got = (await c.query("SELECT pg_try_advisory_xact_lock(hashtext('term-' || $1::text)) ok", [t.id])).rows[0].ok;
        return got ? startTerm(c, t.id, null) : null;
      });
      if (out && !out.alreadyStarted) started.push({ id: t.id, ...out.summary });
    } catch (e) { console.error(`[terms] failed to start term ${t.id}:`, e.message); }
  }
  return started;
}
