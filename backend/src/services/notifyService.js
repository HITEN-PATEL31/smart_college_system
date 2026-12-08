// Notifications: in-app inbox + email/SMS outbox with retry. Providers are pluggable ('log' needs no credentials).
import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { pool } from '../db.js';

/* ------------------------------- providers -------------------------------- */
let transports = null; // injectable for tests: { email: async (msg) => {}, sms: async (msg) => {} }
export const setTransports = (t) => { transports = t; };

let smtp = null;
const emailProviders = {
  async log(msg) { if (!config.isTest) console.log(`[email→log] to=${msg.to} subject="${msg.subject}"`); return 'log'; },
  async smtp(msg) {
    smtp ??= nodemailer.createTransport({ host: config.notify.smtp.host, port: config.notify.smtp.port, secure: config.notify.smtp.secure, auth: config.notify.smtp.user ? { user: config.notify.smtp.user, pass: config.notify.smtp.pass } : undefined });
    await smtp.sendMail({ from: config.notify.smtp.from, to: msg.to, subject: msg.subject, text: msg.body });
    return 'smtp';
  },
};
export const normalizePhone = (raw, cc = config.notify.defaultCountryCode) => {
  const d = String(raw || '').replace(/[^\d+]/g, '');
  if (!d) return null;
  if (d.startsWith('+')) return /^\+\d{8,15}$/.test(d) ? d : null;
  const digits = d.replace(/^0+/, '');
  return /^\d{7,12}$/.test(digits) ? `${cc}${digits}` : null;
};
const smsProviders = {
  async log(msg) { if (!config.isTest) console.log(`[sms→log] to=${msg.to}`); return 'log'; },
  async twilio(msg) {
    const { sid, token, from } = config.notify.twilio;
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: msg.to, From: from, Body: msg.body }),
    });
    if (!res.ok) throw new Error(`Twilio responded ${res.status}`);
    return 'twilio';
  },
  async http(msg) {
    const res = await fetch(config.notify.httpSms.url, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/json', ...(config.notify.httpSms.token && { Authorization: `Bearer ${config.notify.httpSms.token}` }) }, body: JSON.stringify({ to: msg.to, message: msg.body }) });
    if (!res.ok) throw new Error(`SMS gateway responded ${res.status}`);
    return 'http';
  },
};
const send = async (row) => {
  if (transports) return (row.channel === 'email' ? transports.email : transports.sms)(row);
  return row.channel === 'email' ? emailProviders[config.notify.emailProvider](row) : smsProviders[config.notify.smsProvider](row);
};
export const providerStatus = () => ({
  email: { provider: config.notify.emailProvider, configured: config.notify.emailProvider === 'log' || !!config.notify.smtp.host },
  sms: { provider: config.notify.smsProvider, configured: config.notify.smsProvider === 'log' || !!(config.notify.smsProvider === 'twilio' ? config.notify.twilio.sid : config.notify.httpSms.url) },
});

/* -------------------------------- creating -------------------------------- */
/**
 * Bulk-create notifications. rows: [{ userId, kind, title, body?, link?, dedupeKey?, sms? }]
 * Each row creates an in-app notification and (per the user's preferences) an email, and an SMS if `sms` is set.
 * A repeated dedupeKey for the same user is ignored, so reminders can run as often as you like.
 */
export async function notifyMany(c, rows) {
  if (!rows.length) return 0;
  const col = (k, d = null) => rows.map((r) => r[k] ?? d);
  const { rowCount } = await c.query(
    `WITH src AS (
       SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[]) AS t(user_id, kind, title, body, link, dedupe_key, sms)
     ), ins AS (
       INSERT INTO notifications (user_id, kind, title, body, link, dedupe_key)
       SELECT user_id, kind, title, body, link, dedupe_key FROM src
       ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       RETURNING user_id, kind, title, body, link, dedupe_key
     ), em AS (
       INSERT INTO outbox (channel, user_id, to_address, subject, body, kind)
       SELECT 'email', u.id, u.email, i.title, i.body || CASE WHEN i.link IS NOT NULL THEN E'\\n\\n' || $8 || i.link ELSE '' END, i.kind
         FROM ins i JOIN users u ON u.id = i.user_id LEFT JOIN notification_prefs p ON p.user_id = u.id
        WHERE u.email IS NOT NULL AND u.status = 'active' AND COALESCE(p.email, true)
       RETURNING 1
     )
     INSERT INTO outbox (channel, user_id, to_address, subject, body, kind)
     SELECT 'sms', u.id, u.phone, NULL, left(i.title || ': ' || i.body, 300), i.kind
       FROM ins i JOIN src s ON s.user_id = i.user_id AND s.dedupe_key IS NOT DISTINCT FROM i.dedupe_key AND s.title = i.title AND s.kind = i.kind
       JOIN users u ON u.id = i.user_id LEFT JOIN notification_prefs p ON p.user_id = u.id
      WHERE s.sms AND u.phone IS NOT NULL AND u.status = 'active' AND COALESCE(p.sms, false)`,
    [col('userId'), col('kind'), col('title'), col('body', ''), col('link'), col('dedupeKey'), rows.map((r) => !!r.sms), config.notify.appUrl]);
  return rowCount;
}

/** Same message to many users. */
export const notify = (c, userIds, msg) => notifyMany(c, [...new Set(userIds)].map((userId) => ({ userId, ...msg })));

/** Fire-and-forget: a notification problem must never break the business action that triggered it. */
export const notifyLater = (userIds, msg, c = pool) => {
  if (!userIds?.length) return;
  notify(c, userIds, msg).catch((e) => console.error('[notify]', e.message));
};
export const notifyManyLater = (rows, c = pool) => { if (rows.length) notifyMany(c, rows).catch((e) => console.error('[notify]', e.message)); };

/** The parents linked to these students (so parents get the same alerts as their children). */
export async function withParents(c, studentIds) {
  if (!studentIds.length) return [];
  const { rows } = await c.query('SELECT DISTINCT parent_id FROM parent_links WHERE student_id = ANY($1::uuid[])', [studentIds]);
  return [...studentIds, ...rows.map((r) => r.parent_id)];
}

/** Account-created email straight to the outbox (the person cannot log in yet, so no inbox entry). */
export async function queueWelcomeEmail(c, { email, fullName, loginId, tempPassword }) {
  if (!email) return;
  const pw = config.notify.includeTempPassword ? `\nYour one-time password: ${tempPassword}\n` : '\nYour administrator will give you your one-time password in person.\n';
  await c.query("INSERT INTO outbox (channel, to_address, subject, body, kind) VALUES ('email',$1,$2,$3,'welcome')",
    [email, 'Your college portal account', `Hello ${fullName},\n\nAn account has been created for you.\nLogin ID: ${loginId}\n${pw}\nSign in at ${config.notify.appUrl}/login. You will be asked to choose your own password on first login.`]);
}

/* -------------------------------- delivery -------------------------------- */
/** Sends queued messages. Safe with several workers (SKIP LOCKED); failures retry with back-off up to maxAttempts. */
export async function processOutbox(db = pool, { batch = 50 } = {}) {
  const { rows } = await db.query(
    `UPDATE outbox SET attempts = attempts + 1, next_attempt_at = now() + interval '10 minutes'
      WHERE id IN (SELECT id FROM outbox WHERE status = 'queued' AND next_attempt_at <= now() ORDER BY id FOR UPDATE SKIP LOCKED LIMIT $1)
      RETURNING id, channel, to_address, subject, body, attempts`, [batch]);
  let sent = 0; let failed = 0;
  for (const m of rows) {
    try {
      const to = m.channel === 'sms' ? normalizePhone(m.to_address) : m.to_address;
      if (!to) throw new Error('invalid recipient address');
      const provider = await send({ ...m, to });
      await db.query("UPDATE outbox SET status='sent', sent_at=now(), provider=$2, last_error=NULL WHERE id=$1", [m.id, provider]); sent++;
    } catch (e) {
      const dead = m.attempts >= config.notify.maxAttempts || /invalid recipient/.test(e.message);
      await db.query("UPDATE outbox SET status=$2, last_error=$3, next_attempt_at = now() + (attempts * attempts || ' minutes')::interval WHERE id=$1", [m.id, dead ? 'failed' : 'queued', String(e.message).slice(0, 300)]); failed++;
    }
  }
  return { sent, failed };
}

/* -------------------------------- reminders --------------------------------- */
const isoWeek = () => { const d = new Date(); const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return `${t.getUTCFullYear()}-W${Math.ceil(((t - y) / 864e5 + 1) / 7)}`; };

/** Fee due-soon / overdue, library due, and low-attendance alerts — each at most once per period per person. */
export async function runReminders(db = pool) {
  const week = isoWeek(); let total = 0;
  const feeRows = (await db.query(
    `SELECT i.id, i.student_id, f.name, i.amount - i.paid_amount AS due, i.due_date, (i.due_date < current_date) AS overdue
       FROM fee_invoices i JOIN fee_structures f ON f.id = i.structure_id JOIN users u ON u.id = i.student_id AND u.status = 'active'
      WHERE i.paid_amount < i.amount AND i.due_date <= current_date + 3`)).rows;
  const fm = new Map(); const links = (await db.query('SELECT parent_id, student_id FROM parent_links')).rows;
  const parentsOf = (sid) => links.filter((l) => l.student_id === sid).map((l) => l.parent_id);
  const out = [];
  for (const r of feeRows) {
    for (const uid of [r.student_id, ...parentsOf(r.student_id)]) {
      out.push({ userId: uid, kind: r.overdue ? 'fee_overdue' : 'fee_due', title: r.overdue ? `Fee overdue: ${r.name}` : `Fee due soon: ${r.name}`,
        body: `₹${Number(r.due).toLocaleString('en-IN')} ${r.overdue ? 'was due on' : 'is due on'} ${String(r.due_date).slice(0, 10)}.`, link: uid === r.student_id ? '/student/fees' : '/parent/fees',
        dedupeKey: r.overdue ? `fee-overdue:${r.id}:${week}` : `fee-due:${r.id}:${String(r.due_date).slice(0, 10)}`, sms: r.overdue });
    }
  }
  total += await notifyMany(db, out);
  const loans = (await db.query(`SELECT l.id, l.user_id, b.title, l.due_on FROM book_loans l JOIN books b ON b.id=l.book_id WHERE l.returned_on IS NULL AND l.due_on <= current_date + 1`)).rows;
  total += await notifyMany(db, loans.map((l) => ({ userId: l.user_id, kind: 'library_due', title: l.due_on < new Date().toISOString().slice(0, 10) ? 'Library book overdue' : 'Library book due soon', body: `"${l.title}" is due on ${String(l.due_on).slice(0, 10)}. Fines apply after the due date.`, link: '/student/library', dedupeKey: `loan:${l.id}:${week}` })));
  const low = (await db.query(
    `SELECT r.student_id, round(100.0 * count(*) FILTER (WHERE rec.status IN ('P','L')) / count(*), 1) AS pct, count(*) AS n
       FROM subject_roster r JOIN attendance_sessions a ON a.subject_id = r.subject_id JOIN attendance_records rec ON rec.session_id = a.id AND rec.student_id = r.student_id
      GROUP BY r.student_id HAVING count(*) >= 10 AND 100.0 * count(*) FILTER (WHERE rec.status IN ('P','L')) / count(*) < 75`)).rows;
  const lowOut = [];
  for (const r of low) for (const uid of [r.student_id, ...parentsOf(r.student_id)]) {
    lowOut.push({ userId: uid, kind: 'attendance_low', title: 'Low attendance warning', body: `Overall attendance is ${r.pct}% — below the 75% requirement.`, link: uid === r.student_id ? '/student/attendance' : '/parent/attendance', dedupeKey: `att-low:${week}`, sms: true });
  }
  total += await notifyMany(db, lowOut);
  return total;
}
