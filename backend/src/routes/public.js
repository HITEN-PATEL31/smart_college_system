import { Router } from 'express';
import { asyncHandler } from '../utils.js';
import { getSettings } from '../services/themeService.js';

const r = Router();

// Live white-label settings: branding, theme, login page content, module toggles.
r.get(
  '/settings',
  asyncHandler(async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=15');
    res.json(await getSettings());
  }),
);

export default r;
