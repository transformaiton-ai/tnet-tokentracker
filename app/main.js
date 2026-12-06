'use strict';
const {
  app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage, screen, shell, net, powerMonitor, powerSaveBlocker, globalShortcut,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { fetchUsage } = require('./lib/usage');
const { SessionMonitor, transcriptEnd } = require('./lib/sessions');
const resume = require('./lib/resume');
const { History } = require('./lib/history');
const { ResetWatch } = require('./lib/reset');

const ICON_PNG = path.join(__dirname, 'assets', 'icon.png');
const ICON_ICO = path.join(__dirname, 'assets', 'icon.ico');
const HOTKEY = 'CommandOrControl+Alt+U';

// TNet TokenTracker: a free tool from Transformaiton.net (see tnet.js)
const tnet = require('./tnet').init({
  id: 'tnet-tokentracker',
  name: 'TNet TokenTracker',
  description: 'Claude usage and Claude Code session alerts',
  icon: { ico: ICON_ICO, png: ICON_PNG },
});
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// ---------------------------------------------------------------- settings --
const DEFAULTS = {
  position: null,
  compact: false,
  showMode: 'left', // big number shows % left (or % used)
  pollMinutes: 5,
  notifyDone: true,
  doneMinSeconds: 30, // only announce turns that ran at least this long
  notifyWaiting: true,
  notifyUsage: true,
  sound: true,
  volume: 0.7,
  remindMinutes: 10, // repeat the alert while a session keeps waiting (0 = off)
  alwaysOnTop: true,
  opacity: 1,
  launchAtLogin: true, // an always-on widget: starts with the computer unless turned off in the tray menu
  showIdle: true,
  showAlo: true, // ALO, our mascot, reacts to how much is left
  bigCountdown: true, // when you're out: a big countdown to the reset, with a 10-to-0 launch at the end
  celebrateReset: true, // a loud party (fanfare, fireworks, notification) the moment you can work again
  compactSize: 1.25, // mini view zoom
  panelSize: 1, // full view zoom
  autoResume: [], // sessions ticked "Resume automatically": { id, cwd, name, folder, app, transcript, armedAt }
  resumeAll: false, // resume every session a limit stops, ticked or not
  keepAwake: true, // keep the computer from sleeping while a job waits to be resumed
  resumeTried: [], // limit stops already resumed (their transcript entry ids), so a restart never repeats one
  resumeTimes: {}, // session id -> when it was resumed (at most a few a day)
  armJobs: [], // background copies to tick as soon as they show up
  muted: [],
  pinned: [],
};
const SETTABLE = {
  compact: 'bool', showMode: ['left', 'used'], pollMinutes: [1, 2, 5, 10, 15], notifyDone: 'bool',
  doneMinSeconds: [0, 10, 30, 60, 180, 600], notifyWaiting: 'bool', notifyUsage: 'bool', sound: 'bool',
  volume: 'unit', remindMinutes: [0, 5, 10, 15, 30], alwaysOnTop: 'bool', opacity: 'opacity',
  launchAtLogin: 'bool', showIdle: 'bool', showAlo: 'bool', bigCountdown: 'bool', celebrateReset: 'bool',
  compactSize: [1, 1.25, 1.5, 2], panelSize: [1, 1.15, 1.3, 1.5], resumeAll: 'bool', keepAwake: 'bool',
};
const SIZES = { compactSize: [[1, 'Small'], [1.25, 'Medium'], [1.5, 'Large'], [2, 'Extra large']], panelSize: [[1, '100%'], [1.15, '115%'], [1.3, '130%'], [1.5, '150%']] };

let settings = { ...DEFAULTS };
let settingsFile;
let saveTimer = null;

function loadSettings() {
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  try {
    const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8').replace(/^\uFEFF/, ''));
    settings = { ...DEFAULTS, ...s };
  } catch {
    settings = { ...DEFAULTS };
  }
  if (!Array.isArray(settings.muted)) settings.muted = [];
  if (!Array.isArray(settings.pinned)) settings.pinned = [];
  if (!Array.isArray(settings.autoResume)) settings.autoResume = [];
  settings.autoResume = settings.autoResume.filter((e) => e && typeof e.id === 'string' && /^[0-9a-f-]{8,}$/i.test(e.id));
  if (!Array.isArray(settings.resumeTried)) settings.resumeTried = [];
  if (!settings.resumeTimes || typeof settings.resumeTimes !== 'object') settings.resumeTimes = {};
  if (!Array.isArray(settings.armJobs)) settings.armJobs = [];
}

function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    } catch (e) {
      log('settings save failed', e.message);
    }
  }, 300);
}

function validSetting(key, v) {
  const rule = SETTABLE[key];
  if (!rule) return undefined;
  if (rule === 'bool') return typeof v === 'boolean' ? v : undefined;
  if (rule === 'unit') return typeof v === 'number' && v >= 0 && v <= 1 ? v : undefined;
  if (rule === 'opacity') return typeof v === 'number' && v >= 0.4 && v <= 1 ? v : undefined;
  if (Array.isArray(rule)) return rule.includes(v) ? v : undefined;
  return undefined;
}

function setSetting(key, value) {
  const v = validSetting(key, value);
  if (v === undefined) return;
  settings[key] = v;
  saveSettings();
  if (key === 'alwaysOnTop' && win) win.setAlwaysOnTop(v, 'floating');
  if (key === 'opacity' && win) win.setOpacity(v);
  if (key === 'launchAtLogin') tnet.setAutostart(v);
  if (key === 'pollMinutes') scheduleUsage();
  if (key === 'resumeAll' || key === 'keepAwake') resumeCheck('setting');
  push();
}

// --------------------------------------------------------------------- log --
let logFile;
function log(...a) {
  try {
    if (!logFile) logFile = path.join(app.getPath('userData'), 'tokentracker.log');
    const st = fs.existsSync(logFile) ? fs.statSync(logFile) : null;
    if (st && st.size > 512 * 1024) fs.renameSync(logFile, logFile + '.old');
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${a.join(' ')}\n`);
  } catch {}
}

// ------------------------------------------------------------------ format --
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function fmtReset(iso) {
  if (!iso) return '';
  const t = Math.round(Date.parse(iso) / 60000) * 60000;
  const sameDay = new Date(t).toDateString() === new Date().toDateString();
  return sameDay ? fmtTime(t) : `${new Date(t).toLocaleDateString([], { weekday: 'short' })} ${fmtTime(t)}`;
}
function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
const LIMIT_NAMES = { session: 'Session', weekly_all: 'Weekly', weekly_opus: 'Weekly Opus', weekly_sonnet: 'Weekly Sonnet' };
const limitName = (l) => LIMIT_NAMES[l.kind] || l.kind.replace(/_/g, ' ');
const minuteOf = (iso) => (iso ? Math.round(Date.parse(iso) / 60000) : 0);

// ------------------------------------------------------------------- state --
let win = null;
let tray = null;
let quitting = false;
let history;
const monitor = new SessionMonitor();
const state = { usage: null, usageError: null, projection: {}, lastFetch: 0, nextFetchAt: 0, fetching: false };

let pushTimer = null;
function push() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (win && !win.isDestroyed()) win.webContents.send('state', snapshot());
    updateTray();
  }, 120);
}

function snapshot() {
  const pub = {};
  for (const k of Object.keys(SETTABLE)) pub[k] = settings[k];
  return {
    usage: state.usage,
    usageError: state.usageError,
    projection: state.projection,
    lastFetch: state.lastFetch,
    nextFetchAt: state.nextFetchAt,
    fetching: state.fetching,
    outUntil: resetWatch.until, // out of Claude until then (0 = not out)
    sessions: monitor.list().map((s) => ({
      ...s, transcript: undefined, muted: settings.muted.includes(s.id), pinned: settings.pinned.includes(s.id), armed: isArmed(s.id),
      resumed: !!(s.limit && settings.resumeTried.includes(s.limit.uuid)), // ALO already resumed this stop
    })),
    resume: { pending: resumeState.pending, recent: resumeState.recent.slice(0, 6), claude: resumeState.claude, all: settings.resumeAll },
    settings: pub,
    hotkey: process.platform === 'darwin' ? 'Cmd+Option+U' : 'Ctrl+Alt+U',
  };
}

// ------------------------------------------------------------------- usage --
let usageTimer = null;
let backoffMs = 0;
const alerted = new Set();
let alertsPrimed = false;

async function pollUsage(reason) {
  if (state.fetching) return;
  state.fetching = true;
  push();
  try {
    const u = await fetchUsage((url, opts) => net.fetch(url, opts));
    state.usage = u;
    state.usageError = null;
    backoffMs = 0;
    history.add(u);
    state.projection = history.project(u);
    checkUsageAlerts(u);
    resetWatch.update(u);
    state.usageOkAt = Date.now();
  } catch (e) {
    state.usageError = { code: e.code || 'ERROR', message: e.message, at: Date.now() };
    if (e.code === 'RATE_LIMIT') backoffMs = e.retryAfterMs || Math.min((backoffMs || 2 * 60e3) * 2, 30 * 60e3);
    log('usage', reason, e.code || '', e.message);
  } finally {
    state.fetching = false;
    state.lastFetch = Date.now();
    scheduleUsage();
    push();
    resumeCheck('usage');
  }
}

function scheduleUsage() {
  clearTimeout(usageTimer);
  const ms = Math.max(60e3, settings.pollMinutes * 60e3, backoffMs);
  state.nextFetchAt = Date.now() + ms;
  usageTimer = setTimeout(() => pollUsage('timer'), ms);
}

function checkUsageAlerts(u) {
  let top = null;
  for (const l of u.limits) {
    if (l.kind !== 'session' && l.group !== 'weekly') continue;
    for (const th of [80, 95, 100]) {
      const key = `${l.kind}|${minuteOf(l.resetsAt)}|${th}`;
      if (l.percent >= th && !alerted.has(key)) {
        alerted.add(key);
        if (!top || th > top.th) top = { l, th };
      }
    }
  }
  if (top && alertsPrimed && settings.notifyUsage) {
    const { l, th } = top;
    sound('alert');
    notify({
      title: th >= 100 ? `${limitName(l)} limit reached` : `${limitName(l)} usage at ${l.percent}%`,
      body: l.resetsAt ? `Resets ${fmtReset(l.resetsAt)} (in ${fmtDur(Date.parse(l.resetsAt) - Date.now())})` : '',
    });
  }
  alertsPrimed = true;
}

// ------------------------------------------------- the limit has reset --
const resetWatch = new ResetWatch((reason) => {
  log('limit reset', reason);
  party();
  // the bars still show 100% until the next check; look again once Anthropic has caught up
  if (reason === 'reset') setTimeout(() => pollUsage('after-reset'), 40e3);
  push();
});

// ------------------------------------------------ resume automatically --
// A session ticked "Resume automatically" that a usage limit stopped is continued once the limit
// has reset, with `claude --bg --resume <id> "Resume your work…"` (see lib/resume.js).
const resumeState = { pending: [], recent: [], claude: null, busy: false, failedAt: new Map() };
let awakeId = null;

const isArmed = (id) => settings.autoResume.some((e) => e.id === id);
const entryOf = (s) => ({ id: s.id, cwd: s.cwd, name: s.name, folder: s.folder, app: s.app, transcript: s.transcript || null, armedAt: Date.now() });

function toggleResume(id) {
  const i = settings.autoResume.findIndex((e) => e.id === id);
  if (i >= 0) settings.autoResume.splice(i, 1);
  else {
    const s = monitor.get(id);
    if (!s) return;
    settings.autoResume.push(entryOf(s));
    if (settings.autoResume.length > 100) settings.autoResume.splice(0, settings.autoResume.length - 100);
  }
  saveSettings();
  push();
  resumeCheck('tick');
}

function keepAwake(on) {
  on = on && settings.keepAwake;
  if (on && awakeId === null) {
    awakeId = powerSaveBlocker.start('prevent-app-suspension');
    log('keep awake: on');
  } else if (!on && awakeId !== null) {
    powerSaveBlocker.stop(awakeId);
    awakeId = null;
    log('keep awake: off');
  }
}

async function resumeCheck(reason) {
  if (resumeState.busy || !history) return;
  resumeState.busy = true;
  try {
    await resumeCheckNow(reason);
  } catch (e) {
    log('resume check', e.message);
  } finally {
    resumeState.busy = false;
  }
}

async function resumeCheckNow() {
  const now = Date.now();
  const live = new Map(monitor.list().map((s) => [s.id, s]));
  let changed = false;

  // a background copy we started: tick it too, so it carries on if it hits a limit again
  for (const s of live.values()) {
    const j = s.jobId ? settings.armJobs.indexOf(s.jobId) : -1;
    if (j >= 0) {
      settings.armJobs.splice(j, 1);
      if (!isArmed(s.id)) settings.autoResume.push(entryOf(s));
      changed = true;
    }
  }

  const cands = [];
  for (const e of settings.autoResume.slice()) {
    const s = live.get(e.id);
    if (s) {
      if (s.transcript && e.transcript !== s.transcript) changed = true;
      Object.assign(e, { cwd: s.cwd || e.cwd, name: s.name, folder: s.folder, app: s.app, transcript: s.transcript || e.transcript });
      if (s.state === 'idle' && s.limit) cands.push({ e, limit: s.limit, open: true });
      continue;
    }
    // the window is closed: read how the conversation ends
    let limit = null;
    try {
      if (e.transcript) limit = (await transcriptEnd(e.transcript)).limit;
    } catch {}
    if (limit && !settings.resumeTried.includes(limit.uuid)) cands.push({ e, limit, open: false });
    else if (now - (e.armedAt || 0) > 10 * 60e3) {
      // closed, and nothing left to resume (it finished, or ALO already resumed it)
      settings.autoResume.splice(settings.autoResume.indexOf(e), 1);
      changed = true;
    }
  }
  if (settings.resumeAll) {
    for (const s of live.values()) if (s.state === 'idle' && s.limit && !isArmed(s.id)) cands.push({ e: entryOf(s), limit: s.limit, open: true });
  }

  const tried = new Set(settings.resumeTried);
  const usageFailing = !!state.usageError;
  const pending = [];
  for (const c of cands) {
    const w = resume.whenDue(c.limit, {
      now, blockedUntil: resetWatch.until || 0, usageAt: state.usageOkAt || 0, usageFailing, tried, recent: settings.resumeTimes[c.e.id] || [],
    });
    const failed = resumeState.failedAt.get(c.limit.uuid);
    if (w.due && failed && now - failed < resume.RETRY_MS) w.due = false;
    if (w.due) {
      await resumeOne(c);
      changed = true;
    } else if (w.why !== 'already resumed' && w.why !== 'resumed too often today') {
      pending.push({ id: c.e.id, name: c.e.name, folder: c.e.folder, app: c.e.app, open: c.open, at: w.at || 0, limit: c.limit.text, kind: c.limit.type });
      if (w.why === 'waiting for fresh usage' && now - (state.lastFetch || 0) > 45e3) pollUsage('resume');
    }
  }
  pending.sort((a, b) => (a.at || 9e15) - (b.at || 9e15));
  if (JSON.stringify(pending) !== JSON.stringify(resumeState.pending)) changed = true;
  resumeState.pending = pending;
  keepAwake(pending.length > 0);
  if (changed) {
    saveSettings();
    push();
  }
}

async function resumeOne({ e, limit, open }) {
  const now = Date.now();
  settings.resumeTried.push(limit.uuid);
  if (settings.resumeTried.length > 300) settings.resumeTried.splice(0, settings.resumeTried.length - 300);
  settings.resumeTimes[e.id] = [...(settings.resumeTimes[e.id] || []).filter((t) => now - t < 24 * 3600e3), now];
  saveSettings();
  log('resume', e.id.slice(0, 8), open ? 'open' : 'closed', limit.type || '');
  const r = await resume.resumeInBackground({ id: e.id, cwd: e.cwd });
  log('resume result', r.ok ? 'ok' : r.error, r.jobId || '', r.copy ? 'copy' : '', r.ok ? '' : (r.output || '').replace(/\s+/g, ' ').slice(-300));
  const rec = { id: e.id, name: e.name, folder: e.folder, at: now, ok: r.ok, jobId: r.jobId || null, copy: !!r.copy, error: r.ok ? null : r.error };
  resumeState.recent.unshift(rec);
  resumeState.recent.length = Math.min(resumeState.recent.length, 20);
  if (r.ok) {
    if (r.copy && r.jobId) settings.armJobs.push(r.jobId);
    sound('done');
    if (win && !win.isDestroyed()) win.webContents.send('resumed', rec);
    notify({
      title: `▶ Resumed: ${e.name}`,
      body: `ALO restarted it ${r.copy ? 'in a background copy (its window was still open)' : 'in the background'} · ${e.folder}\nClick to watch it work.`,
      jobId: r.jobId,
      cwd: e.cwd,
    });
  } else {
    if (r.error === 'NO_CLAUDE') resume.forgetClaude();
    if (['TIMEOUT', 'FAILED', 'SPAWN'].includes(r.error)) {
      // maybe a hiccup: try this stop again in a while (at most a few times a day)
      settings.resumeTried = settings.resumeTried.filter((u) => u !== limit.uuid);
      resumeState.failedAt.set(limit.uuid, now);
    }
    sound('alert');
    notify({ title: `Couldn't resume ${e.name}`, body: resume.ERRORS[r.error] || r.error, sticky: true });
  }
  saveSettings();
}

function party() {
  if (!settings.celebrateReset) return;
  if (win && !win.isDestroyed()) win.webContents.send('celebrate', settings.volume);
  notify({ title: "🎉 You're back! Claude is ready", body: 'Your usage limit has reset. Time to get back to work.' });
}

// ---------------------------------------------------------- notifications --
const liveNotes = new Set();
function notify({ title, body, sessionId, sticky, jobId, cwd }) {
  if (!Notification.isSupported()) return;
  try {
    const n = new Notification({ title, body, icon: ICON_PNG, silent: true, timeoutType: sticky ? 'never' : 'default' });
    n.on('click', () => (jobId ? resume.attachInTerminal(jobId, cwd) : sessionId ? openSession(sessionId) : showWindow()));
    n.on('close', () => liveNotes.delete(n));
    liveNotes.add(n);
    n.show();
    if (liveNotes.size > 20) liveNotes.delete(liveNotes.values().next().value);
  } catch (e) {
    log('notify failed', e.message);
  }
}

function sound(kind) {
  if (!settings.sound || !win || win.isDestroyed()) return;
  win.webContents.send('sound', kind, settings.volume);
}

const isMuted = (id) => settings.muted.includes(id);
const lastAlertAt = new Map();

monitor.on('change', push);
monitor.on('error', (e) => log('monitor', e.message));

monitor.on('done', (s) => {
  if (Date.now() - state.lastFetch > 60e3) pollUsage('turn-done');
  if (!settings.notifyDone || isMuted(s.id)) return;
  if ((s.lastTurnMs || 0) < settings.doneMinSeconds * 1000) return;
  monitor.markUnseen(s.id, 'done');
  sound('done');
  const took = s.lastTurnMs ? ` · took ${fmtDur(s.lastTurnMs)}` : '';
  notify({
    title: `✅ Done: ${s.name}`,
    body: `${s.folder} · ${s.app}${took}${s.lastText ? '\n' + s.lastText : ''}`,
    sessionId: s.id,
  });
});

monitor.on('waiting', (s) => {
  if (s.waitingFor === 'dialog open') return; // a dialog you opened yourself
  monitor.markUnseen(s.id, 'waiting');
  if (!settings.notifyWaiting || isMuted(s.id)) return;
  lastAlertAt.set(s.id, Date.now());
  sound('waiting');
  notify({
    title: `🔔 ${s.name} needs you`,
    body: `${s.waitingLabel || 'Waiting for your input'}\n${s.folder} · ${s.app}`,
    sessionId: s.id,
    sticky: true,
  });
});

function remindTick() {
  if (!settings.remindMinutes || !settings.notifyWaiting) return;
  const now = Date.now();
  for (const s of monitor.list()) {
    if (s.state !== 'waiting' || s.unseen !== 'waiting' || isMuted(s.id)) continue;
    const last = lastAlertAt.get(s.id) || 0;
    if (now - last < settings.remindMinutes * 60e3) continue;
    lastAlertAt.set(s.id, now);
    sound('waiting');
    notify({
      title: `⏳ Still waiting: ${s.name}`,
      body: `${s.waitingLabel || 'Waiting for your input'} · ${s.folder}`,
      sessionId: s.id,
      sticky: true,
    });
  }
}

// -------------------------------------------------------- open a session --
function openFolder(id) {
  const s = monitor.get(id);
  if (s && s.cwd) shell.openPath(s.cwd);
}

function focusProcessWindow(pid) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(false);
    const ps = `$p=${Number(pid)}; for($i=0;$i -lt 10 -and $p;$i++){ $pr=Get-Process -Id $p -ErrorAction SilentlyContinue; if($pr -and $pr.MainWindowHandle -ne 0){ $null=(New-Object -ComObject WScript.Shell).AppActivate($pr.Id); exit 0 }; $p=(Get-CimInstance Win32_Process -Filter "ProcessId=$p" -ErrorAction SilentlyContinue).ParentProcessId }; exit 1`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 8000 }, (err) => resolve(!err));
  });
}

function openSession(id) {
  const s = monitor.get(id);
  if (!s) return showWindow();
  monitor.ack(id);
  if (s.jobId) {
    // a background session (for example one ALO resumed): open it in a terminal
    resume.attachInTerminal(s.jobId, s.cwd).then((ok) => {
      if (!ok) openFolder(id);
    });
    return;
  }
  if (s.entrypoint === 'claude-desktop' && s.hostSessionId && /^local_[\w-]+$/.test(s.hostSessionId)) {
    shell.openExternal(`claude://code/needs-input?session=${encodeURIComponent(s.hostSessionId)}`).catch(() => openFolder(id));
    return;
  }
  if (s.entrypoint === 'claude-vscode' && s.cwd) {
    shell.openExternal('vscode://file/' + encodeURI(s.cwd.replace(/\\/g, '/'))).catch(() => openFolder(id));
    return;
  }
  focusProcessWindow(s.pid).then((ok) => {
    if (!ok) openFolder(id);
  });
}

// ------------------------------------------------------------------ window --
function workAreaFor(b) {
  return screen.getDisplayMatching(b).workArea;
}

function validPosition(p) {
  if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return null;
  const ok = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return p.x >= a.x - 40 && p.y >= a.y - 10 && p.x < a.x + a.width - 60 && p.y < a.y + a.height - 40;
  });
  return ok ? p : null;
}

function clampToScreen(b) {
  const a = workAreaFor(b);
  b.x = Math.min(Math.max(b.x, a.x), a.x + a.width - b.width);
  b.y = Math.min(Math.max(b.y, a.y), a.y + a.height - b.height);
  return b;
}

function createWindow() {
  const pos = validPosition(settings.position);
  const W = 340;
  const H = 260;
  let x;
  let y;
  if (pos) ({ x, y } = pos);
  else {
    const a = screen.getPrimaryDisplay().workArea;
    x = a.x + a.width - W - 18;
    y = a.y + 18;
  }
  win = new BrowserWindow({
    x, y, width: W, height: H,
    frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: settings.alwaysOnTop, show: false, hasShadow: false, backgroundColor: '#00000000',
    title: tnet.name, icon: ICON_PNG,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      backgroundThrottling: false, spellcheck: false,
    },
  });
  if (settings.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
  win.setOpacity(settings.opacity);
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.showInactive());
  win.on('moved', savePosition);
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
      updateTray();
    }
  });
  win.webContents.on('console-message', (e) => {
    const level = e.level ?? e.params?.level;
    if (level === 'error' || level === 'warning' || level >= 2) log('renderer', e.message ?? e.params?.message ?? '');
  });
  // Ctrl + wheel: the page normally catches it and changes the widget's size setting; if the wheel
  // reaches Electron instead, do the same here (never zoom the page itself: the window is sized to it)
  win.webContents.on('zoom-changed', (_e, dir) => win.webContents.send('size-step', dir === 'in' ? 1 : -1));
  win.webContents.on('render-process-gone', (_e, d) => log('renderer gone', d && d.reason));
  tnet.guardWindow(win); // Help and "by Transformaiton" open in the browser; nothing else can navigate
}

let moveTimer = null;
function savePosition() {
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    const [px, py] = win.getPosition();
    settings.position = { x: px, y: py };
    saveSettings();
  }, 400);
}

// The widget moves itself instead of using a native drag area: Windows keeps a double-click on a
// drag area for itself, and a double-click is how you switch views. While the button is down the
// window follows the mouse.
let drag = null;
function dragStart() {
  if (!win || win.isDestroyed()) return;
  dragEnd();
  const c = screen.getCursorScreenPoint();
  const b = win.getBounds();
  drag = { cx: c.x, cy: c.y, x: b.x, y: b.y, w: b.width, h: b.height, moved: false, until: Date.now() + 120e3 };
  drag.timer = setInterval(() => {
    if (!drag || !win || win.isDestroyed() || Date.now() > drag.until) return dragEnd();
    const p = screen.getCursorScreenPoint();
    const dx = p.x - drag.cx;
    const dy = p.y - drag.cy;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    drag.moved = true;
    // setBounds with the size, not setPosition: on scaled displays setPosition slowly changes the size
    win.setBounds({ x: drag.x + dx, y: drag.y + dy, width: drag.w, height: drag.h });
  }, 16);
}
function dragEnd() {
  if (!drag) return;
  clearInterval(drag.timer);
  const moved = drag.moved;
  drag = null;
  if (moved) savePosition();
}

function resizeTo(w, h) {
  if (!win || win.isDestroyed()) return;
  const W = Math.max(120, Math.min(1000, Math.ceil(w))); // the mini view at XL with every badge is ~700
  const H = Math.max(40, Math.min(1200, Math.ceil(h)));
  const b = win.getBounds();
  if (b.width === W && b.height === H) return;
  if (drag) {
    // resized mid-drag: keep following the mouse at the new size
    drag.w = W;
    drag.h = H;
    return win.setBounds({ x: b.x, y: b.y, width: W, height: H });
  }
  const a = workAreaFor(b);
  const nb = { x: b.x, y: b.y, width: W, height: H };
  // grow toward the screen centre so a widget parked in a corner stays put
  if (b.x + b.width / 2 > a.x + a.width / 2) nb.x = b.x + b.width - W;
  if (b.y + b.height / 2 > a.y + a.height / 2) nb.y = b.y + b.height - H;
  win.setBounds(clampToScreen(nb));
}

function toggleCompact() {
  setSetting('compact', !settings.compact);
}

function showWindow() {
  if (!win) return;
  if (!win.isVisible()) win.showInactive();
  win.moveTop();
  updateTray();
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible()) win.hide();
  else showWindow();
  updateTray();
}

// -------------------------------------------------------------------- tray --
function trayMenu() {
  const check = (label, key) => ({ label, type: 'checkbox', checked: !!settings[key], click: (i) => setSetting(key, i.checked) });
  return Menu.buildFromTemplate([
    { label: win && win.isVisible() ? 'Hide widget' : 'Show widget', accelerator: HOTKEY, click: toggleWindow },
    check('Compact view', 'compact'),
    {
      label: 'Size',
      submenu: [
        ...['compactSize', 'panelSize'].flatMap((key, i) => [
          ...(i ? [{ type: 'separator' }] : []),
          { label: key === 'compactSize' ? 'Mini view' : 'Full view', enabled: false },
          ...SIZES[key].map(([v, label]) => ({ label, type: 'radio', checked: settings[key] === v, click: () => setSetting(key, v) })),
        ]),
      ],
    },
    { label: 'Refresh usage now', click: () => pollUsage('manual') },
    { type: 'separator' },
    check('Sound alerts', 'sound'),
    check('Notify when a session finishes', 'notifyDone'),
    check('Notify when Claude needs you', 'notifyWaiting'),
    check('Usage limit warnings', 'notifyUsage'),
    check('Big countdown when you run out', 'bigCountdown'),
    check('Party when you can work again', 'celebrateReset'),
    check('Resume every session a limit stops', 'resumeAll'),
    check('Keep the computer awake while a job waits', 'keepAwake'),
    { type: 'separator' },
    check('Show ALO', 'showAlo'),
    check('Always on top', 'alwaysOnTop'),
    check(tnet.autostartLabel, 'launchAtLogin'),
    { label: 'Settings…', click: () => { showWindow(); win.webContents.send('view', 'settings'); } },
    { type: 'separator' },
    { label: 'Help', click: tnet.openHelp },
    { label: 'More free tools from Transformaiton', click: tnet.openTools },
    { type: 'separator' },
    { label: `Quit ${tnet.name}`, click: () => { quitting = true; app.quit(); } },
  ]);
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON_PNG).resize({ width: 16, height: 16 }));
  tray.setToolTip(tnet.name);
  tray.on('click', toggleWindow);
  tray.on('right-click', () => tray.popUpContextMenu(trayMenu()));
}

function updateTray() {
  if (!tray) return;
  const lines = [];
  const u = state.usage;
  if (u) {
    for (const l of u.limits.filter((x) => x.kind === 'session' || x.kind === 'weekly_all')) {
      const n = settings.showMode === 'used' ? `${l.percent}% used` : `${Math.max(0, 100 - l.percent)}% left`;
      lines.push(`${limitName(l)}: ${n}${l.resetsAt ? ` · ${fmtReset(l.resetsAt)}` : ''}`);
    }
  } else if (state.usageError) lines.push('Usage unavailable');
  if (resetWatch.until) lines.unshift(`Out of Claude · back ${fmtReset(new Date(resetWatch.until).toISOString())}`);
  if (resumeState.pending.length) lines.push(`${resumeState.pending.length} to resume automatically`);
  const ss = monitor.list();
  const working = ss.filter((s) => s.state === 'working').length;
  const waiting = ss.filter((s) => s.state === 'waiting').length;
  if (working || waiting) lines.push(`${working} working${waiting ? ` · ${waiting} need you` : ''}`);
  tray.setToolTip(`${tnet.name}\n${lines.join('\n')}`.slice(0, 127));
}

// --------------------------------------------------------------------- ipc --
function registerIpc() {
  ipcMain.on('ready', push);
  ipcMain.on('refresh', () => pollUsage('manual'));
  ipcMain.on('open-session', (_e, id) => openSession(String(id)));
  ipcMain.on('open-folder', (_e, id) => openFolder(String(id)));
  ipcMain.on('open-help', () => tnet.openHelp());
  ipcMain.on('ack', (_e, id) => monitor.ack(String(id)));
  const toggleList = (key, id) => {
    id = String(id);
    const list = settings[key];
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
    else list.push(id);
    if (list.length > 200) list.splice(0, list.length - 200);
    saveSettings();
    push();
  };
  ipcMain.on('toggle-mute', (_e, id) => toggleList('muted', id));
  ipcMain.on('toggle-pin', (_e, id) => toggleList('pinned', id));
  ipcMain.on('toggle-resume', (_e, id) => toggleResume(String(id)));
  ipcMain.on('open-resumed', (_e, jobId) => {
    const r = resumeState.recent.find((x) => x.jobId === String(jobId));
    if (r) resume.attachInTerminal(r.jobId, (settings.autoResume.find((e) => e.id === r.id) || {}).cwd);
  });
  ipcMain.on('set-setting', (_e, k, v) => setSetting(String(k), v));
  ipcMain.on('toggle-compact', toggleCompact);
  ipcMain.on('drag', (_e, on) => (on ? dragStart() : dragEnd()));
  ipcMain.on('resize', (_e, w, h) => resizeTo(Number(w), Number(h)));
  ipcMain.on('hide', () => {
    if (win) win.hide();
    updateTray();
  });
  ipcMain.on('quit', () => {
    quitting = true;
    app.quit();
  });
  ipcMain.on('tray-icon', (_e, imgs) => {
    if (!tray || !imgs || typeof imgs !== 'object') return;
    try {
      const img = nativeImage.createEmpty();
      for (const [scale, url] of Object.entries(imgs)) {
        if (typeof url === 'string' && url.startsWith('data:image/png;base64,')) img.addRepresentation({ scaleFactor: Number(scale), dataURL: url });
      }
      if (!img.isEmpty()) {
        tray.setImage(img);
        // keep a copy of the current tray image for troubleshooting
        const big = imgs[2] || Object.values(imgs).pop();
        fs.writeFile(path.join(app.getPath('userData'), 'tray-preview.png'), nativeImage.createFromDataURL(big).toPNG(), () => {});
      }
    } catch (e) {
      log('tray icon', e.message);
    }
  });
  ipcMain.on('test', (_e, kind) => {
    if (kind === 'done') {
      sound('done');
      notify({ title: '✅ Done: Example session', body: 'my-project · Desktop · took 12m 30s\nThis is what a finished-session alert looks like.' });
    } else if (kind === 'waiting') {
      sound('waiting');
      notify({ title: '🔔 Example session needs you', body: 'Needs your input\nmy-project · Terminal', sticky: false });
    } else if (kind === 'alert') {
      sound('alert');
      notify({ title: 'Session usage at 80%', body: 'This is what a usage-limit warning looks like.' });
    } else if (kind === 'celebrate') {
      // the end of the "Test the launch" countdown: the same party a real reset gets, even if it's switched off
      if (win && !win.isDestroyed()) win.webContents.send('celebrate', settings.volume);
      notify({ title: "🎉 You're back! Claude is ready", body: 'This is the party you get when your usage limit resets.' });
    }
  });
}

// -------------------------------------------------------------------- boot --
if (tnet.uninstalling) {
  // the installer started us only to remove the login item and Start Menu entry (tnet.js does it)
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    resetWatch.stop();
    keepAwake(false);
  });

  app.whenReady().then(() => {
    loadSettings();
    history = new History(path.join(app.getPath('userData'), 'usage-history.jsonl'));
    if (process.platform === 'darwin' && app.dock) app.dock.hide(); // a menu-bar widget, no Dock icon
    tnet.ensureShortcut();
    if (settings.launchAtLogin) tnet.setAutostart(true);
    createWindow();
    createTray();
    registerIpc();
    monitor.start(1500);
    pollUsage('startup');
    setInterval(remindTick, 30e3);
    setInterval(() => resumeCheck('timer'), 20e3);
    setTimeout(() => resumeCheck('startup'), 5000);
    resume.findClaude().then((p) => {
      resumeState.claude = !!p;
      log('claude command', p ? 'found' : 'not found');
      push();
    });
    setInterval(push, 30e3);
    powerMonitor.on('resume', () => setTimeout(() => pollUsage('resume'), 8000));
    monitor.on('done', () => setTimeout(() => resumeCheck('done'), 4000));
    screen.on('display-removed', () => {
      if (win && !validPosition({ x: win.getBounds().x, y: win.getBounds().y })) {
        const a = screen.getPrimaryDisplay().workArea;
        win.setPosition(a.x + a.width - win.getBounds().width - 18, a.y + 18);
      }
    });
    try {
      globalShortcut.register(HOTKEY, toggleWindow);
    } catch {}
  });
}

require('./updater.cjs').install(() => win, () => resumeState.busy)
