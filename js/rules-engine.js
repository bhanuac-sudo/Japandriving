// rules-engine.js — real-time violation detection against Japan's 道路交通法 (Road Traffic Act).
//
// The engine watches the player's state every physics tick. Global rules (keep left, sidewalk,
// collisions, speed, turn signals, horn, one-way) run for the whole route; zone rules run when
// the player reaches a zone defined in the route data (stop line, signal, crosswalk, level
// crossing, junction priority, narrow-street passing, speed zone, no-entry).
// A rule only runs if its id is listed in route.rules — that's how the curriculum introduces
// one new rule per route.
//
// Every violation carries: what you did, which rule it broke, the law reference and a tip —
// the UI turns that into an instructor-style call-out and the end-of-run report card.

import { angleDiff, wrapAngle, fwd, leftOf, dot, KMH, pointInBox, clamp, toDeg } from './util.js';
import { carFront, carPoly, CAR } from './physics.js';
import { satPolys, boxCorners } from './util.js';

/** Rule catalogue: names, law references and the default lesson text. */
export const RULE_INFO = {
  'keep-left':      { name: 'Keep to the left', ja: '左側通行', article: '道路交通法 第17条4項・第18条', order: 1,
    lesson: 'Vehicles in Japan drive on the left side of the road. The centre of the road belongs to oncoming traffic.' },
  'sidewalk':       { name: 'Stay on the roadway', ja: '歩道通行の禁止', article: '道路交通法 第17条1項', order: 2,
    lesson: 'Where a road has separate pavements, vehicles must use the roadway. Driving on the pavement endangers pedestrians.' },
  'collision':      { name: 'Safe driving duty', ja: '安全運転義務', article: '道路交通法 第70条', order: 3,
    lesson: 'Drivers must drive at a speed and in a way that avoids harming others. Contact with anything means you were not in control.' },
  'stop-sign':      { name: 'Stop at the stop line', ja: '一時停止', article: '道路交通法 第43条', order: 4, points: 2, fine: '¥7,000',
    lesson: 'At a 止まれ sign you must stop just before the white stop line until the wheels are fully stationary, check both ways, then go only when safe.' },
  'right-of-way':   { name: 'Junction priority', ja: '交差点の優先関係', article: '道路交通法 第36条・第37条・第42条', order: 5, points: 2, fine: '¥7,000',
    lesson: 'At junctions without signals or signs: the priority road wins, then the clearly wider road, then the vehicle from the left. Turning right gives way to oncoming straight/left-turning traffic. Slow right down (徐行) if you cannot see.' },
  'turn-signal':    { name: 'Signal before turning', ja: '合図', article: '道路交通法 第53条・同施行令 第21条', order: 6,
    lesson: 'Signal 30 m before the point where you turn left or right at a junction (3 seconds before a lane change), and keep signalling until the turn is finished. Turn at walking pace (徐行).' },
  'right-turn':     { name: 'Turning right across traffic', ja: '右折', article: '道路交通法 第37条・第38条・第34条', order: 6.5, points: 2, fine: '¥7,000',
    lesson: 'Japan drives on the left, so a right turn crosses the oncoming lane. Give way in this order: pedestrians on the road you enter, oncoming vehicles turning left, then oncoming vehicles going straight. Signal 30 m before the junction and turn slowly. At busy signals a green arrow lets right-turners go while oncoming traffic is held.' },
  'roundabout':     { name: 'Roundabouts (clockwise)', ja: '環状交差点', article: '道路交通法 第35条の2・第37条の2 (要確認)', order: 6.7, points: 2, fine: '¥7,000',
    lesson: 'Traffic circulates CLOCKWISE. Slow down (徐行) at the entry and give way to vehicles already in the circle (they come from your right). Do not signal on entry; signal LEFT to leave, from just after the exit before yours. Watch for pedestrians at the exits.' },
  'traffic-signal': { name: 'Obey traffic signals', ja: '信号機', article: '道路交通法 第7条・同施行令 第2条', order: 7, points: 2, fine: '¥9,000',
    lesson: 'Red: stop at the stop line. Yellow: stop at the line unless you are so close you cannot stop safely. There is no turning on red in Japan unless an arrow allows it.' },
  'crosswalk':      { name: 'Pedestrians first at crossings', ja: '横断歩道の歩行者優先', article: '道路交通法 第38条', order: 8, points: 2, fine: '¥9,000',
    lesson: 'Approach every pedestrian crossing at a speed you can stop from. If a pedestrian is crossing OR about to cross, stop before the line and let them finish.' },
  'level-crossing': { name: 'Stop at railway crossings', ja: '踏切の一時停止', article: '道路交通法 第33条', order: 9, points: 2, fine: '¥9,000',
    lesson: 'Stop just before every level crossing, look and listen both ways, and only then cross — even if the barrier is up and no train is visible. Never enter when the alarm sounds or the barrier is down, or if your exit is blocked.' },
  'one-way':        { name: 'One-way streets', ja: '一方通行・通行禁止', article: '道路交通法 第8条', order: 10, points: 2, fine: '¥7,000',
    lesson: 'On a one-way street you may only travel the way the arrow points; the exit end carries a "no vehicle entry" sign. Reversing against the arrow counts too.' },
  'narrow-street':  { name: 'Narrow-street passing', ja: '狭い道での行き違い', article: '交通の方法に関する教則 ・ 道路交通法 第70条', order: 11,
    lesson: 'On narrow roads there is no strict right of way. The driving manual says: if an obstacle (parked car) is on YOUR side, stop or slow and let oncoming traffic pass first. Uphill traffic usually has priority over downhill. Keep a safe gap from pedestrians and slow right down.' },
  'speed-limit':    { name: 'Speed limits', ja: '最高速度', article: '道路交通法 第22条', order: 12, points: 1, fine: 'varies',
    lesson: 'Never exceed the posted limit. School zones and Zone 30 areas are commonly 30 km/h. With no sign: 60 km/h on roads with a centre line/lane markings, and 30 km/h on roads without (since 1 Sept 2026).' },
  'horn':           { name: 'Horn use', ja: '警音器の使用制限', article: '道路交通法 第54条', order: 13, fine: '¥3,000',
    lesson: 'The horn may only be used where a 警笛鳴らせ sign requires it, or to avoid danger. Honking to hurry people, to say thanks or from impatience is a violation.' },
};

const SEVERITY = { minor: 5, major: 15, critical: 30 };
const kmh = (v) => Math.round(v * KMH);

export class RulesEngine {
  constructor(world, route, hooks = {}) {
    this.world = world;
    this.route = route;
    this.active = new Set(route.rules || []);
    this.hooks = hooks;           // { onViolation(v), onGood(msg), onFatal(v) }
    this.violations = [];         // every occurrence, in order
    this.good = [];               // positive feedback log
    this.keyLast = {};
    this.score = 100;
    this.time = 0;
    this.st = {};                 // per-zone/per-rule state
    this.inter = {};              // per-intersection turn tracking
    this.blinkSince = null;       // odometer when the current indicator was switched on
    this.prev = null;
    this.stats = { maxSpeed: 0, distance: 0, stops: 0 };
    this.fatal = false;
    this.speedLimitNow = route.speedLimit || null;
    this.speedSource = '';
  }

  on(rule) { return this.active.has(rule); }

  // ------------------------------------------------------------------ recording

  flag(v) {
    const info = RULE_INFO[v.rule] || {};
    const last = this.keyLast[v.key];
    if (last != null && this.time - last < (v.cooldown ?? 6)) return null;
    this.keyLast[v.key] = this.time;
    const rec = {
      id: this.violations.length + 1, time: this.time, rule: v.rule, ruleName: info.name || v.rule, ruleJa: info.ja || '',
      article: v.article || info.article || '', severity: v.severity || 'major',
      title: v.title, titleJa: v.titleJa || '', what: v.what, why: v.why || info.lesson || '', tip: v.tip || '',
      x: v.x, y: v.y, points: info.points || null, fine: info.fine || null, fatal: !!v.fatal,
    };
    const prior = this.violations.filter((q) => q.key === v.key).length;
    rec.key = v.key;
    this.violations.push(rec);
    this.score = Math.max(0, this.score - SEVERITY[rec.severity] * (prior ? 0.5 : 1));
    if (this.hooks.onViolation) this.hooks.onViolation(rec);
    if (v.fatal) { this.fatal = true; if (this.hooks.onFatal) this.hooks.onFatal(rec); }
    return rec;
  }
  praise(key, msg, ja = '') {
    if (this.keyLast['good:' + key] != null && this.time - this.keyLast['good:' + key] < 8) return;
    this.keyLast['good:' + key] = this.time;
    this.good.push({ time: this.time, msg });
    if (this.hooks.onGood) this.hooks.onGood(msg, ja);
  }

  // ------------------------------------------------------------------ per-tick update

  /** Call once per physics step AFTER world.update and stepCar. `events` = controls events this tick. */
  update(dt, car, inputEvents = []) {
    const w = this.world;
    this.time += dt;
    const front = carFront(car);
    const speed = car.speed;
    this.stats.maxSpeed = Math.max(this.stats.maxSpeed, speed);
    if (this.prev) this.stats.distance += Math.hypot(car.x - this.prev.x, car.y - this.prev.y);
    const P = {
      car, front, speed, kmh: Math.abs(speed) * KMH, dt,
      ra: w.roadAt(car.x, car.y, car.heading),
      inter: w.intersectionAt(car.x, car.y),
      f: fwd(car.heading), l: leftOf(car.heading),
    };
    this.P = P;

    // indicator handling (event from controls)
    for (const e of inputEvents) {
      if (e === 'indLeft') { car.blinker = car.blinker === -1 ? 0 : -1; this.blinkSince = car.blinker ? car.odometer : null; }
      if (e === 'indRight') { car.blinker = car.blinker === 1 ? 0 : 1; this.blinkSince = car.blinker ? car.odometer : null; }
      if (e === 'horn') this._horn(P);
    }

    // world events (collisions)
    for (const ev of w.drainEvents()) this._worldEvent(ev, P);

    if (this.on('keep-left')) this._keepLeft(P);
    if (this.on('sidewalk')) this._sidewalk(P);
    if (this.on('one-way')) this._oneWay(P);
    if (this.on('turn-signal')) this._turns(P);
    if (this.on('speed-limit')) this._speed(P);
    if (this.on('narrow-street')) this._pedGap(P);

    for (const z of w.zones) {
      switch (z.rule) {
        case 'stop-sign': if (this.on('stop-sign')) this._stopSign(z, P); break;
        case 'signal': if (this.on('traffic-signal')) this._signal(z, P); break;
        case 'right-of-way': if (this.on('right-of-way')) this._rightOfWay(z, P); break;
        case 'crosswalk': if (this.on('crosswalk') || this.on('traffic-signal')) this._crosswalk(z, P); break;
        case 'level-crossing': if (this.on('level-crossing')) this._levelCrossing(z, P); break;
        case 'no-entry': if (this.on('one-way')) this._noEntry(z, P); break;
        case 'narrow-yield': if (this.on('narrow-street')) this._narrowYield(z, P); break;
        default: break;
      }
    }
    this.prev = { x: car.x, y: car.y, heading: car.heading };
  }

  // ------------------------------------------------------------------ geometry helpers

  _zoneState(z) { return this.st[z.id] || (this.st[z.id] = { prevRel: null, stopT: 0, inside: false }); }

  /** Signed distance of the car's front bumper beyond the zone line, + lateral position & alignment. */
  _rel(z, P) {
    const fr = z.frame;
    const dx = P.front.x - fr.x, dy = P.front.y - fr.y;
    return {
      rel: dx * fr.f.x + dy * fr.f.y,
      lat: dx * fr.l.x + dy * fr.l.y,
      aligned: Math.abs(angleDiff(P.car.heading, fr.heading)) < 1.0 && P.speed > -0.5,
    };
  }
  _atLine(z, P) {
    const st = this._zoneState(z);
    const { rel, lat, aligned } = this._rel(z, P);
    const half = z.frame.road.half;
    const inLane = lat > -2.2 && lat < half + 1.2;
    const crossed = st.prevRel != null && st.prevRel <= 0 && rel > 0 && aligned && inLane;
    st.prevRel = rel;
    return { st, rel, lat, aligned, inLane, crossed };
  }
  _trackStop(st, rel, P, minRel = -5.0, maxRel = 0.4) {
    const moving = Math.abs(P.speed) > 0.3;
    if (!moving && rel > minRel && rel < maxRel) st.stopT += P.dt;
    if (moving && rel < minRel) st.stopT = 0;   // a stop far back doesn't count; creeping forward restarts the check
  }
  _npcsConflict(groups, center, r, etaLimit = 3.2) {
    const out = [];
    for (const n of this.world.npcs) {
      if (groups && !groups.includes(n.group)) continue;
      const rx = center.x - n.x, ry = center.y - n.y;
      const nf = { x: Math.cos(n.heading), y: Math.sin(n.heading) };
      const ahead = rx * nf.x + ry * nf.y, lat = Math.abs(rx * -nf.y + ry * nf.x);
      const dist = Math.hypot(rx, ry);
      if (dist < r + 1.2) { out.push({ n, eta: 0, dist, inside: true }); continue; }
      if (ahead > 0 && lat < r + 2.5 && ahead < 45) {
        const eta = ahead / Math.max(n.speed, 2.0);
        if (eta < etaLimit) out.push({ n, eta, dist, inside: false });
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ global rules

  _keepLeft(P) {
    const { ra, car } = P;
    const st = this.st.kl || (this.st.kl = { t: 0 });
    let bad = false, road = null;
    if (ra && ra.onRoad && !ra.road.oneWay && !P.inter && Math.abs(P.speed) > 0.8 && !this._inCrossing(car)) {
      const align = Math.cos(angleDiff(car.heading, ra.road.heading));
      if (Math.abs(align) > 0.88) {
        const travel = align > 0 ? 1 : -1;
        const latLeft = ra.lat * travel;         // + = left of the travel direction
        if (P.speed > 0 && latLeft < -0.3) { bad = true; road = ra.road; }
      }
    }
    st.t = bad ? st.t + P.dt : Math.max(0, st.t - P.dt * 2);
    if (st.t > 0.9) {
      this.flag({
        rule: 'keep-left', key: 'keep-left:' + road.id, severity: 'major', cooldown: 10, x: car.x, y: car.y,
        title: 'Driving on the wrong side of the road', titleJa: '左側通行違反',
        what: `You drove on the right-hand side of ${road.name || 'the road'} — the half meant for oncoming traffic.`,
        why: 'In Japan vehicles must drive on the LEFT, in the part of the road left of the centre (道路の中央から左の部分). Crossing the centre line puts you head-on with oncoming cars.',
        tip: 'Aim to keep the car in the middle of the left lane, left of the centre line.',
      });
      st.t = 0;
    }
  }

  _inCrossing(car) {
    for (const c of this.world.crossings) if (pointInBox({ x: car.x, y: car.y }, c.center, c.frame.heading, c.along + 1, c.road.half)) return true;
    return false;
  }

  _sidewalk(P) {
    const { ra, car } = P;
    const st = this.st.sw || (this.st.sw = { t: 0 });
    // front or rear wheels past the kerb
    const corners = carPoly(car);
    let onWalk = false;
    if (Math.abs(P.speed) > 0.5 && !P.inter) {
      let outside = 0;
      for (const c of corners) {
        const q = this.world.roadAt(c.x, c.y);
        if (q && !q.onRoad && !this.world.onAsphalt(c.x, c.y)) outside++;
      }
      onWalk = outside >= 2;
    }
    st.t = onWalk ? st.t + P.dt : Math.max(0, st.t - P.dt * 2);
    if (st.t > 0.5) {
      st.t = 0;
      this.flag({
        rule: 'sidewalk', key: 'sidewalk:' + (ra ? ra.road.id : 'x'), severity: 'major', cooldown: 8, x: car.x, y: car.y,
        title: 'Driving on the pavement', titleJa: '歩道通行',
        what: 'Two wheels went up onto the pavement (歩道).',
        why: 'Where a road has a separate pavement, vehicles must stay on the roadway. Pavements are for pedestrians — they may be walking right behind a wall or shopfront.',
        tip: 'Take corners wider to keep your rear wheels on the road, and stop before the kerb.',
      });
    }
  }

  _worldEvent(ev, P) {
    const { car } = P;
    if (ev.type === 'ped-hit') {
      this.flag({
        rule: 'collision', key: 'ped-hit:' + ev.ped, severity: 'critical', fatal: true, cooldown: 0, x: car.x, y: car.y,
        title: ev.kind === 'child' ? 'You hit a child' : 'You hit a pedestrian', titleJa: '人身事故',
        what: `You struck a pedestrian at ${kmh(ev.speed)} km/h.`,
        why: 'Pedestrians have absolute priority at crossings, and drivers must always be able to stop for people (安全運転義務, 道路交通法 第70条). After a real accident you must stop, help the injured and call the police (第72条).',
        tip: 'Slow down well before crossings and school areas — your stopping distance at 40 km/h is about 15 m.',
      });
      return;
    }
    if (ev.type === 'train-hit') {
      this.flag({
        rule: 'level-crossing', key: 'train-hit', severity: 'critical', fatal: true, cooldown: 0, x: car.x, y: car.y,
        title: 'Hit by a train', titleJa: '踏切事故',
        what: 'Your car was on the tracks when the train arrived.',
        why: 'Trains cannot stop quickly. Never enter a crossing when the alarm sounds or the barrier is moving, and never enter unless your exit is clear (第33条).',
        tip: 'Stop at the line, look both ways, and cross only when the way out is clear.',
      });
      return;
    }
    if (ev.type === 'collision' && ev.speed > 0.8) {
      const what = ev.with === 'vehicle' ? 'another vehicle' : ev.with === 'barrier' ? 'the level-crossing barrier' : 'an obstacle or building';
      this.flag({
        rule: 'collision', key: 'collision:' + ev.with + ':' + Math.floor(this.time / 3), severity: ev.speed > 4 ? 'major' : 'minor', cooldown: 2, x: car.x, y: car.y,
        title: 'Collision', titleJa: '接触事故',
        what: `You hit ${what} at about ${kmh(ev.speed)} km/h.`,
        tip: 'Look further ahead, and leave room — especially on narrow streets and when turning.',
      });
    }
  }

  _horn(P) {
    if (!this.on('horn')) return;
    const { car } = P;
    // "danger" = something close in front of us that we might hit
    let danger = false;
    const near = (x, y) => {
      const rx = x - car.x, ry = y - car.y;
      const ahead = rx * P.f.x + ry * P.f.y, lat = Math.abs(rx * P.l.x + ry * P.l.y);
      return ahead > 0 && ahead < 9 && lat < 2.8;
    };
    for (const n of this.world.npcs) if (near(n.x, n.y)) danger = true;
    for (const p of this.world.peds) if ((p.state === 'crossing') && near(p.x, p.y) && P.speed > 3.5) danger = true;
    if (danger) return;
    const pedNear = this.world.peds.some((p) => (p.state === 'waiting' || p.state === 'crossing') && Math.hypot(p.x - car.x, p.y - car.y) < 20);
    this.flag({
      rule: 'horn', key: 'horn', severity: 'minor', cooldown: 4, x: car.x, y: car.y,
      title: 'Unnecessary horn', titleJa: '警音器使用制限違反',
      what: pedNear ? 'You sounded the horn near pedestrians when there was no danger.' : 'You sounded the horn when there was no danger to avoid.',
      why: 'In Japan the horn is only for places marked 警笛鳴らせ, or to avoid danger. Honking to hurry someone, to greet or thank, or out of frustration is not allowed (第54条2項).',
      tip: 'Be patient and let pedestrians and other drivers go; Japanese drivers rarely honk.',
    });
  }

  _oneWay(P) {
    const { ra, car } = P;
    const st = this.st.ow || (this.st.ow = { dist: 0, road: null });
    if (ra && ra.onRoad && ra.road.oneWay && !P.inter) {
      const allowed = ra.road.heading + (ra.road.oneWay < 0 ? Math.PI : 0);
      const vel = P.speed;            // signed along heading
      const moveDir = vel >= 0 ? car.heading : car.heading + Math.PI;
      const align = Math.cos(angleDiff(moveDir, allowed));
      if (Math.abs(vel) > 0.5 && align < -0.5) {
        st.dist += Math.abs(vel) * P.dt; st.road = ra.road;
        if (st.dist > 3) {
          st.dist = 0;
          // entering through a signed no-entry mouth was already penalised
          if (this.violations.some((q) => q.key.startsWith('noentry:') && this.time - q.time < 10)) return;
          this.flag({
            rule: 'one-way', key: 'one-way:' + ra.road.id, severity: 'critical', cooldown: 12, x: car.x, y: car.y,
            title: 'Wrong way on a one-way street', titleJa: '通行禁止違反（逆走）',
            what: `You drove against the arrow on ${ra.road.nameJa || ra.road.name || 'a one-way street'}${vel < 0 ? ' (reversing counts too)' : ''}.`,
            why: 'On a one-way street (一方通行) traffic may only go the direction of the arrow — the other end is marked 車両進入禁止. A head-on collision is the risk if you enter from the exit end.',
            tip: 'Look for the blue arrow sign at the street you want to enter. If the red "no entry" disc faces you, go around the block.',
          });
        }
      } else st.dist = Math.max(0, st.dist - P.dt);
    }
  }

  // ------------------------------------------------------------------ turning & indicators

  _turns(P) {
    const { car } = P;
    for (const it of this.world.intersections) {
      const st = this.inter[it.id] || (this.inter[it.id] = { inside: false });
      const d = Math.hypot(car.x - it.x, car.y - it.y);
      const inside = d < it.r;
      if (inside && !st.inside) {
        st.inside = true; st.entryHeading = car.heading; st.entryOdo = car.odometer;
        st.blinkAtEntry = car.blinker; st.blinkDist = this.blinkSince != null ? car.odometer - this.blinkSince : null;
        st.maxTurnSpeed = 0; st.turning = false; st.entrySpeed = P.speed;
      }
      if (inside) {
        const dh = angleDiff(car.heading, st.entryHeading);
        if (Math.abs(dh) > 0.35) { st.turning = true; st.maxTurnSpeed = Math.max(st.maxTurnSpeed, Math.abs(P.speed)); }
      }
      if (!inside && st.inside) {
        st.inside = false;
        const dh = angleDiff(car.heading, st.entryHeading);
        const turn = dh > 0.6 ? 1 : dh < -0.6 ? -1 : 0;
        if (turn && P.speed > 0) {
          const word = turn > 0 ? 'right' : 'left';
          if (st.blinkAtEntry !== turn) {
            const wrongDir = st.blinkAtEntry === -turn;
            this.flag({
              rule: 'turn-signal', key: 'signal:' + it.id, severity: 'minor', cooldown: 4, x: car.x, y: car.y,
              title: wrongDir ? `Signalled the wrong way` : `No ${word} indicator`, titleJa: '合図不履行',
              what: wrongDir ? `You turned ${word} but your indicator pointed the other way.` : `You turned ${word} without signalling.`,
              why: 'Drivers must signal with the indicator 30 m before the point where they turn at a junction (3 seconds before a lane change) and keep it on until the turn is finished, so pedestrians and other drivers can predict you (第53条, 施行令第21条).',
              tip: `Press ${turn > 0 ? 'E (right)' : 'Q (left)'} about 30 m before the junction — roughly 7 car lengths.`,
            });
          } else if (st.blinkDist != null && st.blinkDist < 26) {
            this.flag({
              rule: 'turn-signal', key: 'signal-late:' + it.id, severity: 'minor', cooldown: 4, x: car.x, y: car.y,
              title: 'Indicator too late', titleJa: '合図が遅い',
              what: `You only started signalling ${Math.round(st.blinkDist)} m before the junction.`,
              why: 'The signal must start 30 m before the turning point (施行令第21条). Signalling as you turn gives following drivers no time to react.',
              tip: 'Signal as soon as you decide to turn — before you start braking.',
            });
          } else {
            this.praise('signal:' + it.id, `Good: ${word} indicator on ${Math.round(st.blinkDist)} m before the turn`);
          }
          // turning at walking pace
          if (this.on('turn-signal') && st.maxTurnSpeed * KMH > 22) {
            this.flag({
              rule: 'turn-signal', key: 'turn-speed:' + it.id, severity: 'minor', cooldown: 4, x: car.x, y: car.y,
              title: 'Turned too fast', titleJa: '右左折時の徐行違反',
              what: `You turned at about ${Math.round(st.maxTurnSpeed * KMH)} km/h.`,
              why: 'When turning left or right at a junction you must slow right down (徐行) — roughly 10 km/h — in case pedestrians or bicycles are crossing (第34条).',
              tip: 'Brake before the turn, then steer.',
            });
          }
          car.blinker = 0; this.blinkSince = null;      // auto-cancel when the wheel returns, like a real car
        } else if (!turn && car.blinker !== 0 && Math.abs(dh) < 0.2) {
          // left on after going straight: gentle reminder only (no penalty)
        }
        st.turning = false;
      }
    }
  }

  // ------------------------------------------------------------------ speed limits

  _speed(P) {
    const { car, ra } = P;
    let limit = this.route.speedLimit || null, src = 'the road\'s limit', kind = 'general';
    for (const z of this.world.zones) {
      if (z.rule !== 'speed-zone') continue;
      const q = this.world.roadAt(car.x, car.y, car.heading);
      if (!q || q.road.id !== z.road) continue;
      const along = ra.road.id === z.road ? ra.s : q.s;
      if (along >= z.sMin && along <= z.sMax && Math.cos(angleDiff(car.heading, z.frame.heading)) > 0.3) {
        limit = z.limit; kind = z.kind || 'limit';
        src = kind === 'school' ? 'the school-zone limit' : kind === 'zone30' ? 'the Zone 30 limit' : 'the posted limit';
        this.speedZone = z;
        break;
      }
    }
    this.speedLimitNow = limit; this.speedSource = src;
    if (!limit) return;
    const over = P.kmh - limit;
    const st = this.st.speed || (this.st.speed = { t: 0, peak: 0 });
    if (over > 3 && P.speed > 0) { st.t += P.dt; st.peak = Math.max(st.peak, P.kmh); } else { st.t = Math.max(0, st.t - P.dt); if (over < -5) st.peak = 0; }
    if (st.t > 1.2) {
      st.t = 0;
      const peak = Math.round(st.peak);
      const sev = over >= 15 ? 'major' : 'minor';
      this.flag({
        rule: 'speed-limit', key: 'speed:' + (kind) + ':' + limit, severity: sev, cooldown: 7, x: car.x, y: car.y,
        title: kind === 'school' ? 'Speeding in a school zone' : kind === 'zone30' ? 'Speeding in a Zone 30 area' : 'Over the speed limit',
        titleJa: '速度超過',
        what: `You reached ${peak} km/h where ${src} is ${limit} km/h.`,
        why: kind === 'general'
          ? 'Never exceed the posted maximum speed (第22条). Posted limits are upper limits — slow down further when it is busy or visibility is poor.'
          : 'School zones and Zone 30 areas exist because children and cyclists share the street. At 30 km/h a car stops in about 13 m; at 50 km/h it needs about 27 m (第22条・第70条).',
        tip: `Ease off early; the limit applies from the sign until the "end of restriction" sign.`,
      });
      st.peak = 0;
    }
  }

  _pedGap(P) {
    const { car } = P;
    this.world.decorPeds.forEach((w, i) => {
      const d = Math.hypot(w.x - car.x, w.y - car.y);
      if (d < 3.1 && P.speed * KMH > 16) {
        this.flag({
          rule: 'narrow-street', key: 'pedgap:' + i, severity: 'minor', cooldown: 20, x: car.x, y: car.y,
          title: 'Passed a pedestrian too fast and too close', titleJa: '歩行者の側方通過',
          what: `You passed a pedestrian ${(d - 0.9).toFixed(1)} m away at ${Math.round(P.kmh)} km/h.`,
          why: 'On narrow streets without pavements you must keep a safe gap from pedestrians, or slow right down (徐行) if you cannot (第70条 安全運転義務).',
          tip: 'Ease off to walking pace and give people room — they may step sideways.',
        });
      }
    });
  }

  // ------------------------------------------------------------------ zone rules

  _stopSign(z, P) {
    const { st, rel, crossed } = this._atLine(z, P);
    this._trackStop(st, rel, P);
    if (st.prevRel < -4 && st.armed) st.armed = false;
    if (crossed) {
      const sp = P.kmh;
      st.crossAt = this.time;
      if (st.stopT < 0.01) {
        this.flag({
          rule: 'stop-sign', key: 'stop:' + z.id, severity: 'major', x: P.front.x, y: P.front.y,
          title: sp < 8 ? 'Rolling stop — you must stop completely' : 'You drove through a stop sign', titleJa: '一時停止違反',
          what: `You crossed the stop line at ${Math.round(sp)} km/h without stopping.`,
          why: 'At a 止まれ sign you must bring the car to a complete stop — wheels not turning — just before the white line, not merely slow down (第43条). "Rolling stops" are the most-enforced violation in Japan.',
          tip: 'Brake early so you stop with the front bumper just behind the line, count "one-two-three" while you look right, left, right, then go.',
        });
      } else if (st.stopT < 1.0) {
        this.flag({
          rule: 'stop-sign', key: 'stop-brief:' + z.id, severity: 'minor', x: P.front.x, y: P.front.y,
          title: 'Stop too brief', titleJa: '一時停止が短い',
          what: `You were stopped for only ${st.stopT.toFixed(1)} s before moving off.`,
          why: 'The stop is only worth anything if you use it to look. A flicker of a stop can be judged as not stopping at all — hold the stop for about a second or more while you check both directions.',
          tip: 'Count "one-two-three" with your foot on the brake.',
        });
      } else {
        this.stats.stops++;
        this.praise('stop:' + z.id, `Good stop — ${st.stopT.toFixed(1)} s at the line`);
      }
      st.stopT = 0;
    }
    // entering the junction: yield to the priority road
    if (z.yield && z.center) {
      const d = Math.hypot(P.car.x - z.center.x, P.car.y - z.center.y);
      const inside = d < z.center.r;
      if (inside && !st.inside) {
        st.inside = true;
        const hits = this._npcsConflict(z.yield, z.center, z.center.r, 3.0);
        if (hits.length) {
          const h = hits[0];
          this.flag({
            rule: 'stop-sign', key: 'stop-yield:' + z.id, severity: 'major', x: P.car.x, y: P.car.y,
            title: 'Failed to give way after stopping', titleJa: '優先道路通行車妨害',
            what: h.inside ? 'You drove out while a vehicle was already in the junction.' : `You pulled out with a vehicle only ${h.eta.toFixed(1)} s from the junction on the road you were entering.`,
            why: 'Stopping is not enough. After a 止まれ stop you must give way to traffic on the road you are joining and only go when you will not make anyone brake or swerve (第36条・第43条). Interfering with traffic on a priority road is 優先道路通行車妨害.',
            tip: 'Wait for a gap you can cross comfortably — about 5 seconds clear in both directions.',
          });
        } else if (st.stopT >= 0 && this._lastGap(z)) this.praise('gap:' + z.id, 'Good: you waited for a safe gap');
      }
      if (!inside && st.inside && d > z.center.r + 3) st.inside = false;
    }
    if (rel < -6 && st.prevRel != null && st.prevRel < -6) st.stopT = 0;
  }
  _lastGap() { return false; }

  _signal(z, P) {
    const { st, rel, crossed } = this._atLine(z, P);
    const state = this.world.signalState(z.controller, z.group);
    // remember what the player had to work with the moment the light turned yellow
    if (state === 'Y' && st.lastState !== 'Y' && rel < 0) st.yellowOnset = { dist: -rel, speed: Math.max(0, P.speed) };
    if (state !== 'Y') { /* keep until the next yellow */ }
    st.lastState = state;
    if (!crossed) return;
    const x = P.front.x, y = P.front.y;
    if (state === 'R') {
      this.flag({
        rule: 'traffic-signal', key: 'red:' + z.id, severity: 'critical', x, y,
        title: 'Ran a red light', titleJa: '信号無視（赤）',
        what: `You crossed the stop line at ${Math.round(P.kmh)} km/h while the signal was red.`,
        why: 'Red means stop at the stop line. In Japan you may not turn left or right on red either — only a green arrow allows a turn while the main light is red (第7条, 施行令第2条). Running a red is one of the most dangerous violations because cross-traffic is already moving.',
        tip: 'When the light turns yellow, brake at once unless you are too close to stop safely.',
      });
    } else if (state === 'Y') {
      const on = st.yellowOnset;
      const v = on ? on.speed : Math.max(0, P.speed);
      const dist = on ? on.dist : 0;
      const stopDist = v * 0.5 + (v * v) / (2 * 5.0);
      if (on && dist > stopDist + 0.8) {
        this.flag({
          rule: 'traffic-signal', key: 'yellow:' + z.id, severity: 'major', x, y,
          title: 'Went through yellow when you could have stopped', titleJa: '黄信号無視',
          what: `The light turned yellow when you were ${Math.round(dist)} m from the line at ${Math.round(v * KMH)} km/h — you needed only about ${Math.round(stopDist)} m to stop — but you kept going.`,
          why: 'Yellow does NOT mean "hurry up". It means stop at the line, unless you are so close that stopping would be unsafe (施行令第2条1項). If you can stop comfortably, you must.',
          tip: 'Treat a stale green as a yellow-in-waiting: cover the brake as you approach the line.',
        });
      } else this.praise('yellow:' + z.id, 'Correct: too close to stop safely, so you continued through the yellow');
    } else if (state === 'G') {
      this.praise('green:' + z.id, 'Good: crossed on green');
    }
  }

  _rightOfWay(z, P) {
    const { st, rel, crossed } = this._atLine(z, P);
    const x = P.front.x, y = P.front.y;
    const mode = z.mode || 'entry';
    const reason = z.reason || 'left-priority';
    const text = {
      'wide-road': {
        title: 'Failed to give way to the wider road', titleJa: '幅員が明らかに広い道路の車両妨害',
        why: 'At a junction without signals or signs, the vehicle on the clearly wider road has priority; you must slow down (徐行) and give way (第36条2項).',
        tip: 'Look for the road width, the centre line and the 優先道路 sign: the road with a centre line usually has priority.',
      },
      'left-priority': {
        title: 'Failed to give way to the vehicle from your left', titleJa: '左方優先違反',
        why: 'At an equal junction with no signs or signals the vehicle approaching from your LEFT has priority (左方優先, 第36条1項1号).',
        tip: 'Left has priority: check left first, wait, then go.',
      },
      'right-turn': {
        title: 'Right turn cut across oncoming traffic', titleJa: '右折車の妨害',
        why: 'A vehicle turning right must give way to oncoming vehicles going straight or turning left (第37条), even if you were first into the junction.',
        tip: 'Wait inside the junction by the centre until the oncoming lane is clear; do not force it.',
      },
    }[reason];
    if (mode === 'entry') {
      if (crossed) {
        if (z.requireSlow && P.kmh > 12) {
          this.flag({
            rule: 'right-of-way', key: 'slow:' + z.id, severity: 'minor', x, y,
            title: 'Entered a blind junction too fast', titleJa: '徐行義務違反',
            what: `You entered at ${Math.round(P.kmh)} km/h; you must be able to stop at once (about 10 km/h).`,
            why: 'At a junction without signals where you cannot see across — or when the other road has priority — you must slow right down (徐行) (第42条・第36条3項).',
            tip: 'Brake before the junction so you can stop within a car length.',
          });
        }
        const hits = this._npcsConflict(z.yieldTo, z.center, z.center.r, z.eta ?? 3.0);
        if (hits.length) {
          const h = hits[0];
          this.flag({
            rule: 'right-of-way', key: 'yield:' + z.id, severity: 'major', x, y,
            title: text.title, titleJa: text.titleJa,
            what: h.inside ? 'A vehicle with priority was already in the junction when you entered.' : `A vehicle with priority was only ${h.eta.toFixed(1)} s from the junction when you entered.`,
            why: text.why, tip: text.tip,
          });
        } else if (this.world.npcs.some((n) => z.yieldTo && z.yieldTo.includes(n.group)) || st.sawTraffic) {
          this.praise('rowok:' + z.id, 'Good: you gave way and went when it was clear');
        }
      }
      // remember traffic seen while approaching (used for praise)
      if (rel < 0 && rel > -30 && this.world.npcs.some((n) => z.yieldTo && z.yieldTo.includes(n.group))) st.sawTraffic = true;
    } else if (mode === 'turn-right') {
      // judge at the moment the car starts to swing right inside the junction
      const d = Math.hypot(P.car.x - z.center.x, P.car.y - z.center.y);
      const inside = d < z.center.r;
      if (inside && !st.inside) { st.inside = true; st.h0 = P.car.heading; st.judged = false; }
      if (!inside && st.inside && d > z.center.r + 2) { st.inside = false; }
      if (st.inside && !st.judged && angleDiff(P.car.heading, st.h0) > 0.35) {
        st.judged = true;
        const hits = this._npcsConflict(z.yieldTo, z.center, z.center.r * 0.9, z.eta ?? 3.0);
        if (hits.length) {
          const h = hits[0];
          this.flag({
            rule: 'right-of-way', key: 'yield:' + z.id, severity: 'major', x: P.car.x, y: P.car.y,
            title: text.title, titleJa: text.titleJa,
            what: h.inside ? 'You turned right while an oncoming vehicle was already in the junction.' : `You turned right with an oncoming vehicle only ${h.eta.toFixed(1)} s away.`,
            why: text.why, tip: text.tip,
          });
        } else this.praise('rt:' + z.id, 'Good: right turn made when oncoming traffic was clear');
      }
    }
  }

  _crosswalk(z, P) {
    const st = this._zoneState(z);
    const b = z.box;
    const peds = this.world.peds.filter((p) => p.crosswalk === z.id && !p.down);
    const aboutTo = (p) => p.state === 'crossing' || (p.state === 'waiting' && (!p.controller || this.world.signalState(p.controller, z.pedGroup) === 'W'));
    const poly = carPoly(P.car);
    const box = boxCorners(b.cx, b.cy, b.heading, b.hl, b.hw);
    const overlap = !!satPolys(poly, box);
    const car = P.car;
    const relLine = (P.front.x - z.frame.x) * z.frame.f.x + (P.front.y - z.frame.y) * z.frame.f.y;

    if (overlap && !st.inside) {
      st.inside = true; st.enterT = this.time;
      const waiting = peds.filter((p) => aboutTo(p));
      if (waiting.length && P.speed > 0.3) {
        const crossing = waiting.some((p) => p.state === 'crossing');
        const kid = waiting.some((p) => p.kind === 'child');
        const isSignal = !!z.pedGroup;
        this.flag({
          rule: this.on('crosswalk') ? 'crosswalk' : 'traffic-signal', key: 'crosswalk:' + z.id, severity: 'major', x: P.front.x, y: P.front.y,
          title: isSignal ? 'Turned across pedestrians on the crossing' : (crossing ? 'Did not stop for a pedestrian on the crossing' : 'Did not stop for a pedestrian about to cross'),
          titleJa: '横断歩行者等妨害',
          what: crossing
            ? `You drove onto the crossing at ${Math.round(P.kmh)} km/h while ${kid ? 'a child' : 'a pedestrian'} was crossing.`
            : `You drove onto the crossing at ${Math.round(P.kmh)} km/h while ${kid ? 'a child' : 'a pedestrian'} was waiting to cross.`,
          why: isSignal
            ? 'On a green light, vehicles turning left or right must still give way to pedestrians crossing on their green (第38条). Pedestrians on the crossing always win.'
            : 'Pedestrians have absolute priority on a 横断歩道. If someone is crossing OR clearly about to cross you must stop before the stop line and wait until they are across (第38条1項). This applies even if they are on the far half of the road.',
          tip: 'Approach every crossing ready to stop. If someone is at the kerb, brake early and stop before the line — they will usually wait for you.',
        });
      } else if (peds.some((p) => p.state === 'done' || p.state === 'crossing')) {
        // fine
      }
    }
    if (!overlap && st.inside) {
      st.inside = false;
      if (peds.length && !st.praised && peds.every((p) => p.state === 'done' || p.state === 'hidden')) {
        // passed after the pedestrian was clear — good if we had stopped
        if (st.stopped) { st.praised = true; this.praise('cw:' + z.id, 'Good: you stopped and let the pedestrian cross'); }
      }
    }
    // stopped before the line for a pedestrian (for praise)
    if (peds.some(aboutTo) && Math.abs(P.speed) < 0.3 && relLine < 0.5 && relLine > -9 && this._rel(z, P).aligned) st.stopped = true;
    // stopped ON the crossing
    if (overlap && Math.abs(P.speed) < 0.2) {
      st.onT = (st.onT || 0) + P.dt;
      if (st.onT > 2.0) {
        this.flag({
          rule: this.on('crosswalk') ? 'crosswalk' : 'traffic-signal', key: 'oncw:' + z.id, severity: 'minor', x: P.front.x, y: P.front.y, cooldown: 12,
          title: 'Stopped on the pedestrian crossing', titleJa: '横断歩道上の停止',
          what: 'You stopped with the car on the zebra stripes.',
          why: 'Stopping or parking on a pedestrian crossing is prohibited (第44条) — it forces pedestrians to walk around the car, often into traffic.',
          tip: 'Stop behind the stop line, before the first stripe.',
        });
        st.onT = 0;
      }
    } else st.onT = 0;
    // approaching too fast to stop
    if (!overlap && relLine < -2 && relLine > -22 && P.speed > 5 && this._rel(z, P).aligned && Math.abs(this._rel(z, P).lat) < z.frame.road.half + 2) {
      const need = P.speed * 0.4 + (P.speed * P.speed) / (2 * 5.5);
      if (peds.some(aboutTo) && need > -relLine - 1.0 && !st.fastFlagged) {
        st.fastFlagged = true;
        this.flag({
          rule: this.on('crosswalk') ? 'crosswalk' : 'traffic-signal', key: 'cwfast:' + z.id, severity: 'minor', x: P.front.x, y: P.front.y, cooldown: 15,
          title: 'Too fast to stop for the crossing', titleJa: '横断歩道の接近速度',
          what: `You approached the crossing at ${Math.round(P.kmh)} km/h with a pedestrian about to cross — you could not have stopped in time.`,
          why: 'When approaching a crossing you must go slowly enough to stop before it if anyone might cross (第38条1項).',
          tip: 'Lift off as soon as you see the blue crossing sign or the painted diamond.',
        });
      }
    }
    if (relLine < -30) { st.fastFlagged = false; }
  }

  _levelCrossing(z, P) {
    const { st, rel, crossed } = this._atLine(z, P);
    const cr = z.crossing;
    this._trackStop(st, rel, P, -7.0, 0.4);
    if (crossed) {
      const x = P.front.x, y = P.front.y;
      if (cr.alarm || cr.barrier > 0.05) {
        this.flag({
          rule: 'level-crossing', key: 'lc-alarm:' + z.id, severity: 'critical', x, y,
          title: 'Entered a crossing while the alarm was sounding', titleJa: '踏切への進入禁止',
          what: 'You drove across the stop line while the warning bell/lights were on or the barrier was moving.',
          why: 'When the alarm sounds or the barrier is down or coming down you must not enter the crossing, even if you cannot see the train (第33条2項). Trains need hundreds of metres to stop.',
          tip: 'If the alarm starts while you are stopped, stay stopped until the barrier is fully up and the lights are off.',
        });
      } else if (st.stopT < 0.01) {
        this.flag({
          rule: 'level-crossing', key: 'lc-stop:' + z.id, severity: 'major', x, y,
          title: 'Did not stop at the railway crossing', titleJa: '踏切不停止',
          what: `You crossed the stop line at ${Math.round(P.kmh)} km/h without stopping.`,
          why: 'You must stop just before every level crossing — even with the barrier up and no train visible — and check that it is safe before crossing (第33条1項). Only a crossing with its own traffic signal showing green can be passed without stopping.',
          tip: 'Stop with the bumper behind the line, look left and right (and listen), then cross.',
        });
      } else if (st.stopT < 1.0) {
        this.flag({
          rule: 'level-crossing', key: 'lc-brief:' + z.id, severity: 'minor', x, y,
          title: 'Stop too short to check for trains', titleJa: '踏切 安全確認不足',
          what: `You stopped for only ${st.stopT.toFixed(1)} s.`,
          why: 'The stop exists so you can look and listen both ways before crossing (第33条1項). Take a moment — trains can come from either direction on each track.',
          tip: 'Look left, right, left again; roll the window down so you can hear.',
        });
      } else {
        this.stats.stops++;
        this.praise('lc:' + z.id, `Good: full stop and check at the crossing (${st.stopT.toFixed(1)} s)`);
      }
      // exit must be clear
      if (z.exitCheck !== false) {
        const fr = cr.frame;
        const far = { x: cr.center.x + fr.f.x * (cr.along + 6), y: cr.center.y + fr.f.y * (cr.along + 6) };
        const blocked = this.world.npcs.some((n) => Math.hypot(n.x - far.x, n.y - far.y) < 6 + 2 && n.speed < 1.2 && Math.abs((n.x - far.x) * fr.l.x + (n.y - far.y) * fr.l.y) < 3);
        if (blocked) {
          this.flag({
            rule: 'level-crossing', key: 'lc-exit:' + z.id, severity: 'major', x, y,
            title: 'Entered the crossing with no room to get out', titleJa: '踏切 進入不可',
            what: 'There was a queue of vehicles right beyond the crossing and you drove onto the tracks anyway.',
            why: 'Do not enter a level crossing if the traffic ahead means you could be stuck on the tracks (第33条3項).',
            tip: 'Wait behind the line until there is a full car length of clear road on the far side.',
          });
        }
      }
      st.stopT = 0;
    }
  }

  _noEntry(z, P) {
    const { st, crossed } = this._atLine(z, P);
    if (crossed) {
      this.flag({
        rule: 'one-way', key: 'noentry:' + z.id, severity: 'critical', x: P.front.x, y: P.front.y,
        title: 'Entered a no-entry road', titleJa: '車両進入禁止',
        what: 'You drove past the red "no vehicle entry" sign.',
        why: 'The red disc with a white bar (車両進入禁止) means no vehicle may enter from this side — it marks the exit end of a one-way street (第8条).',
        tip: 'Find the end of the street that shows the blue one-way arrow.',
      });
    }
  }

  _narrowYield(z, P) {
    const { st, rel, crossed } = this._atLine(z, P);
    this._trackStop(st, rel, P, -14, 0.4);
    if (!crossed) return;
    if (z.role === 'player-yields') {
      const fr = z.frame;
      const hits = this.world.npcs.filter((n) => {
        if (z.group && n.group !== z.group) return false;
        const rx = n.x - fr.x, ry = n.y - fr.y;
        const along = rx * fr.f.x + ry * fr.f.y;
        const lat = Math.abs(rx * fr.l.x + ry * fr.l.y);
        return lat < 4 && along > -2 && along < (z.len || 6) + (z.lookAhead ?? 24);
      });
      if (hits.length) {
        this.flag({
          rule: 'narrow-street', key: 'narrow:' + z.id, severity: 'major', x: P.front.x, y: P.front.y,
          title: z.reason === 'uphill' ? 'Downhill driver should have waited' : 'You had the obstacle — you should have waited',
          titleJa: '狭い道での行き違い',
          what: `There was ${z.obstacle || 'a parked vehicle'} on YOUR side of the street, but you pulled out around it while a car was coming the other way.`,
          why: 'On a narrow street the driver whose side is blocked must stop or slow before the obstacle and let oncoming traffic pass first (交通の方法に関する教則). Forcing through leaves neither car room and can cause a collision or a standoff.',
          tip: 'Stop a car-length before the obstacle, flash your lights or wave the other driver through, then go.',
        });
      } else if (st.stopT > 0.4) {
        this.praise('narrow:' + z.id, 'Good: you waited for the oncoming car, then passed');
      } else {
        this.praise('narrow:' + z.id, 'Good: no oncoming traffic, so you passed the obstacle safely');
      }
    }
  }
}
