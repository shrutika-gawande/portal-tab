'use strict';
/* PortalTab: one ball, owned by exactly one window at a time.
   Windows talk over BroadcastChannel: hb (bounds+heartbeat), handoff, ack, ghost, spawn, bye. */
const ME = crypto.randomUUID(), SHORT = ME.slice(0, 4).toUpperCase();
const ch = new BroadcastChannel('portaltab-sync');
const HB_MS = 250, PEER_TIMEOUT = 1800, GAP_TOL = 150, MIN_OVERLAP = 40;
const REST = 0.97, MAX_V = 3500, ACK_TIMEOUT = 700, GHOST_TTL = 120;

const $ = id => document.getElementById(id);
const canvas = $('stage'), ctx = canvas.getContext('2d');
const START = performance.now();
const peers = new Map();        // id -> { b: bounds, hasBall, seen }
const seenHandoffs = new Set(); // handoff ids already applied (dedupe)
let ball = null;                // { x, y, vx, vy, r, hue } in local viewport px, only in the owner window
let limbo = null;               // handoff sent, waiting for ack
let grab = null, ghost = null, graceUntil = 0, raf = 0, hbTimer = 0, hudTimer = 0;
let last = performance.now(), lastKey = '', lastSent = 0, dpr = 1;

/* ---------- geometry ---------- */
function getBounds() {
  const chromeOffsetY = window.outerHeight - window.innerHeight;   // toolbar/tabs height
  return { x: window.screenX, y: window.screenY + chromeOffsetY, w: window.innerWidth, h: window.innerHeight };
}
function resize() {
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(innerWidth * dpr); canvas.height = Math.round(innerHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); sendHb();
}

/* ---------- messaging ---------- */
function post(m) { try { ch.postMessage({ ...m, from: ME }); } catch { /* channel closed */ } }
function sendHb(type = 'hb') { lastSent = performance.now(); post({ type, b: getBounds(), hasBall: !!ball }); }

ch.onmessage = ({ data: m }) => {
  if (!m || m.from === ME) return;
  const now = performance.now(), p = peers.get(m.from);
  if (p) p.seen = now;
  switch (m.type) {
    case 'hello': case 'hb':
      peers.set(m.from, { b: m.b, hasBall: m.hasBall, seen: now });
      if (m.type === 'hello') sendHb(); break;
    case 'bye': peers.delete(m.from); ghost = null; break;
    case 'ghost': ghost = { sx: m.sx, sy: m.sy, r: m.r, hue: m.hue, at: now }; break;
    case 'handoff': if (m.to === ME) receive(m); break;
    case 'ack': if (limbo && limbo.msg.hid === m.hid) limbo = null; break;
    case 'spawn': ball = null; limbo = null; grab = null; graceUntil = now + 2000; break;   // someone pressed Reset
  }
};

/* ---------- portals: which side has a neighbour window? ---------- */
function computePortals(b, now) {
  const out = { left: null, right: null };
  peers.forEach((p, id) => {
    if (now - p.seen > PEER_TIMEOUT) { peers.delete(id); return; }       // heartbeat timeout: edge becomes a wall again
    const overlap = Math.min(b.y + b.h, p.b.y + p.b.h) - Math.max(b.y, p.b.y);
    if (overlap < MIN_OVERLAP) return;
    if (Math.abs(p.b.x - (b.x + b.w)) <= GAP_TOL) out.right = { id, b: p.b };
    else if (Math.abs(b.x - (p.b.x + p.b.w)) <= GAP_TOL) out.left = { id, b: p.b };
  });
  return out;
}
const yFits = (portal, b) => { const sy = b.y + ball.y; return sy >= portal.b.y && sy <= portal.b.y + portal.b.h; };

/* ---------- handoff ---------- */
function handoff(portal, b) {
  const msg = {
    type: 'handoff', to: portal.id, hid: crypto.randomUUID(),
    sx: b.x + ball.x,            // ball centre in SHARED SCREEN coordinates
    sy: b.y + ball.y,            // (local y + this window's chrome-corrected top)
    vx: ball.vx, vy: ball.vy, r: ball.r, hue: ball.hue
  };
  post(msg);
  limbo = { msg, at: performance.now(), ball: { ...ball } };
  ball = null;                   // same frame: we no longer own the ball, so no second message can be sent
  graceUntil = performance.now() + 2000;
  flash(portal.b.x > b.x ? 'edgeR' : 'edgeL');
}
function receive(m) {
  if (seenHandoffs.has(m.hid)) { post({ type: 'ack', hid: m.hid }); return; }   // duplicate: re-ack, never spawn twice
  seenHandoffs.add(m.hid);
  if (seenHandoffs.size > 50) seenHandoffs.delete(seenHandoffs.values().next().value);
  const b = getBounds();
  ball = {
    x: m.sx - b.x, y: m.sy - b.y,      // shared screen coords -> MY viewport: this is where a lower/higher window lines up
    vx: m.vx, vy: m.vy, r: m.r, hue: m.hue
  };
  ghost = null; grab = null; graceUntil = performance.now() + 2000;
  post({ type: 'ack', hid: m.hid }); sendHb();
}
function flash(id) { const el = $(id); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 300); }

/* ---------- physics ---------- */
function spawn(announce) {
  ball = {
    x: innerWidth / 2, y: innerHeight / 2, r: 22, hue: Math.floor(Math.random() * 360),
    vx: (Math.random() < .5 ? -1 : 1) * (350 + Math.random() * 250), vy: (Math.random() - .5) * 500
  };
  limbo = null; graceUntil = performance.now() + 2000;
  if (announce) post({ type: 'spawn' });
  sendHb();
}
function step(dt, b, pt) {
  ball.x += ball.vx * dt; ball.y += ball.vy * dt;
  const r = ball.r;
  if (ball.vy < 0 && ball.y - r < 0) { ball.y = r; ball.vy = -ball.vy * REST; }
  if (ball.vy > 0 && ball.y + r > b.h) { ball.y = b.h - r; ball.vy = -ball.vy * REST; }
  if (ball.vx > 0 && ball.x + r >= b.w) {
    if (pt.right && yFits(pt.right, b)) { if (ball.x >= b.w) handoff(pt.right, b); }          // open portal: pass until centre crosses
    else { ball.x = b.w - r; ball.vx = -ball.vx * REST; }                                      // solid wall
  } else if (ball.vx < 0 && ball.x - r <= 0) {
    if (pt.left && yFits(pt.left, b)) { if (ball.x <= 0) handoff(pt.left, b); }
    else { ball.x = r; ball.vx = -ball.vx * REST; }
  }
}

/* ---------- drawing ---------- */
function drawBall(x, y, r, hue, alpha) {
  ctx.save(); ctx.globalAlpha = alpha;
  const g = ctx.createRadialGradient(x - r * .3, y - r * .3, r * .1, x, y, r);
  g.addColorStop(0, `hsl(${hue} 100% 80%)`); g.addColorStop(1, `hsl(${hue} 85% 50%)`);
  ctx.shadowColor = `hsl(${hue} 100% 60%)`; ctx.shadowBlur = 24;
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.restore();
}
function draw(b, now) {
  ctx.clearRect(0, 0, b.w, b.h);
  if (ball) drawBall(ball.x, ball.y, ball.r, ball.hue, 1);
  if (ghost && now - ghost.at < GHOST_TTL) drawBall(ghost.sx - b.x, ghost.sy - b.y, ghost.r, ghost.hue, 1); // the part of the ball in the neighbour
}

/* ---------- main loop ---------- */
function frame(t) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min((t - last) / 1000, 0.05); last = t;           // delta time, clamped after tab stalls
  const now = performance.now(), b = getBounds();
  const key = `${b.x}|${b.y}|${b.w}|${b.h}`;
  if (key !== lastKey) { lastKey = key; if (now - lastSent > 40) sendHb(); }   // window moved or resized
  const pt = computePortals(b, now);
  if (ball && !grab) step(dt, b, pt);
  if (ball && ((pt.right && ball.x > b.w - ball.r) || (pt.left && ball.x < ball.r)))
    post({ type: 'ghost', sx: b.x + ball.x, sy: b.y + ball.y, r: ball.r, hue: ball.hue });
  if (limbo && now - limbo.at > ACK_TIMEOUT) {                      // no ack: receiver vanished, take the ball back
    ball = limbo.ball; ball.vx = -ball.vx; ball.x = Math.min(Math.max(ball.x, ball.r), b.w - ball.r); limbo = null;
  }
  $('edgeL').classList.toggle('on', !!pt.left); $('edgeR').classList.toggle('on', !!pt.right);
  draw(b, now);
}
function housekeeping() {
  const now = performance.now();
  sendHb();
  if (!ball && !limbo && !grab && now > graceUntil && now - START > 800) {   // nobody owns a ball: lowest window id spawns one
    const anyHas = [...peers.values()].some(p => p.hasBall);
    const lowest = [...peers.keys()].every(id => ME < id);
    if (!anyHas && lowest) spawn(false);
  }
}
function updateHud() {
  const now = performance.now(), b = getBounds(), pt = computePortals(b, now), n = peers.size;
  $('hWin').textContent = SHORT;
  $('hPeer').textContent = n ? `connected (${n})` : 'searching…';
  $('hPortal').textContent = (pt.left ? 'left ' : '') + (pt.right ? 'right' : '') || 'none (walls)';
  $('hBall').textContent = ball ? 'in this window' : limbo ? 'in transit' : n ? 'in other window' : 'none';
}

/* ---------- click and flick ---------- */
canvas.addEventListener('pointerdown', e => {
  if (!ball || Math.hypot(e.clientX - ball.x, e.clientY - ball.y) > ball.r + 18) return;
  grab = { samples: [] }; canvas.setPointerCapture(e.pointerId); ball.vx = ball.vy = 0;
  moveGrab(e);
});
function moveGrab(e) {
  ball.x = Math.min(Math.max(e.clientX, ball.r), innerWidth - ball.r);
  ball.y = Math.min(Math.max(e.clientY, ball.r), innerHeight - ball.r);
  const t = performance.now(); grab.samples.push({ x: e.clientX, y: e.clientY, t });
  while (grab.samples.length > 2 && t - grab.samples[0].t > 100) grab.samples.shift();
}
canvas.addEventListener('pointermove', e => { if (grab && ball) moveGrab(e); });
function release() {
  if (!grab) return;
  const s = grab.samples, a = s[0], z = s[s.length - 1], dt = (z.t - a.t) / 1000;
  if (ball && s.length > 1 && dt > 0.005) {
    let vx = (z.x - a.x) / dt, vy = (z.y - a.y) / dt; const sp = Math.hypot(vx, vy);
    if (sp > MAX_V) { vx *= MAX_V / sp; vy *= MAX_V / sp; }
    ball.vx = vx; ball.vy = vy;
  }
  grab = null;
}
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);

/* ---------- lifecycle ---------- */
$('spawn').addEventListener('click', () => spawn(true));
window.addEventListener('resize', resize);
function teardown() {
  post({ type: 'bye' });
  cancelAnimationFrame(raf); clearInterval(hbTimer); clearInterval(hudTimer);
  window.removeEventListener('resize', resize); ch.close();
}
window.addEventListener('beforeunload', teardown);
window.addEventListener('pagehide', teardown);

resize(); sendHb('hello');
hbTimer = setInterval(housekeeping, HB_MS);
hudTimer = setInterval(updateHud, 200);
raf = requestAnimationFrame(frame);
setTimeout(() => { if (!ball && !limbo && peers.size === 0) spawn(false); }, 700);   // alone after startup: make a ball