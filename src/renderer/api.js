// Thin fetch wrapper for the local backend API.
// The renderer talks ONLY to this API — never to Supabase directly.
const API_BASE = 'http://127.0.0.1:8787';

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
    throw new ApiError(0, 'UNREACHABLE', 'Cannot reach the local API. Is it running? (npm run api)');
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

  // Convenience endpoints used by the views.
  health: () => api.get('/api/health'),
  listProfiles: () => api.get('/api/profiles'),
  getProfile: (id) => api.get(`/api/profiles/${id}`),
  createProfile: (game_username, display_name) => api.post('/api/profiles', { game_username, display_name }),
  selectProfile: (id) => api.post(`/api/profiles/${id}/select`),
  updateSettings: (id, patch) => api.put(`/api/profiles/${id}/settings`, patch),
  getState: (id) => api.get(`/api/profiles/${id}/state`),
  evaluate: (id) => api.post(`/api/profiles/${id}/evaluate`),
  listAlerts: (id) => api.get(`/api/profiles/${id}/alerts`),
  snoozeAlert: (id, minutes) => api.post(`/api/alerts/${id}/snooze`, minutes ? { minutes } : {}),
  listSuggestions: (id) => api.get(`/api/profiles/${id}/suggestions`),
  markCompleted: (profileId, activityId) => api.post('/api/completed-activities', { profile_id: profileId, activity_id: activityId }),
  listCategories: () => api.get('/api/categories'),
  listActivities: (categoryId) => api.get(`/api/activities${categoryId ? `?category_id=${categoryId}` : ''}`),
  startSession: (profileId) => api.post('/api/sessions/start', { profile_id: profileId }),
  endSession: (sessionId) => api.post(`/api/sessions/${sessionId}/end`),
  startActivityLog: (sessionId, activityId) => api.post('/api/activity-logs/start', { session_id: sessionId, activity_id: activityId }),
  endActivityLog: (logId) => api.post(`/api/activity-logs/${logId}/end`),
};
