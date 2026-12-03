import { api, ApiError } from './api.js';

// ---------- shared state ----------
const state = {
  profiles: [],
  profile: null,        // currently selected profile object (with settings)
  activities: [],       // all activities with embedded categories
  categories: [],
  tracker: { session: null, currentActivity: null, alerts: [] },
  tickHandle: null,
  refreshHandle: null,
};

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

function showError(id, err) {
  const n = $(id);
  n.textContent = err instanceof Error ? err.message : String(err);
  n.classList.remove('hidden');
}
function hideError(id) { $(id).classList.add('hidden'); }
function clearError(id) { hideError(id); $(id).textContent = ''; }

// ---------- formatting ----------
function fmtDuration(minutesFloat) {
  const totalSec = Math.max(0, Math.floor(minutesFloat * 60));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}
function minutesSince(iso) {
  return (Date.now() - new Date(iso).getTime()) / 60000;
}
function fmtDateTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '–' : d.toLocaleString();
}

// ---------- profile selection ----------
async function refreshProfiles() {
  state.profiles = await api.listProfiles();
  // Keep current selection if it still exists, else prefer is_selected, else first.
  const keep = state.profile?.profile_id;
  state.profile =
    state.profiles.find((p) => p.profile_id === keep) ??
    state.profiles.find((p) => p.is_selected) ??
    state.profiles[0] ??
    null;
  const chip = $('profile-chip');
  if (state.profile) {
    chip.textContent = state.profile.display_name ?? state.profile.game_username;
    chip.classList.remove('hidden');
  } else {
    chip.classList.add('hidden');
  }
}

async function ensureData() {
  const [activities, categories] = await Promise.all([api.listActivities(), api.listCategories()]);
  state.activities = activities;
  state.categories = categories;
}

// ---------- Activity Tracker ----------
function isAlertActive(alert) {
  if (!alert.snoozed_until) return true;
  return new Date(alert.snoozed_until).getTime() <= Date.now();
}

function alertActivityName(alert) {
  return alert.activity_logs?.activities?.name ?? 'an activity';
}

function renderAlerts() {
  const area = $('alerts-area');
  area.replaceChildren();
  const active = state.tracker.alerts.filter(isAlertActive);
  for (const alert of active) {
    const isSession = alert.alert_type === 'session_limit';
    const card = el('div', `alert${isSession ? ' session' : ''}`);
    const text = el('div', 'alert-text');
    if (isSession) {
      text.append(
        el('strong', null, 'Session limit reached — '),
        document.createTextNode(`you set a limit and it has passed (${fmtDateTime(alert.triggered_at)}).`),
      );
    } else {
      text.append(
        el('strong', null, `${alertActivityName(alert)} — `),
        document.createTextNode('you have been on this activity past your threshold.'),
      );
    }
    const snoozeBtn = el('button', 'small secondary', 'Snooze');
    snoozeBtn.addEventListener('click', async () => {
      snoozeBtn.disabled = true;
      try {
        await api.snoozeAlert(alert.alert_id);
        await refreshTracker();
      } catch (err) {
        showError('tracker-error', err);
        snoozeBtn.disabled = false;
      }
    });
    card.append(text, snoozeBtn);
    area.appendChild(card);
  }
}

function renderSessionActions() {
  const box = $('session-actions');
  box.replaceChildren();
  const { session } = state.tracker;
  if (!session) {
    const btn = el('button', null, 'Start session');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api.startSession(state.profile.profile_id);
        await refreshTracker();
      } catch (err) {
        showError('tracker-error', err);
        btn.disabled = false;
      }
    });
    box.appendChild(btn);
    return;
  }
  const btn = el('button', 'danger', 'End session');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await api.endSession(session.session_id);
      await refreshTracker();
    } catch (err) {
      showError('tracker-error', err);
      btn.disabled = false;
    }
  });
  box.appendChild(btn);
}

function renderActivityControls() {
  const select = $('activity-select');
  const switchBtn = $('activity-switch-btn');
  const { session, currentActivity } = state.tracker;

  select.replaceChildren();
  const placeholder = el('option', null, session ? 'Choose an activity…' : 'Start a session first');
  placeholder.value = '';
  select.appendChild(placeholder);

  // Group activities by category for readability.
  const byCat = new Map();
  for (const a of state.activities) {
    const catName = a.categories?.name ?? 'Other';
    if (!byCat.has(catName)) byCat.set(catName, []);
    byCat.get(catName).push(a);
  }
  for (const [catName, items] of byCat) {
    const group = el('optgroup');
    group.label = catName;
    for (const a of items) {
      const opt = el('option', null, a.name);
      opt.value = a.activity_id;
      group.appendChild(opt);
    }
    select.appendChild(group);
  }
  select.disabled = !session;
  switchBtn.disabled = !session || !select.value;
}

async function refreshTracker() {
  if (!state.profile) return;
  const [trackerState, alerts] = await Promise.all([
    api.getState(state.profile.profile_id),
    api.listAlerts(state.profile.profile_id),
  ]);
  state.tracker = {
    session: trackerState.session,
    currentActivity: trackerState.currentActivity,
    alerts,
  };
  // Keep the activity <select> in sync without wiping the user's choice.
  const prev = $('activity-select').value;
  renderActivityControls();
  if (prev && [...$('activity-select').options].some((o) => o.value === prev)) {
    $('activity-select').value = prev;
  }
  $('activity-switch-btn').disabled = !state.tracker.session || !$('activity-select').value;
  renderSessionActions();
  renderAlerts();
  updateTimers();
}

function updateTimers() {
  const { session, currentActivity } = state.tracker;
  const sessionTimer = $('session-timer');
  const activityTimer = $('activity-timer');
  const activityName = $('activity-name');
  const limitNote = $('session-limit-note');

  if (!session) {
    sessionTimer.textContent = '–';
    limitNote.classList.add('hidden');
  } else {
    const elapsed = session.ended_at ? session.total_minutes : minutesSince(session.started_at);
    sessionTimer.textContent = fmtDuration(elapsed);
    const limit = state.profile?.settings?.session_limit_minutes;
    if (limit) {
      const pct = Math.min(100, Math.round((elapsed / limit) * 100));
      limitNote.textContent = `Session limit: ${limit} min (${pct}% used)`;
      limitNote.classList.toggle('hidden', pct < 100);
      if (pct >= 100) limitNote.style.color = 'var(--danger)';
      else limitNote.style.color = '';
    } else {
      limitNote.classList.add('hidden');
    }
  }

  if (!currentActivity) {
    activityName.textContent = 'No activity';
    activityTimer.textContent = '–';
  } else {
    activityName.textContent = currentActivity.activities?.name ?? 'Unknown activity';
    const mins = currentActivity.ended_at
      ? currentActivity.elapsed_minutes
      : minutesSince(currentActivity.started_at);
    activityTimer.textContent = fmtDuration(mins);
    const threshold = state.profile?.settings?.activity_threshold_minutes ?? 180;
    activityTimer.title = `Alert threshold: ${threshold} min`;
  }
}

async function renderTracker() {
  clearError('tracker-error');
  $('tracker-no-profile').classList.toggle('hidden', !!state.profile);
  $('tracker-body').classList.toggle('hidden', !state.profile);
  if (!state.profile) return;
  try {
    await refreshTracker();
    // Evaluate thresholds now (main process also does this every 30s).
    api.evaluate(state.profile.profile_id).then(refreshTracker).catch(() => {});
  } catch (err) {
    showError('tracker-error', err);
  }
}

// ---------- Profiles ----------
async function renderProfiles() {
  clearError('profiles-error'); clearError('profile-form-error');
  try {
    await refreshProfiles();
  } catch (err) { showError('profiles-error', err); return; }

  const list = $('profile-list');
  list.replaceChildren();
  for (const p of state.profiles) {
    const card = el('div', 'card profile-card');
    const info = el('div');
    const nameRow = el('div');
    nameRow.append(
      el('strong', null, p.display_name ?? p.game_username),
      document.createTextNode(' '),
    );
    if (p.is_selected) nameRow.appendChild(el('span', 'badge selected', 'Selected'));
    const s = p.settings;
    const meta = el('div', 'meta',
      `Account: ${p.game_username}` +
      (s ? ` · Threshold ${s.activity_threshold_minutes ?? 180}m · ` +
           (s.session_limit_minutes ? `Session limit ${s.session_limit_minutes}m` : 'No session limit') : ''));
    info.append(nameRow, meta);

    const actions = el('div', 'row');
    actions.style.marginTop = '0';
    if (!p.is_selected) {
      const sel = el('button', 'small secondary', 'Select');
      sel.addEventListener('click', async () => {
        sel.disabled = true;
        try {
          await api.selectProfile(p.profile_id);
          await refreshProfiles();
          await renderProfiles();
        } catch (err) { showError('profiles-error', err); sel.disabled = false; }
      });
      actions.appendChild(sel);
    }
    card.append(info, actions);
    list.appendChild(card);
  }
  if (state.profiles.length === 0) {
    list.appendChild(el('p', 'empty', 'No profiles yet — create one above.'));
  }
}

// ---------- Suggestions ----------
async function renderSuggestions() {
  clearError('suggestions-error');
  const list = $('suggestions-list');
  list.replaceChildren();
  if (!state.profile) {
    list.appendChild(el('p', 'empty', 'Select a profile on the Profiles screen first.'));
    return;
  }
  try {
    const suggestions = await api.listSuggestions(state.profile.profile_id);
    if (suggestions.length === 0) {
      list.appendChild(el('p', 'empty', 'No suggestions yet.'));
      return;
    }
    for (const s of suggestions) {
      const a = s.activities;
      const row = el('div', 'suggestion');
      const main = el('div');
      const titleRow = el('div');
      titleRow.append(el('strong', null, a?.name ?? 'Unknown activity'));
      const cat = a?.categories;
      if (cat) {
        titleRow.append(document.createTextNode(' '));
        titleRow.appendChild(el('span', 'badge', cat.name));
        if (cat.is_one_time) titleRow.appendChild(el('span', 'badge one-time', 'one-time'));
      }
      main.append(titleRow, el('div', 'reason', s.reason));
      row.appendChild(main);

      if (cat?.is_one_time) {
        const btn = el('button', 'small secondary', 'Mark completed');
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.markCompleted(state.profile.profile_id, s.activity_id);
            await renderSuggestions();
          } catch (err) {
            showError('suggestions-error', err);
            btn.disabled = false;
          }
        });
        row.appendChild(btn);
      }
      list.appendChild(row);
    }
  } catch (err) { showError('suggestions-error', err); }
}

// ---------- Settings ----------
async function renderSettings() {
  clearError('settings-error'); $('settings-ok').classList.add('hidden'); $('settings-status').textContent = '';
  const s = state.profile?.settings;
  $('settings-no-profile').classList.toggle('hidden', !!state.profile);
  $('settings-card').classList.toggle('hidden', !state.profile);
  if (!state.profile) return;
  $('settings-profile-name').textContent = `Profile: ${state.profile.display_name ?? state.profile.game_username}`;
  $('set-session-limit').value = s?.session_limit_minutes ?? '';
  $('set-activity-threshold').value = s?.activity_threshold_minutes ?? 180;
  $('set-snooze').value = s?.snooze_minutes ?? 15;
  $('set-alert-method').value = s?.alert_method ?? 'banner';
}

function parseLimitInput(raw) {
  const t = raw.trim();
  if (t === '') return { ok: true, value: null };
  const n = Number(t);
  if (!Number.isInteger(n) || n <= 0) return { ok: false };
  return { ok: true, value: n };
}

async function saveSettings() {
  clearError('settings-error'); $('settings-ok').classList.add('hidden'); $('settings-status').textContent = '';
  const sessionLimit = parseLimitInput($('set-session-limit').value);
  const threshold = parseLimitInput($('set-activity-threshold').value);
  const snooze = parseLimitInput($('set-snooze').value);
  if (!sessionLimit.ok || !threshold.ok || !snooze.ok || threshold.value === null) {
    return showError('settings-error', 'Limits must be positive whole minutes. Threshold and snooze are required; session limit may be empty (no limit).');
  }
  const patch = {
    session_limit_minutes: sessionLimit.value,
    activity_threshold_minutes: threshold.value,
    snooze_minutes: snooze.value,
    alert_method: $('set-alert-method').value,
  };
  $('settings-save').disabled = true;
  $('settings-status').textContent = 'Saving…';
  try {
    await api.updateSettings(state.profile.profile_id, patch);
    await refreshProfiles();          // reload settings into state.profile
    await renderSettings();
    $('settings-ok').textContent = 'Settings saved.';
    $('settings-ok').classList.remove('hidden');
  } catch (err) {
    showError('settings-error', err);
  } finally {
    $('settings-save').disabled = false;
    $('settings-status').textContent = '';
  }
}

// ---------- router ----------
const VIEWS = {
  tracker: renderTracker,
  profiles: renderProfiles,
  suggestions: renderSuggestions,
  settings: renderSettings,
};

function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'tracker';
  const name = VIEWS[hash] ? hash : 'tracker';
  for (const [key, viewEl] of Object.entries({
    tracker: $('view-tracker'), profiles: $('view-profiles'),
    suggestions: $('view-suggestions'), settings: $('view-settings'),
  })) {
    viewEl.classList.toggle('hidden', key !== name);
  }
  for (const a of document.querySelectorAll('nav a[data-route]')) {
    a.classList.toggle('active', a.dataset.route === name);
  }
  VIEWS[name]();
}

// ---------- boot ----------
async function init() {
  // Profile form
  $('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError('profile-form-error');
    $('profile-form-status').textContent = 'Creating…';
    try {
      const rsn = $('pf-rsn').value;
      const name = $('pf-name').value.trim();
      await api.createProfile(rsn, name || undefined);
      $('pf-rsn').value = ''; $('pf-name').value = '';
      $('profile-form-status').textContent = 'Profile created.';
      await refreshProfiles();
      await renderProfiles();
    } catch (err) {
      showError('profile-form-error', err);
      $('profile-form-status').textContent = '';
    }
  });

  // Activity controls
  $('activity-select').addEventListener('change', () => {
    $('activity-switch-btn').disabled = !state.tracker.session || !$('activity-select').value;
  });
  $('activity-switch-btn').addEventListener('click', async () => {
    const activityId = $('activity-select').value;
    const { session, currentActivity } = state.tracker;
    if (!session || !activityId) return;
    $('activity-switch-btn').disabled = true;
    try {
      if (currentActivity) await api.endActivityLog(currentActivity.log_id);
      await api.startActivityLog(session.session_id, activityId);
      await refreshTracker();
      api.evaluate(state.profile.profile_id).then(refreshTracker).catch(() => {});
    } catch (err) {
      showError('tracker-error', err);
      $('activity-switch-btn').disabled = false;
    }
  });

  $('settings-save').addEventListener('click', saveSettings);

  // Load reference data + profiles once, then route.
  try {
    await ensureData();
    await refreshProfiles();
  } catch (err) {
    // Show a global-ish error on every view's error slot.
    for (const id of ['tracker-error', 'profiles-error', 'suggestions-error', 'settings-error']) {
      showError(id, err);
    }
  }

  window.addEventListener('hashchange', route);
  route();

  // Live timer tick (display only) + periodic data refresh on the tracker.
  state.tickHandle = setInterval(() => { if (state.tracker.session || state.tracker.currentActivity) updateTimers(); }, 1000);
  state.refreshHandle = setInterval(() => {
    const hash = location.hash || '#/tracker';
    if (hash.includes('tracker') && state.profile) {
      refreshTracker().catch((err) => showError('tracker-error', err));
    }
  }, 5000);
}

init();
