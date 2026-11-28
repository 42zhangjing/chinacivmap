// 南海诸岛：版式参照自然资源部标准地图（横版中国地图）。
//  1) 主图：断续线（10 段，含台湾岛以东一段）、三沙市岛礁、钓鱼岛及其附属岛屿（黄尾屿、赤尾屿）按真实位置画出并标注名称。
//  2) 附图：右下角「南海诸岛」附图（周边陆地、中国陆地、断续线、岛礁、群岛名），全国尺度时显示，放大到省市尺度后自动收起。
//     点击附图打开三沙市。
// 数据：data/layers/southsea.json（pipeline/88-southsea.mjs）。
const DASH = '#d2352b', DASH_EDGE = 'rgba(20,8,6,0.75)';
const ISLAND = '#f0dc9a';
const THEME_INSET = {
  day: { sea: '#173b5c', land: '#5d6468', china: '#c9b886', edge: 'rgba(0,0,0,0.35)', txt: '#f3e7c4', stroke: 'rgba(8,16,26,0.9)' },
  night: { sea: '#061526', land: '#141d29', china: '#2b3c4f', edge: 'rgba(235,196,112,0.4)', txt: '#f0d89a', stroke: 'rgba(2,6,12,0.95)' },
  parchment: { sea: '#b7ac94', land: '#cec5af', china: '#dfc996', edge: 'rgba(72,48,24,0.48)', txt: '#3a2412', stroke: 'rgba(246,238,218,0.9)' },
};
const SHOW_BELOW_KM = 2600;
// 主图标注锚点：[对齐, x 偏移 px, y 偏移 px, 最小 Rpx]；钓鱼岛标在左、赤尾屿标在右、黄尾屿标在上，任何缩放都不互相压住
const MAIN_ANCHOR = { 钓鱼岛: ['right', -6, 0], 赤尾屿: ['left', 6, 0], 黄尾屿: ['center', 0, -12, 5] };
const INSET_SKIP = new Set(['钓鱼岛', '黄尾屿', '赤尾屿']); // 在附图取景范围（北纬 24.8° 以南）之外
// 附图标注锚点：[对齐, x 偏移(字号倍数), y 偏移(字号倍数), 是否画点]
const INSET_ANCHOR = {
  东沙群岛: ['center', 0, 1.0], 西沙群岛: ['right', -0.4, 0.2], 中沙群岛: ['center', 0, 1.1],
  黄岩岛: ['left', 0.5, 0, true], 南沙群岛: ['center', 0, -1.6], 曾母暗沙: ['left', 0.5, 0, true],
}; // 视口宽度大于此值（全国尺度）时显示附图

let APP = null, L = null, U = 100, paths = null;
let SOUTH_Y = Infinity; // 北纬 18.3° 的世界 y（install 时用投影算）

function ringPath(rings, u, tf) {
  const p = new Path2D();
  for (const r of rings) {
    p.moveTo(...tf(r[0] * u, r[1] * u));
    for (let q = 2; q < r.length; q += 2) p.lineTo(...tf(r[q] * u, r[q + 1] * u));
    p.closePath();
  }
  return p;
}
const centroid = (r) => { let x = 0, y = 0; const n = r.length / 2; for (let q = 0; q < r.length; q += 2) { x += r[q]; y += r[q + 1]; } return [x / n, y / n]; };

// ---------- 主图叠加（每帧绘制：要素很少；放在缓存外，平移到网格外接矩形以南也能看到） ----------
function drawMain(ctx, map) {
  if (!L) return;
  const k = map.k, ox = map.ox, oy = map.oy;
  const X = (x) => (x - ox) * k, Y = (y) => (y - oy) * k;
  const W = map.W, H = map.H;
  // 视口裁剪（世界坐标）
  const vx0 = ox - 200000, vy0 = oy - 200000, vx1 = ox + W / k + 200000, vy1 = oy + H / k + 200000;
  const inView = (x, y) => x > vx0 && x < vx1 && y > vy0 && y < vy1;
  // 手机全国尺度：主图只画北纬约 18.3° 以北（东沙、台湾以东一段等），南海南部只在附图里出现；放大后照常画
  const southCut = map.W <= 720 && map.Rpx() < 3 ? SOUTH_Y : Infinity;
  const inView2 = (x, y) => inView(x, y) && y < southCut;
  ctx.save();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  // 断续线：每段是细长多边形；屏幕上太细时按中线加粗描边
  const lw = Math.max(2, Math.min(5, 9000 * k));
  for (const r of L.dashes) {
    const [cx, cy] = centroid(r); if (!inView2(cx * U, cy * U)) continue;
    // 取多边形最远的两点作为中线端点
    let a = 0, b = 0, best = -1;
    for (let i = 0; i < r.length; i += 2) for (let j = i + 2; j < r.length; j += 2) { const d = (r[i] - r[j]) ** 2 + (r[i + 1] - r[j + 1]) ** 2; if (d > best) { best = d; a = i; b = j; } }
    ctx.beginPath(); ctx.moveTo(X(r[a] * U), Y(r[a + 1] * U)); ctx.lineTo(X(r[b] * U), Y(r[b + 1] * U));
    ctx.strokeStyle = DASH_EDGE; ctx.lineWidth = lw + 2; ctx.stroke();
    ctx.strokeStyle = DASH; ctx.lineWidth = lw; ctx.stroke();
  }
  // 岛礁：真实多边形；屏幕上小于 2 px 时画成小点
  const rDot = Math.max(1.3, Math.min(3, 1200 * k));
  ctx.fillStyle = ISLAND; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 0.8;
  for (const r of L.islands) {
    const [cx, cy] = centroid(r); if (!inView2(cx * U, cy * U)) continue;
    let w = 0; for (let q = 0; q < r.length; q += 2) w = Math.max(w, Math.abs(r[q] - cx), Math.abs(r[q + 1] - cy));
    ctx.beginPath();
    if (w * U * k < 2) ctx.arc(X(cx * U), Y(cy * U), rDot, 0, Math.PI * 2);
    else { ctx.moveTo(X(r[0] * U), Y(r[1] * U)); for (let q = 2; q < r.length; q += 2) ctx.lineTo(X(r[q] * U), Y(r[q + 1] * U)); ctx.closePath(); }
    ctx.fill(); ctx.stroke();
  }
  // 群岛名称：放大到区域尺度后显示
  if (map.Rpx() >= 2.2) {
    ctx.font = `600 ${Math.round(Math.max(12, Math.min(16, map.Rpx() * 1.6)))}px "Noto Serif SC", serif`;
    ctx.textBaseline = 'middle';
    const fsz = Math.round(Math.max(12, Math.min(16, map.Rpx() * 1.6)));
    for (const lb of L.labels) {
      const x = lb.x * U, y = lb.y * U; if (!inView2(x, y)) continue;
      const a = MAIN_ANCHOR[lb.name] || ['center', 0, 6 + fsz / 2];
      if (a[3] && map.Rpx() < a[3]) continue; // 小岛名只在放大后显示（钓鱼岛与黄尾屿相距仅约 25 km）
      ctx.textAlign = a[0];
      const sx = X(x) + a[1], sy = Y(y) + a[2];
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(8,16,26,0.85)'; ctx.strokeText(lb.name, sx, sy);
      ctx.fillStyle = '#f3e7c4'; ctx.fillText(lb.name, sx, sy);
    }
  }
  ctx.restore();
}

// ---------- 附图 ----------
let box = null, cv = null;
// 附图高宽比（导出分享图时用来排版）
export const insetAspect = () => (L ? (L.inset[3] - L.inset[1]) / (L.inset[2] - L.inset[0]) : 1.1);
function paintInset() {
  if (!L || !cv) return;
  const cssW = box.clientWidth - 2 || 150; const cssH = Math.round(cssW * insetAspect());
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr); cv.style.width = cssW + 'px'; cv.style.height = cssH + 'px';
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
  renderInset(c, cssW);
}
// 把附图画到任意 2D 上下文的 (0,0)–(cssW, cssW×高宽比) 范围（屏幕附图与分享图共用）
export function renderInset(c, cssW, { lineScale = 1 } = {}) {
  if (!L) return 0;
  const [x0, y0, x1, y1] = L.inset; // 单位 U
  const s = cssW / (x1 - x0); const cssH = Math.round((y1 - y0) * s);
  const pal = THEME_INSET[APP?.tiles?.theme] || THEME_INSET.day;
  c.save();
  const tf = (x, y) => [(x / U - x0) * s, (y / U - y0) * s];
  c.fillStyle = pal.sea; c.fillRect(0, 0, cssW, cssH);
  c.fillStyle = pal.land; c.fill(ringPath(L.land, U, tf));
  const ch = ringPath(L.china, U, tf);
  c.fillStyle = pal.china; c.fill(ch); c.strokeStyle = pal.edge; c.lineWidth = 0.6; c.stroke(ch);
  // 断续线：沿每段长轴画短粗线
  c.lineCap = 'round';
  for (const r of L.dashes) {
    let a = 0, b = 0, best = -1;
    for (let i = 0; i < r.length; i += 2) for (let j = i + 2; j < r.length; j += 2) { const d = (r[i] - r[j]) ** 2 + (r[i + 1] - r[j + 1]) ** 2; if (d > best) { best = d; a = i; b = j; } }
    const [ax, ay] = tf(r[a] * U, r[a + 1] * U), [bx, by] = tf(r[b] * U, r[b + 1] * U);
    c.beginPath(); c.moveTo(ax, ay); c.lineTo(bx, by);
    c.strokeStyle = DASH_EDGE; c.lineWidth = 3.4 * lineScale; c.stroke();
    c.strokeStyle = DASH; c.lineWidth = 2 * lineScale; c.stroke();
  }
  c.fillStyle = ISLAND;
  for (const r of L.islands) { const [cx, cy] = centroid(r); const [px, py] = tf(cx * U, cy * U); c.beginPath(); c.arc(px, py, 0.9 * lineScale, 0, Math.PI * 2); c.fill(); }
  // 群岛名称（字号随附图宽度；各自错开锚点，避免西沙 / 中沙 / 黄岩岛互相压住）
  const fs = Math.max(8, Math.round(cssW / 21));
  c.font = `600 ${fs}px "Noto Serif SC", serif`; c.textBaseline = 'middle';
  for (const lb of L.labels) {
    if (INSET_SKIP.has(lb.name)) continue;
    const [px, py] = tf(lb.x * U, lb.y * U);
    const a = INSET_ANCHOR[lb.name] || ['center', 0, 1.2];
    if (a[3]) { c.fillStyle = ISLAND; c.beginPath(); c.arc(px, py, 1.4, 0, Math.PI * 2); c.fill(); } // 单点（黄岩岛、曾母暗沙）
    c.textAlign = a[0]; const tx = px + a[1] * fs, ty = py + a[2] * fs;
    c.lineWidth = 2.5; c.strokeStyle = pal.stroke; c.strokeText(lb.name, tx, ty);
    c.fillStyle = pal.txt; c.fillText(lb.name, tx, ty);
  }
  c.restore();
  return cssH;
}
function updateVisibility() {
  if (!box || !APP.map) return;
  const m = APP.map, viewKm = m.W / m.k / 1000;
  // 主图视口已经包含曾母暗沙（南海诸岛最南端）时，真实位置已完整可见，不再重复附图（竖屏常见）
  const z = L?.labels.find((l) => l.name === '曾母暗沙');
  const sx = z ? (z.x * U - m.ox) * m.k : -1, sy = z ? (z.y * U - m.oy) * m.k : -1;
  const southVisible = z && sx > 0 && sx < m.W && sy > 0 && sy < m.H - 40;
  // 手机竖屏全国视图也显示附图（主图按大陆取景，南海诸岛看附图）；宽屏下主图已含整个南海时不重复
  const show = !!L && viewKm >= SHOW_BELOW_KM && (!southVisible || m.W <= 720);
  if (box.hidden === show) box.hidden = !show;
}

export async function install(app) {
  APP = app; const map = app.map; if (!map || !app.store.has('southsea')) return;
  // 附图容器：放在右下角视角区（图例之上）
  box = document.createElement('div'); box.id = 'southsea-inset'; box.className = 'panel'; box.hidden = true;
  box.setAttribute('role', 'button'); box.tabIndex = 0;
  box.title = '南海诸岛（版式参照自然资源部标准地图）——点击打开三沙市';
  box.setAttribute('aria-label', '南海诸岛附图，点击打开三沙市');
  box.innerHTML = '<canvas></canvas><div class="ssi-title">南海诸岛</div>';
  cv = box.querySelector('canvas');
  const area = document.getElementById('lens-area'), legend = document.getElementById('legend');
  if (area && legend) area.insertBefore(box, legend); else document.getElementById('stage').appendChild(box);
  const open = () => {
    app.focusPlace({ kind: 'city', ad: 460300, name: '三沙市', sub: '海南省' }); // adcode 在 civ 城市表里是数字
  };
  box.addEventListener('click', open);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });

  L = await app.store.layer('southsea'); U = L.unit || 100;
  app.southsea = { renderInset, insetAspect, repaint: paintInset };
  if (Array.isArray(app.tiles?.onThemeChange)) app.tiles.onThemeChange.push(() => paintInset());
  { const { project } = await import('./proj.js'); SOUTH_Y = project(113, 18.3)[1]; }
  map.staticOverlays.push({ draw: drawMain });
  const draw0 = map.draw.bind(map); map.draw = function () { draw0(); updateVisibility(); };
  let t = 0; window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { paintInset(); updateVisibility(); }, 150); });
  updateVisibility();
  // 等字体就绪再画（群岛名用 Noto Serif SC）
  (document.fonts?.ready || Promise.resolve()).then(() => paintInset());
  paintInset();
  map.requestFrame();
}
