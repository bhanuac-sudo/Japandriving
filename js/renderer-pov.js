// renderer-pov.js — driver's-eye (windshield) view drawn with a plain perspective projection on the
// same Canvas 2D context. No engine: every world feature is projected with
//     screenX = W/2 + F * right / ahead        screenY = horizon + F * (eyeHeight - z) / ahead
// Flat things (asphalt, lines, zebra, rails) are clipped polygons on z = 0; upright things (buildings,
// cars, signs, signals, pedestrians, trains, barriers) are boxes / billboards sorted far-to-near.
import { drawSign, FONT_JA } from './signs.js';
import { CAR } from './physics.js';
import { fwd, wrapAngle } from './util.js';

const NEAR = 0.45;
const EYE_H = 1.2;
const COL = { sky0: '#7fb4e6', sky1: '#dce9f2', ground: '#7e8672', sidewalk: '#cfcbc0', asphalt: '#43474e', narrow: '#4a4e55', white: '#f4f4f0', yellow: '#f2b705', ballast: '#8b8478' };

function shade(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * k)));
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

class Cam {
  constructor(r, car) {
    this.W = r.w; this.H = r.h; this.ctx = r.ctx;
    this.F = Math.max(this.W * 0.62, this.H * 0.85);
    this.hz = this.H * 0.42;
    // smooth the heading a touch so path-following / steering never jitters the whole view
    r._povH = r._povH == null ? car.heading : r._povH + wrapAngle(car.heading - r._povH) * 0.4;
    this.h = r._povH;
    const f = fwd(this.h);
    this.fx = f.x; this.fy = f.y; this.rx = -f.y; this.ry = f.x;
    // driver sits on the RIGHT of a right-hand-drive Japanese car
    this.ex = car.x + this.fx * 0.35 + this.rx * 0.42; this.ey = car.y + this.fy * 0.35 + this.ry * 0.42;
  }
  cam(x, y, z) { const dx = x - this.ex, dy = y - this.ey; return { a: dx * this.fx + dy * this.fy, r: dx * this.rx + dy * this.ry, z }; }
  scr(c) { return { x: this.W / 2 + this.F * c.r / c.a, y: this.hz + this.F * (EYE_H - c.z) / c.a }; }
  /** Project a world point; null when behind the near plane. */
  p(x, y, z = 0) { const c = this.cam(x, y, z); return c.a < NEAR ? null : { ...this.scr(c), a: c.a }; }
  /** Fill a polygon (array of [x,y,z]) after clipping against the near plane. */
  poly(pts, fill, stroke, lw = 1) {
    let cs = pts.map((q) => this.cam(q[0], q[1], q[2] || 0));
    const out = [];
    for (let i = 0; i < cs.length; i++) {
      const A = cs[i], B = cs[(i + 1) % cs.length];
      const ai = A.a >= NEAR, bi = B.a >= NEAR;
      if (ai) out.push(A);
      if (ai !== bi) { const t = (NEAR - A.a) / (B.a - A.a); out.push({ a: NEAR, r: A.r + (B.r - A.r) * t, z: A.z + (B.z - A.z) * t }); }
    }
    if (out.length < 3) return false;
    const ctx = this.ctx; ctx.beginPath();
    out.forEach((c, i) => { const s = this.scr(c); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
    return true;
  }
}

/** Ground quad of a strip between two world points with half-width hw. */
function strip(cam, a, b, hw, fill, z = 0) {
  const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, nx = -dy / L * hw, ny = dx / L * hw;
  return cam.poly([[a.x + nx, a.y + ny, z], [b.x + nx, b.y + ny, z], [b.x - nx, b.y - ny, z], [a.x - nx, a.y - ny, z]], fill);
}

/** An upright box; faces are drawn back-to-front relative to the eye. */
function box(cam, cx, cy, heading, l, w, z0, z1, color, opts = {}) {
  const f = { x: Math.cos(heading), y: Math.sin(heading) }, s = { x: -f.y, y: f.x };
  const hl = l / 2, hw = w / 2;
  const C = (u, v) => [cx + f.x * u + s.x * v, cy + f.y * u + s.y * v];
  const corners = [C(hl, hw), C(hl, -hw), C(-hl, -hw), C(-hl, hw)];      // front-right, front-left, rear-left, rear-right
  const faces = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const nx = mx - cx, ny = my - cy;                                     // outward direction
    if (nx * (cam.ex - mx) + ny * (cam.ey - my) <= 0) continue;           // back-face
    const lit = 0.72 + 0.28 * Math.abs(nx * 0.4 + ny * 0.9) / (Math.hypot(nx, ny) || 1);
    faces.push({ pts: [[a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]], k: lit, i, d: Math.hypot(mx - cam.ex, my - cam.ey) });
  }
  faces.sort((p, q) => q.d - p.d);
  for (const fc of faces) cam.poly(fc.pts, shade(color, fc.k), opts.edge || 'rgba(0,0,0,.25)', 0.8);
  if (z1 > z0) cam.poly(corners.map((c) => [c[0], c[1], z1]), shade(color, 1.08), opts.edge || 'rgba(0,0,0,.2)', 0.8);
  return corners;
}

function car(cam, o) {
  const { x, y, heading, l, w } = o;
  box(cam, x, y, heading, l, w, 0.18, 0.92, o.color);
  box(cam, x - Math.cos(heading) * 0.2, y - Math.sin(heading) * 0.2, heading, l * 0.55, w * 0.88, 0.92, 1.45, shade(o.color, 0.85), { edge: 'rgba(20,30,50,.5)' });
  // lamps: red at the rear (brake = bright), white at the front; indicators amber
  const f = { x: Math.cos(heading), y: Math.sin(heading) }, s = { x: -f.y, y: f.x };
  const seeRear = (cam.fx * f.x + cam.fy * f.y) > 0;                      // same direction as us -> we see its rear
  const end = seeRear ? -l / 2 : l / 2;
  for (const side of [-1, 1]) {
    const px = x + f.x * end + s.x * side * (w / 2 - 0.22), py = y + f.y * end + s.y * side * (w / 2 - 0.22);
    const q = cam.p(px, py, 0.7); if (!q) continue;
    const r = Math.max(1.2, cam.F * 0.12 / q.a);
    cam.ctx.fillStyle = seeRear ? (o.brake ? '#ff2a1d' : '#8a1712') : '#fff6d0';
    cam.ctx.fillRect(q.x - r, q.y - r * 0.5, r * 2, r);
    const blink = o.blinker && Math.floor(o.t * 2.8) % 2 === 0 && ((o.blinker < 0) === (side * (seeRear ? 1 : -1) > 0) || false);
    if (blink) { cam.ctx.fillStyle = '#ffb000'; cam.ctx.fillRect(q.x - r, q.y + r * 0.5, r * 2, r * 0.7); }
  }
}

function ped(cam, p, t) {
  const q = cam.p(p.x, p.y, 0); if (!q) return;
  const k = cam.F / q.a, ctx = cam.ctx, child = p.kind === 'child', h = (child ? 1.1 : 1.65) * k, bw = (child ? 0.34 : 0.45) * k;
  const sw = Math.sin(t * 7 + (p.phase || 0)) * 0.12 * k;
  ctx.fillStyle = '#2d3748'; ctx.fillRect(q.x - bw * 0.45 + sw, q.y - h * 0.45, bw * 0.4, h * 0.45); ctx.fillRect(q.x + bw * 0.05 - sw, q.y - h * 0.45, bw * 0.4, h * 0.45);
  ctx.fillStyle = p.color || (child ? '#f6c344' : '#5b7fcf'); ctx.fillRect(q.x - bw / 2, q.y - h * 0.85, bw, h * 0.42);
  ctx.fillStyle = '#f1c9a5'; ctx.beginPath(); ctx.arc(q.x, q.y - h * 0.92, h * 0.09, 0, 7); ctx.fill();
}

function signalHead(cam, x, y, state, t) {
  const base = cam.p(x, y, 0), top = cam.p(x, y, 5.2); if (!base || !top) return;
  const k = cam.F / base.a, ctx = cam.ctx;
  ctx.strokeStyle = '#555'; ctx.lineWidth = Math.max(1, 0.12 * k); ctx.beginPath(); ctx.moveTo(base.x, base.y); ctx.lineTo(top.x, top.y); ctx.stroke();
  const w = 0.5 * k, h = 1.4 * k;
  ctx.fillStyle = '#20252b'; ctx.fillRect(top.x - w / 2, top.y - h / 2, w, h);
  const lights = [['#e23b30', 'R'], ['#f2b705', 'Y'], ['#2fbf71', 'G']];
  lights.forEach(([col, id], i) => {
    const on = state === id || (state === 'F' && id === 'G' && Math.floor(t * 3) % 2 === 0);
    ctx.fillStyle = on ? col : shade(col, 0.28);
    ctx.beginPath(); ctx.arc(top.x, top.y + (i - 1) * h * 0.31, Math.max(1, w * 0.36), 0, 7); ctx.fill();
    if (on) { ctx.fillStyle = col + '55'; ctx.beginPath(); ctx.arc(top.x, top.y + (i - 1) * h * 0.31, w * 0.9, 0, 7); ctx.fill(); }
  });
}

export function renderDriver(r, world, carState, game) {
  const cam = new Cam(r, carState), ctx = r.ctx, W = cam.W, H = cam.H, t = r.time;
  ctx.setTransform(r.dpr, 0, 0, r.dpr, 0, 0);
  // sky + ground
  const sky = ctx.createLinearGradient(0, 0, 0, cam.hz); sky.addColorStop(0, COL.sky0); sky.addColorStop(1, COL.sky1);
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, cam.hz + 1);
  ctx.fillStyle = COL.ground; ctx.fillRect(0, cam.hz, W, H - cam.hz);

  // ---- ground layer: sidewalks, asphalt, roundabout, rails, lines, paint
  for (const rd of world.roads) strip(cam, rd.p1, rd.p2, rd.half + rd.sidewalk + 0.15, '#8f8b82');
  for (const rd of world.roads) strip(cam, rd.p1, rd.p2, rd.half + rd.sidewalk, COL.sidewalk);
  for (const rd of world.roads) strip(cam, rd.p1, rd.p2, rd.half, rd.width < 5.4 ? COL.narrow : COL.asphalt);
  for (const g of world.rings || []) {
    const ring = (rad, fill) => { const pts = []; for (let k = 0; k < 40; k++) { const a = k / 40 * Math.PI * 2; pts.push([g.x + Math.cos(a) * rad, g.y + Math.sin(a) * rad, 0]); } cam.poly(pts, fill); };
    ring(g.outer + 0.3, '#8f8b82'); ring(g.outer, COL.asphalt);
  }
  for (const rl of world.rails) {
    strip(cam, rl.p1, rl.p2, rl.width / 2, COL.ballast);
    for (let k = 0; k < rl.tracks; k++) {
      const o = (k - (rl.tracks - 1) / 2) * rl.spacing;
      for (const gg of [-0.72, 0.72]) strip(cam, { x: rl.p1.x + rl.l.x * (o + gg), y: rl.p1.y + rl.l.y * (o + gg) }, { x: rl.p2.x + rl.l.x * (o + gg), y: rl.p2.y + rl.l.y * (o + gg) }, 0.07, '#c4c9cf', 0.02);
    }
  }
  for (const c of world.crossings) { const fr = c.frame; strip(cam, { x: c.center.x - fr.f.x * c.along, y: c.center.y - fr.f.y * c.along }, { x: c.center.x + fr.f.x * c.along, y: c.center.y + fr.f.y * c.along }, c.road.half, '#58524a', 0.01); }
  const dashRuns = (rd, runs, hw, fill, dashed) => {
    for (const [s0, s1] of runs) {
      if (!dashed) { strip(cam, { x: rd.p1.x + rd.d.x * s0, y: rd.p1.y + rd.d.y * s0 }, { x: rd.p1.x + rd.d.x * s1, y: rd.p1.y + rd.d.y * s1 }, hw, fill, 0.01); continue; }
      for (let s = s0; s < s1; s += 7.5) {
        const e = Math.min(s + 3, s1);
        const mx = rd.p1.x + rd.d.x * s, my = rd.p1.y + rd.d.y * s;
        if (Math.hypot(mx - cam.ex, my - cam.ey) > 140) continue;
        strip(cam, { x: mx, y: my }, { x: rd.p1.x + rd.d.x * e, y: rd.p1.y + rd.d.y * e }, hw, fill, 0.01);
      }
    }
  };
  for (const e of world.edgeRuns) { const rd = e.road; for (const [s0, s1] of e.runs) strip(cam, { x: rd.p1.x + rd.d.x * s0 + rd.l.x * e.lat, y: rd.p1.y + rd.d.y * s0 + rd.l.y * e.lat }, { x: rd.p1.x + rd.d.x * s1 + rd.l.x * e.lat, y: rd.p1.y + rd.d.y * s1 + rd.l.y * e.lat }, 0.07, 'rgba(255,255,255,.7)', 0.01); }
  for (const c of world.centerRuns) dashRuns(c.road, c.runs, c.style === 'yellow' ? 0.09 : 0.08, c.style === 'yellow' ? COL.yellow : COL.white, c.style === 'white');
  for (const p of world.paint) {
    if (p.type === 'stopLine') strip(cam, p.a, p.b, p.w / 2, COL.white, 0.012);
    else if (p.type === 'crosswalk') {
      const f = { x: Math.cos(p.heading), y: Math.sin(p.heading) }, s = { x: -f.y, y: f.x };
      const n = Math.floor(p.width / 0.9), start = -p.width / 2 + (p.width - n * 0.9) / 2 + 0.22;
      for (let i = 0; i < n; i++) {
        const v = start + i * 0.9 + 0.22;
        strip(cam, { x: p.cx + s.x * v - f.x * p.depth / 2, y: p.cy + s.y * v - f.y * p.depth / 2 }, { x: p.cx + s.x * v + f.x * p.depth / 2, y: p.cy + s.y * v + f.y * p.depth / 2 }, 0.22, COL.white, 0.012);
      }
    } else if (p.type === 'arrow') {
      const f = { x: Math.cos(p.heading), y: Math.sin(p.heading) }, s = { x: -f.y, y: f.x }, z = p.size;
      const P = (u, v) => [p.x + f.x * u + s.x * v, p.y + f.y * u + s.y * v, 0.012];
      cam.poly([P(z * .7, 0), P(z * .2, z * .45), P(z * .2, z * .17), P(-z * .7, z * .17), P(-z * .7, -z * .17), P(z * .2, -z * .17), P(z * .2, -z * .45)], 'rgba(244,244,240,.9)');
    }
  }
  // distance haze so far roads melt into the horizon
  const fog = ctx.createLinearGradient(0, cam.hz - 2, 0, cam.hz + H * 0.09); fog.addColorStop(0, 'rgba(220,233,242,.95)'); fog.addColorStop(1, 'rgba(220,233,242,0)');
  ctx.fillStyle = fog; ctx.fillRect(0, cam.hz - 2, W, H * 0.09 + 2);

  // ---- upright things, far to near
  const items = [];
  const add = (x, y, fn) => { const d = (x - cam.ex) * cam.fx + (y - cam.ey) * cam.fy; if (d > NEAR && d < 220) items.push({ d, fn }); };
  for (const b of world.buildings) {
    if (b.kind === 'parked' || b.kind === 'truck' || b.kind === 'bike') {
      add(b.x, b.y, () => car(cam, { x: b.x, y: b.y, heading: b.heading, l: b.l, w: b.w, color: b.color || '#7a8da6', t }));
    } else if (b.kind === 'wall') add(b.x, b.y, () => box(cam, b.x, b.y, b.heading, b.l, b.w, 0, 1.1, '#d98a1c'));
    else add((b.x1 + b.x2) / 2, (b.y1 + b.y2) / 2, () => box(cam, (b.x1 + b.x2) / 2, (b.y1 + b.y2) / 2, 0, b.x2 - b.x1, b.y2 - b.y1, 0, 6 + b.h * 14, b.color));
  }
  for (const g of world.rings || []) add(g.x, g.y, () => { const pts = []; for (let k = 0; k < 20; k++) { const a = k / 20 * Math.PI * 2; pts.push([g.x + Math.cos(a) * g.inner, g.y + Math.sin(a) * g.inner, 0.4]); } cam.poly(pts, '#6f8a58', '#cfcbc0', 2); });
  for (const n of world.npcs) add(n.x, n.y, () => car(cam, { x: n.x, y: n.y, heading: n.heading, l: n.l, w: n.w, color: n.color, brake: n.speed < n.vmax * 0.6, blinker: n.blink, t }));
  for (const p of world.peds) { if (p.state === 'hidden' || (p.state === 'done' && p.timer > 6)) continue; add(p.x, p.y, () => ped(cam, p, t)); }
  for (const w of world.decorPeds) add(w.x, w.y, () => ped(cam, { ...w, color: '#6b7a8f' }, t));
  for (const s of world.signs) {
    if (s.alpha === 0) continue;
    add(s.x, s.y, () => {
      const base = cam.p(s.x, s.y, 0), face = cam.p(s.x, s.y, 2.5); if (!base || !face) return;
      cam.ctx.strokeStyle = '#555'; cam.ctx.lineWidth = Math.max(1, 0.08 * cam.F / base.a);
      cam.ctx.beginPath(); cam.ctx.moveTo(base.x, base.y); cam.ctx.lineTo(face.x, face.y); cam.ctx.stroke();
      cam.ctx.globalAlpha = s.alpha == null ? 1 : s.alpha;
      drawSign(cam.ctx, s.id, face.x, face.y - cam.F * s.size * 0.5 / base.a * 0.55, Math.max(4, cam.F * s.size / base.a), s.params);
      cam.ctx.globalAlpha = 1;
    });
  }
  for (const h of world.signalHeads) add(h.x, h.y, () => signalHead(cam, h.x, h.y, world.signalState(h.controller, h.group), t));
  for (const p of world.pedSignals) add(p.x, p.y, () => {
    const q = cam.p(p.x, p.y, 2.2), b = cam.p(p.x, p.y, 0); if (!q || !b) return;
    const st = world.signalState(p.controller, p.group), k = cam.F / b.a;
    cam.ctx.fillStyle = '#20252b'; cam.ctx.fillRect(q.x - 0.25 * k, q.y - 0.3 * k, 0.5 * k, 0.6 * k);
    cam.ctx.fillStyle = st === 'W' || st === 'G' ? '#4be08a' : '#ff5a4d'; cam.ctx.beginPath(); cam.ctx.arc(q.x, q.y, 0.17 * k, 0, 7); cam.ctx.fill();
  });
  for (const c of world.crossings) {
    const fr = c.frame, rd = c.road, blink = Math.floor(t * 2.2) % 2 === 0;
    const posts = [
      { x: fr.x + fr.l.x * (rd.half + 0.8), y: fr.y + fr.l.y * (rd.half + 0.8), side: -1 },
      { x: c.center.x + fr.f.x * (c.along + 0.5) - fr.l.x * (rd.half + 0.8), y: c.center.y + fr.f.y * (c.along + 0.5) - fr.l.y * (rd.half + 0.8), side: 1 },
    ];
    const armLen = rd.half * Math.sin(c.barrier * Math.PI / 2) + 0.4;
    posts.forEach((p, i) => add(p.x, p.y, () => {
      const base = cam.p(p.x, p.y, 0), top = cam.p(p.x, p.y, 2.7); if (!base || !top) return;
      const k = cam.F / base.a, ctx2 = cam.ctx;
      ctx2.strokeStyle = '#333'; ctx2.lineWidth = Math.max(1, 0.12 * k); ctx2.beginPath(); ctx2.moveTo(base.x, base.y); ctx2.lineTo(top.x, top.y); ctx2.stroke();
      ctx2.fillStyle = '#e9e9e9'; ctx2.fillRect(top.x - 0.8 * k, top.y - 0.5 * k, 1.6 * k, 1.0 * k);
      ctx2.strokeStyle = '#d4141c'; ctx2.lineWidth = Math.max(1, 0.13 * k); ctx2.beginPath(); ctx2.moveTo(top.x - 0.65 * k, top.y - 0.35 * k); ctx2.lineTo(top.x + 0.65 * k, top.y + 0.35 * k); ctx2.moveTo(top.x + 0.65 * k, top.y - 0.35 * k); ctx2.lineTo(top.x - 0.65 * k, top.y + 0.35 * k); ctx2.stroke();
      for (const [kk, lx] of [[0, -0.4], [1, 0.4]]) { const lit = c.alarm && (blink ? kk === 0 : kk === 1); ctx2.fillStyle = lit ? '#ff2a1d' : '#5a1a16'; ctx2.beginPath(); ctx2.arc(top.x + lx * k, top.y + 0.8 * k, 0.24 * k, 0, 7); ctx2.fill(); }
      // barrier arm (striped), tip lifts when the gate is open
      const px = p.x, py = p.y, dx = -p.side * fr.l.x * 0 + (i === 0 ? -fr.l.x : fr.l.x), dy = i === 0 ? -fr.l.y : fr.l.y;
      const segs = 6;
      for (let sgi = 0; sgi < segs; sgi++) {
        const u0 = sgi / segs * armLen, u1 = (sgi + 1) / segs * armLen, up = (u) => 1.0 + 2.5 * Math.cos(c.barrier * Math.PI / 2) * (u / Math.max(armLen, 0.4));
        cam.poly([[px + dx * u0, py + dy * u0, up(u0)], [px + dx * u1, py + dy * u1, up(u1)], [px + dx * u1, py + dy * u1, up(u1) + 0.22], [px + dx * u0, py + dy * u0, up(u0) + 0.22]], sgi % 2 ? '#222' : '#f1c40f');
      }
    }));
  }
  for (const tr of world.trains) {
    if (!tr.active) continue;
    const b = world.trainBox(tr), n = tr.cars, cl = tr.length / n, f = { x: Math.cos(b.heading), y: Math.sin(b.heading) };
    for (let i = 0; i < n; i++) {
      const off = -tr.length / 2 + (i + 0.5) * cl, x = b.cx + f.x * off, y = b.cy + f.y * off;
      add(x, y, () => { box(cam, x, y, b.heading, cl - 0.3, 3.1, 0.5, 3.9, '#d9dde3'); box(cam, x, y, b.heading, cl - 0.28, 3.12, 1.6, 2.5, '#2f6fb0', { edge: 'rgba(0,0,0,.1)' }); });
    }
  }
  items.sort((a, b) => b.d - a.d);
  for (const it of items) it.fn();

  // ---- hazard labels pinned over the things they describe
  const hz = game && game.objective ? game.objective.hazards : [];
  ctx.font = `700 ${Math.round(Math.max(11, Math.min(15, W / 70)))}px ${FONT_JA}, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const h of hz.slice(0, 3)) {
    const q = cam.p(h.x, h.y, h.h + 0.6); if (!q || q.x < -50 || q.x > W + 50) continue;
    const txt = `${h.icon} ${h.label}`, tw = ctx.measureText(txt).width + 14, y = Math.max(26, Math.min(q.y, H * 0.7));
    ctx.fillStyle = h.sev === 'stop' ? 'rgba(180,20,30,.92)' : h.sev === 'ok' ? 'rgba(20,120,70,.92)' : 'rgba(30,38,52,.92)';
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(q.x - tw / 2, y - 12, tw, 24, 8) : ctx.rect(q.x - tw / 2, y - 12, tw, 24); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(txt, q.x, y);
  }

  // ---- dashboard: white bonnet, A-pillar hints, steering wheel (right-hand drive)
  const dash = ctx.createLinearGradient(0, H * 0.86, 0, H); dash.addColorStop(0, '#2a2f37'); dash.addColorStop(1, '#14171c');
  ctx.fillStyle = dash; ctx.beginPath(); ctx.moveTo(0, H); ctx.lineTo(0, H * 0.93); ctx.quadraticCurveTo(W / 2, H * 0.84, W, H * 0.93); ctx.lineTo(W, H); ctx.fill();
  ctx.fillStyle = '#eceef1'; ctx.beginPath(); ctx.moveTo(W * 0.2, H * 0.9); ctx.quadraticCurveTo(W * 0.5, H * 0.855, W * 0.8, H * 0.9); ctx.lineTo(W * 0.86, H * 0.935); ctx.quadraticCurveTo(W * 0.5, H * 0.885, W * 0.14, H * 0.935); ctx.fill();
  const wx = W * 0.66, wy = H * 1.06, wr = Math.min(W, H) * 0.34, ang = (carState.steerAngle || 0) * 1.6;
  ctx.save(); ctx.translate(wx, wy); ctx.rotate(ang);
  ctx.strokeStyle = '#0d0f12'; ctx.lineWidth = wr * 0.13; ctx.beginPath(); ctx.arc(0, 0, wr, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke();
  ctx.lineWidth = wr * 0.08; ctx.beginPath(); ctx.moveTo(-wr * 0.2, -wr * 0.96); ctx.lineTo(wr * 0.2, -wr * 0.96); ctx.stroke();
  ctx.restore();
}
