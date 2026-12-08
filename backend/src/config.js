import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const isProd = env.NODE_ENV === 'production';

const DEV_SECRET_HINT = 'change-me';
function secret(name) {
  const v = env[name];
  if (isProd && (!v || v.length < 32 || v.includes(DEV_SECRET_HINT))) {
    throw new Error(`${name} must be set to a random value of at least 32 characters in production`);
  }
  return v || `dev-only-${name.toLowerCase()}-not-for-production-use`;
}

const provider = env.PAYMENT_PROVIDER || 'mock';
if (!['mock', 'razorpay'].includes(provider)) throw new Error('PAYMENT_PROVIDER must be "mock" or "razorpay"');
if (provider === 'razorpay' && (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.RAZORPAY_WEBHOOK_SECRET)) {
  throw new Error('PAYMENT_PROVIDER=razorpay needs RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET');
}

export const config = {
  env: env.NODE_ENV || 'development',
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: num(env.PORT, 4000),
  workers: env.CLUSTER_WORKERS === 'max' ? 'max' : num(env.CLUSTER_WORKERS, 1),
  trustProxy: num(env.TRUST_PROXY, 0),
  corsOrigins: (env.CORS_ORIGINS || 'http://localhost:5173').split(',').map((s) => s.trim()).filter(Boolean),
  uploadsDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../uploads'),
  frontendDist: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist'),

  db: {
    connectionString: env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/college_portal',
    max: num(env.DB_POOL_MAX, 30),
    idleTimeoutMillis: num(env.DB_IDLE_TIMEOUT_MS, 30000),
    connectionTimeoutMillis: num(env.DB_CONNECT_TIMEOUT_MS, 5000),
    statementTimeoutMs: num(env.DB_STATEMENT_TIMEOUT_MS, 15000),
  },

  // key that encrypts sensitive personal data at rest (Aadhaar numbers) — set a long random value in production and never change it
  security: { dataKey: secret('DATA_ENCRYPTION_KEY') },

  auth: {
    accessSecret: secret('JWT_ACCESS_SECRET'),
    refreshSecret: secret('JWT_REFRESH_SECRET'),
    accessTtl: env.ACCESS_TOKEN_TTL || '15m',
    refreshTtl: env.REFRESH_TOKEN_TTL || '7d',
    bcryptRounds: num(env.BCRYPT_ROUNDS, 10),
    cacheTtlMs: num(env.AUTH_CACHE_TTL_MS, 5000),
    maxFailures: num(env.LOGIN_MAX_FAILURES, 8),
    lockMinutes: num(env.LOGIN_LOCK_MINUTES, 15),
  },

  rate: {
    disabled: env.RATE_LIMIT_DISABLED === '1',
    globalMax: num(env.GLOBAL_RATE_MAX, 3000),
    globalWindowMs: num(env.GLOBAL_RATE_WINDOW_MS, 60000),
    userMax: num(env.USER_RATE_MAX, 400),
    loginMax: num(env.LOGIN_RATE_MAX, 30),
    loginWindowMs: num(env.LOGIN_RATE_WINDOW_MS, 900000),
  },

  payments: {
    // 'mock' = built-in test gateway (disabled in production); 'razorpay' = real gateway (INR)
    provider: env.PAYMENT_PROVIDER || 'mock',
    razorpay: { keyId: env.RAZORPAY_KEY_ID || '', keySecret: env.RAZORPAY_KEY_SECRET || '', webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || '' },
  },

  notify: {
    emailProvider: env.EMAIL_PROVIDER || 'log',      // 'log' (outbox only) | 'smtp'
    smtp: { host: env.SMTP_HOST || '', port: num(env.SMTP_PORT, 587), user: env.SMTP_USER || '', pass: env.SMTP_PASS || '', secure: env.SMTP_SECURE === '1', from: env.MAIL_FROM || 'College Portal <no-reply@example.edu>' },
    smsProvider: env.SMS_PROVIDER || 'log',          // 'log' | 'twilio' | 'http'
    twilio: { sid: env.TWILIO_ACCOUNT_SID || '', token: env.TWILIO_AUTH_TOKEN || '', from: env.TWILIO_FROM || '' },
    httpSms: { url: env.SMS_HTTP_URL || '', token: env.SMS_HTTP_TOKEN || '' },
    defaultCountryCode: env.SMS_DEFAULT_COUNTRY_CODE || '+91',
    includeTempPassword: env.NOTIFY_INCLUDE_TEMP_PASSWORD === '1',   // off by default: passwords are not emailed
    appUrl: (env.APP_URL || 'http://localhost:4000').replace(/\/$/, ''),
    maxAttempts: num(env.OUTBOX_MAX_ATTEMPTS, 5),
  },
  ai: {
    provider: env.AI_PROVIDER || (env.ANTHROPIC_API_KEY ? 'anthropic' : 'none'),
    apiKey: env.ANTHROPIC_API_KEY || '',
    model: env.AI_MODEL || 'claude-sonnet-5-5',
    perUserPerHour: num(env.AI_RATE_PER_HOUR, 20),
    maxTokens: num(env.AI_MAX_TOKENS, 700),
  },
  totpKey: env.TOTP_ENC_KEY || '',

  uploadMaxBytes: num(env.UPLOAD_MAX_MB, 5) * 1024 * 1024,
  excelMaxBytes: num(env.EXCEL_MAX_MB, 5) * 1024 * 1024,
  excelMaxRows: num(env.EXCEL_MAX_ROWS, 1000),
  attendanceBackdateDays: num(env.ATTENDANCE_BACKDATE_DAYS, 7),
};
