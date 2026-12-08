// What a student fills in once on first login (personal, contact and parent / guardian details — modelled on the
// Student Mentoring Book). Marks and academic tables are NOT part of it. The Aadhaar number is encrypted at rest.
import { z } from 'zod';
import { badRequest, conflict } from '../utils.js';
import { dateStr } from '../middleware/validate.js';
import { cleanAadhaar, isAadhaar, maskAadhaar } from '../lib/aadhaar.js';
import { seal, open } from '../lib/secretbox.js';

export const TRANSPORT = ['college_bus', 'public_transport', 'two_wheeler', 'car', 'walk_cycle'];
export const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const PHONE = /^\+?\d{7,15}$/;

const blank = (v) => (v === '' || v === null ? undefined : v);
const text = (min, max, label) => z.string().trim().min(min, `${label} is required`).max(max, `${label} is too long`);
const phone = z.string().trim().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(PHONE, 'Enter a valid phone number'));
const optional = (schema) => z.preprocess(blank, schema.optional());
const emailF = z.string().trim().email('Enter a valid email address').max(160);

const person = (required) => z.object({
  name: required ? text(2, 120, 'Name') : optional(text(2, 120, 'Name')),
  occupation: required ? text(2, 80, 'Occupation') : optional(text(1, 80, 'Occupation')),
  phone: required ? phone : optional(phone),
  phone2: optional(phone),
  email: optional(emailF),
  email2: optional(emailF),
}).strict();

const emergency = z.string().trim().min(7).max(40).refine((s) => s.split(/[,;/]/).map((x) => x.replace(/[\s-]/g, '')).filter(Boolean).every((x) => PHONE.test(x)), 'Enter one or two valid phone numbers, separated by a comma');

export const detailsSchema = z.object({
  nameAs12th: text(2, 120, 'Name as per 12th marksheet'),
  nameAsAadhaar: text(2, 120, 'Name as per Aadhaar card'),
  aadhaar: optional(z.string().transform(cleanAadhaar).pipe(z.string().refine(isAadhaar, 'This is not a valid Aadhaar number (12 digits)'))),
  dob: dateStr.refine((s) => { const y = (Date.now() - Date.parse(s)) / 31557600000; return y >= 15 && y <= 45; }, 'Check the date of birth'),
  gender: z.enum(['male', 'female', 'other']),
  bloodGroup: z.enum(BLOOD),
  heightCm: z.number().min(100).max(230),
  weightKg: z.number().min(25).max(250),
  medicalHistory: optional(z.string().trim().max(500)),
  phone, phone2: optional(phone),
  email: emailF, email2: optional(emailF),
  permanentAddress: text(10, 300, 'Permanent address'),
  localAddress: optional(z.string().trim().max(300)),
  transport: z.enum(TRANSPORT),
  emergencyContact: emergency,
  father: person(true), mother: person(true),
  guardian: person(false).optional(),
  declaration: z.literal(true, { error: 'You must accept the rules and code of conduct' }),
}).strict().superRefine((v, ctx) => {
  if (v.guardian?.name && !v.guardian.phone) ctx.addIssue({ code: 'custom', path: ['guardian', 'phone'], message: 'Give the guardian’s phone number' });
});

// A half-filled form: every field optional and lenient (it is only validated for real on the final save). The Aadhaar number is never accepted here.
const loose = z.union([z.string().max(600), z.number()]);
const loosePerson = z.object({ name: loose, occupation: loose, phone: loose, phone2: loose, email: loose, email2: loose }).partial().strict();
export const draftSchema = z.object({
  nameAs12th: loose, nameAsAadhaar: loose, dob: loose, gender: loose, bloodGroup: loose, heightCm: loose, weightKg: loose, medicalHistory: loose,
  phone: loose, phone2: loose, email: loose, email2: loose, permanentAddress: loose, localAddress: loose, transport: loose, emergencyContact: loose,
  father: loosePerson, mother: loosePerson, guardian: loosePerson,
}).partial().strict();

const clean = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && v !== ''));

/** What the form shows: saved details, falling back to what the college already knows about the student. */
export async function getDetails(db, studentId, { withDraft = true } = {}) {
  const { rows } = await db.query(
    `SELECT u.full_name, u.phone, u.email, u.photo_url, sp.enrollment_no, sp.dob, sp.gender, sp.blood_group, sp.address, d.*
       FROM users u JOIN student_profiles sp ON sp.user_id = u.id LEFT JOIN student_details d ON d.student_id = u.id WHERE u.id = $1`, [studentId]);
  const r = rows[0];
  const form = {
    nameAs12th: r.name_12th ?? '', nameAsAadhaar: r.name_aadhaar ?? '', dob: r.dob ? new Date(r.dob).toISOString().slice(0, 10) : '', gender: r.gender ?? '', bloodGroup: r.blood_group ?? '',
    heightCm: r.height_cm == null ? '' : Number(r.height_cm), weightKg: r.weight_kg == null ? '' : Number(r.weight_kg), medicalHistory: r.medical_history ?? '',
    phone: r.phone ?? '', phone2: r.phone_2 ?? '', email: r.email ?? '', email2: r.email_2 ?? '', permanentAddress: r.address ?? '', localAddress: r.local_address ?? '',
    transport: r.transport ?? '', emergencyContact: r.emergency_contact ?? '',
    father: r.father ?? {}, mother: r.mother ?? {}, guardian: r.guardian ?? {},
  };
  if (withDraft && !r.completed_at && r.draft) { // unsent answers from last time win over the college's own guesses, field by field
    const d = r.draft;
    const pick = (a, b) => (b === undefined || b === null || b === '' ? a : b);
    for (const k of Object.keys(form)) {
      if (['father', 'mother', 'guardian'].includes(k)) form[k] = { ...form[k], ...Object.fromEntries(Object.entries(d[k] ?? {}).filter(([, v]) => v !== '' && v != null)) };
      else form[k] = pick(form[k], d[k]);
    }
  }
  return { completed: !!r.completed_at, hasDraft: withDraft && !r.completed_at && !!r.draft, completedAt: r.completed_at, enrollmentNo: r.enrollment_no, fullName: r.full_name, photoUrl: r.photo_url, aadhaarMasked: maskAadhaar(r.aadhaar_last4), form };
}

/** Save (first time or later edits). All-or-nothing; the legacy profile fields the rest of the portal reads are kept in step. */
export async function saveDetails(c, studentId, b) {
  const cur = (await c.query('SELECT aadhaar_enc, father, mother, guardian, completed_at, declaration_at FROM student_details WHERE student_id = $1 FOR UPDATE', [studentId])).rows[0];
  if (!b.aadhaar && !cur?.aadhaar_enc) throw badRequest('Aadhaar number is required', { field: 'aadhaar' });
  const keepPhoto = (key, now) => ({ ...clean(now), ...(cur?.[key]?.photoUrl ? { photoUrl: cur[key].photoUrl } : {}) });
  try {
    await c.query('UPDATE users SET phone = $2, email = $3, updated_at = now() WHERE id = $1', [studentId, b.phone, b.email]);
  } catch (e) { if (e.code === '23505') throw conflict('That email address is already used by another account', 'EMAIL_TAKEN'); throw e; }
  const g = b.guardian?.name ? b.guardian : null;
  await c.query('UPDATE student_profiles SET dob = $2, gender = $3, blood_group = $4, address = $5, guardian_name = $6, guardian_phone = $7 WHERE user_id = $1',
    [studentId, b.dob, b.gender, b.bloodGroup, b.permanentAddress, (g ?? b.father).name, (g ?? b.father).phone]);
  await c.query(
    `INSERT INTO student_details (student_id, name_12th, name_aadhaar, aadhaar_enc, aadhaar_last4, height_cm, weight_kg, medical_history, phone_2, email_2, local_address, transport, emergency_contact,
                                  father, mother, guardian, declaration_at, completed_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, now(), now(), now())
     ON CONFLICT (student_id) DO UPDATE SET name_12th=$2, name_aadhaar=$3, aadhaar_enc=COALESCE($4, student_details.aadhaar_enc), aadhaar_last4=COALESCE($5, student_details.aadhaar_last4),
       height_cm=$6, weight_kg=$7, medical_history=$8, phone_2=$9, email_2=$10, local_address=$11, transport=$12, emergency_contact=$13, father=$14, mother=$15, guardian=$16,
       declaration_at=COALESCE(student_details.declaration_at, now()), completed_at=COALESCE(student_details.completed_at, now()), draft=NULL, updated_at=now()`,
    [studentId, b.nameAs12th, b.nameAsAadhaar, b.aadhaar ? seal(b.aadhaar) : null, b.aadhaar ? b.aadhaar.slice(-4) : null, b.heightCm, b.weightKg, b.medicalHistory ?? null, b.phone2 ?? null, b.email2 ?? null,
     b.localAddress ?? null, b.transport, b.emergencyContact, JSON.stringify(keepPhoto('father', b.father)), JSON.stringify(keepPhoto('mother', b.mother)), JSON.stringify(keepPhoto('guardian', b.guardian))]);
  return { completed: true };
}

/** Keep what the student has typed so far (called while they fill the form). Never touches a completed form. */
export async function saveDraft(db, studentId, draft) {
  const { father, mother, guardian, ...rest } = draft;
  const body = { ...rest, ...(father && { father }), ...(mother && { mother }), ...(guardian && { guardian }) };
  await db.query(
    `INSERT INTO student_details (student_id, draft) VALUES ($1, $2::jsonb)
     ON CONFLICT (student_id) DO UPDATE SET draft = $2::jsonb, updated_at = now() WHERE student_details.completed_at IS NULL`, [studentId, JSON.stringify(body)]);
}

/** Attach a photo of the father / mother / guardian (works before the form is submitted). */
export async function setParentPhoto(db, studentId, who, url) {
  if (!['father', 'mother', 'guardian'].includes(who)) throw badRequest('Unknown person');
  await db.query(
    `INSERT INTO student_details (student_id, ${who}) VALUES ($1, jsonb_build_object('photoUrl', $2::text))
     ON CONFLICT (student_id) DO UPDATE SET ${who} = student_details.${who} || jsonb_build_object('photoUrl', $2::text), updated_at = now()`, [studentId, url]);
}

/** True while the student still has to complete the form (used to route them to it after login). */
export async function detailsPending(db, studentId) {
  const { rows } = await db.query('SELECT 1 FROM student_details WHERE student_id = $1 AND completed_at IS NOT NULL', [studentId]);
  return rows.length === 0;
}

/** What the class teacher / admin see: everything, with the Aadhaar number masked. */
export async function detailsForStaff(db, studentId) {
  const d = await getDetails(db, studentId, { withDraft: false }); // a student's unsent draft is never shown to staff
  const { form, ...rest } = d;
  return { ...rest, ...form };
}

/** The full Aadhaar number — only ever returned by the explicit (audited) reveal endpoint. */
export async function revealAadhaar(db, studentId) {
  const { rows } = await db.query('SELECT aadhaar_enc FROM student_details WHERE student_id = $1', [studentId]);
  return rows[0]?.aadhaar_enc ? open(rows[0].aadhaar_enc) : null;
}
