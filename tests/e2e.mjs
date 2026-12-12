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
    g.cur.progress.settings.unlockAll = true;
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

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
