// signs.js — Japanese road sign library.
// Each entry: shape/colour drawer + plain-language meaning + the rule it enforces + quiz hint.
// Artwork is a simplified stylisation drawn with canvas paths (no image assets).
// Sign categories follow Japan's 道路標識: 規制標識 (regulatory), 指示標識 (instruction),
// 警戒標識 (warning), plus 道路標示 (road paint) shown in the "marking" category.

export const FONT_JA = "'Noto Sans JP','Hiragino Kaku Gothic ProN','Yu Gothic','Meiryo',sans-serif";
const RED = '#d4141c', BLUE = '#0a4fb3', YELLOW = '#f6c500', WHITE = '#ffffff', BLACK = '#111';

function pathRegularPoly(ctx, n, r, rot = -Math.PI / 2) {
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.closePath();
}
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}
function text(ctx, str, x, y, size, color, weight = 700) {
  ctx.fillStyle = color; ctx.font = `${weight} ${size}px ${FONT_JA}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(str, x, y);
}
function diamond(ctx, r, fill, border) {
  ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0); ctx.closePath();
  ctx.fillStyle = border; ctx.fill();
  const q = r * 0.84;
  ctx.beginPath(); ctx.moveTo(0, -q); ctx.lineTo(q, 0); ctx.lineTo(0, q); ctx.lineTo(-q, 0); ctx.closePath();
  ctx.fillStyle = fill; ctx.fill();
}
function person(ctx, x, y, s, color) {
  ctx.fillStyle = color; ctx.strokeStyle = color; ctx.lineWidth = s * 0.14; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(x, y - s * 0.42, s * 0.14, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.moveTo(x, y - s * 0.26); ctx.lineTo(x, y + s * 0.1);
  ctx.moveTo(x, y - s * 0.18); ctx.lineTo(x - s * 0.2, y + s * 0.02);
  ctx.moveTo(x, y - s * 0.18); ctx.lineTo(x + s * 0.2, y - s * 0.02);
  ctx.moveTo(x, y + s * 0.1); ctx.lineTo(x - s * 0.16, y + s * 0.42);
  ctx.moveTo(x, y + s * 0.1); ctx.lineTo(x + s * 0.18, y + s * 0.42); ctx.stroke();
}

// Every drawer paints into a unit box centred on (0,0), nominal width `s`.
const DRAW = {
  // 止まれ — inverted red triangle (NOT an octagon). Since July 2017: 止まれ + "STOP".
  stop(ctx, s) {
    const r = s * 0.62;
    const tri = (rad) => { ctx.beginPath(); for (let i = 0; i < 3; i++) { const a = Math.PI / 2 + (i / 3) * Math.PI * 2; const x = Math.cos(a) * rad, y = Math.sin(a) * rad - s * 0.08; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); } ctx.closePath(); };
    tri(r); ctx.fillStyle = RED; ctx.fill();
    tri(r * 0.72); ctx.fillStyle = WHITE; ctx.fill();
    text(ctx, '止まれ', 0, -s * 0.2, s * 0.2, RED, 900);
    text(ctx, 'STOP', 0, -s * 0.02, s * 0.12, RED, 900);
  },
  // 徐行 — "slow down so you can stop at once"; also an inverted triangle.
  slow(ctx, s) {
    const r = s * 0.62;
    const tri = (rad) => { ctx.beginPath(); for (let i = 0; i < 3; i++) { const a = Math.PI / 2 + (i / 3) * Math.PI * 2; const x = Math.cos(a) * rad, y = Math.sin(a) * rad - s * 0.08; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); } ctx.closePath(); };
    tri(r); ctx.fillStyle = RED; ctx.fill();
    tri(r * 0.72); ctx.fillStyle = WHITE; ctx.fill();
    text(ctx, '徐行', 0, -s * 0.2, s * 0.2, RED, 900);
    text(ctx, 'SLOW', 0, -s * 0.02, s * 0.12, RED, 900);
  },
  // 一方通行 — blue rectangle, white arrow: traffic may only go the way the arrow points.
  'one-way'(ctx, s, p) {
    const w = s * 1.0, h = s * 0.7;
    roundRectPath(ctx, -w / 2, -h / 2, w, h, s * 0.06); ctx.fillStyle = BLUE; ctx.fill();
    ctx.strokeStyle = WHITE; ctx.lineWidth = s * 0.03; roundRectPath(ctx, -w / 2 + s * 0.04, -h / 2 + s * 0.04, w - s * 0.08, h - s * 0.08, s * 0.04); ctx.stroke();
    ctx.save(); ctx.rotate(p && p.angle != null ? p.angle : -Math.PI / 2 + Math.PI / 2 * 0);
    ctx.fillStyle = WHITE;
    ctx.beginPath(); ctx.moveTo(-w * 0.34, -h * 0.1); ctx.lineTo(w * 0.1, -h * 0.1); ctx.lineTo(w * 0.1, -h * 0.28);
    ctx.lineTo(w * 0.38, 0); ctx.lineTo(w * 0.1, h * 0.28); ctx.lineTo(w * 0.1, h * 0.1); ctx.lineTo(-w * 0.34, h * 0.1); ctx.closePath(); ctx.fill();
    ctx.restore();
  },
  // 車両進入禁止 — red disc, white bar: no vehicle may enter from this side.
  'no-entry'(ctx, s) {
    ctx.beginPath(); ctx.arc(0, 0, s * 0.5, 0, 7); ctx.fillStyle = RED; ctx.fill();
    ctx.fillStyle = WHITE; ctx.fillRect(-s * 0.36, -s * 0.09, s * 0.72, s * 0.18);
  },
  // 最高速度 — white disc, red ring, black number (km/h).
  speed(ctx, s, p) {
    const lim = (p && p.limit) || 40;
    ctx.beginPath(); ctx.arc(0, 0, s * 0.5, 0, 7); ctx.fillStyle = RED; ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, s * 0.36, 0, 7); ctx.fillStyle = WHITE; ctx.fill();
    text(ctx, String(lim), 0, s * 0.02, s * (lim >= 100 ? 0.26 : 0.34), BLACK, 900);
  },
  // 最高速度規制終了 — white disc with grey ring and black diagonal bars.
  'speed-end'(ctx, s) {
    ctx.beginPath(); ctx.arc(0, 0, s * 0.5, 0, 7); ctx.fillStyle = '#bbb'; ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, s * 0.4, 0, 7); ctx.fillStyle = WHITE; ctx.fill();
    ctx.strokeStyle = BLACK; ctx.lineWidth = s * 0.05; ctx.lineCap = 'butt';
    for (const o of [-0.2, 0, 0.2]) { ctx.beginPath(); ctx.moveTo(-s * 0.3 + s * o * 0.2, s * 0.3); ctx.lineTo(s * 0.3 + s * o * 0.2, -s * 0.3); ctx.stroke(); }
    ctx.save(); ctx.beginPath(); ctx.arc(0, 0, s * 0.4, 0, 7); ctx.clip();
    ctx.strokeStyle = '#999'; ctx.lineWidth = s * 0.045;
    for (const o of [-0.22, 0.22]) { ctx.beginPath(); ctx.moveTo(-s * 0.5 + o * s, s * 0.5); ctx.lineTo(s * 0.5 + o * s, -s * 0.5); ctx.stroke(); }
    ctx.restore();
  },
  // 環状の交差点における右回り通行 — blue disc, three white arrows chasing each other CLOCKWISE.
  roundabout(ctx, s) {
    ctx.beginPath(); ctx.arc(0, 0, s * 0.5, 0, 7); ctx.fillStyle = BLUE; ctx.fill();
    ctx.strokeStyle = WHITE; ctx.fillStyle = WHITE; ctx.lineWidth = s * 0.075; ctx.lineCap = 'butt';
    const R = s * 0.27;
    for (let k = 0; k < 3; k++) {
      const a0 = -Math.PI / 2 + k * (Math.PI * 2 / 3) + 0.25, a1 = a0 + 1.35;
      ctx.beginPath(); ctx.arc(0, 0, R, a0, a1); ctx.stroke();            // increasing angle = clockwise on screen
      const x = Math.cos(a1) * R, y = Math.sin(a1) * R, h = a1 + Math.PI / 2;
      ctx.save(); ctx.translate(x, y); ctx.rotate(h);
      ctx.beginPath(); ctx.moveTo(s * 0.12, 0); ctx.lineTo(-s * 0.06, s * 0.11); ctx.lineTo(-s * 0.06, -s * 0.11); ctx.closePath(); ctx.fill(); ctx.restore();
    }
  },
  // ゾーン30 — area speed limit 30 km/h (residential "Zone 30" areas).
  zone30(ctx, s) {
    const w = s * 0.9, h = s * 1.0;
    roundRectPath(ctx, -w / 2, -h / 2, w, h, s * 0.05); ctx.fillStyle = BLUE; ctx.fill();
    ctx.beginPath(); ctx.arc(0, -h * 0.1, s * 0.3, 0, 7); ctx.fillStyle = RED; ctx.fill();
    ctx.beginPath(); ctx.arc(0, -h * 0.1, s * 0.22, 0, 7); ctx.fillStyle = WHITE; ctx.fill();
    text(ctx, '30', 0, -h * 0.09, s * 0.26, BLACK, 900);
    text(ctx, 'ゾーン30', 0, h * 0.28, s * 0.15, WHITE, 900);
    text(ctx, 'ZONE 30', 0, h * 0.42, s * 0.1, WHITE, 800);
  },
  // 横断歩道 — blue square, white triangle with walking pedestrian (instruction sign).
  crosswalk(ctx, s) {
    roundRectPath(ctx, -s * 0.5, -s * 0.5, s, s, s * 0.06); ctx.fillStyle = BLUE; ctx.fill();
    ctx.beginPath(); ctx.moveTo(0, -s * 0.4); ctx.lineTo(s * 0.4, s * 0.34); ctx.lineTo(-s * 0.4, s * 0.34); ctx.closePath(); ctx.fillStyle = WHITE; ctx.fill();
    person(ctx, 0, s * 0.1, s * 0.5, BLUE);
  },
  // 学校、幼稚園、保育所等あり — yellow diamond, two children.
  'school-ahead'(ctx, s) {
    diamond(ctx, s * 0.62, YELLOW, WHITE);
    ctx.lineWidth = s * 0.04; ctx.strokeStyle = BLACK; ctx.strokeRect(0, 0, 0, 0);
    person(ctx, -s * 0.1, s * 0.04, s * 0.38, BLACK);
    person(ctx, s * 0.14, s * 0.1, s * 0.3, BLACK);
  },
  // 通学路 — blue square: designated school route.
  'school-route'(ctx, s) {
    roundRectPath(ctx, -s * 0.5, -s * 0.5, s, s, s * 0.06); ctx.fillStyle = BLUE; ctx.fill();
    person(ctx, -s * 0.14, -s * 0.06, s * 0.34, WHITE);
    person(ctx, s * 0.14, 0, s * 0.28, WHITE);
    text(ctx, '通学路', 0, s * 0.34, s * 0.2, WHITE, 900);
  },
  // 踏切あり — yellow diamond with the front of a train.
  railway(ctx, s) {
    diamond(ctx, s * 0.62, YELLOW, WHITE);
    ctx.fillStyle = BLACK; roundRectPath(ctx, -s * 0.17, -s * 0.2, s * 0.34, s * 0.4, s * 0.05); ctx.fill();
    ctx.fillStyle = YELLOW; ctx.fillRect(-s * 0.11, -s * 0.14, s * 0.22, s * 0.13);
    ctx.fillStyle = YELLOW; ctx.beginPath(); ctx.arc(-s * 0.09, s * 0.12, s * 0.035, 0, 7); ctx.arc(s * 0.09, s * 0.12, s * 0.035, 0, 7); ctx.fill();
    ctx.strokeStyle = BLACK; ctx.lineWidth = s * 0.03; ctx.beginPath(); ctx.moveTo(-s * 0.2, s * 0.28); ctx.lineTo(-s * 0.1, s * 0.2); ctx.moveTo(s * 0.2, s * 0.28); ctx.lineTo(s * 0.1, s * 0.2); ctx.stroke();
  },
  // 優先道路 — yellow diamond with a white border: traffic here has priority at junctions.
  'priority-road'(ctx, s) { diamond(ctx, s * 0.62, YELLOW, WHITE); ctx.strokeStyle = '#333'; ctx.lineWidth = s * 0.02; ctx.beginPath(); ctx.moveTo(0, -s * 0.62); ctx.lineTo(s * 0.62, 0); ctx.lineTo(0, s * 0.62); ctx.lineTo(-s * 0.62, 0); ctx.closePath(); ctx.stroke(); },
  // 信号機あり — yellow diamond, traffic light.
  'signal-ahead'(ctx, s) {
    diamond(ctx, s * 0.62, YELLOW, WHITE);
    ctx.fillStyle = BLACK; roundRectPath(ctx, -s * 0.24, -s * 0.1, s * 0.48, s * 0.2, s * 0.05); ctx.fill();
    [['#2bd36b', -0.14], ['#ffd23c', 0], ['#ff3b30', 0.14]].forEach(([c, x]) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x * s, 0, s * 0.055, 0, 7); ctx.fill(); });
  },
  // 幅員減少 / generic narrow-road warning (diamond)
  'narrow-road'(ctx, s) {
    diamond(ctx, s * 0.62, YELLOW, WHITE);
    ctx.strokeStyle = BLACK; ctx.lineWidth = s * 0.07; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-s * 0.2, -s * 0.28); ctx.lineTo(-s * 0.08, 0); ctx.lineTo(-s * 0.2, s * 0.28);
    ctx.moveTo(s * 0.2, -s * 0.28); ctx.lineTo(s * 0.08, 0); ctx.lineTo(s * 0.2, s * 0.28); ctx.stroke();
  },
};

// Library: the facts. `quiz` describes the correct *reaction* in sign-quiz mode.
export const SIGNS = {
  stop: {
    ja: '止まれ', en: 'Stop (一時停止)', category: 'regulatory',
    look: 'Red inverted triangle with a white centre. Japan does NOT use an octagon.',
    meaning: 'Come to a complete stop at the white stop line, then check both directions.',
    rule: 'Stop with the wheels fully stopped just before the stop line (or before the junction if there is no line). Only go when it is safe, giving way to traffic on the road you are entering.',
    article: '道路交通法 第43条 (一時停止) ・ 第36条', points: 2, fine: '7,000円 (普通車)',
    quiz: { expect: 'stop' },
  },
  slow: {
    ja: '徐行', en: 'Slow down (徐行)', category: 'regulatory',
    look: 'Inverted triangle sign with 徐行 (and SLOW).',
    meaning: 'Drive slowly enough to stop immediately — about 10 km/h or less is the usual guide.',
    rule: '徐行 means a speed at which you can stop at once. It is also required by law at blind junctions without signals, when turning, and near some pedestrians.',
    article: '道路交通法 第2条20号 (徐行の定義) ・ 第42条', quiz: { expect: 'speed', value: 10, leadDist: 12 },
  },
  roundabout: {
    ja: '環状の交差点における右回り通行', en: 'Roundabout — keep circulating clockwise (環状交差点)', category: 'instruction',
    look: 'Blue disc with three white arrows following each other CLOCKWISE.',
    meaning: 'A roundabout ahead. Traffic circulates clockwise (right-handed), you join it by turning LEFT and keep to the left of the island.',
    rule: 'Slow down (徐行) when entering and inside. Vehicles already in the circle have priority; give way to them (they come from your right). Do not signal on entry; signal LEFT when leaving, from just after the exit before yours, and watch for pedestrians at each exit. (Article numbers for the 環状交差点 rules: 第35条の2 / 第37条の2 — please double-check locally.)',
    article: '道路交通法 第35条の2・第37条の2 (要確認)', quiz: { expect: 'info' },
  },
  'one-way': {
    ja: '一方通行', en: 'One way (一方通行)', category: 'regulatory',
    look: 'Blue rectangle with a white arrow.',
    meaning: 'Vehicles may only travel in the direction of the arrow.',
    rule: 'Entering against the arrow, or reversing the wrong way, is a violation (通行禁止違反) no matter how short the distance.',
    article: '道路交通法 第8条', points: 2, fine: '7,000円 (普通車)',
    quiz: { expect: 'info' },
  },
  'no-entry': {
    ja: '車両進入禁止', en: 'No vehicle entry (車両進入禁止)', category: 'regulatory',
    look: 'Red disc with a white horizontal bar.',
    meaning: 'No vehicles may enter from this side — usually the exit end of a one-way street.',
    rule: 'Do not turn or drive into the road past this sign.',
    article: '道路交通法 第8条', points: 2, fine: '7,000円 (普通車)',
    quiz: { expect: 'info' },
  },
  speed: {
    ja: '最高速度', en: 'Maximum speed (最高速度)', category: 'regulatory',
    look: 'White disc, red ring, black number.',
    meaning: 'The number is the maximum speed in km/h until a different limit or the end-of-restriction sign.',
    rule: 'Never exceed the posted limit. With no sign: 60 km/h on ordinary roads that have a centre line or lane markings, and 30 km/h on roads without a centre line (since 1 Sept 2026).',
    article: '道路交通法 第22条 ・ 同施行令 第11条', quiz: { expect: 'speed' },
  },
  'speed-end': {
    ja: '最高速度規制終了', en: 'End of speed restriction', category: 'regulatory',
    look: 'White disc with a grey ring and black diagonal bars.',
    meaning: 'The special speed restriction ends here; the default limit applies again.',
    rule: 'Return to the limit that applies to the road without a sign — do not assume the old limit still applies.',
    article: '道路標識、区画線及び道路標示に関する命令', quiz: { expect: 'info' },
  },
  zone30: {
    ja: 'ゾーン30', en: 'Zone 30 area', category: 'regulatory',
    look: 'Blue panel with a "30" speed disc and 区域内.',
    meaning: 'Whole residential area limited to 30 km/h until you pass the end-of-zone sign.',
    rule: 'Keep to 30 km/h everywhere in the zone, including side streets, and expect children and cyclists.',
    article: '道路交通法 第4条 (都道府県公安委員会の規制)', quiz: { expect: 'speed', value: 30, leadDist: 15 },
  },
  crosswalk: {
    ja: '横断歩道', en: 'Pedestrian crossing (横断歩道)', category: 'instruction',
    look: 'Blue square with a white triangle and a walking pedestrian.',
    meaning: 'A marked pedestrian crossing is here (zebra stripes on the road).',
    rule: 'Be able to stop before the crossing. If anyone is crossing OR about to cross you must stop before the line and let them pass — pedestrians have absolute priority.',
    article: '道路交通法 第38条', points: 2, fine: '9,000円 (普通車)', quiz: { expect: 'speed', value: 30, leadDist: 20 },
  },
  'school-ahead': {
    ja: '学校、幼稚園、保育所等あり', en: 'School / kindergarten ahead', category: 'warning',
    look: 'Yellow diamond with two children.',
    meaning: 'Children may appear suddenly ahead.',
    rule: 'Slow down, scan pavements and between parked cars, and be ready to stop. Hitting a child is never "unavoidable" if you were going too fast for the conditions.',
    article: '道路交通法 第70条 (安全運転義務)', quiz: { expect: 'speed', value: 30, leadDist: 20 },
  },
  'school-route': {
    ja: '通学路', en: 'Designated school route', category: 'instruction',
    look: 'Blue square with children and the word 通学路.',
    meaning: 'Children walk to school along this road.',
    rule: 'Many school routes have reduced limits (commonly 30 km/h) and may restrict vehicles at commuting times — follow the posted limit and drive extra carefully.',
    article: '道路交通法 第4条 ・ 第70条', quiz: { expect: 'speed', value: 30, leadDist: 15 },
  },
  railway: {
    ja: '踏切あり', en: 'Railway crossing ahead (踏切)', category: 'warning',
    look: 'Yellow diamond with the front of a train.',
    meaning: 'A level crossing is ahead.',
    rule: 'Stop just before the crossing (before the stop line), look and listen both ways, and only then cross — even if the barrier is up and no train is visible. The only exception is a crossing with a traffic signal that shows green.',
    article: '道路交通法 第33条', points: 2, fine: '9,000円 (普通車)', quiz: { expect: 'stop-ahead' },
  },
  'priority-road': {
    ja: '優先道路', en: 'Priority road', category: 'instruction',
    look: 'Yellow diamond with a white border.',
    meaning: 'At unsignalled junctions, traffic on this road has priority over the crossing road.',
    rule: 'If you are on the crossing road, slow down and give way. On the priority road you still have to watch out — priority does not remove your duty to drive safely.',
    article: '道路交通法 第36条', points: 2, fine: '7,000円 (優先道路通行車妨害)', quiz: { expect: 'info' },
  },
  'signal-ahead': {
    ja: '信号機あり', en: 'Traffic signal ahead', category: 'warning',
    look: 'Yellow diamond with a traffic light.',
    meaning: 'Traffic signals ahead — be ready to stop.',
    rule: 'Green: go (yielding to pedestrians/oncoming where required). Yellow: stop at the line unless you are so close you cannot stop safely. Red: stop. Pedestrian green flashing: do not start crossing.',
    article: '道路交通法 第7条 ・ 同施行令 第2条', quiz: { expect: 'info' },
  },
  'narrow-road': {
    ja: '幅員減少', en: 'Road narrows', category: 'warning',
    look: 'Yellow diamond with two squeezing lines.',
    meaning: 'The road is narrower ahead.',
    rule: 'Slow down. If an obstacle is on your side, stop or slow and let oncoming vehicles pass first (the official driver manual 交通の方法に関する教則).',
    article: '交通の方法に関する教則', quiz: { expect: 'info' },
  },
};

/** Draw a sign centred at (x,y) with nominal width `size` (canvas units). */
export function drawSign(ctx, id, x, y, size, params = {}) {
  const fn = DRAW[id];
  if (!fn) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = size * 0.08; ctx.shadowOffsetY = size * 0.03;
  fn(ctx, size, params);
  ctx.restore();
}

export const SIGN_IDS = Object.keys(SIGNS);
export function signInfo(id) { return SIGNS[id]; }
