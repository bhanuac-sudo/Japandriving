// physics.js — car movement (kinematic bicycle model) and collision detection.
// Input contract (shared by keyboard and touch): { throttle 0..1, brake 0..1, steer -1..1 }
// steer: -1 = full left, +1 = full right.

import { clamp, approach, boxCorners, satPolys, fwd, KMH } from './util.js';

export const CAR = {
  length: 4.3,
  width: 1.75,
  wheelbase: 2.6,
  maxSteer: 0.62,        // rad at standstill (~35 deg)
  accel: 3.8,            // m/s^2 at full throttle from rest
  brakeDecel: 8.0,       // m/s^2 at full brake (~0.8 g)
  reverseMax: 3.0,       // m/s
  defaultTopSpeed: 70 / KMH,
};

export function createCar(x = 0, y = 0, heading = -Math.PI / 2) {
  return {
    x, y, heading,
    speed: 0,            // signed, m/s (negative = reversing)
    steerCmd: 0,         // smoothed driver input (-1..1)
    steerAngle: 0,       // front wheel angle, rad
    throttle: 0,         // smoothed pedal 0..1
    brake: 0,            // smoothed pedal 0..1
    brakeHold: 0,        // seconds stopped with brake held (arms reverse gear)
    blinker: 0,          // -1 left, 0 off, +1 right
    odometer: 0,         // metres travelled (absolute)
    topSpeed: CAR.defaultTopSpeed,
    yawRate: 0,
    wrecked: false,
  };
}

/** Maximum steering angle shrinks with speed so the car stays drivable. */
export function maxSteerAt(speed) {
  const v = Math.abs(speed);
  return CAR.maxSteer / (1 + (v / 7) * (v / 7));
}

/**
 * Advance the car by dt seconds.
 * Acceleration curve: pedal ramps in (0 -> 1 in ~0.6 s), thrust tapers as speed approaches
 * top speed, releasing the pedal coasts (rolling resistance + drag + mild engine braking),
 * so the car never stops instantly.
 */
export function stepCar(car, input, dt) {
  if (car.wrecked) { car.speed = approach(car.speed, 0, 12 * dt); return; }
  const inThrottle = clamp(input.throttle || 0, 0, 1);
  const inBrake = clamp(input.brake || 0, 0, 1);
  const inSteer = clamp(input.steer || 0, -1, 1);

  // Pedals ramp so the response feels progressive rather than on/off.
  car.throttle = approach(car.throttle, inThrottle, (inThrottle > car.throttle ? 1.7 : 4.5) * dt);
  car.brake = approach(car.brake, inBrake, (inBrake > car.brake ? 7 : 9) * dt);

  let v = car.speed;
  if (v >= 0) {
    let a = 0;
    a += car.throttle * CAR.accel * Math.max(0, 1 - v / car.topSpeed);
    a -= 0.25 + 0.0035 * v * v;                    // rolling resistance + drag
    if (car.throttle < 0.05) a -= 0.55;            // engine braking while coasting
    a -= car.brake * CAR.brakeDecel;
    const wasPositive = v > 0;
    v += a * dt;
    if (wasPositive && v < 0 && car.throttle < 0.05) v = 0; // coast/brake never flips to reverse by itself
    if (v < 0 && car.throttle >= 0.05) v = 0;
  }
  // Reverse gear: hold the brake while stopped for a moment.
  const stopped = Math.abs(v) < 0.08;
  if (stopped && car.brake > 0.5 && car.throttle < 0.05) car.brakeHold += dt; else if (!stopped || car.brake < 0.2) car.brakeHold = 0;
  if (v <= 0.08 && car.brakeHold > 0.45 && car.brake > 0.5) {
    v = Math.max(v - 2.2 * dt, -CAR.reverseMax);
  } else if (v < 0) {
    // leave reverse: drift back to 0, brake harder with throttle
    v = Math.min(0, v + (car.throttle > 0.05 ? 6 : 3.5) * dt);
  }
  car.speed = v;

  // Steering: driver input smooths toward target, wheel angle shrinks with speed.
  car.steerCmd = approach(car.steerCmd, inSteer, (Math.abs(inSteer) > Math.abs(car.steerCmd) ? 3.2 : 5.5) * dt);
  const target = car.steerCmd * maxSteerAt(v);
  car.steerAngle = approach(car.steerAngle, target, 2.6 * dt);

  const yaw = (v / CAR.wheelbase) * Math.tan(car.steerAngle);
  car.yawRate = yaw;
  car.heading += yaw * dt;
  const f = fwd(car.heading);
  car.x += f.x * v * dt;
  car.y += f.y * v * dt;
  car.odometer += Math.abs(v) * dt;
}

export function carPoly(car, grow = 0) {
  return boxCorners(car.x, car.y, car.heading, CAR.length / 2 + grow, CAR.width / 2 + grow);
}
export function carFront(car, extra = 0) {
  const f = fwd(car.heading);
  const d = CAR.length / 2 + extra;
  return { x: car.x + f.x * d, y: car.y + f.y * d };
}
export function carRear(car) {
  const f = fwd(car.heading);
  const d = CAR.length / 2;
  return { x: car.x - f.x * d, y: car.y - f.y * d };
}

/**
 * Resolve a car against static solids (each {poly, bbox}). Returns the strongest impact
 * speed (m/s) this step, or 0. Pushes the car out of the solid and bounces it back.
 */
export function collideStatic(car, solids) {
  let impact = 0;
  const r = CAR.length;
  for (const s of solids) {
    if (car.x < s.bbox[0] - r || car.x > s.bbox[2] + r || car.y < s.bbox[1] - r || car.y > s.bbox[3] + r) continue;
    const mtv = satPolys(carPoly(car), s.poly);
    if (!mtv) continue;
    car.x += mtv.x; car.y += mtv.y;
    const nlen = Math.hypot(mtv.x, mtv.y) || 1;
    const f = fwd(car.heading);
    const closing = -(f.x * mtv.x + f.y * mtv.y) / nlen * car.speed;
    if (closing > 0) {
      impact = Math.max(impact, Math.abs(car.speed));
      car.speed *= -0.2;
    } else {
      impact = Math.max(impact, 0.01);
    }
  }
  return impact;
}

/** Car vs another oriented box (NPC / barrier arm). Returns impact speed or 0. */
export function collideBox(car, poly, hardness = 0.25) {
  const mtv = satPolys(carPoly(car), poly);
  if (!mtv) return 0;
  car.x += mtv.x * 0.6; car.y += mtv.y * 0.6;
  const impact = Math.abs(car.speed);
  car.speed *= -hardness;
  return Math.max(impact, 0.01);
}
