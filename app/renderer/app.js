'use strict';
/* global pulse */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let S = null; // latest state from the main process
let view = 'main';
let showAllIdle = false;

// ------------------------------------------------------------------ format --
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function fmtReset(ms) {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtTime(ms);
  const tomorrow = new Date(now.getTime() + 864e5);
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${fmtTime(ms)}`;
  return `${d.toLocaleDateString([], { weekday: 'short' })} ${fmtTime(ms)}`;
}
function fmtSpan(ms) {
  if (ms <= 0) return 'now';
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}
const fmtAgo = (ms) => (Date.now() - ms < 45e3 ? 'just now' : `${fmtSpan(Date.now() - ms)} ago`);

const LIMITS = {
  session: ['Session', '5-hour window'],
  weekly_all: ['Week', 'all models'],
  weekly_opus: ['Week', 'Opus'],
  weekly_sonnet: ['Week', 'Sonnet'],
};
const limitMeta = (l) => LIMITS[l.kind] || [l.kind.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()), l.group || ''];
const sev = (p) => (p >= 90 ? 'crit' : p >= 75 ? 'warn' : 'ok');
// the server's reset stamp drifts by a second between calls (4:59:59 vs 5:00:00)
const resetMs = (l) => (l && l.resetsAt ? Math.round(Date.parse(l.resetsAt) / 60000) * 60000 : null);
const visibleLimits = (u) => (u ? u.limits.filter((l) => l.kind === 'session' || l.group === 'weekly' || l.kind.startsWith('weekly')) : []);

const APP_ICONS = {
  Desktop: '<svg class="ico" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  'VS Code': '<svg class="ico" viewBox="0 0 24 24"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/></svg>',
  Terminal: '<svg class="ico" viewBox="0 0 24 24"><path d="M5 7l5 5-5 5M12 17h7"/></svg>',
};
const SVG = {
  pin: '<svg viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4H6l4-4z"/></svg>',
  bell: '<svg viewBox="0 0 24 24"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
  bellOff: '<svg viewBox="0 0 24 24"><path d="M8.7 3A6 6 0 0 1 18 8c0 2.7.4 4.6 1 6"/><path d="M17 17H3s3-2 3-9c0-.7.1-1.4.4-2"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><path d="M2 2l20 20"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
};

// ------------------------------------------------------------------ render --
function render() {
  if (!S) return;
  const compact = !!S.settings.compact;
  $('#panel').hidden = compact;
  $('#compact').hidden = !compact;
  if (compact) renderCompact();
  else {
    $('#mainView').hidden = view !== 'main';
    $('#settingsView').hidden = view !== 'settings';
    renderHeader();
    if (view === 'main') {
      renderUsage();
      renderPace();
      renderSessions();
    } else renderSettings();
  }
  const anyWait = S.sessions.some((s) => s.state === 'waiting' && s.unseen === 'waiting' && !s.muted);
  const anyDone = S.sessions.some((s) => s.unseen === 'done');
  $('#panel').classList.toggle('alert-wait', anyWait);
  $('#panel').classList.toggle('alert-done', !anyWait && anyDone);
  $('#compact').classList.toggle('alert-wait', anyWait);
  tick();
  updateTrayIcon();
  requestAnimationFrame(reportSize);
}

function renderHeader() {
  const plan = S.usage && S.usage.plan;
  $('#plan').hidden = !plan;
  $('#plan').textContent = plan || '';
  $('#btnRefresh').classList.toggle('spin', !!S.fetching);
}

function renderUsage() {
  const el = $('#usage');
  const u = S.usage;
  if (!u) {
    if (S.usageError) {
      el.innerHTML = `<div class="state-card"><b>Can't read your usage yet</b>${esc(S.usageError.message)}<br><button class="btn" data-retry>Try again</button></div>`;
    } else el.innerHTML = '<div class="skel"></div><div class="skel"></div>';
    return;
  }
  const lims = visibleLimits(u);
  if (!lims.length) {
    el.innerHTML = '<div class="state-card"><b>No plan limits reported</b>Your account did not return session or weekly limits.</div>';
    return;
  }
  const mode = S.settings.showMode;
  const html = lims.map((l) => {
    const [name, sub] = limitMeta(l);
    const used = Math.max(0, Math.min(100, l.percent));
    const left = 100 - used;
    const big = mode === 'used' ? `${used}%<small> used</small>` : `${left}%<small> left</small>`;
    const small = mode === 'used' ? `${left}% left` : `${used}% used`;
    const w = Math.max(used > 0 ? 1.5 : 0, Math.min(100, l.precise ?? used));
    return `<div class="lim ${sev(used)}" title="Click to switch between % left and % used">
      <div class="lim-top"><span class="lim-name">${esc(name)}</span><span class="lim-sub">${esc(sub)}</span><span class="lim-big">${big}</span></div>
      <div class="bar"><i style="width:${w}%"></i></div>
      <div class="lim-bot"><span>${small}</span><span class="reset" data-reset="${resetMs(l) || ''}"></span></div>
    </div>`;
  }).join('');
  if (el.dataset.html !== html) {
    el.innerHTML = html;
    el.dataset.html = html;
  }
}

function renderPace() {
  const el = $('#pace');
  const p = S.projection || {};
  const ps = p.session;
  const pw = p.weekly_all;
  let text = '';
  let warn = false;
  if (ps && ps.hitAt) {
    text = `At this pace you'll hit the session limit around ${fmtTime(ps.hitAt)}`;
    warn = true;
  } else if (pw && pw.hitAt) {
    text = `At this pace the weekly limit runs out ${fmtReset(pw.hitAt)}`;
    warn = true;
  } else if (ps && ps.ratePerHour >= 1) {
    text = `Burning ~${Math.round(ps.ratePerHour)}% an hour · you'll make it to the reset`;
  }
  el.hidden = !text || !S.usage;
  el.textContent = text;
  el.classList.toggle('warn', warn);
}

function sortSessions(list) {
  const score = (s) => (s.pinned ? 0 : 10) + (s.state === 'waiting' ? 0 : s.state === 'working' ? 1 : s.unseen ? 2 : 3);
  return list.slice().sort((a, b) => score(a) - score(b)
    || (a.state === 'working' ? (a.turnStart || 0) - (b.turnStart || 0) : (b.doneAt || 0) - (a.doneAt || 0)));
}

function activityHtml(s) {
  if (s.state === 'working') {
    const a = s.activity || {};
    if (!a.label || a.kind === 'thinking' || a.kind === 'unknown') return '<span class="act">Thinking<span class="dots"><i></i><i></i><i></i></span></span>';
    if (a.kind === 'writing') return '<span class="act">Writing a reply<span class="dots"><i></i><i></i><i></i></span></span>';
    return `<span class="act">${esc(a.label)}${a.detail ? `<span class="det"> · ${esc(a.detail)}</span>` : ''}</span>`;
  }
  if (s.state === 'waiting') return `<span class="act">${esc(s.waitingLabel || 'Needs your input')}</span>`;
  const head = s.unseen === 'done' ? 'Finished' : 'Idle';
  return `<span class="act">${head}</span>${s.lastText ? ` · ${esc(s.lastText)}` : ''}`;
}

function rowHtml(s) {
  const cls = ['row', `st-${s.state || 'idle'}`];
  if (s.unseen) cls.push(`unseen-${s.unseen}`);
  const icon = APP_ICONS[s.app] || '';
  const tip = [s.name, s.cwd, s.lastPrompt ? `Last prompt: ${s.lastPrompt}` : '', s.lastTurnMs ? `Last turn took ${fmtElapsed(s.lastTurnMs)}` : '']
    .filter(Boolean).join('\n');
  return `<div class="${cls.join(' ')}" data-id="${esc(s.id)}" title="${esc(tip)}" tabindex="0">
    <span class="dot"></span>
    <div class="rt">
      <div class="r1"><span class="nm">${esc(s.name)}</span>${icon ? `<span title="${esc(s.app)}">${icon}</span>` : `<span class="tag">${esc(s.app)}</span>`}${s.muted ? `<span title="Alerts muted">${SVG.bellOff.replace('<svg ', '<svg class="ico" ')}</span>` : ''}<span class="tm" data-tm></span></div>
      <div class="r2"><span class="fd">${esc(s.folder)} · </span>${activityHtml(s)}</div>
    </div>
    <div class="ra">
      <button class="mini-b${s.pinned ? ' on' : ''}" data-act="pin" title="${s.pinned ? 'Unpin' : 'Pin to top'}">${SVG.pin}</button>
      <button class="mini-b${s.muted ? ' on' : ''}" data-act="mute" title="${s.muted ? 'Unmute alerts' : 'Mute alerts for this session'}">${s.muted ? SVG.bellOff : SVG.bell}</button>
      <button class="mini-b" data-act="folder" title="Open project folder">${SVG.folder}</button>
    </div>
  </div>`;
}

function renderSessions() {
  const all = sortSessions(S.sessions);
  const working = all.filter((s) => s.state === 'working').length;
  const waiting = all.filter((s) => s.state === 'waiting').length;
  const done = all.filter((s) => s.unseen === 'done').length;
  const parts = [];
  if (waiting) parts.push(`<span class="c-wait">${waiting} need${waiting > 1 ? '' : 's'} you</span>`);
  if (working) parts.push(`<span class="c-work">${working} working</span>`);
  if (done) parts.push(`<span class="c-done">${done} done</span>`);
  if (!parts.length && all.length) parts.push(`${all.length} idle`);
  $('#counts').innerHTML = parts.join(' · ');

  let rows = all;
  let hidden = 0;
  if (!S.settings.showIdle && !showAllIdle) {
    rows = all.filter((s) => s.state !== 'idle' || s.unseen || s.pinned);
    hidden = all.length - rows.length;
  }
  let html = rows.map(rowHtml).join('');
  if (!all.length) html = '<div class="empty">No Claude Code sessions running.<br>Start one in the desktop app, VS Code or a terminal.</div>';
  else if (!rows.length && hidden) html = `<div class="empty">All quiet. ${hidden} idle session${hidden > 1 ? 's' : ''}.</div>`;
  if (hidden) html += `<div class="more" data-more>Show ${hidden} idle session${hidden > 1 ? 's' : ''}</div>`;
  else if (showAllIdle && !S.settings.showIdle) html += '<div class="more" data-more>Hide idle sessions</div>';
  const list = $('#list');
  if (list.dataset.html !== html) {
    const scroll = list.scrollTop;
    list.innerHTML = html;
    list.dataset.html = html;
    list.scrollTop = scroll;
  }
}

function ring(p) {
  const r = 12;
  const c = 2 * Math.PI * r;
  return `<svg class="ring" viewBox="0 0 32 32"><circle class="trk" cx="16" cy="16" r="${r}"/><circle class="val" cx="16" cy="16" r="${r}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - Math.min(100, p) / 100)).toFixed(2)}"/></svg>`;
}

function renderCompact() {
  const u = S.usage;
  const mode = S.settings.showMode;
  const lims = visibleLimits(u).filter((l) => l.kind === 'session' || l.kind === 'weekly_all');
  let html = lims.map((l) => {
    const used = Math.max(0, Math.min(100, l.percent));
    const val = mode === 'used' ? used : 100 - used;
    const label = l.kind === 'session' ? 'session' : 'week';
    return `<div class="cu ${sev(used)}" title="${esc(limitMeta(l)[0])}: ${used}% used${l.resetsAt ? ` · resets ${esc(fmtReset(resetMs(l)))}` : ''}">${ring(used)}<div><b>${val}%</b><small>${label} ${mode}</small></div></div>`;
  }).join('');
  if (!u) html = `<div class="cu"><div><b>–</b><small>${S.usageError ? 'usage unavailable' : 'loading'}</small></div></div>`;
  $('#cUsage').innerHTML = html;
  const ss = S.sessions;
  const n = (f) => ss.filter(f).length;
  const waiting = n((s) => s.state === 'waiting');
  const working = n((s) => s.state === 'working');
  const done = n((s) => s.unseen === 'done');
  $('#cSess').innerHTML = [
    waiting ? `<span class="cb waiting" title="${waiting} session(s) need you"><span class="dot"></span>${waiting}</span>` : '',
    working ? `<span class="cb working" title="${working} session(s) working"><span class="dot"></span>${working}</span>` : '',
    done ? `<span class="cb done" title="${done} finished session(s)"><span class="dot"></span>${done}</span>` : '',
  ].join('');
}

// Cheap per-second update of countdowns and timers.
function tick() {
  if (!S) return;
  const now = Date.now();
  document.querySelectorAll('[data-reset]').forEach((el) => {
    const t = Number(el.dataset.reset);
    el.textContent = t ? `Resets ${fmtReset(t)} · in ${fmtSpan(t - now)}` : '';
  });
  const byId = new Map(S.sessions.map((s) => [s.id, s]));
  document.querySelectorAll('.row').forEach((row) => {
    const s = byId.get(row.dataset.id);
    const tm = row.querySelector('[data-tm]');
    if (!s || !tm) return;
    if (s.state === 'working' || s.state === 'waiting') tm.textContent = s.turnStart ? fmtElapsed(now - s.turnStart) : '';
    else tm.textContent = s.doneAt ? fmtAgo(s.doneAt) : '';
  });
  const up = $('#updated');
  const right = $('#metaRight');
  if (up) {
    if (S.fetching) up.textContent = 'Updating usage…';
    else if (S.usageError && S.usage) up.innerHTML = `<span class="err" title="${esc(S.usageError.message)}">Couldn't refresh · showing data from ${esc(fmtAgo(S.usage.fetchedAt))}</span>`;
    else if (S.lastFetch) up.textContent = `Updated ${fmtAgo(S.lastFetch)}`;
    else up.textContent = '';
    right.textContent = S.nextFetchAt && !S.fetching ? `next check in ${fmtSpan(S.nextFetchAt - now)}` : '';
  }
}

// ------------------------------------------------------------- settings --
const SETTINGS_UI = [
  { h: 'Usage' },
  { k: 'showMode', label: 'Big number shows', type: 'seg', opts: [['left', '% left'], ['used', '% used']] },
  { k: 'pollMinutes', label: 'Check usage every', type: 'sel', opts: [[1, '1 min'], [2, '2 min'], [5, '5 min'], [10, '10 min'], [15, '15 min']] },
  { k: 'notifyUsage', label: 'Warn at 80% and 95%', type: 'tog' },
  { h: 'Claude Code alerts' },
  { k: 'notifyDone', label: 'When a session finishes', type: 'tog' },
  { k: 'doneMinSeconds', label: 'only if it worked at least', type: 'sel', sub: true, opts: [[0, 'any time'], [10, '10 sec'], [30, '30 sec'], [60, '1 min'], [180, '3 min'], [600, '10 min']] },
  { k: 'notifyWaiting', label: 'When Claude needs you', type: 'tog' },
  { k: 'remindMinutes', label: 'remind me while it waits', type: 'sel', sub: true, opts: [[0, 'never'], [5, 'every 5 min'], [10, 'every 10 min'], [15, 'every 15 min'], [30, 'every 30 min']] },
  { k: 'sound', label: 'Play a sound', type: 'tog' },
  { k: 'volume', label: 'volume', type: 'range', sub: true, min: 0, max: 1, step: 0.05 },
  { type: 'tests' },
  { h: 'Widget' },
  { k: 'showIdle', label: 'List idle sessions', type: 'tog' },
  { k: 'alwaysOnTop', label: 'Always on top', type: 'tog' },
  { k: 'opacity', label: 'Opacity', type: 'range', min: 0.4, max: 1, step: 0.05 },
  { k: 'launchAtLogin', label: navigator.platform.startsWith('Win') ? 'Start with Windows' : 'Open at login', type: 'tog' },
];

function renderSettings() {
  const el = $('#settingsView');
  const st = S.settings;
  if (el.dataset.built) {
    // refresh values without rebuilding (keeps focus and slider drags intact)
    el.querySelectorAll('[data-k]').forEach((c) => {
      const k = c.dataset.k;
      if (document.activeElement === c) return;
      if (c.classList.contains('tog')) c.classList.toggle('on', !!st[k]);
      else if (c.classList.contains('seg')) c.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(st[k])));
      else c.value = String(st[k]);
    });
    return;
  }
  let html = '<div class="s-h" style="margin-top:4px">Settings</div>';
  for (const it of SETTINGS_UI) {
    if (it.h) {
      html += `<div class="s-h">${esc(it.h)}</div>`;
      continue;
    }
    if (it.type === 'tests') {
      html += '<div class="tests"><button class="btn" data-test="done">Test “done”</button><button class="btn" data-test="waiting">Test “needs you”</button><button class="btn" data-test="alert">Test limit</button></div>';
      continue;
    }
    let ctl = '';
    const v = st[it.k];
    if (it.type === 'tog') ctl = `<button class="tog${v ? ' on' : ''}" data-k="${it.k}" role="switch" aria-label="${esc(it.label)}"></button>`;
    else if (it.type === 'sel') ctl = `<select data-k="${it.k}" aria-label="${esc(it.label)}">${it.opts.map(([ov, ol]) => `<option value="${ov}"${String(ov) === String(v) ? ' selected' : ''}>${esc(ol)}</option>`).join('')}</select>`;
    else if (it.type === 'seg') ctl = `<div class="seg" data-k="${it.k}">${it.opts.map(([ov, ol]) => `<button data-v="${ov}" class="${String(ov) === String(v) ? 'on' : ''}">${esc(ol)}</button>`).join('')}</div>`;
    else if (it.type === 'range') ctl = `<input type="range" data-k="${it.k}" min="${it.min}" max="${it.max}" step="${it.step}" value="${v}" aria-label="${esc(it.label)}">`;
    html += `<div class="s-row${it.sub ? ' sub' : ''}"><label>${esc(it.label)}</label>${ctl}</div>`;
  }
  html += `<p class="s-note">Usage comes from the Claude login that Claude Code keeps on this PC and goes only to Anthropic. Sessions are read from Claude Code's own local files. Nothing is changed in your Claude settings.</p>`;
  html += `<div class="s-foot"><span>${esc(S.hotkey)} shows or hides the widget</span><span style="display:flex;gap:6px"><button class="btn danger" data-quit>Quit</button><button class="btn" data-back>Done</button></span></div>`;
  el.innerHTML = html;
  el.dataset.built = '1';
}

function onSettingsInput(e) {
  const t = e.target.closest('[data-k]');
  if (!t) return;
  const k = t.dataset.k;
  const def = SETTINGS_UI.find((x) => x.k === k);
  if (!def) return;
  if (def.type === 'tog' && e.type === 'click') pulse.setSetting(k, !S.settings[k]);
  else if (def.type === 'seg' && e.type === 'click' && e.target.dataset.v) pulse.setSetting(k, e.target.dataset.v);
  else if (def.type === 'sel' && e.type === 'change') pulse.setSetting(k, Number(t.value));
  else if (def.type === 'range' && e.type === 'input') pulse.setSetting(k, Number(t.value));
}

// ----------------------------------------------------------------- sounds --
let actx = null;
let master = null;
function audio() {
  if (!actx) {
    actx = new AudioContext();
    const comp = actx.createDynamicsCompressor();
    master = actx.createGain();
    master.connect(comp).connect(actx.destination);
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}
function bell(freq, t, v, len = 1.1) {
  for (const [mult, amp] of [[1, 1], [2, 0.3], [3.01, 0.12], [4.2, 0.05]]) {
    const o = actx.createOscillator();
    const g = actx.createGain();
    o.type = 'sine';
    o.frequency.value = freq * mult;
    const end = t + len / Math.sqrt(mult);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v * amp, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(end + 0.05);
  }
}
const SOUNDS = {
  done: (t, v) => { bell(784, t, v); bell(1047, t + 0.13, v); bell(1568, t + 0.26, v * 0.9, 1.5); },
  waiting: (t, v) => { for (let i = 0; i < 2; i++) { bell(1319, t + i * 0.55, v, 0.8); bell(988, t + i * 0.55 + 0.17, v, 1.0); } },
  alert: (t, v) => { bell(659, t, v, 0.5); bell(659, t + 0.2, v, 0.5); bell(523, t + 0.4, v, 1.1); },
};
function playSound(kind, volume) {
  try {
    const c = audio();
    master.gain.value = Math.max(0, Math.min(1, volume ?? 0.7)) * 0.55;
    (SOUNDS[kind] || SOUNDS.done)(c.currentTime + 0.03, 0.6);
  } catch (e) {
    console.error(e);
  }
}

// -------------------------------------------------------------- tray icon --
let traySig = '';
function updateTrayIcon() {
  const sl = S.usage && S.usage.limits.find((l) => l.kind === 'session');
  const used = sl ? Math.max(0, Math.min(100, sl.percent)) : null;
  const val = used == null ? null : S.settings.showMode === 'used' ? used : 100 - used;
  const waiting = S.sessions.some((s) => s.state === 'waiting');
  const working = S.sessions.some((s) => s.state === 'working');
  const sig = [used, val, waiting, working].join('|');
  if (sig === traySig) return;
  traySig = sig;
  const imgs = {};
  for (const [scale, size] of [[1, 16], [1.25, 20], [1.5, 24], [2, 32]]) imgs[scale] = drawTray(size, used, val, waiting, working);
  pulse.setTrayIcon(imgs);
}
function drawTray(size, used, val, waiting, working) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const k = size / 16;
  g.fillStyle = '#15171d';
  g.beginPath();
  g.roundRect(0, 0, size, size, 3.5 * k);
  g.fill();
  const barH = 2.6 * k;
  const barY = size - barH - 1 * k;
  const barX = 1.5 * k;
  const barW = size - 3 * k;
  g.fillStyle = 'rgba(255,255,255,.2)';
  g.fillRect(barX, barY, barW, barH);
  if (used != null) {
    g.fillStyle = used >= 90 ? '#ff6b6b' : used >= 75 ? '#f5b544' : '#6aa8ff';
    g.fillRect(barX, barY, Math.max(1, barW * (used / 100)), barH);
  }
  const txt = val == null ? '–' : String(Math.round(val));
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.font = `700 ${(txt.length >= 3 ? 7.4 : 10.6) * k}px "Segoe UI", sans-serif`;
  g.fillText(txt, size / 2, barY - 1.3 * k);
  if (waiting || working) {
    g.fillStyle = waiting ? '#f5b544' : '#a78bfa';
    g.strokeStyle = '#15171d';
    g.lineWidth = 0.9 * k;
    g.beginPath();
    g.arc(size - 2.1 * k, 2.1 * k, 1.9 * k, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }
  return c.toDataURL('image/png');
}

// --------------------------------------------------------------- size sync --
function reportSize() {
  const el = S && S.settings.compact ? $('#compact') : $('#panel');
  if (!el || el.hidden) return;
  const r = el.getBoundingClientRect();
  pulse.resize(r.width + 16, r.height + 16);
}

// ------------------------------------------------------------------ events --
$('#btnRefresh').onclick = () => pulse.refresh();
$('#btnCompact').onclick = () => pulse.setSetting('compact', true);
$('#btnExpand').onclick = () => pulse.setSetting('compact', false);
$('#btnSettings').onclick = () => {
  view = view === 'settings' ? 'main' : 'settings';
  render();
};
$('#btnHide').onclick = () => pulse.hide();

$('#usage').addEventListener('click', (e) => {
  if (e.target.closest('[data-retry]')) return pulse.refresh();
  if (e.target.closest('.lim')) pulse.setSetting('showMode', S.settings.showMode === 'used' ? 'left' : 'used');
});

$('#list').addEventListener('click', (e) => {
  if (e.target.closest('[data-more]')) {
    showAllIdle = !showAllIdle;
    return render();
  }
  const row = e.target.closest('.row');
  if (!row) return;
  const id = row.dataset.id;
  const btn = e.target.closest('[data-act]');
  if (btn) {
    e.stopPropagation();
    if (btn.dataset.act === 'pin') pulse.togglePin(id);
    if (btn.dataset.act === 'mute') pulse.toggleMute(id);
    if (btn.dataset.act === 'folder') pulse.openFolder(id);
    return;
  }
  pulse.openSession(id);
});
$('#list').addEventListener('keydown', (e) => {
  const row = e.target.closest('.row');
  if (row && e.target === row && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    pulse.openSession(row.dataset.id);
  }
});
$('#list').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.row');
  if (row) {
    e.preventDefault();
    pulse.openFolder(row.dataset.id);
  }
});

const sv = $('#settingsView');
sv.addEventListener('click', (e) => {
  if (e.target.closest('[data-back]')) {
    view = 'main';
    return render();
  }
  if (e.target.closest('[data-quit]')) return pulse.quit();
  const test = e.target.closest('[data-test]');
  if (test) return pulse.test(test.dataset.test);
  onSettingsInput(e);
});
sv.addEventListener('change', onSettingsInput);
sv.addEventListener('input', onSettingsInput);

pulse.onState((st) => {
  S = st;
  render();
});
pulse.onSound((kind, volume) => playSound(kind, volume));
pulse.onView((v) => {
  view = v === 'settings' ? 'settings' : 'main';
  if (S && S.settings.compact) pulse.setSetting('compact', false);
  render();
});
const ro = new ResizeObserver(() => reportSize());
ro.observe($('#panel'));
ro.observe($('#compact'));
setInterval(tick, 1000);
pulse.ready();
