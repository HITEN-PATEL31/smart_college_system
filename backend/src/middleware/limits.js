import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { config } from '../config.js';

export const noopLimiter = (_req, _res, next) => next();
export const limiter = (opts) =>
  config.rate.disabled ? noopLimiter : rateLimit({ standardHeaders: true, legacyHeaders: false, ...opts });

/** Per-authenticated-user ceiling (runs after authenticate()). */
export const userLimiter = limiter({
  windowMs: 60_000,
  limit: config.rate.userMax,
  keyGenerator: (req) => req.user?.id || req.ip,
  message: { error: 'Too many requests, slow down.' },
});

/** In-memory single-file upload; size-capped. Content is verified by magic bytes in the services. */
export const uploadImage = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.uploadMaxBytes, files: 1, fields: 5 } }).single('file');
export const uploadExcel = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.excelMaxBytes, files: 1, fields: 5 } }).single('file');
