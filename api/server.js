// OSRS Suggestify — local backend API
// Node HTTP server (no framework) bound to localhost only. Connects to
// Supabase with the service-role key, which never leaves this process.
// The Electron renderer talks to this API over HTTP — never to Supabase.

import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { normalizeRsn } from '../src/shared/rsn.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// --- env -------------------------------------------------------------------
// Loads api/.env if present; real environment variables take precedence.
function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
loadEnvFile(path.join(__dirname, '.env'));

const PORT = Number(process.env.API_PORT || 8787);
const HOST = '127.0.0.1'; // localhost only — never expose on the network
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.');
  console.error('Copy api/.env.example to api/.env and fill in your project values.');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// --- helpers ----------------------------------------------------------------
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': CORS_ORIGIN,
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function send(res, status, body) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { ...JSON_HEADERS, ...CORS_HEADERS });
  res.end(payload);
}

function fail(res, status, code, message, details) {
  send(res, status, { error: { code, message, ...(details ? { details } : {}) } });
}

const badRequest = (res, msg, details) => fail(res, 400, 'VALIDATION', msg, details);
const notFound = (res, what = 'Resource') => fail(res, 404, 'NOT_FOUND', `${what} not found.`);

// --- rate limiting -----------------------------------------------------------
// Fixed-window per-IP limiter. In-memory: under Lambda each warm container keeps
// its own counters, so this is approximate abuse damping, not a hard quota.
// Tunables via env; '/api/health' is exempt so monitors stay cheap.
const RATE_READ_PER_MIN = Number(process.env.RATE_LIMIT_READ_PER_MIN ?? 120);
const RATE_WRITE_PER_MIN = Number(process.env.RATE_LIMIT_WRITE_PER_MIN ?? 30);
const rateBuckets = new Map(); // ip -> { count, reset }
const RATE_WINDOW_MS = 60_000;

function clientIp(req) {
  return (
    req.ip ??
    req.socket?.remoteAddress ??
    (typeof req.headers?.['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0].trim()
      : null) ??
    'unknown'
  );
}

// Returns seconds until retry when limited, else null.
function rateLimitCheck(req) {
  const ip = clientIp(req);
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const limit = isWrite ? RATE_WRITE_PER_MIN : RATE_READ_PER_MIN;
  const now = Date.now();
  let b = rateBuckets.get(ip);
  if (!b || now >= b.reset) {
    b = { count: 0, reset: now + RATE_WINDOW_MS };
    rateBuckets.set(ip, b);
  }
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) if (now >= v.reset) rateBuckets.delete(k);
  }
  b.count += 1;
  if (b.count > limit) return Math.max(1, Math.ceil((b.reset - now) / 1000));
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

function isPositiveInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

// Maps Supabase/Postgres errors to HTTP responses.
function dbFail(res, error, context = 'database operation') {
  if (error && error.code === '23505') {
    return fail(res, 409, 'CONFLICT', 'A record with these unique values already exists.', {
      constraint: error.details || error.message,
    });
  }
  if (error && error.code === '23503') {
    return fail(res, 400, 'BAD_REFERENCE', 'Referenced record does not exist.', {
      detail: error.details || error.message,
    });
  }
  if (error && error.code === '23514') {
    return fail(res, 400, 'CHECK_VIOLATION', 'Value violates a table constraint.', {
      detail: error.details || error.message,
    });
  }
  console.error(`[api] ${context} failed:`, error);
  return fail(res, 500, 'INTERNAL', `Failed to complete ${context}.`);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { status: 400 });
  }
}

// --- route handlers ---------------------------------------------------------

async function listProfiles() {
  const { data, error } = await supabase
    .from('profiles')
    .select('*, settings(*)')
    .is('deleted_at', null) // Level 3: soft-deleted profiles are hidden
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data ?? [];
}

async function listDeletedProfiles() {
  // Spec: only the 3 most recently deleted profiles can be restored.
  const { data, error } = await supabase
    .from('profiles')
    .select('profile_id, game_username, display_name, created_at, deleted_at')
    .not('deleted_at', 'is', null)
    .order('deleted_at', { ascending: false })
    .limit(3);
  if (error) throw error;
  return data ?? [];
}

async function getProfile(id) {
  const { data, error } = await supabase
    .from('profiles')
    .select('*, settings(*)')
    .eq('profile_id', id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// Level 3: suggestions exclude completed activities and anything the profile
// hid via "Not now" / "Never show again".
async function getVisibleSuggestions(profileId) {
  const [completed, hidden, stored, catalog, history] = await Promise.all([
    supabase.from('completed_activities')
      .select('activity_id').eq('profile_id', profileId),
    supabase.from('hidden_activities')
      .select('activity_id').eq('profile_id', profileId),
    supabase.from('suggestions')
      .select('*, activities(activity_id, name, wiki_url, description, categories(name, is_one_time))')
      .eq('profile_id', profileId)
      .order('suggested_at', { ascending: false }),
    supabase.from('activities')
      .select('activity_id, name, wiki_url, description, categories(name, is_one_time))'),
    supabase.from('activity_logs')
      .select('activity_id, ended_at, started_at, sessions!inner(profile_id)')
      .eq('sessions.profile_id', profileId)
      .order('started_at', { ascending: false })
      .limit(100),
  ]);

  for (const [label, result] of [
    ['completed', completed],
    ['hidden', hidden],
    ['stored suggestions', stored],
    ['activity catalog', catalog],
    ['activity history', history],
  ]) {
    if (result.error) throw new Error(`Unable to load ${label}: ${result.error.message}`);
  }

  const excluded = new Set([
    ...completed.data.map((r) => r.activity_id),
    ...hidden.data.map((r) => r.activity_id),
  ]);

  const recent = new Map();
  for (const log of history.data) {
    if (!recent.has(log.activity_id)) {
      recent.set(log.activity_id, log.started_at);
    }
  }

  const results = [];
  const included = new Set();

  for (const suggestion of stored.data) {
    if (excluded.has(suggestion.activity_id)) continue;
    if (included.has(suggestion.activity_id)) continue;
    results.push(suggestion);
    included.add(suggestion.activity_id);
    if (results.length >= 5) return results;
  }

  const candidates = catalog.data
    .filter((activity) => !excluded.has(activity.activity_id))
    .filter((activity) => !included.has(activity.activity_id))
    .sort((a, b) => {
      const aRecent = recent.get(a.activity_id);
      const bRecent = recent.get(b.activity_id);
      if (!aRecent && bRecent) return -1;
      if (aRecent && !bRecent) return 1;
      if (aRecent && bRecent) {
        const difference = new Date(aRecent) - new Date(bRecent);
        if (difference !== 0) return difference;
      }
      return a.name.localeCompare(b.name);
    });

  for (const activity of candidates) {
    let reason;

    if (recent.has(activity.activity_id)) {
      reason = 'You have played this activity before. Consider revisiting it for variety.';
    } else if (activity.categories?.is_one_time) {
      reason = 'This quest is available in the activity catalog and is not marked completed in this app.';
    } else {
      reason = 'You have not logged this activity recently. Consider trying it for variety.';
    }

    results.push({
      suggestion_id: null,
      profile_id: profileId,
      activity_id: activity.activity_id,
      alert_id: null,
      reason,
      suggested_at: new Date().toISOString(),
      activities: activity,
    });

    if (results.length >= 5) break;
  }

  return results;
}

const routes = [
  // ---- reads ---------------------------------------------------------------
  {
    method: 'GET', pattern: /^\/api\/health$/,
    handler: async () => ({ ok: true, service: 'osrs-suggestify-api', time: new Date().toISOString() }),
  },
  {
    method: 'GET', pattern: /^\/api\/profiles$/,
    handler: async () => listProfiles(),
  },
  {
    method: 'GET', pattern: /^\/api\/profiles\/deleted$/,
    handler: async () => listDeletedProfiles(),
  },
  {
    method: 'GET', pattern: /^\/api\/profiles\/([0-9a-f-]{36})$/i,
    handler: async (_req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      return profile;
    },
  },
  {
    method: 'GET', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/state$/i,
    handler: async (_req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      const { data: session, error: sErr } = await supabase
        .from('sessions')
        .select('*')
        .eq('profile_id', m[1])
        .is('ended_at', null)
        .maybeSingle();
      if (sErr) throw sErr;
      let currentActivity = null;
      if (session) {
        const { data: log, error: lErr } = await supabase
          .from('activity_logs')
          .select('*, activities(activity_id, name, wiki_url, description, categories(name, is_one_time))')
          .eq('session_id', session.session_id)
          .is('ended_at', null)
          .maybeSingle();
        if (lErr) throw lErr;
        currentActivity = log ?? null;
      }
      return { profile_id: m[1], session: session ?? null, currentActivity };
    },
  },
  {
    method: 'GET', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/alerts$/i,
    handler: async (_req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      const { data, error } = await supabase
        .from('alerts')
        .select('*, sessions!inner(profile_id), activity_logs(log_id, started_at, ended_at, activities(name))')
        .eq('sessions.profile_id', m[1])
        .order('triggered_at', { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  },
  {
    method: 'GET', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/suggestions$/i,
    handler: async (_req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      return getVisibleSuggestions(m[1]);
    },
  },
  {
    method: 'GET', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/hidden-activities$/i,
    handler: async (_req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      const { data, error } = await supabase
        .from('hidden_activities')
        .select('*, activities(name, categories(name, is_one_time))')
        .eq('profile_id', m[1])
        .order('hidden_at', { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  },
  {
    method: 'GET', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/history$/i,
    handler: async (_req, res, m) => {
      // Level 3 History page: cleared alerts, past activity logs, past sessions.
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      const [alerts, logs, sessions] = await Promise.all([
        supabase
          .from('alerts')
          .select('*, sessions!inner(profile_id), activity_logs(log_id, activities(name))')
          .eq('sessions.profile_id', m[1])
          .eq('status', 'cleared')
          .order('cleared_at', { ascending: false })
          .limit(50),
        supabase
          .from('activity_logs')
          .select('*, activities(name, wiki_url, categories(name, is_one_time)), sessions!inner(profile_id, started_at, ended_at)')
          .eq('sessions.profile_id', m[1])
          .not('ended_at', 'is', null)
          .order('ended_at', { ascending: false })
          .limit(50),
        supabase
          .from('sessions')
          .select('*')
          .eq('profile_id', m[1])
          .not('ended_at', 'is', null)
          .order('ended_at', { ascending: false })
          .limit(50),
      ]);
      for (const [label, r] of [['alerts', alerts], ['activity logs', logs], ['sessions', sessions]]) {
        if (r.error) return dbFail(res, r.error, `load history ${label}`);
      }
      return {
        alerts: alerts.data ?? [],
        activityLogs: logs.data ?? [],
        sessions: sessions.data ?? [],
      };
    },
  },
  {
    method: 'POST', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/evaluate$/i,
    handler: async (_req, res, m) => {
      // Evaluates the profile's open session/activity against its settings
      // and creates alert rows when thresholds are crossed (US-5, US-8).
      // Called periodically by the app; idempotent — at most one alert per
      // (session, log, type) so it fires once per over-limit episode.
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      const settings = profile.settings ?? {};

      const { data: session, error: sErr } = await supabase
        .from('sessions')
        .select('*')
        .eq('profile_id', m[1])
        .is('ended_at', null)
        .maybeSingle();
      if (sErr) return dbFail(res, sErr, 'load session');
      if (!session) return { alertsCreated: [] };

      const now = Date.now();
      const sessionMinutes = (now - new Date(session.started_at).getTime()) / 60000;
      const created = [];

      const existingFor = async (filters) => {
        let q = supabase
          .from('alerts')
          .select('alert_id')
          .eq('session_id', session.session_id);
        for (const [k, v] of Object.entries(filters)) q = q.eq(k, v);
        const { data } = await q.limit(1);
        return (data ?? []).length > 0;
      };

      // US-8: session play-time limit.
      const sessionLimit = settings.session_limit_minutes;
      if (sessionLimit && sessionMinutes >= sessionLimit) {
        if (!(await existingFor({ alert_type: 'session_limit' }))) {
          const { data, error } = await supabase
            .from('alerts')
            .insert({ session_id: session.session_id, alert_type: 'session_limit' })
            .select('*')
            .single();
          if (error) return dbFail(res, error, 'create session alert');
          created.push(data);
        }
      }

      // US-5: per-activity threshold (default 180 minutes).
      const { data: log, error: lErr } = await supabase
        .from('activity_logs')
        .select('log_id, started_at')
        .eq('session_id', session.session_id)
        .is('ended_at', null)
        .maybeSingle();
      if (lErr) return dbFail(res, lErr, 'load activity log');

      const threshold = settings.activity_threshold_minutes ?? 180;
      if (log) {
        const logMinutes = (now - new Date(log.started_at).getTime()) / 60000;
        if (logMinutes >= threshold) {
          const dup = await supabase
            .from('alerts')
            .select('alert_id')
            .eq('session_id', session.session_id)
            .eq('log_id', log.log_id)
            .eq('alert_type', 'activity_threshold')
            .limit(1);
          if (!(dup.data ?? []).length) {
            const { data, error } = await supabase
              .from('alerts')
              .insert({
                session_id: session.session_id,
                log_id: log.log_id,
                alert_type: 'activity_threshold',
              })
              .select('*')
              .single();
            if (error) return dbFail(res, error, 'create activity alert');
            created.push(data);
          }
        }
      }

      return { alertsCreated: created };
    },
  },
  {
    method: 'GET', pattern: /^\/api\/categories$/,
    handler: async () => {
      const { data, error } = await supabase
        .from('categories')
        .select('*')
        .order('category_id', { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
  },
  {
    method: 'GET', pattern: /^\/api\/activities$/,
    handler: async (req, res, _m, url) => {
      const categoryId = url.searchParams.get('category_id');
      let q = supabase
        .from('activities')
        .select('*, categories(name, group_label, is_one_time)')
        .order('name', { ascending: true });
      if (categoryId !== null) {
        const n = Number(categoryId);
        if (!Number.isInteger(n)) return badRequest(res, 'category_id must be an integer.');
        q = q.eq('category_id', n);
      }
      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },
  },

  // ---- writes --------------------------------------------------------------
  {
    method: 'POST', pattern: /^\/api\/profiles$/,
    status: 201,
    handler: async (req, res) => {
      const body = await readBody(req);
      const rsn = normalizeRsn(body.game_username ?? body.rsn);
      if (!rsn) {
        return badRequest(res, 'game_username must be a valid OSRS display name (1-12 letters, numbers, spaces, _ or -).');
      }
      const displayName = typeof body.display_name === 'string' && body.display_name.trim()
        ? body.display_name.trim()
        : rsn;

      const { data: existing } = await supabase
        .from('profiles')
        .select('profile_id')
        .eq('game_username', rsn)
        .is('deleted_at', null) // Level 3: a deleted profile frees its username
        .maybeSingle();
      if (existing) {
        return fail(res, 409, 'CONFLICT', `A profile for "${rsn}" already exists.`);
      }

      const { data: profile, error } = await supabase
        .from('profiles')
        .insert({ game_username: rsn, display_name: displayName, is_selected: false })
        .select('*, settings(*)')
        .single();
      if (error) return dbFail(res, error, 'create profile');

      const { error: sErr } = await supabase
        .from('settings')
        .insert({ profile_id: profile.profile_id }); // DB defaults: threshold 180, snooze 15
      if (sErr) return dbFail(res, sErr, 'create profile settings');

      const created = await getProfile(profile.profile_id);
      return send(res, 201, created);
    },
  },
  {
    method: 'POST', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/select$/i,
    handler: async (req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      // Single-user app: at most one selected profile. Not transactional via
      // PostgREST, but a failure mid-way is recoverable by re-selecting.
      const { error: clearErr } = await supabase
        .from('profiles')
        .update({ is_selected: false })
        .eq('is_selected', true);
      if (clearErr) return dbFail(res, clearErr, 'clear profile selection');
      const { error } = await supabase
        .from('profiles')
        .update({ is_selected: true })
        .eq('profile_id', m[1]);
      if (error) return dbFail(res, error, 'select profile');
      return { profile_id: m[1], is_selected: true };
    },
  },
  {
    // Level 3 US-3: soft-delete a profile after confirmation (confirmation is
    // a UI concern). Keeps the row so it can be restored; only the 3 most
    // recently deleted profiles are kept — older ones are removed permanently.
    method: 'DELETE', pattern: /^\/api\/profiles\/([0-9a-f-]{36})$/i,
    handler: async (_req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      if (profile.deleted_at) return fail(res, 409, 'CONFLICT', 'Profile is already deleted.');

      const { error } = await supabase
        .from('profiles')
        .update({ deleted_at: new Date().toISOString(), is_selected: false })
        .eq('profile_id', m[1]);
      if (error) return dbFail(res, error, 'delete profile');

      // Prune: keep only the 3 most recently deleted profiles.
      const { data: deleted } = await supabase
        .from('profiles')
        .select('profile_id')
        .not('deleted_at', 'is', null)
        .order('deleted_at', { ascending: false });
      const pruneIds = (deleted ?? []).slice(3).map((r) => r.profile_id);
      if (pruneIds.length) {
        // Hard delete cascades to sessions, logs, alerts, settings, etc.
        await supabase.from('profiles').delete().in('profile_id', pruneIds);
      }
      return { profile_id: m[1], deleted: true, pruned: pruneIds.length };
    },
  },
  {
    // Level 3 US-4: restore a recently deleted profile.
    method: 'POST', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/restore$/i,
    handler: async (_req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      if (!profile.deleted_at) return fail(res, 409, 'CONFLICT', 'Profile is not deleted.');

      const { error } = await supabase
        .from('profiles')
        .update({ deleted_at: null })
        .eq('profile_id', m[1]);
      if (error) return dbFail(res, error, 'restore profile');
      return { profile_id: m[1], restored: true };
    },
  },
  {
    // Level 3 US-15: hide a suggestion — 'not_now' (until next session) or
    // 'never' (permanent for this profile).
    method: 'POST', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/hidden-activities$/i,
    status: 201,
    handler: async (req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      const body = await readBody(req);
      const { activity_id: activityId, hide_type: hideType } = body;
      if (!isUuid(activityId)) return badRequest(res, 'activity_id must be a UUID.');
      if (hideType !== 'not_now' && hideType !== 'never') {
        return badRequest(res, "hide_type must be 'not_now' or 'never'.");
      }
      const { data, error } = await supabase
        .from('hidden_activities')
        .upsert(
          { profile_id: m[1], activity_id: activityId, hide_type: hideType, hidden_at: new Date().toISOString() },
          { onConflict: 'profile_id,activity_id' }
        )
        .select('*')
        .single();
      if (error) return dbFail(res, error, 'hide activity');
      return send(res, 201, data);
    },
  },
  {
    method: 'PUT', pattern: /^\/api\/profiles\/([0-9a-f-]{36})\/settings$/i,
    handler: async (req, res, m) => {
      const profile = await getProfile(m[1]);
      if (!profile) return notFound(res, 'Profile');
      const body = await readBody(req);

      const patch = {};
      const allowed = ['session_limit_minutes', 'activity_threshold_minutes', 'snooze_minutes', 'alert_method', 'sound_enabled'];
      for (const key of allowed) {
        if (body[key] === undefined) continue;
        const v = body[key];
        if (key === 'sound_enabled') {
          if (typeof v !== 'boolean') {
            return badRequest(res, 'sound_enabled must be a boolean.');
          }
          patch.sound_enabled = v;
        } else if (key === 'alert_method') {
          if (v !== 'popup') {
            return badRequest(res, "alert_method must be 'popup' (Level 3 spec).");
          }
          patch.alert_method = v;
        } else if (key === 'session_limit_minutes') {
          if (v !== null && !isPositiveInt(v)) {
            return badRequest(res, 'session_limit_minutes must be a positive integer or null.');
          }
          patch.session_limit_minutes = v;
        } else {
          if (!isPositiveInt(v)) {
            return badRequest(res, `${key} must be a positive integer.`);
          }
          patch[key] = v;
        }
      }
      if (Object.keys(patch).length === 0) {
        return badRequest(res, 'No valid settings fields provided.');
      }

      const { data: existing } = await supabase
        .from('settings')
        .select('*')
        .eq('profile_id', m[1])
        .maybeSingle();

      let result;
      if (existing) {
        const { data, error } = await supabase
          .from('settings')
          .update(patch)
          .eq('profile_id', m[1])
          .select('*')
          .single();
        if (error) return dbFail(res, error, 'update settings');
        result = data;
      } else {
        const { data, error } = await supabase
          .from('settings')
          .insert({ profile_id: m[1], ...patch })
          .select('*')
          .single();
        if (error) return dbFail(res, error, 'create settings');
        result = data;
      }
      return result;
    },
  },
  {
    method: 'POST', pattern: /^\/api\/sessions\/start$/,
    status: 201,
    handler: async (req, res) => {
      const body = await readBody(req);
      const profileId = body.profile_id;
      if (!isUuid(profileId)) return badRequest(res, 'profile_id must be a UUID.');
      const profile = await getProfile(profileId);
      if (!profile) return notFound(res, 'Profile');

      const { data: open } = await supabase
        .from('sessions')
        .select('session_id')
        .eq('profile_id', profileId)
        .is('ended_at', null)
        .maybeSingle();
      if (open) {
        return fail(res, 409, 'CONFLICT', 'Profile already has an open session.', { session_id: open.session_id });
      }

      const { data, error } = await supabase
        .from('sessions')
        .insert({ profile_id: profileId, started_at: new Date().toISOString() })
        .select('*')
        .single();
      if (error) return dbFail(res, error, 'start session');

      // Level 3: "Not now" hides an activity only until the player's NEXT
      // session — starting a session lifts those temporary hides.
      await supabase
        .from('hidden_activities')
        .delete()
        .eq('profile_id', profileId)
        .eq('hide_type', 'not_now');

      return send(res, 201, data);
    },
  },
  {
    method: 'POST', pattern: /^\/api\/sessions\/([0-9a-f-]{36})\/end$/i,
    handler: async (req, res, m) => {
      const { data: session, error: sErr } = await supabase
        .from('sessions')
        .select('*')
        .eq('session_id', m[1])
        .maybeSingle();
      if (sErr) return dbFail(res, sErr, 'load session');
      if (!session) return notFound(res, 'Session');
      if (session.ended_at) {
        return fail(res, 409, 'CONFLICT', 'Session has already ended.');
      }

    const endedAt = new Date();

    // Close any active activity log before ending the session.
    const { data: openLog, error: logErr } = await supabase
      .from('activity_logs')
      .select('log_id, started_at')
      .eq('session_id', m[1])
      .is('ended_at', null)
      .maybeSingle();

    if (logErr) return dbFail(res, logErr, 'load active activity log');

    if (openLog) {
      const elapsed = Math.max(
        0,
        Math.round((endedAt.getTime() - new Date(openLog.started_at).getTime()) / 60000)
      );

      const { error: closeErr } = await supabase
        .from('activity_logs')
        .update({
          ended_at: endedAt.toISOString(),
          elapsed_minutes: elapsed,
        })
        .eq('log_id', openLog.log_id);

      if (closeErr) return dbFail(res, closeErr, 'end active activity log');
    }

    const totalMinutes = Math.max(
      0,
      Math.round((endedAt.getTime() - new Date(session.started_at).getTime()) / 60000)
    );

      const { data, error } = await supabase
        .from('sessions')
        .update({ ended_at: endedAt.toISOString(), total_minutes: totalMinutes })
        .eq('session_id', m[1])
        .select('*')
        .single();
      if (error) return dbFail(res, error, 'end session');

      // Level 3: ending the session clears its active alerts (they move to
      // History). [Spec rule marked "Assumed" — pending client confirmation.]
      await supabase
        .from('alerts')
        .update({ status: 'cleared', cleared_at: endedAt.toISOString() })
        .eq('session_id', m[1])
        .eq('status', 'active');

      return data;
    },
  },
  {
    method: 'POST', pattern: /^\/api\/activity-logs\/start$/,
    status: 201,
    handler: async (req, res) => {
      const body = await readBody(req);
      const { session_id: sessionId, activity_id: activityId } = body;
      if (!isUuid(sessionId)) return badRequest(res, 'session_id must be a UUID.');
      if (!isUuid(activityId)) return badRequest(res, 'activity_id must be a UUID.');

      const { data: session, error: sErr } = await supabase
        .from('sessions')
        .select('*')
        .eq('session_id', sessionId)
        .maybeSingle();
      if (sErr) return dbFail(res, sErr, 'load session');
      if (!session) return notFound(res, 'Session');
      if (session.ended_at) return fail(res, 409, 'CONFLICT', 'Cannot log activity on an ended session.');

      const { data: activity, error: aErr } = await supabase
        .from('activities')
        .select('activity_id')
        .eq('activity_id', activityId)
        .maybeSingle();
      if (aErr) return dbFail(res, aErr, 'load activity');
      if (!activity) return notFound(res, 'Activity');

      const { data: openLog } = await supabase
        .from('activity_logs')
        .select('log_id')
        .eq('session_id', sessionId)
        .is('ended_at', null)
        .maybeSingle();
      if (openLog) {
        return fail(res, 409, 'CONFLICT', 'Session already has an open activity log.', { log_id: openLog.log_id });
      }

      const { data, error } = await supabase
        .from('activity_logs')
        .insert({ session_id: sessionId, activity_id: activityId, started_at: new Date().toISOString() })
        .select('*, activities(name, wiki_url, categories(name, is_one_time))')
        .single();
      if (error) return dbFail(res, error, 'start activity log');
      return send(res, 201, data);
    },
  },
  {
    method: 'POST', pattern: /^\/api\/activity-logs\/([0-9a-f-]{36})\/end$/i,
    handler: async (req, res, m) => {
      const { data: log, error: lErr } = await supabase
        .from('activity_logs')
        .select('*')
        .eq('log_id', m[1])
        .maybeSingle();
      if (lErr) return dbFail(res, lErr, 'load activity log');
      if (!log) return notFound(res, 'Activity log');
      if (log.ended_at) return fail(res, 409, 'CONFLICT', 'Activity log has already ended.');

      const endedAt = new Date();
      const elapsed = Math.max(
        0,
        Math.round((endedAt.getTime() - new Date(log.started_at).getTime()) / 60000)
      );
      const { data, error } = await supabase
        .from('activity_logs')
        .update({ ended_at: endedAt.toISOString(), elapsed_minutes: elapsed })
        .eq('log_id', m[1])
        .select('*, activities(name), sessions(session_id, profile_id, total_minutes)')
        .single();
      if (error) return dbFail(res, error, 'end activity log');

      // Keep the parent session's running total up to date.
      if (data.sessions) {
        const newTotal = (data.sessions.total_minutes ?? 0) + elapsed;
        await supabase
          .from('sessions')
          .update({ total_minutes: newTotal })
          .eq('session_id', data.session_id);
      }

      // Level 3: switching activity ends the current one — the session's
      // active alerts are cleared (moved to History).
      await supabase
        .from('alerts')
        .update({ status: 'cleared', cleared_at: endedAt.toISOString() })
        .eq('session_id', data.session_id)
        .eq('status', 'active');

      return data;
    },
  },
  {
    method: 'POST', pattern: /^\/api\/alerts\/([0-9a-f-]{36})\/snooze$/i,
    handler: async (req, res, m) => {
      const { data: alert, error: aErr } = await supabase
        .from('alerts')
        .select('*, sessions(profile_id)')
        .eq('alert_id', m[1])
        .maybeSingle();
      if (aErr) return dbFail(res, aErr, 'load alert');
      if (!alert) return notFound(res, 'Alert');

      // Optional body override; otherwise use the profile's snooze_minutes
      // preference (spec: snooze length is a saved per-profile setting).
      let minutes;
      try {
        const body = await readBody(req);
        if (body.minutes !== undefined) {
          if (!isPositiveInt(body.minutes)) {
            return badRequest(res, 'minutes must be a positive integer.');
          }
          minutes = body.minutes;
        }
      } catch (e) {
        if (e.status) return fail(res, e.status, 'VALIDATION', e.message);
        throw e;
      }
      if (minutes === undefined) {
        const profileId = alert.sessions?.profile_id;
        const { data: settings } = profileId
          ? await supabase.from('settings').select('snooze_minutes').eq('profile_id', profileId).maybeSingle()
          : { data: null };
        minutes = settings?.snooze_minutes ?? 15;
      }

      // Snooze is unlimited per the Level 2 spec — snooze_count keeps counting.
      const snoozedUntil = new Date(Date.now() + minutes * 60000).toISOString();
      const { data, error } = await supabase
        .from('alerts')
        .update({
          snooze_count: (alert.snooze_count ?? 0) + 1,
          snoozed_until: snoozedUntil,
        })
        .eq('alert_id', m[1])
        .select('*')
        .single();
      if (error) return dbFail(res, error, 'snooze alert');

      // Level 3 US-11: snoozing shows a suggestion for the next activity.
      const profileId = alert.sessions?.profile_id;
      const suggestions = profileId ? await getVisibleSuggestions(profileId) : [];
      return { alert: data, suggestion: suggestions[0] ?? null };
    },
  },
  {
    method: 'POST', pattern: /^\/api\/completed-activities$/,
    status: 201,
    handler: async (req, res) => {
      const body = await readBody(req);
      const { profile_id: profileId, activity_id: activityId } = body;
      if (!isUuid(profileId)) return badRequest(res, 'profile_id must be a UUID.');
      if (!isUuid(activityId)) return badRequest(res, 'activity_id must be a UUID.');

      const profile = await getProfile(profileId);
      if (!profile) return notFound(res, 'Profile');
      const { data: activity } = await supabase
        .from('activities')
        .select('activity_id, categories(is_one_time)')
        .eq('activity_id', activityId)
        .maybeSingle();
      if (!activity) return notFound(res, 'Activity');
      if (!activity.categories?.is_one_time) {
        return badRequest(res, 'Only one-time activities (e.g. quests) can be marked completed.');
      }

      const { data, error } = await supabase
        .from('completed_activities')
        .insert({ profile_id: profileId, activity_id: activityId })
        .select('*')
        .single();
      if (error) return dbFail(res, error, 'record completed activity');
      return send(res, 201, data);
    },
  },
];

// --- request dispatch --------------------------------------------------------
// Shared by the local node:http server and the AWS Lambda handler. Route
// handlers write through a minimal res shim so the same code path serves both.

function createResCapture() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    writableEnded: false,
    writeHead(status, headers) {
      this.statusCode = status;
      if (headers) Object.assign(this.headers, headers);
      return this;
    },
    end(payload) {
      this.writableEnded = true;
      this.body = payload;
      return this;
    },
  };
}

// req: anything async-iterable of body chunks with .method and .url
// (node IncomingMessage, or a Lambda event shim). Returns the captured response.
export async function dispatchRequest(req) {
  const url = new URL(req.url, 'http://api.local');
  const res = createResCapture();

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return res;
  }

  if (url.pathname !== '/api/health') {
    const retryAfter = rateLimitCheck(req);
    if (retryAfter !== null) {
      res.writeHead(429, {
        ...JSON_HEADERS,
        ...CORS_HEADERS,
        'Retry-After': String(retryAfter),
      });
      res.end(JSON.stringify({
        error: { code: 'RATE_LIMITED', message: `Too many requests — retry in ${retryAfter}s.` },
      }));
      return res;
    }
  }

  try {
    for (const route of routes) {
      if (route.method !== req.method) continue;
      const m = url.pathname.match(route.pattern);
      if (!m) continue;
      const result = await route.handler(req, res, m, url);
      // Handlers either send() themselves or return a body to serialize.
      if (!res.writableEnded && result !== undefined) {
        send(res, route.status ?? 200, result);
      }
      return res;
    }
    fail(res, 404, 'NOT_FOUND', `No route for ${req.method} ${url.pathname}`);
  } catch (err) {
    if (err && err.status === 413) return fail(res, 413, 'PAYLOAD_TOO_LARGE', 'Request body too large.');
    if (err && err.status === 400) return badRequest(res, err.message);
    console.error('[api] unhandled error:', err);
    fail(res, 500, 'INTERNAL', 'Internal server error.');
  }
  return res;
}

// --- local server ------------------------------------------------------------
// Skipped under AWS Lambda (AWS_LAMBDA_FUNCTION_NAME is set there); the
// api/lambda.mjs handler uses dispatchRequest directly.
if (!process.env.AWS_LAMBDA_FUNCTION_NAME) {
  const server = http.createServer(async (req, res) => {
    try {
      const out = await dispatchRequest(req);
      res.writeHead(out.statusCode, out.headers);
      res.end(out.body);
    } catch (err) {
      console.error('[api] unhandled error:', err);
      res.writeHead(500, { ...JSON_HEADERS, ...CORS_HEADERS });
      res.end(JSON.stringify({ error: { code: 'INTERNAL', message: 'Internal server error.' } }));
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(`OSRS Suggestify API listening on http://${HOST}:${PORT}`);
  });
}
