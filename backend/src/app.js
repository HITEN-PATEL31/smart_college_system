import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import multer from 'multer';
import { config } from './config.js';
import { HttpError } from './utils.js';
import { limiter } from './middleware/limits.js';

import publicRoutes from './routes/public.js';
import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import excelRoutes from './routes/excel.js';
import professorRoutes from './routes/professor.js';
import studentRoutes from './routes/student.js';
import accountantRoutes from './routes/accountant.js';
import searchRoutes from './routes/search.js';
import timetableRoutes from './routes/timetable.js';
import mentorRoutes from './routes/mentor.js';
import semesterRoutes from './routes/semesters.js';
import promotionRoutes from './routes/promotion.js';
import paymentRoutes from './routes/payments.js';
import payrollRoutes from './routes/payroll.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'img-src': ["'self'", 'data:', 'blob:'],
          'script-src': ["'self'", ...(config.payments.provider === 'razorpay' ? ['https://checkout.razorpay.com'] : [])],
          'frame-src': config.payments.provider === 'razorpay' ? ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'] : ["'none'"],
          'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
          'connect-src': ["'self'", ...(config.payments.provider === 'razorpay' ? ['https://lumberjack.razorpay.com', 'https://api.razorpay.com'] : [])],
          'frame-ancestors': ["'none'"],
          'object-src': ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  app.use(compression());
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin)),
      credentials: false,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
      exposedHeaders: ['Idempotent-Replay', 'Content-Disposition'],
      maxAge: 600,
    }),
  );

  // Broad per-IP ceiling (sized for a campus NAT). Per-user limits are applied after auth in each router.
  app.use('/api', limiter({ windowMs: config.rate.globalWindowMs, limit: config.rate.globalMax, message: { error: 'Too many requests, slow down.' } }));
  // rawBody is kept only for the payment webhook so its HMAC signature can be checked byte-for-byte
  app.use(express.json({ limit: '200kb', strict: true, verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/api/payments/webhook')) req.rawBody = buf; } }));

  // Uploaded branding + profile images. nosniff + sandbox CSP stop any content-type confusion attack.
  app.use(
    '/uploads',
    express.static(config.uploadsDir, {
      index: false,
      dotfiles: 'deny',
      maxAge: '1h',
      setHeaders: (res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      },
    }),
  );

  app.get('/api/health', (_req, res) => res.json({ ok: true, uptime: process.uptime() }));
  app.use('/api/public', publicRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/admin/semesters', semesterRoutes);
  app.use('/api/admin/promotion', promotionRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/excel', excelRoutes);
  app.use('/api/professor', professorRoutes);
  app.use('/api/student', studentRoutes);
  app.use('/api/accountant', accountantRoutes);
  app.use('/api/search', searchRoutes);
  app.use('/api/timetable', timetableRoutes);
  app.use('/api/mentor', mentorRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/payroll', payrollRoutes);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Route not found')));

  // Serve the built SPA (production single-origin deploy)
  if (fs.existsSync(path.join(config.frontendDist, 'index.html'))) {
    app.use(express.static(config.frontendDist, { maxAge: '1h', index: false }));
    app.get('*', (_req, res) => res.sendFile(path.join(config.frontendDist, 'index.html')));
  }

  // Global error handler — never leaks stack traces or SQL details
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    let status = err.status || 500;
    let message = err.message;
    let code = err.code && typeof err.code === 'string' && !/^\d/.test(err.code) ? err.code : undefined;
    let details = err.details;

    if (err instanceof multer.MulterError) { status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400; message = `Upload rejected: ${err.message}`; code = err.code; }
    else if (err.type === 'entity.parse.failed') { status = 400; message = 'Malformed JSON body'; }
    else if (err.type === 'entity.too.large') { status = 413; message = 'Request body too large'; }
    else if (err.code === '23505') { status = 409; message = 'A record with these details already exists'; code = 'DUPLICATE'; }
    else if (err.code === '23503') { status = 409; message = 'This record is referenced by, or references, other data'; code = 'FK_VIOLATION'; }
    else if (err.code === '23514') { status = 400; message = err.message.includes('exceed') ? err.message : 'A value violates a data rule'; code = 'CHECK_VIOLATION'; }
    else if (err.code === '22P02' || err.code === '22003') { status = 400; message = 'Invalid value supplied'; }
    else if (!err.status) { status = 500; }

    if (status >= 500) {
      console.error(`[error] ${req.method} ${req.originalUrl}`, err);
      message = 'Internal server error';
      code = undefined;
      details = undefined;
    }
    res.status(status).json({ error: message, code, details });
  });

  return app;
}
