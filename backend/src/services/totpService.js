// TOTP two-factor authentication (RFC 6238, SHA-1, 6 digits, 30 s) with recovery codes. No external dependencies.
import crypto from 'node:crypto';
import { config } from '../config.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str) {
  let bits = 0; let value = 0; const out = [];
  for (const ch of String(str).toUpperCase().replace(/=+$/, '')) {
    const i = ALPHABET.indexOf(ch); if (i < 0) throw new Error('invalid base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const generateSecret = () => base32Encode(crypto.randomBytes(20));

export function totpAt(secretB32, step, digits = 6) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const code = (((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3]) % 10 ** digits;
  return String(code).padStart(digits, '0');
}
export const stepNow = (now = Date.now()) => Math.floor(now / 1000 / 30);

/**
 * Checks a code against the current step ±`window` (clock drift). Returns the matched step or null.
 * `lastStep` makes each code single-use (replay protection).
 */
export function verifyTotp(secretB32, code, { window = 1, lastStep = null, now = Date.now() } = {}) {
  if (!/^\d{6}$/.test(String(code || ''))) return null;
  const cur = stepNow(now);
  for (let d = -window; d <= window; d++) {
    const step = cur + d;
    if (lastStep != null && step <= Number(lastStep)) continue;
    if (crypto.timingSafeEqual(Buffer.from(totpAt(secretB32, step)), Buffer.from(String(code)))) return step;
  }
  return null;
}
export const otpauthUri = ({ secret, account, issuer }) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

/* ---- secret at rest: AES-256-GCM ---- */
const key = () => crypto.createHash('sha256').update(config.totpKey || `${config.auth.accessSecret}:totp-at-rest`).digest();
export function encryptSecret(plain) {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`;
}
export function decryptSecret(stored) {
  const [v, iv, tag, ct] = String(stored).split('.');
  if (v !== 'v1') throw new Error('unknown secret format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url')); d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

/* ---- recovery codes (shown once, stored as keyed hashes) ---- */
export const generateRecoveryCodes = (n = 8) => Array.from({ length: n }, () => { const b = base32Encode(crypto.randomBytes(5)).slice(0, 8).toLowerCase(); return `${b.slice(0, 4)}-${b.slice(4)}`; });
export const hashRecoveryCode = (code) => crypto.createHmac('sha256', key()).update(String(code).trim().toLowerCase().replace(/\s/g, '')).digest('hex');
