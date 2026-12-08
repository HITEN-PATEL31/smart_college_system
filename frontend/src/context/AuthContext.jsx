import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, session, onSessionChange } from '@/lib/api';

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }) {
  const qc = useQueryClient();
  const [state, setState] = useState(() => session.get());
  useEffect(() => onSessionChange(setState), []);

  const login = useCallback(async (identifier, password) => {
    const r = await api.post('/auth/login', { identifier, password });
    session.set({ accessToken: r.accessToken, refreshToken: r.refreshToken, user: r.user });
    return r.user;
  }, []);

  const changePassword = useCallback(async (currentPassword, newPassword) => {
    const r = await api.post('/auth/change-password', { currentPassword, newPassword });
    session.set({ accessToken: r.accessToken, refreshToken: r.refreshToken, user: r.user });
    return r.user;
  }, []);

  /** Re-read the signed-in user from the server (e.g. after the one-time details form clears `needsDetails`). */
  const refreshUser = useCallback(async () => {
    const r = await api.get('/auth/me');
    session.set({ ...session.get(), user: r.user });
    return r.user;
  }, []);

  const logout = useCallback(async () => {
    try { await api.post('/auth/logout'); } catch { /* token may already be dead */ }
    session.clear();
    qc.clear();
  }, [qc]);

  // Keep the signed-in user in step with the server (e.g. the one-time details were completed on another device):
  // once on start-up and whenever the tab/app comes back to the front. Offline → keep what we have.
  useEffect(() => {
    if (!state?.user) return undefined;
    let last = 0;
    const sync = () => {
      if (Date.now() - last < 15000 || !session.get()?.accessToken) return; last = Date.now();
      api.get('/auth/me').then((r) => { const s = session.get(); if (s?.user && JSON.stringify(s.user) !== JSON.stringify(r.user)) session.set({ ...s, user: r.user }); }).catch(() => {});
    };
    sync();
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    document.addEventListener('visibilitychange', onVisible); window.addEventListener('online', sync);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', sync); };
  }, [!!state?.user]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo(() => ({ user: state?.user || null, login, logout, changePassword, refreshUser }), [state, login, logout, changePassword, refreshUser]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
