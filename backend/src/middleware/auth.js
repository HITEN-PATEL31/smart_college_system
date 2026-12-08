import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db.js';
import { HttpError } from '../utils.js';

/* ---- tiny TTL cache for the per-request "is this token still valid?" lookup ----
   At 5k concurrent users this removes ~all auth DB reads. Revocation (password change,
   suspension, logout) is therefore effective within AUTH_CACHE_TTL_MS on every worker
   and instantly on the worker that processed the change. */
const cache = new Map();
const MAX_CACHE = 20000;

export const invalidateAuthCache = (userId) => cache.delete(userId);
export const clearAuthCache = () => cache.clear();

async function loadAuthState(userId) {
  const hit = cache.get(userId);
  if (hit && hit.exp > Date.now()) return hit.user;
  const { rows } = await query(
    `SELECT id, role, login_id, full_name, status, token_version, must_change_password
       FROM users WHERE id = $1`,
    [userId],
  );
  const user = rows[0] || null;
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(userId, { user, exp: Date.now() + config.auth.cacheTtlMs });
  return user;
}

export function signTokens(user) {
  const base = { sub: user.id, role: user.role, tv: user.token_version };
  return {
    accessToken: jwt.sign({ ...base, typ: 'access' }, config.auth.accessSecret, {
      expiresIn: config.auth.accessTtl,
      algorithm: 'HS256',
    }),
    refreshToken: jwt.sign({ ...base, typ: 'refresh' }, config.auth.refreshSecret, {
      expiresIn: config.auth.refreshTtl,
      algorithm: 'HS256',
    }),
  };
}

export const verifyRefresh = (token) =>
  jwt.verify(token, config.auth.refreshSecret, { algorithms: ['HS256'] });

/**
 * authenticate() — strict JWT verification + live account checks:
 *   • signature / expiry / token type
 *   • account exists and status === 'active'
 *   • token_version matches (revocation)
 *   • must_change_password blocks everything except routes using { allowMustChange: true }
 */
export const authenticate =
  ({ allowMustChange = false } = {}) =>
  async (req, _res, next) => {
    try {
      const header = req.headers.authorization || '';
      const [scheme, token] = header.split(' ');
      if (scheme !== 'Bearer' || !token) throw new HttpError(401, 'Authentication required', { code: 'NO_TOKEN' });

      let payload;
      try {
        payload = jwt.verify(token, config.auth.accessSecret, { algorithms: ['HS256'] });
      } catch (e) {
        throw new HttpError(401, e.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token', {
          code: e.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'BAD_TOKEN',
        });
      }
      if (payload.typ !== 'access') throw new HttpError(401, 'Invalid token', { code: 'BAD_TOKEN' });

      const user = await loadAuthState(payload.sub);
      if (!user || user.status !== 'active' || user.token_version !== payload.tv || user.role !== payload.role) {
        throw new HttpError(401, 'Session is no longer valid', { code: 'REVOKED' });
      }
      if (user.must_change_password && !allowMustChange) {
        throw new HttpError(403, 'You must change your temporary password first', { code: 'PASSWORD_CHANGE_REQUIRED' });
      }
      req.user = {
        id: user.id,
        role: user.role,
        loginId: user.login_id,
        fullName: user.full_name,
        mustChangePassword: user.must_change_password,
      };
      next();
    } catch (e) {
      next(e);
    }
  };
