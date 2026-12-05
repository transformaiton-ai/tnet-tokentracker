/* Canvas fireworks for finished tasks. */
const Fireworks = (() => {
  'use strict';
  const COLORS = ['#5ff0ff', '#3d8bff', '#ffd166', '#ff6fae', '#ffffff', '#a78bfa', '#7dffb2', '#ff9f43'];
  let cv, g, W = 0, H = 0, raf = 0, last = 0, pending = 0, hooks = {};
  const rockets = [], sparks = [], flashes = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (a) => a[Math.floor(Math.random() * a.length)];

  function init(canvas, h = {}) {
    cv = canvas; g = cv.getContext('2d'); hooks = h;
    resize(); addEventListener('resize', resize);
  }
  function resize() {
    const d = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * d); cv.height = Math.round(H * d);
    g.setTransform(d, 0, 0, d, 0, 0);
  }

  function launch() {
    const tx = rnd(W * 0.15, W * 0.85), ty = rnd(H * 0.1, H * 0.42);
    const sx = tx + rnd(-W * 0.1, W * 0.1);
    const gr = 0.11;
    const vy = -Math.sqrt(2 * gr * (H - ty));
    const vx = (tx - sx) / (-vy / gr);
    rockets.push({ x: sx, y: H + 4, vx, vy, gr, color: pick(COLORS), trail: [] });
    hooks.onLaunch && hooks.onLaunch();
  }

  function burst(r) {
    const n = Math.round(rnd(60, 95));
    const k = Math.max(0.6, Math.min(W, H) / 330);
    const ring = Math.random() < 0.3, c2 = pick(COLORS);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rnd(-0.06, 0.06);
      const s = (ring ? rnd(3.1, 3.5) : Math.sqrt(Math.random()) * 3.8 + 0.4) * k;
      sparks.push({
        x: r.x, y: r.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        life: 1, decay: rnd(0.011, 0.02), color: Math.random() < 0.7 ? r.color : c2,
        size: rnd(1.4, 2.6), glitter: Math.random() < 0.25, trail: [],
      });
    }
    flashes.push({ x: r.x, y: r.y, life: 1, color: r.color });
    hooks.onBurst && hooks.onBurst();
  }

  function frame(ts) {
    const dt = last ? Math.min(2.5, (ts - last) / 16.67) : 1;
    last = ts;
    g.clearRect(0, 0, W, H);
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';

    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i];
      const rad = 70 * (1.4 - f.life);
      const grd = g.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);
      grd.addColorStop(0, 'rgba(255,255,255,' + (0.5 * f.life) + ')');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd; g.beginPath(); g.arc(f.x, f.y, rad, 0, Math.PI * 2); g.fill();
      f.life -= 0.08 * dt;
      if (f.life <= 0) flashes.splice(i, 1);
    }

    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      r.trail.push([r.x, r.y]); if (r.trail.length > 6) r.trail.shift();
      r.x += r.vx * dt; r.y += r.vy * dt; r.vy += r.gr * dt;
      g.strokeStyle = r.color; g.lineWidth = 2.2; g.globalAlpha = 0.85;
      g.beginPath(); g.moveTo(r.trail[0][0], r.trail[0][1]); g.lineTo(r.x, r.y); g.stroke();
      g.globalAlpha = 1; g.fillStyle = '#fff';
      g.beginPath(); g.arc(r.x, r.y, 2.2, 0, Math.PI * 2); g.fill();
      if (r.vy >= -0.4) { burst(r); rockets.splice(i, 1); }
    }

    for (let i = sparks.length - 1; i >= 0; i--) {
      const p = sparks[i];
      p.trail.push([p.x, p.y]); if (p.trail.length > 6) p.trail.shift();
      const drag = Math.pow(0.975, dt);
      p.vx *= drag; p.vy = p.vy * drag + 0.05 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.life -= p.decay * dt;
      if (p.life <= 0) { sparks.splice(i, 1); continue; }
      g.globalAlpha = p.glitter ? p.life * (Math.random() < 0.5 ? 1 : 0.15) : p.life;
      g.strokeStyle = p.color; g.lineWidth = p.size;
      g.beginPath(); g.moveTo(p.trail[0][0], p.trail[0][1]); g.lineTo(p.x, p.y); g.stroke();
    }
    g.globalAlpha = 1;

    if (rockets.length || sparks.length || flashes.length || pending > 0) {
      raf = requestAnimationFrame(frame);
    } else {
      raf = 0; last = 0; g.clearRect(0, 0, W, H);
    }
  }

  function kick() { if (!raf) raf = requestAnimationFrame(frame); }

  function show({ count = 7, span = 2300 } = {}) {
    if (!cv) return;
    resize();
    for (let i = 0; i < count; i++) {
      pending++;
      setTimeout(() => { pending--; launch(); kick(); }, i === 0 ? 0 : rnd(150, span));
    }
    kick();
  }

  return { init, show };
})();
