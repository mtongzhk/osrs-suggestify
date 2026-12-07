// Thin fetch wrapper for the backend API.
// The renderer talks ONLY to this API — never to Supabase directly.
//
// Base URL resolution order:
//   1. ?api=<url> query param (persisted to localStorage)
//   2. localStorage 'osrs-api-base'
//   3. default: http://127.0.0.1:8787 for file:// (Electron) and localhost;
//      same-origin '/api' is NOT assumed — set the override for deployed web.

function resolveApiBase() {
  try {
    const q = new URLSearchParams(location.search).get('api');

    if (q) {
      localStorage.setItem('osrs-api-base', q);
      return q.replace(/\/+$/, '');
    }

    const stored = localStorage.getItem('osrs-api-base');

    if (stored) return stored.replace(/\/+$/, '');
  } catch {
    /* storage unavailable */
  }

  // Local development
  if (
    location.protocol === 'file:' ||
    location.hostname === 'localhost' ||
    location.hostname === '127.0.0.1'
  ) {
    return 'http://127.0.0.1:8787';
  }

  // Production: AWS Lambda
  return 'https://m6kap2epk7endei3vkat33xi4q0aotdi.lambda-url.us-east-2.on.aws';
}

const API_BASE = resolveApiBase();

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request(method, path, body) {
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'UNREACHABLE', 'Cannot reach the API. Check that it is running or that the API base URL is correct.');
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  if (!res.ok) {
    const err = data?.error ?? {};
    throw new ApiError(res.status, err.code ?? 'HTTP_ERROR', err.message ?? `Request failed (HTTP ${res.status}).`, err.details);
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body ?? {}),
  put: (path, body) => request('PUT', path, body),
  del: (path) => request('DELETE', path),

  // Convenience endpoints used by the views.
  health: () => api.get('/api/health'),
  listProfiles: () => api.get('/api/profiles'),
  listDeletedProfiles: () => api.get('/api/profiles/deleted'),
  getProfile: (id) => api.get(`/api/profiles/${id}`),
  createProfile: (game_username, display_name) => api.post('/api/profiles', { game_username, display_name }),
  selectProfile: (id) => api.post(`/api/profiles/${id}/select`),
  deleteProfile: (id) => api.del(`/api/profiles/${id}`),
  restoreProfile: (id) => api.post(`/api/profiles/${id}/restore`),
  updateSettings: (id, patch) => api.put(`/api/profiles/${id}/settings`, patch),
  getState: (id) => api.get(`/api/profiles/${id}/state`),
  evaluate: (id) => api.post(`/api/profiles/${id}/evaluate`),
  listAlerts: (id) => api.get(`/api/profiles/${id}/alerts`),
  snoozeAlert: (id, minutes) => api.post(`/api/alerts/${id}/snooze`, minutes ? { minutes } : {}),
  listSuggestions: (id) => api.get(`/api/profiles/${id}/suggestions`),
  listHiddenActivities: (id) => api.get(`/api/profiles/${id}/hidden-activities`),
  hideActivity: (profileId, activityId, hideType) =>
    api.post(`/api/profiles/${profileId}/hidden-activities`, { activity_id: activityId, hide_type: hideType }),
  getHistory: (id) => api.get(`/api/profiles/${id}/history`),
  markCompleted: (profileId, activityId) => api.post('/api/completed-activities', { profile_id: profileId, activity_id: activityId }),
  listCategories: () => api.get('/api/categories'),
  listActivities: (categoryId) => api.get(`/api/activities${categoryId ? `?category_id=${categoryId}` : ''}`),
  startSession: (profileId) => api.post('/api/sessions/start', { profile_id: profileId }),
  endSession: (sessionId) => api.post(`/api/sessions/${sessionId}/end`),
  startActivityLog: (sessionId, activityId) => api.post('/api/activity-logs/start', { session_id: sessionId, activity_id: activityId }),
  endActivityLog: (logId) => api.post(`/api/activity-logs/${logId}/end`),
};
