// ui.js — everything made of DOM: HUD, violation toasts (instructor call-outs), menus,
// route briefings, end-of-run report card, sign book and the sign-quiz report.

import { drawSign, SIGNS, SIGN_IDS } from './signs.js';
import { RULE_INFO } from './rules-engine.js';
import { PASS_SCORE } from './curriculum.js';
import { ACTION_LABELS, DEFAULT_BINDINGS, keyLabel } from './controls.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function signCanvas(id, size = 84, params = {}) {
  const c = document.createElement('canvas');
  c.width = c.height = size * 2; c.style.width = c.style.height = size + 'px';
  const ctx = c.getContext('2d');
  ctx.scale(2, 2);
  drawSign(ctx, id, size / 2, size / 2, size * 0.78, params);
  return c;
}

export class UI {
  constructor() {
    this.screen = $('#screen');
    this.hud = $('#hud');
    this.toasts = $('#toasts');
    this.el = {
      spd: $('#spd'), lim: $('#lim'), indL: $('#ind-l'), indR: $('#ind-r'), score: $('#hud-score'),
      hint: $('#hint'), title: $('#hud-title'), mute: $('#btn-mute'), pause: $('#btn-pause'), mini: $('#signal-mini'), flash: $('#flash'),
    };
    this._lastHint = '';
    this._limit = null;
    this.compare = null;          // set by Game: home-country comparison lookup
  }

  // ------------------------------------------------------------------ HUD

  showHud(on) { this.hud.hidden = !on; }
  setTitle(route) { this.el.title.innerHTML = `${esc(route.title)}<small>${esc(route.titleJa || '')}</small>`; }
  updateHud(h) {
    this.el.spd.textContent = Math.round(h.kmh);
    if (h.limit !== this._limit) {
      this._limit = h.limit;
      this.el.lim.className = 'limit' + (h.limit ? '' : ' none');
      this.el.lim.firstElementChild.textContent = h.limit || '–';
    }
    this.el.lim.classList.toggle('over', !!(h.limit && h.kmh > h.limit + 3));
    const blink = Math.floor(performance.now() / 350) % 2 === 0;
    this.el.indL.classList.toggle('on', h.blinker < 0 && blink);
    this.el.indR.classList.toggle('on', h.blinker > 0 && blink);
    const s = String(Math.round(h.score));
    if (this.el.score.textContent !== s) this.el.score.textContent = s;
    if (h.hint !== this._lastHint) {
      this._lastHint = h.hint;
      this.el.hint.innerHTML = h.hint ? h.hint : '';
    }
    if (h.signal) {
      this.el.mini.hidden = false;
      this.el.mini.innerHTML = ['g', 'y', 'r'].map((k) => `<i class="${k}${h.signal.toLowerCase() === k ? ' on' : ''}"></i>`).join('');
    } else this.el.mini.hidden = true;
  }
  scoreHit() { this.el.score.classList.add('hit'); setTimeout(() => this.el.score.classList.remove('hit'), 350); this.el.flash.classList.add('on'); setTimeout(() => this.el.flash.classList.remove('on'), 90); }

  // ------------------------------------------------------------------ toasts

  violation(v) {
    const el = document.createElement('div');
    el.className = `toast ${v.severity}`;
    const lose = { minor: 5, major: 15, critical: 30 }[v.severity];
    el.innerHTML = `<h4><span>${esc(v.title)}</span><span class="ja">${esc(v.titleJa)}</span></h4>
      <div class="what"><span class="pts">−${lose}</span>${esc(v.what)}</div>
      <div class="why">${esc(v.why)}</div>
      ${v.tip ? `<div class="why" style="color:#ffd76a;margin-top:3px">💡 ${esc(v.tip)}</div>` : ''}
      <div class="art">${esc(v.article)}${v.points ? ` · ${v.points} pt` : ''}${v.fine ? ` · ${esc(v.fine)}` : ''}</div>
      ${this.compare ? this.compare.html(this.compare.constructor.forViolation(v.rule, v.key)) : ''}`;
    this._pushToast(el, v.severity === 'critical' ? 13000 : 10500);
  }
  good(msg) {
    const el = document.createElement('div');
    el.className = 'toast good'; el.textContent = '✓ ' + msg;
    this._pushToast(el, 3200, 2);
  }
  _pushToast(el, ms, max = 3) {
    this.toasts.appendChild(el);
    while (this.toasts.children.length > max) this.toasts.firstElementChild.remove();
    const kill = () => { el.classList.add('out'); setTimeout(() => el.remove(), 380); };
    el.addEventListener('pointerdown', kill);
    setTimeout(kill, ms);
  }
  clearToasts() { this.toasts.innerHTML = ''; }

  // ------------------------------------------------------------------ generic screen helpers

  close() { this.screen.innerHTML = ''; }
  _open(html, cls = '') {
    this.screen.innerHTML = `<div class="overlay ${cls}"><div class="wrap">${html}</div></div>`;
    this.screen.scrollTop = 0;
    return $('.wrap', this.screen);
  }
  _fillSignCanvases(root) {
    root.querySelectorAll('[data-sign]').forEach((n) => {
      const params = n.dataset.params ? JSON.parse(n.dataset.params) : {};
      n.prepend(signCanvas(n.dataset.sign, 84, params));
    });
  }

  // ------------------------------------------------------------------ main menu

  showMenu(cur, h) {
    const routes = cur.routes;
    const resume = cur.resumeIndex();
    const cards = routes.map((r, i) => {
      const unlocked = cur.isUnlocked(i), b = cur.best(r.id);
      const stars = b ? '★'.repeat(b.stars) + '☆'.repeat(3 - b.stars) : '';
      return `<button class="card ${unlocked ? '' : 'locked'}" data-i="${i}" ${unlocked ? '' : 'disabled'}>
        <span class="num">${i + 1}</span>
        <div class="ja">${esc(r.titleJa)}</div><h3>${esc(r.title)}</h3>
        <div class="small mute">${esc(r.summary)}</div>
        <div style="margin-top:6px">${(r.newRules || []).map((id) => `<span class="tag new">${esc(RULE_INFO[id] ? RULE_INFO[id].name : id)}</span>`).join('')}</div>
        <div class="row between" style="margin-top:8px"><span class="stars">${stars}</span><span class="small mute">${unlocked ? (b ? `best ${b.score}` : (i === resume ? '▶ next up' : '')) : '🔒 pass the previous route'}</span></div>
      </button>`;
    }).join('');
    const w = this._open(`
      <div class="row between"><div><h1>Japan Driving School <span class="ja">道路交通法</span></h1>
      <div class="mute">Learn Japan's road rules by driving through Tokyo-style streets. Every mistake is explained.</div></div></div>
      <div class="row" style="margin:14px 0">
        <button class="btn" id="m-continue">▶ ${cur.progress.last ? 'Continue' : 'Start'}: ${esc(routes[resume].title)}</button>
        <button class="btn alt" id="m-quiz">🪧 Sign quiz${cur.progress.quiz.best ? ` · best ${cur.progress.quiz.best}` : ''}</button>
        <button class="btn alt" id="m-signs">📖 Sign book</button>
        <button class="btn alt" id="m-settings">⚙ Settings</button>
      </div>
      <div class="panel small"><b>Heads-up:</b> Japan's 止まれ sign is a red <b>inverted triangle</b>, not an octagon. You drive on the <b>left</b>. Pass each route (score ≥ ${PASS_SCORE}) to unlock the next; each one adds one new rule on top of the last.</div>
      <div class="cards">${cards}</div>
      <p class="small mute" style="margin-top:18px">Rule references are to 道路交通法 (Road Traffic Act) and its enforcement order. This is a teaching aid, not legal advice — always check current local rules.</p>`);
    w.querySelectorAll('.card[data-i]').forEach((b) => b.addEventListener('click', () => h.onRoute(+b.dataset.i)));
    $('#m-continue', w).onclick = () => h.onRoute(resume);
    $('#m-quiz', w).onclick = h.onQuiz;
    $('#m-signs', w).onclick = h.onSigns;
    $('#m-settings', w).onclick = h.onSettings;
  }

  // ------------------------------------------------------------------ briefing

  showBriefing(route, cur, h) {
    const newRules = (route.newRules || []).map((id) => RULE_INFO[id]).filter(Boolean);
    const sign = (route.briefSigns || []).map((id) => {
      const s = SIGNS[id]; if (!s) return '';
      const params = id === 'speed' ? JSON.stringify({ limit: route.briefSpeed || 30 }) : '{}';
      return `<div class="signbox" data-sign="${id}" data-params='${params}'><b>${esc(s.ja)}</b><br>${esc(s.en)}</div>`;
    }).join('');
    const w = this._open(`
      <button class="btn alt" id="b-back">← Routes</button>
      <div class="small mute" style="margin-top:12px">Route ${route.index + 1} of ${cur.routes.length}</div>
      <h1>${esc(route.title)} <span class="ja">${esc(route.titleJa)}</span></h1>
      <p>${esc(route.briefing || route.summary)}</p>
      ${newRules.length ? `<h2>New in this route</h2>${newRules.map((r) => `<div class="panel"><h3>${esc(r.name)} · <span style="color:var(--red)">${esc(r.ja)}</span></h3><p class="small">${esc(r.lesson)}</p><div class="small" style="color:var(--teal)">${esc(r.article)}</div></div>`).join('')}` : ''}
      ${sign ? `<h2>Signs you'll meet</h2><div class="signs">${sign}</div>` : ''}
      ${route.checklist ? `<h2>Instructor's checklist</h2><div class="panel"><ul style="margin:0;padding-left:20px;line-height:1.55">${route.checklist.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>` : ''}
      ${this._compareBlock(route, h.compare)}
      <h2>How you drive this route</h2>
      <div class="panel">
        <label class="sw"><input type="radio" name="dm" value="guided" ${h.driveMode === 'guided' ? 'checked' : ''} ${route.guided ? '' : 'disabled'}> <span><b>Guided Mode</b> — the car drives itself; you make the rule decisions (indicate, brake/stop, go). Recommended.</span></label>
        <label class="sw"><input type="radio" name="dm" value="free" ${h.driveMode === 'free' ? 'checked' : ''}> <span><b>Free Drive</b> — you steer, accelerate and brake yourself.</span></label>
      </div>
      <h2>Controls</h2>
      <div class="panel">${route.guided ? `<p class="small mute" style="margin-top:0">Guided Mode: <span class="kbd">W</span>/<span class="kbd">↑</span> or Enter = Go · <span class="kbd">S</span>/<span class="kbd">↓</span> = Brake/Stop · <span class="kbd">Q</span> <span class="kbd">E</span> = indicators · <span class="kbd">F</span>/<span class="kbd">Space</span> = horn · <span class="kbd">R</span> = retry. On a phone use the buttons. Free Drive keys are below.</p>` : ''}<table class="keys">
        <tr><td><span class="kbd">↑</span> / <span class="kbd">W</span></td><td>Accelerate (hold to build speed; release to coast)</td></tr>
        <tr><td><span class="kbd">↓</span> / <span class="kbd">S</span></td><td>Brake (hold while stopped to reverse)</td></tr>
        <tr><td><span class="kbd">←</span> <span class="kbd">→</span> / <span class="kbd">A</span> <span class="kbd">D</span></td><td>Steer</td></tr>
        <tr><td><span class="kbd">Q</span> / <span class="kbd">E</span></td><td>Left / right indicator (turn signal)</td></tr>
        <tr><td><span class="kbd">Space</span> / <span class="kbd">H</span></td><td>Horn — only for danger!</td></tr>
        <tr><td><span class="kbd">C</span></td><td>Cruise assist · <span class="kbd">Esc</span>/<span class="kbd">P</span> pause</td></tr>
        <tr><td>Touch</td><td>Left pedals = go / brake · right pad = steer · buttons = indicators, horn, cruise</td></tr>
      </table></div>
      <div class="row" style="margin-top:16px"><button class="btn" id="b-go">Start driving ▶</button></div>`);
    this._fillSignCanvases(w);
    $('#b-back', w).onclick = h.onBack;
    $('#b-go', w).onclick = h.onStart;
    w.querySelectorAll('input[name=dm]').forEach((r) => { r.onchange = () => h.onDriveMode(r.value); });
  }

  /** "Japan vs your home country" callouts for the rules a route teaches. */
  _compareBlock(route, compare) {
    if (!compare || !compare.active) return '';
    const ids = [...new Set([...(route.compare || []), ...(route.newRules || [])])];
    const items = ids.map((id) => compare.html(id)).filter(Boolean);
    if (!items.length) return '';
    const home = compare.data.countries[compare.home.country];
    const city = home.cities[compare.home.city];
    return `<h2>Compared with ${esc(city ? city.name + ', ' : '')}${esc(home.name)}</h2><div class="cmpblock">${items.join('')}</div>`;
  }

  // ------------------------------------------------------------------ pause

  showPause(h) {
    this._open(`<h1>Paused</h1>
      <div class="row" style="margin-top:12px">
        <button class="btn" id="p-resume">Resume</button>
        <button class="btn alt" id="p-restart">Restart route</button>
        <button class="btn alt" id="p-menu">Quit to menu</button>
      </div>`, 'clear');
    $('#p-resume').onclick = h.onResume; $('#p-restart').onclick = h.onRestart; $('#p-menu').onclick = h.onMenu;
  }

  // ------------------------------------------------------------------ report card

  showReport(route, r, cur, h) {
    const groups = {};
    for (const v of r.violations) (groups[v.rule] = groups[v.rule] || []).push(v);
    const order = Object.keys(groups).sort((a, b) => (RULE_INFO[a]?.order || 99) - (RULE_INFO[b]?.order || 99));
    const stars = '★'.repeat(r.stars) + '☆'.repeat(3 - r.stars);
    const verdict = r.fatal ? 'Run ended — serious accident' : !r.completed ? 'Run not completed' : r.passed ? 'Route passed!' : `Not yet — you need ${PASS_SCORE}+`;
    const g = order.map((rule) => {
      const info = RULE_INFO[rule] || { name: rule, ja: '', article: '' };
      const items = groups[rule];
      const uniq = []; const seen = {};
      for (const v of items) { if (seen[v.key]) { seen[v.key].count++; } else { seen[v.key] = { ...v, count: 1 }; uniq.push(seen[v.key]); } }
      return `<div class="vgroup"><h3>${esc(info.name)} <span style="color:var(--red)">${esc(info.ja)}</span> <span class="mute small">× ${items.length}</span></h3>
        <div class="small" style="color:var(--teal)">${esc(info.article)}${info.points ? ` · ${info.points} point${info.points > 1 ? 's' : ''} on a real licence` : ''}${info.fine ? ` · ${esc(info.fine)}` : ''}</div>
        ${h.compare ? h.compare.html(rule) : ''}
        ${uniq.map((v) => `<div class="vitem ${v.severity}"><div class="t">${esc(v.title)} <span class="mute small">${esc(v.titleJa)}${v.count > 1 ? ` · ×${v.count}` : ''} · ${fmtTime(v.time)}</span></div>
          <div class="w">${esc(v.what)}</div><div class="y">${esc(v.why)}</div>${v.tip ? `<div class="tip">💡 ${esc(v.tip)}</div>` : ''}</div>`).join('')}</div>`;
    }).join('');
    const next = route.index + 1 < cur.routes.length;
    const w = this._open(`
      <div class="small mute">Report card · ${esc(route.title)} ${esc(route.titleJa)}</div>
      <div class="row" style="gap:22px;margin:8px 0 4px;align-items:flex-end">
        <div class="big ${r.passed ? 'pass' : 'fail'}">${Math.round(r.score)}</div>
        <div><h1 style="margin:0">${esc(verdict)}</h1><div style="font-size:26px;color:var(--yellow);letter-spacing:3px">${stars}</div>
        ${r.unlockedNext ? `<div class="pass">🔓 Next route unlocked</div>` : ''}</div>
      </div>
      <div class="grid2" style="margin:12px 0">
        <div class="stat"><span class="small mute">Violations</span><b>${r.violations.length}</b></div>
        <div class="stat"><span class="small mute">Good moves</span><b>${r.good}</b></div>
        <div class="stat"><span class="small mute">Time</span><b>${fmtTime(r.time)}</b></div>
        <div class="stat"><span class="small mute">Distance</span><b>${Math.round(r.distance)} m</b></div>
      </div>
      ${r.violations.length ? `<h2>What went wrong — and the rule behind it</h2>${g}` : `<div class="panel pass"><b>Clean run — no violations.</b> Well driven.</div>`}
      <div class="row" style="margin:18px 0">
        <button class="btn" id="r-retry">↻ ${r.passed ? 'Drive it again' : 'Try again'}</button>
        ${r.passed && next ? `<button class="btn" id="r-next">Next route ▶</button>` : ''}
        <button class="btn alt" id="r-menu">Routes</button>
      </div>`);
    $('#r-retry', w).onclick = h.onRetry; $('#r-menu', w).onclick = h.onMenu;
    if ($('#r-next', w)) $('#r-next', w).onclick = h.onNext;
  }

  // ------------------------------------------------------------------ quiz

  showQuizIntro(h) {
    const w = this._open(`<button class="btn alt" id="q-back">← Routes</button>
      <h1>Sign quiz <span class="ja">標識クイズ</span></h1>
      <p>A sign appears about 85 m ahead. <b>React before you reach it</b>: actually stop at a 止まれ line or railway crossing, and slow to the right speed for speed, school, crossing and 徐行 signs.</p>
      <div class="panel small">Each sign is scored on <b>correct response</b> (50), <b>anticipation</b> — how early you started slowing (30) — and <b>smoothness</b> — no panic braking (20).</div>
      <div class="row"><button class="btn" id="q-go">Start quiz ▶</button></div>`);
    $('#q-back', w).onclick = h.onBack; $('#q-go', w).onclick = h.onStart;
  }
  showQuizReport(run, best, h) {
    const rows = run.items.map((it) => {
      const r = it.result || { total: 0, correct: false, detail: 'Not reached', signJa: '', signEn: '' };
      return `<div class="qrow ${r.correct ? 'ok' : 'bad'}"><div data-sign="${it.sign}" data-params='${JSON.stringify(it.params || {})}'></div>
        <div><b>${esc(r.signJa)}</b> <span class="mute small">${esc(r.signEn)}</span><div class="small">${esc(r.detail)}</div>
        <div class="small mute">anticipation ${r.antic ?? 0}/30 · smoothness ${r.smooth ?? 0}/20${r.reactDist != null ? ` · you reacted ${r.reactDist} m before the sign` : ''}</div>
        <div class="small" style="color:#c4cedb;margin-top:3px">${esc(r.rule || '')}</div><div class="small" style="color:var(--teal)">${esc(r.article || '')}</div></div>
        <div class="sc">${r.total}</div></div>`;
    }).join('');
    const w = this._open(`<div class="small mute">Sign quiz · report</div>
      <div class="row" style="gap:22px;align-items:flex-end;margin:8px 0"><div class="big ${run.score >= PASS_SCORE ? 'pass' : 'fail'}">${Math.round(run.score)}</div>
      <div><h1 style="margin:0">${run.score >= 90 ? 'Excellent anticipation' : run.score >= PASS_SCORE ? 'Good — keep looking further ahead' : 'Needs practice'}</h1><div class="mute small">best ${best}</div></div></div>
      ${rows}
      <div class="row" style="margin:16px 0"><button class="btn" id="q-again">↻ New quiz</button><button class="btn alt" id="q-menu">Routes</button></div>`);
    this._fillSignCanvases(w);
    $('#q-again', w).onclick = h.onAgain; $('#q-menu', w).onclick = h.onMenu;
  }

  // ------------------------------------------------------------------ sign book

  showSignBook(h) {
    const cats = { regulatory: 'Regulatory 規制標識', instruction: 'Instruction 指示標識', warning: 'Warning 警戒標識' };
    const html = Object.entries(cats).map(([cat, label]) => {
      const items = SIGN_IDS.filter((id) => SIGNS[id].category === cat).map((id) => {
        const s = SIGNS[id];
        const params = id === 'speed' ? { limit: 40 } : {};
        return `<div class="panel row" style="flex-wrap:nowrap;align-items:flex-start"><div data-sign="${id}" data-params='${JSON.stringify(params)}' style="flex:0 0 84px"></div>
          <div><h3>${esc(s.ja)} <span class="mute small">${esc(s.en)}</span></h3><div class="small mute">${esc(s.look)}</div>
          <p class="small"><b>Means:</b> ${esc(s.meaning)}</p><p class="small"><b>Rule:</b> ${esc(s.rule)}</p>
          <div class="small" style="color:var(--teal)">${esc(s.article)}${s.points ? ` · ${s.points} pt` : ''}${s.fine ? ` · ${esc(s.fine)}` : ''}</div></div></div>`;
      }).join('');
      return `<h2>${label}</h2>${items}`;
    }).join('');
    const w = this._open(`<button class="btn alt" id="s-back">← Routes</button><h1>Sign book <span class="ja">標識</span></h1>
      <p class="mute small">Artwork is a simplified stylisation. Penalty points and fines are the standard figures for an ordinary car; they change over time.</p>${html}`);
    this._fillSignCanvases(w);
    $('#s-back', w).onclick = h.onBack;
  }

  // ------------------------------------------------------------------ settings

  showSettings(cur, h) {
    const s = cur.progress.settings;
    const cmp = h.compare;
    const countries = cmp ? cmp.countries() : [];
    const homeC = (s.home && s.home.country) || '', homeCity = (s.home && s.home.city) || '';
    const w = this._open(`<button class="btn alt" id="t-back">← Routes</button><h1>Settings</h1>
      <div class="panel"><h3>Driving mode</h3>
        <label class="sw"><input type="radio" name="t-dm" value="guided" ${s.driveMode !== 'free' ? 'checked' : ''}> <span><b>Guided Mode</b> (default) — you decide, the car drives</span></label>
        <label class="sw"><input type="radio" name="t-dm" value="free" ${s.driveMode === 'free' ? 'checked' : ''}> <span><b>Free Drive</b> — steer, accelerate and brake yourself</span></label>
      </div>
      <div class="panel"><h3>Compare with my home country</h3>
        <p class="small mute" style="margin-top:0">Every rule explanation gets a line saying "same as home" or "different — and the trap".</p>
        <div class="row"><label>Country <select id="t-country"><option value="">None</option>${countries.map((c) => `<option value="${c.code}" ${c.code === homeC ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label>City <select id="t-city"></select></label></div>
      </div>
      <div class="panel"><h3>Keyboard</h3><p class="small mute" style="margin-top:0">Click a key box, then press the key you want. Each action has two slots.</p><div id="t-keys"></div>
        <button class="btn alt" id="t-keys-reset" style="margin-top:8px">Reset keys to default</button></div>
      <div class="panel">
        <label class="sw"><input type="checkbox" id="t-sound" ${s.sound ? 'checked' : ''}> Sound effects</label>
        <label class="sw"><input type="checkbox" id="t-unlock" ${s.unlockAll ? 'checked' : ''}> Unlock all routes (skip the curriculum)</label>
        <label class="sw"><input type="checkbox" id="t-pause" ${s.pauseOnViolation ? 'checked' : ''}> Pause the game when I make a violation (read the explanation calmly)</label>
        <label class="sw">On-screen touch controls:
          <select id="t-touch"><option value="auto">Auto (touch devices)</option><option value="on">Always on</option><option value="off">Off</option></select></label>
      </div>
      <div class="panel"><h3>Progress</h3><p class="small mute">Saved in this browser (localStorage). Routes unlocked: ${Math.min(cur.progress.unlocked + 1, cur.routes.length)} / ${cur.routes.length}.</p>
        <button class="btn red" id="t-reset">Reset progress</button></div>`);
    $('#t-touch', w).value = s.touchControls || 'auto';
    w.querySelectorAll('input[name=t-dm]').forEach((r) => { r.onchange = () => h.onSetting('driveMode', r.value); });
    const fillCities = () => {
      const code = $('#t-country', w).value;
      const c = countries.find((x) => x.code === code);
      $('#t-city', w).innerHTML = c ? `<option value="">Any city</option>` + c.cities.map((ct) => `<option value="${ct.code}" ${ct.code === homeCity ? 'selected' : ''}>${esc(ct.name)} (${esc(ct.region)})</option>`).join('') : '<option value="">—</option>';
      $('#t-city', w).disabled = !c;
    };
    fillCities();
    $('#t-country', w).onchange = () => { fillCities(); h.onSetting('home', { country: $('#t-country', w).value, city: '' }); };
    $('#t-city', w).onchange = () => h.onSetting('home', { country: $('#t-country', w).value, city: $('#t-city', w).value });
    this._keyPanel($('#t-keys', w), h.controls);
    $('#t-keys-reset', w).onclick = () => { h.controls.setBindings(jclone(DEFAULT_BINDINGS)); this._keyPanel($('#t-keys', w), h.controls); };
    $('#t-back', w).onclick = h.onBack;
    $('#t-sound', w).onchange = (e) => h.onSetting('sound', e.target.checked);
    $('#t-unlock', w).onchange = (e) => h.onSetting('unlockAll', e.target.checked);
    $('#t-pause', w).onchange = (e) => h.onSetting('pauseOnViolation', e.target.checked);
    $('#t-touch', w).onchange = (e) => h.onSetting('touchControls', e.target.value);
    $('#t-reset', w).onclick = () => { if (confirm('Reset all progress?')) h.onReset(); };
  }

  /** Key remapping table: two slots per action; click a slot then press a key. */
  _keyPanel(root, controls) {
    const rows = Object.keys(ACTION_LABELS).map((act) => {
      const codes = controls.bindings[act] || [];
      return `<tr><td>${esc(ACTION_LABELS[act])}</td>${[0, 1].map((i) => `<td><button class="btn alt keyslot" data-act="${act}" data-i="${i}" style="min-height:34px;padding:4px 12px">${codes[i] ? esc(keyLabel(codes[i])) : '—'}</button></td>`).join('')}</tr>`;
    }).join('');
    root.innerHTML = `<table class="keys">${rows}</table>`;
    root.querySelectorAll('.keyslot').forEach((b) => {
      b.onclick = () => {
        b.textContent = 'press a key…'; controls.capturing = true;
        const on = (e) => {
          e.preventDefault(); e.stopPropagation();
          window.removeEventListener('keydown', on, true); controls.capturing = false;
          if (e.code === 'Escape') { this._keyPanel(root, controls); return; }
          const nb = jclone(controls.bindings);
          for (const k of Object.keys(nb)) nb[k] = nb[k].filter((c) => c !== e.code);       // a key can only do one thing
          const arr = nb[b.dataset.act]; arr[Number(b.dataset.i)] = e.code;
          nb[b.dataset.act] = arr.filter(Boolean);
          controls.setBindings(nb); this._keyPanel(root, controls);
        };
        window.addEventListener('keydown', on, true);
      };
    });
  }

  /** "Read the explanation" hold: transparent overlay with a Continue button; toasts stay visible above it. */
  showHold(onContinue) {
    this.screen.innerHTML = `<div class="overlay clear" style="background:rgba(8,10,14,.25);place-items:end center;pointer-events:auto"><div style="padding-bottom:calc(30px + env(safe-area-inset-bottom,0px))"><button class="btn" id="h-go">Continue driving ▶</button></div></div>`;
    $('#h-go', this.screen).onclick = onContinue;
  }
  showLoading(msg) { this._open(`<h1>${esc(msg)}</h1>`, 'clear'); }
  showError(msg) { this._open(`<h1>Something went wrong</h1><div class="panel">${esc(msg)}</div><p class="small mute">Serve this folder over HTTP (e.g. <code>python3 -m http.server</code>) — ES modules and route JSON can't load from file://.</p>`); }
}

function fmtTime(t) { const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, '0')}`; }

function jclone(o) { return JSON.parse(JSON.stringify(o)); }
