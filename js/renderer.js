// renderer.js — all canvas drawing. Top-down, north-up, so text and signs always read upright
// and lane markings, stop lines, signals and pedestrians are never hidden by perspective.

import { drawSign, FONT_JA } from './signs.js';
import { CAR } from './physics.js';
import { fwd, leftOf, clamp, wrapAngle } from './util.js';
import { renderDriver } from './renderer-pov.js';

const C = {
  ground: '#7e8672', kerb: '#8f8b82', sidewalk: '#cfcbc0', asphalt: '#43474e', asphaltNarrow: '#4a4e55',
  edge: 'rgba(255,255,255,0.7)', yellow: '#f2b705', white: '#f4f4f0', ballast: '#8b8478',
};

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cam = { x: 0, y: 0, scale: 14, shake: 0 };
    this.viewMode = 'top';   // 'top' (default, tutorial) | 'driver' (windshield perspective)
    this.dpr = 1;
    this.w = 0; this.h = 0;
    this.markers = [];       // violation rings {x,y,t,color}
    this.time = 0;
    this.zoom = 1;
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 150));
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.dpr = dpr; this.w = w; this.h = h;
  }

  /** Fit ~38 m across the shorter screen edge so signs stay legible on phones. */
  baseScale() { return clamp(Math.min(this.w, this.h) / 34, 8, 26) * this.zoom; }

  addMarker(x, y, color = '#ff3b30') { this.markers.push({ x, y, t: 0, color }); }

  render(world, car, game) {
    const ctx = this.ctx;
    this.time += 1 / 60;
    if (this.viewMode === 'driver' && game && game.mode !== 'menu' && game.mode !== 'loading') {
      this._markersDecay();
      renderDriver(this, world, car, game);
      return;
    }
    this._povH = null;
    const cam = this.cam;
    // look a little ahead of the car so the road in front is visible
    const f = fwd(car.heading);
    const look = clamp(car.speed * 0.5, -2, 8);
    const tx = car.x + f.x * look, ty = car.y + f.y * look;
    cam.x += (tx - cam.x) * 0.18; cam.y += (ty - cam.y) * 0.18;
    const targetScale = this.baseScale() * (1 - clamp(Math.abs(car.speed) / 22, 0, 1) * 0.16);
    cam.scale += (targetScale - cam.scale) * 0.06;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = C.ground; ctx.fillRect(0, 0, this.w, this.h);
    ctx.save();
    ctx.translate(this.w / 2, this.h / 2);
    ctx.scale(cam.scale, cam.scale);
    ctx.translate(-cam.x, -cam.y);
    const halfW = this.w / 2 / cam.scale + 6, halfH = this.h / 2 / cam.scale + 6;
    const view = { x1: cam.x - halfW, y1: cam.y - halfH, x2: cam.x + halfW, y2: cam.y + halfH };
    this.view = view;

    this._roads(world, view);
    this._lines(world, view);
    this._paint(world, view);
    this._rails(world, view);
    this._route(world, game, view);
    this._buildings(world, view);
    this._vehicles(world, car, game, view);
    this._peds(world, view);
    this._crossingGear(world, view);
    this._trains(world, view);
    this._upright(world, view);
    this._markers(game);
    this._hazardLabels(game);
    ctx.restore();
    this._compass(world, car, game);
  }

  // ------------------------------------------------------------------ layers

  _roads(world, v) {
    const ctx = this.ctx;
    ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
    for (const r of world.roads) {
      ctx.strokeStyle = C.kerb; ctx.lineWidth = r.width + r.sidewalk * 2 + 0.35;
      line(ctx, r.p1, r.p2);
    }
    for (const r of world.roads) {
      ctx.strokeStyle = C.sidewalk; ctx.lineWidth = r.width + r.sidewalk * 2;
      line(ctx, r.p1, r.p2);
    }
    for (const r of world.roads) {
      ctx.strokeStyle = r.width < 5.4 ? C.asphaltNarrow : C.asphalt; ctx.lineWidth = r.width;
      line(ctx, r.p1, r.p2);
    }
    for (const g of world.rings || []) this._ring(g);
    // sidewalk paving seams (cheap texture)
    ctx.strokeStyle = 'rgba(0,0,0,0.06)'; ctx.lineWidth = 0.06;
    for (const r of world.roads) {
      for (const side of [1, -1]) {
        const lat = side * (r.half + r.sidewalk * 0.5);
        const a = { x: r.p1.x + r.l.x * lat, y: r.p1.y + r.l.y * lat }, b = { x: r.p2.x + r.l.x * lat, y: r.p2.y + r.l.y * lat };
        line(ctx, a, b);
      }
    }
  }

  /** Roundabout: asphalt ring, raised grassy island, painted clockwise arrows. */
  _ring(g) {
    const ctx = this.ctx;
    const disc = (r, col) => { ctx.beginPath(); ctx.arc(g.x, g.y, r, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill(); };
    disc(g.outer + 0.35, C.kerb); disc(g.outer, C.asphalt);
    disc(g.inner + 0.5, C.sidewalk); disc(g.inner, '#6f8a58');
    ctx.fillStyle = '#5d7a4a'; for (let k = 0; k < 7; k++) { const a = k * 0.9; ctx.beginPath(); ctx.arc(g.x + Math.cos(a) * g.inner * 0.5, g.y + Math.sin(a) * g.inner * 0.5, 1.1, 0, 7); ctx.fill(); }
    // lane-edge dashes + clockwise chevrons (increasing angle = clockwise on screen, y is south)
    const mid = (g.inner + g.outer) / 2;
    ctx.strokeStyle = 'rgba(244,244,240,.55)'; ctx.lineWidth = 0.12; ctx.setLineDash([1.2, 1.6]);
    ctx.beginPath(); ctx.arc(g.x, g.y, g.outer - 0.5, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(244,244,240,.8)';
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4 + 0.39, x = g.x + Math.cos(a) * mid, y = g.y + Math.sin(a) * mid, h = a + Math.PI / 2;
      ctx.save(); ctx.translate(x, y); ctx.rotate(h);
      ctx.beginPath(); ctx.moveTo(1.1, 0); ctx.lineTo(-0.5, 0.7); ctx.lineTo(-0.2, 0); ctx.lineTo(-0.5, -0.7); ctx.closePath(); ctx.fill(); ctx.restore();
    }
  }

  _lines(world, v) {
    const ctx = this.ctx;
    ctx.lineCap = 'butt';
    for (const e of world.edgeRuns) {
      const r = e.road;
      ctx.strokeStyle = C.edge; ctx.lineWidth = 0.14;
      for (const [s0, s1] of e.runs) {
        const a = { x: r.p1.x + r.d.x * s0 + r.l.x * e.lat, y: r.p1.y + r.d.y * s0 + r.l.y * e.lat };
        const b = { x: r.p1.x + r.d.x * s1 + r.l.x * e.lat, y: r.p1.y + r.d.y * s1 + r.l.y * e.lat };
        if (!segInView(a, b, v)) continue;
        line(ctx, a, b);
      }
    }
    for (const c of world.centerRuns) {
      const r = c.road;
      ctx.strokeStyle = c.style === 'yellow' ? C.yellow : C.white;
      ctx.lineWidth = c.style === 'yellow' ? 0.17 : 0.15;
      ctx.setLineDash(c.style === 'white' ? [3, 4.5] : []);
      for (const [s0, s1] of c.runs) {
        const a = { x: r.p1.x + r.d.x * s0, y: r.p1.y + r.d.y * s0 }, b = { x: r.p1.x + r.d.x * s1, y: r.p1.y + r.d.y * s1 };
        if (!segInView(a, b, v)) continue;
        line(ctx, a, b);
      }
      ctx.setLineDash([]);
    }
  }

  _paint(world, v) {
    const ctx = this.ctx;
    for (const p of world.paint) {
      switch (p.type) {
        case 'stopLine':
          if (!ptInView(p.a, v, 4)) break;
          ctx.strokeStyle = C.white; ctx.lineWidth = p.w; ctx.lineCap = 'butt'; line(ctx, p.a, p.b); break;
        case 'crosswalk': {
          if (!ptInView({ x: p.cx, y: p.cy }, v, 12)) break;
          ctx.save(); ctx.translate(p.cx, p.cy); ctx.rotate(p.heading);
          // stripes run parallel to traffic, repeated across the road width
          ctx.fillStyle = C.white;
          const n = Math.floor(p.width / 0.9);
          const start = -p.width / 2 + (p.width - n * 0.9) / 2 + 0.22;
          for (let i = 0; i < n; i++) ctx.fillRect(-p.depth / 2, start + i * 0.9, p.depth, 0.45);
          ctx.restore(); break;
        }
        case 'text': {
          if (!ptInView(p, v, 8)) break;
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.heading + Math.PI / 2);
          ctx.fillStyle = 'rgba(244,244,240,0.88)'; ctx.font = `900 ${p.size * 0.55}px ${FONT_JA}`;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.scale(1, 1.9);                  // road lettering is stretched along the driving direction
          ctx.fillText(p.text, 0, 0);
          ctx.restore(); break;
        }
        case 'arrow': {
          if (!ptInView(p, v, 6)) break;
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.heading);
          ctx.fillStyle = 'rgba(244,244,240,0.9)'; const s = p.size;
          ctx.beginPath(); ctx.moveTo(s * 0.7, 0); ctx.lineTo(s * 0.2, s * 0.45); ctx.lineTo(s * 0.2, s * 0.17); ctx.lineTo(-s * 0.7, s * 0.17);
          ctx.lineTo(-s * 0.7, -s * 0.17); ctx.lineTo(s * 0.2, -s * 0.17); ctx.lineTo(s * 0.2, -s * 0.45); ctx.closePath(); ctx.fill();
          ctx.restore(); break;
        }
        case 'triangle': {
          // 前方優先道路: white inverted triangle painted on the NON-priority road
          if (!ptInView(p, v, 6)) break;
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.heading);
          ctx.strokeStyle = 'rgba(244,244,240,0.9)'; ctx.lineWidth = 0.2; const z = p.size;
          ctx.beginPath(); ctx.moveTo(z * 0.9, 0); ctx.lineTo(-z * 0.9, -z); ctx.lineTo(-z * 0.9, z); ctx.closePath(); ctx.stroke();
          ctx.restore(); break;
        }
        case 'diamond': {
          if (!ptInView(p, v, 6)) break;
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.heading);
          ctx.strokeStyle = 'rgba(244,244,240,0.85)'; ctx.lineWidth = 0.14;
          ctx.beginPath(); ctx.moveTo(1.1, 0); ctx.lineTo(0, 0.5); ctx.lineTo(-1.1, 0); ctx.lineTo(0, -0.5); ctx.closePath(); ctx.stroke();
          ctx.restore(); break;
        }
        default: break;
      }
    }
  }

  _rails(world, v) {
    const ctx = this.ctx;
    for (const rl of world.rails) {
      ctx.strokeStyle = C.ballast; ctx.lineWidth = rl.width; ctx.lineCap = 'butt'; line(ctx, rl.p1, rl.p2);
      // sleepers
      ctx.strokeStyle = '#5b4a3a'; ctx.lineWidth = 0.28;
      const n = Math.floor(rl.len / 0.9);
      for (let i = 0; i < n; i++) {
        const s = i * 0.9 + 0.3;
        const px = rl.p1.x + rl.d.x * s, py = rl.p1.y + rl.d.y * s;
        if (!ptInView({ x: px, y: py }, v, 6)) continue;
        const hw = rl.width / 2 - 0.4;
        line(ctx, { x: px - rl.l.x * hw, y: py - rl.l.y * hw }, { x: px + rl.l.x * hw, y: py + rl.l.y * hw });
      }
      ctx.strokeStyle = '#c4c9cf'; ctx.lineWidth = 0.14;
      for (let k = 0; k < rl.tracks; k++) {
        const o = (k - (rl.tracks - 1) / 2) * rl.spacing;
        for (const g of [-0.72, 0.72]) {
          const a = { x: rl.p1.x + rl.l.x * (o + g), y: rl.p1.y + rl.l.y * (o + g) }, b = { x: rl.p2.x + rl.l.x * (o + g), y: rl.p2.y + rl.l.y * (o + g) };
          line(ctx, a, b);
        }
      }
    }
    // road surface across the tracks
    for (const c of world.crossings) {
      ctx.save(); ctx.translate(c.center.x, c.center.y); ctx.rotate(c.frame.heading);
      ctx.fillStyle = '#58524a'; ctx.fillRect(-c.along, -c.road.half, c.along * 2, c.road.width);
      ctx.fillStyle = '#6a645b'; ctx.fillRect(-c.along, -c.road.half, c.along * 2, 0.2); ctx.fillRect(-c.along, c.road.half - 0.2, c.along * 2, 0.2);
      ctx.restore();
    }
  }

  _route(world, game, v) {
    const ctx = this.ctx;
    if (!game || !game.nextWaypoint) return;
    const wp = game.nextWaypoint();
    if (!wp) return;
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 4);
    ctx.save();
    ctx.strokeStyle = `rgba(30,200,255,${0.45 + pulse * 0.35})`; ctx.lineWidth = 0.35; ctx.setLineDash([1, 0.8]);
    ctx.beginPath(); ctx.arc(wp.x, wp.y, wp.r, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = `rgba(30,200,255,${0.10 + pulse * 0.08})`; ctx.beginPath(); ctx.arc(wp.x, wp.y, wp.r, 0, 7); ctx.fill();
    ctx.restore();
  }

  _buildings(world, v) {
    const ctx = this.ctx;
    for (const b of world.buildings) {
      if (b.kind === 'parked' || b.kind === 'bike' || b.kind === 'truck') continue;
      if (b.kind === 'wall') {
        if (!ptInView(b, v, 20)) continue;
        ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.heading);
        ctx.fillStyle = '#d98a1c'; ctx.fillRect(-b.l / 2, -b.w / 2, b.l, b.w);
        ctx.fillStyle = '#222'; for (let i = -b.w / 2; i < b.w / 2; i += 1.2) ctx.fillRect(-b.l / 2, i, b.l, 0.55);
        ctx.restore(); continue;
      }
      if (b.x2 < v.x1 || b.x1 > v.x2 || b.y2 < v.y1 || b.y1 > v.y2) continue;
      ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.fillRect(b.x1 + 0.9, b.y1 + 1.1, b.x2 - b.x1, b.y2 - b.y1);
      ctx.fillStyle = b.color; ctx.fillRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
      ctx.strokeStyle = 'rgba(0,0,0,0.22)'; ctx.lineWidth = 0.16; ctx.strokeRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
      ctx.fillStyle = 'rgba(255,255,255,0.15)'; ctx.fillRect(b.x1 + 0.5, b.y1 + 0.5, (b.x2 - b.x1) * 0.45, (b.y2 - b.y1) * 0.4);
      if (b.ac) { ctx.fillStyle = 'rgba(60,64,70,0.55)'; ctx.fillRect(b.x2 - 2.6, b.y2 - 2.2, 1.8, 1.4); }
    }
  }

  _vehicles(world, car, game, v) {
    const ctx = this.ctx;
    for (const b of world.buildings) {
      if (b.kind !== 'parked' && b.kind !== 'bike' && b.kind !== 'truck') continue;
      if (!ptInView(b, v, 10)) continue;
      drawCar(ctx, b.x, b.y, b.heading, { color: b.color, l: b.l, w: b.w, kind: b.kind, parked: true });
    }
    for (const n of world.npcs) {
      if (!ptInView(n, v, 10)) continue;
      const braking = n.speed < n.vmax * 0.6;
      drawCar(ctx, n.x, n.y, n.heading, { color: n.color, l: n.l, w: n.w, brake: braking, blinker: n.blink, t: this.time });
    }
    // player
    drawCar(ctx, car.x, car.y, car.heading, { color: '#f5f6f8', l: CAR.length, w: CAR.width, brake: car.brake > 0.1 && car.speed > -0.1, reverse: car.speed < -0.1,
      blinker: car.blinker, t: this.time, player: true, wrecked: car.wrecked });
  }

  _peds(world, v) {
    const ctx = this.ctx;
    for (const p of world.peds) {
      if (p.state === 'hidden' || (p.state === 'done' && p.timer > 6)) continue;
      if (!ptInView(p, v, 4)) continue;
      drawPed(ctx, p.x, p.y, Math.atan2(p.ey - p.sy, p.ex - p.sx), p, this.time);
    }
    for (const w of world.decorPeds) {
      if (!ptInView(w, v, 4)) continue;
      drawPed(ctx, w.x, w.y, w.heading || 0, { r: 0.33, phase: w.phase, kind: w.kind, state: 'crossing', color: '#6b7a8f' }, this.time);
    }
  }

  _crossingGear(world, v) {
    const ctx = this.ctx;
    for (const c of world.crossings) {
      const fr = c.frame, r = c.road;
      const blink = Math.floor(this.time * 2.2) % 2 === 0;
      const posts = [
        { x: fr.x + fr.l.x * (r.half + 0.8), y: fr.y + fr.l.y * (r.half + 0.8) },
        { x: c.center.x + fr.f.x * (c.along + 0.5) - fr.l.x * (r.half + 0.8), y: c.center.y + fr.f.y * (c.along + 0.5) - fr.l.y * (r.half + 0.8) },
      ];
      // barrier arms
      const angle = c.barrier;
      const armLen = (r.half) * Math.sin(angle * Math.PI / 2) + 0.4;
      const arms = [
        { px: fr.x + fr.l.x * r.half, py: fr.y + fr.l.y * r.half, dx: -fr.l.x, dy: -fr.l.y, hd: fr.heading },
        { px: c.center.x + fr.f.x * (c.along + 0.5) - fr.l.x * r.half, py: c.center.y + fr.f.y * (c.along + 0.5) - fr.l.y * r.half, dx: fr.l.x, dy: fr.l.y, hd: fr.heading },
      ];
      for (const a of arms) {
        ctx.save(); ctx.translate(a.px, a.py); ctx.rotate(Math.atan2(a.dy, a.dx));
        const n = Math.max(2, Math.round(armLen / 0.6));
        for (let i = 0; i < n; i++) { ctx.fillStyle = i % 2 ? '#222' : '#f1c40f'; ctx.fillRect(i * (armLen / n), -0.13, armLen / n + 0.01, 0.26); }
        ctx.restore();
      }
      // alarm lamps + crossbuck, drawn upright
      posts.forEach((p, i) => {
        ctx.fillStyle = '#333'; ctx.beginPath(); ctx.arc(p.x, p.y, 0.3, 0, 7); ctx.fill();
        ctx.save(); ctx.translate(p.x, p.y - 1.2);
        ctx.fillStyle = '#e9e9e9'; ctx.fillRect(-0.9, -0.55, 1.8, 1.1);
        ctx.strokeStyle = '#d4141c'; ctx.lineWidth = 0.16; ctx.beginPath(); ctx.moveTo(-0.75, -0.4); ctx.lineTo(0.75, 0.4); ctx.moveTo(0.75, -0.4); ctx.lineTo(-0.75, 0.4); ctx.stroke();
        for (const [k, lx] of [[0, -0.45], [1, 0.45]]) {
          const lit = c.alarm && (blink ? k === 0 : k === 1) ;
          ctx.fillStyle = lit ? '#ff2a1d' : '#5a1a16'; ctx.beginPath(); ctx.arc(lx, 0.95, 0.28, 0, 7); ctx.fill();
          if (lit) { ctx.fillStyle = 'rgba(255,40,30,0.25)'; ctx.beginPath(); ctx.arc(lx, 0.95, 0.9, 0, 7); ctx.fill(); }
        }
        ctx.restore();
      });
    }
  }

  _trains(world, v) {
    const ctx = this.ctx;
    for (const t of world.trains) {
      if (!t.active) continue;
      const b = world.trainBox(t);
      if (!ptInView({ x: b.cx, y: b.cy }, v, t.length)) continue;
      ctx.save(); ctx.translate(b.cx, b.cy); ctx.rotate(b.heading);
      const n = t.cars, cl = t.length / n;
      for (let i = 0; i < n; i++) {
        const x0 = -t.length / 2 + i * cl + 0.15;
        ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(x0 + 0.4, -1.4, cl - 0.3, 3);
        ctx.fillStyle = '#d9dde3'; roundRect(ctx, x0, -1.55, cl - 0.3, 3.1, 0.5); ctx.fill();
        ctx.fillStyle = '#1f9d55'; ctx.fillRect(x0 + 0.3, -1.55, cl - 0.9, 0.35); ctx.fillRect(x0 + 0.3, 1.2, cl - 0.9, 0.35);
        ctx.fillStyle = '#8fb7e8'; for (let k = 0; k < 4; k++) ctx.fillRect(x0 + 0.8 + k * ((cl - 2) / 4), -1.0, (cl - 2) / 4 - 0.4, 0.8);
        ctx.fillStyle = '#b8bdc6'; ctx.fillRect(x0 + 1.0, -0.2, cl - 2.2, 0.4);
      }
      ctx.restore();
    }
  }

  /** Signs and signal heads are drawn upright (screen-aligned) so text always reads correctly. */
  _upright(world, v) {
    const ctx = this.ctx;
    for (const s of world.signs) {
      if (!ptInView(s, v, 6)) continue;
      if (s.alpha === 0) continue;
      ctx.globalAlpha = s.alpha == null ? 1 : s.alpha;
      ctx.fillStyle = '#2b2b2b'; ctx.beginPath(); ctx.arc(s.x, s.y, 0.16, 0, 7); ctx.fill();
      ctx.strokeStyle = '#555'; ctx.lineWidth = 0.1; line(ctx, { x: s.x, y: s.y }, { x: s.x, y: s.y - s.size * 0.5 });
      drawSign(ctx, s.id, s.x, s.y - s.size * 0.62, s.size, s.params);
      ctx.globalAlpha = 1;
    }
    for (const h of world.signalHeads) {
      if (!ptInView(h, v, 6)) continue;
      const st = world.signalState(h.controller, h.group);
      drawSignalHead(ctx, h.x, h.y, st, this.time);
    }
    for (const p of world.pedSignals) {
      if (!ptInView(p, v, 6)) continue;
      const st = world.signalState(p.controller, p.group);
      drawPedSignal(ctx, p.x, p.y, st, this.time);
    }
  }

  _markersDecay() { for (const m of this.markers) m.t += 1 / 60; this.markers = this.markers.filter((m) => m.t < 2.2); }

  /** Pin a plain-language label on each nearby hazard so nothing on the map is an unlabeled sprite. */
  _hazardLabels(game) {
    const hz = game && game.objective ? game.objective.hazards : null;
    if (!hz || !hz.length) return;
    const ctx = this.ctx, k = 1 / this.cam.scale, px = 12 * k;
    ctx.font = `700 ${px}px ${FONT_JA}, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const h of hz.slice(0, 3)) {
      const txt = `${h.icon} ${h.label}`, tw = ctx.measureText(txt).width + 10 * k, th = 20 * k, y = h.y + 2.2 + th / 2;
      ctx.fillStyle = h.sev === 'stop' ? 'rgba(180,20,30,.92)' : h.sev === 'ok' ? 'rgba(20,120,70,.92)' : 'rgba(30,38,52,.92)';
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(h.x - tw / 2, y - th / 2, tw, th, 6 * k); else ctx.rect(h.x - tw / 2, y - th / 2, tw, th); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillText(txt, h.x, y);
    }
  }

  _markers(game) {
    const ctx = this.ctx;
    for (const m of this.markers) {
      m.t += 1 / 60;
      const k = m.t / 2.2;
      ctx.strokeStyle = m.color; ctx.globalAlpha = Math.max(0, 1 - k); ctx.lineWidth = 0.3 + (1 - k) * 0.3;
      ctx.beginPath(); ctx.arc(m.x, m.y, 1.5 + k * 5, 0, 7); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    this.markers = this.markers.filter((m) => m.t < 2.2);
  }

  /** Arrow around the car pointing to the next waypoint (screen space). */
  _compass(world, car, game) {
    if (!game || !game.nextWaypoint) return;
    const wp = game.nextWaypoint();
    if (!wp) return;
    const ctx = this.ctx, cam = this.cam;
    const sx = this.w / 2 + (car.x - cam.x) * cam.scale, sy = this.h / 2 + (car.y - cam.y) * cam.scale;
    const dx = wp.x - car.x, dy = wp.y - car.y;
    const d = Math.hypot(dx, dy);
    if (d < wp.r + 6) return;
    const a = Math.atan2(dy, dx);
    const rad = 3.6 * cam.scale;
    ctx.save(); ctx.translate(sx + Math.cos(a) * rad, sy + Math.sin(a) * rad); ctx.rotate(a);
    ctx.fillStyle = 'rgba(30,200,255,0.9)'; ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(12, 0); ctx.lineTo(-6, 8); ctx.lineTo(-2, 0); ctx.lineTo(-6, -8); ctx.closePath(); ctx.stroke(); ctx.fill();
    ctx.restore();
  }
}

// ---------------------------------------------------------------------- sprites

export function drawCar(ctx, x, y, heading, o) {
  const l = o.l || CAR.length, w = o.w || CAR.width;
  ctx.save(); ctx.translate(x, y); ctx.rotate(heading);
  if (o.kind === 'bike') {
    ctx.fillStyle = '#333'; ctx.fillRect(-l / 2, -0.12, l, 0.24);
    ctx.fillStyle = '#c0392b'; ctx.fillRect(-0.2, -0.45, 0.5, 0.9);
    ctx.restore(); return;
  }
  ctx.fillStyle = 'rgba(0,0,0,0.3)'; roundRect(ctx, -l / 2 + 0.25, -w / 2 + 0.3, l, w, 0.45); ctx.fill();
  // wheels
  ctx.fillStyle = '#151515';
  for (const sx of [-l * 0.3, l * 0.3]) for (const sy of [-w / 2 - 0.06, w / 2 - 0.2]) ctx.fillRect(sx - 0.38, sy, 0.76, 0.26);
  // body
  ctx.fillStyle = o.color || '#ddd'; roundRect(ctx, -l / 2, -w / 2, l, w, 0.5); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 0.08; ctx.stroke();
  if (o.kind === 'truck') {
    ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fillRect(-l / 2 + 0.2, -w / 2 + 0.2, l * 0.62, w - 0.4);
    ctx.fillStyle = '#2d3b4a'; ctx.fillRect(l * 0.28, -w / 2 + 0.25, l * 0.16, w - 0.5);
  } else {
    // roof + glass
    ctx.fillStyle = 'rgba(0,0,0,0.18)'; roundRect(ctx, -l * 0.2, -w * 0.38, l * 0.42, w * 0.76, 0.3); ctx.fill();
    ctx.fillStyle = '#2d3b4a'; roundRect(ctx, l * 0.14, -w * 0.4, l * 0.2, w * 0.8, 0.2); ctx.fill();
    ctx.fillStyle = '#35465a'; roundRect(ctx, -l * 0.36, -w * 0.38, l * 0.12, w * 0.76, 0.2); ctx.fill();
  }
  // lights
  const isParked = o.parked;
  ctx.fillStyle = '#fff6c8'; ctx.fillRect(l / 2 - 0.2, -w / 2 + 0.12, 0.18, 0.34); ctx.fillRect(l / 2 - 0.2, w / 2 - 0.46, 0.18, 0.34);
  ctx.fillStyle = o.brake ? '#ff2a1d' : '#7a1511'; ctx.fillRect(-l / 2 + 0.02, -w / 2 + 0.12, 0.2, 0.34); ctx.fillRect(-l / 2 + 0.02, w / 2 - 0.46, 0.2, 0.34);
  if (o.brake) { ctx.fillStyle = 'rgba(255,40,30,0.28)'; ctx.beginPath(); ctx.arc(-l / 2 - 0.2, 0, 1.2, 0, 7); ctx.fill(); }
  if (o.reverse) { ctx.fillStyle = '#fff'; ctx.fillRect(-l / 2 + 0.02, -0.15, 0.2, 0.3); }
  // indicators (amber, flashing) — driver's left is -y... heading-relative left = -y in rotated space (screen y down)
  if (o.blinker && !isParked) {
    const on = Math.floor((o.t || 0) * 2.8) % 2 === 0;
    if (on) {
      const side = o.blinker < 0 ? -1 : 1;     // -1 = left (rotated frame: left is -y)
      ctx.fillStyle = '#ffae1a';
      ctx.fillRect(l / 2 - 0.25, side * (w / 2 - 0.3) - 0.14, 0.3, 0.28);
      ctx.fillRect(-l / 2 - 0.05, side * (w / 2 - 0.3) - 0.14, 0.3, 0.28);
      ctx.fillStyle = 'rgba(255,174,26,0.3)'; ctx.beginPath(); ctx.arc(l / 2, side * (w / 2), 0.9, 0, 7); ctx.arc(-l / 2, side * (w / 2), 0.9, 0, 7); ctx.fill();
    }
  }
  if (o.player) { ctx.strokeStyle = 'rgba(30,200,255,0.9)'; ctx.lineWidth = 0.1; roundRect(ctx, -l / 2 - 0.12, -w / 2 - 0.12, l + 0.24, w + 0.24, 0.6); ctx.stroke(); }
  if (o.wrecked) { ctx.fillStyle = 'rgba(0,0,0,0.5)'; roundRect(ctx, -l / 2, -w / 2, l, w, 0.5); ctx.fill(); }
  ctx.restore();
}

function drawPed(ctx, x, y, heading, p, t) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(heading);
  const r = p.r || 0.34, child = p.kind === 'child';
  const stepAmp = p.state === 'crossing' ? Math.sin(p.phase || 0) * 0.14 : 0;
  ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.beginPath(); ctx.ellipse(0.12, 0.14, r * 1.1, r * 1.3, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#2a2a2a'; ctx.fillRect(-r * 0.4 + stepAmp, -r * 0.95, r * 0.8, r * 0.4); ctx.fillRect(-r * 0.4 - stepAmp, r * 0.55, r * 0.8, r * 0.4);
  ctx.fillStyle = p.color || (child ? '#ffd23c' : ['#4a6fa5', '#a55a4a', '#5a8f6a', '#7d6aa5', '#444'][Math.floor(((p.phase || 0) * 7) % 5 + 5) % 5]);
  ctx.beginPath(); ctx.ellipse(0, 0, r * 0.62, r * 1.05, 0, 0, 7); ctx.fill();
  if (child) { ctx.fillStyle = '#c0392b'; ctx.fillRect(-r * 0.7, -r * 0.45, r * 0.5, r * 0.9); }
  ctx.fillStyle = child ? '#ffe14d' : '#e8c9a0'; ctx.beginPath(); ctx.arc(r * 0.05, 0, r * 0.5, 0, 7); ctx.fill();
  if (child) { ctx.fillStyle = '#ffd400'; ctx.beginPath(); ctx.arc(r * 0.05, 0, r * 0.52, Math.PI * 0.5, Math.PI * 1.5); ctx.fill(); }
  ctx.restore();
  if (p.state === 'waiting' && p.group !== 'x') {
    // little "!" so the player notices someone is about to cross
    ctx.fillStyle = 'rgba(255,200,0,0.95)'; ctx.beginPath(); ctx.arc(x, y - 1.1, 0.34, 0, 7); ctx.fill();
    ctx.fillStyle = '#111'; ctx.font = `800 0.5px ${FONT_JA}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('!', x, y - 1.08);
  }
  if (p.state === 'down') { ctx.fillStyle = '#c0392b'; ctx.beginPath(); ctx.arc(x, y, 0.5, 0, 7); ctx.fill(); }
}

function drawSignalHead(ctx, x, y, st, t) {
  ctx.save(); ctx.translate(x, y - 1.6);
  ctx.fillStyle = '#2b2b2b'; ctx.fillRect(-0.05, 0.9, 0.1, 1.6);
  ctx.fillStyle = '#1a1a1a'; roundRect(ctx, -1.5, -0.55, 3.0, 1.1, 0.5); ctx.fill();
  ctx.strokeStyle = '#555'; ctx.lineWidth = 0.06; ctx.stroke();
  // Japanese horizontal signal: 青 (left), 黄 (middle), 赤 (right)
  const lamps = [['G', -0.95, '#17d36f', '#0b3d22'], ['Y', 0, '#ffc21a', '#4a3a0a'], ['R', 0.95, '#ff3b30', '#4a1512']];
  for (const [k, lx, on, off] of lamps) {
    const lit = st === k;
    ctx.fillStyle = lit ? on : off; ctx.beginPath(); ctx.arc(lx, 0, 0.38, 0, 7); ctx.fill();
    if (lit) { ctx.fillStyle = on + '55'; ctx.beginPath(); ctx.arc(lx, 0, 0.95, 0, 7); ctx.fill(); }
  }
  ctx.restore();
}

function drawPedSignal(ctx, x, y, st, t) {
  ctx.save(); ctx.translate(x, y - 1.3);
  ctx.fillStyle = '#2b2b2b'; ctx.fillRect(-0.05, 0.6, 0.1, 1.3);
  ctx.fillStyle = '#1a1a1a'; roundRect(ctx, -0.6, -0.6, 1.2, 1.2, 0.2); ctx.fill();
  const flash = st === 'F' && Math.floor(t * 3) % 2 === 0;
  const green = st === 'W' || (st === 'F' && !flash);
  ctx.fillStyle = green ? '#17d36f' : st === 'F' ? '#0b3d22' : '#ff3b30';
  if (green || st === 'R' || st === 'F') {
    ctx.beginPath(); ctx.arc(0, -0.28, 0.12, 0, 7); ctx.fill();
    ctx.fillRect(-0.1, -0.15, 0.2, 0.35);
    if (st === 'R') { ctx.fillRect(-0.18, 0.2, 0.12, 0.28); ctx.fillRect(0.06, 0.2, 0.12, 0.28); }
    else { ctx.save(); ctx.translate(0, 0.2); ctx.rotate(0.35); ctx.fillRect(-0.1, 0, 0.1, 0.3); ctx.rotate(-0.7); ctx.fillRect(0, 0, 0.1, 0.3); ctx.restore(); }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------- tiny helpers

function line(ctx, a, b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}
function ptInView(p, v, m = 0) { return p.x > v.x1 - m && p.x < v.x2 + m && p.y > v.y1 - m && p.y < v.y2 + m; }
function segInView(a, b, v) {
  return !(Math.max(a.x, b.x) < v.x1 || Math.min(a.x, b.x) > v.x2 || Math.max(a.y, b.y) < v.y1 || Math.min(a.y, b.y) > v.y2);
}
