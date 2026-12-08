import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, query, audit } from '../db.js';
import { HttpError, forbidden } from '../utils.js';
import { DEFAULT_GRADING, validateGrading } from '../lib/grading.js';

/* ---------------------------- schemas (strict) ---------------------------- */
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex colour like #1d4ed8');
// asset URLs must be our own uploads (blocks javascript:, data:, external trackers)
const assetUrl = z.string().max(200).refine((s) => s === '' || /^\/uploads\/branding\/[\w.-]+$/.test(s), 'Must be an uploaded asset');
const bool = z.boolean();

const gradingBase = z.object({
  totalMarks: z.number().int().min(1).max(1000),
  structure: z.object({ mid: z.number().min(0).max(1000), university: z.number().min(0).max(1000), practical: z.number().min(0).max(1000) }).strict(),
  scale: z.array(z.object({ grade: z.string().trim().min(1).max(4), min: z.number().min(0).max(1000), points: z.number().min(0).max(10) }).strict()).min(2).max(12),
  showUniversityMarks: bool,
  showTotal: bool,
}).strict();
const gradingFull = gradingBase.superRefine((g, ctx) => { for (const m of validateGrading(g)) ctx.addIssue({ code: 'custom', message: m }); });

export const settingsSchemas = {
  grading: gradingFull,
  branding: z.object({
    collegeName: z.string().trim().min(2).max(120),
    shortName: z.string().trim().min(1).max(12),
    tagline: z.string().trim().max(160),
    portalTitle: z.string().trim().min(2).max(60),
    logoUrl: assetUrl,
    faviconUrl: assetUrl,
  }).strict(),
  theme: z.object({
    primary: hex,
    accent: hex,
    radius: z.enum(['0rem', '0.25rem', '0.5rem', '0.75rem', '1rem']),
    sidebarStyle: z.enum(['light', 'dark', 'brand']),
    density: z.enum(['compact', 'comfortable']),
  }).strict(),
  login: z.object({
    headline: z.string().trim().max(80),
    subheadline: z.string().trim().max(200),
    bannerUrl: assetUrl,
    announcement: z.string().trim().max(300),
    announcementEnabled: bool,
  }).strict(),
  layout: z.object({
    sidebarCollapsedDefault: bool,
    showGlobalSearch: bool,
    footerText: z.string().trim().max(200),
  }).strict(),
  modules: z.object({
    admin: z.object({ analytics: bool, seating: bool, cabins: bool, excel: bool, timetable: bool.default(true), payroll: bool.default(true) }).strict(),
    professor: z.object({ attendance: bool, marks: bool, cabin: bool, duties: bool, timetable: bool.default(true), salary: bool.default(true) }).strict(),
    student: z.object({ profile: bool, attendance: bool, marks: bool, seatCabin: bool, fees: bool, timetable: bool.default(true) }).strict(),
    accountant: z.object({ structures: bool, collection: bool, defaulters: bool, receipts: bool, payroll: bool.default(true) }).strict(),
    labAssistant: z.object({ salary: bool.default(true) }).strict().default({ salary: true }),
  }).strict(),
};
export const settingsPatchSchema = z
  .object({
    grading: gradingBase.partial(),
    branding: settingsSchemas.branding.partial(),
    theme: settingsSchemas.theme.partial(),
    login: settingsSchemas.login.partial(),
    layout: settingsSchemas.layout.partial(),
    modules: z.object({
      admin: settingsSchemas.modules.shape.admin.partial(),
      professor: settingsSchemas.modules.shape.professor.partial(),
      student: settingsSchemas.modules.shape.student.partial(),
      accountant: settingsSchemas.modules.shape.accountant.partial(),
      labAssistant: z.object({ salary: bool }).strict().partial(),
    }).partial().strict(),
  })
  .partial()
  .strict();

/* --------------------------------- cache ---------------------------------- */
let cached = null;
let cachedAt = 0;
const TTL = 10_000;
export const invalidateSettings = () => { cached = null; };

const deepMerge = (base, patch) => {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(base?.[k] || {}, v) : v;
  }
  return out;
};

export async function getSettings() {
  if (cached && Date.now() - cachedAt < TTL) return cached;
  const { rows } = await query('SELECT key, value FROM site_settings');
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  cached = s;
  cachedAt = Date.now();
  return s;
}

/** Result structure + grade scale (admin-editable; falls back to 30 + 70 + 50 = 150 with O+ / A+ / A … bands). */
export async function getGrading() {
  const g = (await getSettings()).grading;
  const parsed = gradingFull.safeParse({ ...DEFAULT_GRADING, ...(g || {}) });
  return parsed.success ? parsed.data : DEFAULT_GRADING;
}

export async function updateSettings(patch, actorId) {
  const parsed = settingsPatchSchema.safeParse(patch);
  if (!parsed.success) {
    throw new HttpError(400, 'Validation failed', {
      code: 'VALIDATION',
      details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const current = await getSettings();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [group, value] of Object.entries(parsed.data)) {
      const merged = deepMerge(current[group] || {}, value);
      const full = settingsSchemas[group].safeParse(merged);
      if (!full.success) throw new HttpError(400, `Invalid ${group} settings`, { code: 'VALIDATION' });
      await client.query(
        `INSERT INTO site_settings (key, value, updated_by, updated_at) VALUES ($1,$2,$3,now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [group, JSON.stringify(full.data), actorId],
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  invalidateSettings();
  await audit(actorId, 'settings.update', 'site_settings', Object.keys(parsed.data).join(','));
  return getSettings();
}

/** Throws 403 when an admin has switched a module off. */
export const requireModule = (group, name) => async (_req, _res, next) => {
  try {
    const s = await getSettings();
    if (s.modules?.[group]?.[name] === false) throw forbidden('This module has been disabled by the administrator', 'MODULE_DISABLED');
    next();
  } catch (e) {
    next(e);
  }
};

/* ------------------------------ asset uploads ----------------------------- */
const SIGNATURES = [
  { ext: 'png', mime: 'image/png', test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'webp', mime: 'image/webp', test: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
  { ext: 'ico', mime: 'image/x-icon', test: (b) => b.length > 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0 },
];

/** Sniffs the real file type from magic bytes (client-supplied mime/extension are ignored). */
export function sniffImage(buffer, { allowIco = false } = {}) {
  return SIGNATURES.find((s) => (s.ext !== 'ico' || allowIco) && s.test(buffer)) || null;
}

/** Stores a validated image under uploads/<folder>/ with a random name and returns its public URL. */
export async function saveImage(buffer, folder, { allowIco = false } = {}) {
  const type = sniffImage(buffer, { allowIco });
  if (!type) throw new HttpError(415, 'Unsupported image. Upload a PNG, JPG or WebP file.', { code: 'BAD_IMAGE' });
  const dir = path.join(config.uploadsDir, folder);
  await fs.mkdir(dir, { recursive: true });
  const name = `${crypto.randomUUID()}.${type.ext}`;
  await fs.writeFile(path.join(dir, name), buffer, { mode: 0o644 });
  return `/uploads/${folder}/${name}`;
}
