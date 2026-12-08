import { query } from '../db.js';
import { HttpError } from '../utils.js';

/**
 * Idempotency-Key middleware for money / attendance writes.
 *
 *  • Client sends `Idempotency-Key: <8-100 chars>` (the frontend generates one per user action).
 *  • First request claims the key atomically (INSERT .. ON CONFLICT DO NOTHING) and runs.
 *  • A retry / double-click with the same key gets the stored response replayed.
 *  • A concurrent duplicate (first still running) gets 409 so it can never execute twice.
 *  • If the handler fails (status >= 400) the claim is released so the user can retry.
 */
export const idempotent = (route) => async (req, res, next) => {
  try {
    const key = req.get('Idempotency-Key');
    if (!key || key.length < 8 || key.length > 100 || !/^[\w.:-]+$/.test(key)) {
      throw new HttpError(400, 'A valid Idempotency-Key header (8-100 chars) is required', { code: 'IDEMPOTENCY_KEY_REQUIRED' });
    }
    const userId = req.user.id;
    const claim = await query(
      `INSERT INTO idempotency_keys (user_id, key, route) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, key) DO NOTHING RETURNING key`,
      [userId, key, route],
    );

    if (claim.rowCount === 0) {
      const { rows } = await query('SELECT route, status_code, response FROM idempotency_keys WHERE user_id=$1 AND key=$2', [userId, key]);
      const prev = rows[0];
      if (prev && prev.route !== route) throw new HttpError(422, 'Idempotency-Key was already used for a different operation', { code: 'IDEMPOTENCY_MISMATCH' });
      if (prev && prev.status_code) {
        res.set('Idempotent-Replay', 'true');
        return res.status(prev.status_code).json(prev.response);
      }
      throw new HttpError(409, 'A request with this Idempotency-Key is still being processed', { code: 'IN_FLIGHT' });
    }

    const origJson = res.json.bind(res);
    res.json = (body) => {
      res.json = origJson;
      const status = res.statusCode;
      const persist =
        status < 400
          ? query('UPDATE idempotency_keys SET status_code=$3, response=$4 WHERE user_id=$1 AND key=$2', [userId, key, status, JSON.stringify(body)])
          : query('DELETE FROM idempotency_keys WHERE user_id=$1 AND key=$2', [userId, key]);
      // Make sure the outcome is persisted before the client can retry
      persist.catch((e) => console.error('[idempotency]', e.message)).finally(() => origJson(body));
      return res;
    };
    next();
  } catch (e) {
    next(e);
  }
};

/** Housekeeping: drop keys older than 2 days. */
export const purgeIdempotencyKeys = () =>
  query("DELETE FROM idempotency_keys WHERE created_at < now() - interval '2 days'").catch(() => {});
