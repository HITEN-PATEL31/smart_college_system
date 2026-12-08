// Pure timetable logic: period maths, constraint-based generator and the rule-based "smart assistant".
// No I/O here so everything can be unit-tested and reused by the seed script.

export const DEFAULT_CONFIG = {
  periodsPerDay: 7,
  startTime: '09:00',
  periodMinutes: 50,
  breaks: [{ afterPeriod: 4, minutes: 40 }],
  workingDays: [1, 2, 3, 4, 5],
};

const pad = (n) => String(n).padStart(2, '0');
export const toMin = (t) => { const [h, m] = String(t).split(':'); return Number(h) * 60 + Number(m); };
export const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

/** Period table: [{ period, start, end, startMin, endMin }] including breaks between periods. */
export function buildPeriods(cfg = DEFAULT_CONFIG) {
  const out = [];
  let t = toMin(cfg.startTime);
  for (let p = 1; p <= cfg.periodsPerDay; p++) {
    out.push({ period: p, start: fromMin(t), end: fromMin(t + cfg.periodMinutes), startMin: t, endMin: t + cfg.periodMinutes });
    t += cfg.periodMinutes;
    const br = cfg.breaks?.find((b) => b.afterPeriod === p);
    if (br) t += br.minutes;
  }
  return out;
}

/**
 * availability: Map<professorId, Map<weekday, {startMin,endMin}>>.
 * A professor with NO entry is available at all times; with an entry, only inside the listed weekday windows.
 */
export function isAvailable(availability, professorId, weekday, periodObj) {
  const mine = availability?.get(professorId);
  if (!mine) return true;
  const w = mine.get(weekday);
  return !!w && periodObj.startMin >= w.startMin && periodObj.endMin <= w.endMin;
}

export function availabilityFromRows(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.professorId)) m.set(r.professorId, new Map());
    m.get(r.professorId).set(r.weekday, { startMin: toMin(r.start), endMin: toMin(r.end) });
  }
  return m;
}

/* ------------------------------ seeded RNG -------------------------------- */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------- state ------------------------------------ */
const k2 = (a, b) => `${a}|${b}`;
const k3 = (a, b, c) => `${a}|${b}|${c}`;
const pushTo = (map, key, v) => { if (!map.has(key)) map.set(key, []); map.get(key).push(v); };

export function makeState(slots) {
  const s = { divBusy: new Set(), profBusy: new Set(), roomBusy: new Set(), subDay: new Map(), divDay: new Map(), profDay: new Map(), divRoom: new Map() };
  for (const x of slots) addToState(s, x);
  return s;
}
function addToState(s, x) {
  s.divBusy.add(k3(x.divisionId, x.weekday, x.period));
  s.profBusy.add(k3(x.professorId, x.weekday, x.period));
  if (x.roomId) { s.roomBusy.add(k3(x.roomId, x.weekday, x.period)); s.divRoom.set(k2(x.divisionId, x.weekday), x.roomId); }
  pushTo(s.subDay, k3(x.divisionId, x.subjectId, x.weekday), x.period);
  pushTo(s.divDay, k2(x.divisionId, x.weekday), x.period);
  pushTo(s.profDay, k2(x.professorId, x.weekday), x.period);
}

const gapsOf = (arr) => (arr.length ? Math.max(...arr) - Math.min(...arr) + 1 - arr.length : 0);
function runWith(arr, p) {
  const set = new Set(arr);
  let n = 1;
  for (let q = p - 1; set.has(q); q--) n++;
  for (let q = p + 1; set.has(q); q++) n++;
  return n;
}

/** Soft-preference cost of putting one lecture at (weekday, period). Lower is better. */
function placementCost(s, u, d, p, rand) {
  let c = 0;
  const same = s.subDay.get(k3(u.divisionId, u.subjectId, d)) || [];
  if (same.length >= 2) c += 200;
  else if (same.length === 1) c += Math.abs(same[0] - p) === 1 ? 8 : 40; // a double lecture is OK, a split repeat is not
  const dd = s.divDay.get(k2(u.divisionId, d)) || [];
  c += 6 * (gapsOf([...dd, p]) - gapsOf(dd)); // avoid free periods in a student's day
  c += 3 * dd.length; // spread across days
  const pd = s.profDay.get(k2(u.professorId, d)) || [];
  c += 1.5 * pd.length + 2 * (gapsOf([...pd, p]) - gapsOf(pd));
  if (runWith(pd, p) > 3) c += 15; // no more than 3 back-to-back for a professor
  if (u.credits >= 4) c += 1.5 * (p - 1); // heavy subjects in the morning
  return c + (rand ? rand() : 0);
}

function pickRoom(s, rooms, divisionId, d, p, size) {
  if (!rooms.length) return { ok: true, roomId: null };
  const free = rooms.filter((r) => r.capacity >= size && !s.roomBusy.has(k3(r.id, d, p)));
  if (!free.length) return { ok: false };
  const home = s.divRoom.get(k2(divisionId, d));
  return { ok: true, roomId: (free.find((r) => r.id === home) || free[0]).id };
}

/**
 * generateTimetable — constraint-based greedy placement with randomised restarts.
 *
 *  divisions:    [{ id, size }]
 *  lessons:      [{ divisionId, subjectId, professorId, count, credits }]   (count = lectures still to place)
 *  fixed:        already-placed slots that must not move (other divisions, locked slots)
 *  availability: see isAvailable()
 *  rooms:        [{ id, capacity }] (optional — leave empty to skip room allocation)
 *
 * Hard constraints: one class per division per period, a professor is never in two places, professor
 * availability windows, one room per class. Soft: spread over days, no gaps, morning for heavy subjects, balanced load.
 */
export function generateTimetable({ divisions, lessons, config = DEFAULT_CONFIG, availability = new Map(), fixed = [], rooms = [], seed = 1, attempts = 12 }) {
  const periods = buildPeriods(config);
  const size = new Map(divisions.map((d) => [d.id, d.size || 0]));
  let best = null;

  for (let attempt = 0; attempt < attempts; attempt++) {
    const rand = rng(seed * 7919 + attempt * 104729);
    const s = makeState(fixed);
    const placed = [];
    const missing = new Map();

    // hardest first: professors with the fewest usable slots, then bigger weekly loads
    const order = lessons
      .filter((l) => l.count > 0)
      .map((l) => {
        let usable = 0;
        for (const d of config.workingDays) for (const p of periods) if (isAvailable(availability, l.professorId, d, p)) usable++;
        return { l, key: usable - l.count * 0.5 + rand() * 3 };
      })
      .sort((a, b) => a.key - b.key)
      .map((x) => x.l);

    // round-robin over lessons so one subject doesn't hog the best slots
    const queue = order.map((l) => ({ ...l, left: l.count }));
    while (queue.some((q) => q.left > 0)) {
      for (const q of queue) {
        if (q.left <= 0) continue;
        let bestC = Infinity; let pick = null;
        for (const d of config.workingDays) {
          for (const per of periods) {
            const p = per.period;
            if (s.divBusy.has(k3(q.divisionId, d, p)) || s.profBusy.has(k3(q.professorId, d, p))) continue;
            if (!isAvailable(availability, q.professorId, d, per)) continue;
            const room = pickRoom(s, rooms, q.divisionId, d, p, size.get(q.divisionId) || 0);
            if (!room.ok) continue;
            const c = placementCost(s, q, d, p, rand);
            if (c < bestC) { bestC = c; pick = { d, p, roomId: room.roomId }; }
          }
        }
        if (!pick) { missing.set(k2(q.divisionId, q.subjectId), (missing.get(k2(q.divisionId, q.subjectId)) || 0) + q.left); q.left = 0; continue; }
        const slot = { divisionId: q.divisionId, subjectId: q.subjectId, professorId: q.professorId, weekday: pick.d, period: pick.p, roomId: pick.roomId };
        addToState(s, slot); placed.push(slot); q.left--;
      }
    }
    const unplaced = [...missing.entries()].map(([k, n]) => { const [divisionId, subjectId] = k.split('|'); return { divisionId: Number(divisionId), subjectId: Number(subjectId), missing: n }; });
    const missingTotal = unplaced.reduce((a, u) => a + u.missing, 0);
    const cost = placed.reduce((a, x) => a + (x.period - 1) * 0.1, 0) + totalPenalty([...fixed, ...placed]);
    if (!best || missingTotal < best.missingTotal || (missingTotal === best.missingTotal && cost < best.cost)) best = { slots: placed, unplaced, missingTotal, cost, attempt };
  }
  return { slots: best.slots, unplaced: best.unplaced, cost: Math.round(best.cost * 10) / 10, seed };
}

/** Quality score used only to compare attempts: gaps + same-day repeats. */
function totalPenalty(slots) {
  const s = makeState(slots);
  let pen = 0;
  for (const arr of s.divDay.values()) pen += 6 * gapsOf(arr);
  for (const arr of s.subDay.values()) if (arr.length > 1) pen += arr.length > 2 ? 100 : (Math.abs(arr[0] - arr[1]) === 1 ? 2 : 25);
  for (const arr of s.profDay.values()) pen += 2 * gapsOf(arr) + (arr.length > 5 ? 20 : 0);
  return pen;
}

/* --------------------------- placement validation -------------------------- */
/** Checks a manual placement against everything in `slots` (excluding `ignoreSlotId`). Returns [] or a list of problems. */
export function validatePlacement({ slots, candidate, config, availability, rooms = [], ignoreSlotId = null }) {
  const periods = buildPeriods(config);
  const per = periods.find((p) => p.period === candidate.period);
  const problems = [];
  if (!per) return [{ code: 'BAD_PERIOD', message: `Period ${candidate.period} does not exist` }];
  if (!config.workingDays.includes(candidate.weekday)) problems.push({ code: 'NOT_WORKING_DAY', message: 'That day is not a working day' });
  for (const x of slots) {
    if (x.id === ignoreSlotId || x.weekday !== candidate.weekday || x.period !== candidate.period) continue;
    if (x.divisionId === candidate.divisionId) problems.push({ code: 'DIVISION_BUSY', message: 'This division already has a class in that period' });
    if (x.professorId === candidate.professorId) problems.push({ code: 'PROFESSOR_BUSY', message: 'The professor is already teaching another class in that period' });
    if (candidate.roomId && x.roomId === candidate.roomId) problems.push({ code: 'ROOM_BUSY', message: 'That room is already used in that period' });
  }
  if (!isAvailable(availability, candidate.professorId, candidate.weekday, per)) problems.push({ code: 'PROFESSOR_UNAVAILABLE', message: 'The professor has marked themselves unavailable in that period', soft: true });
  return problems;
}

/* ------------------------------ smart assistant ---------------------------- */
/** Best alternative (weekday, period, room) for one slot. Returns up to `limit` ranked options. */
export function suggestMoves({ slot, slots, config, availability, rooms = [], sizeOf = () => 0, credits = 3, limit = 3 }) {
  const periods = buildPeriods(config);
  const others = slots.filter((x) => x.id !== slot.id);
  const s = makeState(others);
  const out = [];
  for (const d of config.workingDays) {
    for (const per of periods) {
      if (d === slot.weekday && per.period === slot.period) continue;
      if (s.divBusy.has(k3(slot.divisionId, d, per.period)) || s.profBusy.has(k3(slot.professorId, d, per.period))) continue;
      if (!isAvailable(availability, slot.professorId, d, per)) continue;
      const room = pickRoom(s, rooms, slot.divisionId, d, per.period, sizeOf(slot.divisionId));
      if (!room.ok) continue;
      const cost = placementCost(s, { ...slot, credits }, d, per.period, null);
      const dd = s.divDay.get(k2(slot.divisionId, d)) || [];
      const reasons = [];
      if (gapsOf([...dd, per.period]) === gapsOf(dd)) reasons.push('no free-period gap for students');
      if (!(s.subDay.get(k3(slot.divisionId, slot.subjectId, d)) || []).length) reasons.push('subject not repeated that day');
      if (credits >= 4 && per.period <= 3) reasons.push('heavy subject stays in the morning');
      out.push({ weekday: d, period: per.period, roomId: room.roomId, start: per.start, end: per.end, cost: Math.round(cost * 10) / 10, reasons });
    }
  }
  return out.sort((a, b) => a.cost - b.cost).slice(0, limit);
}

/**
 * analyzeTimetable — rule-based review (no external AI service). Produces ranked, human-readable suggestions,
 * some with a ready-to-apply `fix` (move a slot). `professorId` restricts the review to one teacher.
 *
 * ctx: { slots, config, availability, rooms, subjects: Map, professors: Map, divisions: Map,
 *        requirements: [{ divisionId, subjectId, weekly }], professorId? }
 */
export function analyzeTimetable(ctx) {
  const { slots, config, availability, subjects, professors, divisions, requirements = [], rooms = [], professorId = null } = ctx;
  const periods = buildPeriods(config);
  const perOf = (n) => periods.find((p) => p.period === n);
  const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const out = [];
  const subj = (id) => subjects.get(id)?.name || `Subject ${id}`;
  const prof = (id) => professors.get(id) || 'Professor';
  const div = (id) => divisions.get(id)?.label || `Division ${id}`;
  const mine = (x) => !professorId || x.professorId === professorId;
  const sizeOf = (id) => divisions.get(id)?.size || 0;

  // 1. availability violations (e.g. after a professor shrank their window)
  for (const x of slots.filter(mine)) {
    const per = perOf(x.period);
    if (per && !isAvailable(availability, x.professorId, x.weekday, per)) {
      const alt = suggestMoves({ slot: x, slots, config, availability, rooms, sizeOf, credits: subjects.get(x.subjectId)?.credits, limit: 1 })[0];
      out.push({
        id: `avail:${x.id}`, severity: 'high', type: 'availability',
        message: `${prof(x.professorId)} is not available on ${DAY[x.weekday]} ${per.start}–${per.end}, but teaches ${subj(x.subjectId)} to ${div(x.divisionId)} then.`,
        slotId: x.id, divisionId: x.divisionId, professorId: x.professorId,
        fix: alt ? { slotId: x.id, weekday: alt.weekday, period: alt.period, roomId: alt.roomId, label: `Move to ${DAY[alt.weekday]} ${alt.start}–${alt.end}` } : null,
      });
    }
  }

  // 2. lectures that could not be scheduled
  if (!professorId) {
    const have = new Map();
    for (const x of slots) have.set(k2(x.divisionId, x.subjectId), (have.get(k2(x.divisionId, x.subjectId)) || 0) + 1);
    for (const r of requirements) {
      const missing = r.weekly - (have.get(k2(r.divisionId, r.subjectId)) || 0);
      if (missing > 0) out.push({ id: `missing:${r.divisionId}:${r.subjectId}`, severity: 'high', type: 'unscheduled', divisionId: r.divisionId, message: `${div(r.divisionId)}: ${subj(r.subjectId)} still needs ${missing} lecture${missing > 1 ? 's' : ''} per week. Widen the teacher's availability, add working days/periods, or reduce weekly periods.` });
    }
  }

  // 3. professor workload
  const byProfDay = new Map();
  for (const x of slots.filter(mine)) pushTo(byProfDay, k3(x.professorId, 'd', x.weekday), x.period);
  for (const [key, arr] of byProfDay) {
    const [pid, , d] = key.split('|');
    const day = Number(d);
    if (arr.length > 5) out.push({ id: `overload:${key}`, severity: 'medium', type: 'workload', professorId: pid, message: `${prof(pid)} teaches ${arr.length} periods on ${DAY[day]} — consider moving one to a lighter day.` });
    const sorted = [...arr].sort((a, b) => a - b);
    let run = 1;
    for (let i = 1; i < sorted.length; i++) {
      run = sorted[i] === sorted[i - 1] + 1 ? run + 1 : 1;
      if (run === 4) { out.push({ id: `run:${key}`, severity: 'medium', type: 'workload', professorId: pid, message: `${prof(pid)} has 4+ lectures back-to-back on ${DAY[day]} (periods ${sorted[i - 3]}–${sorted[i]}).` }); break; }
    }
    if (arr.length === 1 && config.workingDays.length > 2) out.push({ id: `lone:${key}`, severity: 'info', type: 'tip', professorId: pid, message: `${prof(pid)} has a single lecture on ${DAY[day]}. Grouping it with another day would free up a full day.` });
  }

  // 4. student gaps + same-subject repeats + heavy subject last
  if (!professorId) {
    const byDivDay = new Map();
    for (const x of slots) pushTo(byDivDay, k2(x.divisionId, x.weekday), x.period);
    for (const [key, arr] of byDivDay) {
      const [did, d] = key.split('|');
      const g = gapsOf(arr);
      if (g > 0) out.push({ id: `gap:${key}`, severity: 'medium', type: 'gap', divisionId: Number(did), message: `${div(Number(did))} has ${g} free period${g > 1 ? 's' : ''} between classes on ${DAY[Number(d)]}.` });
    }
    const bySub = new Map();
    for (const x of slots) pushTo(bySub, k3(x.divisionId, x.subjectId, x.weekday), x.period);
    for (const [key, arr] of bySub) {
      const [did, sid, d] = key.split('|');
      const sorted = [...arr].sort((a, b) => a - b);
      if (arr.length > 2 || (arr.length === 2 && sorted[1] - sorted[0] > 1)) out.push({ id: `repeat:${key}`, severity: 'medium', type: 'repeat', divisionId: Number(did), message: `${div(Number(did))} has ${subj(Number(sid))} ${arr.length}× on ${DAY[Number(d)]}${arr.length === 2 ? ' with a break between' : ''} — spread it over different days.` });
    }
    const last = periods.length;
    for (const x of slots) if ((subjects.get(x.subjectId)?.credits || 0) >= 4 && x.period === last) out.push({ id: `late:${x.id}`, severity: 'info', type: 'tip', slotId: x.id, divisionId: x.divisionId, message: `${subj(x.subjectId)} (heavy subject) is in the last period on ${DAY[x.weekday]} for ${div(x.divisionId)}; mornings work better for concentration.` });
  }

  // 5. window tips for professors: tighter availability that would still fit every class
  if (professorId) {
    const classes = new Map();
    for (const x of slots.filter(mine)) pushTo(classes, x.weekday, x.period);
    const mineAvail = availability?.get(professorId);
    for (const d of config.workingDays) {
      const arr = classes.get(d);
      if (!arr) {
        if (!mineAvail || mineAvail.has(d)) out.push({ id: `free:${d}`, severity: 'info', type: 'tip', professorId, message: `You have no classes on ${DAY[d]}. You could mark it as a day off — the generator will then never schedule you that day.` });
        continue;
      }
      const first = perOf(Math.min(...arr)); const lastP = perOf(Math.max(...arr));
      const win = mineAvail?.get(d);
      if (!win) out.push({ id: `win:${d}`, severity: 'info', type: 'tip', professorId, message: `Your ${DAY[d]} classes run ${first.start}–${lastP.end}. Set your window to that (or a little wider) to protect the rest of the day.` });
    }
  }
  const rank = { high: 0, medium: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/** Impact of a proposed availability change: which existing lectures would fall outside it + best alternatives. */
export function previewAvailabilityImpact({ professorId, proposed, slots, config, availability, rooms, subjects, sizeOf = () => 0 }) {
  const next = new Map(availability);
  if (proposed && proposed.size) next.set(professorId, proposed); else next.delete(professorId);
  const periods = buildPeriods(config);
  const conflicts = [];
  for (const x of slots.filter((s) => s.professorId === professorId)) {
    const per = periods.find((p) => p.period === x.period);
    if (isAvailable(next, professorId, x.weekday, per)) continue;
    const alt = suggestMoves({ slot: x, slots, config, availability: next, rooms, sizeOf, credits: subjects.get(x.subjectId)?.credits, limit: 2 });
    conflicts.push({ slotId: x.id, weekday: x.weekday, period: x.period, start: per.start, end: per.end, divisionId: x.divisionId, subjectId: x.subjectId, alternatives: alt });
  }
  return conflicts;
}
