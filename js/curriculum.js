// curriculum.js — progression: which routes exist, in what order, what each one unlocks,
// plus the localStorage-backed progress tracker so returning players resume where they left off.
//
// Routes are plain JSON in /routes (listed in routes/index.json). Each route declares only the
// rules it INTRODUCES (`newRules`); the rules active in route N are the union of every
// `newRules` up to N — so each route adds one new idea on top of everything already learned.

const STORE_KEY = 'japandriving.progress.v1';
export const PASS_SCORE = 70;

export class Curriculum {
  constructor() {
    this.routes = [];            // fully loaded route objects, in order
    this.progress = loadProgress();
  }

  async load(base = './routes/') {
    const index = await (await fetch(base + 'index.json')).json();
    const routes = await Promise.all(index.routes.map(async (f) => {
      const r = await (await fetch(base + f)).json();
      r.file = f;
      return r;
    }));
    const cumulative = [];
    routes.forEach((r, i) => {
      for (const id of r.newRules || []) if (!cumulative.includes(id)) cumulative.push(id);
      r.index = i;
      r.rules = [...new Set([...(r.baseRules || []), ...cumulative])];
    });
    this.routes = routes;
    return routes;
  }

  get(id) { return this.routes.find((r) => r.id === id); }

  isUnlocked(i) {
    if (this.progress.settings.unlockAll) return true;
    return i <= this.progress.unlocked;
  }
  /** Index of the route a returning player should continue with. */
  resumeIndex() {
    const i = Math.min(this.progress.unlocked, this.routes.length - 1);
    return i;
  }

  best(id) { return this.progress.best[id] || null; }

  /** Record a finished run; returns {passed, unlockedNext, stars, newBest}. */
  record(route, result) {
    const p = this.progress;
    const prev = p.best[route.id];
    const stars = result.score >= 92 ? 3 : result.score >= 80 ? 2 : result.score >= PASS_SCORE ? 1 : 0;
    const passed = result.completed && !result.fatal && result.score >= PASS_SCORE;
    const newBest = !prev || result.score > prev.score;
    p.best[route.id] = {
      score: Math.max(prev ? prev.score : 0, Math.round(result.score)),
      stars: Math.max(prev ? prev.stars : 0, passed ? stars : 0),
      runs: (prev ? prev.runs : 0) + 1,
      passed: (prev && prev.passed) || passed,
      time: result.time,
    };
    let unlockedNext = false;
    if (passed && route.index + 1 > p.unlocked && route.index + 1 < this.routes.length) { p.unlocked = route.index + 1; unlockedNext = true; }
    p.last = route.id;
    saveProgress(p);
    return { passed, stars, newBest, unlockedNext };
  }

  recordQuiz(result) {
    const q = this.progress.quiz;
    q.runs++; q.best = Math.max(q.best, Math.round(result.score)); q.last = Math.round(result.score);
    saveProgress(this.progress);
  }

  setSetting(k, v) { this.progress.settings[k] = v; saveProgress(this.progress); }
  reset() { this.progress = defaultProgress(); saveProgress(this.progress); }
}

function defaultProgress() {
  return { v: 1, unlocked: 0, best: {}, quiz: { best: 0, runs: 0, last: 0 }, last: null,
    settings: { sound: true, unlockAll: false, touchControls: 'auto', cruiseHelp: false } };
}
function loadProgress() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return defaultProgress();
    const p = JSON.parse(raw);
    const d = defaultProgress();
    return { ...d, ...p, quiz: { ...d.quiz, ...(p.quiz || {}) }, settings: { ...d.settings, ...(p.settings || {}) } };
  } catch (e) { return defaultProgress(); }
}
function saveProgress(p) { try { localStorage.setItem(STORE_KEY, JSON.stringify(p)); } catch (e) { /* private mode */ } }
