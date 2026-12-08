// Fetch wrapper: bearer auth, single-flight token refresh, uniform errors, idempotency + file helpers.
const KEY = 'cp.session';

export class ApiError extends Error {
  constructor(status, message, code, details) { super(message); this.status = status; this.code = code; this.details = details; }
}

let listeners = new Set();
export const onSessionChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export const session = {
  get() { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } },
  set(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ } listeners.forEach((l) => l(s)); },
  clear() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } listeners.forEach((l) => l(null)); },
};

let refreshing = null;
async function refresh() {
  const s = session.get();
  if (!s?.refreshToken) throw new ApiError(401, 'Signed out', 'NO_SESSION');
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: s.refreshToken }) })
    .then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { session.clear(); throw new ApiError(r.status, j.error || 'Session expired', j.code); }
      session.set({ accessToken: j.accessToken, refreshToken: j.refreshToken, user: j.user });
      return j.accessToken;
    })
    .finally(() => { refreshing = null; });
  return refreshing;
}

async function request(method, url, { body, headers = {}, form, query, blob, retry = true } = {}) {
  const s = session.get();
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString() : '';
  const res = await fetch(`/api${url}${qs}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(s?.accessToken ? { Authorization: `Bearer ${s.accessToken}` } : {}), ...headers },
    body: form ?? (body ? JSON.stringify(body) : undefined),
  });
  if (res.status === 401 && retry && s?.refreshToken && url !== '/auth/login' && url !== '/auth/refresh') {
    try { await refresh(); } catch (e) { throw e; }
    return request(method, url, { body, headers, form, query, blob, retry: false });
  }
  if (blob && res.ok) return res.blob();
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && url !== '/auth/login') session.clear();
    throw new ApiError(res.status, data?.error || `Request failed (${res.status})`, data?.code, data?.details || data?.errors);
  }
  return data;
}

export const api = {
  get: (url, query) => request('GET', url, { query }),
  post: (url, body, opts) => request('POST', url, { body, ...opts }),
  put: (url, body) => request('PUT', url, { body }),
  patch: (url, body) => request('PATCH', url, { body }),
  del: (url) => request('DELETE', url),
  upload: (url, file, query) => { const f = new FormData(); f.append('file', file); return request('POST', url, { form: f, query }); },
  download: async (url, filename) => {
    const blob = await request('GET', url, { blob: true });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
};
