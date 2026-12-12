// quiz.js — sign-quiz mode.
// A straight road is generated with a series of signs. Each sign fades into view ~80 m ahead and
// the player must REACT correctly before reaching it (actually stop, or slow to the right speed).
// Score per sign = correct response (50) + anticipation (30, how early you started reacting)
// + smoothness (20, no panic braking).

import { mulberry32, KMH, clamp } from './util.js';
import { SIGNS } from './signs.js';

const SPACING = 150;
const VISIBLE = 85;     // m: the sign "appears" this far ahead

// question templates: reaction expected at the evaluation line
const POOL = [
  { sign: 'stop', expect: 'stop', lead: 0, weight: 3 },
  { sign: 'slow', expect: 'speed', value: 10, lead: 0, weight: 1 },
  { sign: 'speed', params: { limit: 30 }, expect: 'speed', value: 30, lead: 0, weight: 2 },
  { sign: 'speed', params: { limit: 40 }, expect: 'speed', value: 40, lead: 0, weight: 1 },
  { sign: 'speed', params: { limit: 20 }, expect: 'speed', value: 20, lead: 0, weight: 1 },
  { sign: 'zone30', expect: 'speed', value: 30, lead: 0, weight: 1 },
  { sign: 'crosswalk', expect: 'speed', value: 30, lead: 14, weight: 2, zebra: true },
  { sign: 'school-ahead', expect: 'speed', value: 30, lead: 25, weight: 1 },
  { sign: 'railway', expect: 'stop', lead: 28, weight: 2, crossing: true },
  { sign: 'narrow-road', expect: 'speed', value: 30, lead: 15, weight: 1 },
];

export function buildQuizRoute(seed = Date.now() % 100000, count = 8) {
  const rng = mulberry32(seed);
  const bag = [];
  POOL.forEach((q) => { for (let i = 0; i < q.weight; i++) bag.push(q); });
  const picks = [];
  let last = null;
  while (picks.length < count) {
    const q = bag[Math.floor(rng() * bag.length)];
    if (q === last) continue;
    picks.push(q); last = q;
  }
  const len = 110 + count * SPACING + 60;
  const route = {
    id: 'quiz', title: 'Sign Quiz', titleJa: '標識クイズ', seed, speedLimit: 60, topSpeedKmh: 70,
    newRules: [], rules: ['keep-left'],
    start: { pos: { road: 'Q', s: 6, dir: 1, lat: 'lane' } },
    roads: [{ id: 'Q', p1: [0, 0], p2: [0, -len], width: 6.6, center: 'yellow', name: 'Quiz road', sidewalk: 2 }],
    waypoints: [{ pos: [0, -(len - 6)], r: 10, hint: 'Drive on — react to each sign' }],
    signs: [], marks: [], zones: [], quizItems: [],
  };
  picks.forEach((q, i) => {
    const sSign = 100 + i * SPACING;
    const sEval = sSign + q.lead;
    route.signs.push({ type: q.sign, road: 'Q', s: sSign, dir: 1, params: q.params || {}, size: 2.9, hidden: true, q: i });
    // painted line at the evaluation point (stop line / crossing)
    const y = -sEval;
    if (q.expect === 'stop' || q.zebra || q.crossing) {
      route.marks.push({ type: 'stopLine', a: { x: 0, y }, b: { x: -3.3, y }, w: 0.5 });
    }
    if (q.zebra) route.marks.push({ type: 'crosswalk', cx: 0, cy: y - 2.4, heading: -Math.PI / 2, depth: 3.6, width: 6.6 });
    if (q.sign === 'stop') route.marks.push({ type: 'text', text: '止まれ', x: -1.65, y: y + 5, heading: -Math.PI / 2, size: 3.3 });
    route.quizItems.push({ index: i, sign: q.sign, expect: q.expect, value: q.value || 0, sSign, sEval, y, params: q.params || {} });
  });
  return route;
}

export class QuizRun {
  constructor(route) {
    this.route = route;
    this.items = route.quizItems.map((q) => ({ ...q, state: 'idle', result: null, track: { v0: null, reactDist: null, maxDecel: 0, vPrev: null, stopT: 0, minSpeed: 99 } }));
    this.done = false;
    this.score = 0;
  }

  /** `car` world position: heading north so progress s = -y. */
  update(dt, car, world) {
    const s = -car.y;
    const v = car.speed;
    for (const it of this.items) {
      const dist = it.sEval - s;
      const sign = world.signs.find((g) => g.q === it.index);
      if (sign) sign.alpha = clamp((VISIBLE - (it.sSign - s)) / 12, 0, 1);
      if (it.state === 'done') continue;
      const tr = it.track;
      if (it.state === 'idle' && it.sSign - s < VISIBLE) {
        it.state = 'active'; tr.v0 = v; tr.vPrev = v;
        tr.vMax = v;
      }
      if (it.state !== 'active') continue;
      tr.vMax = Math.max(tr.vMax, v);
      const decel = (tr.vPrev - v) / dt;
      tr.maxDecel = Math.max(tr.maxDecel, decel);
      tr.vPrev = v;
      // anticipation: first moment speed fell 4 km/h under the speed we had when the sign appeared
      if (tr.reactDist == null && tr.v0 - v > 4 / KMH) tr.reactDist = Math.max(0, it.sSign - s);
      if (it.expect === 'stop') {
        if (Math.abs(v) < 0.3 && dist > -0.4 && dist < 6.5) tr.stopT += dt;
      }
      tr.minSpeed = Math.min(tr.minSpeed, Math.abs(v));
      // judged when the front bumper reaches the evaluation line
      const front = s + 2.15;
      if (front >= it.sEval - (it.expect === 'stop' ? 0 : 0)) this._judge(it, v, front);
    }
    if (this.items.every((i) => i.state === 'done')) {
      this.done = true;
      this.score = this.items.reduce((a, b) => a + b.result.total, 0) / this.items.length;
    }
  }

  _judge(it, v, front) {
    const tr = it.track;
    it.state = 'done';
    const kmh = Math.abs(v) * KMH;
    let correct = false, detail = '';
    if (it.expect === 'stop') {
      correct = tr.stopT >= 0.8;
      detail = correct ? `Stopped for ${tr.stopT.toFixed(1)} s before the line.` : (kmh < 2 ? 'You stopped, but not for long enough (hold it ~1 s).' : `You drove over the line at ${Math.round(kmh)} km/h.`);
    } else {
      correct = kmh <= it.value + 2;
      detail = correct ? `${Math.round(kmh)} km/h at the sign (limit ${it.value}).` : `You were doing ${Math.round(kmh)} km/h — you needed ${it.value} km/h or less.`;
    }
    // anticipation: did you react early? If you were already slow enough there is nothing to anticipate.
    const needed = it.expect === 'stop' ? true : (tr.v0 * KMH > it.value + 2);
    let antic = 30;
    if (needed) {
      if (tr.reactDist == null) antic = 0;
      else antic = clamp((tr.reactDist - 10) / (VISIBLE - 10), 0, 1) * 30;
    }
    const smooth = 20 * clamp(1 - (tr.maxDecel - 3.5) / 4.0, 0, 1);
    const total = (correct ? 50 : 0) + (correct ? antic : antic * 0.3) + (correct ? smooth : smooth * 0.5);
    const info = SIGNS[it.sign] || {};
    it.result = {
      correct, total: Math.round(total), antic: Math.round(antic), smooth: Math.round(smooth), detail,
      signJa: info.ja, signEn: info.en, rule: info.rule, article: info.article, meaning: info.meaning,
      reactDist: tr.reactDist != null ? Math.round(tr.reactDist) : null,
    };
    this.lastResult = it.result;
  }
}
