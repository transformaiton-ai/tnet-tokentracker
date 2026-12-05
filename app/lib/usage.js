'use strict';
// Reads the Claude plan usage (5-hour session + weekly limits) the same way
// Claude Code's /usage does: with the OAuth login Claude Code keeps on this
// computer (~/.claude/.credentials.json; on macOS, the login keychain item
// "Claude Code-credentials"). The token is read fresh on every call (Claude
// Code rotates it), is only ever sent to api.anthropic.com, and is never logged.
const fs = require('fs');
const { execFileSync } = require('child_process');
const path = require('path');
const os = require('os');

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const CRED_FILE = path.join(CLAUDE_DIR, '.credentials.json');
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

function fail(code, message, extra) {
  const e = new Error(message);
  e.code = code;
  Object.assign(e, extra);
  return e;
}

function readKeychain() {
  // macOS: Claude Code keeps its login in the keychain instead of the file
  if (process.platform !== 'darwin') return null;
  try {
    const out = execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 8000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(out.trim());
  } catch {
    return null;
  }
}

function readLogin() {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(CRED_FILE, 'utf8').replace(/^\uFEFF/, ''));
  } catch {}
  if (!raw || !raw.claudeAiOauth) raw = readKeychain() || raw;
  if (!raw) throw fail('NO_LOGIN', 'No Claude Code login found. Sign in to Claude Code once, then refresh.');
  const o = raw && raw.claudeAiOauth;
  if (!o || !o.accessToken) throw fail('NO_LOGIN', 'Claude Code is not signed in with a Claude account.');
  return o;
}

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function normalize(j, login) {
  const limits = [];
  if (Array.isArray(j.limits) && j.limits.length) {
    for (const l of j.limits) {
      const p = num(l.percent_precise) ?? num(l.percent);
      if (p == null) continue;
      limits.push({
        kind: String(l.kind || 'limit'),
        group: l.group || null,
        percent: num(l.percent) ?? Math.round(p),
        precise: p,
        resetsAt: l.resets_at || null,
        severity: l.severity || null,
        active: !!l.is_active,
      });
    }
  } else {
    const legacy = [
      ['session', 'session', j.five_hour],
      ['weekly_all', 'weekly', j.seven_day],
      ['weekly_opus', 'weekly', j.seven_day_opus],
      ['weekly_sonnet', 'weekly', j.seven_day_sonnet],
    ];
    for (const [kind, group, w] of legacy) {
      if (!w || num(w.utilization) == null) continue;
      const p = num(w.utilization_precise) ?? w.utilization;
      limits.push({ kind, group, percent: Math.round(w.utilization), precise: p, resetsAt: w.resets_at || null, severity: null, active: false });
    }
  }
  const ex = j.extra_usage;
  return {
    plan: login.subscriptionType || null,
    limits,
    extra: ex && ex.is_enabled ? { used: ex.used_credits, limit: ex.monthly_limit, currency: ex.currency } : null,
    fetchedAt: Date.now(),
  };
}

async function fetchUsage(fetchImpl = fetch) {
  const login = readLogin();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  let r;
  try {
    r = await fetchImpl(USAGE_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${login.accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        Accept: 'application/json',
        'User-Agent': 'TNet-TokenTracker/1.1 (desktop usage widget)',
      },
      signal: ctrl.signal,
    });
  } catch (e) {
    throw fail('OFFLINE', e.name === 'AbortError' ? 'Usage request timed out.' : 'Could not reach Anthropic (offline?).');
  } finally {
    clearTimeout(timer);
  }
  if (r.status === 401 || r.status === 403) {
    const expired = login.expiresAt && login.expiresAt < Date.now();
    throw fail('AUTH', expired
      ? 'Your Claude Code login token expired. Open Claude Code (desktop or terminal) once and it will refresh.'
      : 'Anthropic rejected the Claude Code login. Sign in to Claude Code again.');
  }
  if (r.status === 429) {
    const ra = Number(r.headers.get('retry-after'));
    throw fail('RATE_LIMIT', 'Usage endpoint is rate limiting; backing off.', { retryAfterMs: isFinite(ra) && ra > 0 ? ra * 1000 : null });
  }
  if (!r.ok) throw fail('HTTP', `Usage request failed (HTTP ${r.status}).`);
  let j;
  try {
    j = await r.json();
  } catch {
    throw fail('HTTP', 'Usage response was not JSON.');
  }
  return normalize(j, login);
}

module.exports = { fetchUsage, CRED_FILE };
