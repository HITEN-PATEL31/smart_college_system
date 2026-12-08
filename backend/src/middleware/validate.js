import { z } from 'zod';
import { HttpError } from '../utils.js';

/**
 * validate({ body, query, params }) — each is a Zod schema. Parsed (and stripped / coerced)
 * values replace the originals, so handlers only ever see validated data.
 * Pass z.object(...).strict() for body schemas to reject unknown fields (mass-assignment guard).
 */
export const validate = (schemas) => (req, _res, next) => {
  try {
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const parsed = schemas[part].safeParse(req[part] ?? {});
      if (!parsed.success) {
        const details = parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
        throw new HttpError(400, 'Validation failed', { code: 'VALIDATION', details });
      }
      // req.query is a getter in Express 5-style envs; define to be safe
      Object.defineProperty(req, part, { value: parsed.data, writable: true, configurable: true });
    }
    next();
  } catch (e) {
    next(e);
  }
};

export const idParam = z.object({ id: z.coerce.number().int().positive() });
export const uuidParam = z.object({ id: z.string().uuid() });
export const strictObj = (shape) => z.object(shape).strict();

export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD').refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date');
export const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Expected HH:MM');
export const pageQuery = {
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
};
