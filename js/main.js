// main.js — wires everything together: fixed-timestep game loop, route lifecycle, run results.

import { Renderer } from './renderer.js';
import { Controls } from './controls.js';
import { World } from './world.js';
import { createCar, stepCar, CAR } from './physics.js';
import { RulesEngine } from './rules-engine.js';
import { Curriculum } from './curriculum.js';
import { UI } from './ui.js';
import { Sound } from './audio.js';
import { buildQuizRoute, QuizRun } from './quiz.js';
import { Guided } from './guided.js';
import { GuidedUI } from './guided-ui.js';
import { Compare } from './compare.js';
import { Objective } from './objective.js';
import { KMH, clamp, fwd, leftOf, angleDiff } from './util.js';

const STEP = 1 / 120;

class Game {
  constructor() {
    this.canvas = document.getElementById('game');
    this.renderer = new Renderer(this.canvas);
    this.controls = new Controls();
    this.ui = new UI();
    this.sound = new Sound();
    this.cur = new Curriculum();
    this.mode = 'loading';       // loading | menu | play | pause | hold | ending | report
    this.run = null;
    this.acc = 0;
    this.last = 0;
    this.blinkPhase = false;
    this.guided = null;          // Guided Mode driver (null in Free Drive / quiz)
    this.compare = new Compare();
    this.ui.compare = this.compare;
    this.gui = new GuidedUI(this);
    this.objective = new Objective(this);
  }

  async init() {
    this.ui.showLoading('Loading routes…');
    await this.compare.load();
    this.compare.setHome(this.cur.progress.settings.home);
    try { await this.cur.load(); } catch (e) { this.ui.showError('Could not load routes: ' + e.message); throw e; }
    this.controls.bindTouch(document.getElementById('touch'));
    this._applyTouchSetting();
    document.getElementById('btn-pause').addEventListener('click', () => this.pause());
    document.getElementById('btn-mute').addEventListener('click', () => this._toggleSound());
    document.getElementById('btn-view').addEventListener('click', () => this.setView(this.renderer.viewMode === 'driver' ? 'top' : 'driver'));
    document.getElementById('btn-exit').addEventListener('click', () => {
      if (this.mode === 'menu') return;
      if (window.confirm('Exit to the menu? This run will end (your saved progress is kept).')) { this.ui.close(); this.showMenu(); }
    });
    window.addEventListener('keydown', (e) => { if (e.code === 'KeyV' && !e.repeat && (this.mode === 'play' || this.mode === 'hold') && !this.controls.capturing) this.setView(this.renderer.viewMode === 'driver' ? 'top' : 'driver'); });
    this.setView(this.cur.progress.settings.view || 'top', false);
    document.getElementById('btn-mute').textContent = this.cur.progress.settings.sound ? '🔊' : '🔇';
    this.sound.setEnabled(this.cur.progress.settings.sound);
    window.addEventListener('pointerdown', () => this.sound.unlock(), { once: false });
    window.addEventListener('keydown', () => this.sound.unlock());
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.mode === 'play') this.pause(); });
    this.showMenu();
    requestAnimationFrame((t) => this.loop(t));
  }

  // ------------------------------------------------------------------ screens

  /** Camera: 'top' (north-up, default) or 'driver' (windshield perspective). Persisted, and applied every frame by the renderer. */
  setView(v, save = true) {
    v = v === 'driver' ? 'driver' : 'top';
    this.renderer.viewMode = v;
    const b = document.getElementById('btn-view');
    b.textContent = v === 'driver' ? 'View: Driver' : 'View: Top-Down';
    b.classList.toggle('on', v === 'driver'); b.setAttribute('aria-pressed', String(v === 'driver'));
    if (save) this.cur.setSetting('view', v);
  }

  showMenu() {
    this.mode = 'menu'; this.run = null; this.objective.show(false);
    this.ui.showHud(false); this.ui.clearToasts(); this._showTouch(false); this.guided = null; this.gui.show(false);
    this.ui.showMenu(this.cur, {
      onRoute: (i) => this.briefing(i),
      onQuiz: () => this.ui.showQuizIntro({ onBack: () => this.showMenu(), onStart: () => this.startQuiz() }),
      onSigns: () => this.ui.showSignBook({ onBack: () => this.showMenu() }),
      onSettings: () => this.showSettings(),
    });
    this._previewIdle();
  }
  showSettings() {
    this.ui.showSettings(this.cur, {
      compare: this.compare, controls: this.controls,
      onBack: () => this.showMenu(),
      onSetting: (k, v) => { this.cur.setSetting(k, v); if (k === 'home') this.compare.setHome(v); if (k === 'sound') { this.sound.setEnabled(v); document.getElementById('btn-mute').textContent = v ? '🔊' : '🔇'; } if (k === 'touchControls') this._applyTouchSetting(); },
      onReset: () => { this.cur.reset(); this.showMenu(); },
    });
  }
  briefing(i) {
    const route = this.cur.routes[i];
    this.ui.showBriefing(route, this.cur, { onBack: () => this.showMenu(), onStart: () => this.startRoute(i), compare: this.compare, driveMode: this.driveMode(route), onDriveMode: (m) => this.cur.setSetting('driveMode', m) });
  }

  /** Dim idle backdrop behind the menu: a sleepy Tokyo street. */
  _previewIdle() {
    if (!this.cur.routes.length) return;
    const route = this.cur.routes[Math.min(1, this.cur.routes.length - 1)];
    this.world = new World(route);
    this.car = createCar(this.world.start.x, this.world.start.y, this.world.start.heading);
    this.rules = null; this.quiz = null;
  }

  // ------------------------------------------------------------------ route lifecycle

  startRoute(i) {
    const route = this.cur.routes[i];
    this.route = route;
    this.world = new World(route);
    const st = this.world.start;
    this.car = createCar(st.x, st.y, st.heading);
    this.car.topSpeed = (route.topSpeedKmh || 70) / KMH;
    this.controls.reset();
    this.rules = new RulesEngine(this.world, route, {
      onViolation: (v) => this._onViolation(v),
      onGood: (m) => { this.ui.good(m); this.sound.good(); },
      onFatal: () => { this.mode = 'ending'; this.endTimer = 2.2; this.sound.crash(); },
    });
    this.quiz = null;
    this.wpIdx = 0;
    this.time = 0;
    // Guided Mode (default): the car drives itself, the player makes the rule decisions.
    this.guided = null;
    if (this.driveMode(route) === 'guided') {
      this.guided = new Guided({ route, world: this.world, car: this.car, rules: this.rules,
        hooks: { onFail: (f) => { this.sound.violation(); }, onNote: (m) => this.ui.good(m) } });
      this.car.speed = this.guided.v;
    }
    this.renderer.cam.x = this.car.x; this.renderer.cam.y = this.car.y;
    this.ui.close(); this.ui.clearToasts(); this.ui.setTitle(route); this.ui.showHud(true);
    this.gui.show(!!this.guided);
    this.objective.reset(); this.objective.show(true); this._ot = 0;
    this._showTouch(this._wantTouch() && !this.guided);
    this.mode = 'play';
    this.acc = 0; this.last = performance.now();
  }

  /** 'guided' unless the player chose Free Drive (or the route has no guided script). */
  driveMode(route) {
    if (!route || !route.guided) return 'free';
    if (route.guidedOnly) return 'guided';       // e.g. the roundabout: ring geometry is only supported in Guided Mode
    return this.cur.progress.settings.driveMode === 'free' ? 'free' : 'guided';
  }
  retryDecision() { if (this.guided && this.guided.retry()) this.mode = 'play'; }

  startQuiz() {
    const route = buildQuizRoute(Math.floor(Math.random() * 99999), 8);
    this.route = route;
    this.world = new World(route);
    const st = this.world.start;
    this.car = createCar(st.x, st.y, st.heading);
    this.car.topSpeed = 70 / KMH;
    this.controls.reset();
    this.rules = null; this.guided = null; this.gui.show(false);
    this.quiz = new QuizRun(route);
    this.wpIdx = 0; this.time = 0;
    this.renderer.cam.x = this.car.x; this.renderer.cam.y = this.car.y;
    this.ui.close(); this.ui.clearToasts();
    this.ui.setTitle({ title: 'Sign quiz', titleJa: '標識クイズ' }); this.ui.showHud(true);
    this.objective.reset(); this.objective.show(true); this._ot = 0;
    this._showTouch(this._wantTouch());
    this.mode = 'play'; this.last = performance.now();
  }

  pause() {
    if (this.mode !== 'play') return;
    this.mode = 'pause'; this.controls.reset();
    this.ui.showPause({
      onResume: () => { this.ui.close(); this.mode = 'play'; this.last = performance.now(); },
      onRestart: () => (this.quiz ? this.startQuiz() : this.startRoute(this.route.index)),
      onMenu: () => this.showMenu(),
    });
  }

  _onViolation(v) {
    this.ui.violation(v); this.ui.scoreHit(); this.sound.violation();
    this.renderer.addMarker(v.x, v.y, v.severity === 'critical' ? '#ff2d55' : '#ff6a3d');
    if (this.cur.progress.settings.pauseOnViolation && this.mode === 'play' && !v.fatal && !this.guided) {
      this.mode = 'hold'; this.controls.reset();
      this.ui.showHold(() => { this.ui.close(); this.mode = 'play'; this.last = performance.now(); });
    }
  }

  finishRun(completed) {
    const r = this.rules;
    const result = {
      score: r.score, completed, fatal: r.fatal, time: this.time, distance: r.stats.distance,
      violations: r.violations, good: r.good.length,
    };
    const rec = this.cur.record(this.route, result);
    Object.assign(result, rec);
    this.mode = 'report'; this.controls.reset(); this._showTouch(false); this.ui.showHud(false); this.ui.clearToasts(); this.gui.show(false); this.guided = null;
    this.lastResult = result;
    this.ui.showReport(this.route, result, this.cur, {
      compare: this.compare,
      onRetry: () => this.startRoute(this.route.index),
      onNext: () => this.briefing(this.route.index + 1),
      onMenu: () => this.showMenu(),
    });
  }
  finishQuiz() {
    this.cur.recordQuiz({ score: this.quiz.score });
    this.mode = 'report'; this.controls.reset(); this._showTouch(false); this.ui.showHud(false);
    this.ui.showQuizReport(this.quiz, this.cur.progress.quiz.best, { onAgain: () => this.startQuiz(), onMenu: () => this.showMenu() });
  }

  nextWaypoint() { return this.route && this.route.waypoints ? this.world.waypoints[this.wpIdx] : null; }

  // ------------------------------------------------------------------ touch visibility

  _wantTouch() {
    const s = this.cur.progress.settings.touchControls || 'auto';
    if (s === 'on') return true; if (s === 'off') return false;
    return window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window || this.controls.usingTouch;
  }
  _showTouch(on) { document.getElementById('touch').hidden = !on; document.body.classList.toggle('touch', on); }
  _applyTouchSetting() { if (this.mode === 'play') this._showTouch(this._wantTouch()); }
  _toggleSound() {
    const on = !this.cur.progress.settings.sound;
    this.cur.setSetting('sound', on); this.sound.setEnabled(on);
    document.getElementById('btn-mute').textContent = on ? '🔊' : '🔇';
  }

  // ------------------------------------------------------------------ loop

  loop(t) {
    const dtReal = Math.min(0.1, (t - (this.last || t)) / 1000);
    this.last = t;
    if (this.mode === 'play' || this.mode === 'ending') {
      this.acc += dtReal;
      let events = this.controls.drainEvents();
      let n = 0;
      while (this.acc >= STEP && n < 12) {
        this.step(STEP, events); events = []; this.acc -= STEP; n++;
      }
      if (n === 12) this.acc = 0;
      this._hud();
    } else if (this.mode === 'menu' && this.world) {
      // slow idle drift of the camera behind the menu
      this.world.time += dtReal;
    }
    if (this.world && this.car) this.renderer.render(this.world, this.car, this);
    requestAnimationFrame((tt) => this.loop(tt));
  }

  /** One fixed physics step. Public so tests can drive the simulation headlessly. */
  step(dt, events = null) {
    if (events === null) events = this.controls.drainEvents();
    const car = this.car;
    const inp = this.controls.update(car.speed);
    for (const e of events) {
      if (e === 'pause') { this.pause(); return; }
      if (e === 'cruise') {
        this.controls.cruise = !this.controls.cruise;
        this.controls.cruiseTarget = clamp(Math.max(car.speed, 20 / KMH), 0, Math.min(car.topSpeed, (this.rules && this.rules.speedLimitNow ? this.rules.speedLimitNow : 40) / KMH));
        document.querySelector('[data-ctl="btn-cruise"]').classList.toggle('on', this.controls.cruise);
      }
      if (e === 'horn') this.sound.horn();
    }
    if (this.mode === 'ending') {
      this.endTimer -= dt;
      stepCar(car, { throttle: 0, brake: 1, steer: 0 }, dt);
      this.world.update(dt, car);
      if (this.endTimer <= 0) this.finishRun(false);
      return;
    }
    if (events.includes('retry')) this.retryDecision();
    if (this.guided) this.guided.step(dt, events);
    else stepCar(car, inp, dt);
    this.world.update(dt, car);
    this.time += dt;
    if (this.rules) {
      this.rules.update(dt, car, events);
      this._checkWaypoints();
      if (this.guided && this.guided.phase === 'done' && this.mode === 'play') this.finishRun(true);
    } else if (this.quiz) {
      for (const e of events) { if (e === 'indLeft') car.blinker = car.blinker === -1 ? 0 : -1; if (e === 'indRight') car.blinker = car.blinker === 1 ? 0 : 1; }
      this.world.drainEvents();
      this.quiz.update(dt, car, this.world);
      if (this.quiz.done) this.finishQuiz();
      const wp = this.world.waypoints[0];
      if (wp && Math.hypot(car.x - wp.x, car.y - wp.y) < wp.r) { this.quiz.items.forEach((i) => { if (i.state !== 'done') { i.state = 'done'; i.result = { total: 0, correct: false, detail: 'You drove past without reacting.' }; } }); this.quiz.done = true; this.quiz.score = this.quiz.items.reduce((a, b) => a + b.result.total, 0) / this.quiz.items.length; this.finishQuiz(); }
    }
    // sound
    this.sound.drive(car.speed, car.throttle, true);
    const bell = this.world.crossings.some((c) => c.alarm);
    this.sound.bell(bell, dt);
    const bl = Math.floor(performance.now() / 350) % 2 === 0;
    if (car.blinker && bl !== this.blinkPhase) { this.blinkPhase = bl; this.sound.tick(bl); }
  }

  _checkWaypoints() {
    const wp = this.world.waypoints[this.wpIdx];
    if (!wp) return;
    if (Math.hypot(this.car.x - wp.x, this.car.y - wp.y) < wp.r) {
      this.wpIdx++;
      if (this.wpIdx >= this.world.waypoints.length) {
        // finishing requires coming to rest gently? no — just reaching the goal ends the run
        this.finishRun(true);
      }
    }
  }

  /** Coaching text: the nearest upcoming zone's hint, else the current waypoint's hint. */
  _hint() {
    const car = this.car;
    if (!this.route.coach && this.route.coach !== undefined && this.route.coach === false) {
      const wp = this.world.waypoints[this.wpIdx];
      return wp && wp.hint ? hintHtml(wp.hint, wp.hintJa) : '';
    }
    let best = null, bestRel = -1e9;
    const f = fwd(car.heading);
    const fx = car.x + f.x * CAR.length / 2, fy = car.y + f.y * CAR.length / 2;
    for (const z of this.world.zones) {
      if (!z.hint) continue;
      const fr = z.frame;
      const rel = (fx - fr.x) * fr.f.x + (fy - fr.y) * fr.f.y;
      const lat = (fx - fr.x) * fr.l.x + (fy - fr.y) * fr.l.y;
      if (Math.abs(angleDiff(car.heading, fr.heading)) > 1.0) continue;
      if (rel > -(z.hintDist ?? 38) && rel < 1.5 && lat > -3 && lat < 9 && rel > bestRel) { best = z; bestRel = rel; }
    }
    if (best) return hintHtml(best.hint, best.hintJa);
    const wp = this.world.waypoints[this.wpIdx];
    return wp && wp.hint ? hintHtml(wp.hint, wp.hintJa) : '';
  }

  _hud() {
    const car = this.car;
    let signal = null;
    if (this.rules) {
      // nearest signal approach ahead (within 70 m) for the corner "signal" widget
      let bestRel = -70;
      const f = fwd(car.heading);
      for (const z of this.world.zones) {
        if (z.rule !== 'signal') continue;
        const fr = z.frame;
        const rel = (car.x - fr.x) * fr.f.x + (car.y - fr.y) * fr.f.y;
        if (rel < 0 && rel > bestRel && Math.abs(angleDiff(car.heading, fr.heading)) < 0.9) { bestRel = rel; signal = this.world.signalState(z.controller, z.group); }
      }
    }
    { const now = performance.now(); const dt = this._ot ? Math.min(0.1, (now - this._ot) / 1000) : 0; this._ot = now; if (this.mode === 'play' || this.mode === 'hold' || this.mode === 'ending') this.objective.update(dt); }
    if (this.guided) this.gui.update(this.guided.prompt(), car);
    this.ui.updateHud({
      kmh: Math.abs(car.speed) * KMH,
      limit: this.rules && this.rules.on('speed-limit') ? this.rules.speedLimitNow : null,
      blinker: car.blinker,
      score: this.rules ? this.rules.score : 100,
      hint: this.rules ? this._hint() : (this.quiz ? hintHtml('React to each sign before you reach it', '標識に反応しよう') : ''),
      signal,
    });
  }

  // ------------------------------------------------------------------ headless test hooks

  /** Run the simulation for `seconds` of game time. `script(t, game)` may return an input override. */
  simulate(seconds, script = null) {
    const n = Math.round(seconds / STEP);
    for (let i = 0; i < n; i++) {
      if (this.mode !== 'play' && this.mode !== 'ending') break;
      if (script) this.controls.override = script(this.time, this) || null; else this.controls.override = null;
      this.step(STEP, i === 0 ? this.controls.drainEvents() : []);
      if (script && script.events) { /* unused */ }
    }
    this.controls.override = null;
  }
  press(name) { this.controls.push(name); }
  teleport(x, y, headingDeg, kmh = 0) {
    this.car.x = x; this.car.y = y; this.car.heading = (headingDeg * Math.PI) / 180; this.car.speed = kmh / KMH;
    this.car.steerAngle = 0; this.car.steerCmd = 0; this.car.throttle = 0; this.car.brake = 0;
  }
}

function hintHtml(en, ja) { return `${en}${ja ? `<span class="ja">${ja}</span>` : ''}`; }

const game = new Game();
window.__jd = game;           // handy for debugging & automated tests
game.init().catch((e) => console.error(e));
