'use strict';

const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const { Engine } = require('./src/engine');
const { HardwareLink } = require('./src/smc/hardware-link');
const { SimulatorLink } = require('./src/smc/simulator-link');
const { drawIcon } = require('./src/icon');

const args = process.argv.slice(1);
const SIMULATE = args.includes('--simulate');

const WINDOW_WIDTH = 740;
const WINDOW_HEIGHT = 310;

let mainWindow = null;
let engine = null;
let quitting = false;

app.disableHardwareAcceleration();

function log(message) {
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
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    mainWindow = null;
  });
  return win;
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
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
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
  await startEngine();
});

app.on('window-all-closed', () => shutdown('all windows closed'));
app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  shutdown('before-quit');
});
