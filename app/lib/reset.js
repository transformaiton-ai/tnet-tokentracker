'use strict';
/**
 * Knows when you're out of Claude (a session or weekly limit at 100%) and fires once
 * when that limit resets, so the widget can throw a party.
 */

// only these two stop you working; a full Opus-only or Sonnet-only week still leaves the other models
const BLOCKING = new Set(['session', 'weekly_all']);
// the server's reset stamp drifts by a second between calls, so work in whole minutes
const minuteMs = (iso) => Math.round(Date.parse(iso) / 60000) * 60000;

/** When you can work again, or 0 if no limit is used up. If both are used up, the later reset. */
function blockedUntil(usage) {
  let until = 0;
  for (const l of (usage && usage.limits) || []) {
    if (!BLOCKING.has(l.kind) || !(l.percent >= 100) || !l.resetsAt) continue;
    const t = minuteMs(l.resetsAt);
    if (t > until) until = t;
  }
  return until;
}

class ResetWatch {
  /**
   * @param {(reason: 'reset' | 'early', until: number) => void} onReset  called once per used-up limit
   */
  constructor(onReset, timers = { setTimeout, clearTimeout }) {
    this.onReset = onReset;
    this.timers = timers;
    this.until = 0; // the reset we're counting down to (0 = not out)
    this.timer = null;
    this.firedFor = 0;
  }

  /** Call after every usage fetch. */
  update(usage, now = Date.now()) {
    const until = blockedUntil(usage);
    if (until > now) {
      if (until !== this.until) {
        this.until = until;
        this.timers.clearTimeout(this.timer);
        // setTimeout tops out at ~24 days; a week is well inside that
        this.timer = this.timers.setTimeout(() => this.fire('reset'), until - now);
      }
      return;
    }
    // not out any more: either the limit reset ahead of time, or the reset time has passed
    // (normally the timer has fired already; after the computer slept it may not have)
    if (this.until) this.fire(this.until > now ? 'early' : 'reset');
  }

  fire(reason) {
    this.timers.clearTimeout(this.timer);
    this.timer = null;
    const was = this.until;
    this.until = 0;
    if (!was || this.firedFor === was) return;
    this.firedFor = was;
    this.onReset(reason, was);
  }

  stop() {
    this.timers.clearTimeout(this.timer);
    this.timer = null;
  }
}

module.exports = { ResetWatch, blockedUntil };
