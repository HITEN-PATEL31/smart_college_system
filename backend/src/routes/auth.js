import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { config } from '../config.js';
import { query, audit } from '../db.js';
import { asyncHandler, HttpError } from '../utils.js';
import { validate, strictObj } from '../middleware/validate.js';
import { authenticate, signTokens, verifyRefresh, invalidateAuthCache } from '../middleware/auth.js';
import { PASSWORD_RULE, hashPassword } from '../services/onboardingService.js';
import { limiter } from '../middleware/limits.js';
import { detailsPending } from '../services/studentDetailsService.js';

const r = Router();

// Brute-force protection: per IP + identifier
const loginLimiter = limiter({
  windowMs: config.rate.loginWindowMs,
  limit: config.rate.loginMax,
  keyGenerator: (req) => `${req.ip}|${String(req.body?.identifier || '').toLowerCase().slice(0, 80)}`,
  message: { error: 'Too many login attempts. Try again later.' },
});

// Timing-equaliser: compare against this when the account does not exist
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', config.auth.bcryptRounds);

const publicUser = async (u) => ({
  id: u.id,
  role: u.role,
  loginId: u.login_id,
  fullName: u.full_name,
  email: u.email,
  photoUrl: u.photo_url,
  mustChangePassword: u.must_change_password,
  // students are asked for their personal and parent details once, right after the first login
  needsDetails: u.role === 'student' ? await detailsPending({ query }, u.id) : false,
});

r.post(
  '/login',
  loginLimiter,
  validate({ body: strictObj({ identifier: z.string().trim().min(1).max(160), password: z.string().min(1).max(200) }) }),
  asyncHandler(async (req, res) => {
    const { identifier, password } = req.body;
    const { rows } = await query(
      `SELECT * FROM users WHERE lower(login_id) = lower($1) OR lower(email) = lower($1) LIMIT 1`,
      [identifier],
    );
    const user = rows[0];
    const invalid = new HttpError(401, 'Invalid credentials', { code: 'BAD_CREDENTIALS' });

    if (user?.locked_until && new Date(user.locked_until) > new Date()) {
      await bcrypt.compare(password, DUMMY_HASH);
      throw new HttpError(423, 'Account temporarily locked after repeated failures. Try again later.', { code: 'LOCKED' });
    }
    const match = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH);
    if (!user || !match) {
      if (user) {
        await query(
          `UPDATE users SET failed_logins = failed_logins + 1,
                  locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END
            WHERE id = $1`,
          [user.id, config.auth.maxFailures, String(config.auth.lockMinutes)],
        );
      }
      throw invalid;
    }
    // Status is only revealed after the correct password was supplied
    if (user.status === 'pending') throw new HttpError(403, 'Your account is awaiting verification by the administrator.', { code: 'PENDING' });
    if (user.status === 'suspended') throw new HttpError(403, 'Your account has been suspended. Contact the administrator.', { code: 'SUSPENDED' });

    await query('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [user.id]);
    res.json({ ...signTokens(user), user: await publicUser(user) });
  }),
);

r.post(
  '/refresh',
  validate({ body: strictObj({ refreshToken: z.string().min(20).max(2000) }) }),
  asyncHandler(async (req, res) => {
    let payload;
    try { payload = verifyRefresh(req.body.refreshToken); } catch { throw new HttpError(401, 'Invalid refresh token', { code: 'BAD_TOKEN' }); }
    if (payload.typ !== 'refresh') throw new HttpError(401, 'Invalid refresh token', { code: 'BAD_TOKEN' });
    const { rows } = await query('SELECT * FROM users WHERE id=$1', [payload.sub]);
    const u = rows[0];
    if (!u || u.status !== 'active' || u.token_version !== payload.tv) throw new HttpError(401, 'Session is no longer valid', { code: 'REVOKED' });
    res.json({ ...signTokens(u), user: await publicUser(u) });
  }),
);

r.get(
  '/me',
  authenticate({ allowMustChange: true }),
  asyncHandler(async (req, res) => {
    const { rows } = await query('SELECT * FROM users WHERE id=$1', [req.user.id]);
    res.json({ user: await publicUser(rows[0]) });
  }),
);

const newPassword = z.string().max(72).regex(PASSWORD_RULE, 'Min 8 chars with upper, lower, digit and symbol');

r.post(
  '/change-password',
  authenticate({ allowMustChange: true }),
  validate({ body: strictObj({ currentPassword: z.string().min(1).max(200), newPassword }) }),
  asyncHandler(async (req, res) => {
    const { currentPassword, newPassword: np } = req.body;
    const { rows } = await query('SELECT * FROM users WHERE id=$1', [req.user.id]);
    const u = rows[0];
    if (!(await bcrypt.compare(currentPassword, u.password_hash))) throw new HttpError(400, 'Current password is incorrect', { code: 'BAD_CURRENT' });
    if (currentPassword === np) throw new HttpError(400, 'New password must differ from the current one', { code: 'SAME_PASSWORD' });

    const hash = await hashPassword(np);
    const { rows: upd } = await query(
      `UPDATE users SET password_hash=$2, must_change_password=false, token_version=token_version+1, updated_at=now()
        WHERE id=$1 RETURNING *`,
      [u.id, hash],
    );
    invalidateAuthCache(u.id);
    await audit(u.id, 'auth.change_password', 'user', u.id);
    res.json({ ...signTokens(upd[0]), user: await publicUser(upd[0]) }); // old tokens are now revoked
  }),
);

r.post(
  '/logout',
  authenticate({ allowMustChange: true }),
  asyncHandler(async (req, res) => {
    await query('UPDATE users SET token_version = token_version + 1 WHERE id=$1', [req.user.id]);
    invalidateAuthCache(req.user.id);
    res.json({ ok: true });
  }),
);

export default r;
