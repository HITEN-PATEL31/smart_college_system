import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { rgbTriplet, readableOn } from '@/lib/utils';

const DEFAULTS = {
  branding: { collegeName: 'College Portal', shortName: 'CP', tagline: '', portalTitle: 'College Portal', logoUrl: '', faviconUrl: '' },
  theme: { primary: '#1d4ed8', accent: '#f59e0b', radius: '0.5rem', sidebarStyle: 'dark', density: 'comfortable' },
  login: { headline: 'Welcome back', subheadline: '', bannerUrl: '', announcement: '', announcementEnabled: false },
  layout: { sidebarCollapsedDefault: false, showGlobalSearch: true, footerText: '' },
  modules: {},
};

const Ctx = createContext(null);
export const useSite = () => useContext(Ctx);

/** Writes the admin's white-label settings into CSS variables, <title> and the favicon. */
function applyTheme(s) {
  const root = document.documentElement;
  const t = s.theme;
  root.style.setProperty('--primary', rgbTriplet(t.primary));
  root.style.setProperty('--primary-foreground', readableOn(t.primary));
  root.style.setProperty('--accent', rgbTriplet(t.accent));
  root.style.setProperty('--accent-foreground', readableOn(t.accent));
  root.style.setProperty('--radius', t.radius);
  root.dataset.density = t.density;
  root.dataset.sidebar = t.sidebarStyle;
  document.title = s.branding.portalTitle || s.branding.collegeName;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.primary);
  const link = document.getElementById('favicon');
  if (link) link.href = s.branding.faviconUrl || s.branding.logoUrl || 'data:,';
}

export function ThemeProvider({ children }) {
  const { data, refetch } = useQuery({ queryKey: ['site-settings'], queryFn: () => api.get('/public/settings'), staleTime: 30_000, refetchOnWindowFocus: true });
  const [preview, setPreview] = useState(null); // unsaved draft from the Portal Customizer
  const [dark, setDark] = useState(() => { try { return localStorage.getItem('cp.dark') === '1'; } catch { return false; } });

  const saved = useMemo(() => ({ ...DEFAULTS, ...(data || {}) }), [data]);
  const effective = useMemo(() => (preview ? { ...saved, ...preview, branding: { ...saved.branding, ...preview.branding }, theme: { ...saved.theme, ...preview.theme }, login: { ...saved.login, ...preview.login }, layout: { ...saved.layout, ...preview.layout } } : saved), [saved, preview]);

  useEffect(() => { applyTheme(effective); }, [effective]);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem('cp.dark', dark ? '1' : '0'); } catch { /* ignore */ }
  }, [dark]);

  const moduleOn = useCallback((group, key) => effective.modules?.[group]?.[key] !== false, [effective]);
  const value = useMemo(() => ({ site: effective, saved, refetch, setPreview, moduleOn, dark, toggleDark: () => setDark((d) => !d) }), [effective, saved, refetch, moduleOn, dark]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
