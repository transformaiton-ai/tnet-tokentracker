'use strict';
// Keeps a small log of usage snapshots (one per fetch) so the widget can
// estimate your burn rate and warn before you hit a limit.
const fs = require('fs');

const KEEP_MS = 8 * 24 * 3600e3;
const minuteOf = (iso) => (iso ? Math.round(Date.parse(iso) / 60000) : null);
const find = (u, kind) => (u && u.limits ? u.limits.find((l) => l.kind === kind) : null);

class History {
  constructor(file) {
    this.file = file;
    this.points = [];
    try {
      const cutoff = Date.now() - KEEP_MS;
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line) continue;
        try {
          const p = JSON.parse(line);
          if (p && p.t >= cutoff) this.points.push(p);
        } catch {}
      }
    } catch {}
    this.rewrite();
  }

  rewrite() {
    try {
      fs.writeFileSync(this.file, this.points.map((p) => JSON.stringify(p)).join('\n') + (this.points.length ? '\n' : ''));
    } catch {}
  }

  add(u) {
    const s = find(u, 'session');
    const w = find(u, 'weekly_all');
    const p = { t: u.fetchedAt, s: s ? s.precise : null, sr: s ? minuteOf(s.resetsAt) : null, w: w ? w.precise : null, wr: w ? minuteOf(w.resetsAt) : null };
    this.points.push(p);
    try {
      fs.appendFileSync(this.file, JSON.stringify(p) + '\n');
    } catch {}
    if (this.points.length > 4000) {
      const cutoff = Date.now() - KEEP_MS;
      this.points = this.points.filter((x) => x.t >= cutoff).slice(-3000);
      this.rewrite();
    }
  }

  // Straight-line pace over a recent look-back window, inside the current
  // limit window only. Returns { ratePerHour, hitAt|null } per limit.
  project(u) {
    const out = {};
    const plans = [
      ['session', 's', 75 * 60e3],
      ['weekly_all', 'w', 24 * 3600e3],
    ];
    for (const [kind, key, lookback] of plans) {
      const l = find(u, kind);
      if (!l || !l.resetsAt) continue;
      const win = minuteOf(l.resetsAt);
      const reset = Date.parse(l.resetsAt);
      const pts = this.points.filter((p) => p[key + 'r'] != null && Math.abs(p[key + 'r'] - win) <= 2 && p[key] != null && p.t >= u.fetchedAt - lookback);
      if (pts.length < 2) continue;
      const a = pts[0];
      const b = pts[pts.length - 1];
      const dt = b.t - a.t;
      if (dt < 10 * 60e3) continue;
      const dp = b[key] - a[key];
      if (dp <= 0) {
        out[kind] = { ratePerHour: 0, hitAt: null };
        continue;
      }
      const rate = dp / dt;
      const eta = b.t + (100 - b[key]) / rate;
      out[kind] = { ratePerHour: rate * 3600e3, hitAt: eta < reset ? eta : null };
    }
    return out;
  }
}

module.exports = { History };
