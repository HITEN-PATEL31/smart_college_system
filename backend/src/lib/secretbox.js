// Authenticated encryption (AES-256-GCM) for sensitive personal data kept in the database, e.g. the Aadhaar number.
import crypto from 'node:crypto';
import { config } from '../config.js';

const key = crypto.scryptSync(config.security.dataKey, 'college-portal/data-v1', 32);

export function seal(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function open(boxed) {
  const [v, iv, tag, enc] = String(boxed).split(':');
  if (v !== 'v1') throw new Error('Unknown ciphertext version');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}
