// DB orchestration for the timetable module. Every function takes a pg client/pool (`c`) so it can run
// inside a transaction (generation under an advisory lock) or from scripts (db-init seeding).
import { z } from 'zod';
import { HttpError, badRequest, forbidden, notFound, conflict } from '../utils.js';
import {
  DEFAULT_CONFIG, buildPeriods, availabilityFromRows, generateTimetable, validatePlacement, analyzeTimetable, suggestMoves,
  previewAvailabilityImpact, toMin,
} from '../lib/timetable.js';

/* -------------------------------- config ---------------------------------- */
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const configSchema = z.object({
  periodsPerDay: z.number().int().min(1).max(12),
  startTime: time,
  periodMinutes: z.number().int().min(20).max(180),
  breaks: z.array(z.object({ afterPeriod: z.number().int().min(1).max(11), minutes: z.number().int().min(5).max(120) }).strict()).max(6),
  workingDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
}).strict().superRefine((v, ctx) => {
  if (new Set(v.workingDays).size !== v.workingDays.length) ctx.addIssue({ code: 'custom', message: 'Duplicate working day' });
  if (new Set(v.breaks.map((b) => b.afterPeriod)).size !== v.breaks.length) ctx.addIssue({ code: 'custom', message: 'Duplicate break' });
  if (v.breaks.some((b) => b.afterPeriod >= v.periodsPerDay)) ctx.addIssue({ code: 'custom', message: 'A break must come between two periods' });
  if (toMin(v.startTime) + v.periodsPerDay * v.periodMinutes + v.breaks.reduce((a, b) => a + b.minutes, 0) > 24 * 60) ctx.addIssue({ code: 'custom', message: 'The day runs past midnight' });
});

export async function getConfig(c) {
  const { rows } = await c.query("SELECT value FROM site_settings WHERE key='timetable'");
  const parsed = configSchema.safeParse(rows[0]?.value);
  return parsed.success ? parsed.data : DEFAULT_CONFIG;
}
export async function saveConfig(c, cfg, userId) {
  await c.query(
    `INSERT INTO site_settings (key, value, updated_by, updated_at) VALUES ('timetable',$1,$2,now())
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`, [JSON.stringify(cfg), userId]);
  // slots that no longer fit the new grid are dropped (they would be invisible/invalid)
  const del = await c.query('DELETE FROM timetable_slots WHERE period > $1 OR NOT (weekday = ANY($2::int[]))', [cfg.periodsPerDay, cfg.workingDays]);
  return { removedSlots: del.rowCount };
}

/* ----------------------------- permissions -------------------------------- */
/** Admin: always. Professor: only with an admin-granted permission covering the department. */
export async function canManage(c, user, deptId) {
  if (user.role === 'admin') return true;
  if (user.role !== 'professor') return false;
  const { rowCount } = await c.query(
    'SELECT 1 FROM timetable_permissions WHERE professor_id=$1 AND (dept_id IS NULL OR dept_id=$2)', [user.id, deptId ?? -1]);
  return rowCount > 0;
}
export async function assertCanManage(c, user, deptId) {
  if (!(await canManage(c, user, deptId))) throw forbidden('You have not been given permission to manage this timetable', 'TIMETABLE_FORBIDDEN');
}
/** Returns 'all' | number[] (department ids) | [] */
export async function managedDepts(c, user) {
  if (user.role === 'admin') return 'all';
  if (user.role !== 'professor') return [];
  const { rows } = await c.query('SELECT dept_id FROM timetable_permissions WHERE professor_id=$1', [user.id]);
  if (rows.some((r) => r.dept_id === null)) return 'all';
  return rows.map((r) => r.dept_id);
}

/* ------------------------------- loaders ---------------------------------- */
const SLOT_SELECT = `
  SELECT t.id, t.division_id AS "divisionId", t.weekday, t.period, t.subject_id AS "subjectId", t.professor_id AS "professorId",
         t.room_id AS "roomId", t.locked, s.code AS "subjectCode", s.name AS "subjectName", s.credits,
         u.full_name AS "professorName", r.name AS "roomName", dv.name AS "divisionName", dv.semester, dp.code AS "deptCode", dv.dept_id AS "deptId"
    FROM timetable_slots t
    JOIN subjects s ON s.id=t.subject_id JOIN users u ON u.id=t.professor_id
    JOIN divisions dv ON dv.id=t.division_id JOIN departments dp ON dp.id=dv.dept_id
    LEFT JOIN rooms r ON r.id=t.room_id`;

export async function listSlots(c, where = 'TRUE', params = []) {
  const { rows } = await c.query(`${SLOT_SELECT} WHERE ${where} ORDER BY t.weekday, t.period`, params);
  return rows;
}
const loadRooms = async (c) => (await c.query('SELECT id, name, capacity FROM rooms ORDER BY name')).rows;
async function loadAvailability(c, professorIds = null) {
  const { rows } = await c.query(
    `SELECT professor_id AS "professorId", weekday, to_char(start_time,'HH24:MI') AS start, to_char(end_time,'HH24:MI') AS "end"
       FROM professor_availability WHERE ($1::uuid[] IS NULL OR professor_id = ANY($1::uuid[]))`, [professorIds]);
  return availabilityFromRows(rows);
}
export async function getAvailabilityRows(c, professorId) {
  const { rows } = await c.query(
    `SELECT weekday, to_char(start_time,'HH24:MI') AS start, to_char(end_time,'HH24:MI') AS "end" FROM professor_availability WHERE professor_id=$1 ORDER BY weekday`, [professorId]);
  return rows;
}

async function loadClass(c, deptId, semester) {
  const divs = await
    c.query(`SELECT dv.id, dv.name, dv.dept_id AS "deptId", dv.semester, dp.code AS "deptCode", dv.mentor_id AS "mentorId", (SELECT full_name FROM users WHERE id=dv.mentor_id) AS "mentorName",
                    (SELECT count(*) FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.division_id=dv.id AND u.status='active')::int AS size
               FROM divisions dv JOIN departments dp ON dp.id=dv.dept_id WHERE dv.dept_id=$1 AND dv.semester=$2 ORDER BY dv.name`, [deptId, semester]);
  const subs = await
    c.query(`SELECT s.id, s.code, s.name, s.credits, s.weekly_periods AS weekly, s.professor_id AS "professorId", u.full_name AS "professorName"
               FROM subjects s LEFT JOIN users u ON u.id=s.professor_id WHERE s.dept_id=$1 AND s.semester=$2 ORDER BY s.code`, [deptId, semester]);
  const asg = await c.query('SELECT a.subject_id, a.division_id, a.professor_id, u.full_name FROM subject_division_professors a JOIN users u ON u.id=a.professor_id JOIN subjects s ON s.id=a.subject_id WHERE s.dept_id=$1 AND s.semester=$2', [deptId, semester]);
  const over = new Map(asg.rows.map((x) => [`${x.subject_id}|${x.division_id}`, { professorId: x.professor_id, professorName: x.full_name }]));
  /** Effective teacher of a subject in one division (division override, else the subject's default professor). */
  const teacherOf = (subject, divisionId) => over.get(`${subject.id}|${divisionId}`) || (subject.professorId ? { professorId: subject.professorId, professorName: subject.professorName } : null);
  return { divisions: divs.rows, subjects: subs.rows, teacherOf, over };
}

function makeMaps(divisions, subjects, professorsRows = []) {
  return {
    subjects: new Map(subjects.map((s) => [s.id, s])),
    professors: new Map([...subjects.filter((s) => s.professorId).map((s) => [s.professorId, s.professorName]), ...professorsRows.map((p) => [p.id, p.name])]),
    divisions: new Map(divisions.map((d) => [d.id, { ...d, label: `${d.deptCode} S${d.semester}-${d.name}` }])),
  };
}

/* ------------------------------ generation -------------------------------- */
/**
 * Generates (and optionally saves) timetables for every division of one class.
 * commit=false → preview only. commit=true must run inside a transaction (we take a global advisory lock so two
 * managers cannot generate against stale data at the same time).
 */
export async function generateForClass(c, { deptId, semester, divisionIds = null, commit = false, seed = 1, keepLocked = true, userId = null }) {
  if (commit) await c.query("SELECT pg_advisory_xact_lock(hashtext('timetable'))");
  const cfg = await getConfig(c);
  const { divisions: all, subjects, teacherOf } = await loadClass(c, deptId, semester);
  const divisions = divisionIds ? all.filter((d) => divisionIds.includes(d.id)) : all;
  if (!divisions.length) throw badRequest('No divisions for this class yet — create them first (Divisions tab).');
  if (divisionIds && divisions.length !== new Set(divisionIds).size) throw badRequest('Unknown division');
  const scopeIds = divisions.map((d) => d.id);

  const professorIds = [...new Set(divisions.flatMap((d) => subjects.filter((s) => s.weekly > 0).map((s) => teacherOf(s, d.id)?.professorId)).filter(Boolean))];
  const availability = await loadAvailability(c, professorIds.length ? professorIds : null);
  const rooms = await loadRooms(c);
  const fixedRes = await
    c.query(
      `SELECT division_id AS "divisionId", weekday, period, subject_id AS "subjectId", professor_id AS "professorId", room_id AS "roomId", locked
         FROM timetable_slots WHERE division_id <> ALL($1::int[]) OR ($2::boolean AND locked)`, [scopeIds, keepLocked]);
  const fixed = fixedRes.rows;
  const lockedHere = fixed.filter((x) => scopeIds.includes(x.divisionId));

  const lessons = [];
  const unplannable = [];
  for (const d of divisions) {
    for (const s of subjects) {
      const teacher = teacherOf(s, d.id);
      if (!teacher) { if (s.weekly > 0) unplannable.push({ divisionId: d.id, subjectId: s.id, missing: s.weekly, reason: `No professor assigned to this subject for division ${d.name}` }); continue; }
      const have = lockedHere.filter((x) => x.divisionId === d.id && x.subjectId === s.id).length;
      lessons.push({ divisionId: d.id, subjectId: s.id, professorId: teacher.professorId, count: Math.max(0, s.weekly - have), credits: Number(s.credits) });
    }
  }
  const result = generateTimetable({ divisions, lessons, config: cfg, availability, fixed, rooms, seed });
  const unplaced = [...unplannable, ...result.unplaced.map((u) => ({ ...u, reason: 'No free period where the division, the professor and a room are all available' }))];

  if (commit) {
    await c.query(`DELETE FROM timetable_slots WHERE division_id = ANY($1::int[]) AND ${keepLocked ? 'NOT locked' : 'TRUE'}`, [scopeIds]);
    if (result.slots.length) {
      try {
        await c.query(
          `INSERT INTO timetable_slots (division_id, weekday, period, subject_id, professor_id, room_id, updated_by)
           SELECT d, w, p, s, pr, rm, $7 FROM unnest($1::int[], $2::int[], $3::int[], $4::int[], $5::uuid[], $6::int[]) AS t(d, w, p, s, pr, rm)`,
          [result.slots.map((x) => x.divisionId), result.slots.map((x) => x.weekday), result.slots.map((x) => x.period), result.slots.map((x) => x.subjectId), result.slots.map((x) => x.professorId), result.slots.map((x) => x.roomId), userId]);
      } catch (e) { throw mapSlotError(e); }
    }
  }
  const maps = makeMaps(divisions, subjects);
  const teacherName = new Map(divisions.flatMap((d) => subjects.map((s) => teacherOf(s, d.id))).filter(Boolean).map((t) => [t.professorId, t.professorName]));
  const preview = result.slots.map((x) => ({
    ...x, divisionName: maps.divisions.get(x.divisionId).name, subjectCode: maps.subjects.get(x.subjectId).code, subjectName: maps.subjects.get(x.subjectId).name,
    professorName: teacherName.get(x.professorId), roomName: rooms.find((r) => r.id === x.roomId)?.name ?? null, locked: false,
  }));
  return { committed: commit, seed, cost: result.cost, placed: result.slots.length, kept: lockedHere.length, unplaced, slots: preview };
}

export function mapSlotError(e) {
  if (e.code === '23505') {
    if (e.constraint === 'slots_professor_uq') return conflict('That professor is already teaching another class in that period', 'PROFESSOR_BUSY');
    if (e.constraint === 'slots_room_uq') return conflict('That room is already in use in that period', 'ROOM_BUSY');
    if (e.constraint === 'slots_division_uq') return conflict('This division already has a class in that period', 'DIVISION_BUSY');
  }
  return e;
}

/* ------------------------------ manual edits ------------------------------ */
export async function loadAllSlotsForValidation(c) {
  const { rows } = await c.query('SELECT id, division_id AS "divisionId", weekday, period, subject_id AS "subjectId", professor_id AS "professorId", room_id AS "roomId" FROM timetable_slots');
  return rows;
}

export async function placeSlot(c, { divisionId, weekday, period, subjectId, roomId = null, locked = false, force = false, userId, slotId = null }) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('timetable'))");
  const { rows: dv } = await c.query('SELECT id, dept_id, semester FROM divisions WHERE id=$1', [divisionId]);
  if (!dv[0]) throw notFound('Division not found');
  const { rows: sj } = await c.query(
    `SELECT s.id, s.dept_id, s.semester, COALESCE(a.professor_id, s.professor_id) AS professor_id FROM subjects s
       LEFT JOIN subject_division_professors a ON a.subject_id=s.id AND a.division_id=$2 WHERE s.id=$1`, [subjectId, divisionId]);
  if (!sj[0] || sj[0].dept_id !== dv[0].dept_id || sj[0].semester !== dv[0].semester) throw badRequest('That subject does not belong to this division’s class');
  if (!sj[0].professor_id) throw badRequest('Assign a professor to this subject for this division first (Subjects & Teachers)');
  const cfg = await getConfig(c);
  const candidate = { divisionId, weekday, period, subjectId, professorId: sj[0].professor_id, roomId };
  const problems = validatePlacement({
    slots: await loadAllSlotsForValidation(c), candidate, config: cfg, availability: await loadAvailability(c, [sj[0].professor_id]), ignoreSlotId: slotId,
  });
  const hard = problems.filter((p) => !p.soft);
  if (hard.length) throw new HttpError(409, hard[0].message, { code: hard[0].code, details: hard });
  const soft = problems.filter((p) => p.soft);
  if (soft.length && !force) throw new HttpError(409, soft[0].message + ' — confirm to override', { code: soft[0].code, details: soft });
  try {
    if (slotId) {
      const { rowCount } = await c.query(
        `UPDATE timetable_slots SET division_id=$2, weekday=$3, period=$4, subject_id=$5, professor_id=$6, room_id=$7, locked=$8, updated_by=$9, updated_at=now() WHERE id=$1`,
        [slotId, divisionId, weekday, period, subjectId, sj[0].professor_id, roomId, locked, userId]);
      if (!rowCount) throw notFound('Slot not found');
      return { id: slotId };
    }
    const { rows: ins } = await c.query(
      `INSERT INTO timetable_slots (division_id, weekday, period, subject_id, professor_id, room_id, locked, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [divisionId, weekday, period, subjectId, sj[0].professor_id, roomId, locked, userId]);
    return { id: ins[0].id };
  } catch (e) { throw mapSlotError(e); }
}

export async function moveSlot(c, { slotId, weekday, period, roomId, force, userId }) {
  const { rows } = await c.query('SELECT division_id, subject_id, room_id, locked FROM timetable_slots WHERE id=$1', [slotId]);
  if (!rows[0]) throw notFound('Slot not found');
  return placeSlot(c, { divisionId: rows[0].division_id, weekday, period, subjectId: rows[0].subject_id, roomId: roomId === undefined ? rows[0].room_id : roomId, locked: rows[0].locked, force, userId, slotId });
}

/* ------------------------------ analysis ---------------------------------- */
async function analysisContext(c, { deptId, semester, professorId = null }) {
  const cfg = await getConfig(c);
  const rooms = await loadRooms(c);
  if (professorId) {
    const slots = await listSlots(c, 't.professor_id=$1', [professorId]);
    const all = await loadAllSlotsForValidation(c);
    const { rows: pr } = await c.query('SELECT id, full_name AS name FROM users WHERE id=$1', [professorId]);
    const divIds = [...new Set(slots.map((s) => s.divisionId))];
    const { rows: dvs } = divIds.length ? await c.query(`SELECT dv.id, dv.name, dv.semester, dp.code AS "deptCode", 0 AS size FROM divisions dv JOIN departments dp ON dp.id=dv.dept_id WHERE dv.id = ANY($1::int[])`, [divIds]) : { rows: [] };
    const { rows: sbs } = await c.query('SELECT id, code, name, credits FROM subjects WHERE id = ANY($1::int[])', [[...new Set(slots.map((x) => x.subjectId))]]);
    const maps = makeMaps(dvs, sbs.map((s) => ({ ...s, credits: Number(s.credits) })), pr);
    return { cfg, rooms, slots: all, scopeSlots: slots, availability: await loadAvailability(c, [professorId]), ...maps, requirements: [] };
  }
  const { divisions, subjects, teacherOf } = await loadClass(c, deptId, semester);
  const slots = await listSlots(c, 't.division_id = ANY($1::int[])', [divisions.map((d) => d.id)]);
  const all = await loadAllSlotsForValidation(c);
  const teachers = divisions.flatMap((d) => subjects.map((s) => teacherOf(s, d.id))).filter(Boolean);
  const profIds = [...new Set(teachers.map((t) => t.professorId))];
  const maps = makeMaps(divisions, subjects.map((s) => ({ ...s, credits: Number(s.credits) })), teachers.map((t) => ({ id: t.professorId, name: t.professorName })));
  const requirements = divisions.flatMap((d) => subjects.filter((s) => teacherOf(s, d.id) && s.weekly > 0).map((s) => ({ divisionId: d.id, subjectId: s.id, weekly: s.weekly })));
  return { cfg, rooms, slots: all, scopeSlots: slots, availability: await loadAvailability(c, profIds.length ? profIds : null), ...maps, requirements };
}

export async function analyzeClass(c, { deptId, semester }) {
  const x = await analysisContext(c, { deptId, semester });
  const scopeIds = new Set(x.scopeSlots.map((s) => s.id));
  // analyse only this class's slots, but let suggested moves see the whole campus (professor/room conflicts)
  const inScope = x.slots.filter((s) => scopeIds.has(s.id));
  const sugg = analyzeTimetable({ slots: inScope, config: x.cfg, availability: x.availability, subjects: x.subjects, professors: x.professors, divisions: x.divisions, requirements: x.requirements, rooms: x.rooms });
  return reFix(sugg, x);
}
export async function analyzeProfessor(c, professorId) {
  const x = await analysisContext(c, { professorId });
  const mine = x.slots.filter((s) => s.professorId === professorId);
  const sugg = analyzeTimetable({ slots: mine, config: x.cfg, availability: x.availability, subjects: x.subjects, professors: x.professors, divisions: x.divisions, rooms: x.rooms, professorId });
  const days = {};
  for (const s of mine) days[s.weekday] = (days[s.weekday] || 0) + 1;
  return { suggestions: sugg.map((x) => ({ ...x, fix: null })), loadByDay: days, totalPeriods: mine.length };
}
// moves proposed while looking at only part of the campus must still respect the full campus
function reFix(sugg, x) {
  return sugg.map((s) => {
    if (!s.fix) return s;
    const slot = x.slots.find((y) => y.id === s.slotId);
    if (!slot) return s;
    const alt = suggestMoves({ slot, slots: x.slots, config: x.cfg, availability: x.availability, rooms: x.rooms, sizeOf: (id) => x.divisions.get(id)?.size || 0, credits: x.subjects.get(slot.subjectId)?.credits, limit: 1 })[0];
    return { ...s, fix: alt ? { slotId: slot.id, weekday: alt.weekday, period: alt.period, roomId: alt.roomId, label: s.fix.label.replace(/Move to .*/, `Move to ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][alt.weekday]} ${alt.start}–${alt.end}`) } : null };
  });
}

export async function alternativesFor(c, slotId) {
  const { rows } = await c.query('SELECT division_id AS "divisionId", subject_id AS "subjectId" FROM timetable_slots WHERE id=$1', [slotId]);
  if (!rows[0]) throw notFound('Slot not found');
  const cfg = await getConfig(c);
  const all = await loadAllSlotsForValidation(c);
  const slot = all.find((s) => s.id === slotId);
  const { rows: sj } = await c.query('SELECT credits FROM subjects WHERE id=$1', [slot.subjectId]);
  return suggestMoves({ slot, slots: all, config: cfg, availability: await loadAvailability(c, [slot.professorId]), rooms: await loadRooms(c), credits: Number(sj[0].credits), limit: 5 });
}

/* ---------------------------- availability -------------------------------- */
export const windowsSchema = z.object({
  windows: z.array(z.object({ weekday: z.number().int().min(0).max(6), start: time, end: time }).strict().refine((w) => w.end > w.start, 'End must be after start')).max(7),
}).strict().superRefine((v, ctx) => { if (new Set(v.windows.map((w) => w.weekday)).size !== v.windows.length) ctx.addIssue({ code: 'custom', message: 'One window per weekday' }); });

const toMap = (windows) => new Map(windows.map((w) => [w.weekday, { startMin: toMin(w.start), endMin: toMin(w.end) }]));

export async function previewAvailability(c, professorId, windows) {
  const cfg = await getConfig(c);
  const all = await loadAllSlotsForValidation(c);
  const current = await loadAvailability(c, [professorId]);
  const { rows: sbs } = await c.query('SELECT id, credits FROM subjects WHERE professor_id=$1', [professorId]);
  const subjects = new Map(sbs.map((s) => [s.id, { credits: Number(s.credits) }]));
  const conflicts = previewAvailabilityImpact({ professorId, proposed: toMap(windows), slots: all, config: cfg, availability: current, rooms: await loadRooms(c), subjects });
  const names = (await c.query(`SELECT dv.id, dp.code || ' S' || dv.semester || '-' || dv.name AS label FROM divisions dv JOIN departments dp ON dp.id=dv.dept_id`)).rows;
  const subjNames = (await c.query('SELECT id, name FROM subjects WHERE professor_id=$1', [professorId])).rows;
  return conflicts.map((x) => ({ ...x, divisionLabel: names.find((n) => n.id === x.divisionId)?.label, subjectName: subjNames.find((n) => n.id === x.subjectId)?.name }));
}

export async function saveAvailability(c, professorId, windows) {
  await c.query('DELETE FROM professor_availability WHERE professor_id=$1', [professorId]);
  if (windows.length) {
    await c.query(
      `INSERT INTO professor_availability (professor_id, weekday, start_time, end_time)
       SELECT $1, w, s::time, e::time FROM unnest($2::int[], $3::text[], $4::text[]) AS t(w, s, e)`,
      [professorId, windows.map((w) => w.weekday), windows.map((w) => w.start), windows.map((w) => w.end)]);
  }
}

/* --------------------------- divisions & students -------------------------- */
export async function autoSplitDivisions(c, { deptId, semester, count, sortBy = 'name' }) {
  // A student's division is permanent: only students who have none yet (new admissions) are placed; nobody is moved.
  const names = Array.from({ length: count }, (_, i) => String.fromCharCode(65 + i));
  const out = await bulkDivisions(c, { deptId, semesters: [semester], names, distribute: 'unassigned', sortBy });
  return { divisions: (await c.query('SELECT count(*)::int n FROM divisions WHERE dept_id=$1 AND semester=$2 AND name = ANY($3::text[])', [deptId, semester, names])).rows[0].n, students: out.assigned };
}

/* ---------------------- who teaches what (set in timetable management) ---------------------- */
/** Matrix for one class: every subject × every division with the effective teacher. */
export async function getAssignments(c, deptId, semester) {
  const { divisions, subjects, teacherOf, over } = await loadClass(c, deptId, semester);
  return {
    divisions: divisions.map((d) => ({ id: d.id, name: d.name, students: d.size, mentorId: d.mentorId ?? null, mentorName: d.mentorName ?? null })),
    subjects: subjects.map((s) => ({
      id: s.id, code: s.code, name: s.name, credits: Number(s.credits), weekly: s.weekly,
      teachers: divisions.map((d) => { const t = teacherOf(s, d.id); return { divisionId: d.id, professorId: t?.professorId ?? null, professorName: t?.professorName ?? null, overridden: over.has(`${s.id}|${d.id}`) }; }),
    })),
  };
}
export async function listProfessors(c, deptId) {
  const { rows } = await c.query(
    `SELECT u.id, u.full_name AS name, d.code AS "deptCode", (pp.dept_id = $1) AS "sameDept" FROM users u JOIN professor_profiles pp ON pp.user_id=u.id JOIN departments d ON d.id=pp.dept_id
      WHERE u.status='active' ORDER BY (pp.dept_id = $1) DESC, d.code, u.full_name`, [deptId]);
  return rows;
}
/** Sets the teacher of (subject, division) cells. professorId null = no explicit teacher (falls back to the subject's legacy default, if any). */
export async function saveAssignments(c, { deptId, semester, assignments, userId }) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('timetable'))");
  const { divisions, subjects, teacherOf } = await loadClass(c, deptId, semester);
  const divIds = new Set(divisions.map((d) => d.id)); const subj = new Map(subjects.map((x) => [x.id, x]));
  const keys = assignments.map((a) => `${a.subjectId}|${a.divisionId}`);
  if (new Set(keys).size !== keys.length) throw badRequest('Duplicate subject/division in the request');
  if (assignments.some((a) => !divIds.has(a.divisionId) || !subj.has(a.subjectId))) throw badRequest('Every subject and division must belong to this class');
  const profs = [...new Set(assignments.map((a) => a.professorId).filter(Boolean))];
  if (profs.length && (await c.query("SELECT 1 FROM users WHERE id = ANY($1::uuid[]) AND role='professor' AND status='active'", [profs])).rowCount !== profs.length) throw badRequest('Every teacher must be an active professor');
  let changed = 0;
  for (const a of assignments) {
    const s = subj.get(a.subjectId);
    const before = teacherOf(s, a.divisionId)?.professorId ?? null;
    if (a.professorId) await c.query('INSERT INTO subject_division_professors (subject_id, division_id, professor_id, assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT (subject_id, division_id) DO UPDATE SET professor_id=EXCLUDED.professor_id, assigned_by=EXCLUDED.assigned_by', [a.subjectId, a.divisionId, a.professorId, userId]);
    else await c.query('DELETE FROM subject_division_professors WHERE subject_id=$1 AND division_id=$2', [a.subjectId, a.divisionId]);
    const after = a.professorId ?? s.professorId ?? null;
    if (before !== after) { changed++; await c.query('DELETE FROM timetable_slots WHERE subject_id=$1 AND division_id=$2', [a.subjectId, a.divisionId]); } // booked against the old teacher
  }
  return { changed };
}

/** SQL ORDER BY for students (u = users, sp = student_profiles). Names are "First [Middle] Surname" — surname is the last word. */
export const SORTS = { name: 'first name, then surname', surname: 'surname, then first name', enrollment: 'enrollment number' };
export function studentOrder(sortBy = 'name') {
  const first = "lower(split_part(btrim(u.full_name), ' ', 1))";
  const last = "lower(regexp_replace(btrim(u.full_name), '^.*\\s', ''))";
  const tie = 'sp.enrollment_no';
  return { name: `${first}, ${last}, ${tie}`, surname: `${last}, ${first}, ${tie}`, enrollment: tie }[sortBy] || `${first}, ${last}, ${tie}`;
}

/**
 * Create several divisions (A, B, C …) for a department — for chosen semesters or all of them.
 * distribute: 'none' (just create) | 'unassigned' (spread students who have no division evenly over the divisions).
 * Divisions are permanent, so students who already have one are never moved.
 */
export async function bulkDivisions(c, { deptId, semesters, names, distribute = 'none', sortBy = 'name' }) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('timetable'))");
  if (!(await c.query('SELECT 1 FROM departments WHERE id=$1', [deptId])).rowCount) throw badRequest('Unknown department');
  let sems = semesters;
  if (!sems?.length) {
    sems = (await c.query('SELECT DISTINCT semester FROM (SELECT semester FROM subjects WHERE dept_id=$1 AND weekly_periods > 0 UNION SELECT semester FROM student_profiles WHERE dept_id=$1) x ORDER BY 1', [deptId])).rows.map((x) => x.semester);
    if (!sems.length) throw badRequest('This department has no subjects or students yet');
  }
  const summary = [];
  for (const semester of sems) {
    const ins = await c.query('INSERT INTO divisions (dept_id, semester, name) SELECT $1, $2, n FROM unnest($3::text[]) n ON CONFLICT DO NOTHING RETURNING id', [deptId, semester, names]);
    let assigned = 0;
    if (distribute !== 'none') {
      const divs = (await c.query('SELECT id, name FROM divisions WHERE dept_id=$1 AND semester=$2 ORDER BY name', [deptId, semester])).rows;
      const studs = (await c.query(`SELECT sp.user_id, sp.division_id FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.dept_id=$1 AND sp.semester=$2 AND u.status <> 'suspended' ORDER BY ${studentOrder(sortBy)}`, [deptId, semester])).rows;
      const ids = []; const target = [];
      {
        // 1) decide how many of the unassigned go to each division so the sizes come out as even as possible,
        // 2) hand the sorted students out in contiguous blocks in division order (A gets the first block, B the next …)
        const count = new Map(divs.map((d) => [d.id, 0])); studs.forEach((x) => { if (x.division_id && count.has(x.division_id)) count.set(x.division_id, count.get(x.division_id) + 1); });
        const free = studs.filter((y) => !y.division_id || !count.has(y.division_id));
        const quota = new Map(divs.map((d) => [d.id, 0]));
        for (let i = 0; i < free.length; i++) {
          const [id] = divs.map((d) => [d.id, count.get(d.id) + quota.get(d.id)]).sort((x, y) => x[1] - y[1] || x[0] - y[0])[0];
          quota.set(id, quota.get(id) + 1);
        }
        let next = 0;
        for (const d of divs) for (let k = 0; k < quota.get(d.id); k++) { ids.push(free[next++].user_id); target.push(d.id); }
      }
      if (ids.length) await c.query('UPDATE student_profiles sp SET division_id = t.d FROM unnest($1::uuid[], $2::int[]) AS t(u, d) WHERE sp.user_id = t.u', [ids, target]);
      assigned = ids.length;
    }
    summary.push({ semester, created: ins.rowCount, assigned });
  }
  return { classes: summary, created: summary.reduce((a, x) => a + x.created, 0), assigned: summary.reduce((a, x) => a + x.assigned, 0) };
}

/* --------------------------- personal timetables --------------------------- */
export async function studentTimetable(c, studentId) {
  const { rows } = await c.query(
    `SELECT sp.division_id, dv.name, dp.code AS dept, sp.semester FROM student_profiles sp
       LEFT JOIN divisions dv ON dv.id=sp.division_id LEFT JOIN departments dp ON dp.id=sp.dept_id WHERE sp.user_id=$1`, [studentId]);
  const me = rows[0];
  const cfg = await getConfig(c);
  const base = { config: cfg, periods: buildPeriods(cfg) };
  if (!me?.division_id) return { ...base, division: null, slots: [] };
  const slots = await listSlots(c, 't.division_id=$1', [me.division_id]);
  return { ...base, division: { id: me.division_id, name: me.name, label: `${me.dept} S${me.semester}-${me.name}` }, slots };
}
export async function professorTimetable(c, professorId) {
  const cfg = await getConfig(c);
  const slots = await listSlots(c, 't.professor_id=$1', [professorId]);
  return { config: cfg, periods: buildPeriods(cfg), slots };
}
