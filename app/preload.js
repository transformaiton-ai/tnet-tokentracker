'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pulse', {
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onSound: (cb) => ipcRenderer.on('sound', (_e, kind, volume) => cb(kind, volume)),
  onView: (cb) => ipcRenderer.on('view', (_e, v) => cb(v)),
  onCelebrate: (cb) => ipcRenderer.on('celebrate', (_e, volume) => cb(volume)),
  onSizeStep: (cb) => ipcRenderer.on('size-step', (_e, dir) => cb(dir)),
  ready: () => ipcRenderer.send('ready'),
  refresh: () => ipcRenderer.send('refresh'),
  openSession: (id) => ipcRenderer.send('open-session', id),
  openFolder: (id) => ipcRenderer.send('open-folder', id),
  ack: (id) => ipcRenderer.send('ack', id),
  toggleMute: (id) => ipcRenderer.send('toggle-mute', id),
  togglePin: (id) => ipcRenderer.send('toggle-pin', id),
  toggleResume: (id) => ipcRenderer.send('toggle-resume', id),
  onResumed: (cb) => ipcRenderer.on('resumed', (_e, r) => cb(r)),
  setSetting: (key, value) => ipcRenderer.send('set-setting', key, value),
  toggleCompact: () => ipcRenderer.send('toggle-compact'),
  drag: (on) => ipcRenderer.send('drag', !!on),
  resize: (w, h) => ipcRenderer.send('resize', w, h),
  hide: () => ipcRenderer.send('hide'),
  quit: () => ipcRenderer.send('quit'),
  setTrayIcon: (images) => ipcRenderer.send('tray-icon', images),
  test: (kind) => ipcRenderer.send('test', kind),
});
