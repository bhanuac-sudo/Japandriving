// tests/helpers.js — scripted "driver" used by the headless browser tests (tests/e2e.mjs).
// Imported inside the page, so it drives the real game through the same input path as a player.

import { angleDiff, KMH, fwd, clamp, wrapAngle } from '../js/util.js';
import { CAR, carFront } from '../js/physics.js';

export const DT = 1 / 120;

/** Steering/throttle that follows a lane on a road at a target speed (km/h). */
export function lanePilot(game, { road, dir = 1, lat = 'lane', speed = 30 }) {
  const w = game.world, r = w.roadById[road];
  return () => {
    const car = game.car;
    const q = w.roadAt(car.x, car.y, car.heading);
    const rr = r;
    // lateral position (left of travel direction) relative to centre line
    const c = (car.x - rr.p1.x) * rr.l.x + (car.y - rr.p1.y) * rr.l.y;
    const latNow = c * dir;
    const want = lat === 'lane' ? rr.width / 4 : lat;
    const e = want - latNow;                                // + : car is right of where we want it
    const target = rr.heading + (dir < 0 ? Math.PI : 0) - Math.atan(0.4 * e);
    const steer = clamp(2.4 * wrapAngle(target - car.heading), -1, 1);
    const v = car.speed * KMH;
    return { throttle: clamp((speed - v) * 0.15, 0, 1), brake: clamp((v - speed) * 0.2, 0, 1), steer };
  };
}

/** Speed profile that brings the front bumper to `gap` metres behind a zone line, then holds. */
export function stopProfile(game, zone, { gap = 0.7, cruise = 30, decel = 2.6 } = {}) {
  const fr = zone.frame;
  return () => {
    const car = game.car, f = carFront(car);
    const rel = (f.x - fr.x) * fr.f.x + (f.y - fr.y) * fr.f.y;
    const dist = -rel - gap;
    let vt = dist <= 0.05 ? 0 : Math.min(cruise / KMH, Math.sqrt(2 * decel * dist));
    return vt * KMH;
  };
}

/** Compose a lane pilot with a dynamic speed function. */
export function pilotWith(game, lane, speedFn) {
  const base = lanePilot(game, { ...lane, speed: 0 });
  return () => {
    const o = base();
    const target = speedFn();
    const v = game.car.speed * KMH;
    return { steer: o.steer, throttle: clamp((target - v) * 0.2, 0, 1), brake: target < 0.5 ? 1 : clamp((v - target) * 0.25, 0, 1) };
  };
}

/** Step the real game until cond() or timeout; returns elapsed game seconds. */
export function runUntil(game, maxT, cond, ctl) {
  let t = 0, first = true;
  while (t < maxT && game.mode === 'play') {
    game.controls.override = ctl ? ctl() : { throttle: 0, brake: 0, steer: 0 };
    game.step(DT, first ? null : []);   // null = drain queued key events (indicator/horn) on the first step
    first = false;
    t += DT;
    if (cond && cond()) break;
  }
  game.controls.override = null;
  return t;
}

export const viol = (game) => game.rules.violations.map((v) => `${v.rule}:${v.key}`);
export const hasViol = (game, rule, keyPart = '') => game.rules.violations.some((v) => v.rule === rule && v.key.includes(keyPart));

/** Distance of the car's front bumper beyond a zone line (negative = before it). */
export function relToZone(game, zone) {
  const f = carFront(game.car), fr = zone.frame;
  return (f.x - fr.x) * fr.f.x + (f.y - fr.y) * fr.f.y;
}

/** Any NPC (optionally of given groups) close to a point? */
export function trafficNear(game, groups, x, y, r) {
  return game.world.npcs.some((n) => (!groups || groups.includes(n.group)) && Math.hypot(n.x - x, n.y - y) < r);
}

/** Place the car on a road lane facing along it, at speed. */
export function placeOnRoad(game, road, s, dir = 1, kmh = 0, lat = 'lane') {
  const p = game.world.pos({ road, s, dir, lat });
  game.teleport(p.x, p.y, (p.heading * 180) / Math.PI, kmh);
}
// ---------------------------------------------------------------- generic "approach a zone" driver
// mode 'bad'  : cruise straight through at `kmh`.
// mode 'good' : stop at the line, wait `hold` s and until `clear()` says the way is free, then creep on.
export const approach = ({ road, startS, zone, kmh = 30, mode, hold = 1.6, clearFn = null, past = 8, maxT = 60 }) => {
  const g = window.__jd, H = { runUntil, lanePilot, stopProfile, pilotWith, placeOnRoad, relToZone, trafficNear, viol, DT };
  const z = g.world.zoneById[zone];
  H.placeOnRoad(g, road, startS, 1, mode === 'bad' ? kmh : 20);
  if (mode === 'bad') {
    H.runUntil(g, maxT, () => H.relToZone(g, z) > past, H.lanePilot(g, { road, speed: kmh }));
  } else {
    const prof = H.stopProfile(g, z, { gap: 0.8, cruise: Math.min(kmh, 25) });
    let held = 0;
    H.runUntil(g, maxT, () => H.relToZone(g, z) > past, H.pilotWith(g, { road }, () => {
      const v = prof();
      if (v === 0 && Math.abs(g.car.speed) < 0.1) held += H.DT;
      return held > hold && (!clearFn || clearFn(g, H)) ? 12 : v;
    }));
  }
  return { g, H, z };
};
export const verdict = (g, H0, rule, keyPart, mode) => {
  const bad = g.rules.violations.filter((v) => v.rule === rule && v.key.includes(keyPart));
  return { ok: mode === 'good' ? g.rules.violations.length === 0 : bad.length > 0, detail: JSON.stringify(viol(g)) };
};


export { angleDiff, KMH, fwd, clamp, CAR, carFront };

// ------------------------------------------------------------------ Guided Mode driver for tests
/**
 * Play a whole guided route with a scripted "player".
 * policy: 'oracle'  -> signals on time, waits until peekGo() says the move is legal, then presses Go (a perfect player)
 *         'eager'   -> presses Go as soon as a halting decision is reached (a careless player)
 *         'nosignal'-> like oracle but never indicates
 * Returns {done, t, fails:[titles], decisions:n}.
 */
export function playGuided(game, { policy = 'oracle', maxT = 400, minWait = 3.2, stopWhen = null } = {}) {
  const g = game.guided; const fails = []; let t = 0, lastFail = null;
  while (t < maxT && game.mode === 'play' && g.phase !== 'done') {
    const ev = [];
    const d = g.current;
    if (g.phase === 'fail') {
      if (g.failure !== lastFail) { fails.push(g.failure.title); lastFail = g.failure; }
      ev.push('retry');
    } else if (d) {
      const car = game.car;
      if (d.soft && g.prompt().near && policy !== 'nosignal' && (d.kind === 'signal-turn' || d.kind === 'roundabout-exit') && car.blinker !== d.dirV) ev.push(d.dirV === 1 ? 'indRight' : 'indLeft');
      if (d.kind === 'speed' && g.prompt().near && g.cruise * 3.6 > d.limit) ev.push('stop');
      if (d.kind === 'turn-yield' && game.car.blinker !== 1 && policy !== 'nosignal') ev.push('indRight');
      if (!d.soft && g.phase === 'hold') {
        if (policy === 'eager') { if (g.holdT > 0.05) ev.push('go'); }
        else if (g.holdT >= (d.kind === 'crossing' ? Math.max(minWait, 3.2) : minWait) && g.peekGo() === null) ev.push('go');
      } else if (!d.soft && g.phase === 'drive' && policy === 'eager' && d.holdS - g.s < 10) ev.push('go');
    }
    game.controls.override = { throttle: 0, brake: 0, steer: 0 };
    game.step(DT, ev.length ? ev : []);
    t += DT;
    if (stopWhen && stopWhen(g, game)) break;
  }
  game.controls.override = null;
  return { done: g.phase === 'done' || game.mode === 'report', t, fails, decisions: g.decisions.length, di: g.di, score: game.rules.score, viol: viol(game) };
}
