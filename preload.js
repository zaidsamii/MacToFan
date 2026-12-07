'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// The window gets exactly these calls and nothing else: no Node, no file
// system, no device handle. Every control action goes through the engine.
contextBridge.exposeInMainWorld('smr', {
  getSnapshot: () => ipcRenderer.invoke('engine:snapshot'),
  setAuto: (index) => ipcRenderer.invoke('engine:auto', index),
  setConstant: (index, rpm) => ipcRenderer.invoke('engine:constant', index, rpm),
  setSensor: (index, key, start, maxTemp) => ipcRenderer.invoke('engine:sensor', index, key, start, maxTemp),
  updateSmartAuto: (patch) => ipcRenderer.invoke('smart-auto:update', patch),
  runSelfTest: () => ipcRenderer.invoke('engine:selftest'),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  presets: () => ipcRenderer.invoke('presets:state'),
  applyPreset: (id) => ipcRenderer.invoke('presets:apply', id),
  savePreset: () => ipcRenderer.invoke('presets:save'),
  savePresetAs: (name) => ipcRenderer.invoke('presets:save-as', name),
  renamePreset: (id, name) => ipcRenderer.invoke('presets:rename', id, name),
  deletePreset: (id) => ipcRenderer.invoke('presets:delete', id),
  discardPreset: () => ipcRenderer.invoke('presets:discard'),
  version: () => ipcRenderer.invoke('app:version'),
  settingsPath: () => ipcRenderer.invoke('app:settings-path'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  onUpdate: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('engine:update', listener);
    return () => ipcRenderer.removeListener('engine:update', listener);
  },
  onPresets: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('presets:update', listener);
    return () => ipcRenderer.removeListener('presets:update', listener);
  },
  onSettings: (callback) => {
    const listener = (_event, settings) => callback(settings);
    ipcRenderer.on('settings:update', listener);
    return () => ipcRenderer.removeListener('settings:update', listener);
  },
});
