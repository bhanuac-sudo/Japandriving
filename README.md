# Japan Driving School — a top-down rules simulator

A browser game that teaches the **Japanese Road Traffic Act (道路交通法)** by letting you break it — and then
telling you, in plain language, exactly which rule you broke and why it exists.

* Vanilla JS (ES modules) + HTML5 Canvas 2D. **No build step, no engine, no dependencies.**
* Keyboard on desktop, multi-touch on phones/tablets (portrait or landscape) — both feed the same input state.
* 10 progressive routes, a sign-quiz mode, report cards and local progress tracking.

## Run it

```bash
python3 -m http.server 8123      # or: npx serve
# open http://localhost:8123
```

## Controls

| Action | Keyboard | Touch |
|---|---|---|
| Accelerate (ramps up, coasts when released) | ↑ / W | GO pedal (left) |
| Brake / reverse (hold when stopped) | ↓ / S | BRAKE pedal (left) |
| Steer | ← → / A D | steering pad (right) |
| Indicators | Q / E | ◀ ▶ buttons |
| Horn | Space / H | 📢 |
| Cruise assist (one-handed play) | C | CRUISE |
| Pause | Esc / P | ❚❚ |

## The 10 routes

1. Keep left (lane discipline) · 2. Stop signs (止まれ) · 3. Unmarked junctions & priority · 4. Traffic lights and pedestrian signals ·
5. Pedestrian crossings · 6. Railway level crossings (踏切) · 7. One-way streets · 8. Narrow back streets ·
9. Speed limits, Zone 30 & school zones · 10. A five-way "scramble" junction combining everything.

Each route adds one rule on top of the previous ones. You need **70/100** to unlock the next route. Deductions:
minor −5, major −15, critical −30 (repeats count half); causing a crash with a pedestrian or train ends the run.
**Sign quiz** mode drives you past signs and scores correct reaction (50), *anticipation* — slowing early (30) — and smoothness (20).

## Project layout

```
index.html, css/style.css
js/physics.js     kinematic bicycle car, SAT collisions
js/controls.js    keyboard + pointer-event touch → one input state
js/world.js       builds a route: roads, zones, signals, NPCs, pedestrians, trains
js/renderer.js    canvas drawing (roads, paint, signs, cars, peds)
js/signs.js       sign artwork + meaning/article/quiz text
js/rules-engine.js every rule check + the explanation shown for each violation
js/curriculum.js  route order, unlocks, localStorage progress
js/quiz.js        sign-quiz route generation and scoring
js/ui.js          HUD, toasts, menus, briefing, report card
routes/*.json     the 10 routes as data
tests/            Playwright scenarios (good *and* bad driving for each rule)
docs/RULES.md     the rules taught, with sources and caveats
```

Adding a route = writing a JSON file and listing it in `routes/index.json`.

## Tests

```bash
python3 -m http.server 8123 &
npm i -g playwright   # or any Playwright install
NODE_PATH=$(npm root -g) node tests/e2e.mjs [name filter]
```

Every rule has a scenario that must trigger the violation and one compliant run that must trigger nothing.

## Accuracy notes — please read

* This is a **teaching aid, not legal advice**. Article numbers are given for orientation; have a qualified reader check them before relying on them.
* Sign artwork is **stylised**, not the official drawings. Japan's 止まれ sign is a red *inverted triangle*
  (not an octagon); the game uses the real shape.
* Fines/points shown are for an ordinary car and may change.
* From **1 Sep 2026** the default limit on roads *without* a centre line is 30 km/h (previously 60); the game follows that. Posted signs always override.
* Narrow-street priority has no statutory rule; the game follows the official driver's manual (教則) and etiquette, and says so.
* Distances, signal timings and junction layouts are simplified for play.


## Modes, controls and offline use

- **Guided Mode (default)** – the car drives itself; at each decision point you choose *Indicate L/R, Brake/Stop, Go, Horn*.
  The app checks the action, the 30 m signalling distance (施行令 第21条) and the priority order, animates a correct manoeuvre and
  explains a wrong one before you retry. Routes with a `guided` block: r01, r02, r06, r11. **Free Drive** (Settings) is the full-physics mode.
- **Country / city comparison** – Settings → home country and city. `data/compare.json` maps rule-id → `{same, note}` (+ per-city overrides);
  entries marked `confidence: "check"` are flagged in the UI as worth verifying locally. Add a country by adding a block to that file.
- **Controls** – WASD or arrows (remappable in Settings). Touch: round joystick bottom-left, accelerate/brake stacked bottom-right.
- **PWA** – `manifest.json` + `sw.js` precache everything, so the app runs offline once loaded. `.github/workflows/pages.yml` deploys to GitHub Pages
  (enable *Settings → Pages → Source: GitHub Actions*). Tests: `node tests/e2e.mjs`, `node tests/pwa-offline.cjs`, `node tests/touch-layout.cjs` (server on :8123).
