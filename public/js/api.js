/**
 * REST API client (Fetch API). The JWT is sent only in the Authorization header
 * (Section 3.5.5.2). Sessions end after 30 minutes of inactivity (NFR-SEC-04);
 * while the user is active the token is exchanged for a fresh one before it expires.
 */
const TOKEN = 'ekub.token';
const EXP = 'ekub.exp';
const LAST = 'ekub.lastActivity';
const IDLE_MS = 30 * 60 * 1000;
const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(status, body) {
    const err = (body && body.error) || {};
    super(err.message || `Request failed (${status}).`);
    this.status = status;
    this.code = err.code;
    this.details = err.details || {};
    this.chapaCode = err.chapaCode;
  }
}

export const session = {
  get token() { return sessionStorage.getItem(TOKEN); },
  set(token, expiresAt) {
    sessionStorage.setItem(TOKEN, token);
    sessionStorage.setItem(EXP, expiresAt);
    sessionStorage.setItem(LAST, String(Date.now()));
  },
  clear() { [TOKEN, EXP, LAST].forEach((k) => sessionStorage.removeItem(k)); },
};

export function homeFor(role) {
  return { ADMIN: '/admin/dashboard.html', RECORD_OFFICER: '/officer/dashboard.html', AUDITOR: '/auditor/dashboard.html', MEMBER: '/member/dashboard.html' }[role] || '/login.html';
}

function toLogin(reason) {
  session.clear();
  const q = reason ? `?reason=${encodeURIComponent(reason)}` : '';
  if (!location.pathname.endsWith('/login.html')) location.href = `/login.html${q}`;
}

let refreshing = null;
async function maybeRefresh() {
  const exp = Date.parse(sessionStorage.getItem(EXP) || '');
  const last = Number(sessionStorage.getItem(LAST) || 0);
  if (!session.token || !exp) return;
  if (Date.now() - last > IDLE_MS) { toLogin('idle'); return; }
  if (exp - Date.now() < 5 * 60 * 1000 && !refreshing) {
    refreshing = fetch(`${BASE}/auth/refresh`, { method: 'POST', headers: { Authorization: `Bearer ${session.token}` } })
      .then(async (r) => { if (r.ok) { const d = await r.json(); session.set(d.token, d.expiresAt); } })
      .catch(() => {}).finally(() => { refreshing = null; });
    await refreshing;
  }
}

export function trackActivity() {
  let last = 0;
  const mark = () => { const now = Date.now(); if (now - last > 15000) { last = now; sessionStorage.setItem(LAST, String(now)); } };
  ['click', 'keydown', 'mousemove', 'touchstart', 'scroll'].forEach((e) => window.addEventListener(e, mark, { passive: true }));
  setInterval(maybeRefresh, 60 * 1000);
}

export async function api(path, { method = 'GET', body, query } = {}) {
  await maybeRefresh();
  let url = BASE + path;
  if (query) {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    if ([...qs].length) url += `?${qs}`;
  }
  const headers = { Accept: 'application/json' };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (_) {
    throw new ApiError(0, { error: { message: 'Cannot reach the server. Check your connection and try again.' } });
  }
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
  if (res.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/password')) {
    toLogin('expired');
    throw new ApiError(401, data);
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** Downloads a protected file (PDF/CSV) with the bearer token. */
export async function download(path, filename, query) {
  await maybeRefresh();
  let url = BASE + path;
  if (query) url += `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''))}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${session.token}` } });
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch (_) { /* ignore */ }
    throw new ApiError(res.status, data);
  }
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/** Returns an object URL for a protected image (signatures). */
export async function imageUrl(path) {
  const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${session.token}` } });
  if (!res.ok) throw new ApiError(res.status, null);
  return URL.createObjectURL(await res.blob());
}

export async function logout() {
  try { await api('/auth/logout', { method: 'POST' }); } catch (_) { /* ignore */ }
  session.clear();
  location.href = '/login.html?reason=logout';
}
