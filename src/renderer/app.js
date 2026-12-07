import { api, ApiError } from './api.js';

// ---------- shared state ----------
const state = {
  profiles: [],
  deletedProfiles: [],
  profile: null,
  activities: [],
  categories: [],
  tracker: { session: null, currentActivity: null, alerts: [] },
  history: null,
  historyTab: 'alerts',
  popupAlertId: null,      // alert_id currently shown in the pop-up
  popupSuggestion: null,   // suggestion offered by the pop-up (after snooze)
  snoozedPopupIds: new Set(), // alerts snoozed/dismissed this session — don't re-pop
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
function minutesToHM(total) {
  total = Math.max(0, Math.round(total));
  return { h: Math.floor(total / 60), m: total % 60 };
}
function hmToMinutes(hRaw, mRaw) {
  const h = hRaw.trim() === '' ? 0 : Number(hRaw);
  const m = mRaw.trim() === '' ? 0 : Number(mRaw);
  if (!Number.isInteger(h) || h < 0 || !Number.isInteger(m) || m < 0 || m > 59) return null;
  return h * 60 + m;
}
function fmtHM(totalMinutes) {
  if (totalMinutes === null || totalMinutes === undefined) return '–';
  const { h, m } = minutesToHM(totalMinutes);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

// ---------- ding sound (WebAudio, no assets) ----------
let audioCtx = null;
function ensureAudio() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch { audioCtx = null; }
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
}
function playDing() {
  ensureAudio();
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  for (const [freq, t] of [[880, 0], [660, 0.18]]) {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, now + t);
    gain.gain.exponentialRampToValueAtTime(0.25, now + t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.35);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(now + t);
    osc.stop(now + t + 0.4);
  }
}
// Prime audio on first user gesture (browser autoplay policy).
window.addEventListener('pointerdown', ensureAudio, { once: true });
window.addEventListener('keydown', ensureAudio, { once: true });

// ---------- confirm modal ----------
let confirmResolver = null;
function confirmDialog(title, text, okLabel = 'Confirm') {
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = okLabel;
  $('confirm-modal').classList.remove('hidden');
  return new Promise((resolve) => { confirmResolver = resolve; });
}
function closeConfirm(result) {
  $('confirm-modal').classList.add('hidden');
  if (confirmResolver) { confirmResolver(result); confirmResolver = null; }
}
$('confirm-ok').addEventListener('click', () => closeConfirm(true));
$('confirm-cancel').addEventListener('click', () => closeConfirm(false));
$('confirm-modal').addEventListener('click', (e) => { if (e.target.id === 'confirm-modal') closeConfirm(false); });

// ---------- alert pop-up ----------
function isAlertActive(alert) {
  if (alert.status && alert.status !== 'active') return false;
  if (!alert.snoozed_until) return true;
  return new Date(alert.snoozed_until).getTime() <= Date.now();
}
function alertActivityName(alert) {
  return alert.activity_logs?.activities?.name ?? 'an activity';
}
function alertMessage(alert) {
  if (alert.alert_type === 'session_limit') {
    return `Session limit reached — you set a limit and it has passed (${fmtDateTime(alert.triggered_at)}).`;
  }
  return `You've been on ${alertActivityName(alert)} past your activity threshold.`;
}
function showAlertPopup(alert, suggestion) {
  state.popupAlertId = alert.alert_id;
  state.popupSuggestion = suggestion ?? null;
  $('alert-popup').classList.toggle('session-alert', alert.alert_type === 'session_limit');
  $('alert-popup-title').textContent = alert.alert_type === 'session_limit' ? 'Session limit reached' : 'Activity threshold reached';
  $('alert-popup-text').textContent = alertMessage(alert);
  const suggBox = $('alert-popup-suggestion');
  if (suggestion?.activities) {
    suggBox.classList.remove('hidden');
    suggBox.replaceChildren(
      el('strong', null, `Suggested next: ${suggestion.activities.name}`),
      el('div', 'reason', suggestion.reason ?? ''),
    );
    $('alert-popup-start').classList.remove('hidden');
    $('alert-popup-start').dataset.activityId = suggestion.activity_id;
  } else {
    suggBox.classList.add('hidden');
    suggBox.replaceChildren();
    $('alert-popup-start').classList.add('hidden');
  }
  $('alert-popup').classList.remove('hidden');
  if (state.profile?.settings?.sound_enabled !== false) playDing();
}
function hideAlertPopup() {
  $('alert-popup').classList.add('hidden');
  state.popupAlertId = null;
  state.popupSuggestion = null;
}
$('alert-popup-dismiss').addEventListener('click', () => {
  if (state.popupAlertId) state.snoozedPopupIds.add(state.popupAlertId);
  hideAlertPopup();
});
$('alert-popup-snooze').addEventListener('click', async () => {
  const id = state.popupAlertId;
  if (!id) return hideAlertPopup();
  $('alert-popup-snooze').disabled = true;
  try {
    const res = await api.snoozeAlert(id);
    state.snoozedPopupIds.add(id);
    // Level 3: snoozing shows a suggestion for the next activity.
    showAlertPopup(res.alert ?? { alert_id: id, alert_type: 'activity_threshold', triggered_at: new Date().toISOString() }, res.suggestion);
    await refreshTracker();
  } catch (err) {
    showError('tracker-error', err);
    hideAlertPopup();
  } finally {
    $('alert-popup-snooze').disabled = false;
  }
});
$('alert-popup-start').addEventListener('click', async () => {
  const activityId = $('alert-popup-start').dataset.activityId;
  const { session } = state.tracker;
  if (!activityId || !session) return hideAlertPopup();
  try {
    if (state.tracker.currentActivity) await api.endActivityLog(state.tracker.currentActivity.log_id);
    await api.startActivityLog(session.session_id, activityId);
    hideAlertPopup();
    await refreshTracker();
    api.evaluate(state.profile.profile_id).then(refreshTracker).catch(() => {});
  } catch (err) {
    showError('tracker-error', err);
  }
});

// Decide whether the pop-up should appear for the newest active alert.
function maybeShowPopup() {
  if (state.popupAlertId) return; // already open
  const active = state.tracker.alerts.filter(isAlertActive);
  if (!active.length) return;
  const newest = active[0]; // alerts ordered triggered_at desc
  if (state.snoozedPopupIds.has(newest.alert_id)) return;
  showAlertPopup(newest, null);
}

// ---------- profile selection ----------
async function refreshProfiles() {
  const [profiles, deleted] = await Promise.all([api.listProfiles(), api.listDeletedProfiles()]);
  state.profiles = profiles;
  state.deletedProfiles = deleted;
  const keep = state.profile?.profile_id;
  state.profile =
    profiles.find((p) => p.is_selected) ??
    profiles.find((p) => p.profile_id === keep) ??
    profiles[0] ??
    null;
  renderProfileChip();
}

function renderProfileChip() {
  const chip = $('profile-chip');
  if (!state.profile) {
    chip.classList.add('hidden');
    return;
  }
  chip.classList.remove('hidden');
  chip.textContent = `◈ ${state.profile.display_name ?? state.profile.game_username}`;
}

$('profile-chip').addEventListener('click', (e) => {
  e.stopPropagation();
  const sw = $('profile-switcher');
  if (!sw.classList.contains('hidden')) { sw.classList.add('hidden'); return; }
  sw.replaceChildren();
  if (state.profiles.length === 0) {
    sw.appendChild(el('div', 'sw-empty', 'No profiles yet'));
  }
  for (const p of state.profiles) {
    const b = el('button');
    const nameRow = el('div', 'sw-name');
    nameRow.textContent = p.display_name ?? p.game_username;
    if (p.is_selected) nameRow.appendChild(document.createTextNode(' '));
    if (p.is_selected) nameRow.appendChild(el('span', 'badge selected', 'current'));
    b.appendChild(nameRow);
    b.appendChild(el('div', 'sw-sub', p.game_username));
    b.addEventListener('click', async () => {
      sw.classList.add('hidden');
      if (p.profile_id === state.profile?.profile_id) return;
      try {
        await api.selectProfile(p.profile_id);
        await refreshProfiles();
        await route();
      } catch (err) { showError('tracker-error', err); }
    });
    sw.appendChild(b);
  }
  sw.classList.remove('hidden');
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#profile-switcher') && !e.target.closest('#profile-chip')) {
    $('profile-switcher').classList.add('hidden');
  }
});

async function ensureData() {
  const [activities, categories] = await Promise.all([api.listActivities(), api.listCategories()]);
  state.activities = activities;
  state.categories = categories;
}

// ---------- Activity Tracker ----------
function renderCurrentAlert() {
  const area = $('current-alert-area');
  area.replaceChildren();
  const active = state.tracker.alerts.filter(isAlertActive);
  if (!active.length) return;
  const alert = active[0]; // most recent
  const isSession = alert.alert_type === 'session_limit';
  const card = el('div', `current-alert${isSession ? ' session' : ''}`);
  const text = el('div');
  text.style.flex = '1';
  text.append(
    el('strong', null, isSession ? 'Session limit reached — ' : `${alertActivityName(alert)} — `),
    document.createTextNode(isSession
      ? `your session limit has passed (${fmtDateTime(alert.triggered_at)}).`
      : 'you have been on this activity past your threshold.'),
  );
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
    const ok = await confirmDialog('End session?', 'This ends your current play session and records its total time.');
    if (!ok) return;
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
  const { session } = state.tracker;

  select.replaceChildren();
  const placeholder = el('option', null, session ? 'Choose an activity…' : 'Start a session first');
  placeholder.value = '';
  select.appendChild(placeholder);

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
  const prev = $('activity-select').value;
  renderActivityControls();
  if (prev && [...$('activity-select').options].some((o) => o.value === prev)) {
    $('activity-select').value = prev;
  }
  $('activity-switch-btn').disabled = !state.tracker.session || !$('activity-select').value;
  renderSessionActions();
  renderCurrentAlert();
  updateTimers();
  maybeShowPopup();
}

function updateTimers() {
  const { session, currentActivity } = state.tracker;
  const limit = state.profile?.settings?.session_limit_minutes ?? null;

  if (!session) {
    $('session-timer').textContent = '–';
    $('session-progress').style.width = '0%';
    $('session-progress').classList.remove('over');
    $('session-limit-note').classList.add('hidden');
  } else {
    const elapsed = session.ended_at ? session.total_minutes : minutesSince(session.started_at);
    $('session-timer').textContent = fmtDuration(elapsed);
    if (limit) {
      const pct = Math.min(100, Math.round((elapsed / limit) * 100));
      $('session-progress').style.width = `${pct}%`;
      $('session-progress').classList.toggle('over', pct >= 100);
      $('session-limit-note').textContent = `Limit ${fmtHM(limit)} — ${pct}% used`;
      $('session-limit-note').classList.remove('hidden');
    } else {
      $('session-progress').style.width = '0%';
      $('session-limit-note').classList.add('hidden');
    }
  }

  if (!currentActivity) {
    $('activity-name').textContent = 'No activity';
    $('activity-timer').textContent = '–';
    $('activity-threshold-note').textContent = '';
  } else {
    $('activity-name').textContent = currentActivity.activities?.name ?? 'Unknown activity';
    const mins = currentActivity.ended_at
      ? currentActivity.elapsed_minutes
      : minutesSince(currentActivity.started_at);
    $('activity-timer').textContent = fmtDuration(mins);
    const threshold = state.profile?.settings?.activity_threshold_minutes ?? 180;
    $('activity-threshold-note').textContent = `Alert threshold: ${fmtHM(threshold)}`;
  }
}

async function renderTracker() {
  clearError('tracker-error');
  $('tracker-no-profile').classList.toggle('hidden', !!state.profile);
  $('tracker-body').classList.toggle('hidden', !state.profile);
  if (!state.profile) { hideAlertPopup(); return; }
  try {
    await refreshTracker();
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
    const card = el('div', 'panel profile-card');
    card.style.padding = '0.7rem 0.9rem';
    const info = el('div');
    const nameRow = el('div');
    nameRow.append(el('strong', null, p.display_name ?? p.game_username), document.createTextNode(' '));
    if (p.is_selected) nameRow.appendChild(el('span', 'badge selected', 'Selected'));
    const s = p.settings;
    const meta = el('div', 'meta',
      `Account: ${p.game_username}` +
      (s ? ` · Threshold ${fmtHM(s.activity_threshold_minutes ?? 180)} · ` +
           (s.session_limit_minutes ? `Session limit ${fmtHM(s.session_limit_minutes)}` : 'No session limit') : ''));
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
    const del = el('button', 'small danger', 'Delete');
    del.addEventListener('click', async () => {
      const ok = await confirmDialog(
        `Delete profile "${p.display_name ?? p.game_username}"?`,
        'The profile and its history will be hidden. You can restore it from Recently deleted (last 3 only).',
        'Delete',
      );
      if (!ok) return;
      del.disabled = true;
      try {
        await api.deleteProfile(p.profile_id);
        await refreshProfiles();
        await renderProfiles();
        if (state.profile?.profile_id === p.profile_id) await route();
      } catch (err) { showError('profiles-error', err); del.disabled = false; }
    });
    actions.appendChild(del);
    card.append(info, actions);
    list.appendChild(card);
  }
  if (state.profiles.length === 0) {
    list.appendChild(el('p', 'empty', 'No profiles yet — create one above.'));
  }

  const dlist = $('deleted-list');
  dlist.replaceChildren();
  if (state.deletedProfiles.length === 0) {
    dlist.appendChild(el('p', 'empty', 'Nothing deleted.'));
  }
  for (const p of state.deletedProfiles) {
    const card = el('div', 'panel profile-card');
    card.style.padding = '0.7rem 0.9rem';
    const info = el('div');
    info.append(
      el('strong', null, p.display_name ?? p.game_username),
      document.createTextNode(' '),
      el('span', 'badge', `deleted ${fmtDateTime(p.deleted_at)}`),
    );
    const actions = el('div', 'row');
    actions.style.marginTop = '0';
    const res = el('button', 'small secondary', 'Restore');
    res.addEventListener('click', async () => {
      res.disabled = true;
      try {
        await api.restoreProfile(p.profile_id);
        await refreshProfiles();
        await renderProfiles();
      } catch (err) { showError('profiles-error', err); res.disabled = false; }
    });
    actions.appendChild(res);
    card.append(info, actions);
    dlist.appendChild(card);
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
      list.appendChild(el('p', 'empty', 'No suggestions right now — everything recommended has been completed or hidden.'));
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

      const actions = el('div', 'sugg-actions');
      if (cat?.is_one_time) {
        const done = el('button', 'small secondary', 'Mark completed');
        done.addEventListener('click', async () => {
          done.disabled = true;
          try {
            await api.markCompleted(state.profile.profile_id, s.activity_id);
            await renderSuggestions();
          } catch (err) { showError('suggestions-error', err); done.disabled = false; }
        });
        actions.appendChild(done);
      }
      const notNow = el('button', 'small secondary', 'Not now');
      notNow.title = 'Hide until your next session';
      notNow.addEventListener('click', () => hideSuggestion(s, 'not_now', notNow));
      const never = el('button', 'small secondary', 'Never show again');
      never.addEventListener('click', () => hideSuggestion(s, 'never', never));
      actions.append(notNow, never);
      row.appendChild(actions);
      list.appendChild(row);
    }
  } catch (err) { showError('suggestions-error', err); }
}

async function hideSuggestion(s, hideType, btn) {
  btn.disabled = true;
  try {
    await api.hideActivity(state.profile.profile_id, s.activity_id, hideType);
    await renderSuggestions();
  } catch (err) {
    showError('suggestions-error', err);
    btn.disabled = false;
  }
}

// ---------- History ----------
function histTable(headers, rowsHtml) {
  const table = el('table', 'hist');
  const thead = el('thead');
  const tr = el('tr');
  for (const h of headers) tr.appendChild(el('th', null, h));
  thead.appendChild(tr);
  table.appendChild(thead);
  const tbody = el('tbody');
  if (rowsHtml.length === 0) {
    const tr2 = el('tr');
    const td = el('td', 'muted', 'No records.');
    td.colSpan = headers.length;
    tr2.appendChild(td);
    tbody.appendChild(tr2);
  }
  for (const cells of rowsHtml) {
    const tr2 = el('tr');
    for (const c of cells) tr2.appendChild(el('td', null, c));
    tbody.appendChild(tr2);
  }
  table.appendChild(tbody);
  return table;
}

async function renderHistory() {
  clearError('history-error');
  $('history-no-profile').classList.toggle('hidden', !!state.profile);
  $('history-body').classList.toggle('hidden', !state.profile);
  if (!state.profile) return;
  try {
    state.history = await api.getHistory(state.profile.profile_id);
  } catch (err) { showError('history-error', err); return; }

  const h = state.history;
  // Past alerts
  $('history-alerts').replaceChildren(histTable(
    ['When cleared', 'Type', 'Activity', 'Snoozes'],
    h.alerts.map((a) => [
      fmtDateTime(a.cleared_at ?? a.triggered_at),
      a.alert_type === 'session_limit' ? 'Session limit' : 'Activity threshold',
      a.activity_logs?.activities?.name ?? '–',
      String(a.snooze_count ?? 0),
    ]),
  ));
  // Past activities
  $('history-activities').replaceChildren(histTable(
    ['Activity', 'Category', 'Started', 'Ended', 'Elapsed'],
    h.activityLogs.map((l) => [
      l.activities?.name ?? 'Unknown',
      l.activities?.categories?.name ?? '–',
      fmtDateTime(l.started_at),
      fmtDateTime(l.ended_at),
      fmtHM(l.elapsed_minutes ?? minutesSince(l.started_at)),
    ]),
  ));
  // Past sessions
  $('history-sessions').replaceChildren(histTable(
    ['Started', 'Ended', 'Total'],
    h.sessions.map((s) => [
      fmtDateTime(s.started_at),
      fmtDateTime(s.ended_at),
      fmtHM(s.total_minutes),
    ]),
  ));
  switchHistoryTab(state.historyTab);
}

function switchHistoryTab(tab) {
  state.historyTab = tab;
  for (const b of document.querySelectorAll('#view-history .tabs button')) {
    b.classList.toggle('active', b.dataset.tab === tab);
  }
  $('history-alerts').classList.toggle('hidden', tab !== 'alerts');
  $('history-activities').classList.toggle('hidden', tab !== 'activities');
  $('history-sessions').classList.toggle('hidden', tab !== 'sessions');
}

// ---------- Settings ----------
function setHM(prefix, totalMinutes, allowEmpty) {
  const { h, m } = minutesToHM(totalMinutes ?? 0);
  $(prefix + '-h').value = totalMinutes === null || totalMinutes === undefined ? '' : h;
  $(prefix + '-m').value = totalMinutes === null || totalMinutes === undefined ? '' : m;
}
function getHM(prefix, { required }) {
  const hRaw = $(prefix + '-h').value;
  const mRaw = $(prefix + '-m').value;
  if (hRaw.trim() === '' && mRaw.trim() === '') {
    return required ? { ok: false } : { ok: true, value: null };
  }
  const mins = hmToMinutes(hRaw, mRaw);
  if (mins === null || (required && mins <= 0)) return { ok: false };
  return { ok: true, value: mins };
}

async function renderSettings() {
  clearError('settings-error'); $('settings-ok').classList.add('hidden'); $('settings-status').textContent = '';
  const s = state.profile?.settings;
  $('settings-no-profile').classList.toggle('hidden', !!state.profile);
  $('settings-card').classList.toggle('hidden', !state.profile);
  if (!state.profile) return;
  $('settings-profile-name').textContent = `Profile: ${state.profile.display_name ?? state.profile.game_username}`;
  setHM('set-session-limit', s?.session_limit_minutes, true);
  setHM('set-activity-threshold', s?.activity_threshold_minutes ?? 180, true);
  setHM('set-snooze', s?.snooze_minutes ?? 15, true);
  $('set-sound-enabled').checked = s?.sound_enabled !== false;
}

async function saveSettings() {
  clearError('settings-error'); $('settings-ok').classList.add('hidden'); $('settings-status').textContent = '';
  const sessionLimit = getHM('set-session-limit', { required: false });
  const threshold = getHM('set-activity-threshold', { required: true });
  const snooze = getHM('set-snooze', { required: true });
  if (!sessionLimit.ok || !threshold.ok || !snooze.ok) {
    return showError('settings-error', 'Enter whole hours and minutes (0–59). Threshold and snooze are required; session limit may be empty (no limit).');
  }
  const patch = {
    session_limit_minutes: sessionLimit.value,
    activity_threshold_minutes: threshold.value,
    snooze_minutes: snooze.value,
    alert_method: 'popup',
    sound_enabled: $('set-sound-enabled').checked,
  };
  $('settings-save').disabled = true;
  $('settings-status').textContent = 'Saving…';
  try {
    await api.updateSettings(state.profile.profile_id, patch);
    await refreshProfiles();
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
  history: renderHistory,
  settings: renderSettings,
};
const VIEW_IDS = {
  tracker: 'view-tracker', profiles: 'view-profiles', suggestions: 'view-suggestions',
  history: 'view-history', settings: 'view-settings',
};

async function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'tracker';
  const name = VIEWS[hash] ? hash : 'tracker';
  for (const [key, id] of Object.entries(VIEW_IDS)) {
    $(id).classList.toggle('hidden', key !== name);
  }
  for (const a of document.querySelectorAll('nav a[data-route]')) {
    a.classList.toggle('active', a.dataset.route === name);
  }
  await VIEWS[name]();
}

// ---------- boot ----------
async function init() {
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

  $('activity-select').addEventListener('change', () => {
    $('activity-switch-btn').disabled = !state.tracker.session || !$('activity-select').value;
  });
  $('activity-switch-btn').addEventListener('click', async () => {
    const activityId = $('activity-select').value;
    const { session, currentActivity } = state.tracker;
    if (!session || !activityId) return;
    $('activity-switch-btn').disabled = true;
    try {
      // Level 3 US-7: switching ends the current activity and starts the new one.
      if (currentActivity) await api.endActivityLog(currentActivity.log_id);
      await api.startActivityLog(session.session_id, activityId);
      await refreshTracker();
      api.evaluate(state.profile.profile_id).then(refreshTracker).catch(() => {});
    } catch (err) {
      showError('tracker-error', err);
      $('activity-switch-btn').disabled = false;
    }
  });

  for (const b of document.querySelectorAll('#view-history .tabs button')) {
    b.addEventListener('click', () => switchHistoryTab(b.dataset.tab));
  }

  $('settings-save').addEventListener('click', saveSettings);

  try {
    await ensureData();
    await refreshProfiles();
  } catch (err) {
    for (const id of ['tracker-error', 'profiles-error', 'suggestions-error', 'history-error', 'settings-error']) {
      showError(id, err);
    }
  }

  window.addEventListener('hashchange', route);
  route();

  setInterval(() => { if (state.tracker.session || state.tracker.currentActivity) updateTimers(); }, 1000);
  setInterval(async () => {
    const hash = location.hash || '#/tracker';

    if (hash.includes('tracker') && state.profile) {
      try {
        if (state.tracker.session) {
          await api.evaluate(state.profile.profile_id);
        }

        await refreshTracker();
      } catch (err) {
        showError('tracker-error', err);
      }
    }
  }, 5000);
}

init();
