import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import { conflict, notFound, badRequest } from '../utils.js';

/* ------------------------------ pure helpers ------------------------------ */

/** 25CSE0007  =  2-digit batch year + department code + 4-digit sequence */
export function formatEnrollmentNo({ year, deptCode, seq }) {
  if (!Number.isInteger(seq) || seq < 1 || seq > 9999) throw new RangeError('Sequence out of range (1-9999)');
  return `${String(year).slice(-2)}${String(deptCode).toUpperCase()}${String(seq).padStart(4, '0')}`;
}

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGIT = '23456789';
const SYMBOL = '@#$%&*!?';
const randomChar = (set) => set[crypto.randomInt(set.length)];

/** Cryptographically random one-time password (unambiguous characters, all classes present). */
export function generateTempPassword(length = 12) {
  const all = UPPER + LOWER + DIGIT + SYMBOL;
  const chars = [randomChar(UPPER), randomChar(LOWER), randomChar(DIGIT), randomChar(SYMBOL)];
  while (chars.length < length) chars.push(randomChar(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export const PASSWORD_RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\w\s]).{8,72}$/;
export const hashPassword = (pw) => bcrypt.hash(pw, config.auth.bcryptRounds);

/* ------------------------------ DB operations ----------------------------- */

/** Atomically allocates the next enrollment number (safe under concurrent onboarding). */
export async function nextEnrollmentNo(client, deptId, year) {
  const { rows } = await client.query(
    `INSERT INTO enrollment_counters (dept_id, year, last_seq) VALUES ($1,$2,1)
     ON CONFLICT (dept_id, year) DO UPDATE SET last_seq = enrollment_counters.last_seq + 1
     RETURNING last_seq, (SELECT code FROM departments WHERE id = $1) AS code`,
    [deptId, year],
  );
  if (!rows[0].code) throw notFound('Department not found');
  return formatEnrollmentNo({ year, deptCode: rows[0].code, seq: rows[0].last_seq });
}

/** Hash outside any DB transaction so connections are never held idle during bcrypt. */
export async function prepareCredentials() {
  const temp = generateTempPassword();
  return { temp, hash: await hashPassword(temp) };
}

async function insertUser(client, { role, loginId, email, fullName, phone, createdBy, credentials }) {
  const { temp, hash } = credentials || (await prepareCredentials());
  try {
    const { rows } = await client.query(
      `INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,true,'pending',$7) RETURNING id, login_id`,
      [role, loginId, email || null, fullName, phone || null, hash, createdBy],
    );
    return { id: rows[0].id, loginId: rows[0].login_id, tempPassword: temp };
  } catch (e) {
    if (e.code === '23505') throw conflict(`Login ID or email already exists (${loginId}${email ? ', ' + email : ''})`, 'DUPLICATE');
    throw e;
  }
}

/**
 * Creates a user (always status=pending + must_change_password=true).
 * Returns the plaintext one-time password — the only time it is ever visible.
 */
export async function createUser(client, input) {
  const { role, createdBy } = input;
  let loginId = input.loginId;

  if (role === 'student') {
    if (!input.deptId || !input.semester || !input.batchYear) throw badRequest('Students need department, semester and batch year');
    loginId = await nextEnrollmentNo(client, input.deptId, input.batchYear);
  } else if (role === 'professor') {
    if (!input.deptId) throw badRequest('Professors need a department');
    if (!loginId) {
      const { rows } = await client.query("SELECT nextval('employee_seq') AS n");
      loginId = `EMP${rows[0].n}`;
    }
  } else if (role === 'lab_assistant') {
    if (!input.deptId) throw badRequest('Lab assistants need a department');
    if (!loginId) {
      const { rows } = await client.query("SELECT nextval('employee_seq') AS n");
      loginId = `LAB${rows[0].n}`;
    }
  } else if (!loginId) {
    throw badRequest('A username is required for this role');
  }

  const u = await insertUser(client, { role, loginId, email: input.email, fullName: input.fullName, phone: input.phone, createdBy, credentials: input.credentials });

  if (role === 'student') {
    await client.query(
      `INSERT INTO student_profiles (user_id, enrollment_no, dept_id, semester, batch_year, dob, guardian_name, guardian_phone, address, blood_group)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [u.id, u.loginId, input.deptId, input.semester, input.batchYear, input.dob || null, input.guardianName || null, input.guardianPhone || null, input.address || null, input.bloodGroup || null],
    );
  } else if (role === 'professor') {
    await client.query('INSERT INTO professor_profiles (user_id, dept_id, designation, joining_date) VALUES ($1,$2,$3,COALESCE($4::date, current_date))', [u.id, input.deptId, input.designation || null, input.joiningDate || null]);
  } else if (role === 'lab_assistant') {
    await client.query('INSERT INTO lab_assistant_profiles (user_id, dept_id, designation, joining_date) VALUES ($1,$2,$3,COALESCE($4::date, current_date))', [u.id, input.deptId, input.designation || 'Lab Assistant', input.joiningDate || null]);
  }
  return { ...u, role, fullName: input.fullName };
}

/** Four-eyes rule: a newly created *admin* must be verified by a different admin. */
export async function verifyUsers(client, ids, verifierId) {
  const { rows } = await client.query(
    `UPDATE users SET status='active', verified_by=$2, verified_at=now(), updated_at=now()
      WHERE id = ANY($1::uuid[]) AND status='pending'
        AND NOT (role='admin' AND created_by = $2)
      RETURNING id`,
    [ids, verifierId],
  );
  return rows.map((r) => r.id);
}

/** Issues a fresh one-time password, forces a change at next login and revokes all sessions. */
export async function resetTempPassword(client, userId) {
  const temp = generateTempPassword();
  const hash = await hashPassword(temp);
  const { rowCount } = await client.query(
    `UPDATE users SET password_hash=$2, must_change_password=true, token_version=token_version+1,
            failed_logins=0, locked_until=NULL, updated_at=now() WHERE id=$1`,
    [userId, hash],
  );
  if (!rowCount) throw notFound('User not found');
  return temp;
}
