import { app, BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalPersistence } from '../data/persistence.js';
import { IPC_CHANNELS } from '../shared/constants.js';
import { createAccountController } from './account.js';
import { attachStateBroadcast, registerIpcHandlers } from './ipc.js';
import { StateStore } from './stateStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, '..', '..');
const API_BASE = process.env.OSRS_SUGGESTIFY_API ?? 'http://127.0.0.1:8787';

const isDev = process.argv.includes('--dev');

let apiProcess = null;

// Spawns the local backend API (api/server.js) as a child process unless it
// is already reachable — e.g. when the developer runs `npm run api` manually.
async function ensureApiServer() {
  try {
    const res = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      console.log('Local API already running — reusing it.');
      return;
    }
  } catch {
    // not running — spawn below
  }
  apiProcess = spawn('node', [path.join(REPO_ROOT, 'api', 'server.js')], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  apiProcess.on('error', (err) => console.error('Failed to start local API:', err));
  apiProcess.on('exit', (code) => {
    if (code !== 0 && code !== null) console.error(`Local API exited with code ${code}.`);
    apiProcess = null;
  });
  // Give it a moment to bind before the first evaluate tick.
  await new Promise((r) => setTimeout(r, 1200));
}

// Periodically evaluates the selected profile's thresholds so alerts are
// created even while the renderer window is unfocused or minimized.
function startAlertScheduler() {
  const tick = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/profiles`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return;
      const profiles = await res.json();
      const selected = profiles.find((p) => p.is_selected) ?? profiles[0];
      if (!selected) return;
      await fetch(`${API_BASE}/api/profiles/${selected.profile_id}/evaluate`, {
        method: 'POST',
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // API unreachable — next tick retries.
    }
  };
  tick();
  setInterval(tick, 30_000);
}

let broadcastState;
const windows = new Set();

function createWindow() {
  const win = new BrowserWindow({
    width: 420,
    height: 640,
    minWidth: 360,
    minHeight: 480,
    title: 'OSRS Suggestify',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Retain a reference — an unreferenced BrowserWindow can be GC'd, which
  // closes the window unexpectedly.
  windows.add(win);
  win.on('closed', () => windows.delete(win));

  win.webContents.on('did-finish-load', () => {
    broadcastState?.(win.webContents);
    // Send the current snapshot so late-loading renderers aren't stale.
    win.webContents.send(IPC_CHANNELS.STATE_CHANGED, store.getState());
  });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  if (isDev) {
    win.webContents.openDevTools({ mode: 'detach' });
  }
}

let store;

app.whenReady().then(async () => {
  console.log('OSRS Suggestify main process started.');

  await ensureApiServer();
  startAlertScheduler();

  const persistence = new LocalPersistence(app.getPath('userData'));
  const { settings } = await persistence.load();

  store = new StateStore({
    status: 'ready',
    settings,
    currentActivity: null,
    sessionStartedAt: null,
    account: null,
  });

  const account = createAccountController({ store, persistence });

  registerIpcHandlers({ store, persistence, account });
  broadcastState = attachStateBroadcast(store);

  createWindow();

  // Restore the connected account from persisted settings, if any.
  if (settings.rsn) {
    account.connect(settings.rsn).catch((err) => {
      console.error('Failed to restore OSRS account:', err);
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  if (apiProcess && !apiProcess.killed) apiProcess.kill();
});
