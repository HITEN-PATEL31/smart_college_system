import XLSX from 'xlsx';
import { z } from 'zod';
import { config } from '../config.js';
import { HttpError } from '../utils.js';

/* Column definitions drive BOTH the downloadable template and the import validator. */
const phone = z.preprocess((v) => (v === '' || v == null ? undefined : String(v).replace(/[\s-]/g, '')), z.string().regex(/^\+?\d{7,15}$/, 'Invalid phone').optional());
const email = z.preprocess((v) => (v === '' || v == null ? undefined : String(v).trim()), z.string().email().max(160).optional());
const text = (max = 120) => z.preprocess((v) => (v == null ? '' : String(v).trim()), z.string().max(max));
const reqText = (max = 120) => z.preprocess((v) => (v == null ? '' : String(v).trim()), z.string().min(1, 'Required').max(max));
const intIn = (lo, hi) => z.preprocess((v) => (v === '' || v == null ? undefined : Number(v)), z.number().int().min(lo).max(hi));
const isoDate = z.preprocess((v) => {
  if (v === '' || v == null) return undefined;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
}, z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional());

export const KINDS = {
  students: {
    sheet: 'Students',
    columns: ['full_name', 'email', 'phone', 'department_code', 'semester', 'batch_year', 'dob', 'guardian_name', 'guardian_phone', 'address'],
    example: ['Aarav Patel', 'aarav@example.com', '9876543210', 'CSE', 3, 2024, '2005-04-17', 'Mr. R. Patel', '9876500000', '12 Park Street'],
    schema: z.object({
      full_name: reqText(),
      email,
      phone,
      department_code: reqText(8).transform((s) => s.toUpperCase()),
      semester: intIn(1, 12),
      batch_year: intIn(1990, 2100),
      dob: isoDate,
      guardian_name: text(),
      guardian_phone: phone,
      address: text(300),
    }),
  },
  professors: {
    sheet: 'Professors',
    columns: ['full_name', 'email', 'phone', 'department_code', 'designation', 'joining_date'],
    example: ['Dr. Kavita Rao', 'kavita@example.com', '9876543211', 'CSE', 'Associate Professor', '2018-07-01'],
    schema: z.object({
      full_name: reqText(),
      email,
      phone,
      department_code: reqText(8).transform((s) => s.toUpperCase()),
      designation: text(60),
      joining_date: isoDate,
    }),
  },
  marks: {
    sheet: 'Marks',
    columns: ['enrollment_no', 'marks'],
    example: ['25CSE0001', 18.5],
    schema: z.object({
      enrollment_no: reqText(40),
      marks: z.preprocess((v) => (v === '' || v == null ? undefined : Number(v)), z.number().min(0).max(1000)),
    }),
  },
};

/** Spreadsheet formula-injection guard for any cell WE write into an exported sheet. */
export const safeCell = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export function buildTemplate(kind) {
  const def = KINDS[kind];
  if (!def) throw new HttpError(404, 'Unknown template');
  const ws = XLSX.utils.aoa_to_sheet([def.columns, def.example]);
  ws['!cols'] = def.columns.map((c) => ({ wch: Math.max(14, c.length + 4) }));
  const guide = XLSX.utils.aoa_to_sheet([
    ['Instructions'],
    ['1. Keep the header row exactly as it is. Delete the example row before uploading.'],
    [`2. Maximum ${config.excelMaxRows} rows per file.`],
    ['3. Dates must be YYYY-MM-DD. Phone numbers may include a leading +.'],
    ...(kind === 'marks' ? [['4. enrollment_no must belong to a student of the exam’s department & semester.']] : [['4. department_code must match an existing department code (e.g. CSE).']]),
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, def.sheet);
  XLSX.utils.book_append_sheet(wb, guide, 'Instructions');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/** .xlsx files are ZIP containers: check the magic bytes rather than trusting the extension. */
export const looksLikeXlsx = (buf) => buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;

/**
 * Parses + validates an uploaded workbook. Returns { rows, errors }.
 * Nothing is trusted: formulas are not evaluated, row count is capped, header must match exactly,
 * duplicate keys inside the file are flagged. Callers must refuse to import when errors.length > 0.
 */
export function parseWorkbook(buffer, kind, { maxRows = config.excelMaxRows } = {}) {
  const def = KINDS[kind];
  if (!def) throw new HttpError(404, 'Unknown template');
  if (!looksLikeXlsx(buffer)) throw new HttpError(415, 'Upload a valid .xlsx file', { code: 'BAD_FILE' });

  let wb;
  try {
    wb = XLSX.read(buffer, { type: 'buffer', cellDates: true, cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: maxRows + 2 });
  } catch {
    throw new HttpError(400, 'The workbook could not be read', { code: 'BAD_FILE' });
  }
  const sheet = wb.Sheets[def.sheet] || wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new HttpError(400, 'Workbook is empty', { code: 'BAD_FILE' });

  const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true, blankrows: false });
  const header = (aoa[0] || []).map((h) => String(h).trim().toLowerCase());
  const missing = def.columns.filter((c) => !header.includes(c));
  if (missing.length) throw new HttpError(400, `Missing column(s): ${missing.join(', ')}. Download a fresh template.`, { code: 'BAD_HEADER' });

  const body = aoa.slice(1);
  if (body.length > maxRows) throw new HttpError(413, `Too many rows (max ${maxRows})`, { code: 'TOO_MANY_ROWS' });
  if (!body.length) throw new HttpError(400, 'No data rows found', { code: 'EMPTY' });

  const rows = [];
  const errors = [];
  const seen = new Set();
  const keyCol = { students: 'email', professors: 'email', marks: 'enrollment_no' }[kind];

  body.forEach((cells, idx) => {
    const rowNo = idx + 2; // spreadsheet row number
    const obj = {};
    header.forEach((h, i) => { if (def.columns.includes(h)) obj[h] = cells[i]; });
    const parsed = def.schema.safeParse(obj);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) errors.push({ row: rowNo, field: issue.path.join('.'), message: issue.message });
      return;
    }
    const k = parsed.data[keyCol];
    if (k) {
      const norm = String(k).toLowerCase();
      if (seen.has(norm)) { errors.push({ row: rowNo, field: keyCol, message: `Duplicate in file: ${k}` }); return; }
      seen.add(norm);
    }
    rows.push({ row: rowNo, ...parsed.data });
  });
  return { rows, errors };
}
