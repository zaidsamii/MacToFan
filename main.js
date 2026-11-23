'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeImage, Tray, Menu } = require('electron');
const { Engine } = require('./src/engine');
const { HardwareLink } = require('./src/smc/hardware-link');
const { SimulatorLink } = require('./src/smc/simulator-link');
const { drawIcon } = require('./src/icon');
const presets = require('./src/presets');
const store = require('./src/store');

const args = process.argv.slice(1);
const SIMULATE = args.includes('--simulate');
const HIDDEN_START = args.includes('--hidden');

const WINDOW_WIDTH = 740;
const WINDOW_HEIGHT = 310;

let mainWindow = null;
let tray = null;
let engine = null;
let settings = store.load();
let lastCustomControls = Array.isArray(settings.custom) && settings.custom.length > 0 ? settings.custom : null;
let quitting = false;

app.disableHardwareAcceleration();

const LOG_FILE = path.join(os.tmpdir(), 'smcfanrepare', 'main.log');
let logDirReady = false;

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    if (!logDirReady) {
      fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
      logDirReady = true;
    }
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {
    // ignore
  }
  try {
    process.stdout.write(`[smcfanrepare] ${message}\n`);
  } catch {
    // ignore
  }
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
      backgroundThrottling: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    if (!HIDDEN_START) win.show();
  });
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
  return win;
}

function createEngine() {
  const link = SIMULATE ? new SimulatorLink() : new HardwareLink();
  return new Engine({ link, pollMs: 1000, logger: log });
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function buildTrayMenu() {
  const state = computePresetState();
  const snapshot = engine ? engine.snapshot() : { fans: [] };
  const fanItems = snapshot.fans.map((fan) => ({
    label: `${fan.name}: ${fan.actual ?? '—'} RPM`,
    enabled: false,
  }));
  const presetItems = state.presets.map((preset) => ({
    label: preset.name,
    type: 'radio',
    checked: preset.id === state.activeId,
    click: () => applyPresetById(preset.id).catch((err) => log(`tray preset failed: ${err.message}`)),
  }));
  return Menu.buildFromTemplate([
    { label: 'Show MacToFan', click: showWindow },
    ...(fanItems.length ? [{ type: 'separator' }, { label: 'Available fans:', enabled: false }, ...fanItems] : []),
    { type: 'separator' },
    { label: 'Fan presets:', enabled: false },
    ...presetItems,
    { type: 'separator' },
    { label: 'Quit', click: () => shutdown('tray menu') },
  ]);
}

function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  tray.setToolTip('MacToFan');
  tray.setContextMenu(buildTrayMenu());
}

function createTray() {
  const image = nativeImage.createFromBuffer(drawIcon(16, 'colour'));
  if (!image) return;
  tray = new Tray(image);
  tray.on('click', showWindow);
  tray.on('right-click', () => {
    if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
  });
  refreshTray();
}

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
  refreshTray();
  return broadcastSettings();
}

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
  for (const item of plan) {
    let result;
    if (item.mode === 'constant') result = await engine.setConstant(item.index, item.rpm);
    else if (item.mode === 'sensor') result = await engine.setSensorMode(item.index, item.sensor, item.start, item.maxTemp);
    else result = await engine.setAuto(item.index);
    if (!result || !result.ok) notes.push(result && result.error ? result.error : `fan ${item.index} refused the change`);
  }
  return notes;
}

async function applyPresetById(id) {
  if (id === 'custom') {
    if (!engine || engine.fans.length === 0) return { ok: false, error: 'There is no fan to control.' };
    const notes = lastCustomControls ? await applyControls(lastCustomControls) : [];
    settings.activePresetId = 'custom';
    persistPresets();
    return { ok: notes.length === 0, notes, state: computePresetState() };
  }
  const preset = findPreset(id);
  if (!preset) return { ok: false, error: 'That preset does not exist.' };
  if (!engine || engine.fans.length === 0) return { ok: false, error: 'There is no fan to control.' };
  const notes = await applyControls(presets.planFor(preset, engine.snapshot()));
  if (notes.length === 0) settings.activePresetId = preset.id;
  persistPresets();
  return { ok: notes.length === 0, notes, state: computePresetState() };
}

async function saveActivePreset() {
  const preset = findPreset(settings.activePresetId || 'auto');
  if (!preset) return { ok: false, needName: true, error: 'Choose a name for this preset.' };
  if (preset.builtin) return { ok: false, needName: true, error: `"${preset.name}" is built in and cannot be changed.` };
  preset.fans = currentControls();
  persistPresets();
  return { ok: true, state: computePresetState() };
}

async function savePresetAs(name) {
  const clean = presets.cleanName(name);
  if (!clean) return { ok: false, error: 'Enter a preset name.' };
  if (presets.nameTaken(presetList(), clean)) return { ok: false, error: `There is already a preset called "${clean}".` };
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
  if (presets.nameTaken(presetList(), clean, id)) return { ok: false, error: `There is already a preset called "${clean}".` };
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

function registerIpc() {
  ipcMain.handle('engine:snapshot', () => (engine ? engine.snapshot() : null));
  ipcMain.handle('engine:auto', async (_event, index) => {
    const result = await engine.setAuto(index);
    persistPresets();
    return result;
  });
  ipcMain.handle('engine:constant', async (_event, index, rpm) => {
    const result = await engine.setConstant(index, rpm);
    persistPresets();
    return result;
  });
  ipcMain.handle('engine:sensor', async (_event, index, key, start, maxTemp) => {
    const result = await engine.setSensorMode(index, key, start, maxTemp);
    persistPresets();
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
    if (tray && !tray.isDestroyed() && settings.tray && settings.tray.minimizeToTray) mainWindow.hide();
    else mainWindow.minimize();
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
    const reason = err.message;
    engine = new Engine({
      link: {
        name: 'offline',
        start: async () => {},
        read: async () => { throw new Error(reason); },
        write: async () => { throw new Error(reason); },
        stop: async () => {},
      },
      pollMs: 1000,
      logger: log,
    });
    engine.mode = 'monitor';
    engine.ready = true;
    engine.notice = `The fan chip could not be opened (${reason}). Monitoring only; no fan or sensor data is available.`;
  }
  engine.on('update', (snapshot) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('engine:update', snapshot);
    maybeSendPresets();
  });
}

async function shutdown(reason) {
  if (quitting) return;
  quitting = true;
  log(`shutting down (${reason})`);
  if (engine) {
    try {
      await engine.shutdown();
    } catch (err) {
      log(`shutdown error: ${err.message}`);
    }
  }
  app.quit();
}

app.whenReady().then(async () => {
  mainWindow = createWindow();
  registerIpc();
  createTray();
  await startEngine();
});

app.on('window-all-closed', () => shutdown('all windows closed'));
app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  shutdown('before-quit');
});
