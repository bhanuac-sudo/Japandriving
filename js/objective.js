// objective.js — the always-visible "what should I be doing right now" panel.
//
// One model, three sources of truth:
//   Guided Mode  -> the current decision (guided.js) and how far through its steps the player is
//   Free Drive   -> the nearest upcoming rule zone ahead of the car
//   Hazards      -> pedestrians, vehicles, trains, signals actually near the car (labelled, with world
//                   positions so the renderer can pin a text label on each one)
// The model is recomputed every HUD tick; the DOM is only touched when the visible content changes.

import { KMH, clamp, angleDiff, fwd } from './util.js';
import { CAR } from './physics.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Plain-language checklist per kind of rule (free drive). `done` is evaluated against live state.
const TEMPLATES = {
  'stop-sign': { title: 'Stop sign ahead', ja: '一時停止', text: 'You must come to a COMPLETE stop at the white line, check both ways, then go only when the road you join is clear.',
    steps: [['Slow down', (c) => c.near && c.kmh <= 20], ['Stop completely at the line', (c) => c.stopped], ['Check both ways', (c) => c.stopT >= 1.2], ['Proceed when clear', (c) => c.passed]] },
  signal: { title: 'Traffic signal ahead', ja: '信号', text: 'Red or yellow: stop at the line. Green: go (give way to anyone crossing if you turn).',
    steps: [['Check the light', (c) => c.near], ['Stop if it is red or yellow', (c) => c.light === 'G' || c.stopped], ['Go only on green', (c) => c.passed]] },
  crosswalk: { title: 'Pedestrian crossing ahead', ja: '横断歩道', text: 'If anyone is crossing or about to cross, stop before the line and let them finish.',
    steps: [['Slow down', (c) => c.near && c.kmh <= 25], ['Stop if anyone is crossing', (c) => c.stopped || c.kmh <= 8], ['Go when clear', (c) => c.passed]] },
  'level-crossing': { title: 'Railway crossing ahead', ja: '踏切', text: 'Stop completely before every railway crossing, look and listen both ways, then cross without stopping on the tracks. Never enter when the alarm rings.',
    steps: [['Slow down', (c) => c.near && c.kmh <= 20], ['Stop completely', (c) => c.stopped], ['Check both ways (2 s)', (c) => c.stopT >= 2], ['Cross when clear', (c) => c.passed]] },
  'right-of-way': { title: 'Junction ahead', ja: '交差点', text: 'Slow down, work out who has priority, and go only when nothing with priority is coming.',
    steps: [['Slow down', (c) => c.near && c.kmh <= 15], ['Check who has priority', (c) => c.kmh <= 12], ['Proceed when clear', (c) => c.passed]] },
  'speed-zone': { title: 'Speed limit changes', ja: '最高速度', text: (z) => `The limit becomes ${z.limit} km/h at the sign. Slow down BEFORE you reach it.`,
    steps: [['Look at the new limit', (c) => c.near], ['Slow to the limit', (c, z) => c.kmh <= z.limit + 1], ['Keep to it', (c) => c.passed]] },
  'narrow-yield': { title: 'Narrow road', ja: '狭い道', text: 'If an obstacle is on your side, stop and let oncoming vehicles pass first.',
    steps: [['Slow down', (c) => c.near && c.kmh <= 20], ['Let oncoming traffic through', (c) => c.stopped || c.passed], ['Pass when clear', (c) => c.passed]] },
  'no-entry': { title: 'No entry', ja: '進入禁止', text: 'You may not drive past this sign from this side.', steps: [['Do not enter', (c) => !c.passed]] },
};

export class Objective {
  constructor(game) {
    this.g = game;
    this.el = document.getElementById('objective');
    this._key = '';
    this._zst = {};           // per-zone latches (free drive)
    this._doneMsg = null;     // {text, t}
    this._lastZone = null; this._lastDi = -1;
    this.model = null;
    this.hazards = [];
  }

  reset() { this._zst = {}; this._doneMsg = null; this._lastZone = null; this._lastDi = -1; this._key = ''; this.model = null; this.hazards = []; }
  show(on) { this.el.hidden = !on; document.body.classList.toggle('hasobj', on); if (!on) { this.el.innerHTML = ''; this._key = ''; } }

  // -------------------------------------------------------------- model

  update(dt) {
    const g = this.g, car = g.car, w = g.world;
    if (!w || !car) return;
    this.hazards = this._hazards(w, car);
    let m;
    if (g.quiz) m = { title: 'Sign quiz', ja: '標識クイズ', text: 'A sign appears ahead. React to it before you reach it: stop, slow down, or keep going.', steps: [], done: [] };
    else if (g.guided) m = this._guided(g.guided, car);
    else m = this._free(w, car, dt);
    // "just completed" banner stays for a few seconds
    if (this._doneMsg) { this._doneMsg.t -= dt; if (this._doneMsg.t <= 0) this._doneMsg = null; }
    m.doneMsg = this._doneMsg ? this._doneMsg.text : '';
    m.hazards = this.hazards;
    this.model = m;
    this._render(m);
  }

  _guided(gd, car) {
    const d = gd.current, p = gd.prompt();
    if (this._lastDi !== gd.di && this._lastDi >= 0) {
      const prev = gd.decisions[this._lastDi];
      if (prev && gd.attempts >= 0 && gd.phase !== 'fail') this._doneMsg = { text: `✔ Done: ${this._short(prev)}`, t: 4 };
    }
    this._lastDi = gd.di;
    if (!d || gd.phase === 'done') return { title: 'Route complete', ja: '完了', text: 'You made every decision. Drive on to the goal.', steps: [], done: [] };
    const dist = Math.max(0, d.holdS - gd.s);
    const near = dist < 120;
    const kmh = Math.abs(car.speed) * KMH;
    const steps = p.steps.filter(Boolean);
    const done = steps.map(() => false);
    const phase = gd.phase;
    if (d.soft && (d.kind === 'signal-turn' || d.kind === 'roundabout-exit')) done[0] = car.blinker === d.dirV;
    else if (d.kind === 'speed') done[0] = kmh <= d.limit + 1;
    else {
      const holding = phase === 'hold';
      const need = d.kind === 'crossing' ? 2 : 1;
      const clear = holding && gd.peekGo() === null;
      if (steps.length >= 3 && (d.kind === 'stop' || d.kind === 'crossing' || d.kind === 'junction' || d.kind === 'roundabout-entry')) {
        done[0] = holding || (near && kmh <= 20);
        done[1] = phase === 'pass' || (holding && (d.kind === 'junction' || d.kind === 'roundabout-entry' ? clear : gd.holdT >= need));
        done[2] = phase === 'pass';
      } else if (steps.length >= 1) {
        // turn-yield: [indicate?] pedestrians / left / oncoming / go — ticked together once it is clear
        for (let i = 0; i < steps.length - 1; i++) done[i] = holding && clear;
        done[steps.length - 1] = phase === 'pass';
        if (d.kind === 'turn-yield' && steps[0].startsWith('Indicate')) done[0] = car.blinker === 1;
      }
    }
    const lead = dist > 3 ? `In ${Math.round(dist)} m: ` : '';
    return { title: p.title.replace(' — what do you do?', ''), ja: p.ja, text: near ? lead + p.text : `Drive on. Next: ${this._short(d)} in ${Math.round(dist)} m. ${p.text}`,
      steps, done, next: near ? null : { dist }, tries: p.tries };
  }

  _short(d) {
    return ({ stop: 'stop sign', 'signal-turn': `${d.dirName || ''} turn signal`, signal: 'traffic signal', crosswalk: 'pedestrian crossing', crossing: 'railway crossing',
      junction: 'junction', 'turn-yield': 'right turn', speed: 'speed change', 'roundabout-entry': 'roundabout entry', 'roundabout-exit': 'roundabout exit' })[d.kind] || 'decision';
  }

  /** Free drive: nearest zone ahead (within 140 m, same direction). */
  _free(w, car, dt) {
    const kmh = Math.abs(car.speed) * KMH;
    const f = fwd(car.heading), fx = car.x + f.x * CAR.length / 2, fy = car.y + f.y * CAR.length / 2;
    let best = null, bestRel = -1e9;
    for (const z of w.zones) {
      if (!TEMPLATES[z.rule]) continue;
      const fr = z.rule === 'speed-zone' && z.start ? z.start : z.frame;
      if (Math.abs(angleDiff(car.heading, fr.heading)) > 1.0) continue;
      const rel = (fx - fr.x) * fr.f.x + (fy - fr.y) * fr.f.y;
      const lat = (fx - fr.x) * fr.l.x + (fy - fr.y) * fr.l.y;
      if (lat < -3 || lat > 10) continue;
      if (rel < -140 || rel > 14) continue;
      // nearest still-ahead zone; one we just passed (rel>0) only while the "done" banner runs
      const score = rel > 1.5 ? -1000 + rel : rel;
      if (score > bestRel) { best = z; bestRel = score; best._rel = rel; }
    }
    if (best && best.id !== this._lastZone && this._lastZone && this._zst[this._lastZone] && this._zst[this._lastZone].passed && !this._zst[this._lastZone].announced) {
      this._zst[this._lastZone].announced = true;
    }
    if (!best) {
      const wp = w.waypoints[this.g.wpIdx];
      return { title: 'Keep driving', ja: '走行中', text: wp && wp.hint ? wp.hint : 'Keep to the left side of the road and drive to the next marker.',
        steps: ['Keep to the LEFT lane', 'Stay at or below the speed limit', 'Signal 30 m before any turn'], done: [true, kmh <= (this.g.rules ? this.g.rules.speedLimitNow || 99 : 99) + 1, false] };
    }
    const T = TEMPLATES[best.rule], rel = best._rel, dist = Math.max(0, -rel);
    const st = this._zst[best.id] || (this._zst[best.id] = { stopT: 0, stopped: false, passed: false, announced: false });
    const stoppedNow = kmh < 1.0 && dist < 10;
    if (stoppedNow) { st.stopped = true; st.stopT += dt; }
    if (rel > 1.0 && !st.passed) { st.passed = true; this._doneMsg = { text: `✔ Done: ${T.title.replace(' ahead', '').toLowerCase()} handled`, t: 4 }; }
    const light = best.controller ? w.signalState(best.controller, best.group) : null;
    const c = { kmh, near: dist < 45, stopped: st.stopped, stopT: st.stopT, passed: st.passed, light };
    const text = typeof T.text === 'function' ? T.text(best) : T.text;
    const label = (i, s) => (best.rule === 'signal' && i === 0 ? `Check the light (now ${light === 'G' ? 'GREEN' : light === 'Y' ? 'YELLOW' : 'RED'})` : s);
    return { title: T.title, ja: T.ja, text: (dist > 3 ? `In ${Math.round(dist)} m: ` : '') + text,
      steps: T.steps.map(([s], i) => label(i, s)), done: T.steps.map(([, fn]) => !!fn(c, best)) };
  }

  // -------------------------------------------------------------- hazards

  _hazards(w, car) {
    const f = fwd(car.heading), r = { x: -f.y, y: f.x };
    const out = [];
    const rel = (x, y) => { const dx = x - car.x, dy = y - car.y; return { ahead: dx * f.x + dy * f.y, lat: dx * r.x + dy * r.y, d: Math.hypot(dx, dy) }; };
    const push = (o) => out.push(o);
    for (const p of w.peds) {
      if (p.state !== 'crossing' && p.state !== 'waiting') continue;
      const q = rel(p.x, p.y);
      if (q.ahead < -6 || q.ahead > 50 || Math.abs(q.lat) > 16) continue;
      push({ icon: '🚶', label: p.kind === 'child' ? 'Child crossing — give way' : 'Pedestrian crossing — give way', x: p.x, y: p.y, h: 1.7, d: q.d, sev: 'warn' });
    }
    for (const n of w.npcs) {
      const q = rel(n.x, n.y);
      if (q.ahead < -8 || q.ahead > 45 || Math.abs(q.lat) > 22) continue;
      const da = Math.abs(angleDiff(n.heading, car.heading));
      let label;
      if (n.group === 'circ') label = 'Vehicle in the roundabout — give way';
      else if (da < 0.6) { if (Math.abs(q.lat) > 3.2 || q.ahead < 0) continue; label = n.speed < 0.5 ? 'Stopped vehicle ahead' : 'Vehicle ahead — keep your distance'; }
      else if (da > 2.5) label = 'Oncoming vehicle';
      else label = 'Crossing traffic — check priority';
      push({ icon: '🚗', label, x: n.x, y: n.y, h: 1.6, d: q.d, sev: da > 0.6 && da < 2.5 ? 'warn' : 'info' });
    }
    for (const b of w.buildings) {
      if (b.kind !== 'parked' && b.kind !== 'truck') continue;
      const q = rel(b.x, b.y);
      if (q.ahead < 0 || q.ahead > 32 || Math.abs(q.lat) > 6) continue;
      push({ icon: '🚧', label: 'Parked vehicle — pass with care', x: b.x, y: b.y, h: 1.7, d: q.d, sev: 'info' });
    }
    for (const c of w.crossings) {
      const q = rel(c.center.x, c.center.y);
      if (q.d > 90) continue;
      const train = w.trains.find((t) => t.crossing === c.zone.id && t.active && !t.done);
      if (c.state !== 'idle' || c.alarm) push({ icon: '🚆', label: 'Alarm ringing — do NOT enter the crossing', x: c.center.x, y: c.center.y, h: 3, d: q.d, sev: 'stop' });
      else if (train) push({ icon: '🚆', label: 'Train approaching — wait', x: c.center.x, y: c.center.y, h: 3, d: q.d, sev: 'stop' });
    }
    for (const z of w.zones) {
      if (z.rule !== 'signal') continue;
      const fr = z.frame;
      if (Math.abs(angleDiff(car.heading, fr.heading)) > 0.9) continue;
      const q = rel(fr.x, fr.y);
      if (q.ahead < 0 || q.ahead > 70 || Math.abs(q.lat) > 12) continue;
      const st = w.signalState(z.controller, z.group);
      push({ icon: '🚦', label: st === 'G' ? 'Light is GREEN — go if clear' : st === 'Y' ? 'Light is YELLOW — stop if you safely can' : 'Light is RED — stop at the line', x: fr.x, y: fr.y, h: 5.2, d: q.d, sev: st === 'G' ? 'ok' : 'stop' });
    }
    out.sort((a, b) => a.d - b.d);
    return out.slice(0, 4);
  }

  // -------------------------------------------------------------- DOM

  _render(m) {
    const key = JSON.stringify([m.title, m.text, m.steps, m.done, m.doneMsg, m.hazards.map((h) => h.label), m.tries]);
    if (key === this._key) return;
    this._key = key;
    const steps = m.steps.length ? `<ul class="ob-steps">${m.steps.map((s, i) => `<li class="${m.done[i] ? 'ok' : ''}"><b>${m.done[i] ? '☑' : '☐'}</b> ${esc(s)}</li>`).join('')}</ul>` : '';
    const haz = m.hazards.length ? `<div class="ob-haz">${m.hazards.map((h) => `<span class="hz ${h.sev}"><b>${h.icon}</b>${esc(h.label)}</span>`).join('')}</div>` : '';
    this.el.innerHTML = `<div class="ob-head"><span class="ob-tag">NOW</span><span class="ob-title">${esc(m.title)}</span><span class="ja">${esc(m.ja || '')}</span></div>
      ${m.doneMsg ? `<div class="ob-done">${esc(m.doneMsg)}</div>` : ''}
      <div class="ob-text">${esc(m.text)}</div>${steps}${haz}`;
  }
}
