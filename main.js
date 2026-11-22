'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeImage, Tray, Menu } = require('electron');
const { Engine } = require('./src/engine');
const { HardwareLink } = require('./src/smc/hardware-link');
const { SimulatorLink } = require('./src/smc/simulator-link');
const { drawIcon } = require('./src/icon');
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

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function buildTrayMenu() {
  const snapshot = engine ? engine.snapshot() : { fans: [] };
  const fanItems = snapshot.fans.map((fan) => ({
    label: `${fan.name}: ${fan.actual ?? '—'} RPM`,
    enabled: false,
  }));
  return Menu.buildFromTemplate([
    { label: 'Show MacToFan', click: showWindow },
    ...(fanItems.length ? [{ type: 'separator' }, ...fanItems] : []),
    { type: 'separator' },
    { label: 'Quit', click: () => shutdown('tray menu') },
  ]);
}

function createTray() {
  const image = nativeImage.createFromBuffer(drawIcon(16, 'colour'));
  if (!image) return;
  tray = new Tray(image);
  tray.setToolTip('MacToFan');
  tray.on('click', showWindow);
  tray.on('right-click', () => {
    if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
  });
  tray.setContextMenu(buildTrayMenu());
}

function createEngine() {
  const link = SIMULATE ? new SimulatorLink() : new HardwareLink();
  return new Engine({ link, pollMs: 1000, logger: log });
}

function registerIpc() {
  ipcMain.handle('engine:snapshot', () => (engine ? engine.snapshot() : null));
  ipcMain.handle('engine:auto', (_event, index) => engine.setAuto(index));
  ipcMain.handle('engine:constant', (_event, index, rpm) => engine.setConstant(index, rpm));
  ipcMain.handle('engine:sensor', (_event, index, key, start, maxTemp) =>
    engine.setSensorMode(index, key, start, maxTemp)
  );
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
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('engine:update', snapshot);
    }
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
