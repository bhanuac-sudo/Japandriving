// tests/e2e.mjs — headless-browser scenario tests.
//
//   python3 -m http.server 8123 &        # serve the repo root
//   node tests/e2e.mjs [filter]          # needs Playwright (npm i -D playwright, or a global install)
//
// Each scenario loads the real game, drives it with scripted inputs through the normal control
// path, and checks which violations fire. "Bad" scenarios must trigger the right violation;
// "good" scenarios must drive the same situation correctly and trigger nothing.

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('playwright-core')); }

const BASE = process.env.BASE || 'http://localhost:8123/';
const filter = process.argv[2] || '';
const results = [];

async function scenario(browser, name, routeId, fn, arg) {
  if (filter && !name.includes(filter)) return;
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(BASE + 'index.html');
  await page.waitForFunction(() => window.__jd && window.__jd.cur.routes.length > 0);
  await page.evaluate(async (id) => {
    const g = window.__jd;
    g.cur.progress.settings.unlockAll = true; g.cur.progress.settings.driveMode = 'free';
    g.startRoute(g.cur.routes.findIndex((r) => r.id === id));
    window.H = await import('/tests/helpers.js');
  }, routeId);
  let ok = false, detail = '';
  try {
    const r = await page.evaluate(fn, arg);
    ok = r.ok; detail = r.detail || '';
  } catch (e) { detail = 'EXCEPTION ' + e.message; }
  if (errors.length) { ok = false; detail += ' | console errors: ' + errors.slice(0, 2).join('; '); }
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  await page.close();
}

const browser = await chromium.launch();

// ---------------------------------------------------------------- R1 keep left
await scenario(browser, 'r1 keep-left: good lane driving → no violations', 'r01-keep-left', () => {
  const g = window.__jd, H = window.H;
  H.placeOnRoad(g, 'M', 20, 1, 30);
  H.runUntil(g, 12, null, H.lanePilot(g, { road: 'M', speed: 30 }));
  return { ok: g.rules.violations.length === 0, detail: JSON.stringify(H.viol(g)) };
});
await scenario(browser, 'r1 keep-left: driving on the right side → violation', 'r01-keep-left', () => {
  const g = window.__jd, H = window.H;
  H.placeOnRoad(g, 'M', 20, 1, 30);
  H.runUntil(g, 8, null, H.lanePilot(g, { road: 'M', speed: 30, lat: -1.7 }));
  return { ok: H.hasViol(g, 'keep-left'), detail: JSON.stringify(H.viol(g)) };
});
await scenario(browser, 'r1 sidewalk: driving up onto pavement → violation', 'r01-keep-left', () => {
  const g = window.__jd, H = window.H;
  H.placeOnRoad(g, 'M', 20, 1, 20);
  H.runUntil(g, 6, null, H.lanePilot(g, { road: 'M', speed: 20, lat: 4.9 }));
  return { ok: H.hasViol(g, 'sidewalk'), detail: JSON.stringify(H.viol(g)) };
});
await scenario(browser, 'r1 horn: honking for no reason → violation', 'r01-keep-left', () => {
  const g = window.__jd, H = window.H;
  H.placeOnRoad(g, 'M', 20, 1, 0);
  g.press('horn'); H.runUntil(g, 0.2, null, null);
  return { ok: H.hasViol(g, 'horn'), detail: JSON.stringify(H.viol(g)) };
});

// ---------------------------------------------------------------- R2 stop sign
const stopRun = (mode) => {
  const g = window.__jd, H = window.H;
  const z = g.world.zoneById.Z1;
  H.placeOnRoad(g, 'V', 20, 1, mode === 'roll' ? 15 : 25);
  g.world.npcs.length = 0; g.world.flows.forEach((f) => { f.max = 0; });   // empty cross street
  if (mode === 'roll') {
    H.runUntil(g, 30, () => H.relToZone(g, z) > 4, H.lanePilot(g, { road: 'V', speed: 15 }));
  } else {
    const prof = H.stopProfile(g, z, { gap: 0.8 });
    let held = 0;
    H.runUntil(g, 40, () => H.relToZone(g, z) > 8,
      H.pilotWith(g, { road: 'V' }, () => {
        const v = prof();
        if (v === 0 && Math.abs(g.car.speed) < 0.1) held += H.DT;
        return held > (mode === 'brief' ? 0.3 : 1.6) ? 18 : v;
      }));
  }
  const bad = g.rules.violations.filter((v) => v.rule === 'stop-sign');
  return { ok: mode === 'good' ? bad.length === 0 : bad.length > 0, detail: JSON.stringify(H.viol(g)) + ' stopT? ' + JSON.stringify(g.rules.st.Z1) };
};
await scenario(browser, 'r2 stop: proper full stop → no violation', 'r02-stop-sign', stopRun, 'good');
await scenario(browser, 'r2 stop: rolling through at 15 km/h → violation', 'r02-stop-sign', stopRun, 'roll');
await scenario(browser, 'r2 stop: too brief a stop → violation', 'r02-stop-sign', stopRun, 'brief');
await scenario(browser, 'r2 stop: pulling out in front of priority traffic → violation', 'r02-stop-sign', () => {
  const g = window.__jd, H = window.H;
  const z = g.world.zoneById.Z1;
  H.placeOnRoad(g, 'V', 20, 1, 25);
  g.world.flows.forEach((f) => { f.timer = 999; });
  // a car arriving from the west on the eastbound lane, ~14 m from the centre
  const f = g.world.flows.find((q) => q.id === 'h1e');
  f.timer = 0; f.max = 99; f.every = [999, 999];
  const prof = H.stopProfile(g, z, { gap: 0.8 });
  let held = 0, spawned = false;
  H.runUntil(g, 40, () => H.relToZone(g, z) > 8, H.pilotWith(g, { road: 'V' }, () => {
    const v = prof();
    if (v === 0 && Math.abs(g.car.speed) < 0.1) held += H.DT;
    if (held > 1.5 && !spawned) { spawned = true; const n = g.world._spawnNpc(f); n.ds = f.len / 2 - 22; n.speed = 9; }
    return held > 1.5 ? 18 : v;
  }));
  return { ok: H.hasViol(g, 'stop-sign', 'stop-yield') || H.hasViol(g, 'collision'), detail: JSON.stringify(H.viol(g)) };
});

// ---------------------------------------------------------------- R3 priority
const r3 = (mode) => {
  const o = window.H.approach({ road: 'P', startS: 120, zone: 'ZA', mode, kmh: 32,
    clearFn: (g, H) => !H.trafficNear(g, ['w1e', 'w1w'], 0, 380, 32) });
  return window.H.verdict(o.g, o.H, 'right-of-way', '', mode);
};
await scenario(browser, 'r3 priority: narrow→wide road, charging through → violation', 'r03-priority', r3, 'bad');
await scenario(browser, 'r3 priority: narrow→wide road, stop and wait → no violation', 'r03-priority', r3, 'good');

// ---------------------------------------------------------------- R4 traffic signals
const r4 = (mode) => {
  const g = window.__jd, H = window.H;
  const z = g.world.zoneById.ZS1;
  H.placeOnRoad(g, 'A', 120, 1, mode === 'bad' ? 40 : 30);
  g.world.npcs.length = 0; g.world.flows.forEach((f) => { f.timer = 999; });
  const gs = () => g.world.signalState('CTL1', 'ns');
  if (mode === 'bad') {
    H.runUntil(g, 30, () => H.relToZone(g, z) > 6, H.lanePilot(g, { road: 'A', speed: 40 }));
  } else {
    const prof = H.stopProfile(g, z, { gap: 0.8, cruise: 30 });
    let go = false;
    H.runUntil(g, 80, () => H.relToZone(g, z) > 6, H.pilotWith(g, { road: 'A' }, () => {
      const v = prof();
      if (v === 0 && Math.abs(g.car.speed) < 0.1 && gs() === 'G') go = true;
      return go ? 25 : v;
    }));
  }
  const bad = g.rules.violations.filter((v) => v.rule === 'traffic-signal' && /red|yellow/.test(v.key));
  return { ok: mode === 'good' ? g.rules.violations.filter((v) => v.rule === 'traffic-signal').length === 0 : bad.length > 0, detail: JSON.stringify(H.viol(g)) + ' sig=' + gs() };
};
await scenario(browser, 'r4 signal: running the yellow/red → violation', 'r04-signals', r4, 'bad');
await scenario(browser, 'r4 signal: stop on yellow/red, go on green → no violation', 'r04-signals', r4, 'good');

// ---------------------------------------------------------------- R5 crosswalks
const r5 = (mode) => {
  const g = window.__jd, H = window.H;
  const z = g.world.zoneById.CW1;
  H.placeOnRoad(g, 'B', 40, 1, mode === 'bad' ? 35 : 25);
  g.world.npcs.length = 0; g.world.flows.forEach((f) => { f.timer = 999; });
  if (mode === 'bad') {
    H.runUntil(g, 30, () => H.relToZone(g, z) > 6, H.lanePilot(g, { road: 'B', speed: 35 }));
  } else {
    const prof = H.stopProfile(g, z, { gap: 1.0, cruise: 25 });
    let go = false;
    H.runUntil(g, 60, () => H.relToZone(g, z) > 6, H.pilotWith(g, { road: 'B' }, () => {
      const v = prof();
      const crossing = g.world.peds.some((p) => Math.abs(p.x - z.frame.x) < 6 && Math.abs(p.y - z.frame.y) < 6 && p.state !== 'done');
      if (v === 0 && Math.abs(g.car.speed) < 0.1 && !crossing && g.world.peds.every((p) => p.crosswalk !== 'CW1' || p.state === 'done')) go = true;
      return go ? 12 : v;
    }));
  }
  const bad = g.rules.violations.filter((v) => v.rule === 'crosswalk');
  return { ok: mode === 'good' ? g.rules.violations.length === 0 : bad.length > 0 || H.hasViol(g, 'collision'), detail: JSON.stringify(H.viol(g)) };
};
await scenario(browser, 'r5 crosswalk: driving through a crowd of pedestrians → violation', 'r05-crosswalks', r5, 'bad');
await scenario(browser, 'r5 crosswalk: stop for pedestrians, then go → no violation', 'r05-crosswalks', r5, 'good');

// ---------------------------------------------------------------- R6 level crossing
const r6 = (mode) => {
  const g = window.__jd, H = window.H;
  const z = g.world.zoneById.LC1;
  H.placeOnRoad(g, 'R', 60, 1, mode === 'bad' ? 30 : 25);
  g.world.npcs.length = 0;
  if (mode === 'bad') {
    H.runUntil(g, 30, () => H.relToZone(g, z) > 8, H.lanePilot(g, { road: 'R', speed: 30 }));
  } else {
    const prof = H.stopProfile(g, z, { gap: 0.8, cruise: 25 });
    let held = 0;
    H.runUntil(g, 60, () => H.relToZone(g, z) > 8, H.pilotWith(g, { road: 'R' }, () => {
      const v = prof();
      if (v === 0 && Math.abs(g.car.speed) < 0.1) held += H.DT;
      return held > 1.8 ? 10 : v;
    }));
  }
  const bad = g.rules.violations.filter((v) => v.rule === 'level-crossing');
  return { ok: mode === 'good' ? bad.length === 0 : bad.length > 0, detail: JSON.stringify(H.viol(g)) };
};
await scenario(browser, 'r6 railway: crossing without stopping → violation', 'r06-railway', r6, 'bad');
await scenario(browser, 'r6 railway: stop, look, then cross → no violation', 'r06-railway', r6, 'good');
await scenario(browser, 'r6 railway: entering while the alarm rings → violation', 'r06-railway', () => {
  const g = window.__jd, H = window.H;
  const z = g.world.zoneById.LC2;
  H.placeOnRoad(g, 'R', 255, 1, 25);
  g.world.npcs.length = 0;
  H.runUntil(g, 40, () => H.relToZone(g, z) > 6, H.lanePilot(g, { road: 'R', speed: 25 }));
  return { ok: H.hasViol(g, 'level-crossing', 'lc-'), detail: JSON.stringify(H.viol(g)) };
});

// ---------------------------------------------------------------- R7 one way
await scenario(browser, 'r7 one-way: entering the exit end → violation', 'r07-one-way', () => {
  const g = window.__jd, H = window.H;
  const z = g.world.zoneById.NE1;
  g.world.npcs.length = 0;
  H.placeOnRoad(g, 'K', 205, 1, 15);
  // turn right into SK from K (heading south, SK is the cross street at y=140 → s on K = 300)
  H.runUntil(g, 25, null, H.lanePilot(g, { road: 'K', speed: 18 }));
  const ok0 = H.hasViol(g, 'one-way');
  if (!ok0) { H.placeOnRoad(g, 'SK', 330, -1, 12); H.runUntil(g, 8, null, H.lanePilot(g, { road: 'SK', dir: -1, speed: 12 })); }
  return { ok: H.hasViol(g, 'one-way'), detail: JSON.stringify(H.viol(g)) };
});
await scenario(browser, 'r7 one-way: driving the legal direction → no violation', 'r07-one-way', () => {
  const g = window.__jd, H = window.H;
  g.world.npcs.length = 0; g.world.flows.forEach((f) => { f.timer = 999; });
  H.placeOnRoad(g, 'SK', 20, 1, 20);
  H.runUntil(g, 12, null, H.lanePilot(g, { road: 'SK', speed: 20 }));
  return { ok: g.rules.violations.length === 0, detail: JSON.stringify(H.viol(g)) };
});

// ---------------------------------------------------------------- R9 speed
const r9 = (kmh) => {
  const g = window.__jd, H = window.H;
  g.world.npcs.length = 0; g.world.flows.forEach((f) => { f.timer = 999; });
  H.placeOnRoad(g, 'SP', 350, 1, kmh);          // inside Zone 30 (330–520)
  H.runUntil(g, 9, null, H.lanePilot(g, { road: 'SP', speed: kmh }));
  const sp = g.rules.violations.filter((v) => v.rule === 'speed-limit');
  return { ok: kmh > 30 ? sp.length > 0 : sp.length === 0, detail: JSON.stringify(H.viol(g)) };
};
await scenario(browser, 'r9 speed: 50 km/h in Zone 30 → violation', 'r09-speed', r9, 50);
await scenario(browser, 'r9 speed: 28 km/h in Zone 30 → no violation', 'r09-speed', r9, 28);

// ---------------------------------------------------------------- R10 scramble
await scenario(browser, 'r10 scramble: running the red into the junction → violation', 'r10-scramble', () => {
  const g = window.__jd, H = window.H;
  const z = g.world.zoneById.ZSS;
  g.world.npcs.length = 0; g.world.flows.forEach((f) => { f.timer = 999; });
  H.placeOnRoad(g, 'Rs', 300, 1, 35);
  H.runUntil(g, 20, () => H.relToZone(g, z) > 6, H.lanePilot(g, { road: 'Rs', speed: 35 }));
  return { ok: H.hasViol(g, 'traffic-signal'), detail: JSON.stringify(H.viol(g)) };
});

// ---------------------------------------------------------------- Guided mode
async function guidedScenario(name, routeId, policy, expect) {
  if (filter && !name.includes(filter)) return;
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(BASE + 'index.html');
  await page.waitForFunction(() => window.__jd && window.__jd.cur.routes.length > 0);
  const r = await page.evaluate(async ({ id, policy }) => {
    const g = window.__jd; g.cur.progress.settings.unlockAll = true; g.cur.progress.settings.driveMode = 'guided';
    g.startRoute(g.cur.routes.findIndex((x) => x.id === id));
    const H = await import('/tests/helpers.js');
    return H.playGuided(g, { policy, maxT: policy === 'oracle' ? 500 : 120 });
  }, { id: routeId, policy });
  let ok = expect(r), detail = JSON.stringify({ done: r.done, fails: r.fails.slice(0, 2), score: r.score, viol: r.viol });
  if (errors.length) { ok = false; detail += ' | console errors: ' + errors.slice(0, 2).join('; '); }
  results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  — ${detail}`);
  await page.close();
}
for (const id of ['r01-keep-left', 'r02-stop-sign', 'r06-railway', 'r11-right-turns', 'r12-roundabout'])
  await guidedScenario(`guided ${id}: correct decisions complete the route cleanly`, id, 'oracle', (r) => r.done && r.fails.length === 0 && r.score >= 90);
await guidedScenario('guided r11: pressing Go too early is rejected (pedestrian priority)', 'r11-right-turns', 'eager', (r) => r.fails.length > 0);
await guidedScenario('guided r12: entering while a vehicle circulates is rejected (give way)', 'r12-roundabout', 'eager', (r) => r.fails.length > 0);
await guidedScenario('guided r12: leaving without the left signal is rejected', 'r12-roundabout', 'nosignal', (r) => r.fails.length > 0);
await guidedScenario('guided r06: not waiting at the crossing is rejected', 'r06-railway', 'eager', (r) => r.fails.length > 0);
await guidedScenario('guided r01: no indicator 30 m before the turn is rejected', 'r01-keep-left', 'nosignal', (r) => r.fails.length > 0);

// ---------------------------------------------------------------- HUD: view toggle, objective panel, exit
await scenario(browser, 'hud: view toggle switches to a driver perspective, persists while moving, exit works', 'r06-railway', async () => {
  const g = window.__jd;
  const px = () => { const c = document.getElementById('game'); const x = c.getContext('2d'); const d = x.getImageData(c.width / 2 | 0, c.height * 0.2 | 0, 1, 1).data; return [d[0], d[1], d[2]].join(','); };
  const first = document.getElementById('btn-view').textContent;
  document.getElementById('btn-view').click();
  await new Promise((r) => setTimeout(r, 300));
  const driver = g.renderer.viewMode === 'driver' && document.getElementById('btn-view').textContent === 'View: Driver';
  const skyAtTop = px();                                   // sky blue in the driver view (road/ground in top-down)
  g.step(1 / 60, ['go']); for (let i = 0; i < 120; i++) g.step(1 / 60, []);
  await new Promise((r) => setTimeout(r, 200));
  const still = g.renderer.viewMode === 'driver' && g.cur.progress.settings.view === 'driver';
  const obj = document.getElementById('objective').innerText;
  const objOk = /NOW/.test(obj) && /Railway crossing/i.test(obj) && document.querySelectorAll('#objective .ob-steps li').length >= 3;
  window.confirm = () => true; document.getElementById('btn-exit').click();
  return { ok: first === 'View: Top-Down' && driver && still && objOk && g.mode === 'menu', detail: JSON.stringify({ first, driver, still, objOk, skyAtTop, mode: g.mode }) };
});

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
