// audio.js — tiny WebAudio synth (no assets): engine hum, horn, indicator tick, level-crossing
// bell, success chime and impact thud. Optional: everything is a no-op until the first user gesture
// and while muted.

export class Sound {
  constructor() { this.ctx = null; this.enabled = true; this.engine = null; this.bellT = 0; this.tickT = 0; }

  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain(); this.master.gain.value = 0.5; this.master.connect(this.ctx.destination);
    // engine: two detuned saws through a low-pass filter
    const o1 = this.ctx.createOscillator(), o2 = this.ctx.createOscillator(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    o1.type = 'sawtooth'; o2.type = 'square'; f.type = 'lowpass'; f.frequency.value = 380; g.gain.value = 0;
    o1.connect(f); o2.connect(f); f.connect(g); g.connect(this.master); o1.start(); o2.start();
    this.engine = { o1, o2, f, g };
  }
  setEnabled(on) { this.enabled = on; if (!on && this.engine) this.engine.g.gain.value = 0; }

  /** Called every frame: engine pitch follows speed. */
  drive(speed, throttle, running) {
    if (!this.ctx || !this.enabled || !this.engine) return;
    const v = Math.abs(speed);
    const base = 48 + v * 5.2 + throttle * 14;
    const t = this.ctx.currentTime;
    this.engine.o1.frequency.setTargetAtTime(base, t, 0.08);
    this.engine.o2.frequency.setTargetAtTime(base * 0.5, t, 0.08);
    this.engine.f.frequency.setTargetAtTime(260 + v * 22 + throttle * 160, t, 0.1);
    this.engine.g.gain.setTargetAtTime(running ? 0.035 + throttle * 0.03 : 0, t, 0.12);
  }

  _beep(freq, dur, type = 'sine', vol = 0.2, when = 0) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime + when;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  }
  horn() { this._beep(420, 0.35, 'square', 0.12); this._beep(520, 0.35, 'square', 0.12); }
  tick(on) { this._beep(on ? 1400 : 1000, 0.03, 'square', 0.05); }
  violation() { this._beep(220, 0.22, 'sawtooth', 0.14); this._beep(165, 0.3, 'sawtooth', 0.14, 0.12); }
  good() { this._beep(660, 0.12, 'sine', 0.12); this._beep(880, 0.18, 'sine', 0.12, 0.09); }
  crash() {
    if (!this.ctx || !this.enabled) return;
    const n = this.ctx.createBufferSource(), len = this.ctx.sampleRate * 0.35;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
    n.buffer = buf; const g = this.ctx.createGain(); g.gain.value = 0.35; n.connect(g); g.connect(this.master); n.start();
  }
  bell(active, dt) {
    if (!this.ctx || !this.enabled) return;
    if (!active) { this.bellT = 0; return; }
    this.bellT -= dt;
    if (this.bellT <= 0) { this._beep(1250, 0.12, 'sine', 0.1); this._beep(1800, 0.1, 'sine', 0.05, 0.01); this.bellT = 0.45; }
  }
}
