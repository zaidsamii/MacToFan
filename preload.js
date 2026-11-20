'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('smr', {
  getSnapshot: () => ipcRenderer.invoke('engine:snapshot'),
  setAuto: (index) => ipcRenderer.invoke('engine:auto', index),
  setConstant: (index, rpm) => ipcRenderer.invoke('engine:constant', index, rpm),
  setSensor: (index, key, start, maxTemp) => ipcRenderer.invoke('engine:sensor', index, key, start, maxTemp),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  version: () => ipcRenderer.invoke('app:version'),
  onUpdate: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('engine:update', listener);
    return () => ipcRenderer.removeListener('engine:update', listener);
  },
});
