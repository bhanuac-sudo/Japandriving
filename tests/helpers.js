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
export { angleDiff, KMH, fwd, clamp, CAR, carFront };
