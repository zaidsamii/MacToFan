'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeImage, Tray, Menu, powerMonitor, clipboard, dialog } = require('electron');
const { Engine } = require('./src/engine');
const { HardwareLink } = require('./src/smc/hardware-link');
const { SimulatorLink } = require('./src/smc/simulator-link');
const { runDiagnose } = require('./src/diagnose');
const { runFanControlSelfTest } = require('./src/fan-test');
const { buildTrayTemplate } = require('./src/tray');
const { drawIcon } = require('./src/icon');
const presets = require('./src/presets');
const store = require('./src/store');

const args = process.argv.slice(1);
const SIMULATE = args.includes('--simulate') || args.includes('--selfcheck');
const SELF_CHECK = args.includes('--selfcheck');
// Started by Windows at login: the window stays in the tray.
const HIDDEN_START = args.includes('--hidden') && !SELF_CHECK;

// The check reports belong next to the source while we work on the app. A
// packaged copy is installed read-only (Program Files, a ZIP the user opened),
// so there the reports go to a folder the app may write to.
const CHECKS_DIR =
  process.env.SMCFANREPARE_CHECKS ||
  (app.isPackaged
    ? path.join(app.getPath('temp'), 'smcfanrepare-checks')
    : path.join(__dirname, 'checks'));
process.env.SMCFANREPARE_CHECKS = CHECKS_DIR;

// A self-check must never touch the real settings of this computer, so it gets
// a throwaway folder of its own, emptied before every run.
if (SELF_CHECK) {
  const folder = path.join(CHECKS_DIR, 'userdata');
  try {
    fs.rmSync(folder, { recursive: true, force: true });
  } catch {
    // A locked folder is not a reason to stop the check.
  }
  app.setPath('userData', folder);
}

const WINDOW_WIDTH = 740;
const WINDOW_HEIGHT = 315;

let mainWindow = null;
let tray = null;
let engine = null;
let settings = store.load();
let lastCustomControls = Array.isArray(settings.custom) && settings.custom.length > 0 ? settings.custom : null;
let quitting = false;

// This window is two text tables; software rendering is faster to start, uses
// no GPU memory and avoids driver trouble on Boot Camp machines.
app.disableHardwareAcceleration();

// Logging goes to a file first. A console pipe can close at any time (a
// terminal that went away, a paused reader); writing there must never be able
// to break the app, so the pipe is only ever a mirror.
const LOG_FILE = SELF_CHECK
  ? path.join(CHECKS_DIR, 'main.log')
  : path.join(os.tmpdir(), 'smcfanrepare', 'main.log');

if (process.stdout && typeof process.stdout.on === 'function') {
  process.stdout.on('error', () => {});
}
if (process.stderr && typeof process.stderr.on === 'function') {
  process.stderr.on('error', () => {});
}

let logDirReady = false;
let safetyDirReady = false;

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    if (!logDirReady) {
      fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
      logDirReady = true;
    }
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {
    // Logging must never break the app.
  }
  try {
    process.stdout.write(`[smcfanrepare] ${message}\n`);
  } catch {
    // The console may be gone; the file above already has the line.
  }
}

// Safety decisions get their own small log, so a problem can be read back
// later without digging through the general log. No personal data is written.
const SAFETY_LOG_FILE = SELF_CHECK
  ? path.join(CHECKS_DIR, 'safety.log')
  : path.join(app.getPath('userData'), 'safety.log');

function safetyLog(event, detail) {
  // Every safety decision goes to the general log, so section 9 of the
  // specification holds even when the detailed local log is not active.
  log(`safety: ${event}${detail ? ` ${detail}` : ''}`);
  if (!SELF_CHECK) return;
  const line = `${new Date().toISOString()} ${event}${detail ? ` ${detail}` : ''}\n`;
  try {
    if (!safetyDirReady) {
      fs.mkdirSync(path.dirname(SAFETY_LOG_FILE), { recursive: true });
      safetyDirReady = true;
    }
    fs.appendFileSync(SAFETY_LOG_FILE, line, 'utf8');
  } catch {
    // Logging must never break the app.
  }
}

const hasSingleInstanceLock = SELF_CHECK || app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showWindow();
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    title: 'MacToFan',
    icon: nativeImage.createFromBuffer(drawIcon(32)),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !SELF_CHECK,
      backgroundThrottling: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  // Registered before the page starts loading, so the self-check can wait for
  // it without asking the page any questions while it is still loading.
  win.loadedPromise = new Promise((resolve) => {
    win.webContents.once('did-finish-load', () => resolve(true));
    setTimeout(() => resolve(false), 20000);
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.once('ready-to-show', () => {
    if (!HIDDEN_START) win.show();
  });

  // Closing the window follows the preference: keep running in the tray (only
  // if a tray icon exists), or quit and give every fan back to Auto.
  win.on('close', (event) => {
    if (quitting) return;
    if (tray && !tray.isDestroyed() && settings.tray && settings.tray.minimizeToTray) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  win.on('unresponsive', () => log('the window stopped responding'));
  win.webContents.on('render-process-gone', (_event, details) => {
    log(`renderer process gone: ${JSON.stringify(details)}`);
  });
  win.webContents.on('unresponsive', () => log('the page stopped responding'));

  return win;
}

function createEngine() {
  const link = SIMULATE ? new SimulatorLink() : new HardwareLink();
  return new Engine({
    link,
    pollMs: 1000,
    logger: log,
    safetyLog,
  });
}

// Windows and tray ------------------------------------------------------------

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function trayImage() {
  return nativeImage.createFromBuffer(drawIcon(16, 'colour'));
}

function trayLabel() {
  return 'MacToFan';
}

function buildTrayMenu() {
  const state = computePresetState();
  const snapshot = engine ? engine.snapshot() : { fans: [] };
  return Menu.buildFromTemplate(
    buildTrayTemplate({
      state,
      snapshot,
      onShow: showWindow,
      onPresetClick: (id) => {
        applyPresetById(id).catch((err) => log(`tray preset failed: ${err.message}`));
      },
      onDiagnose: async () => {
        try {
          const report = await runDiagnose();
          clipboard.writeText(report);
          dialog.showMessageBox({
            type: 'info',
            title: 'MacToFan Diagnose',
            message: 'Read-only diagnose report copied to clipboard.',
            detail: report,
          });
        } catch (err) {
          log(`diagnose failed: ${err.message}`);
        }
      },
      onQuit: () => shutdown('tray menu'),
    })
  );
}

let lastTrayTooltip = '';

function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  const image = trayImage();
  if (image) tray.setImage(image);
  const label = trayLabel();
  lastTrayTooltip = label;
  tray.setToolTip(label);
  tray.setContextMenu(buildTrayMenu());
}

function createTray() {
  const image = trayImage();
  if (!image) return;
  tray = new Tray(image);
  tray.on('click', showWindow);
  tray.on('right-click', () => {
    if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
  });
  refreshTray();
}

// Settings ------------------------------------------------------------------
function publicSettings() {
  return {
    general: { ...store.DEFAULTS.general, ...(settings.general || {}) },
    tray: { ...store.DEFAULTS.tray, ...(settings.tray || {}) },
    sensors: { ...store.DEFAULTS.sensors, ...(settings.sensors || {}) },
    version: app.getVersion(),
  };
}

function broadcastSettings() {
  const payload = publicSettings();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('settings:update', payload);
  }
  return payload;
}

function loginItemArgs() {
  return app.isPackaged ? ['--hidden'] : [__dirname, '--hidden'];
}

function applyLoginItem() {
  if (SELF_CHECK) return; // a check never touches the registry
  const enabled = !!(settings.general && settings.general.startWithWindows);
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: process.execPath,
      args: loginItemArgs(),
    });
  } catch (err) {
    log(`start with Windows could not be changed: ${err.message}`);
  }
}

function applySettingsPatch(patch) {
  for (const group of ['general', 'tray', 'sensors']) {
    if (!patch || typeof patch[group] !== 'object' || patch[group] === null) continue;
    const nextGroup = { ...store.DEFAULTS[group], ...(settings[group] || {}) };
    for (const key of Object.keys(store.DEFAULTS[group])) {
      if (Object.prototype.hasOwnProperty.call(patch[group], key)) {
        nextGroup[key] = patch[group][key];
      }
    }
    settings[group] = nextGroup;
  }
  saveSettings();
  applyLoginItem();
  if (!tray) {
    createTray();
  } else {
    refreshTray();
  }
  return broadcastSettings();
}

// Presets ------------------------------------------------------------------
// The main process owns the preset state: the window only asks for changes and
// draws what comes back. That way the tray, a restart and the window can never
// disagree about which preset is active.

let lastPresetJson = '';

function userPresets() {
  return Array.isArray(settings.presets) ? settings.presets : [];
}

function presetList() {
  return [
    ...presets.BUILTINS.map((preset) => ({ id: preset.id, name: preset.name, builtin: true })),
    ...userPresets().map((preset) => ({ id: preset.id, name: preset.name, builtin: false })),
  ];
}

function findPreset(id) {
  const builtin = presets.BUILTINS.find((preset) => preset.id === id);
  if (builtin) return builtin;
  return userPresets().find((preset) => preset.id === id) || null;
}

function currentControls() {
  return engine ? presets.capture(engine.snapshot()) : [];
}

function computePresetState() {
  const activeId = settings.activePresetId || 'auto';
  const preset = findPreset(activeId);
  const snapshot = engine ? engine.snapshot() : { fans: [] };
  const dirty = preset ? !presets.matches(preset, currentControls(), snapshot) : true;
  return {
    presets: presetList(),
    activeId: preset ? preset.id : 'custom',
    activeName: preset ? preset.name : 'Custom',
    dirty,
  };
}

function saveSettings() {
  try {
    store.save(settings);
  } catch (err) {
    log(`settings could not be saved: ${err.message}`);
  }
}

function sendPresets(state) {
  const next = state || computePresetState();
  lastPresetJson = JSON.stringify(next);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('presets:update', next);
  }
  refreshTray();
  return next;
}

function maybeSendPresets() {
  const next = computePresetState();
  if (JSON.stringify(next) !== lastPresetJson) sendPresets(next);
}

// A control change is stored so that a restart comes back to the same fans,
// and so that the window can show "Custom*" when the preset no longer fits.
function persistPresets() {
  const state = computePresetState();
  settings.presets = userPresets();
  const controls = state.dirty ? currentControls() : null;
  if (controls && controls.length > 0) lastCustomControls = controls;
  settings.custom = controls;
  saveSettings();
  return sendPresets(state);
}

async function applyControls(plan) {
  const notes = [];
  const validIndices = new Set((engine ? engine.fans : []).map((f) => f.index));
  for (const item of plan) {
    if (!validIndices.has(item.index)) continue;
    if (item.fallbackFrom) {
      notes.push(`saved sensor "${item.fallbackFrom}" is missing; using "${item.sensor}"`);
    }
    let result;
    if (item.mode === 'constant') {
      result = await engine.setConstant(item.index, item.rpm);
    } else if (item.mode === 'sensor') {
      result = await engine.setSensorMode(item.index, item.sensor, item.start, item.maxTemp);
    } else {
      result = await engine.setAuto(item.index);
    }
    if (!result || !result.ok) {
      notes.push(result && result.error ? result.error : `fan ${item.index} refused the change`);
    }
  }
  return notes;
}

async function applyPresetById(id) {
  if (id === 'custom') {
    if (!engine || engine.fans.length === 0) return { ok: false, error: 'There is no fan to control.' };
    engine.disableSmartAuto();
    const notes = lastCustomControls ? await applyControls(lastCustomControls) : [];
    const currentPreset = findPreset(settings.activePresetId || 'auto');
    if (!currentPreset || presets.matches(currentPreset, currentControls(), engine.snapshot())) {
      settings.activePresetId = 'custom';
    }
    persistPresets();
    return { ok: notes.length === 0, notes, state: computePresetState() };
  }

  const preset = findPreset(id);
  if (!preset) return { ok: false, error: 'That preset does not exist.' };
  if (!engine || engine.fans.length === 0) return { ok: false, error: 'There is no fan to control.' };

  if (preset.id === 'automatic') {
    const sa = presets.normalizeSmartAuto(settings.smartAuto);
    engine.enableSmartAuto(sa);
    settings.activePresetId = 'automatic';
    await engine.poll();
    persistPresets();
    return { ok: true, notes: [], state: computePresetState() };
  }

  engine.disableSmartAuto();
  const notes = await applyControls(presets.planFor(preset, engine.snapshot()));
  if (notes.length === 0) {
    settings.activePresetId = preset.id;
  }
  persistPresets();
  return { ok: notes.length === 0, notes, state: computePresetState() };
}

async function saveActivePreset() {
  const preset = findPreset(settings.activePresetId || 'auto');
  if (!preset) return { ok: false, needName: true, error: 'Choose a name for this preset.' };
  if (preset.builtin) {
    return {
      ok: false,
      needName: true,
      error: `"${preset.name}" is built in and cannot be changed. Save this as a new preset instead.`,
    };
  }
  preset.fans = currentControls();
  persistPresets();
  return { ok: true, state: computePresetState() };
}

async function savePresetAs(name) {
  const clean = presets.cleanName(name);
  if (!clean) return { ok: false, error: 'Enter a preset name.' };
  if (presets.nameTaken(presetList(), clean)) {
    return { ok: false, error: `There is already a preset called "${clean}".` };
  }
  const preset = presets.makePreset(clean, currentControls());
  settings.presets = [...userPresets(), preset];
  settings.activePresetId = preset.id;
  persistPresets();
  return { ok: true, state: computePresetState() };
}

async function renamePreset(id, name) {
  const preset = userPresets().find((item) => item.id === id);
  if (!preset) return { ok: false, error: 'Only a preset you made can be renamed.' };
  const clean = presets.cleanName(name);
  if (!clean) return { ok: false, error: 'Enter a preset name.' };
  if (presets.nameTaken(presetList(), clean, id)) {
    return { ok: false, error: `There is already a preset called "${clean}".` };
  }
  preset.name = clean;
  persistPresets();
  return { ok: true, state: computePresetState() };
}

async function deletePreset(id) {
  const preset = userPresets().find((item) => item.id === id);
  if (!preset) return { ok: false, error: 'Only a preset you made can be deleted.' };
  settings.presets = userPresets().filter((item) => item.id !== id);
  if (settings.activePresetId === id) {
    const result = await applyPresetById('auto');
    return { ok: true, state: result.state, notes: result.notes };
  }
  persistPresets();
  return { ok: true, state: computePresetState() };
}

// The controls that were in force last time, or the active preset when the
// fans were left on one.
async function restoreSavedControls() {
  if (!engine || engine.fans.length === 0) return;
  if (engine.mode !== 'simulator' && engine.modelProfile && engine.modelProfile.status !== 'verified-control') {
    log('skipping automatic fan writes on startup for unverified model; explicit user action required');
    sendPresets();
    return;
  }
  const custom = Array.isArray(settings.custom) ? settings.custom : [];
  if (custom.length > 0) {
    const notes = await applyControls(custom);
    log(`restored the last fan controls${notes.length ? ` (${notes.join('; ')})` : ''}`);
    sendPresets();
    return;
  }
  const activeId = settings.activePresetId || 'auto';
  if (activeId !== 'auto' && activeId !== 'automatic') {
    const result = await applyPresetById(activeId);
    log(`restored preset "${result.state ? result.state.activeName : activeId}"`);
    return;
  }
  sendPresets();
}

function registerIpc() {
  ipcMain.handle('engine:snapshot', () => (engine ? engine.snapshot() : null));
  ipcMain.handle('engine:auto', async (_event, index) => {
    engine.disableSmartAuto();
    const result = await engine.setAuto(index);
    persistPresets();
    return result;
  });
  ipcMain.handle('engine:constant', async (_event, index, rpm) => {
    engine.disableSmartAuto();
    const result = await engine.setConstant(index, rpm);
    persistPresets();
    return result;
  });
  ipcMain.handle('engine:sensor', async (_event, index, key, start, maxTemp) => {
    engine.disableSmartAuto();
    const result = await engine.setSensorMode(index, key, start, maxTemp);
    persistPresets();
    return result;
  });
  ipcMain.handle('smart-auto:update', async (_event, patch) => {
    const next = presets.normalizeSmartAuto({ ...(settings.smartAuto || {}), ...(patch || {}) });
    settings.smartAuto = { version: next.version, profile: next.profile, overrides: next.overrides };
    saveSettings();
    if (engine && (engine.smartAuto || settings.activePresetId === 'automatic')) {
      engine.enableSmartAuto(settings.smartAuto);
      await engine.poll();
    }
    return settings.smartAuto;
  });
  ipcMain.handle('engine:selftest', async () => {
    if (!engine) return { ok: false, reason: 'Engine is not running.' };
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Run Self-Test', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Fan Control Self-Test',
      message: 'Test fan control on Fan 0?',
      detail:
        'This will briefly step Fan 0 to a safe speed (at least +500 RPM above current, at most 60% of max) for up to 20 seconds, then restore its exact original mode and target and verify for 10 seconds.',
    });
    if (choice.response !== 0) return { ok: false, cancelled: true };

    const result = await runFanControlSelfTest({ engine, fanIndex: 0 });
    settings = {
      ...settings,
      selfTest: {
        status: result.ok ? 'passed' : 'failed',
        tier: result.tier || (result.ok ? 'control-capable (self-tested)' : 'monitoring-only'),
        reason: result.reason || null,
        at: new Date().toISOString(),
      },
    };
    store.save(settings);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('engine:update', engine.snapshot());
    }
    return result;
  });

  ipcMain.handle('presets:state', () => computePresetState());
  ipcMain.handle('presets:apply', (_event, id) => applyPresetById(id));
  ipcMain.handle('presets:save', () => saveActivePreset());
  ipcMain.handle('presets:save-as', (_event, name) => savePresetAs(name));
  ipcMain.handle('presets:rename', (_event, id, name) => renamePreset(id, name));
  ipcMain.handle('presets:delete', (_event, id) => deletePreset(id));
  ipcMain.handle('presets:discard', () => applyPresetById(settings.activePresetId || 'auto'));
  ipcMain.handle('window:minimize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (tray && !tray.isDestroyed() && settings.tray && settings.tray.minimizeToTray) {
      mainWindow.hide();
    } else {
      mainWindow.minimize();
    }
  });
  ipcMain.handle('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });
  ipcMain.handle('app:version', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    mode: engine ? engine.mode : 'starting',
    simulate: SIMULATE,
  }));
  ipcMain.handle('app:settings-path', () => store.settingsPath());
  ipcMain.handle('settings:get', () => publicSettings());
  ipcMain.handle('settings:update', (_event, patch) => applySettingsPatch(patch));
}

async function startEngine() {
  engine = createEngine();
  try {
    await engine.start();
  } catch (err) {
    log(`engine start failed: ${err.message}`);
    // Never show made-up data when the real chip cannot be opened: the window
    // stays up, explains the problem and reports no fans at all.
    const reason = err.message;
    engine = new Engine({
      link: {
        name: 'offline',
        start: async () => {},
        read: async () => {
          throw new Error(reason);
        },
        write: async () => {
          throw new Error(reason);
        },
        stop: async () => {},
      },
      pollMs: 1000,
      logger: log,
      safetyLog,
    });
    engine.mode = 'monitor';
    engine.ready = true;
    engine.notice = `The fan chip could not be opened (${reason}). Monitoring only; no fan or sensor data is available.`;
  }

  if (!engine) return;

  engine.on('update', (snapshot) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('engine:update', snapshot);
    }
    if (tray && !tray.isDestroyed()) {
      const label = trayLabel();
      if (label !== lastTrayTooltip) {
        lastTrayTooltip = label;
        tray.setToolTip(label);
      }
    }
    // A fan that the engine hands back to Auto (a sensor stopped answering)
    // changes the preset fit too, without any click.
    maybeSendPresets();
  });
  log(`engine running: ${engine.fans.length} fans, poll every ${engine.pollMs} ms`);
  // The window may have loaded while the chip was still opening; give it the
  // first table now instead of waiting for the next poll.
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('engine:update', engine.snapshot());
  }
}

async function shutdown(reason) {
  if (quitting) return;
  quitting = true;
  log(`shutting down (${reason})`);
  if (engine) {
    try {
      const notes = await engine.shutdown();
      for (const note of notes) log(`restore: ${note}`);
    } catch (err) {
      log(`shutdown error: ${err.message}`);
    }
  }
  app.quit();
}

if (hasSingleInstanceLock) {
  app.whenReady().then(async () => {
  log(`starting${SIMULATE ? ' (simulated fan chip)' : ''}${SELF_CHECK ? ' (self-check)' : ''}`);

  mainWindow = createWindow();
  registerIpc();
  applyLoginItem();
  createTray();

  // The chip is opened while the page is still loading. Both take a few
  // seconds on a Mac; running them one after the other made the window sit
  // empty for the sum of the two.
  const enginePromise = startEngine();
  const loaded = await mainWindow.loadedPromise;
  log(`page ready: ${loaded}`);
  if (loaded && !HIDDEN_START) mainWindow.show();
  await enginePromise;
  await restoreSavedControls();

  if (SELF_CHECK) {
    const { runSelfCheck } = require('./src/selfcheck');
    await runSelfCheck({
      app,
      window: mainWindow,
      loaded: mainWindow.loadedPromise,
      engine,
      simulate: true,
      root: __dirname,
      shutdown,
    }).catch((err) => {
      log(`self-check crashed: ${err.stack || err.message}`);
      app.exit(2);
    });
  } else {
    powerMonitor.on('suspend', () => {
      log('system suspending: releasing fans to Auto');
      if (engine) engine.restoreAllAuto().catch((err) => log(`suspend restore failed: ${err.message}`));
    });
    powerMonitor.on('resume', async () => {
      log('system resumed: refreshing readings and restoring controls');
      if (!engine || quitting) return;
      try {
        await engine.poll();
        await restoreSavedControls();
      } catch (err) {
        log(`resume restore failed: ${err.message}`);
      }
    });
  }
  });
}

app.on('window-all-closed', () => {
  shutdown('all windows closed');
});

app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  shutdown('before-quit');
});

process.on('uncaughtException', (err) => {
  log(`uncaught exception: ${err.stack || err.message}`);
  if (engine) {
    engine.restoreAllAuto().catch(() => {}).finally(() => app.exit(1));
  } else {
    app.exit(1);
  }
});
