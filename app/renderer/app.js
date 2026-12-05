'use strict';
/* global pulse, Alo, Fireworks */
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
/** "at 10:00 AM", "tomorrow at 9:00 AM", "Mon at 9:00 AM" */
function fmtWhen(ms) {
  const r = fmtReset(ms);
  const t = fmtTime(ms);
  return r === t ? `at ${t}` : `${r.slice(0, -t.length)}at ${t}`;
}
function fmtSpan(ms) {
  if (ms <= 0) return 'now';
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
/** The big countdown: 2:49:59, 49:59, or 3d 4h 12m for a weekly limit */
function fmtCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n) => String(n).padStart(2, '0');
  if (d) return `${d}d ${h}h ${p(m)}m`;
  if (h) return `${h}:${p(m)}:${p(s % 60)}`;
  return `${m}:${p(s % 60)}`;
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
// the two limits that stop you working (a full Opus-only week still leaves the other models)
const blocking = (u) => (u ? u.limits.filter((l) => l.kind === 'session' || l.kind === 'weekly_all') : []);
const worstPercent = () => Math.max(0, ...blocking(S && S.usage).map((l) => l.percent || 0));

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
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
};

// ----------------------------------------------------------- out of Claude --
// When a limit is used up the widget counts down to the reset in big numbers, counts the last
// ten seconds like a rocket launch, and throws a party when Claude is back.
const LAUNCH_S = 10;
const PARTY_MS = 12000;
let demoUntil = 0; // "Test the launch": a pretend reset a few seconds away
let partyUntil = 0; // the party after a reset is on until then
let liftoffUntil = 0; // "Lift off!" shows until then
let handledUntil = 0; // the reset whose zero we've already reached
let shownN = null; // the launch number on screen (10…1)

const outUntil = () => demoUntil || (S && S.outUntil) || 0;
const bigOn = () => !!(demoUntil || (S && S.settings.bigCountdown));

const ZERO_MS = 1600; // how long the big 0 stays up before the party takes over

/** zero › party › launch › out › liftoff › normal */
function phase(now = Date.now()) {
  if (liftoffUntil && now < liftoffUntil - 4000 + ZERO_MS) return 'zero';
  if (partyUntil > now) return 'party';
  const left = outUntil() - now;
  if (outUntil() && left > 0) return bigOn() && left <= LAUNCH_S * 1000 ? 'launch' : 'out';
  if (liftoffUntil > now) return 'liftoff';
  return 'normal';
}

function whichLimit() {
  if (demoUntil) return 'test run';
  const out = blocking(S.usage).filter((l) => l.percent >= 100).map((l) => l.kind);
  return out.includes('weekly_all') ? 'weekly limit' : '5-hour limit';
}

/** What the big banner (and the mini view) show right now, or null. */
function banner(now) {
  const ph = phase(now);
  const until = outUntil();
  if (ph === 'party') return { cls: 'party', h: "You're back!", t: '🎉 Claude is ready', s: 'Your limit has reset. Time to get back to work!', c: 'Back!' };
  if (ph === 'zero') return { cls: 'launch', h: 'Lift off! 🚀', t: '0', s: 'Claude is back!', c: '0', ch: 'Lift off!' };
  if (ph === 'liftoff') return { cls: 'liftoff', h: 'Lift off!', t: '🚀', s: 'Claude is back', c: '🚀' };
  if (ph === 'launch') return { cls: 'launch', h: 'Launching in', t: String(Math.ceil((until - now) / 1000)), s: 'Claude is coming back. Get ready!', c: String(Math.ceil((until - now) / 1000)), ch: 'Launch in' };
  if (ph === 'out' && bigOn()) {
    const n = demoUntil ? 0 : resumeCount();
    const s = `Back ${fmtWhen(until)}${n ? ` · ALO resumes ${n === 1 ? 'your job' : `${n} jobs`} then` : ''}`;
    return { cls: '', h: `Out of Claude · ${whichLimit()}`, t: fmtCountdown(until - now), s, c: fmtCountdown(until - now), ch: 'Claude back in' };
  }
  return null;
}

function renderOut(now) {
  const el = $('#out');
  const b = view === 'main' ? banner(now) : null;
  el.hidden = !b;
  if (!b) return;
  const cls = `out ${b.cls}`.trim();
  if (el.className !== cls) el.className = cls;
  if ($('#outH').textContent !== b.h) $('#outH').textContent = b.h;
  if ($('#outT').textContent !== b.t) $('#outT').textContent = b.t;
  if ($('#outS').textContent !== b.s) $('#outS').textContent = b.s;
}

/** Restart the number's "pop" so each second of the launch lands with a bump. */
function popNumber() {
  for (const el of [$('#outT'), $('#cT')]) {
    if (!el) continue;
    el.classList.remove('tick');
    void el.offsetWidth;
    el.classList.add('tick');
  }
}

function launchTick(now) {
  const until = outUntil();
  if (!until) {
    shownN = null;
    return;
  }
  const left = until - now;
  if (left > 0) {
    const n = Math.ceil(left / 1000);
    if (bigOn() && n <= LAUNCH_S && n !== shownN) {
      shownN = n;
      beep(n);
      render();
      popNumber();
      if (n === LAUNCH_S) Alo.shake();
    }
    return;
  }
  if (handledUntil === until) return; // zero already reached; waiting for the main process to catch up
  handledUntil = until;
  shownN = null;
  if (bigOn()) {
    liftoffUntil = now + 4000;
    beep(0);
    setTimeout(popNumber, 0);
    setTimeout(render, ZERO_MS + 20);
  }
  if (until === demoUntil) {
    demoUntil = 0;
    pulse.test('celebrate'); // the real party, from the main process
  }
  render();
  setTimeout(render, 4050);
}

function startDemo() {
  demoUntil = Math.ceil((Date.now() + 13000) / 1000) * 1000; // a whole second, so the numbers flip on time
  handledUntil = 0;
  view = 'main';
  render();
}

function celebrate(volume) {
  partyUntil = Date.now() + PARTY_MS; // a big 0 still on screen stays up for its moment first
  playParty(volume);
  render(); // the mini view pops open for the party
  Alo.cheer();
  setTimeout(() => Fireworks.show({ count: 9, span: 3800 }), 250); // after the window has grown
  setTimeout(() => Fireworks.show({ count: 9, span: 3800 }), 5200);
  setTimeout(() => Alo.cheer(), 6000);
  setTimeout(render, PARTY_MS + 50);
}

// -------------------------------------------------------------------- ALO --
const POTTY_SAY = ['Gotta go!', "Can't hold it!", 'Hurry!!', 'Where is the loo?!', 'Almost out!'];
let aloMode = '';
let say = null; // a line ALO says for a moment after you poke him: { text, until }

function aloMood(now) {
  const ph = phase(now);
  const worst = worstPercent();
  if (ph === 'party' || ph === 'liftoff' || ph === 'zero') return { mode: 'party', face: 'joy', say: ph === 'party' ? "We're back!" : 'Lift off!', cls: 'party' };
  if (ph === 'launch') return { mode: 'final', face: 'shock', say: 'Here we go…', cls: 'hot' };
  if (ph === 'out') return { mode: 'sleep', face: 'sleep', say: bigOn() ? 'Zzz…' : `Zzz… back ${fmtReset(outUntil())}` };
  if (!S.usage) return { mode: 'idle', face: 'happy', say: '' };
  if (worst >= 90) return { mode: 'potty', face: 'squeeze', say: POTTY_SAY[Math.floor(now / 2200) % POTTY_SAY.length], cls: 'hot' };
  if (worst >= 75) return { mode: 'hurry', face: 'worried', say: 'Uh oh…' };
  if (worst >= 50) return { mode: 'calm', face: 'calm', say: '' };
  return { mode: 'idle', face: 'happy', say: '' };
}

function updateAlo(now) {
  if (!S || !S.settings.showAlo) return;
  const m = aloMood(now);
  if (m.mode !== aloMode) {
    if (m.mode === 'potty' || m.mode === 'hurry') Alo.shake();
    aloMode = m.mode;
  }
  Alo.setMode(m.mode);
  Alo.setFace(m.face);
  if (m.mode === 'potty' && Math.random() < 0.18) Alo.flash('shock', 420); // eyes pop now and then
  const line = say && say.until > now ? say.text : m.say;
  const el = $('#aloSay');
  if (el.textContent !== line) el.textContent = line;
  const cls = `alo-say ${say && say.until > now ? '' : m.cls || ''}`.trim();
  if (el.className !== cls) el.className = cls;
}

function pokeAlo() {
  const now = Date.now();
  if (aloMode === 'potty') {
    Alo.shake();
    say = { text: "Don't poke me now!!", until: now + 2200 };
  } else if (aloMode === 'sleep') {
    Alo.flash('worried', 900);
    say = { text: '5 more minutes…', until: now + 2200 };
  } else {
    Alo.hop();
    Alo.flash('wink', 700);
    say = { text: "Hi, I'm ALO!", until: now + 1800 };
  }
  updateAlo(now);
  setTimeout(() => updateAlo(Date.now()), 2300);
}

function placeAlo(compact) {
  const show = !!S.settings.showAlo;
  $('#aloCol').hidden = !show;
  $('#cAlo').hidden = !show;
  $('.hero').classList.toggle('no-alo', !show);
  const host = compact ? $('#cAlo') : $('#pAlo');
  const alo = $('#alo');
  if (show && alo.parentNode !== host) host.appendChild(alo);
}

// ------------------------------------------------------------------ render --
function render() {
  if (!S) return;
  const now = Date.now();
  // the mini view pops open for the party, then folds back
  const compact = !!S.settings.compact && phase(now) !== 'party';
  const root = document.documentElement.style;
  root.setProperty('--pz', S.settings.panelSize || 1);
  root.setProperty('--cz', S.settings.compactSize || 1.25);
  $('#panel').hidden = compact;
  $('#compact').hidden = !compact;
  placeAlo(compact);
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
    el.dataset.html = '';
    return;
  }
  const lims = visibleLimits(u);
  if (!lims.length) {
    el.innerHTML = '<div class="state-card"><b>No plan limits reported</b>Your account did not return session or weekly limits.</div>';
    el.dataset.html = '';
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
  el.hidden = !text || !S.usage || phase() !== 'normal';
  el.textContent = text;
  el.classList.toggle('warn', warn);
}

function sortSessions(list) {
  const score = (s) => (s.pinned ? 0 : 10) + (s.state === 'waiting' ? 0 : s.state === 'working' ? 1 : s.unseen || s.limit ? 2 : 3);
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
  if (s.limit && s.resumed) return '<span class="act ok">ALO resumed it</span> · in the background';
  if (s.limit) return `<span class="act">Stopped by the limit</span>${s.limit.resetsAt ? ` · resets ${esc(fmtReset(s.limit.resetsAt))}` : ''}`;
  const head = s.unseen === 'done' ? 'Finished' : 'Idle';
  return `<span class="act">${head}</span>${s.lastText ? ` · ${esc(s.lastText)}` : ''}`;
}

// ------------------------------------------------------ resume automatically --
const resumeCount = () => (S && S.resume ? S.resume.pending.length : 0);
const pendingOf = (id) => (S && S.resume ? S.resume.pending.find((p) => p.id === id) : null);

/** The "Resume automatically" checkbox under a session. */
function resumeHtml(s, forceOn) {
  const all = !!(S.resume && S.resume.all);
  const on = !!(forceOn || s.armed || all);
  const p = pendingOf(s.id);
  let extra = '';
  if (p && on) extra = p.at ? ` · ${fmtWhen(p.at)}` : ' · when the limit resets';
  else if (s.limit && !s.resumed) extra = ' when the limit resets';
  const cls = ['ar', on ? 'on' : '', s.limit && !s.resumed && !on ? 'nudge' : '', p && on ? 'wait' : ''].filter(Boolean).join(' ');
  const tip = all && !s.armed
    ? 'On for every session (Settings › Resume automatically)'
    : on
      ? 'If a usage limit stops this session, ALO continues it by himself when the limit resets. Click to turn off.'
      : 'Tick it: if a usage limit stops this session, ALO continues it by himself the moment the limit resets, even while you sleep.';
  const by = s.jobId && S.resume && S.resume.recent.some((r) => r.ok && r.jobId === s.jobId) ? '<span class="by-alo" title="ALO resumed this session in the background. Click the row to watch it.">▶ resumed by ALO</span>' : '';
  return `<div class="r3"><button class="${cls}" data-act="resume" role="checkbox" aria-checked="${on}" title="${esc(tip)}"><span class="box">${on ? SVG.check : ''}</span>Resume automatically<span class="ar-w">${esc(extra)}</span></button>${by}</div>`;
}

/** A ticked session whose window is closed: it still gets resumed. */
function parkedHtml(p) {
  const s = { id: p.id, armed: true, limit: true };
  return `<div class="row parked" data-id="${esc(p.id)}" title="${esc(`${p.name}\n${p.limit || ''}\nIts window is closed. ALO resumes it in the background.`)}">
    <span class="dot"></span>
    <div class="rt">
      <div class="r1"><span class="nm">${esc(p.name || 'Claude Code')}</span><span class="tag">closed</span></div>
      <div class="r2"><span class="fd">${esc(p.folder || '')} · </span><span class="act">Stopped by the limit</span></div>
      ${resumeHtml(s, true)}
    </div>
  </div>`;
}

function rowHtml(s) {
  const cls = ['row', `st-${s.state || 'idle'}`];
  if (s.unseen) cls.push(`unseen-${s.unseen}`);
  if (s.limit && !s.resumed) cls.push('limited');
  const icon = APP_ICONS[s.app] || '';
  const tip = [s.name, s.cwd, s.lastPrompt ? `Last prompt: ${s.lastPrompt}` : '', s.lastTurnMs ? `Last turn took ${fmtElapsed(s.lastTurnMs)}` : '']
    .filter(Boolean).join('\n');
  return `<div class="${cls.join(' ')}" data-id="${esc(s.id)}" title="${esc(tip)}" tabindex="0">
    <span class="dot"></span>
    <div class="rt">
      <div class="r1"><span class="nm">${esc(s.name)}</span>${icon ? `<span title="${esc(s.app)}">${icon}</span>` : `<span class="tag">${esc(s.app)}</span>`}${s.muted ? `<span title="Alerts muted">${SVG.bellOff.replace('<svg ', '<svg class="ico" ')}</span>` : ''}<span class="tm" data-tm></span></div>
      <div class="r2"><span class="fd">${esc(s.folder)} · </span>${activityHtml(s)}</div>
      ${resumeHtml(s)}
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
  if (resumeCount()) parts.push(`<span class="c-res" title="ALO resumes these when your limit resets">${resumeCount()} to resume</span>`);
  if (!parts.length && all.length) parts.push(`${all.length} idle`);
  $('#counts').innerHTML = parts.join(' · ');

  let rows = all;
  let hidden = 0;
  if (!S.settings.showIdle && !showAllIdle) {
    rows = all.filter((s) => s.state !== 'idle' || s.unseen || s.pinned);
    hidden = all.length - rows.length;
  }
  const parked = S.resume ? S.resume.pending.filter((p) => !p.open) : [];
  let html = rows.map(rowHtml).join('') + parked.map(parkedHtml).join('');
  if (!all.length && !parked.length) html = '<div class="empty">No Claude Code sessions running.<br>Start one in the desktop app, VS Code or a terminal.</div>';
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
  const b = banner(Date.now());
  let html;
  if (b) {
    // out of Claude: the countdown is all that matters
    html = `<div class="c-out ${b.cls}" title="${esc(b.h)} · ${esc(b.s)}"><small>${esc(b.ch || b.h)}</small><b id="cT">${esc(b.c)}</b></div>`;
  } else {
    const lims = visibleLimits(u).filter((l) => l.kind === 'session' || l.kind === 'weekly_all');
    html = lims.map((l) => {
      const used = Math.max(0, Math.min(100, l.percent));
      const val = mode === 'used' ? used : 100 - used;
      const label = l.kind === 'session' ? 'session' : 'week';
      return `<div class="cu ${sev(used)}" title="${esc(limitMeta(l)[0])}: ${used}% used${l.resetsAt ? ` · resets ${esc(fmtReset(resetMs(l)))}` : ''}">${ring(used)}<div><b>${val}%</b><small>${label} ${mode}</small></div></div>`;
    }).join('');
    if (!u) html = `<div class="cu"><div><b>–</b><small>${S.usageError ? 'usage unavailable' : 'loading'}</small></div></div>`;
  }
  const cu = $('#cUsage');
  if (cu.dataset.html !== html) {
    cu.innerHTML = html;
    cu.dataset.html = html;
  }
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

// Per-second update of countdowns, timers and ALO. Runs on the second, so the countdown flips on time.
function tick() {
  if (!S) return;
  const now = Date.now();
  launchTick(now);
  document.querySelectorAll('[data-reset]').forEach((el) => {
    const t = Number(el.dataset.reset);
    el.textContent = t ? `Resets ${fmtReset(t)} · in ${fmtSpan(t - now)}` : '';
  });
  if (S.settings.compact && !$('#compact').hidden) renderCompact();
  else renderOut(now);
  updateAlo(now);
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
function tickLoop() {
  tick();
  setTimeout(tickLoop, 1000 - (Date.now() % 1000) + 15);
}

// ------------------------------------------------------------- settings --
const SIZE_OPTS = {
  compactSize: [[1, 'S'], [1.25, 'M'], [1.5, 'L'], [2, 'XL']],
  panelSize: [[1, '100%'], [1.15, '115%'], [1.3, '130%'], [1.5, '150%']],
};
const SETTINGS_UI = [
  { h: 'Resume automatically' },
  { type: 'note', text: 'Tick “Resume automatically” on a session. If a usage limit stops it, ALO continues it the moment the limit resets, even at night or days later, as if you typed “resume your work” yourself.' },
  { k: 'resumeAll', label: 'Do it for every session', type: 'tog' },
  { k: 'keepAwake', label: 'Keep the computer awake while a job waits', type: 'tog' },
  { type: 'claude' },
  { h: 'Usage' },
  { k: 'showMode', label: 'Big number shows', type: 'seg', opts: [['left', '% left'], ['used', '% used']] },
  { k: 'pollMinutes', label: 'Check usage every', type: 'sel', opts: [[1, '1 min'], [2, '2 min'], [5, '5 min'], [10, '10 min'], [15, '15 min']] },
  { k: 'notifyUsage', label: 'Warn at 80% and 95%', type: 'tog' },
  { h: 'When you run out' },
  { k: 'bigCountdown', label: 'Big countdown to the reset', type: 'tog' },
  { k: 'celebrateReset', label: 'Loud party when Claude is back', type: 'tog' },
  { type: 'launch' },
  { h: 'Claude Code alerts' },
  { k: 'notifyDone', label: 'When a session finishes', type: 'tog' },
  { k: 'doneMinSeconds', label: 'only if it worked at least', type: 'sel', sub: true, opts: [[0, 'any time'], [10, '10 sec'], [30, '30 sec'], [60, '1 min'], [180, '3 min'], [600, '10 min']] },
  { k: 'notifyWaiting', label: 'When Claude needs you', type: 'tog' },
  { k: 'remindMinutes', label: 'remind me while it waits', type: 'sel', sub: true, opts: [[0, 'never'], [5, 'every 5 min'], [10, 'every 10 min'], [15, 'every 15 min'], [30, 'every 30 min']] },
  { k: 'sound', label: 'Play a sound', type: 'tog' },
  { k: 'volume', label: 'volume', type: 'range', sub: true, min: 0, max: 1, step: 0.05 },
  { type: 'tests' },
  { h: 'Widget' },
  { k: 'showAlo', label: 'Show ALO', type: 'tog' },
  { k: 'compactSize', label: 'Mini view size', type: 'seg', num: true, opts: SIZE_OPTS.compactSize },
  { k: 'panelSize', label: 'Full view size', type: 'seg', num: true, opts: SIZE_OPTS.panelSize },
  { type: 'note', text: 'Double-click the widget to switch between the full and the mini view. Ctrl + mouse wheel makes it bigger or smaller.' },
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
    if (it.type === 'launch') {
      html += '<div class="tests"><button class="btn" data-launch>Test the launch and party (13 sec)</button></div>';
      continue;
    }
    if (it.type === 'claude') {
      if (S.resume && S.resume.claude === false) html += '<p class="s-note warn" style="margin:2px 0 6px">The claude command was not found on this computer, so sessions can\'t be resumed yet. Install Claude Code for the terminal from code.claude.com.</p>';
      continue;
    }
    if (it.type === 'note') {
      html += `<p class="s-note" style="margin:2px 0 6px">${esc(it.text)}</p>`;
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
  else if (def.type === 'seg' && e.type === 'click' && e.target.dataset.v) pulse.setSetting(k, def.num ? Number(e.target.dataset.v) : e.target.dataset.v);
  else if (def.type === 'sel' && e.type === 'change') pulse.setSetting(k, Number(t.value));
  else if (def.type === 'range' && e.type === 'input') pulse.setSetting(k, Number(t.value));
}

/** One size step up or down for the view on screen (Ctrl + wheel, Ctrl + plus/minus). */
let lastZoomAt = 0;
function stepSize(dir) {
  if (!S || Date.now() - lastZoomAt < 160) return;
  const key = S.settings.compact ? 'compactSize' : 'panelSize';
  const vals = SIZE_OPTS[key].map(([v]) => v);
  const i = Math.max(0, vals.indexOf(S.settings[key]));
  const j = dir === 0 ? (key === 'compactSize' ? 1 : 0) : Math.max(0, Math.min(vals.length - 1, i + dir));
  if (vals[j] === S.settings[key]) return;
  lastZoomAt = Date.now();
  pulse.setSetting(key, vals[j]);
}

// ----------------------------------------------------------------- sounds --
let actx = null;
let master = null;
let noiseBuf = null;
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
function bell(freq, t, v, len = 1.1, dest = master) {
  for (const [mult, amp] of [[1, 1], [2, 0.3], [3.01, 0.12], [4.2, 0.05]]) {
    const o = actx.createOscillator();
    const g = actx.createGain();
    o.type = 'sine';
    o.frequency.value = freq * mult;
    const end = t + len / Math.sqrt(mult);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v * amp, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    o.connect(g).connect(dest);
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

/** The launch countdown: a blip each second, higher for the last three. */
function beep(n) {
  if (!S.settings.sound && !demoUntil) return;
  try {
    const c = audio();
    master.gain.value = Math.max(0, Math.min(1, S.settings.volume ?? 0.7)) * 0.55;
    if (n === 0) bell(1760, c.currentTime + 0.01, 0.8, 1.2); // lift-off
    else bell(n <= 3 ? 1319 : 880, c.currentTime + 0.01, 0.7, n <= 3 ? 0.5 : 0.32);
  } catch (e) {
    console.error(e);
  }
}

// The party: lift-off whoosh, a big boom, a brass fanfare, cymbal, cheering crowd, fireworks
// crackle and two party horns. Loud on purpose: it's how people know they can work again.
function noise(t, len, dest, filter, freq, q = 1) {
  if (!noiseBuf) {
    noiseBuf = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = actx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = actx.createBiquadFilter();
  f.type = filter;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = actx.createGain();
  g.gain.value = 0;
  src.connect(f).connect(g).connect(dest);
  src.start(t, Math.random() * 1.5);
  src.stop(t + len + 0.05);
  return { f, g };
}
function brass(freq, t, len, v, dest) {
  const f = actx.createBiquadFilter();
  f.type = 'lowpass';
  f.Q.value = 2;
  f.frequency.setValueAtTime(freq * 1.2, t);
  f.frequency.exponentialRampToValueAtTime(freq * 7, t + 0.06);
  f.frequency.exponentialRampToValueAtTime(freq * 3.2, t + len);
  const g = actx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(v, t + 0.025);
  g.gain.exponentialRampToValueAtTime(v * 0.7, t + Math.min(0.2, len));
  g.gain.setValueAtTime(v * 0.7, t + len);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len + 0.18);
  f.connect(g).connect(dest);
  let lfo = null;
  if (len > 0.5) {
    lfo = actx.createOscillator();
    const depth = actx.createGain();
    lfo.frequency.value = 5.5;
    depth.gain.value = 9;
    lfo.connect(depth);
    lfo.start(t + 0.25);
    lfo.stop(t + len + 0.2);
    lfo.depth = depth;
  }
  for (const det of [-7, 0, 7]) {
    const o = actx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq;
    o.detune.value = det;
    if (lfo) lfo.depth.connect(o.detune);
    o.connect(f);
    o.start(t);
    o.stop(t + len + 0.25);
  }
}
function boom(t, v, dest) {
  const o = actx.createOscillator();
  const g = actx.createGain();
  o.frequency.setValueAtTime(150, t);
  o.frequency.exponentialRampToValueAtTime(42, t + 0.45);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(v, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
  o.connect(g).connect(dest);
  o.start(t);
  o.stop(t + 0.75);
  const n = noise(t, 0.5, dest, 'lowpass', 1100);
  n.g.gain.setValueAtTime(v * 0.8, t);
  n.g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
}
function horn(t, dest) {
  const o = actx.createOscillator();
  const f = actx.createBiquadFilter();
  const g = actx.createGain();
  const trem = actx.createOscillator();
  const td = actx.createGain();
  o.type = 'sawtooth';
  o.frequency.setValueAtTime(290, t);
  o.frequency.exponentialRampToValueAtTime(560, t + 0.12);
  o.frequency.setValueAtTime(560, t + 0.55);
  o.frequency.exponentialRampToValueAtTime(500, t + 0.75);
  f.type = 'lowpass';
  f.frequency.value = 2200;
  trem.frequency.value = 22;
  td.gain.value = 0.12;
  trem.connect(td).connect(g.gain);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.32, t + 0.04);
  g.gain.setValueAtTime(0.32, t + 0.6);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
  o.connect(f).connect(g).connect(dest);
  for (const x of [o, trem]) {
    x.start(t);
    x.stop(t + 0.85);
  }
}
function playParty(volume) {
  try {
    const c = audio();
    const out = c.createGain();
    out.gain.value = Math.max(0.85, Math.min(1, volume ?? 1)); // loud, whatever the alert volume
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -8;
    comp.knee.value = 6;
    comp.ratio.value = 4;
    comp.attack.value = 0.003;
    comp.release.value = 0.2;
    out.connect(comp).connect(c.destination);
    const t = c.currentTime + 0.04;

    // lift-off: a rising whoosh into a boom
    const w = noise(t, 0.9, out, 'bandpass', 300, 1.4);
    w.f.frequency.setValueAtTime(250, t);
    w.f.frequency.exponentialRampToValueAtTime(3200, t + 0.8);
    w.g.gain.setValueAtTime(0.0001, t);
    w.g.gain.exponentialRampToValueAtTime(0.7, t + 0.7);
    w.g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    boom(t + 0.8, 1, out);

    // the fanfare: up the chord, then a big held top note over the full chord
    const f0 = t + 0.85;
    const N = { G4: 392, C5: 523.25, E5: 659.25, G5: 783.99, C6: 1046.5, C4: 261.63, E4: 329.63 };
    [['G4', 0, 0.12], ['C5', 0.14, 0.12], ['E5', 0.28, 0.12], ['G5', 0.42, 0.34], ['E5', 0.82, 0.13], ['G5', 0.98, 0.13]]
      .forEach(([n, at, len]) => brass(N[n], f0 + at, len, 0.32, out));
    const hit = f0 + 1.14;
    brass(N.C6, hit, 1.5, 0.34, out);
    for (const n of ['C4', 'E4', 'G4', 'C5', 'E5']) brass(N[n], hit, 1.5, 0.13, out);
    boom(hit, 0.9, out);
    const crash = noise(hit, 2, out, 'highpass', 5200, 0.7);
    crash.g.gain.setValueAtTime(0.5, hit);
    crash.g.gain.exponentialRampToValueAtTime(0.0001, hit + 1.9);

    // the crowd goes wild
    for (const [freq, lvl] of [[900, 0.26], [2100, 0.2]]) {
      const cr = noise(f0, 4.2, out, 'bandpass', freq, 0.7);
      cr.g.gain.setValueAtTime(0.0001, f0);
      cr.g.gain.exponentialRampToValueAtTime(lvl, f0 + 0.5);
      cr.g.gain.setValueAtTime(lvl, f0 + 2.6);
      cr.g.gain.exponentialRampToValueAtTime(0.0001, f0 + 4.1);
    }
    for (let i = 0; i < 4; i++) {
      // "wooo!" whistles
      const at = f0 + 0.3 + i * 0.45 + Math.random() * 0.2;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'triangle';
      const base = 900 + Math.random() * 500;
      o.frequency.setValueAtTime(base, at);
      o.frequency.exponentialRampToValueAtTime(base * 1.9, at + 0.28);
      o.frequency.exponentialRampToValueAtTime(base * 1.5, at + 0.55);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.09, at + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.6);
      o.connect(g).connect(out);
      o.start(at);
      o.stop(at + 0.65);
    }

    // fireworks: pops and crackle
    for (const at of [1.4, 2.3, 3.1]) {
      boom(f0 + at, 0.45, out);
      for (let i = 0; i < 16; i++) {
        const ct = f0 + at + 0.15 + Math.random() * 0.8;
        const k = noise(ct, 0.06, out, 'highpass', 3500);
        k.g.gain.setValueAtTime(0.0001, ct);
        k.g.gain.exponentialRampToValueAtTime(0.18 + Math.random() * 0.2, ct + 0.004);
        k.g.gain.exponentialRampToValueAtTime(0.0001, ct + 0.05);
      }
    }

    // and party horns to finish
    horn(f0 + 2.75, out);
    horn(f0 + 3.25, out);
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
  const el = $('#panel').hidden ? $('#compact') : $('#panel');
  if (!el || el.hidden) return;
  const r = el.getBoundingClientRect(); // includes the zoom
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
    if (btn.dataset.act === 'resume') {
      if (S.resume && S.resume.all && !btn.closest('.parked') && !(S.sessions.find((x) => x.id === id) || {}).armed) {
        view = 'settings'; // on for every session: the switch for that is in Settings
        return render();
      }
      pulse.toggleResume(id);
    }
    if (btn.dataset.act === 'pin') pulse.togglePin(id);
    if (btn.dataset.act === 'mute') pulse.toggleMute(id);
    if (btn.dataset.act === 'folder') pulse.openFolder(id);
    return;
  }
  if (row.classList.contains('parked')) return;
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
  if (e.target.closest('[data-launch]')) return startDemo();
  const test = e.target.closest('[data-test]');
  if (test) return pulse.test(test.dataset.test);
  onSettingsInput(e);
});
sv.addEventListener('change', onSettingsInput);
sv.addEventListener('input', onSettingsInput);

// Drag the widget by its header or the mini view. The main process moves the window while the
// button is down (no native drag area, so double-clicks reach us everywhere).
let dragFrom = null;
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.target.closest('.hdr, .compact') || e.target.closest('button, a, input, select')) return;
  dragFrom = { x: e.screenX, y: e.screenY, moved: false, el: e.target };
  e.target.setPointerCapture(e.pointerId);
  pulse.drag(true);
});
document.addEventListener('pointermove', (e) => {
  if (dragFrom && Math.abs(e.screenX - dragFrom.x) + Math.abs(e.screenY - dragFrom.y) > 3) dragFrom.moved = true;
});
const endDrag = () => {
  const d = dragFrom;
  if (!d) return;
  dragFrom = null;
  pulse.drag(false);
  // a drag that ends where it started is a click; one that moved the widget isn't
  if (d.moved) {
    const swallow = (e) => e.stopPropagation();
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, { capture: true }), 300);
  }
};
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);
document.addEventListener('lostpointercapture', endDrag);
addEventListener('blur', endDrag);

// double-click switches between the full and the mini view
document.addEventListener('dblclick', (e) => {
  if (e.target.closest('button, a, input, select, .lim, .row, .more, .settings, .state-card')) return;
  pulse.toggleCompact();
});
$('#alo').addEventListener('click', pokeAlo);
// Ctrl + wheel or Ctrl + plus/minus/0: bigger or smaller
addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  stepSize(e.deltaY < 0 ? 1 : -1);
}, { passive: false });
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  if (e.key === '=' || e.key === '+') stepSize(1);
  else if (e.key === '-') stepSize(-1);
  else if (e.key === '0') stepSize(0);
  else return;
  e.preventDefault();
});

Alo.mount($('#alo'));
Fireworks.init($('#fx'));

pulse.onState((st) => {
  S = st;
  render();
});
pulse.onSound((kind, volume) => playSound(kind, volume));
pulse.onCelebrate((volume) => celebrate(volume));
pulse.onResumed(() => {
  if (!S || !S.settings.showAlo) return;
  Alo.hop();
  Alo.flash('joy', 1600);
  say = { text: 'Back to work!', until: Date.now() + 5000 };
  updateAlo(Date.now());
});
pulse.onSizeStep((dir) => stepSize(dir === 1 ? 1 : -1));
pulse.onView((v) => {
  view = v === 'settings' ? 'settings' : 'main';
  if (S && S.settings.compact) pulse.setSetting('compact', false);
  render();
});
const ro = new ResizeObserver(() => reportSize());
ro.observe($('#panel'));
ro.observe($('#compact'));
tickLoop();
pulse.ready();
