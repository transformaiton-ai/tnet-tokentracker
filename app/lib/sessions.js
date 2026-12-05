'use strict';
// Watches every running Claude Code session on this computer (terminal,
// VS Code, Claude desktop) without any hooks or settings changes:
//   ~/.claude/sessions/<pid>.json        live registry: busy / waiting / idle
//   ~/.claude/projects/<dir>/<id>.jsonl  transcript tail: thinking / which tool
//   Claude desktop session store         title + "waiting for your input" markers
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');

const HOME = os.homedir();
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const REG_DIR = path.join(CLAUDE_DIR, 'sessions');
const PROJ_DIR = path.join(CLAUDE_DIR, 'projects');

// How long a new state must hold before it counts (filters flicker).
const STABLE_MS = { working: 0, waiting: 1500, idle: 3500 };
const TAIL_BYTES = 384 * 1024;

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

const encodeCwd = (cwd) => String(cwd).replace(/[^a-zA-Z0-9]/g, '-');

function appName(ep) {
  if (!ep) return 'Claude Code';
  if (ep === 'claude-desktop') return 'Desktop';
  if (ep === 'claude-vscode') return 'VS Code';
  if (ep === 'cli') return 'Terminal';
  if (ep.includes('jetbrains')) return 'JetBrains';
  if (ep.startsWith('sdk')) return 'SDK';
  return ep.replace(/^claude-/, '');
}

const clip = (s, n) => {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const base = (p) => (p ? String(p).split(/[\\/]/).filter(Boolean).pop() || String(p) : '');

function toolLabel(name) {
  const map = {
    Bash: 'Running command', PowerShell: 'Running command', Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing',
    Write: 'Writing', NotebookEdit: 'Editing notebook', Grep: 'Searching code', Glob: 'Finding files',
    WebSearch: 'Searching the web', WebFetch: 'Reading a web page', Agent: 'Running an agent', Task: 'Running an agent',
    AskUserQuestion: 'Asking you a question', ExitPlanMode: 'Plan ready for review', TodoWrite: 'Updating the plan',
    Skill: 'Using a skill', ToolSearch: 'Loading tools', Monitor: 'Monitoring',
  };
  if (map[name]) return map[name];
  if (name && name.startsWith('mcp__')) {
    const parts = name.split('__');
    let server = parts[1] || '';
    let tool = parts.slice(2).join(' ').replace(/[_-]+/g, ' ');
    if (/^[0-9a-f-]{20,}$/i.test(server)) server = 'connector';
    server = server.replace(/^(ccd_|claude[-_])/i, '').replace(/[_-]+/g, ' ');
    if (server && tool.toLowerCase().startsWith(server.toLowerCase() + ' ')) tool = tool.slice(server.length + 1);
    if (/update plan|wrap up/.test(tool)) return 'Updating progress';
    return `${server ? server + ': ' : ''}${tool}`.trim();
  }
  return `Using ${name || 'a tool'}`;
}

function summarizeTool(name, input) {
  const i = input || {};
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return clip(i.description || i.command, 80);
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return base(i.file_path || i.notebook_path);
    case 'Grep':
    case 'Glob':
      return clip(i.pattern, 60);
    case 'WebSearch':
      return clip(i.query, 70);
    case 'WebFetch':
      return clip(i.url, 70);
    case 'Agent':
    case 'Task':
      return clip(i.description || i.prompt, 70);
    case 'AskUserQuestion':
      return clip(questionText(i), 120);
    case 'Skill':
      return clip(i.skill, 50);
    default:
      return '';
  }
}

function questionText(i) {
  const q = i && Array.isArray(i.questions) ? i.questions[0] : null;
  return (q && (q.question || q.header)) || (i && i.question) || '';
}

function textOf(o) {
  const c = o.message && o.message.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.filter((b) => b && b.type === 'text' && b.text).map((b) => b.text).join(' ');
}

function plain(s) {
  return clip(String(s || '').replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>|[\]]/g, '').replace(/\(([^)]*:\/\/|[A-Za-z]:)[^)]*\)/g, ''), 170);
}

function parseTail(text) {
  const lines = text.split('\n');
  let msg = null;
  let lastText;
  let lastPrompt;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || line.charCodeAt(0) !== 123) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (lastPrompt === undefined && o.type === 'last-prompt') lastPrompt = o.lastPrompt || null;
    if ((o.type === 'assistant' || o.type === 'user') && o.message && !o.isSidechain && !o.isMeta) {
      if (!msg) msg = o;
      if (lastText === undefined && o.type === 'assistant') {
        const t = textOf(o);
        if (t.trim()) lastText = plain(t);
      }
      if (lastText === undefined && o.type === 'user' && typeof o.message.content === 'string') lastText = null; // turn boundary
    }
    if (msg && lastText !== undefined && lastPrompt !== undefined) break;
  }
  const d = { kind: 'unknown', tool: null, label: null, detail: null, question: null, lastText: lastText || null, lastPrompt: lastPrompt ? clip(lastPrompt, 140) : null, ts: null, limit: null };
  if (!msg) return d;
  d.ts = Date.parse(msg.timestamp) || null;
  d.limit = limitStop(msg);
  if (d.limit) d.lastText = d.limit.text;
  const content = msg.message.content;
  const blocks = Array.isArray(content) ? content : [{ type: 'text', text: String(content || '') }];
  if (msg.type === 'assistant') {
    const b = blocks[blocks.length - 1] || {};
    if (b.type === 'tool_use') {
      d.kind = 'tool';
      d.tool = b.name;
      d.label = toolLabel(b.name);
      d.detail = summarizeTool(b.name, b.input) || null;
      if (b.name === 'AskUserQuestion') d.question = clip(questionText(b.input), 160) || 'Claude has a question';
    } else if (b.type === 'thinking' || b.type === 'redacted_thinking') {
      d.kind = 'thinking';
      d.label = 'Thinking';
    } else {
      d.kind = 'writing';
      d.label = 'Writing';
    }
  } else {
    d.kind = 'thinking';
    d.label = 'Thinking';
  }
  return d;
}

// The turn ended because a usage limit was hit: Claude Code writes a stand-in assistant
// message ("You've hit your 5-hour limit · resets 4am") with the limit's reset time.
function limitStop(o) {
  if (!o || o.type !== 'assistant' || !o.isApiErrorMessage || o.error !== 'rate_limit') return null;
  const info = (o.apiErrorParams && o.apiErrorParams.rate_limit_info) || o.quotaLimits || {};
  const at = Number(info.resetsAt) > 0 ? Number(info.resetsAt) * 1000 : 0;
  return {
    uuid: String(o.uuid || o.timestamp || ''),
    hitAt: Date.parse(o.timestamp) || 0,
    resetsAt: at,
    type: String(info.rateLimitType || ''),
    text: clip(textOf(o), 120) || 'Usage limit reached',
  };
}

/** How a transcript ends right now (for sessions that are no longer open). */
async function transcriptEnd(file) {
  return parseTail(await readTail(file, TAIL_BYTES));
}

// A user entry that starts a turn (typed prompt), not a tool result.
function isPrompt(o) {
  if (o.type !== 'user' || !o.message || o.isMeta || o.isSidechain || o.isCompactSummary) return false;
  const c = o.message.content;
  if (typeof c === 'string') return true;
  return Array.isArray(c) && c.length > 0 && !c.some((b) => b && b.type === 'tool_result');
}

// Timestamp of the prompt that started the current turn (searches a deep tail once).
async function findTurnStart(file) {
  try {
    const lines = (await readTail(file, 8 * 1024 * 1024)).split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line || !line.includes('"type":"user"')) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (isPrompt(o)) return Date.parse(o.timestamp) || null;
    }
  } catch {}
  return null;
}

async function readTail(file, bytes) {
  const fh = await fsp.open(file, 'r');
  try {
    const st = await fh.stat();
    const start = Math.max(0, st.size - bytes);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, start);
    let s = buf.toString('utf8');
    if (start > 0) {
      const nl = s.indexOf('\n');
      s = nl >= 0 ? s.slice(nl + 1) : '';
    }
    return s;
  } finally {
    await fh.close();
  }
}

const exists = (p) => fsp.access(p).then(() => true, () => false);

function waitingLabel(w) {
  if (!w) return 'Needs your input';
  const map = {
    'input needed': 'Needs your input',
    'dialog open': 'Dialog open',
    'sandbox request': 'Approve sandbox access',
    'worker request': 'Approve a request',
    'goal proposal': 'Review the proposed goal',
    question: 'Has a question for you',
    permission: 'Needs permission',
  };
  return map[w] || w.charAt(0).toUpperCase() + w.slice(1);
}

function describeDesktopEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const pick = (...keys) => {
    for (const k of keys) {
      const v = k.split('.').reduce((o, p) => (o && typeof o === 'object' ? o[p] : undefined), e);
      if (typeof v === 'string' && v) return v;
    }
    return null;
  };
  const tool = pick('toolName', 'tool_name', 'tool.name', 'request.toolName', 'request.tool_name', 'input.toolName');
  if (tool === 'AskUserQuestion') return 'question';
  if (tool === 'ExitPlanMode') return 'Plan ready for approval';
  if (tool) return `Permission: ${toolLabel(tool).replace(/^Using /, '')}`;
  return null;
}

class SessionMonitor extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
    this.track = new Map();
    this.transcripts = new Map();
    this.deskDirs = [];
    this.deskDirsAt = 0;
    this.deskCache = new Map();
    this.initialized = false;
    this.scanning = false;
    this.lastSig = '';
  }

  start(intervalMs = 1500) {
    this.scan();
    this.timer = setInterval(() => this.scan(), intervalMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  get(id) {
    return this.sessions.get(id);
  }

  list() {
    return [...this.sessions.values()];
  }

  markUnseen(id, kind) {
    const t = this.track.get(id);
    if (!t) return;
    t.unseen = kind;
    t.unseenAt = Date.now();
    this.refreshPublic(id);
  }

  ack(id) {
    const t = this.track.get(id);
    if (!t || !t.unseen) return;
    t.unseen = null;
    this.refreshPublic(id);
  }

  refreshPublic(id) {
    const s = this.sessions.get(id);
    const t = this.track.get(id);
    if (s && t) s.unseen = t.unseen || null;
    this.emit('change');
  }

  async scan() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      await this._scan();
    } catch (e) {
      this.emit('error', e);
    } finally {
      this.scanning = false;
    }
  }

  async _scan() {
    const now = Date.now();
    let files = [];
    try {
      files = (await fsp.readdir(REG_DIR)).filter((f) => f.endsWith('.json'));
    } catch {}

    const regs = new Map();
    for (const f of files) {
      let o;
      try {
        o = JSON.parse(await fsp.readFile(path.join(REG_DIR, f), 'utf8'));
      } catch {
        continue;
      }
      if (!o || !o.sessionId || !o.pid || o.spare) continue;
      if (!isAlive(o.pid)) continue;
      const prev = regs.get(o.sessionId);
      if (!prev || (o.updatedAt || 0) > (prev.updatedAt || 0)) regs.set(o.sessionId, o);
    }

    const events = [];
    for (const [id, o] of regs) {
      let t = this.track.get(id);
      const isNew = !t;
      if (!t) {
        t = { stable: null, cand: null, candSince: now, turnStart: null, doneAt: null, lastTurnMs: null, unseen: null, unseenAt: 0, detail: null, desk: null, lastRemind: 0 };
        this.track.set(id, t);
      }

      const desk = o.entrypoint === 'claude-desktop' && o.hostSessionId ? await this.desktopInfo(o.hostSessionId, t) : null;
      const detail = await this.transcriptDetail(o, t);

      let raw;
      let waitingFor = null;
      if (o.status === 'waiting') {
        raw = 'waiting';
        waitingFor = o.waitingFor || 'input needed';
      } else if (desk && desk.waiting) {
        raw = 'waiting';
        waitingFor = desk.waitingFor || 'input needed';
      } else if (o.status === 'busy') {
        if (detail && detail.question) {
          raw = 'waiting';
          waitingFor = 'question';
        } else raw = 'working';
      } else raw = 'idle';

      if (raw !== t.cand) {
        t.cand = raw;
        t.candSince = now;
      }
      const statusAt = o.statusUpdatedAt || now;
      if (t.stable !== raw && (!this.initialized || isNew || now - t.candSince >= (STABLE_MS[raw] || 0))) {
        const from = t.stable;
        t.stable = raw;
        if (raw === 'working' || raw === 'waiting') {
          if (!from || from === 'idle') t.turnStart = o.status === 'busy' ? Math.min(statusAt, now) : now;
          if (!from && t.tFile) {
            // first sight mid-turn: the registry only knows the last status flip,
            // so take the turn's real start from the prompt in the transcript
            const ts = await findTurnStart(t.tFile);
            if (ts && ts < t.turnStart) t.turnStart = ts;
          }
          if (raw === 'working') t.unseen = null;
        }
        if (raw === 'idle') {
          t.doneAt = o.status === 'idle' ? statusAt : now;
          if (from === 'working' || from === 'waiting') t.lastTurnMs = t.turnStart ? Math.max(0, t.doneAt - t.turnStart) : null;
        }
        if (raw === 'waiting') t.waitingSince = now;
        if (this.initialized && !(isNew && raw !== 'waiting')) events.push({ id, from, to: raw });
      }
      if (t.stable === 'waiting') t.waitingFor = waitingFor || t.waitingFor;
      if (desk && t.unseen && desk.lastFocusedAt && desk.lastFocusedAt > t.unseenAt + 1000) t.unseen = null;

      const d = detail || {};
      this.sessions.set(id, {
        id,
        pid: o.pid,
        name: o.name || (desk && desk.title) || base(o.cwd) || 'Claude Code',
        cwd: o.cwd || '',
        folder: base(o.cwd),
        entrypoint: o.entrypoint || null,
        app: appName(o.entrypoint),
        hostSessionId: o.hostSessionId || null,
        background: !!(o.kind && o.kind !== 'interactive'),
        state: t.stable,
        waitingFor: t.stable === 'waiting' ? t.waitingFor : null,
        waitingLabel: t.stable === 'waiting' ? (t.waitingFor === 'question' && d.question ? 'Question: ' + d.question : waitingLabel(t.waitingFor)) : null,
        activity: t.stable === 'working' ? { kind: d.kind || 'thinking', label: d.label || 'Working', detail: d.detail || null } : null,
        turnStart: t.turnStart,
        doneAt: t.doneAt || (t.stable === 'idle' ? statusAt : null),
        lastTurnMs: t.lastTurnMs,
        lastText: d.lastText || null,
        lastPrompt: d.lastPrompt || null,
        unseen: t.unseen || null,
        limit: t.stable === 'idle' ? d.limit || null : null, // stopped by a usage limit
        transcript: t.tFile || null,
        jobId: o.jobId && /^[\w-]+$/.test(o.jobId) ? o.jobId : null, // a background session (`claude attach <jobId>`)
      });
    }

    for (const id of [...this.sessions.keys()]) {
      if (!regs.has(id)) {
        this.sessions.delete(id);
        this.track.delete(id);
        this.transcripts.delete(id);
      }
    }

    this.initialized = true;
    for (const ev of events) {
      const s = this.sessions.get(ev.id);
      if (!s) continue;
      if (ev.to === 'idle' && (ev.from === 'working' || ev.from === 'waiting')) this.emit('done', s);
      else if (ev.to === 'waiting') this.emit('waiting', s);
      else if (ev.to === 'working' && ev.from === 'idle') this.emit('started', s);
    }

    const sig = JSON.stringify(this.list());
    if (sig !== this.lastSig) {
      this.lastSig = sig;
      this.emit('change');
    }
  }

  // --- transcripts ---------------------------------------------------------
  async transcriptPath(o, t) {
    const cached = this.transcripts.get(o.sessionId);
    if (cached) return cached;
    const name = o.sessionId + '.jsonl';
    if (o.cwd) {
      const p = path.join(PROJ_DIR, encodeCwd(o.cwd), name);
      if (await exists(p)) {
        this.transcripts.set(o.sessionId, p);
        return p;
      }
    }
    const now = Date.now();
    if (now - (t.lastSearch || 0) < 30000) return null;
    t.lastSearch = now;
    let dirs = [];
    try {
      dirs = await fsp.readdir(PROJ_DIR);
    } catch {}
    for (const d of dirs) {
      const p = path.join(PROJ_DIR, d, name);
      if (await exists(p)) {
        this.transcripts.set(o.sessionId, p);
        return p;
      }
    }
    return null;
  }

  async transcriptDetail(o, t) {
    const file = await this.transcriptPath(o, t);
    if (!file) return t.detail;
    let st;
    try {
      st = await fsp.stat(file);
    } catch {
      this.transcripts.delete(o.sessionId);
      return t.detail;
    }
    if (t.tFile === file && t.tSize === st.size && t.tMtime === st.mtimeMs) return t.detail;
    try {
      const d = parseTail(await readTail(file, TAIL_BYTES));
      if (d.kind === 'unknown' && t.detail) {
        d.kind = t.detail.kind;
        d.label = t.detail.label;
        d.detail = t.detail.detail;
      }
      t.detail = d;
      t.tFile = file;
      t.tSize = st.size;
      t.tMtime = st.mtimeMs;
    } catch {}
    return t.detail;
  }

  // --- Claude desktop app session store --------------------------------------
  async desktopDirs() {
    const now = Date.now();
    if (now - this.deskDirsAt < 30000) return this.deskDirs;
    this.deskDirsAt = now;
    const roots = [];
    const la = process.env.LOCALAPPDATA;
    const ad = process.env.APPDATA;
    if (la) {
      try {
        for (const pkg of await fsp.readdir(path.join(la, 'Claude-Data'))) roots.push(path.join(la, 'Claude-Data', pkg, 'claude-code-sessions'));
      } catch {}
    }
    if (ad) roots.push(path.join(ad, 'Claude', 'claude-code-sessions'));
    roots.push(path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude-code-sessions'));
    roots.push(path.join(HOME, '.config', 'Claude', 'claude-code-sessions'));
    const out = [];
    for (const r of roots) {
      let accts;
      try {
        accts = await fsp.readdir(r, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const a of accts) {
        if (!a.isDirectory()) continue;
        let orgs;
        try {
          orgs = await fsp.readdir(path.join(r, a.name), { withFileTypes: true });
        } catch {
          continue;
        }
        for (const g of orgs) if (g.isDirectory()) out.push(path.join(r, a.name, g.name));
      }
    }
    this.deskDirs = out;
    return out;
  }

  async desktopInfo(hostId, t) {
    if (!/^[\w-]+$/.test(hostId)) return null;
    const info = { title: null, lastFocusedAt: null, waiting: false, waitingFor: null };
    for (const dir of await this.desktopDirs()) {
      const rec = path.join(dir, hostId + '.json');
      let st;
      try {
        st = await fsp.stat(rec);
      } catch {
        continue;
      }
      const c = this.deskCache.get(rec);
      if (c && c.mtime === st.mtimeMs) Object.assign(info, c.info);
      else {
        try {
          const j = JSON.parse(await fsp.readFile(rec, 'utf8'));
          const parsed = { title: j.title || null, lastFocusedAt: j.lastFocusedAt || null };
          this.deskCache.set(rec, { mtime: st.mtimeMs, info: parsed });
          Object.assign(info, parsed);
        } catch {}
      }
      const w = path.join(dir, 'waiting-input', hostId + '.json');
      try {
        const wj = JSON.parse(await fsp.readFile(w, 'utf8'));
        const entries = Array.isArray(wj) ? wj : Array.isArray(wj && wj.entries) ? wj.entries : null;
        info.waiting = entries ? entries.length > 0 : true;
        info.waitingFor = entries && entries.length ? describeDesktopEntry(entries[0]) : null;
      } catch (e) {
        if (e.code === 'ENOENT') info.waiting = false;
        else if (t.desk) {
          info.waiting = t.desk.waiting;
          info.waitingFor = t.desk.waitingFor;
        }
      }
      t.desk = info;
      return info;
    }
    return null;
  }
}

module.exports = { SessionMonitor, parseTail, toolLabel, transcriptEnd, limitStop };
