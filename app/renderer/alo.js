/* ALO, the Transformaiton robot: blinking, glancing around, moods and little moves.
   Same ALO as in TNet Timer, plus the moods a usage widget needs (potty dance, asleep, launch). */
const Alo = (() => {
  'use strict';
  let el = null, face = 'happy', override = null, overrideUntil = 0, overrideTimer = 0;
  const timers = {};
  const NO_BLINK = new Set(['joy', 'sleep', 'squeeze']);

  function mount(node) {
    el = node;
    loopBlink();
    loopLook();
  }

  function setMode(m) { if (el && el.dataset.mode !== m) el.dataset.mode = m; }

  function setFace(f) { face = f; apply(); }

  /* show a face for a moment (wink, joy…) then fall back to the mood */
  function flash(f, ms) {
    override = f; overrideUntil = Date.now() + ms;
    clearTimeout(overrideTimer);
    overrideTimer = setTimeout(apply, ms + 20);
    apply();
  }

  function apply() {
    if (!el) return;
    const f = override && Date.now() < overrideUntil ? override : face;
    if (el.dataset.face !== f) el.dataset.face = f;
  }

  function once(cls, ms) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth; // restart the animation
    el.classList.add(cls);
    clearTimeout(timers[cls]);
    timers[cls] = setTimeout(() => el.classList.remove(cls), ms);
  }

  function blink() {
    if (!el || NO_BLINK.has(el.dataset.face)) return;
    once('blink', 140);
  }

  function loopBlink() {
    setTimeout(() => {
      blink();
      if (Math.random() < 0.22) setTimeout(blink, 280);
      loopBlink();
    }, 2300 + Math.random() * 3600);
  }

  function look(x, y) {
    if (!el) return;
    el.style.setProperty('--look-x', x + 'px');
    el.style.setProperty('--look-y', y + 'px');
  }

  function loopLook() {
    setTimeout(() => {
      const m = el && el.dataset.mode;
      const r = Math.random();
      if (m === 'final' || m === 'party') look(0, 0);
      else if (m === 'sleep') look(0, 5);
      else if (m === 'potty') look(r < 0.5 ? -10 : 10, r < 0.25 || r > 0.75 ? 6 : -2); // looking around for a toilet
      else if (r < 0.4) look(0, 0);
      else if (r < 0.6) look(-8, 0);
      else if (r < 0.8) look(8, -1);
      else look(0, 7); // glance down at the numbers
      loopLook();
    }, (el && el.dataset.mode === 'potty' ? 500 : 1600) + Math.random() * 2600);
  }

  return {
    mount, setMode, setFace, flash, blink, look,
    hop: () => once('hop', 500),
    cheer: () => once('cheer', 1750),
    shake: () => once('shake', 750),
  };
})();
