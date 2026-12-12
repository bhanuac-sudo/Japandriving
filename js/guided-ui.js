// guided-ui.js — the Guided Mode panel (prompt, step chips, rule comparison, failure explanation)
// and the action buttons. Buttons push the SAME events the keyboard does, so both inputs are one path.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAMES = { indLeft: 'Indicate left', indRight: 'Indicate right', stop: 'Brake/Stop', go: 'Go', horn: 'Horn' };

export class GuidedUI {
  constructor(game) {
    this.g = game;
    this.root = document.getElementById('guided');
    this.panel = document.getElementById('g-panel');
    this._key = '';
    this.root.querySelectorAll('[data-act]').forEach((b) => {
      const act = b.dataset.act;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault(); this.g.controls.usingTouch = true; b.classList.add('down');
        this.g.controls.push(act);
        if (act === 'horn') this.g.controls.hornHeld = true;
      });
      const up = () => { b.classList.remove('down'); if (act === 'horn') this.g.controls.hornHeld = false; };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('pointerleave', up);
    });
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    this.panel.addEventListener('click', (e) => { if (e.target.closest('[data-retry]')) this.g.retryDecision(); });
  }

  show(on) { this.root.hidden = !on; document.body.classList.toggle('guided', on); if (!on) { this.panel.className = ''; this.panel.innerHTML = ''; this._key = ''; } }

  /** Re-render only when something visible changed. */
  update(prompt, car) {
    const ind = (n, on) => this.root.querySelector(`[data-act="${n}"]`).classList.toggle('on', on);
    ind('indLeft', car.blinker === -1); ind('indRight', car.blinker === 1);
    const key = JSON.stringify([prompt && [prompt.id, prompt.phase, prompt.near, prompt.tries, prompt.seq, prompt.failure && prompt.failure.title, prompt.text], this.g.compare ? this.g.compare.signature() : '']);
    if (key === this._key) return;
    this._key = key;
    if (!prompt || (!prompt.near && prompt.phase !== 'fail')) { this.panel.className = ''; this.panel.innerHTML = ''; this._pulse(null); return; }
    const cmp = this.g.compare ? this.g.compare.html(prompt.cmp) : '';
    if (prompt.phase === 'fail' && prompt.failure) {
      const f = prompt.failure;
      this.panel.className = 'on fail';
      this.panel.innerHTML = `<div class="gp-fail"><h4>✖ ${esc(f.title)}</h4><p><b>${esc(f.what)}</b></p><p>${esc(f.why)}</p>${f.tip ? `<p class="tip">💡 ${esc(f.tip)}</p>` : ''}${f.article ? `<div class="art">${esc(f.article)}</div>` : ''}${cmp}
        <div class="row" style="margin-top:8px"><button class="btn" data-retry>↺ Try this decision again <span class="kbd" style="color:#222">R</span></button></div></div>`;
      this._pulse(null);
      return;
    }
    const pressed = new Set(prompt.seq);
    const stepsHtml = prompt.steps.map((s) => `<i>${esc(s)}</i>`).join('');
    this.panel.className = 'on';
    this.panel.innerHTML = `<div class="gp-title"><span>${esc(prompt.title)}</span><span class="ja">${esc(prompt.ja)}</span></div>
      <div class="gp-text">${esc(prompt.text)}</div><div class="gp-steps">${stepsHtml}</div>
      ${prompt.seq.length ? `<div class="gp-seq">You pressed: ${prompt.seq.filter((a) => NAMES[a]).map((a) => NAMES[a]).join(' → ')}</div>` : ''}${cmp}`;
    this._pulse(prompt);
  }

  /** Gentle pulse on the button that matters right now (helps first-time players). */
  _pulse(prompt) {
    this.root.querySelectorAll('.gbtn').forEach((b) => b.classList.remove('pulse'));
    if (!prompt) return;
    const want = prompt.kind === 'signal-turn' || prompt.kind === 'roundabout-exit' ? (prompt.title.includes('left') ? 'indLeft' : 'indRight') : prompt.kind === 'speed' ? 'stop' : null;
    if (want) this.root.querySelector(`[data-act="${want}"]`).classList.add('pulse');
  }
}
