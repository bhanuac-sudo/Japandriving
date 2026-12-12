// util.js — small math helpers shared by every module.
// World units are metres, +x = east (right on screen), +y = south (down on screen).
// Headings are radians, 0 = east, increasing clockwise on screen (so north = -PI/2).

export const TAU = Math.PI * 2;
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const deg = (d) => (d * Math.PI) / 180;
export const toDeg = (r) => (r * 180) / Math.PI;
export const KMH = 3.6; // m/s -> km/h

export function wrapAngle(a) {
  a %= TAU;
  if (a > Math.PI) a -= TAU;
  if (a < -Math.PI) a += TAU;
  return a;
}
export const angleDiff = (a, b) => wrapAngle(a - b);

export const fwd = (h) => ({ x: Math.cos(h), y: Math.sin(h) });
/** Unit vector pointing to the LEFT of a heading (driver's left, as seen on the map). */
export const leftOf = (h) => ({ x: Math.sin(h), y: -Math.cos(h) });
export const dot = (a, b) => a.x * b.x + a.y * b.y;
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Move a value toward a target by at most `step`. */
export function approach(v, target, step) {
  if (v < target) return Math.min(v + step, target);
  return Math.max(v - step, target);
}

/** Deterministic PRNG so scenarios are repeatable. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Closest point on segment ab to p. Returns {x,y,t,d} with t in [0,1]. */
export function closestOnSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax, aby = by - ay;
  const l2 = abx * abx + aby * aby;
  let t = l2 === 0 ? 0 : ((px - ax) * abx + (py - ay) * aby) / l2;
  t = clamp(t, 0, 1);
  const x = ax + abx * t, y = ay + aby * t;
  return { x, y, t, d: Math.hypot(px - x, py - y) };
}

/** Intersection of two infinite lines (p + t*d). Returns null if parallel. */
export function lineIntersect(p1, d1, p2, d2) {
  const den = d1.x * d2.y - d1.y * d2.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((p2.x - p1.x) * d2.y - (p2.y - p1.y) * d2.x) / den;
  return { x: p1.x + d1.x * t, y: p1.y + d1.y * t, t };
}

/** Oriented box helper: centre, heading, half-extents. Returns its 4 corners (clockwise). */
export function boxCorners(cx, cy, heading, hl, hw) {
  const f = fwd(heading), l = leftOf(heading);
  return [
    { x: cx + f.x * hl + l.x * hw, y: cy + f.y * hl + l.y * hw },
    { x: cx + f.x * hl - l.x * hw, y: cy + f.y * hl - l.y * hw },
    { x: cx - f.x * hl - l.x * hw, y: cy - f.y * hl - l.y * hw },
    { x: cx - f.x * hl + l.x * hw, y: cy - f.y * hl + l.y * hw },
  ];
}

/** Is point p inside an oriented box (centre c, heading h, half length hl along h, half width hw)? */
export function pointInBox(p, c, h, hl, hw) {
  const f = fwd(h), l = leftOf(h);
  const dx = p.x - c.x, dy = p.y - c.y;
  return Math.abs(dx * f.x + dy * f.y) <= hl && Math.abs(dx * l.x + dy * l.y) <= hw;
}

/** Polygon-vs-polygon SAT. Returns minimum translation vector {x,y} pushing A out of B, or null. */
export function satPolys(A, B) {
  let best = Infinity, bx = 0, by = 0;
  for (const poly of [A, B]) {
    for (let i = 0; i < poly.length; i++) {
      const p1 = poly[i], p2 = poly[(i + 1) % poly.length];
      let nx = p2.y - p1.y, ny = -(p2.x - p1.x);
      const len = Math.hypot(nx, ny);
      if (len < 1e-9) continue;
      nx /= len; ny /= len;
      let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
      for (const p of A) { const d = p.x * nx + p.y * ny; if (d < minA) minA = d; if (d > maxA) maxA = d; }
      for (const p of B) { const d = p.x * nx + p.y * ny; if (d < minB) minB = d; if (d > maxB) maxB = d; }
      const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
      if (overlap <= 0) return null;
      if (overlap < best) {
        best = overlap;
        // direction pointing from B toward A
        const ca = (minA + maxA) / 2, cb = (minB + maxB) / 2;
        const s = ca < cb ? -1 : 1;
        bx = nx * s; by = ny * s;
      }
    }
  }
  return { x: bx * best, y: by * best, depth: best };
}

export function rectToPoly(x1, y1, x2, y2) {
  return [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }];
}

/** Circle (c, r) vs polygon: returns MTV pushing the circle out of the polygon, or null. */
export function circleVsPoly(c, r, poly) {
  // Treat as polygon-vs-octagon approximation: cheap and robust enough for pedestrians.
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    pts.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
  }
  return satPolys(pts, poly);
}

export const fmtKmh = (ms) => Math.round(ms * KMH);
