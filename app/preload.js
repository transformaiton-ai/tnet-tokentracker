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

// This isolated preload owns the button. Page scripts never supply a download URL.
window.addEventListener('DOMContentLoaded', () => {
  const footer = document.querySelector('footer.tnet,footer')
  if (!footer || footer.querySelector('#tnet-update')) return
  const button = document.createElement('button')
  button.id = 'tnet-update'
  button.type = 'button'
  button.textContent = 'UPDATE'
  button.title = 'Check GitHub for a newer version'
  button.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;flex:none;white-space:nowrap;cursor:pointer;app-region:no-drag;-webkit-app-region:no-drag;background:#8fe3f2;color:#1e1b3a;border:1px solid #1e1b3a;border-radius:7px;font:700 10px/1.2 system-ui;letter-spacing:.04em;padding:3px 7px;min-height:20px;width:auto;height:auto'
  footer.insertBefore(button,footer.lastElementChild)
  let checking = false
  async function check(manual) {
    if (checking) return
    checking = true
    const previous = button.textContent
    if (manual) {
      button.disabled = true
      button.textContent = 'Checking…'
    }
    try {
      const version = await ipcRenderer.invoke('tnet:update', manual)
      button.textContent = version ? '↑ UPDATE' : 'UPDATE'
      button.title = version ? 'Install version ' + version : 'Check GitHub for a newer version'
      button.style.background = version ? '#ffd23f' : '#8fe3f2'
    } catch {
      button.textContent = previous
    } finally {
      button.disabled = false
      checking = false
    }
  }
  button.addEventListener('click', () => check(true))
  setTimeout(() => check(false), 12000)
  setInterval(() => check(false), 86400000)
})
