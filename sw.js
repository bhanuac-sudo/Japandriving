// Service worker: precache the whole app so it runs offline.
// Bump CACHE when any asset changes (the deploy workflow also stamps it).
const CACHE = 'jpdriving-v3';
const ASSETS = [
  "./",
  "index.html",
  "manifest.json",
  "css/style.css",
  "data/compare.json",
  "routes/index.json",
  "js/audio.js",
  "js/compare.js",
  "js/controls.js",
  "js/curriculum.js",
  "js/guided-ui.js",
  "js/guided.js",
  "js/main.js",
  "js/objective.js",
  "js/physics.js",
  "js/quiz.js",
  "js/renderer-pov.js",
  "js/renderer.js",
  "js/rules-engine.js",
  "js/signs.js",
  "js/ui.js",
  "js/util.js",
  "js/world.js",
  "routes/r01-keep-left.json",
  "routes/r02-stop-sign.json",
  "routes/r03-priority.json",
  "routes/r04-signals.json",
  "routes/r05-crosswalks.json",
  "routes/r06-railway.json",
  "routes/r07-one-way.json",
  "routes/r08-narrow.json",
  "routes/r09-speed.json",
  "routes/r10-scramble.json",
  "routes/r11-right-turns.json",
  "routes/r12-roundabout.json",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png"
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network-first: always the newest files when online (no stale-cache mismatches after a deploy),
// the precached copy when offline.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || (e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error())))
  );
});
