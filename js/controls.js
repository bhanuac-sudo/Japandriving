// controls.js — ONE input model for keyboard and touch.
//
// Every device writes into the same `state` ({throttle, brake, steer}) and pushes the same
// discrete events ('horn', 'indLeft', 'indRight', 'pause', 'cruise'). Game logic only ever
// reads `controls.state` and `controls.drainEvents()`, never a device directly.
//
// Keyboard : ↑/W accelerate · ↓/S brake (hold when stopped = reverse) · ←/→ or A/D steer
//            Q = left indicator · E = right indicator · Space/H = horn · C = cruise · Esc/P = pause
// Touch    : left column = accelerate (top) / brake (bottom) pedals,
//            right pad = steering (drag left/right), buttons = horn, ◀ ▶ indicators, cruise.

import { clamp } from './util.js';

const KEYMAP = {
  ArrowUp: 'up', KeyW: 'up',
  ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
};
const EVENT_KEYS = {
  KeyQ: 'indLeft', Comma: 'indLeft',
  KeyE: 'indRight', Period: 'indRight',
  Space: 'horn', KeyH: 'horn',
  KeyC: 'cruise',
  Escape: 'pause', KeyP: 'pause',
};

export class Controls {
  constructor() {
    this.keys = { up: false, down: false, left: false, right: false };
    this.touch = { throttle: 0, brake: 0, steer: 0, steerActive: false };
    this.cruise = false;
    this.cruiseTarget = 0;          // m/s, set by game when cruise engages
    this.override = null;           // test/bot hook: {throttle, brake, steer}
    this.events = [];
    this.hornHeld = false;
    this.usingTouch = false;
    this.state = { throttle: 0, brake: 0, steer: 0 };
    this._bindKeyboard();
  }

  /** Called every frame by the game loop; merges all devices into `state`. */
  update(carSpeed = 0) {
    if (this.override) { Object.assign(this.state, this.override); return this.state; }
    const k = this.keys, t = this.touch;
    let throttle = Math.max(k.up ? 1 : 0, t.throttle);
    let brake = Math.max(k.down ? 1 : 0, t.brake);
    if (this.cruise) {
      if (brake > 0.05) this.cruise = false;
      else if (throttle < 0.05) {
        // simple proportional speed hold
        throttle = clamp((this.cruiseTarget - carSpeed) * 0.8, 0, 0.8);
        if (carSpeed > this.cruiseTarget + 1.5) brake = 0.25;
      }
    }
    let steer = (k.right ? 1 : 0) - (k.left ? 1 : 0);
    if (t.steerActive) steer = t.steer;
    this.state.throttle = throttle;
    this.state.brake = brake;
    this.state.steer = clamp(steer, -1, 1);
    return this.state;
  }

  drainEvents() { const e = this.events; this.events = []; return e; }
  push(name) { this.events.push(name); }
  reset() {
    this.keys.up = this.keys.down = this.keys.left = this.keys.right = false;
    this.touch.throttle = this.touch.brake = this.touch.steer = 0;
    this.touch.steerActive = false;
    this.cruise = false; this.hornHeld = false; this.events = [];
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (KEYMAP[e.code]) { this.keys[KEYMAP[e.code]] = true; e.preventDefault(); return; }
      if (EVENT_KEYS[e.code]) {
        e.preventDefault();
        if (e.repeat) return;
        const ev = EVENT_KEYS[e.code];
        if (ev === 'horn') this.hornHeld = true;
        this.push(ev);
      }
    });
    window.addEventListener('keyup', (e) => {
      if (KEYMAP[e.code]) { this.keys[KEYMAP[e.code]] = false; e.preventDefault(); }
      if (EVENT_KEYS[e.code] === 'horn') this.hornHeld = false;
    });
    window.addEventListener('blur', () => this.reset());
  }

  /**
   * Wire the on-screen controls. `root` contains elements with data-ctl attributes:
   *   pedal-accel, pedal-brake, steer-pad, btn-horn, btn-left, btn-right, btn-cruise
   * Uses Pointer Events with per-pointer tracking so pedals + steering work simultaneously.
   */
  bindTouch(root) {
    const $ = (n) => root.querySelector(`[data-ctl="${n}"]`);
    const accel = $('pedal-accel'), brake = $('pedal-brake'), pad = $('steer-pad');
    const active = new Map(); // pointerId -> role

    const hold = (el, role, on, off) => {
      if (!el) return;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault(); this.usingTouch = true;
        el.setPointerCapture(e.pointerId); active.set(e.pointerId, role);
        el.classList.add('down'); on(e);
      });
      const end = (e) => { if (!active.has(e.pointerId)) return; active.delete(e.pointerId); el.classList.remove('down'); off(e); };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
      el.addEventListener('lostpointercapture', end);
    };
    hold(accel, 'accel', () => { this.touch.throttle = 1; }, () => { this.touch.throttle = 0; });
    hold(brake, 'brake', () => { this.touch.brake = 1; }, () => { this.touch.brake = 0; });

    if (pad) {
      const knob = pad.querySelector('.knob');
      const setFrom = (e) => {
        const r = pad.getBoundingClientRect();
        const x = (e.clientX - (r.left + r.width / 2)) / (r.width / 2 * 0.8);
        const s = Math.abs(x) < 0.08 ? 0 : x;           // small deadzone
        this.touch.steer = clamp(s, -1, 1);
        if (knob) knob.style.transform = `translateX(${clamp(x, -1, 1) * r.width * 0.32}px)`;
      };
      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault(); this.usingTouch = true; pad.setPointerCapture(e.pointerId);
        this.touch.steerActive = true; pad.classList.add('down'); setFrom(e);
      });
      pad.addEventListener('pointermove', (e) => { if (this.touch.steerActive && pad.hasPointerCapture(e.pointerId)) setFrom(e); });
      const end = () => {
        this.touch.steerActive = false; this.touch.steer = 0; pad.classList.remove('down');
        if (knob) knob.style.transform = '';
      };
      pad.addEventListener('pointerup', end);
      pad.addEventListener('pointercancel', end);
    }

    const tap = (el, ev, hornStyle) => {
      if (!el) return;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault(); this.usingTouch = true; el.classList.add('down');
        if (hornStyle) this.hornHeld = true;
        this.push(ev);
      });
      const up = () => { el.classList.remove('down'); if (hornStyle) this.hornHeld = false; };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('pointerleave', up);
    };
    tap($('btn-horn'), 'horn', true);
    tap($('btn-left'), 'indLeft');
    tap($('btn-right'), 'indRight');
    tap($('btn-cruise'), 'cruise');
    // Never let the browser scroll/zoom while driving.
    root.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    root.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}
