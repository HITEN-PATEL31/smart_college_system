export class HttpError extends Error {
  constructor(status, message, { code, details } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const badRequest = (m, d) => new HttpError(400, m, { details: d });
export const forbidden = (m = 'Forbidden', code) => new HttpError(403, m, { code });
export const notFound = (m = 'Not found') => new HttpError(404, m);
export const conflict = (m, code) => new HttpError(409, m, { code });

export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Escape LIKE/ILIKE wildcards in user-supplied search text. */
export const likeEscape = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`);

/** 'YYYY-MM-DD' for today in server local time. */
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));
