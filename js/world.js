// world.js — turns a route (plain data) into a live, simulated Tokyo-style neighbourhood.
// Builds roads/intersections/markings/buildings, runs signal controllers, NPC traffic,
// pedestrians, trains and level crossings, and does car-vs-world collision.
//
// Position specs used throughout route data:
//   [x, y]                                   absolute metres
//   {road, s, dir, lat}                      distance s along road p1->p2; dir = +1/-1 travel direction;
//                                            lat = "lane" | "center" | "edge" | metres left of travel dir
//   {road, dir, cross:"OTHER", gap, lat}     just before the junction with OTHER by `gap` metres
//                                            (negative gap = beyond the junction); `off` adds raw metres along p1->p2

import { clamp, deg, fwd, leftOf, dot, closestOnSegment, lineIntersect, mulberry32,
         boxCorners, rectToPoly, satPolys, wrapAngle, KMH, pointInBox } from './util.js';
import { CAR, carPoly, collideStatic, collideBox } from './physics.js';

const NPC_COLORS = ['#c0392b', '#2c6fbb', '#e8e8e8', '#f1c40f', '#27ae60', '#7f8c8d', '#8e44ad', '#e67e22'];
const BUILDING_COLORS = ['#b9b2a6', '#a9b4bd', '#c9b79c', '#9fa8a3', '#bfa9a0', '#b4b8c4', '#c7c3b8', '#a8a29a'];

export class World {
  constructor(route) {
    this.route = route;
    this.time = 0;
    this.rng = mulberry32(route.seed || 7);
    this.events = [];               // per-step world events, drained by the rules engine
    this.roads = [];
    this.roadById = {};
    this.intersections = [];
    this.zones = [];
    this.zoneById = {};
    this.solids = [];               // static collision polys {poly,bbox,kind}
    this.buildings = [];
    this.paint = [];                // renderer instructions: stop lines, crosswalks, text, arrows
    this.signs = [];                // drawn upright beside the road
    this.signalHeads = [];
    this.pedSignals = [];
    this.controllers = {};
    this.npcs = [];
    this.flows = [];
    this.onceNpcs = [];
    this.peds = [];
    this.rails = [];
    this.rings = [];                // roundabouts: {x,y,inner,outer}
    this.trains = [];
    this.crossings = [];
    this.decorPeds = [];
    this.waypoints = [];
    this._build();
  }

  // ------------------------------------------------------------------ geometry

  _build() {
    const R = this.route;
    for (const r of R.roads) this._addRoad(r);
    for (const g of R.rings || []) this._addRing(g);
    for (const r of R.rails || []) this._addRail(r);
    for (const i of R.intersections || []) this._addIntersection(i);
    for (const z of R.zones || []) this._addZone(z);
    for (const m of R.marks || []) this.paint.push(this._resolveMark(m));
    for (const s of R.signs || []) this._addSign(s);
    for (const o of R.obstacles || []) this._addObstacle(o);
    for (const c of R.controllers || []) this._addController(c);
    for (const p of R.peds || []) this._addPed(p);
    for (const n of R.npcs || []) this._addNpc(n);
    for (const t of R.trains || []) this._addTrain(t);
    this._decorPeds();
    this._centerLines();
    this._roadEnds();
    this._buildings();
    this.start = this.pos(R.start.pos);
    this.start.heading = R.start.heading != null ? deg(R.start.heading) : (this.start.heading ?? 0);
    this.waypoints = (R.waypoints || []).map((w) => ({ ...this.pos(w.pos), r: w.r || 8, hint: w.hint || '', hintJa: w.hintJa || '' }));
    this.goal = this.waypoints[this.waypoints.length - 1];
    this._bounds();
  }

  /** Roundabout: asphalt annulus (inner..outer) around a raised island; circulation is CLOCKWISE (left-hand traffic). */
  _addRing(g) {
    const ring = { id: g.id, x: g.c[0], y: g.c[1], inner: g.inner || 9, outer: g.outer || 16 };
    this.rings.push(ring);
    const poly = [];
    for (let k = 0; k < 20; k++) { const a = k / 20 * Math.PI * 2; poly.push({ x: ring.x + Math.cos(a) * ring.inner, y: ring.y + Math.sin(a) * ring.inner }); }
    this.solids.push({ poly, bbox: [ring.x - ring.inner, ring.y - ring.inner, ring.x + ring.inner, ring.y + ring.inner], kind: 'island' });
  }

  _addRoad(r) {
    const p1 = { x: r.p1[0], y: r.p1[1] }, p2 = { x: r.p2[0], y: r.p2[1] };
    const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const d = { x: (p2.x - p1.x) / len, y: (p2.y - p1.y) / len };
    const road = {
      id: r.id, name: r.name || '', nameJa: r.nameJa || '', p1, p2, len, d,
      l: { x: d.y, y: -d.x },                     // left of p1->p2
      heading: Math.atan2(d.y, d.x),
      width: r.width || 6, half: (r.width || 6) / 2,
      center: r.center || 'none',                 // 'yellow' | 'white' | 'none'
      oneWay: r.oneWay || 0,                      // +1: only p1->p2, -1: only p2->p1, 0: two-way
      sidewalk: r.sidewalk ?? 1.8,
      limit: r.limit,                             // optional posted default for this road
    };
    this.roads.push(road);
    this.roadById[road.id] = road;
  }

  /** Where do two roads' centre lines cross? Returns {x,y,sA,sB}. */
  cross(aId, bId) {
    const a = this.roadById[aId], b = this.roadById[bId];
    const hit = lineIntersect(a.p1, a.d, b.p1, b.d);
    if (!hit) throw new Error(`roads ${aId} and ${bId} are parallel`);
    const sB = (hit.x - b.p1.x) * b.d.x + (hit.y - b.p1.y) * b.d.y;
    return { x: hit.x, y: hit.y, sA: hit.t, sB };
  }

  /** Resolve a position spec into {x,y,heading,s,road}. */
  pos(spec) {
    if (Array.isArray(spec)) return { x: spec[0], y: spec[1] };
    const r = this.roadById[spec.road];
    if (!r) throw new Error('unknown road in position: ' + JSON.stringify(spec));
    const dir = spec.dir ?? 1;
    let s;
    if (spec.s != null) s = spec.s;
    else if (spec.cross) {
      const o = this.roadById[spec.cross];
      s = this.cross(r.id, o.id).sA - dir * (o.half + (spec.gap ?? 0));
    } else s = 0;
    if (spec.off) s += spec.off;
    let lat = spec.lat ?? 0;
    const twoWay = !r.oneWay;
    if (lat === 'lane') lat = twoWay ? r.width / 4 : 0;
    else if (lat === 'center') lat = 0;
    else if (lat === 'edge') lat = r.half + 1.1;
    else if (lat === 'right-edge') lat = -(r.half + 1.1);
    const o = dir * lat;                                // dir-relative -> along r.l
    return {
      x: r.p1.x + r.d.x * s + r.l.x * o,
      y: r.p1.y + r.d.y * s + r.l.y * o,
      heading: r.heading + (dir < 0 ? Math.PI : 0),
      s, road: r.id, dir,
    };
  }

  _addRail(r) {
    const p1 = { x: r.p1[0], y: r.p1[1] }, p2 = { x: r.p2[0], y: r.p2[1] };
    const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const d = { x: (p2.x - p1.x) / len, y: (p2.y - p1.y) / len };
    const rail = { id: r.id, p1, p2, len, d, l: { x: d.y, y: -d.x }, heading: Math.atan2(d.y, d.x),
      tracks: r.tracks || 2, spacing: 4.2, width: (r.tracks || 2) * 4.2 + 2 };
    this.rails.push(rail);
    this.rails[r.id] = rail;
  }

  _addIntersection(i) {
    let c;
    if (i.cross) c = this.cross(i.cross[0], i.cross[1]); else c = { x: i.pos[0], y: i.pos[1] };
    this.intersections.push({ id: i.id, x: c.x, y: c.y, r: i.r || 9, roads: i.cross || i.roads || [], type: i.type || 'plain' });
  }

  // ------------------------------------------------------------------ zones & paint

  _frame(z) {
    // Frame at the zone's line: centre-line point + travel heading + left vector for dir.
    const r = this.roadById[z.road];
    const dir = z.dir ?? 1;
    const p = this.pos({ road: z.road, dir, s: z.s, cross: z.cross, gap: z.gap ?? 0, off: z.off, lat: 0 });
    const heading = r.heading + (dir < 0 ? Math.PI : 0);
    const f = fwd(heading), l = leftOf(heading);
    return { x: p.x, y: p.y, heading, f, l, road: r, dir, s: p.s };
  }

  _addZone(z) {
    const zone = { ...z, state: {} };
    const r = this.roadById[z.road];
    if (!r) throw new Error('zone ' + z.id + ' has unknown road ' + z.road);
    zone.frame = this._frame(z);
    const fr = zone.frame;
    // convenience geometry: a line across the lane (left half of travel direction)
    const A = { x: fr.x, y: fr.y }, B = { x: fr.x + fr.l.x * r.half, y: fr.y + fr.l.y * r.half };
    zone.line = { a: A, b: B, mid: { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 } };
    zone.center = zone.intersection ? this.intersections.find((i) => i.id === zone.intersection) : null;

    const draw = zone.draw || {};
    switch (z.rule) {
      case 'stop-sign':
        this._paintStopLine(fr, r, draw.stopLine !== false);
        if (draw.text !== false) this._paintText('止まれ', fr, r, 4.8, 1.5);
        if (draw.sign !== false) this._signAt('stop', fr, r, 1.0, 2.6);
        break;
      case 'signal':
      case 'decor-signal':
        this._paintStopLine(fr, r, draw.stopLine !== false);
        this.signalHeads.push({ x: fr.x + fr.l.x * (r.half + 1.1) - fr.f.x * 0.5, y: fr.y + fr.l.y * (r.half + 1.1) - fr.f.y * 0.5,
          controller: z.controller, group: z.group, heading: fr.heading, zone: z.id });
        if (z.sign) this._signAt(z.sign, fr, r, 6, 3.0);
        break;
      case 'crosswalk': {
        const depth = z.depth || 3.6;
        const cf = { ...fr };
        // crosswalk centre sits `depth/2` beyond the (stop-line) frame so the line is just before it
        const cx = fr.x + fr.f.x * (depth / 2 + (z.lineGap ?? 1.0));
        const cy = fr.y + fr.f.y * (depth / 2 + (z.lineGap ?? 1.0));
        zone.box = { cx, cy, heading: fr.heading, hl: depth / 2, hw: r.half };
        zone.walkAxis = { x: fr.l.x, y: fr.l.y };
        this.paint.push({ type: 'crosswalk', cx, cy, heading: fr.heading, depth, width: r.width });
        if (draw.stopLine !== false) this._paintStopLine(fr, r, true);
        if (draw.sign !== false && z.sign !== 'none') {
          this._signAt('crosswalk', { ...fr, x: fr.x - fr.f.x * (z.signDist ?? 14), y: fr.y - fr.f.y * (z.signDist ?? 14) }, r, 1.0, 2.4);
        }
        if (z.pedGroup && z.controller) {
          const sideA = { x: cx + zone.walkAxis.x * (r.half + 1.3), y: cy + zone.walkAxis.y * (r.half + 1.3) };
          const sideB = { x: cx - zone.walkAxis.x * (r.half + 1.3), y: cy - zone.walkAxis.y * (r.half + 1.3) };
          this.pedSignals.push({ ...sideA, controller: z.controller, group: z.pedGroup });
          this.pedSignals.push({ ...sideB, controller: z.controller, group: z.pedGroup });
        }
        if (draw.diamond !== false && !z.pedGroup) {
          // road diamond marking (横断歩道あり) 30 m ahead of an unsignalised crossing
          this.paint.push({ type: 'diamond', x: fr.x - fr.f.x * 26 + fr.l.x * (r.width / 4), y: fr.y - fr.f.y * 26 + fr.l.y * (r.width / 4), heading: fr.heading });
        }
        break;
      }
      case 'level-crossing': {
        const rail = this.rails[z.rail];
        const hit = lineIntersect(r.p1, r.d, rail.p1, rail.d);
        const c = { x: hit.x, y: hit.y };
        const along = rail.width / 2 + 0.9;
        const stopS = hit.t - fr.dir * (along + (z.gap ?? 3.2));
        zone.frame = this._frame({ road: z.road, dir: fr.dir, s: stopS });
        const f2 = zone.frame;
        zone.line = { a: { x: f2.x, y: f2.y }, b: { x: f2.x + f2.l.x * r.half, y: f2.y + f2.l.y * r.half } };
        zone.box = { cx: c.x, cy: c.y, heading: f2.heading, hl: along, hw: r.half };
        zone.railId = z.rail;
        this._paintStopLine(f2, r, true);
        this._paintText('止まれ', f2, r, 5.0, 1.5);
        this._signAt('railway', { ...f2, x: f2.x - f2.f.x * 18, y: f2.y - f2.f.y * 18 }, r, 1.0, 2.6);
        const cr = { id: z.id, zone, rail, center: c, state: 'idle', timer: 0, barrier: 0, alarm: false, along,
          road: r, dir: fr.dir, frame: f2, trigger: z.trigger || null, waitSince: 0 };
        zone.crossing = cr;
        this.crossings.push(cr);
        break;
      }
      case 'no-entry': {
        this._paintStopLine(fr, r, false);
        this._signAt('no-entry', fr, r, 1.0, 2.4);
        break;
      }
      case 'speed-zone': {
        // sign at the start of the zone (for this direction) and an end sign
        const start = this._frame({ road: z.road, dir: fr.dir, s: z.from.s, cross: z.from.cross, gap: z.from.gap ?? 0 });
        const end = this._frame({ road: z.road, dir: fr.dir, s: z.to.s, cross: z.to.cross, gap: z.to.gap ?? 0 });
        zone.start = start; zone.end = end;
        zone.sMin = Math.min(start.s, end.s); zone.sMax = Math.max(start.s, end.s);
        const kind = z.kind || 'limit';
        if (draw.sign !== false) {
          if (kind === 'zone30') this._signAt('zone30', start, r, 1.0, 3.0);
          else this._signAt('speed', start, r, 1.0, 2.6, { limit: z.limit });
          if (kind === 'school') {
            this._signAt('school-ahead', { ...start, x: start.x - start.f.x * 20, y: start.y - start.f.y * 20 }, r, 1.0, 2.6);
            this._signAt('school-route', start, r, 1.0, 2.6, {}, 3.2);
          }
        }
        if (draw.endSign !== false) this._signAt(z.endSign || 'speed-end', end, r, 1.0, 2.6);
        break;
      }
      case 'narrow-yield':
        break;
      default:
        break;
    }
    this.zones.push(zone);
    this.zoneById[zone.id] = zone;
  }

  _paintStopLine(fr, r, yes) {
    if (!yes) return;
    const a = { x: fr.x, y: fr.y }, b = { x: fr.x + fr.l.x * r.half, y: fr.y + fr.l.y * r.half };
    this.paint.push({ type: 'stopLine', a, b, w: 0.5 });
  }
  _paintText(str, fr, r, back, size) {
    const lane = r.oneWay ? 0 : r.width / 4;
    this.paint.push({ type: 'text', text: str, x: fr.x - fr.f.x * back + fr.l.x * lane, y: fr.y - fr.f.y * back + fr.l.y * lane, heading: fr.heading, size: 2.2 * size });
  }
  /** Place a sign beside the road at the left roadside, `back` metres before the frame. */
  _signAt(id, fr, r, _unused, size, params = {}, extraLat = 0) {
    const lat = r.half + 1.0 + extraLat;
    this.signs.push({ id, x: fr.x + fr.l.x * lat, y: fr.y + fr.l.y * lat, size: size || 2.5, params, heading: fr.heading });
  }
  _addSign(s) {
    const fr = this._frame({ road: s.road, dir: s.dir ?? 1, s: s.s, cross: s.cross, gap: s.gap ?? 0, off: s.off });
    const r = fr.road;
    const lat = s.side === 'right' ? -(r.half + 1.0) : (r.half + 1.0) + (s.lat || 0);
    this.signs.push({ id: s.type, x: fr.x + fr.l.x * lat, y: fr.y + fr.l.y * lat, size: s.size || 2.5, params: s.params || {}, heading: fr.heading,
      q: s.q, alpha: s.hidden ? 0 : 1 });
  }
  _resolveMark(m) {
    if (m.t === 'arrow') { const p = this.pos(m); return { type: 'arrow', x: p.x, y: p.y, heading: p.heading, size: m.size || 3 }; }
    if (m.t === 'text') { const p = this.pos(m); return { type: 'text', text: m.text, x: p.x, y: p.y, heading: p.heading, size: m.size || 3 }; }
    if (m.t === 'triangle') { const p = this.pos(m); return { type: 'triangle', x: p.x, y: p.y, heading: p.heading, size: m.size || 1.6 }; }
    if (m.t === 'zebra') { const p = this.pos(m); return { type: 'crosswalk', cx: p.x, cy: p.y, heading: p.heading, depth: m.depth || 3.6, width: this.roadById[m.road].width }; }
    return m;
  }

  _addObstacle(o) {
    const p = this.pos(o.pos);
    const heading = o.heading != null ? deg(o.heading) : (p.heading ?? 0);
    const w = o.w || 1.8, l = o.l || 4.2;
    const poly = boxCorners(p.x, p.y, heading, l / 2, w / 2);
    const bbox = bboxOf(poly);
    this.solids.push({ poly, bbox, kind: o.kind || 'parked', id: o.id });
    this.buildings.push({ kind: o.kind || 'parked', x: p.x, y: p.y, heading, l, w, color: o.color || NPC_COLORS[Math.floor(this.rng() * NPC_COLORS.length)], decorOnly: false });
  }

  // ------------------------------------------------------------------ signals

  _addController(c) {
    const ctl = { id: c.id, phases: c.phases, idx: 0, t: 0, waitFor: c.waitFor || null, frozen: !!c.waitFor, cycleOffset: c.offset || 0 };
    ctl.state = { ...c.phases[0].g };
    this.controllers[c.id] = ctl;
    if (c.offset) this._advanceController(ctl, c.offset);
  }
  _advanceController(ctl, dt) {
    ctl.t += dt;
    while (ctl.t >= ctl.phases[ctl.idx].dur) {
      ctl.t -= ctl.phases[ctl.idx].dur;
      ctl.idx = (ctl.idx + 1) % ctl.phases.length;
    }
    ctl.state = ctl.phases[ctl.idx].g;
  }
  signalState(controller, group) {
    const c = this.controllers[controller];
    return c ? (c.state[group] || 'R') : 'R';
  }
  /** Seconds until the controller moves to its next phase. */
  phaseTimeLeft(controller) {
    const c = this.controllers[controller];
    return c ? c.phases[c.idx].dur - c.t : 0;
  }

  // ------------------------------------------------------------------ pedestrians & NPCs

  _addPed(p) {
    if (p.crosswalk) {
      const zone = this.zoneById[p.crosswalk];
      if (!zone || !zone.box) throw new Error('ped refers to unknown crosswalk ' + p.crosswalk);
      const b = zone.box, ax = zone.walkAxis;
      const half = b.hw + 1.3;
      const sign = p.from === 'right' ? -1 : 1;       // +1 = start on the road's left side (dir-relative)
      const along = (p.along ?? 0);
      const f = fwd(b.heading);
      const sx = b.cx + ax.x * half * sign + f.x * along, sy = b.cy + ax.y * half * sign + f.y * along;
      const ex = b.cx - ax.x * half * sign + f.x * along, ey = b.cy - ax.y * half * sign + f.y * along;
      this.peds.push({
        id: p.id, kind: p.kind || 'adult', x: sx, y: sy, sx, sy, ex, ey, state: 'hidden', speed: p.speed || 1.4,
        crosswalk: p.crosswalk, zone, trigger: p.trigger || { dist: 55 }, delay: p.delay ?? 1.5, timer: 0,
        mode: p.mode || 'cautious', group: p.group || null, controller: zone.controller || null, hurry: !!p.hurry,
        r: p.kind === 'child' ? 0.28 : 0.34, phase: this.rng() * 6, dartOut: !!p.dartOut, color: p.color,
      });
    } else if (p.path) {
      const pts = p.path.map((q) => this.pos(q));
      this.decorPeds.push({ pts, i: 0, x: pts[0].x, y: pts[0].y, speed: p.speed || 1.2, phase: this.rng() * 6, kind: p.kind || 'adult' });
    }
  }
  _decorPeds() { /* declarative decor walkers come from route.peds with `path`; nothing extra */ }

  _addNpc(n) {
    const path = smoothPath(n.path.map((q) => this.pos(q)));
    // stopAt entries may give a map position (`at`) — convert it to a distance along the path
    const stopAt = (n.stopAt || []).map((s) => {
      const out = { ...s };
      if (s.at) { const p = this.pos(s.at); out.s = projectOnPath(path, p); }
      return out;
    });
    const o = { ...n, path: path.pts, cum: path.cum, len: path.len, group: n.group || n.id, stopAt };
    delete o.flow;
    if (n.flow) {
      this.flows.push({ ...o, every: n.flow.every || [6, 10], max: n.flow.max ?? 99, spawned: 0, timer: (n.flow.start ?? 0), active: n.flow.active || null });
    } else {
      this.onceNpcs.push({ ...o, fired: false });
    }
  }
  _spawnNpc(def) {
    const car = {
      id: def.id + '#' + (def.spawned ?? 0), group: def.group, ds: 0, speed: def.speed0 ?? (def.speed || 8) * 0.8, vmax: def.speed || 8,
      x: def.path[0].x, y: def.path[0].y, heading: def.path[0].heading, path: def.path, cum: def.cum, len: def.len,
      color: def.color || NPC_COLORS[Math.floor(this.rng() * NPC_COLORS.length)], stopAt: (def.stopAt || []).map((s) => ({ ...s })),
      blink: def.blink || 0, w: 1.75, l: 4.2, waiting: 0, braked: false, wasBraking: false, kind: def.kind || 'car', hold: def.hold || 0,
      yieldTimer: 0, holdCrossing: def.holdCrossing || null, holdAfter: def.holdAfter ?? 3,
    };
    this.npcs.push(car);
    return car;
  }

  _updateNpcs(dt, player) {
    // flows & timed spawns
    for (const f of this.flows) {
      if (f.active) {
        const c = this.pos(f.active.pos);
        if (Math.hypot(player.x - c.x, player.y - c.y) > f.active.r) continue;
      }
      f.timer -= dt;
      if (f.timer <= 0 && f.spawned < f.max) {
        const start = f.path[0];
        const blocked = this.npcs.some((n) => Math.hypot(n.x - start.x, n.y - start.y) < 14);
        if (!blocked) {
          f.spawned++;
          this._spawnNpc(f);
          f.timer = f.every[0] + this.rng() * (f.every[1] - f.every[0]);
        } else f.timer = 0.8;
      }
    }
    for (const n of this.onceNpcs) {
      if (n.fired) continue;
      const tr = n.trigger || {};
      let go = false;
      if (tr.at != null && this.time >= tr.at) go = true;
      if (tr.playerWithin) {
        const c = this.pos(tr.playerWithin.pos);
        if (Math.hypot(player.x - c.x, player.y - c.y) <= tr.playerWithin.r) go = true;
      }
      if (!n.trigger) go = true;
      if (go) { n.fired = true; this._spawnNpc({ ...n, spawned: 0 }); }
    }

    for (const n of this.npcs) {
      if (n.holdCrossing) {
        // queued car: stays put until the train has gone and the barrier is up, then a few seconds more
        const c = this.crossings.find((x) => x.zone.id === n.holdCrossing);
        const tr = this.trains.find((x) => x.crossing === n.holdCrossing);
        if (c && (c.state !== 'idle' || (tr && !tr.done))) { n.speed = 0; continue; }
        if (c && n.holdAfter > 0) { n.holdAfter -= dt; n.speed = 0; continue; }
      }
      if (n.hold > 0) { n.hold -= dt; n.speed = 0; continue; }
      // target speed from various constraints
      let target = n.vmax;
      const f = { x: Math.cos(n.heading), y: Math.sin(n.heading) };
      const l = { x: f.y, y: -f.x };
      const look = 7 + n.speed * 1.4;
      const consider = (ox, oy, ol = 4.2) => {
        const rx = ox - n.x, ry = oy - n.y;
        const ahead = rx * f.x + ry * f.y, lat = Math.abs(rx * l.x + ry * l.y);
        if (ahead > 0.5 && ahead < look + ol && lat < 1.9) {
          const free = ahead - (ol / 2 + n.l / 2 + 1.6);
          target = Math.min(target, clamp(free * 0.9, 0, n.vmax));
          return true;
        }
        return false;
      };
      if (consider(player.x, player.y)) n.braked = true;
      for (const o of this.npcs) if (o !== n) consider(o.x, o.y);
      for (const p of this.peds) if (p.state === 'crossing' || p.state === 'waiting') consider(p.x, p.y, 0.6);
      // stops: signals / yield-to-player lines
      for (const s of n.stopAt) {
        const rem = s.s - n.ds;
        if (rem < -1.0) continue;
        let hold = false;
        if (s.controller) {
          const st = this.signalState(s.controller, s.group);
          if (st === 'R') hold = true;
          else if (st === 'Y') hold = rem > (n.speed * n.speed) / (2 * 4.5) + 1.0;
        }
        if (s.yieldPlayer) {
          const c = this.pos(s.yieldPlayer.pos);
          const pd = Math.hypot(player.x - c.x, player.y - c.y);
          const near = pd < s.yieldPlayer.r;
          const pf = { x: Math.cos(player.heading), y: Math.sin(player.heading) };
          const toward = ((c.x - player.x) * pf.x + (c.y - player.y) * pf.y) > -3;
          if (near && toward && (s.waited || 0) < 7) { hold = true; if (n.speed < 0.2) s.waited = (s.waited || 0) + dt; }
        }
        if (hold) target = Math.min(target, clamp(Math.sqrt(Math.max(0, 2 * 3.5 * (rem - 0.4))), 0, n.vmax));
      }
      // accelerate / brake toward target
      const dv = target - n.speed;
      n.speed += clamp(dv, -7 * dt, 2.6 * dt);
      if (n.speed < 0.02) n.speed = 0;
      n.ds += n.speed * dt;
      const q = sampleAlong(n, n.ds);
      n.x = q.x; n.y = q.y; n.heading = q.heading;
    }
    this.npcs = this.npcs.filter((n) => n.ds < n.len);
  }

  _updatePeds(dt, player) {
    for (const p of this.peds) {
      const z = p.zone;
      const c = { x: z.box.cx, y: z.box.cy };
      const pd = Math.hypot(player.x - c.x, player.y - c.y);
      if (p.state === 'hidden') {
        if (pd < (p.trigger.dist ?? 55) || (p.trigger.at != null && this.time >= p.trigger.at)) { p.state = 'waiting'; p.timer = 0; }
        continue;
      }
      if (p.state === 'waiting') {
        p.timer += dt;
        let go = p.timer >= p.delay;
        if (go && p.controller) {
          const st = this.signalState(p.controller, z.pedGroup);
          go = st === 'W' || (p.hurry && st === 'F');
        } else if (go && p.mode === 'cautious') {
          const f = { x: Math.cos(player.heading), y: Math.sin(player.heading) };
          const rel = ((c.x - player.x) * f.x + (c.y - player.y) * f.y);
          const passed = rel < -4;
          const stopped = Math.abs(player.speed) < 0.6 && pd < 16;
          go = passed || stopped || pd > 48;
        }
        if (p.dartOut) { go = pd < (p.trigger.run ?? 26) && Math.abs(player.speed) > 0.1 && p.timer > 0.3; }
        if (go) p.state = 'crossing';
      } else if (p.state === 'crossing') {
        const dx = p.ex - p.x, dy = p.ey - p.y, dd = Math.hypot(dx, dy);
        const sp = p.dartOut ? 3.4 : p.speed;
        const step = sp * dt;
        if (dd <= step) { p.x = p.ex; p.y = p.ey; p.state = 'done'; p.timer = 0; }
        else { p.x += (dx / dd) * step; p.y += (dy / dd) * step; }
        p.phase += dt * sp * 4;
      } else if (p.state === 'done') {
        p.timer += dt;
      }
    }
    for (const w of this.decorPeds) {
      const t = w.pts[(w.i + 1) % w.pts.length];
      const dx = t.x - w.x, dy = t.y - w.y, dd = Math.hypot(dx, dy);
      if (dd < 0.2) w.i = (w.i + 1) % w.pts.length;
      else { w.x += (dx / dd) * w.speed * dt; w.y += (dy / dd) * w.speed * dt; w.heading = Math.atan2(dy, dx); w.phase += dt * w.speed * 4; }
    }
  }

  // ------------------------------------------------------------------ trains & crossings

  _addTrain(t) {
    this.trains.push({ id: t.id, rail: this.rails[t.rail], track: t.track ?? 0, dir: t.dir ?? 1, length: t.length || 48, speed: t.speed || 17,
      crossing: t.crossing, leadTime: t.leadTime ?? 11, active: false, head: 0, done: false, cars: Math.round((t.length || 48) / 12) });
  }
  trainPoly(t) {
    // oriented box covering the whole train
    const rail = t.rail;
    const mid = t.head - t.length / 2;
    const tOff = (t.track - (rail.tracks - 1) / 2) * rail.spacing;
    const cx = rail.p1.x + rail.d.x * mid * t.dir + (t.dir < 0 ? 0 : 0) + rail.l.x * tOff;
    const cy = rail.p1.y + rail.d.y * mid * t.dir + rail.l.y * tOff;
    return { cx, cy, heading: rail.heading, hl: t.length / 2, hw: 1.5 };
  }
  _updateCrossings(dt, player) {
    for (const c of this.crossings) {
      const zone = c.zone;
      const train = this.trains.find((t) => t.crossing === zone.id);
      const dp = Math.hypot(player.x - c.center.x, player.y - c.center.y);
      if (train && !train.active && !train.done && c.state === 'idle') {
        const tr = c.trigger || zone.trigger || { dist: 65 };
        let go = false;
        if (tr.dist && dp < tr.dist) go = true;
        if (tr.at != null && this.time >= tr.at) go = true;
        if (tr.afterStop) {
          // wait for the player to be stopped at the line, then ring the alarm a moment later
          const fr = c.frame;
          const rel = (player.x - fr.x) * fr.f.x + (player.y - fr.y) * fr.f.y;
          if (Math.abs(player.speed) < 0.2 && rel > -8 && rel < 2.5) { c.waitSince += dt; if (c.waitSince > tr.afterStop) go = true; }
        }
        if (go) {
          c.state = 'alarm'; c.timer = 0; c.alarm = true;
          train.active = true; train.eta = train.leadTime; // seconds until head reaches the crossing
          const dist = train.speed * train.eta;
          const cs = (c.center.x - train.rail.p1.x) * train.rail.d.x + (c.center.y - train.rail.p1.y) * train.rail.d.y;
          train.startS = train.dir > 0 ? cs - dist : cs + dist;
          train.crossS = cs; train.head = 0;
          train.headS = train.startS;
        }
      }
      if (c.state === 'alarm') { c.timer += dt; c.barrier = clamp((c.timer - 2.0) / 3.0, 0, 1); if (c.barrier >= 1) c.state = 'down'; }
      if (c.state === 'down') c.barrier = 1;
      if (c.state === 'rising') { c.barrier = clamp(c.barrier - dt / 2.5, 0, 1); if (c.barrier <= 0) { c.state = 'idle'; c.alarm = false; } }
    }
    for (const t of this.trains) {
      if (!t.active) continue;
      t.headS += t.dir * t.speed * dt;
      // `head` is the distance of the leading end along its travel from the start
      t.head = Math.abs(t.headS - t.startS) ;
      // tail clearance
      const tail = t.headS - t.dir * t.length;
      const clear = t.dir > 0 ? tail > t.crossS + 6 : tail < t.crossS - 6;
      t.done = clear;
      const c = this.crossings.find((x) => x.zone.id === t.crossing);
      if (clear) { t.active = false; if (c && c.state === 'down') c.state = 'rising'; }
    }
  }
  /** Train box in world space (centre + heading), only when on its way. */
  trainBox(t) {
    const rail = t.rail;
    const midS = t.headS - t.dir * t.length / 2;
    const tOff = (t.track - (rail.tracks - 1) / 2) * rail.spacing;
    return { cx: rail.p1.x + rail.d.x * midS + rail.l.x * tOff, cy: rail.p1.y + rail.d.y * midS + rail.l.y * tOff, heading: rail.heading, hl: t.length / 2, hw: 1.55 };
  }
  barrierPolys(c) {
    // two arms: near side covers the approach lane (left half of travel), far side covers the oncoming lane.
    const fr = c.frame, r = c.road;
    const out = [];
    if (c.barrier < 0.55) return out;
    const nearP = { x: fr.x + fr.f.x * 0.3, y: fr.y + fr.f.y * 0.3 };
    out.push({ poly: boxCorners(nearP.x + fr.l.x * r.half / 2, nearP.y + fr.l.y * r.half / 2, fr.heading + Math.PI / 2, r.half / 2, 0.12), id: 'near' });
    const farP = { x: c.center.x + fr.f.x * (c.along + 0.5), y: c.center.y + fr.f.y * (c.along + 0.5) };
    out.push({ poly: boxCorners(farP.x - fr.l.x * r.half / 2, farP.y - fr.l.y * r.half / 2, fr.heading + Math.PI / 2, r.half / 2, 0.12), id: 'far' });
    return out;
  }

  // ------------------------------------------------------------------ static scenery

  _centerLines() {
    this.centerRuns = [];
    this.edgeRuns = [];
    for (const r of this.roads) {
      const step = 0.5;
      const inside = (x, y, margin) => {
        for (const o of this.roads) {
          if (o === r) continue;
          const c = closestOnSegment(x, y, o.p1.x, o.p1.y, o.p2.x, o.p2.y);
          if (c.d < o.half + margin && c.t > 0.0005 && c.t < 0.9995) return true;
          if (c.d < o.half + margin && (c.t <= 0.0005 || c.t >= 0.9995)) {
            // road o ends here, only blocks if actually overlapping its end cap region
            return c.d < o.half + margin - 0.01 && false;
          }
        }
        return false;
      };
      const runs = (lat, margin) => {
        const out = []; let start = null;
        for (let s = 0; s <= r.len + 1e-6; s += step) {
          const x = r.p1.x + r.d.x * s + r.l.x * lat, y = r.p1.y + r.d.y * s + r.l.y * lat;
          const ins = inside(x, y, margin);
          if (!ins && start === null) start = s;
          if ((ins || s + step > r.len) && start !== null) { out.push([start, ins ? s - step : r.len]); start = null; }
        }
        return out.filter((q) => q[1] - q[0] > 1.5);
      };
      if (r.center !== 'none' && !r.oneWay) this.centerRuns.push({ road: r, runs: runs(0, 0.6), style: r.center });
      if (r.width >= 5.4) {
        for (const side of [1, -1]) this.edgeRuns.push({ road: r, lat: side * (r.half - 0.3), runs: runs(side * (r.half - 0.3), 0.3) });
      }
    }
  }

  _roadEnds() {
    // Seal open road ends with a barrier wall so cars cannot drive off the map.
    for (const r of this.roads) {
      for (const end of [0, 1]) {
        const P = end ? r.p2 : r.p1;
        const dir = end ? 1 : -1;
        const joined = this.roads.some((o) => o !== r && closestOnSegment(P.x, P.y, o.p1.x, o.p1.y, o.p2.x, o.p2.y).d < o.half + 0.5);
        if (joined || this.rings.some((g) => Math.abs(Math.hypot(P.x - g.x, P.y - g.y) - g.outer) < 1.5)) continue;   // arm opens onto a roundabout
        const cx = P.x + r.d.x * dir * 0.6, cy = P.y + r.d.y * dir * 0.6;
        const poly = boxCorners(cx, cy, r.heading, 0.6, r.half + r.sidewalk + 1);
        this.solids.push({ poly, bbox: bboxOf(poly), kind: 'wall' });
        this.buildings.push({ kind: 'wall', x: cx, y: cy, heading: r.heading, l: 1.2, w: (r.half + r.sidewalk + 1) * 2 });
      }
    }
  }

  _bounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of this.roads) for (const p of [r.p1, r.p2]) {
      minX = Math.min(minX, p.x - r.half - 30); maxX = Math.max(maxX, p.x + r.half + 30);
      minY = Math.min(minY, p.y - r.half - 30); maxY = Math.max(maxY, p.y + r.half + 30);
    }
    this.bounds = { minX, minY, maxX, maxY };
  }

  _buildings() {
    // Fill every free city-block cell with a rooftop so streets feel enclosed and cars can't leave the map.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of this.roads) for (const p of [r.p1, r.p2]) {
      minX = Math.min(minX, p.x - 40); maxX = Math.max(maxX, p.x + 40);
      minY = Math.min(minY, p.y - 40); maxY = Math.max(maxY, p.y + 40);
    }
    for (const r of this.rails) for (const p of [r.p1, r.p2]) {
      minX = Math.min(minX, p.x - 20); maxX = Math.max(maxX, p.x + 20); minY = Math.min(minY, p.y - 20); maxY = Math.max(maxY, p.y + 20);
    }
    const cell = 12;
    const rng = mulberry32((this.route.seed || 7) * 31 + 5);
    for (let gx = Math.floor(minX / cell) * cell; gx < maxX; gx += cell) {
      for (let gy = Math.floor(minY / cell) * cell; gy < maxY; gy += cell) {
        const cx = gx + cell / 2, cy = gy + cell / 2;
        const reach = cell * 0.72;
        let blocked = false;
        for (const r of this.roads) {
          const c = closestOnSegment(cx, cy, r.p1.x, r.p1.y, r.p2.x, r.p2.y);
          if (c.d < r.half + r.sidewalk + reach + 0.2) { blocked = true; break; }
        }
        if (!blocked) for (const g of this.rings) { if (Math.hypot(cx - g.x, cy - g.y) < g.outer + 3 + reach) { blocked = true; break; } }
        if (!blocked) for (const rl of this.rails) {
          const c = closestOnSegment(cx, cy, rl.p1.x, rl.p1.y, rl.p2.x, rl.p2.y);
          if (c.d < rl.width / 2 + 2.5 + reach) { blocked = true; break; }
        }
        if (blocked) continue;
        const inset = 0.6 + rng() * 1.2;
        const x1 = gx + inset, y1 = gy + inset, x2 = gx + cell - inset, y2 = gy + cell - inset;
        const poly = rectToPoly(x1, y1, x2, y2);
        this.solids.push({ poly, bbox: [x1, y1, x2, y2], kind: 'building' });
        this.buildings.push({ kind: 'building', x1, y1, x2, y2, color: BUILDING_COLORS[Math.floor(rng() * BUILDING_COLORS.length)], h: 0.4 + rng() * 0.6, ac: rng() > 0.55 });
      }
    }
  }

  // ------------------------------------------------------------------ queries

  /** Which road is the point on / next to? Prefers the road best aligned with `heading`. */
  roadAt(x, y, heading = null) {
    let best = null;
    for (const r of this.roads) {
      const c = closestOnSegment(x, y, r.p1.x, r.p1.y, r.p2.x, r.p2.y);
      const reach = r.half + r.sidewalk;
      if (c.d > reach) continue;
      const lat = (x - c.x) * r.l.x + (y - c.y) * r.l.y;       // left of p1->p2
      let score = c.d;
      if (heading != null) score += Math.abs(Math.sin(wrapAngle(heading - r.heading))) * 0.6 * 0 + 0;
      const cand = { road: r, d: c.d, s: c.t * r.len, lat, onRoad: c.d <= r.half, onSidewalk: c.d > r.half };
      if (heading != null) {
        const al = Math.abs(Math.cos(wrapAngle(heading - r.heading)));
        cand.align = al;
      }
      if (!best) best = cand;
      else if (heading != null && cand.onRoad && best.onRoad) { if (cand.align > best.align) best = cand; }
      else if (cand.onRoad && !best.onRoad) best = cand;
      else if (!cand.onRoad && !best.onRoad && cand.d < best.d) best = cand;
    }
    return best;
  }
  /** True when the point lies on any asphalt. */
  onAsphalt(x, y) {
    for (const g of this.rings) { const d = Math.hypot(x - g.x, y - g.y); if (d >= g.inner && d <= g.outer) return true; }
    for (const r of this.roads) {
      const c = closestOnSegment(x, y, r.p1.x, r.p1.y, r.p2.x, r.p2.y);
      if (c.d <= r.half) return true;
    }
    for (const c of this.crossings) { if (pointInBox({ x, y }, { x: c.center.x, y: c.center.y }, c.frame.heading, c.along, c.road.half)) return true; }
    return false;
  }
  intersectionAt(x, y, extra = 0) {
    for (const i of this.intersections) if (Math.hypot(x - i.x, y - i.y) < i.r + extra) return i;
    return null;
  }

  // ------------------------------------------------------------------ main step

  update(dt, car) {
    this.time += dt;
    for (const id in this.controllers) {
      const c = this.controllers[id];
      if (c.frozen) {
        const z = this.zoneById[c.waitFor.zone];
        const fr = z.frame;
        const rel = (car.x - fr.x) * fr.f.x + (car.y - fr.y) * fr.f.y;       // negative = before the line
        if (-rel < c.waitFor.dist && rel < 0) {
          c.frozen = false;
          if (c.waitFor.jumpTo != null) { c.idx = c.waitFor.jumpTo; c.t = 0; c.state = c.phases[c.idx].g; }
        }
      } else this._advanceController(c, dt);
    }
    this._updateCrossings(dt, car);
    this._updateNpcs(dt, car);
    this._updatePeds(dt, car);
    this._collide(car);
  }

  _collide(car) {
    // buildings / parked cars / walls
    const impact = collideStatic(car, this.solids);
    if (impact > 0.3) this.events.push({ type: 'collision', with: 'solid', speed: impact });
    // NPC cars
    for (const n of this.npcs) {
      if (Math.hypot(n.x - car.x, n.y - car.y) > 6) continue;
      const poly = boxCorners(n.x, n.y, n.heading, n.l / 2, n.w / 2);
      const hit = collideBox(car, poly);
      if (hit > 0.3) { this.events.push({ type: 'collision', with: 'vehicle', npc: n.id, group: n.group, speed: hit }); n.speed = 0; }
    }
    // pedestrians
    for (const p of this.peds) {
      if (p.state !== 'crossing' && p.state !== 'waiting' && p.state !== 'done') continue;
      if (p.down) continue;
      if (Math.hypot(p.x - car.x, p.y - car.y) > 4) continue;
      const mtv = satPolys(carPoly(car), circlePoly(p.x, p.y, p.r));
      if (mtv) { p.down = true; p.state = 'down'; this.events.push({ type: 'ped-hit', ped: p.id, speed: Math.abs(car.speed), kind: p.kind }); }
    }
    // barriers & trains
    for (const c of this.crossings) {
      for (const b of this.barrierPolys(c)) {
        const hit = collideBox(car, b.poly, 0.1);
        if (hit > 0.2) this.events.push({ type: 'collision', with: 'barrier', speed: hit });
      }
    }
    for (const t of this.trains) {
      if (!t.active) continue;
      const b = this.trainBox(t);
      const poly = boxCorners(b.cx, b.cy, b.heading, b.hl, b.hw);
      if (satPolys(carPoly(car), poly)) { this.events.push({ type: 'train-hit' }); car.wrecked = true; }
    }
  }

  drainEvents() { const e = this.events; this.events = []; return e; }
}

// ---------------------------------------------------------------------- helpers

function bboxOf(poly) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of poly) { x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x); y2 = Math.max(y2, p.y); }
  return [x1, y1, x2, y2];
}
function circlePoly(x, y, r) {
  const pts = [];
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; pts.push({ x: x + Math.cos(a) * r, y: y + Math.sin(a) * r }); }
  return pts;
}
/** Chaikin-smooth a polyline so NPC turns are rounded; returns points with headings + cumulative length. */
function smoothPath(raw) {
  let pts = raw.map((p) => ({ x: p.x, y: p.y }));
  for (let it = 0; it < 3 && pts.length > 2; it++) {
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (i > 0) out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
      if (i < pts.length - 2) out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    pts[i].heading = Math.atan2(b.y - a.y, b.x - a.x);
  }
  return { pts, cum, len: cum[cum.length - 1] };
}
/** Distance along a smoothed path of the point closest to p. */
function projectOnPath(path, p) {
  let best = Infinity, bestS = 0;
  for (let i = 1; i < path.pts.length; i++) {
    const a = path.pts[i - 1], b = path.pts[i];
    const c = closestOnSegment(p.x, p.y, a.x, a.y, b.x, b.y);
    if (c.d < best) { best = c.d; bestS = path.cum[i - 1] + c.t * (path.cum[i] - path.cum[i - 1]); }
  }
  return bestS;
}
function sampleAlong(n, ds) {
  const { path, cum } = n;
  let i = 1;
  while (i < cum.length - 1 && cum[i] < ds) i++;
  const a = path[i - 1], b = path[i];
  const seg = cum[i] - cum[i - 1] || 1;
  const t = clamp((ds - cum[i - 1]) / seg, 0, 1);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, heading: Math.atan2(b.y - a.y, b.x - a.x) };
}
export { sampleAlong };
