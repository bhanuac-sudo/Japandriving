// guided.js — Guided Mode: the player makes the RULE decisions, the car does the driving.
//
// The car follows a precomputed lane path by itself. When it nears a decision point (stop line,
// level crossing, signal, crosswalk, junction, right turn, speed change, roundabout) it slows or
// halts and asks "what do you do here?". The player answers with high-level actions only:
//   indicate left / indicate right / brake-stop / go / horn
// A GATE then checks the answer against the real rule (right action? indicated 30 m before the
// turn? priority order respected?). Correct -> the car executes the manoeuvre along the path with
// eased speed. Wrong -> the specific rule is explained (and logged in the report card) and the
// player retries that decision from a checkpoint just before it.
//
// Route data: route.guided = { cruise, path:[pos specs], decisions:[{zone, turn?, ...}] }.

import { KMH, clamp, angleDiff, wrapAngle } from './util.js';
import { CAR } from './physics.js';

const FRONT = CAR.length / 2;          // centre -> front bumper
const LINE_GAP = 0.7;                  // stop this far before a line (bumper to line)
const DECEL = 3.0;                     // comfortable braking, m/s²
const ACCEL = 2.0;                     // comfortable acceleration, m/s²
const SIGNAL_DIST = 30;                // Road Traffic Act Enforcement Order art. 21: signal 30 m before a turn
const GO_WINDOW = 24;                  // "Go" only counts this close to a decision point
const PROMPT_DIST = 34;                // prompt appears this far before a decision

// ------------------------------------------------------------------ path helpers

function buildPath(raw, rad = 7) {
  const P = raw.map((p) => ({ x: p.x, y: p.y }));
  const out = [P[0]];
  for (let i = 1; i < P.length - 1; i++) {
    const a = P[i - 1], c = P[i], b = P[i + 1];
    const h1 = Math.atan2(c.y - a.y, c.x - a.x), h2 = Math.atan2(b.y - c.y, b.x - c.x);
    if (Math.abs(angleDiff(h2, h1)) < 0.12) { out.push(c); continue; }
    const l1 = Math.hypot(c.x - a.x, c.y - a.y), l2 = Math.hypot(b.x - c.x, b.y - c.y);
    const d1 = Math.min(rad, l1 * 0.5), d2 = Math.min(rad, l2 * 0.5);
    const p0 = { x: c.x - Math.cos(h1) * d1, y: c.y - Math.sin(h1) * d1 };
    const p2 = { x: c.x + Math.cos(h2) * d2, y: c.y + Math.sin(h2) * d2 };
    for (let k = 0; k <= 14; k++) {
      const t = k / 14, u = 1 - t;
      out.push({ x: u * u * p0.x + 2 * u * t * c.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * c.y + t * t * p2.y });
    }
  }
  out.push(P[P.length - 1]);
  const cum = [0];
  for (let i = 1; i < out.length; i++) cum.push(cum[i - 1] + Math.hypot(out[i].x - out[i - 1].x, out[i].y - out[i - 1].y));
  for (let i = 0; i < out.length; i++) {
    const a = out[Math.max(0, i - 1)], b = out[Math.min(out.length - 1, i + 1)];
    out[i].heading = Math.atan2(b.y - a.y, b.x - a.x);
  }
  return { pts: out, cum, len: cum[cum.length - 1] };
}

function sampleAt(path, s) {
  const { pts, cum } = path;
  s = clamp(s, 0, path.len);
  let lo = 1, hi = cum.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < s) lo = m + 1; else hi = m; }
  const a = pts[lo - 1], b = pts[lo];
  const t = clamp((s - cum[lo - 1]) / ((cum[lo] - cum[lo - 1]) || 1), 0, 1);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, heading: a.heading + wrapAngle(b.heading - a.heading) * t };
}

function projectS(path, p) {
  let best = Infinity, bestS = 0;
  for (let i = 1; i < path.pts.length; i++) {
    const a = path.pts[i - 1], b = path.pts[i];
    const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1;
    const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / L2, 0, 1);
    const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
    if (d < best) { best = d; bestS = path.cum[i - 1] + t * (path.cum[i] - path.cum[i - 1]); }
  }
  return bestS;
}

// ------------------------------------------------------------------ the Guided driver

export class Guided {
  constructor({ route, world, car, rules, hooks = {} }) {
    this.route = route; this.world = world; this.car = car; this.rules = rules; this.hooks = hooks;
    const cfg = route.guided;
    this.cfg = cfg;
    const raw = cfg.path.map((p) => world.pos(p));
    this.path = buildPath(raw, cfg.cornerRadius ?? 7);
    this.s = 0; this.v = 0;
    this.cruise = (cfg.cruise ?? 30) / KMH;          // m/s, may be lowered by speed decisions
    this.phase = 'drive';                             // drive | hold | pass | fail | done
    this.seq = [];                                    // actions pressed at the current decision
    this.holdT = 0;
    this.attempts = 0;
    this.decisions = this._buildDecisions();
    this.di = 0;
    this.failure = null;
    this.sawHazard = false;
    this._place();
    this._snapshot();
    this._enter();
  }

  get current() { return this.decisions[this.di] || null; }

  // ---------------------------------------------------------------- decision construction

  _buildDecisions() {
    const w = this.world, path = this.path, out = [];
    const proj = (p) => projectS(path, p);
    for (const e of this.cfg.decisions || []) {
      const z = e.zone ? w.zoneById[e.zone] : null;
      if (e.zone && !z) throw new Error('guided decision references unknown zone ' + e.zone);
      const zoneS = z ? proj(z.frame) : proj(w.pos(e.at));
      const base = { zone: z, e, id: e.id || e.zone || ('d' + out.length), text: e.text, ja: e.ja, cmp: e.cmp };
      const turnDir = e.turn || (z && z.mode === 'turn-right' ? 'right' : null);
      if (turnDir) {
        // the indicator must be on 30 m before the junction edge: a soft checkpoint with a slow-down
        const edge = z ? zoneS + 1.0 : zoneS;
        out.push({ ...base, id: base.id + ':signal', kind: 'signal-turn', soft: true, dirV: turnDir === 'right' ? 1 : -1, dirName: turnDir,
          holdS: edge - SIGNAL_DIST, zoneS: edge, softSpeed: 18 / KMH, cmp: 'turn-signal' });
      }
      const holdS = zoneS - FRONT - LINE_GAP;
      if (e.kind === 'turn' && !z) continue;                 // signal-only decision
      const kind = this._kindFor(z, e);
      if (!kind) continue;
      const d = { ...base, kind, holdS, zoneS, dirName: turnDir, dirV: turnDir === 'right' ? 1 : turnDir === 'left' ? -1 : 0 };
      // where the manoeuvre ends and normal driving resumes
      let pass = zoneS + 22, passKmh = 18;
      if (z && z.center) pass = proj(z.center) + (z.center.r || 8) + 6;
      if (kind === 'crossing') pass = proj(z.crossing.center) + z.crossing.along + 5;
      if (kind === 'crosswalk') pass = zoneS + (z.depth || 3.6) + 6;
      if (kind === 'turn-yield' || turnDir) passKmh = 10;
      if (kind === 'junction') passKmh = 9;
      if (kind === 'roundabout-entry') { passKmh = 14; pass = e.passS != null ? e.passS : proj(w.pos(e.passAt)); }
      d.passS = e.passS != null ? e.passS : pass; d.passV = passKmh / KMH;
      if (kind === 'speed') {
        d.soft = true; d.holdS = proj(z.start) - 0; d.zoneS = d.holdS; d.limit = z.limit; d.limitKind = z.kind;
        d.prompt = 48;
      }
      out.push(d);
    }
    // roundabout exit signals etc. authored directly
    for (const e of this.cfg.checkpoints || []) {
      const at = e.s != null ? e.s : projectS(path, w.pos(e.at));
      out.push({ id: e.id, kind: e.kind, soft: true, holdS: at, zoneS: at, dirV: e.dir === 'right' ? 1 : -1, dirName: e.dir, e, text: e.text, ja: e.ja, softSpeed: (e.slow ?? 16) / KMH, cmp: e.cmp });
    }
    out.sort((a, b) => a.holdS - b.holdS);
    out.forEach((d, i) => { d.n = i; d.tries = 0; d.retryS = Math.max(i ? out[i - 1].passS || out[i - 1].holdS : 0, d.holdS - (d.soft ? 46 : 22)); });
    return out;
  }

  _kindFor(z, e) {
    if (e.kind && e.kind !== 'turn') return e.kind;
    if (!z) return null;
    switch (z.rule) {
      case 'stop-sign': return 'stop';
      case 'signal': return e.turn === 'right' ? 'turn-yield' : 'signal';
      case 'crosswalk': return 'crosswalk';
      case 'level-crossing': return 'crossing';
      case 'right-of-way': return z.mode === 'turn-right' ? 'turn-yield' : 'junction';
      case 'speed-zone': return 'speed';
      default: return null;
    }
  }

  // ---------------------------------------------------------------- state helpers

  _place() {
    const q = sampleAt(this.path, this.s), car = this.car;
    car.x = q.x; car.y = q.y;
    const dh = wrapAngle(q.heading - car.heading);
    car.heading = q.heading;
    car.steerAngle = clamp(dh * 6, -0.5, 0.5);
    car.speed = this.v;
  }
  _snapshot() { this.snap = { blinker: this.car.blinker, blinkSince: this.rules ? this.rules.blinkSince : null, cruise: this.cruise }; }

  _enter() {
    const d = this.current;
    this.seq = []; this.holdT = 0; this.failure = null;
    this.phase = d ? 'drive' : 'drive';
    this.hooks.onDecision && this.hooks.onDecision(d || null);
  }

  /** The ordered text the UI shows while a decision is pending. */
  prompt() {
    const d = this.current;
    if (!d) return null;
    const ctx = this._context(d);
    return { id: d.id, kind: d.kind, title: this._title(d), ja: d.ja || this._ja(d), text: d.text || this._text(d, ctx), steps: this._steps(d), cmp: d.cmp || d.kind,
      phase: this.phase, tries: d.tries, near: this._near(d), failure: this.failure, seq: this.seq.map((a) => a.a) };
  }
  _near(d) { return d.holdS - this.s < PROMPT_DIST + (d.soft ? 14 : 0); }
  _title(d) {
    return ({
      stop: 'Stop sign ahead — what do you do?', 'signal-turn': `Turning ${d.dirName} ahead — what do you do?`, signal: 'Traffic signal — what do you do?',
      crosswalk: 'Pedestrian crossing — what do you do?', crossing: 'Railway crossing — what do you do?',
      junction: 'Junction with no signal — what do you do?', 'turn-yield': 'Right turn — what do you do?', speed: 'Speed limit changes — what do you do?',
      'roundabout-entry': 'Roundabout — what do you do?', 'roundabout-exit': 'Leaving the roundabout — what do you do?',
    })[d.kind] || 'What do you do here?';
  }
  _ja(d) {
    return ({ stop: '一時停止', 'signal-turn': '右左折の合図', signal: '信号', crosswalk: '横断歩道', crossing: '踏切', junction: '交差点', 'turn-yield': '右折', speed: '最高速度', 'roundabout-entry': '環状交差点', 'roundabout-exit': '環状交差点の出口' })[d.kind] || '';
  }
  _text(d, ctx) {
    switch (d.kind) {
      case 'stop': return 'A 止まれ line is ahead. Stop, check both ways, then go only when the road you are joining is clear.';
      case 'signal-turn': return `You will turn ${d.dirName}. Switch the ${d.dirName} indicator on now — it must be flashing 30 m before the junction.`;
      case 'signal': return `The light is ${ctx.light === 'G' ? 'GREEN' : ctx.light === 'Y' ? 'YELLOW' : 'RED'}. ${ctx.light === 'G' ? 'Go — but check for people crossing if you are turning.' : 'Stay stopped until it is green.'}`;
      case 'crosswalk': return 'A zebra crossing. If anyone is crossing or about to cross, you must stay stopped.';
      case 'crossing': return 'A railway crossing. Stop, look and listen — even when the barrier is up. Never enter when the alarm rings.';
      case 'junction': return 'No signs or signals. Check who has priority; go only when nothing with priority is coming.';
      case 'turn-yield': return 'Turning right: give way in order — 1) pedestrians, 2) left-turning traffic, 3) oncoming straight traffic. Then go.';
      case 'speed': return `The limit drops to ${d.limit} km/h at the sign. Slow down before you reach it.`;
      case 'roundabout-entry': return 'Traffic circulates CLOCKWISE. Give way to vehicles already in the circle (they come from your right).';
      case 'roundabout-exit': return 'Signal LEFT to leave the circle, from just after the exit before yours.';
      default: return '';
    }
  }
  _steps(d) {
    const turn = d.dirName ? `Indicate ${d.dirName}` : null;
    switch (d.kind) {
      case 'stop': return ['Stop', 'Wait & check', 'Go'];
      case 'signal-turn': return [turn];
      case 'signal': return ['Stop on red/yellow', 'Go on green'];
      case 'crosswalk': return ['Stop for pedestrians', 'Go when clear'];
      case 'crossing': return ['Stop & look', 'Wait for alarm to end', 'Go'];
      case 'junction': return ['Slow & look', 'Give way', 'Go'];
      case 'turn-yield': return ['Pedestrians first', 'Left-turning traffic', 'Oncoming traffic', 'Go'];
      case 'speed': return ['Brake to the limit'];
      case 'roundabout-entry': return ['Slow & look right', 'Give way in the circle', 'Go'];
      case 'roundabout-exit': return ['Indicate left'];
      default: return [];
    }
  }
  _context(d) {
    const z = d.zone;
    if (z && z.rule === 'signal') return { light: this.world.signalState(z.controller, z.group) };
    return {};
  }

  // ---------------------------------------------------------------- per-tick

  /** Advance one fixed step. `events` = drained control events (indLeft/indRight/horn/go/stop...). */
  step(dt, events) {
    const d = this.current;
    for (const ev of events) this._onAction(ev, d);

    if (this.phase === 'done') return;
    // ---- target speed
    let target = this.cruise;
    if (this.phase === 'fail') target = 0;
    else if (this.phase === 'hold') target = 0;
    else if (this.phase === 'pass') target = d ? d.passV : this.cruise;
    else if (d) {
      const dist = d.holdS - this.s;
      if (d.soft) {
        if (dist < (d.prompt ?? PROMPT_DIST)) target = Math.min(target, d.softSpeed ?? 18 / KMH);
        if (d.kind === 'speed') { target = this.cruise; }
      } else {
        const cap = Math.sqrt(2 * DECEL * Math.max(0, dist)) + (dist < 1.2 ? 0.8 : 0);
        target = Math.min(target, cap);
      }
    }
    // ---- safety: never drive into traffic/pedestrians that are physically ahead
    target = Math.min(target, this._safetyCap(), this._crosswalkCap());
    const dv = target - this.v;
    this.v = clamp(this.v + clamp(dv, -DECEL * 1.8 * dt, ACCEL * dt), 0, 40);
    if (this.v < 0.02 && target <= 0.02) this.v = 0;
    const ds = this.v * dt;
    // ---- hard stop at the hold line for halting decisions
    if (d && !d.soft && (this.phase === 'drive')) {
      const room = d.holdS - this.s;
      if (ds >= room || (room < 0.3 && this.v < 0.7)) { this.s = d.holdS; this.v = 0; this.phase = 'hold'; this.holdT = 0; this.hooks.onPhase && this.hooks.onPhase(this.phase, d); }
      else this.s += ds;
    } else this.s += ds;

    this.car.odometer += ds;
    this._place();
    this.car.brake = this.v < 0.3 || (dv < -0.5) ? 1 : 0;

    if (this.phase === 'hold') this.holdT += dt;
    // ---- soft checkpoints are judged as the car passes them
    if (d && d.soft && this.phase === 'drive' && this.s >= d.holdS) this._judgeSoft(d);
    // ---- end of a manoeuvre
    if (d && this.phase === 'pass' && this.s >= d.passS) this._complete(d);
    // ---- end of route
    if (this.s >= this.path.len - 0.5) { this.phase = 'done'; this.v = 0; }
  }

  /** Crosswalks that are not explicit decisions: the car yields by itself when someone is crossing or about to. */
  _crosswalkCap() {
    if (!this._cw) {
      const decided = new Set(this.decisions.map((d) => d.zone && d.zone.id));
      this._cw = this.world.zones.filter((z) => z.rule === 'crosswalk' && !decided.has(z.id)).map((z) => {
        const s = projectS(this.path, z.frame);
        const q = sampleAt(this.path, s);
        const near = Math.hypot(q.x - z.frame.x, q.y - z.frame.y) < 5 && Math.abs(angleDiff(q.heading, z.frame.heading)) < 1.0;
        return near ? { z, s: s - FRONT - LINE_GAP } : null;
      }).filter(Boolean);
    }
    let cap = Infinity;
    for (const c of this._cw) {
      const dist = c.s - this.s;
      if (dist > -0.3 && dist < 26 && this._pedsAboutTo([c.z.id])) cap = Math.min(cap, Math.sqrt(2 * DECEL * Math.max(0, dist - 0.1)));
    }
    return cap;
  }

  _safetyCap() {
    const car = this.car, w = this.world;
    const hx = Math.cos(car.heading), hy = Math.sin(car.heading);
    let cap = Infinity;
    const consider = (ox, oy, len, widthTol) => {
      const rx = ox - car.x, ry = oy - car.y;
      const ahead = rx * hx + ry * hy, lat = Math.abs(rx * -hy + ry * hx);
      if (ahead > 0.5 && ahead < 22 && lat < widthTol) {
        const free = ahead - (len / 2 + FRONT + 1.5);
        cap = Math.min(cap, Math.sqrt(2 * DECEL * Math.max(0, free)));
      }
    };
    for (const n of w.npcs) consider(n.x, n.y, n.l || 4.2, 1.9);
    for (const p of w.peds) if (p.state === 'crossing' || p.state === 'dart') consider(p.x, p.y, 0.6, 1.7);
    return cap;
  }

  // ---------------------------------------------------------------- player actions

  _onAction(ev, d) {
    if (ev === 'indLeft' || ev === 'indRight' || ev === 'horn') { this.seq.push({ a: ev, t: this.holdT }); return; }
    if (this.phase === 'fail' || this.phase === 'done') return;
    if (ev === 'stop') {
      this.seq.push({ a: 'stop', t: this.holdT });
      if (d && d.kind === 'speed' && this.phase === 'drive') this.cruise = Math.min(this.cruise, (d.limit - 2) / KMH);
      else if (d && this.phase === 'drive' && !d.soft) { /* already approaching to a halt */ }
      else if (this.phase === 'drive') this.cruise = Math.min(this.cruise, 14 / KMH);
      return;
    }
    if (ev === 'go') {
      if (!d) return;
      this.seq.push({ a: 'go', t: this.holdT });
      if (d.soft) return;                               // soft checkpoints are judged when passed
      const dist = d.holdS - this.s;
      if (this.phase === 'drive' && dist > GO_WINDOW) { this.hooks.onNote && this.hooks.onNote('Not yet — wait until the car reaches the decision point.'); return; }
      this._judgeGo(d, dist);
    }
  }

  _complete(d) {
    const praise = d.praise;
    if (praise && this.rules) this.rules.praise('g:' + d.id, praise);
    this.di++; this.attempts = 0;
    this.v = Math.min(this.v, this.cruise);
    this.phase = 'drive';
    this._snapshot();
    this._enter();
  }

  // ---------------------------------------------------------------- gates (the rule checks)

  _judgeSoft(d) {
    const car = this.car;
    if (d.kind === 'signal-turn' || d.kind === 'roundabout-exit') {
      const want = d.dirV;
      if (car.blinker === want) {
        this.rules && this.rules.praise('sig:' + d.id, `Good: ${d.dirName} indicator on before the ${d.kind === 'roundabout-exit' ? 'exit' : 'turn'}`);
        this._complete({ ...d, passS: d.holdS });
        return;
      }
      const wrong = car.blinker === -want;
      if (d.kind === 'roundabout-exit') return this._fail(d, this._v('turn-signal', 'rb-exit-signal:' + d.id, 'minor', 'Did not signal to leave the roundabout', '環状交差点 出口の合図',
        'You reached the exit without the left indicator on.',
        'When leaving a roundabout you must signal LEFT from just after the previous exit until you are out (道路交通法 第53条・環状交差点の通行方法).',
        'Indicate left as you pass the exit before yours.'));
      return this._fail(d, this._v('turn-signal', 'signal:' + d.id, 'minor', wrong ? 'Signalled the wrong way' : `No ${d.dirName} indicator 30 m before the turn`, '合図不履行',
        wrong ? `Your indicator pointed the other way — you are turning ${d.dirName}.` : `You were 30 m from the junction and the ${d.dirName} indicator was still off.`,
        'Signal 30 m before the point where you turn at a junction (3 seconds before a lane change) and keep it on until the turn is finished, so others can predict you (道路交通法 第53条・施行令 第21条).',
        'Press the indicator as soon as you decide to turn — before you start to slow.'));
    }
    if (d.kind === 'speed') {
      const lim = d.limit / KMH;
      if (this.v <= lim * 1.04) {
        this.rules && this.rules.praise('spd:' + d.id, `Good: slowed to ${d.limit} km/h before the sign`);
        this.cruise = Math.min(this.cruise, lim - 1 / KMH);
        this._complete({ ...d, passS: d.holdS });
        return;
      }
      return this._fail(d, this._v('speed-limit', 'speed:' + d.limitKind + ':' + d.limit, 'major', `Over the ${d.limit} km/h limit`, '最高速度違反',
        `You reached the ${d.limit} km/h sign doing ${Math.round(this.v * KMH)} km/h.`,
        'The limit applies from the sign onwards — you must already be at or below it when you pass it (道路交通法 第22条). School zones and Zone 30 areas are especially strict.',
        'Press Brake as soon as you see the new limit sign ahead.'));
    }
  }

  /** Called when "Go" is pressed (or the car is released) at a halting decision. */
  _judgeGo(d, dist) {
    const w = this.world, z = d.zone, car = this.car, rules = this.rules;
    const moving = this.v > 0.3;
    const dry = this._dry;
    const out = (viol) => (dry ? (this._dryRes = viol) : this._fail(d, viol));
    const ok = (praise) => (dry ? (this._dryRes = null) : this._go(d, praise));
    switch (d.kind) {
      case 'stop': {
        if (moving) return out(this._v('stop-sign', 'stop:' + d.id, 'major', 'You drove through a stop sign', '一時停止違反',
          `You tried to go before the car had stopped (${Math.round(this.v * KMH)} km/h).`, 'At a 止まれ sign you must come to a complete stop — wheels not turning — just before the line, not merely slow down (道路交通法 第43条). "Rolling stops" are the most-enforced violation in Japan.',
          'Press Brake/Stop and wait for the car to stop completely, count one-two-three, look right-left-right, then Go.'));
        if (this.holdT < 1.0) return out(this._v('stop-sign', 'stop-brief:' + d.id, 'minor', 'Stop too short', '一時停止の時間不足',
          `You pressed Go after only ${this.holdT.toFixed(1)} s stationary.`, 'The stop exists so you can look both ways. Stay stopped long enough to check (第43条).', 'Count "one-two-three" with the car stopped.'));
        const hits = rules._npcsConflict(z.yield, z.center, z.center.r, 3.0 + 2.0);
        if (hits.length) return out(this._v('stop-sign', 'stop-yield:' + d.id, 'major', 'Failed to give way after stopping', '優先道路通行車妨害',
          'You pressed Go while a vehicle on the priority road was ' + (hits[0].inside ? 'already in the junction.' : `only ${hits[0].eta.toFixed(1)} s from it.`),
          'Stopping is not enough: after a 止まれ stop you must give way to traffic on the road you are joining (第36条・第43条).', 'Wait for a gap — about 5 seconds clear in both directions.'));
        return ok('Good: full stop, checked, went when clear');
      }
      case 'signal': {
        const st = w.signalState(z.controller, z.group);
        if (st === 'R') return out(this._v('traffic-signal', 'red:' + d.id, 'critical', 'Went on a red light', '信号無視',
          'You pressed Go while the light was red.', 'Red means stop at the stop line (第7条). Running a red light is one of the most dangerous violations — there is no turning on red in Japan unless an arrow allows it.', 'Stay stopped until the light turns green.'));
        if (st === 'Y') return out(this._v('traffic-signal', 'yellow:' + d.id, 'major', 'Went on yellow', '黄信号の進行',
          'You pressed Go on a yellow light when the car was already stopped at the line.', 'Yellow means stop unless you are so close that stopping would be unsafe (施行令 第2条). You were stopped — so you had to stay stopped.', 'Wait for green.'));
        if (d.e.turnAcross) {
          const peds = this._pedsAboutTo(d.e.turnAcross);
          if (peds) return out(this._v('traffic-signal', 'crosswalk:' + d.id, 'major', 'Turned across pedestrians on the crossing', '横断歩行者等妨害',
            'You went while pedestrians were crossing the road you were turning into.', 'On green, vehicles turning left or right must still give way to pedestrians crossing on their green (第38条). Pedestrians on the crossing always win.', 'Wait until the crossing is completely clear, then turn.'));
        }
        return ok('Good: went on green');
      }
      case 'crosswalk': {
        const peds = this._pedsAboutTo([z.id]);
        if (peds) return out(this._v('crosswalk', 'crosswalk:' + d.id, 'major', 'Did not stop for a pedestrian', '横断歩行者等妨害',
          peds === 'crossing' ? 'You pressed Go while a pedestrian was crossing.' : 'You pressed Go while a pedestrian was waiting to cross.',
          'Pedestrians have absolute priority on a 横断歩道. If someone is crossing OR clearly about to cross you must stop before the stop line and wait until they are across (第38条1項).', 'Stay stopped until the crossing is clear.'));
        return ok('Good: waited for the pedestrians, then went');
      }
      case 'crossing': {
        const cr = z.crossing;
        if (cr.alarm || cr.barrier > 0.05 || cr.state !== 'idle') return out(this._v('level-crossing', 'lc-alarm:' + d.id, 'critical', 'Entered a crossing while the alarm was sounding', '踏切への進入禁止',
          'You pressed Go while the warning bell/lights were on or the barrier was moving.', 'When the alarm sounds or the barrier is down or coming down you must not enter, even if you cannot see the train (第33条2項). Trains need hundreds of metres to stop.', 'Stay stopped until the barrier is fully up and the lights are off.'));
        if (moving) return out(this._v('level-crossing', 'lc-stop:' + d.id, 'major', 'Did not stop at the railway crossing', '踏切不停止',
          'You tried to go before the car had stopped.', 'You must stop just before every level crossing — even with the barrier up and no train visible — and check that it is safe (第33条1項).', 'Wait for the car to stop at the line, look both ways, then Go.'));
        if (this.holdT < 2.0) return out(this._v('level-crossing', 'lc-brief:' + d.id, 'minor', 'Stop too short to check for trains', '踏切 安全確認不足',
          `You pressed Go after ${this.holdT.toFixed(1)} s.`, 'The stop exists so you can look and listen both ways (第33条1項). Take a moment — trains can come from either direction on each track.', 'Look left, right, left again; listen; then go.'));
        const fr = cr.frame;
        const far = { x: cr.center.x + fr.f.x * (cr.along + 6), y: cr.center.y + fr.f.y * (cr.along + 6) };
        const blocked = w.npcs.some((n) => Math.hypot(n.x - far.x, n.y - far.y) < 9 && n.speed < 1.2);
        if (blocked) return out(this._v('level-crossing', 'lc-exit:' + d.id, 'major', 'Entered the crossing with no room to get out', '踏切 進入不可',
          'There is a queue of vehicles right beyond the crossing.', 'Do not enter a level crossing if the traffic ahead means you could be stuck on the tracks (第33条3項).', 'Wait until there is a full car length of clear road on the far side.'));
        return ok(`Good: full stop and check at the crossing (${this.holdT.toFixed(1)} s)`);
      }
      case 'junction': {
        if (moving && this.v * KMH > 12) return out(this._v('right-of-way', 'slow:' + d.id, 'minor', 'Entered a junction too fast', '徐行義務違反',
          'You must be able to stop at once (about 10 km/h).', 'Where the other road has priority or you cannot see across you must slow right down (徐行) (第42条・第36条3項).', 'Brake before the junction so you can stop within a car length.'));
        const hits = rules._npcsConflict(z.yieldTo, z.center, z.center.r, (z.eta ?? 3.0) + 2.0);
        if (hits.length) {
          const T = { 'wide-road': ['Failed to give way to the wider road', '幅員が明らかに広い道路の車両妨害', 'At a junction without signals or signs, the vehicle on the clearly wider road has priority (第36条2項).'],
            'left-priority': ['Failed to give way to the vehicle from your left', '左方優先違反', 'At an equal junction the vehicle approaching from your LEFT has priority (左方優先, 第36条1項1号).'] }[z.reason || 'wide-road'];
          return out(this._v('right-of-way', 'yield:' + d.id, 'major', T[0], T[1], hits[0].inside ? 'A vehicle with priority was already in the junction.' : `A vehicle with priority was only ${hits[0].eta.toFixed(1)} s away.`, T[2], 'Check, wait for the gap, then go.'));
        }
        return ok('Good: gave way and went when it was clear');
      }
      case 'turn-yield': {
        // priority order for a right turn: pedestrians, then left-turning traffic, then oncoming straight traffic
        let arrow = false;
        if (z.rule === 'signal') {
          const st = w.signalState(z.controller, z.group);
          if (st === 'R') return out(this._v('traffic-signal', 'red:' + d.id, 'critical', 'Went on a red light', '信号無視',
            'You pressed Go while the light was red.', 'Red means stop at the stop line (第7条). There is no turning on red in Japan unless an arrow allows it.', 'Stay stopped until green — or until the right-turn arrow lights.'));
          if (st === 'Y') return out(this._v('traffic-signal', 'yellow:' + d.id, 'major', 'Went on yellow', '黄信号の進行',
            'You pressed Go on a yellow light while stopped at the line.', 'Yellow means stop unless you are so close that stopping would be unsafe (施行令 第2条).', 'Wait for the next green or arrow.'));
          arrow = !!d.e.arrowGroup && w.signalState(z.controller, d.e.arrowGroup) === 'G';
        }
        if (car.blinker !== 1) return out(this._v('turn-signal', 'signal:' + d.id + ':lost', 'minor', 'Right indicator is off', '合図不履行', 'You are turning right with no indicator showing.', 'Keep signalling until the turn is finished (第53条).', 'Switch the right indicator back on.'));
        const peds = this._pedsAboutTo(d.e.yieldPeds || []);
        if (peds) return out(this._v('right-of-way', 'rt-ped:' + d.id, 'major', 'Right turn: pedestrians have priority', '横断歩行者等妨害',
          'You pressed Go while pedestrians were crossing the road you are turning into.', 'Priority order for a right turn: 1) pedestrians on the crossing (第38条), 2) oncoming vehicles turning left, 3) oncoming vehicles going straight (第37条).', 'Wait until the crossing is completely clear.'));
        const leftHits = arrow ? [] : rules._npcsConflict(d.e.yieldLeft || [], z.center, z.center.r, 3.2 + 2.0);
        if (leftHits.length) return out(this._v('right-of-way', 'rt-left:' + d.id, 'major', 'Right turn: left-turning traffic has priority', '右折車の妨害',
          'You pressed Go while an oncoming vehicle was turning left into your road.', 'A right-turning vehicle must give way to oncoming vehicles that are going straight OR turning left (第37条). Order: pedestrians, left-turners, then oncoming straight traffic.', 'Let the left-turning car complete its turn first.'));
        const straightHits = arrow ? [] : rules._npcsConflict(d.e.yieldStraight || z.yieldTo, z.center, z.center.r * 1.4, (z.eta ?? 3.6) + 2.0);
        if (straightHits.length) return out(this._v('right-of-way', 'yield:' + d.id, 'major', 'Right turn cut across oncoming traffic', '右折車の妨害',
          straightHits[0].inside ? 'You pressed Go while an oncoming vehicle was already in the junction.' : `You pressed Go with an oncoming vehicle only ${straightHits[0].eta.toFixed(1)} s away.`,
          'A vehicle turning right must give way to oncoming vehicles going straight or turning left (第37条), even if you were first into the junction.', 'Wait for a clear gap — or the green arrow at busy junctions — do not force it.'));
        return ok(arrow ? 'Good: turned on the green arrow, pedestrians clear' : 'Good: right turn made in the correct priority order');
      }
      case 'roundabout-entry': {
        const hits = rules._npcsConflict(d.e.yieldTo || ['circ'], z ? z.center : this._rbCenter(d), 9, 4.0);
        const near = this._circulatingNear(d);
        if (near) return out(this._v('right-of-way', 'rb-yield:' + d.id, 'major', 'Failed to give way in the roundabout', '環状交差点 通行車妨害',
          'You pressed Go while a vehicle was circulating towards your entry.', 'Vehicles already in the circle have priority; traffic circulates clockwise and arrives from your right. Slow down (徐行) at the entry and give way (道路交通法 第37条の2).', 'Wait until the circle is clear on your right.'));
        return ok('Good: gave way and entered when the circle was clear');
      }
      default: return ok('');
    }
  }

  /** Would "Go" be accepted right now? Returns the violation it would cause, or null. (Used by tests/coach.) */
  peekGo() {
    const d = this.current;
    if (!d || d.soft || this.phase === 'fail' || this.phase === 'pass') return undefined;
    this._dry = true; this._dryRes = undefined;
    try { this._judgeGo(d, d.holdS - this.s); } finally { this._dry = false; }
    return this._dryRes;
  }

  _rbCenter(d) { return d.e.center ? this.world.pos(d.e.center) : { x: 0, y: 0, r: 9 }; }
  _circulatingNear(d) {
    const c = this._rbCenter(d), entry = sampleAt(this.path, d.holdS);
    const a0 = Math.atan2(entry.y - c.y, entry.x - c.x);
    for (const n of this.world.npcs) {
      if (n.group !== 'circ') continue;
      // arrives from the RIGHT = counter-clockwise side of the entry (it travels clockwise = increasing angle)
      const a = Math.atan2(n.y - c.y, n.x - c.x);
      const behind = wrapAngle(a0 - a);                   // positive: the NPC is "behind" the entry along the clockwise flow
      const rr = Math.hypot(n.x - c.x, n.y - c.y);
      const arcDist = behind * Math.min(rr, 12.5) + Math.max(0, rr - 16);   // distance it still has to travel: arc on the ring + approach along its arm
      if (arcDist > -6 && arcDist < 48) return true;   // ~7 s of circulating traffic: the whole entry manoeuvre must fit before it arrives
    }
    return false;
  }

  _pedsAboutTo(zoneIds) {
    let res = null;
    for (const p of this.world.peds) {
      if (!zoneIds.includes(p.crosswalk)) continue;
      if (p.state === 'crossing') return 'crossing';
      const z = this.world.zoneById[p.crosswalk];
      if (p.state === 'waiting' && (!p.controller || this.world.signalState(p.controller, z.pedGroup) === 'W')) res = 'waiting';
    }
    return res;
  }

  _go(d, praise) {
    if (praise && this.rules) this.rules.praise('g:' + d.id, praise);
    d.praise = null;
    this.phase = 'pass'; this.holdT = 0;
    this.hooks.onPhase && this.hooks.onPhase('pass', d);
  }

  // ---------------------------------------------------------------- failure & retry

  _v(rule, key, severity, title, titleJa, what, why, tip) {
    return { rule, key: key + '#' + (this.current ? this.current.tries : 0), severity, title, titleJa, what, why, tip, cooldown: 0 };
  }
  _fail(d, viol) {
    d.tries++;
    this.phase = 'fail';
    const car = this.car;
    viol.x = car.x; viol.y = car.y;
    const rec = this.rules ? this.rules.flag(viol) : null;
    this.failure = { rec: rec || viol, title: viol.title, what: viol.what, why: viol.why, tip: viol.tip, rule: viol.rule, article: rec ? rec.article : '' };
    this.hooks.onFail && this.hooks.onFail(this.failure, d);
  }

  /** Put the car back at the checkpoint before the failed decision and let the player try again. */
  retry() {
    const d = this.current;
    if (!d || this.phase !== 'fail') return false;
    const back = this.s - d.retryS;
    this.s = Math.max(0, d.retryS);
    this.v = 0;
    this.car.odometer -= Math.max(0, back);
    this.car.blinker = this.snap.blinker;
    if (this.rules) this.rules.blinkSince = this.snap.blinkSince != null ? this.snap.blinkSince - Math.max(0, back) : null;
    this.cruise = this.snap.cruise;
    this.phase = 'drive'; this.failure = null; this.seq = []; this.holdT = 0;
    // forget the engine's crossing bookkeeping so the replay is judged fresh
    if (this.rules && d.zone) { delete this.rules.st[d.zone.id]; }
    this._place();
    this.hooks.onDecision && this.hooks.onDecision(d);
    return true;
  }
}
