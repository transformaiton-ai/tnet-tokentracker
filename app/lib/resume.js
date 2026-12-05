'use strict';
/**
 * Resume automatically: when a Claude Code session was stopped by a usage limit and you ticked
 * "Resume automatically" on it, continue it once the limit has reset, as if you had typed
 * "resume your work" yourself.
 *
 * It uses Claude Code's own documented command for this, `claude --bg --resume <id> "<prompt>"`:
 * the conversation carries on in the background under the same ID (or in a copy when the
 * original window is still open), and `claude attach <id>` opens it in a terminal.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');

const PROMPT =
  'The usage limit has reset. Resume your work: continue the task you were doing from where you stopped. ' +
  '(Sent automatically by TNet TokenTracker because "Resume automatically" was ticked for this session.)';

const GRACE_MS = 90e3; // after the reset: Claude Code's own auto-continue goes first, if it's on
const RETRY_MS = 10 * 60e3; // a limit that still says "out" after the reset: look again later
const MAX_PER_DAY = 4; // never loop: a session is resumed at most this often in 24 hours

/**
 * Is this stopped session due to be resumed now?
 * @param {{resetsAt:number, hitAt:number, uuid:string}} limit  from the transcript
 * @param {{now:number, blockedUntil:number, usageAt:number, usageFailing?:boolean, tried:Set<string>, recent:number[]}} ctx
 *   (a session Claude Code already continued no longer ends with the limit message, so it never gets here)
 * @returns {{due:boolean, at:number, why?:string}}  at: when it will be due (0 = unknown)
 */
function whenDue(limit, ctx) {
  const { now } = ctx;
  if (!limit) return { due: false, at: 0, why: 'not stopped by a limit' };
  if (ctx.tried.has(limit.uuid)) return { due: false, at: 0, why: 'already resumed' };
  // the reset the transcript names; if it has none, an hour after the stop and then the usage check decides
  let at = (limit.resetsAt || limit.hitAt + 60 * 60e3) + GRACE_MS;
  // the usage check says you're still out (a weekly limit on top of the 5-hour one, say)
  if (ctx.blockedUntil && ctx.blockedUntil + GRACE_MS > at) at = ctx.blockedUntil + GRACE_MS;
  if (now < at) return { due: false, at, why: 'waiting for the reset' };
  if (ctx.blockedUntil > now) return { due: false, at: ctx.blockedUntil + GRACE_MS, why: 'still out' };
  const day = ctx.recent.filter((t) => now - t < 24 * 3600e3);
  if (day.length >= MAX_PER_DAY) return { due: false, at: 0, why: 'resumed too often today' };
  // the usage numbers should be fresh: at least as new as the reset, so we don't wake Claude into a 429
  if (ctx.usageAt && ctx.usageAt < at - GRACE_MS && !(ctx.usageFailing && now > at + RETRY_MS)) return { due: false, at: now + 60e3, why: 'waiting for fresh usage' };
  return { due: true, at };
}

// ---------------------------------------------------------- the claude command --
let found;
function candidates() {
  const home = os.homedir();
  const win = process.platform === 'win32';
  const list = [];
  const exe = (p) => (win ? [p + '.exe', p + '.cmd'] : [p]);
  list.push(...exe(path.join(home, '.local', 'bin', 'claude')));
  list.push(...exe(path.join(home, '.claude', 'local', 'claude')));
  if (win) {
    if (process.env.APPDATA) list.push(path.join(process.env.APPDATA, 'npm', 'claude.cmd'));
  } else {
    list.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/usr/bin/claude', path.join(home, '.npm-global', 'bin', 'claude'));
  }
  return list;
}

/** Finds the `claude` command (a GUI app may not have the shell's PATH). Resolves to a path or null. */
function findClaude() {
  if (found !== undefined) return Promise.resolve(found);
  for (const p of candidates()) {
    try {
      if (fs.statSync(p).isFile()) return Promise.resolve((found = p));
    } catch {}
  }
  return new Promise((resolve) => {
    const [cmd, args] = process.platform === 'win32' ? ['where.exe', ['claude']] : ['/bin/sh', ['-lc', 'command -v claude']];
    execFile(cmd, args, { windowsHide: true, timeout: 8000 }, (err, out) => {
      const lines = String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const pick = lines.find((l) => /\.(exe|cmd)$/i.test(l)) || lines[0];
      found = !err && pick ? pick : null;
      resolve(found);
    });
  });
}
const forgetClaude = () => {
  found = undefined;
};

/** The environment for the claude we start: ours, minus anything left over from a Claude Code session. */
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_|ELECTRON_)/.test(k)) delete env[k];
  return env;
}

/**
 * Continue a session in the background. Resolves to
 * { ok, jobId?, copy?, output, error? }  (never rejects)
 */
async function resumeInBackground({ id, cwd }, prompt = PROMPT) {
  const claude = await findClaude();
  if (!claude) return { ok: false, error: 'NO_CLAUDE', output: '' };
  if (!/^[0-9a-f-]{8,}$/i.test(id)) return { ok: false, error: 'BAD_ID', output: '' };
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, error: 'NO_FOLDER', output: '' };
  const args = ['--bg', '--resume', id, prompt];
  const isCmd = /\.cmd$/i.test(claude);
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...r, output: out.slice(-2000) });
    };
    let child;
    try {
      child = isCmd
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${claude}" ${args.slice(0, 3).join(' ')} "${prompt.replace(/"/g, "'")}""`], { cwd, env: cleanEnv(), windowsHide: true, windowsVerbatimArguments: true })
        : spawn(claude, args, { cwd, env: cleanEnv(), windowsHide: true });
    } catch (e) {
      return finish({ ok: false, error: 'SPAWN', message: e.message });
    }
    const timer = setTimeout(() => finish(parse(true)), 90e3);
    const take = (b) => {
      out += String(b).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => finish({ ok: false, error: 'SPAWN', message: e.message }));
    child.on('exit', () => setTimeout(() => finish(parse(false)), 300));
    function parse(timedOut) {
      const m = out.match(/backgrounded\s*[·:-]?\s*([\w-]{4,})/i);
      // same conversation: the job id is the start of the session id; a copy gets a new one
      if (m) return { ok: true, jobId: m[1], copy: !String(id).toLowerCase().startsWith(m[1].toLowerCase()) };
      if (/not trusted/i.test(out)) return { ok: false, error: 'NOT_TRUSTED' };
      if (/not logged in|log in|login/i.test(out)) return { ok: false, error: 'LOGIN' };
      return { ok: false, error: timedOut ? 'TIMEOUT' : 'FAILED' };
    }
  });
}

/** Open a background session in a terminal window: `claude attach <jobId>`. */
async function attachInTerminal(jobId, cwd) {
  if (!/^[\w-]+$/.test(String(jobId))) return false;
  const claude = await findClaude();
  if (!claude) return false;
  const dir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  try {
    if (process.platform === 'win32') {
      const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
      const ps = `Set-Location -LiteralPath ${q(dir)}; & ${q(claude)} attach ${jobId}`;
      spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start', '""', 'powershell.exe', '-NoExit', '-NoProfile', '-Command', ps], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      const sh = `cd ${JSON.stringify(dir)} && ${JSON.stringify(claude)} attach ${jobId}`;
      spawn('osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(sh)}`, '-e', 'tell application "Terminal" to activate'], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('x-terminal-emulator', ['-e', claude, 'attach', jobId], { cwd: dir, detached: true, stdio: 'ignore' }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

const ERRORS = {
  NO_CLAUDE: "Couldn't find the claude command. Install Claude Code for the terminal (code.claude.com) so TokenTracker can resume sessions.",
  NOT_TRUSTED: 'Claude Code does not trust that folder yet. Run claude there once and accept the trust prompt.',
  LOGIN: 'Claude Code is not signed in on this computer. Run claude once and sign in.',
  NO_FOLDER: "The session's project folder is gone.",
  BAD_ID: 'That session has an unusual ID.',
  TIMEOUT: 'Claude Code did not answer in time.',
  FAILED: 'Claude Code could not start the session.',
  SPAWN: 'Claude Code could not be started.',
};

module.exports = { whenDue, findClaude, forgetClaude, resumeInBackground, attachInTerminal, PROMPT, ERRORS, GRACE_MS, RETRY_MS, MAX_PER_DAY };
