// 《文明 VI》式手绘地块：程序化精灵 + 分块离屏缓存。
//
// 每格由三层组成，全部来自真实数据（civ.hex.terrain/relief/feature、terrain.hex 的土地覆盖份额 lc*、海拔、海深）：
//   1. 底色：主导地形色 + 30% 土地覆盖混合 + 高海拔尘色 + 起伏明暗 + 西北光照的坡向阴影 + ±4% 随机明暗
//   2. 地表纹理精灵（裁成六边形）：草丛、平原、沙丘、冻土、雪、农田（份额越高田块越满；北纬 31° 以南画水田）、沼泽、冲积平原、岩石、水波
//   3. 立体图章精灵：丘陵、山脉（雪顶按格内最高海拔 / 冰雪覆盖份额）、树林（树数随林地份额）、芦苇、绿洲棕榈、城镇（随建成区份额；特大城市核心画摩天楼）
//   放大后（Rpx ≥ 28）再加改良设施小图标：矿井、油井架、风机、水坝（来自 energy 图层，放大时才载入）。
// 境外陆地压暗去饱和（雾），海洋按 terrain.seaDepth 由浅到深，海岸画浅滩与白色浪花线。
//
// 性能：地块画进按「缩放档 × 世界分块」缓存的离屏画布（每块 512 设备像素，LRU）。
// 地图的视口缓存重建时只是把这些分块贴上去，再叠视角色、边界与其它叠加层；切换视角不重画地块。
// 缩放档为 2^(n/3)，取不小于当前比例的那一档（只缩小不放大，保持清晰）。单次重建最多花 ~50 ms 画新分块，
// 其余分块先用纯色底图顶上，随后补画。
//
// 视角模式（由视角 compute() 结果的 tiles 字段声明）：
//   {mode:'full'}                         地形视角：完整地块
//   {mode:'dim', dim:0.5, tint:(i)=>色|null} 底图压暗，个别格叠色（资源视角）
//   缺省                                   数据视角：中国境内格先去饱和，再以 map.fill[i]（视角色）半透明覆盖
//
// 本模块给 app 增加：
//   app.tiles = {
//     provColor(adcode) → '#rrggbb'   省级单位的「玩家色」（贪心 12 色，相邻省不同色）
//     groundColor(i)    → '#rrggbb'   该格平面底色（小地图 / 图例可用）
//     urbanLevel(i)     → 0..5        该格城镇图章等级（0 = 无；5 = 特大城市核心摩天楼）
//     lod(map?)         → 'far'|'mid'|'near'|'close'（按六边形外接半径 Rpx：<10 / <22 / <44 / ≥44）
//     invalidate()                    清空分块缓存并重画
//     stats                           {chunks, built, lastChunkMs, sprites}
//   }
// 同时设置 map.tileRenderer（见 map.js），并把 main.js 默认的金色省界线换成本模块的省界（内侧玩家色光带 + 暗线 + 虚线 + 国界）。

const SQ3 = Math.sqrt(3);
const TAU = Math.PI * 2;
const CORNERS = [0, 1, 2, 3, 4, 5].map((k) => { const a = (Math.PI / 180) * (60 * k - 30); return [Math.cos(a), Math.sin(a)]; });
const DIR_EDGE = [[0, 1], [5, 0], [4, 5], [3, 4], [2, 3], [1, 2]];
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

// ---------- 颜色 ----------
const PAL = {
  grassland: [122, 160, 72], plains: [168, 160, 86], desert: [212, 186, 128], tundra: [140, 146, 118], snow: [232, 238, 242],
  lake: [64, 146, 202], coast: [45, 109, 151], ocean: [27, 66, 102], deep: [13, 42, 71], fog: [22, 44, 68],
};
const LC = [ // 土地覆盖份额字段 → 颜色
  ['lcTree', [63, 106, 53]], ['lcShrub', [160, 150, 98]], ['lcGrass', [169, 179, 90]], ['lcCrop', [194, 184, 78]], ['lcBuilt', [138, 131, 120]],
  ['lcBare', [191, 174, 149]], ['lcSnow', [232, 238, 242]], ['lcWetland', [79, 138, 110]],
];
const FEAT_TINT = { forest: [[52, 96, 46], 0.34], jungle: [[36, 86, 40], 0.5], marsh: [[86, 138, 112], 0.3], floodplain: [[178, 176, 90], 0.22], oasis: [[106, 150, 68], 0.32] };
const PLAYER = ['#d8483f', '#3b7dd8', '#e2b23a', '#3aa865', '#9a58d0', '#e57c32', '#2fb3b0', '#d9549b', '#8cb83a', '#5b6fd8', '#b8653a', '#56c1e6'];
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scl = (a, f) => [a[0] * f, a[1] * f, a[2] * f];
const toHex = (c) => '#' + ((1 << 24) | (clamp(Math.round(c[0]), 0, 255) << 16) | (clamp(Math.round(c[1]), 0, 255) << 8) | clamp(Math.round(c[2]), 0, 255)).toString(16).slice(1);
// 量化到 3 级步长，减少填充批次
const toHexQ = (c) => toHex([Math.round(c[0] / 3) * 3, Math.round(c[1] / 3) * 3, Math.round(c[2] / 3) * 3]);
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

// ---------- 随机数 ----------
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
function hashInt(i) { let x = (i + 0x9e3779b9) >>> 0; x = Math.imul(x ^ (x >>> 16), 0x85ebca6b); x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35); return (x ^ (x >>> 16)) >>> 0; }
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- 精灵图集 ----------
const PAGE = 2048;
const ATLAS = { pages: [], cur: null, count: 0 };
function allocSprite(w, h) {
  let p = ATLAS.cur;
  if (p && p.x + w > PAGE) { p.x = 0; p.y += p.rowH + 2; p.rowH = 0; }
  if (!p || p.y + h > PAGE) {
    const cv = document.createElement('canvas'); cv.width = cv.height = PAGE;
    p = ATLAS.cur = { cv, g: cv.getContext('2d'), x: 0, y: 0, rowH: 0 }; ATLAS.pages.push(p);
    if (ATLAS.pages.length > 8) { // 极端情况：图集过大时整体丢弃重来
      ATLAS.pages = [p]; SPRITES.clear();
    }
  }
  const r = { cv: p.cv, g: p.g, x: p.x, y: p.y, w, h }; p.x += w + 2; p.rowH = Math.max(p.rowH, h); ATLAS.count++;
  return r;
}
const SPRITES = new Map();
const RB = [8, 16, 32, 64, 128]; // 精灵的设备像素半径档
const pickRb = (Rd) => RB.find((b) => b >= Rd * 0.85) || RB[RB.length - 1];
// kind: 'tex'（裁成六边形）| 'stamp'（可向上溢出）| 'icon'
function getSprite(kind, key, Rb) {
  const id = kind + '|' + key + '|' + Rb;
  let s = SPRITES.get(id); if (s) return s;
  const R = Rb;
  let w, h, ax, ay;
  if (kind === 'tex') { w = Math.ceil(SQ3 * R) + 2; h = 2 * R + 2; ax = w / 2; ay = h / 2; }
  else if (kind === 'icon') { w = h = Math.ceil(R * 0.62) + 2; ax = w / 2; ay = h / 2; }
  else { w = Math.ceil(2.3 * R); h = Math.ceil(2.6 * R); ax = w / 2; ay = Math.round(1.65 * R); }
  const a = allocSprite(w, h);
  const g = a.g; g.save(); g.beginPath(); g.rect(a.x, a.y, w, h); g.clip(); g.translate(a.x + ax, a.y + ay);
  try {
    const rand = rng(hashStr(kind + key));
    if (kind === 'tex') { g.beginPath(); hexAt(g, 0, 0, R * 1.01); g.clip(); paintTex(g, key, R, rand); }
    else if (kind === 'icon') paintIcon(g, key, R * 0.3);
    else paintStamp(g, key, R, rand);
  } catch (e) { console.warn('sprite', id, e); }
  g.restore();
  s = { cv: a.cv, x: a.x, y: a.y, w, h, ax, ay, Rb }; SPRITES.set(id, s);
  return s;
}
function blit(ctx, s, px, py, Rd) {
  const f = Rd / s.Rb;
  ctx.drawImage(s.cv, s.x, s.y, s.w, s.h, px - s.ax * f, py - s.ay * f, s.w * f, s.h * f);
}
function hexAt(g, x, y, r) { g.moveTo(x + CORNERS[0][0] * r, y + CORNERS[0][1] * r); for (let c = 1; c < 6; c++) g.lineTo(x + CORNERS[c][0] * r, y + CORNERS[c][1] * r); g.closePath(); }

// ---------- 纹理画笔 ----------
function inHex(x, y, R) { const ax = Math.abs(x), ay = Math.abs(y); return ay <= R && ax <= R * SQ3 / 2 && ay <= R - ax / SQ3; }
function scatter(rand, R, n, fn) { for (let k = 0; k < n; k++) { const x = (rand() * 2 - 1) * R * 0.9, y = (rand() * 2 - 1) * R; if (inHex(x, y, R * 1.05)) fn(x, y, k); } }
function blotches(g, rand, R, cols, n) { // 大块柔和明暗，打破单色
  for (let k = 0; k < n; k++) {
    const x = (rand() * 2 - 1) * R * 0.8, y = (rand() * 2 - 1) * R * 0.8, r = R * (0.25 + rand() * 0.45);
    const gr = g.createRadialGradient(x, y, 0, x, y, r); const c = cols[k % cols.length];
    gr.addColorStop(0, c); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
}
function tufts(g, rand, R, n, dark, light, len) {
  g.lineCap = 'round';
  const lw = Math.max(0.6, R * 0.022);
  for (const [col, m] of [[dark, n], [light, n * 0.6]]) {
    g.strokeStyle = col; g.lineWidth = lw; g.beginPath();
    scatter(rand, R, m, (x, y) => { const l = len * (0.6 + rand() * 0.6); g.moveTo(x - l * 0.5, y); g.lineTo(x - l * 0.7, y - l); g.moveTo(x, y); g.lineTo(x + l * 0.05, y - l * 1.2); g.moveTo(x + l * 0.5, y); g.lineTo(x + l * 0.7, y - l); });
    g.stroke();
  }
}
function paintTex(g, key, R, rand) {
  const [kind, a1] = key.split(':');
  const detail = R >= 24;
  const nScale = Math.min(1, (R * R) / 1600); // 每格的笔画数随尺寸增长，但有上限
  switch (kind) {
    case 'grass': {
      blotches(g, rand, R, ['rgba(60,100,30,0.18)', 'rgba(210,225,130,0.14)'], 4);
      if (R >= 12) tufts(g, rand, R, 10 + 140 * nScale, 'rgba(34,66,22,0.32)', 'rgba(225,240,160,0.26)', R * 0.07);
      break;
    }
    case 'plains': {
      blotches(g, rand, R, ['rgba(120,100,40,0.16)', 'rgba(250,240,170,0.16)'], 4);
      if (R >= 12) {
        tufts(g, rand, R, 6 + 70 * nScale, 'rgba(100,84,30,0.28)', 'rgba(250,240,180,0.24)', R * 0.05);
        g.strokeStyle = 'rgba(120,100,50,0.16)'; g.lineWidth = Math.max(0.6, R * 0.015); g.beginPath();
        scatter(rand, R, 4 + 20 * nScale, (x, y) => { const l = R * (0.08 + rand() * 0.12); g.moveTo(x - l, y); g.lineTo(x + l, y + l * 0.1); }); g.stroke();
      }
      break;
    }
    case 'desert': {
      blotches(g, rand, R, ['rgba(160,110,60,0.16)', 'rgba(255,240,205,0.2)'], 4);
      const n = 3 + Math.round(5 * Math.min(1, R / 32)), ang = (rand() - 0.5) * 0.6;
      g.save(); g.rotate(ang); g.lineCap = 'round';
      for (let k = 0; k < n; k++) {
        const y = -R + ((k + 0.5) / n) * 2 * R + (rand() - 0.5) * R * 0.15, x = (rand() - 0.5) * R * 0.6, w = R * (0.35 + rand() * 0.4), hh = R * 0.12;
        g.beginPath(); g.moveTo(x - w, y + hh * 0.3); g.quadraticCurveTo(x, y - hh, x + w, y + hh * 0.3); g.quadraticCurveTo(x, y + hh * 0.2, x - w, y + hh * 0.3);
        g.fillStyle = 'rgba(150,104,56,0.26)'; g.fill();
        g.beginPath(); g.moveTo(x - w, y + hh * 0.25); g.quadraticCurveTo(x, y - hh * 1.05, x + w, y + hh * 0.25);
        g.strokeStyle = 'rgba(255,244,214,0.5)'; g.lineWidth = Math.max(0.6, R * 0.025); g.stroke();
      }
      g.restore();
      if (detail) { g.fillStyle = 'rgba(120,85,45,0.25)'; scatter(rand, R, 40 * nScale, (x, y) => g.fillRect(x, y, R * 0.015 + 0.5, R * 0.015 + 0.5)); }
      break;
    }
    case 'tundra': {
      blotches(g, rand, R, ['rgba(70,80,60,0.18)', 'rgba(215,212,190,0.18)'], 5);
      if (R >= 12) {
        g.fillStyle = 'rgba(60,72,52,0.38)'; scatter(rand, R, 20 + 90 * nScale, (x, y) => { const r = R * (0.012 + rand() * 0.02) + 0.4; g.fillRect(x, y, r * 2, r); });
        g.fillStyle = 'rgba(230,228,210,0.32)'; scatter(rand, R, 10 + 50 * nScale, (x, y) => g.fillRect(x, y, R * 0.02 + 0.5, R * 0.012 + 0.5));
        tufts(g, rand, R, 4 + 30 * nScale, 'rgba(70,80,50,0.3)', 'rgba(200,200,170,0.22)', R * 0.04);
      }
      break;
    }
    case 'snow': {
      blotches(g, rand, R, ['rgba(150,175,205,0.22)', 'rgba(255,255,255,0.4)'], 5);
      if (R >= 12) { g.strokeStyle = 'rgba(140,165,200,0.3)'; g.lineWidth = Math.max(0.6, R * 0.02); g.beginPath(); scatter(rand, R, 6 + 18 * nScale, (x, y) => { const l = R * (0.1 + rand() * 0.15); g.moveTo(x - l, y); g.quadraticCurveTo(x, y - l * 0.35, x + l, y); }); g.stroke(); }
      break;
    }
    case 'rock': {
      blotches(g, rand, R, ['rgba(70,60,50,0.2)', 'rgba(220,210,195,0.18)'], 4);
      if (R >= 12) { g.fillStyle = 'rgba(60,52,44,0.35)'; scatter(rand, R, 20 + 80 * nScale, (x, y) => { const r = R * (0.01 + rand() * 0.025) + 0.4; g.fillRect(x, y, r, r); }); }
      break;
    }
    case 'crop': case 'paddy': {
      const share = +a1 / 10; // 田块覆盖比例
      const paddy = kind === 'paddy';
      const cols = paddy ? ['#8fb85a', '#7aa84e', '#a4c46c', '#6f9e58', '#9bbf7a'] : ['#cdbb55', '#b2b04c', '#ddc673', '#98a646', '#c8a95a', '#a9b866'];
      const ang = (rand() - 0.5) * 0.9 + (rand() < 0.5 ? 0 : Math.PI / 2);
      const fw = R * (0.34 + rand() * 0.1), fh = R * (0.22 + rand() * 0.08);
      g.save(); g.rotate(ang);
      const lw = Math.max(0.5, R * 0.018);
      for (let yy = -1.3 * R; yy < 1.3 * R; yy += fh) {
        const shift = (rand() - 0.5) * fw;
        for (let xx = -1.3 * R + shift; xx < 1.3 * R; xx += fw) {
          if (rand() > share) continue;
          const w = fw * (0.8 + rand() * 0.45), h = fh;
          g.fillStyle = cols[(rand() * cols.length) | 0]; g.globalAlpha = 0.72; g.fillRect(xx, yy, w - lw, h - lw); g.globalAlpha = 1;
          if (detail) { // 垄沟 / 田埂水光
            g.strokeStyle = paddy ? 'rgba(170,215,215,0.4)' : 'rgba(90,75,30,0.28)'; g.lineWidth = Math.max(0.5, R * 0.008); g.beginPath();
            const nF = Math.max(2, Math.round(h / (R * 0.045)));
            for (let f = 1; f < nF; f++) { const y = yy + (f * (h - lw)) / nF; g.moveTo(xx + lw, y); g.lineTo(xx + w - 2 * lw, y); }
            g.stroke();
          }
          g.strokeStyle = 'rgba(60,72,30,0.35)'; g.lineWidth = lw; g.strokeRect(xx, yy, w - lw, h - lw);
        }
      }
      g.restore();
      break;
    }
    case 'marsh': {
      blotches(g, rand, R, ['rgba(40,90,80,0.22)', 'rgba(170,200,150,0.15)'], 4);
      scatter(rand, R * 0.8, 3 + Math.round(5 * Math.min(1, R / 32)), (x, y) => { const rx = R * (0.08 + rand() * 0.12); g.beginPath(); g.ellipse(x, y, rx, rx * 0.45, 0, 0, TAU); g.fillStyle = 'rgba(70,130,150,0.6)'; g.fill(); g.strokeStyle = 'rgba(200,235,240,0.35)'; g.lineWidth = Math.max(0.5, R * 0.012); g.stroke(); });
      break;
    }
    case 'flood': {
      blotches(g, rand, R, ['rgba(220,205,140,0.25)', 'rgba(90,110,50,0.15)'], 3);
      g.strokeStyle = 'rgba(225,212,150,0.4)'; g.lineWidth = Math.max(0.6, R * 0.05); g.lineCap = 'round'; g.beginPath();
      for (let k = 0; k < 3; k++) { const y = (k - 1) * R * 0.45 + (rand() - 0.5) * R * 0.1; g.moveTo(-R, y); g.bezierCurveTo(-R * 0.3, y - R * 0.25, R * 0.3, y + R * 0.25, R, y); }
      g.stroke();
      break;
    }
    case 'ocean': case 'shelf': {
      if (R < 12) break;
      g.strokeStyle = kind === 'shelf' ? 'rgba(200,240,250,0.13)' : 'rgba(170,210,240,0.10)'; g.lineWidth = Math.max(0.6, R * 0.02); g.lineCap = 'round'; g.beginPath();
      scatter(rand, R, 6 + 30 * nScale, (x, y) => { const l = R * (0.06 + rand() * 0.08); g.moveTo(x - l, y); g.quadraticCurveTo(x, y - l * 0.5, x + l, y); });
      g.stroke();
      if (detail) { g.fillStyle = 'rgba(235,250,255,0.18)'; scatter(rand, R, 10 * nScale + 2, (x, y) => g.fillRect(x, y, R * 0.03, R * 0.01 + 0.5)); }
      break;
    }
    case 'lake': {
      if (R < 12) break;
      g.strokeStyle = 'rgba(225,245,255,0.16)'; g.lineWidth = Math.max(0.6, R * 0.018); g.beginPath();
      scatter(rand, R * 0.7, 3 + 6 * nScale, (x, y) => { const r = R * (0.08 + rand() * 0.1); g.moveTo(x + r, y); g.ellipse(x, y, r, r * 0.4, 0, 0, TAU); });
      g.stroke();
      break;
    }
  }
}

// ---------- 立体图章 ----------
// key 形如 'm:v:snow:hb:desert' | 'h:v' | 't:type:n:v:low' | 'u:lvl:v' | 'r:v' | 'p:v'
function shadowEllipse(g, x, y, rx, ry, a = 0.2) { g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, TAU); g.fillStyle = `rgba(20,14,6,${a})`; g.fill(); }
function paintStamp(g, key, R, rand) {
  const p = key.split(':'); const kind = p[0];
  const detail = R >= 24;
  if (kind === 'h') { // 丘陵：沿山脊方向的 2–3 个圆丘，左上受光
    const ang = rand() * Math.PI, n = 2 + (rand() < 0.5 ? 1 : 0);
    const items = [];
    for (let k = 0; k < n; k++) { const t = (k / (n - 1 || 1) - 0.5) * 1.0; items.push([Math.cos(ang) * t * R * 0.8 + (rand() - 0.5) * R * 0.15, Math.sin(ang) * t * R * 0.5 + (rand() - 0.5) * R * 0.15, R * (0.36 + rand() * 0.14)]); }
    items.sort((a, b) => a[1] - b[1]);
    for (const [x, y, w] of items) {
      const h = w * 0.62;
      shadowEllipse(g, x + w * 0.12, y + h * 0.05, w * 1.0, h * 0.2, 0.12);
      g.beginPath(); g.moveTo(x - w, y); g.bezierCurveTo(x - w * 0.6, y - h * 1.25, x + w * 0.5, y - h * 1.3, x + w, y); g.closePath();
      const gr = g.createLinearGradient(x - w * 0.6, y - h, x + w * 0.7, y);
      gr.addColorStop(0, 'rgba(255,244,205,0.42)'); gr.addColorStop(0.45, 'rgba(120,110,60,0.06)'); gr.addColorStop(1, 'rgba(40,28,12,0.42)');
      g.fillStyle = gr; g.fill();
      g.strokeStyle = 'rgba(55,40,20,0.38)'; g.lineWidth = Math.max(0.6, R * 0.03); g.beginPath(); g.moveTo(x - w, y); g.bezierCurveTo(x - w * 0.6, y - h * 1.25, x + w * 0.5, y - h * 1.3, x + w, y); g.stroke();
    }
    return;
  }
  if (kind === 'm') { // 山脉：1–3 座峰，亮面/暗面 + 雪顶
    const snow = +p[2], hb = +p[3], desert = p[4] === '1';
    const n = 1 + Math.floor(rand() * 2.6);
    const light = desert ? '#b9a07c' : '#a99d8b', dark = desert ? '#76604a' : '#5f5548', base = desert ? '#8a7258' : '#7a6e5f';
    const peaks = [];
    for (let k = 0; k < n; k++) {
      const main = k === 0;
      const H = R * (main ? 0.85 + hb * 0.25 : 0.55 + hb * 0.15) * (0.85 + rand() * 0.3);
      const W = H * (0.7 + rand() * 0.25);
      const x = main ? (rand() - 0.5) * R * 0.2 : (k === 1 ? -1 : 1) * R * (0.42 + rand() * 0.15), y = R * (main ? 0.42 : 0.5 + rand() * 0.15);
      peaks.push({ x, y, H, W, main });
    }
    peaks.sort((a, b) => a.y - b.y || (a.main ? 1 : -1));
    for (const q of peaks) {
      const { x, y, H, W } = q; const tx = x + (rand() - 0.5) * W * 0.25, ty = y - H;
      shadowEllipse(g, x + W * 0.15, y, W * 1.05, W * 0.18, 0.2);
      // 轮廓：左坡与右坡带锯齿
      const L = [[x - W, y]], Rr = [];
      const jag = (ax, ay, bx, by, m, arr) => { for (let j = 1; j < m; j++) { const t = j / m; arr.push([ax + (bx - ax) * t + (rand() - 0.5) * W * 0.12, ay + (by - ay) * t + (rand() - 0.5) * H * 0.08]); } };
      jag(x - W, y, tx, ty, 3, L); L.push([tx, ty]);
      jag(tx, ty, x + W, y, 3, Rr); Rr.push([x + W, y]);
      const mid = [x + (tx - x) * 0.1 + W * 0.12, y];
      // 亮面
      g.beginPath(); g.moveTo(L[0][0], L[0][1]); for (const pt of L) g.lineTo(pt[0], pt[1]); g.lineTo(tx + W * 0.08, ty + H * 0.35); g.lineTo(mid[0], mid[1]); g.closePath();
      g.fillStyle = light; g.fill();
      // 暗面
      g.beginPath(); g.moveTo(tx, ty); for (const pt of Rr) g.lineTo(pt[0], pt[1]); g.lineTo(mid[0], mid[1]); g.lineTo(tx + W * 0.08, ty + H * 0.35); g.closePath();
      g.fillStyle = dark; g.fill();
      // 山脚
      const gr = g.createLinearGradient(0, y - H * 0.35, 0, y); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, base); g.fillStyle = gr;
      g.beginPath(); g.moveTo(L[0][0], L[0][1]); for (const pt of L) g.lineTo(pt[0], pt[1]); for (const pt of Rr) g.lineTo(pt[0], pt[1]); g.closePath(); g.globalAlpha = 0.55; g.fill(); g.globalAlpha = 1;
      if (detail) { g.strokeStyle = 'rgba(40,32,24,0.35)'; g.lineWidth = Math.max(0.6, R * 0.012); g.beginPath(); for (let j = 0; j < 3; j++) { const t = 0.35 + j * 0.18; g.moveTo(tx + (x + W - tx) * t * 0.6, ty + H * t); g.lineTo(tx + (x + W - tx) * t * 0.6 - W * 0.12, ty + H * (t + 0.12)); } g.stroke(); }
      // 雪顶
      const qn = q.main ? snow : Math.max(0, snow - 1);
      if (qn > 0) {
        const depth = qn === 2 ? 0.52 : 0.3;
        const sl = [tx + (x - W - tx) * depth, ty + H * depth], sr = [tx + (x + W - tx) * depth, ty + H * depth];
        g.beginPath(); g.moveTo(tx, ty); g.lineTo(sr[0], sr[1]);
        const m = 4; for (let j = m - 1; j > 0; j--) { const t = j / m; g.lineTo(sl[0] + (sr[0] - sl[0]) * t, sl[1] + (j % 2 ? -H * 0.07 : H * 0.05)); }
        g.lineTo(sl[0], sl[1]); g.closePath();
        g.fillStyle = '#f3f6f9'; g.fill();
        g.beginPath(); g.moveTo(tx, ty); g.lineTo(sr[0], sr[1]); g.lineTo(sl[0] + (sr[0] - sl[0]) * 0.75, sl[1] - H * 0.02); g.lineTo(tx + W * 0.08, ty + H * 0.3); g.closePath();
        g.fillStyle = 'rgba(150,170,195,0.75)'; g.fill();
      }
      g.strokeStyle = 'rgba(35,26,18,0.45)'; g.lineWidth = Math.max(0.5, R * 0.018); g.lineJoin = 'round';
      g.beginPath(); g.moveTo(L[0][0], L[0][1]); for (const pt of L) g.lineTo(pt[0], pt[1]); for (const pt of Rr) g.lineTo(pt[0], pt[1]); g.stroke();
    }
    return;
  }
  if (kind === 't') { // 树林
    const type = p[1], n = +p[2], low = p[4] === '1';
    const pts = [];
    for (let k = 0; k < n * 3 && pts.length < n; k++) {
      const a = rand() * TAU, d = Math.sqrt(rand()) * R * 0.66;
      const x = Math.cos(a) * d, y = Math.sin(a) * d * 0.72 + (low ? R * 0.3 : 0);
      if (low && y < R * 0.1) continue;
      if (pts.some((q) => Math.hypot(q[0] - x, (q[1] - y) * 1.4) < R * 0.17)) continue;
      pts.push([x, y]);
    }
    pts.sort((a, b) => a[1] - b[1]);
    for (const [x, y] of pts) {
      const s = R * (0.85 + rand() * 0.35) * (low ? 0.8 : 1);
      const kindT = type === 'mix' ? (rand() < 0.5 ? 'c' : 'b') : type;
      if (kindT === 'c') { // 针叶：两层三角
        const h = s * 0.34, w = s * 0.12;
        shadowEllipse(g, x + w * 0.5, y, w * 1.1, w * 0.4, 0.22);
        g.fillStyle = '#4a3a24'; g.fillRect(x - s * 0.012 - 0.3, y - h * 0.18, s * 0.024 + 0.6, h * 0.2);
        for (let t = 0; t < 2; t++) {
          const yb = y - h * (0.12 + t * 0.32), ww = w * (1 - t * 0.28), hh = h * (0.6 - t * 0.08);
          g.beginPath(); g.moveTo(x - ww, yb); g.lineTo(x, yb - hh); g.lineTo(x + ww, yb); g.closePath(); g.fillStyle = '#1f4a2c'; g.fill();
          g.beginPath(); g.moveTo(x - ww, yb); g.lineTo(x, yb - hh); g.lineTo(x - ww * 0.05, yb); g.closePath(); g.fillStyle = '#3c7841'; g.fill();
        }
      } else { // 阔叶 / 雨林：圆冠
        const jungle = kindT === 'j';
        const r = s * (jungle ? 0.15 : 0.12);
        shadowEllipse(g, x + r * 0.5, y, r * 1.1, r * 0.38, 0.22);
        g.fillStyle = '#4a3a24'; g.fillRect(x - r * 0.12 - 0.3, y - r * 0.9, r * 0.24 + 0.6, r * 0.9);
        const cy = y - r * 1.5;
        g.beginPath(); g.arc(x, cy, r, 0, TAU); g.fillStyle = jungle ? '#1c4d24' : '#2f6a2c'; g.fill();
        g.beginPath(); g.arc(x - r * 0.3, cy - r * 0.3, r * 0.6, 0, TAU); g.fillStyle = jungle ? '#33743a' : '#5a9a45'; g.fill();
        if (detail) { g.beginPath(); g.arc(x + r * 0.35, cy + r * 0.3, r * 0.45, 0, TAU); g.fillStyle = jungle ? 'rgba(8,30,12,0.5)' : 'rgba(20,50,20,0.45)'; g.fill(); }
      }
    }
    return;
  }
  if (kind === 'r') { // 芦苇
    g.lineCap = 'round';
    for (let c = 0; c < 4; c++) {
      const cx = (rand() - 0.5) * R * 1.1, cy = (rand() - 0.3) * R * 0.8;
      for (let k = 0; k < 5; k++) {
        const x = cx + (k - 2) * R * 0.03, h = R * (0.14 + rand() * 0.1), b = (rand() - 0.5) * R * 0.06;
        g.strokeStyle = '#5f7f3f'; g.lineWidth = Math.max(0.6, R * 0.016); g.beginPath(); g.moveTo(x, cy); g.quadraticCurveTo(x + b * 0.5, cy - h * 0.6, x + b, cy - h); g.stroke();
        if (k % 2) { g.strokeStyle = '#9c7c48'; g.lineWidth = Math.max(0.8, R * 0.03); g.beginPath(); g.moveTo(x + b, cy - h); g.lineTo(x + b * 1.1, cy - h - R * 0.04); g.stroke(); }
      }
    }
    return;
  }
  if (kind === 'p') { // 绿洲：水塘 + 棕榈
    g.beginPath(); g.ellipse(0, R * 0.2, R * 0.32, R * 0.14, 0, 0, TAU); g.fillStyle = '#3f8fae'; g.fill(); g.strokeStyle = 'rgba(230,250,250,0.6)'; g.lineWidth = Math.max(0.6, R * 0.02); g.stroke();
    for (let k = 0; k < 3; k++) {
      const x = (k - 1) * R * 0.3 + (rand() - 0.5) * R * 0.1, y = R * (0.05 + (k === 1 ? -0.12 : 0.02)), h = R * (0.38 + rand() * 0.12), b = (rand() - 0.5) * R * 0.12;
      shadowEllipse(g, x + R * 0.05, y, R * 0.08, R * 0.025, 0.25);
      g.strokeStyle = '#7a5a34'; g.lineWidth = Math.max(0.8, R * 0.03); g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + b, y - h * 0.5, x + b * 1.4, y - h); g.stroke();
      const tx = x + b * 1.4, ty = y - h;
      g.strokeStyle = '#3f8a3a'; g.lineWidth = Math.max(0.8, R * 0.035);
      for (let f = 0; f < 6; f++) { const a = Math.PI + (f / 5) * Math.PI + (rand() - 0.5) * 0.2, l = R * 0.17; g.beginPath(); g.moveTo(tx, ty); g.quadraticCurveTo(tx + Math.cos(a) * l * 0.6, ty + Math.sin(a) * l * 0.6 - l * 0.2, tx + Math.cos(a) * l, ty + Math.sin(a) * l * 0.5 + l * 0.25); g.stroke(); }
    }
    return;
  }
  if (kind === 'u') { paintTown(g, +p[1], R, rand, p[3] != null && PLAYER[+p[3]] ? PLAYER[+p[3]] : null); return; }
}

// 伪等轴测方盒：正面（西南向，半亮）+ 右侧（东南向，阴影）+ 顶面（亮），阴影投向右下
function box(g, x, y, w, d, h, c, roof, win) {
  const dx = d * 0.62, dy = d * 0.42;
  g.beginPath(); g.moveTo(x + w / 2, y); g.lineTo(x + w / 2 + dx + h * 0.35, y + h * 0.12 - dy * 0.2); g.lineTo(x + w / 2 + dx + h * 0.35, y - dy + h * 0.12); g.lineTo(x + w / 2 + dx, y - dy); g.closePath();
  g.fillStyle = 'rgba(20,14,6,0.28)'; g.fill();
  g.fillStyle = c[0]; g.fillRect(x - w / 2, y - h, w, h);
  g.beginPath(); g.moveTo(x + w / 2, y); g.lineTo(x + w / 2 + dx, y - dy); g.lineTo(x + w / 2 + dx, y - dy - h); g.lineTo(x + w / 2, y - h); g.closePath(); g.fillStyle = c[1]; g.fill();
  if (roof === 'gable') {
    g.beginPath(); g.moveTo(x - w / 2 - w * 0.06, y - h); g.lineTo(x - w / 2 + dx * 0.5, y - h - dy * 0.5 - h * 0.55); g.lineTo(x + w / 2 + dx * 0.5, y - h - dy * 0.5 - h * 0.55); g.lineTo(x + w / 2 + dx + w * 0.04, y - h - dy); g.lineTo(x + w / 2, y - h); g.closePath();
    g.fillStyle = c[2]; g.fill();
    g.beginPath(); g.moveTo(x - w / 2 - w * 0.06, y - h); g.lineTo(x - w / 2 + dx * 0.5, y - h - dy * 0.5 - h * 0.55); g.lineTo(x + w / 2 + dx * 0.5, y - h - dy * 0.5 - h * 0.55); g.lineTo(x + w / 2, y - h); g.closePath();
    g.fillStyle = 'rgba(255,230,200,0.18)'; g.fill();
  } else {
    g.beginPath(); g.moveTo(x - w / 2, y - h); g.lineTo(x + w / 2, y - h); g.lineTo(x + w / 2 + dx, y - h - dy); g.lineTo(x - w / 2 + dx, y - h - dy); g.closePath(); g.fillStyle = c[2]; g.fill();
  }
  if (win && w > 3 && h > 5) {
    const rows = Math.min(14, Math.floor(h / Math.max(2.2, w * 0.18))), cols = Math.max(1, Math.min(5, Math.floor(w / 3)));
    const cw = w / (cols + 1), ch = h / (rows + 1);
    for (let r = 1; r <= rows; r++) for (let q = 1; q <= cols; q++) { g.fillStyle = (r * 7 + q * 3) % 9 === 0 ? 'rgba(255,233,168,0.9)' : 'rgba(40,58,78,0.55)'; g.fillRect(x - w / 2 + q * cw - cw * 0.3, y - h + r * ch - ch * 0.25, cw * 0.55, ch * 0.45); }
  }
}
const WALL = [['#d9ccb4', '#8e806a', '#eee4d2'], ['#cfc8bd', '#857d72', '#e5ded3'], ['#d6c2a6', '#8a7458', '#eadbc4']];
const ROOFS = ['#a5523a', '#8f3e30', '#6a6e78', '#b0643c', '#4f6a7a'];
const GLASS = [['#8fb0c8', '#4f6a82', '#c7dbe8'], ['#b8bcc0', '#6a6e74', '#e2e4e6'], ['#7fa0b8', '#435d75', '#bcd3e3'], ['#c9bfae', '#7d7466', '#e6ddcc']];
// 城镇：lvl 1 = 村落（几栋房 + 树）；lvl ≥ 2 = 草坪底 + 铺装路网「垫子」（约占格 70–90%），街区里放
// 核心塔楼 / 中层楼 / 住宅 / 公园（池塘）/ 广场；等级越高街区越小、塔楼越高。屋顶与塔冠的点缀色用所在省的玩家色。
function paintTown(g, lvl, R, rand, accent) {
  const detail = R >= 24;
  const acc = accent || '#c9a45c';
  if (lvl <= 1) { // 村落
    const n = 5 + ((rand() * 4) | 0);
    const items = [];
    for (let k = 0; k < n * 3 && items.length < n; k++) { const a = rand() * TAU, d = Math.sqrt(rand()) * R * 0.42; const x = Math.cos(a) * d, y = Math.sin(a) * d * 0.7 + R * 0.1; if (items.some((q) => Math.hypot(q[0] - x, q[1] - y) < R * 0.11)) continue; items.push([x, y]); }
    items.sort((p, q) => p[1] - q[1]);
    for (const [x, y] of items) { const w = R * (0.08 + rand() * 0.03); box(g, x, y, w, w * 0.8, w * 0.7, [WALL[(rand() * 3) | 0][0], WALL[0][1], rand() < 0.25 ? acc : ROOFS[(rand() * ROOFS.length) | 0]], 'gable', false); }
    return;
  }
  const pr = R * Math.min(0.92, 0.6 + lvl * 0.065); // 铺装垫子半径
  // 不规则的圆润轮廓（不画成六边形，免得城市连成一片六边形马赛克）
  const blobPts = []; const nP = 11;
  for (let k = 0; k < nP; k++) { const a = (k / nP) * TAU, rr = 0.82 + rand() * 0.18; blobPts.push([Math.cos(a) * rr * SQ3 / 2 * 1.08, Math.sin(a) * rr * 0.92]); }
  const blob = (sc2) => { g.beginPath(); for (let k = 0; k <= nP; k++) { const p0 = blobPts[k % nP], p1 = blobPts[(k + 1) % nP]; const mx = (p0[0] + p1[0]) / 2 * sc2, my = (p0[1] + p1[1]) / 2 * sc2 + R * 0.04; if (!k) g.moveTo(mx, my); else g.quadraticCurveTo(p0[0] * sc2, p0[1] * sc2 + R * 0.04, mx, my); } g.closePath(); };
  // 草坪底
  blob(Math.min(R * 0.98, pr * 1.12)); g.fillStyle = 'rgba(118,150,78,0.8)'; g.fill();
  // 铺装（伪等轴测：街道沿两个方向）
  g.save(); blob(pr); g.clip();
  g.fillStyle = '#6b6862'; g.fillRect(-pr, -pr, 2 * pr, 2 * pr);
  const st = R * (0.25 - lvl * 0.022); // 街区尺寸
  const sw = Math.max(0.6, st * 0.16); // 街道宽
  const blocks = [];
  for (let gy = -pr; gy < pr; gy += st * 0.72) for (let gx = -pr; gx < pr; gx += st) {
    const row = Math.round((gy + pr) / (st * 0.72));
    const x = gx + (row % 2 ? st * 0.28 : 0), y = gy;
    if (!inHex(x + st / 2, y + st * 0.36 - R * 0.04, pr * 0.98)) continue;
    blocks.push([x, y]);
    g.fillStyle = '#8f8b82'; g.fillRect(x + sw / 2, y + sw / 2, st - sw, st * 0.72 - sw);
  }
  if (detail) { g.strokeStyle = 'rgba(235,225,190,0.25)'; g.lineWidth = Math.max(0.4, sw * 0.15); g.setLineDash([sw * 0.6, sw * 0.6]); g.beginPath(); for (let gy = -pr; gy < pr; gy += st * 0.72) { g.moveTo(-pr, gy); g.lineTo(pr, gy); } g.stroke(); g.setLineDash([]); }
  g.restore();
  // 街区内容
  const items = [];
  const maxD = pr * 0.95;
  for (const [x, y] of blocks) {
    const bx = x + st / 2, by = y + st * 0.36 + st * 0.2;
    const centre = 1 - Math.hypot(bx, (by - R * 0.04) * 1.3) / maxD;
    const r = rand();
    let type;
    if (r < 0.08) type = 'park'; else if (r < 0.12 && lvl >= 3) type = 'plaza';
    else if ((lvl === 5 && centre > 0.3) || (lvl === 4 && centre > 0.55)) type = 'tower';
    else if (lvl >= 3 && centre > 0.15) type = 'mid';
    else type = rand() < 0.5 ? 'mid' : 'res';
    items.push({ x: bx, y: by, type, centre, w: st * 0.62 });
  }
  items.sort((p, q) => p.y - q.y);
  let tallest = null;
  for (const b of items) {
    if (b.type === 'park') { g.fillStyle = '#5f8f45'; g.fillRect(b.x - b.w * 0.75, b.y - st * 0.5, b.w * 1.5, st * 0.5); g.beginPath(); g.ellipse(b.x, b.y - st * 0.25, b.w * 0.3, st * 0.1, 0, 0, TAU); g.fillStyle = '#4f8fb8'; g.fill(); continue; }
    if (b.type === 'plaza') { g.fillStyle = '#c9bfa6'; g.fillRect(b.x - b.w * 0.7, b.y - st * 0.48, b.w * 1.4, st * 0.46); g.beginPath(); g.arc(b.x, b.y - st * 0.25, b.w * 0.14, 0, TAU); g.fillStyle = '#7fb8d8'; g.fill(); continue; }
    if (b.type === 'tower') {
      const h = R * (0.22 + b.centre * (0.25 + lvl * 0.07) + rand() * 0.12) * (lvl === 5 ? 1.25 : 1);
      const c = GLASS[(rand() * GLASS.length) | 0], w = b.w * 0.55;
      box(g, b.x - b.w * 0.2, b.y, b.w * 0.9, b.w * 0.6, R * 0.05, WALL[1], 'flat', false); // 裙楼
      box(g, b.x, b.y - R * 0.01, w, w * 0.9, h, [c[0], c[1], rand() < 0.35 ? acc : c[2]], 'flat', detail);
      const t = { x: b.x, y: b.y - R * 0.01, w, h }; if (!tallest || t.h > tallest.h) tallest = t;
    } else if (b.type === 'mid') {
      const c = WALL[(rand() * 3) | 0], w = b.w * 0.8;
      box(g, b.x, b.y, w, w * 0.8, R * (0.07 + rand() * 0.06 + lvl * 0.012), [c[0], c[1], rand() < 0.2 ? acc : rand() < 0.3 ? ROOFS[(rand() * ROOFS.length) | 0] : c[2]], 'flat', detail);
    } else {
      for (let q = 0; q < 2; q++) { const w = b.w * 0.36; box(g, b.x + (q - 0.5) * b.w * 0.5, b.y - q * st * 0.12, w, w * 0.8, w * 0.65, [WALL[(rand() * 3) | 0][0], WALL[0][1], rand() < 0.15 ? acc : ROOFS[(rand() * ROOFS.length) | 0]], 'gable', false); }
    }
  }
  if (tallest) { // 塔冠（省色）+ 尖顶
    const dx = tallest.w * 0.9 * 0.62 * 0.5;
    g.fillStyle = acc; g.fillRect(tallest.x - tallest.w / 2, tallest.y - tallest.h - Math.max(1, R * 0.02), tallest.w, Math.max(1, R * 0.02));
    if (lvl >= 4) { g.strokeStyle = '#d8dde2'; g.lineWidth = Math.max(0.6, R * 0.012); g.beginPath(); g.moveTo(tallest.x + dx * 0.3, tallest.y - tallest.h - tallest.w * 0.2); g.lineTo(tallest.x + dx * 0.3, tallest.y - tallest.h - R * 0.16); g.stroke(); }
  }
}

// ---------- 改良设施小图标 ----------
function paintIcon(g, kind, s) {
  g.lineCap = 'round'; g.lineJoin = 'round';
  // 底牌
  g.beginPath(); g.ellipse(0, s * 0.62, s * 0.8, s * 0.22, 0, 0, TAU); g.fillStyle = 'rgba(20,14,6,0.35)'; g.fill(); // 地面阴影，不画底牌（与资源徽章区分）
  const w = Math.max(0.8, s * 0.14);
  if (kind === 'mine') { // 井口拱 + 镐
    g.beginPath(); g.moveTo(-s * 0.55, s * 0.45); g.lineTo(-s * 0.55, -s * 0.05); g.quadraticCurveTo(0, -s * 0.6, s * 0.55, -s * 0.05); g.lineTo(s * 0.55, s * 0.45); g.closePath(); g.fillStyle = '#8a6a44'; g.fill();
    g.beginPath(); g.moveTo(-s * 0.28, s * 0.45); g.lineTo(-s * 0.28, s * 0.05); g.quadraticCurveTo(0, -s * 0.22, s * 0.28, s * 0.05); g.lineTo(s * 0.28, s * 0.45); g.closePath(); g.fillStyle = '#1a120a'; g.fill();
  } else if (kind === 'oil') { // 油井架
    g.beginPath(); g.moveTo(-s * 0.4, s * 0.55); g.lineTo(0, -s * 0.6); g.lineTo(s * 0.4, s * 0.55); g.moveTo(-s * 0.26, s * 0.15); g.lineTo(s * 0.26, s * 0.15); g.moveTo(-s * 0.14, -s * 0.2); g.lineTo(s * 0.14, -s * 0.2);
    g.strokeStyle = '#1a140c'; g.lineWidth = w * 2.2; g.stroke(); g.strokeStyle = '#e8e0cc'; g.lineWidth = w; g.stroke();
  } else if (kind === 'wind') { // 风机
    g.beginPath(); g.moveTo(0, s * 0.6); g.lineTo(0, -s * 0.15);
    for (let k = 0; k < 3; k++) { const a = -Math.PI / 2 + (k * TAU) / 3 + 0.3; g.moveTo(0, -s * 0.15); g.lineTo(Math.cos(a) * s * 0.6, -s * 0.15 + Math.sin(a) * s * 0.6); }
    g.strokeStyle = 'rgba(20,26,34,0.8)'; g.lineWidth = w * 2.2; g.stroke(); g.strokeStyle = '#f2f4f6'; g.lineWidth = w; g.stroke();
  } else if (kind === 'dam') { // 坝 + 水
    g.fillStyle = '#4fa3e0'; g.fillRect(-s * 0.6, -s * 0.5, s * 1.2, s * 0.45);
    g.beginPath(); g.moveTo(-s * 0.65, -s * 0.05); g.quadraticCurveTo(0, s * 0.25, s * 0.65, -s * 0.05); g.lineTo(s * 0.55, s * 0.5); g.quadraticCurveTo(0, s * 0.7, -s * 0.55, s * 0.5); g.closePath(); g.fillStyle = '#c9c4b8'; g.fill();
  }
}

// ---------- 安装 ----------
let APP, STORE, MAP;
export async function install(app) {
  APP = app; STORE = app.store; MAP = app.map;
  await Promise.all(['terrain', 'civ'].map((id) => STORE.layer(id)));
  const g = STORE.grid, N = g.count, T = STORE.layers.terrain.hex, C = STORE.layers.civ.hex;
  const map = MAP, nb = map.nb, s = map.s;
  const county = g.county;
  const provOf = new Int32Array(N).fill(-1);
  for (let i = 0; i < N; i++) if (county[i] >= 0) provOf[i] = STORE.counties[county[i]].prov;

  // ---- 每格分类 ----
  const WATER_T = new Set(['ocean', 'coast', 'lake']);
  const isWater = new Uint8Array(N), isForeign = new Uint8Array(N), china = new Uint8Array(N);
  const groundDay = new Array(N), groundNight = new Array(N), groundParch = new Array(N), waterCol = new Array(N);
  const nightLit = new Float32Array(N);
  const THEME_KEY = 'chinaciv.theme.v1';
  const readTheme = () => {
    const m = /[?&#]theme=(day|night|parchment)\b/.exec(location.search + location.hash);
    if (m) return m[1];
    try { const v = localStorage.getItem(THEME_KEY); if (v === 'day' || v === 'night' || v === 'parchment') return v; } catch { /* */ }
    return 'day';
  };
  let curTheme = readTheme();
  const groundOf = (i) => (curTheme === 'night' ? groundNight[i] : curTheme === 'parchment' ? groundParch[i] : groundDay[i]);
  const texKey = new Array(N).fill(null), stamps = new Array(N).fill(null), icon = new Array(N).fill(null);
  const urban = new Uint8Array(N);
  const cityPop = new Map((STORE.layers.civ.cities || []).map((c) => [c.adcode, c.pop?.value || 0]));
  // 网格中心纬度：投影反算（只用于选树种 / 水田）
  const { unproject } = await import('./proj.js');
  const lat = new Float32Array(N);
  for (let i = 0; i < N; i++) lat[i] = unproject(map.cx[i], map.cy[i])[1];
  const E = T.elevMean, EM = T.elevMax, ES = T.elevStd, ER = T.elevRange;
  const fogSum = [0, 0, 0, 0]; // 网格内境外陆地格的平均雾色（网格以外的邻国陆地用它）
  for (let i = 0; i < N; i++) {
    const t = C.terrain[i];
    china[i] = county[i] >= 0 ? 1 : 0;
    if (WATER_T.has(t) || (!t && !china[i])) {
      isWater[i] = 1;
      const d = T.seaDepth?.[i] != null ? -T.seaDepth[i] : null;
      let c;
      if (t === 'lake') c = PAL.lake;
      else if (t === 'coast' || d == null || d < 200) c = d != null && d > 60 && t !== 'coast' ? mixc(PAL.coast, PAL.ocean, clamp((d - 60) / 140, 0, 1) * 0.5) : PAL.coast;
      else c = d < 600 ? mixc(PAL.coast, PAL.ocean, (d - 200) / 400) : mixc(PAL.ocean, PAL.deep, clamp((d - 600) / 3400, 0, 1));
      // 与陆地相邻的海一律算近岸浅色
      if (t !== 'lake') for (let k = 0; k < 6; k++) { const j = nb[i * 6 + k]; if (j >= 0 && !WATER_T.has(C.terrain[j]) && C.terrain[j]) { c = mixc(c, PAL.coast, 0.6); break; } }
      waterCol[i] = c; groundDay[i] = toHexQ(c);
      const nc = t === 'lake' ? [14, 42, 68] : mixc([5, 16, 30], [16, 44, 72], clamp((c[2] - 71) / 130, 0, 1));
      groundNight[i] = toHexQ(nc);
      const pc = t === 'lake' ? [152, 174, 166] : mixc([174, 163, 140], [198, 189, 166], clamp((c[2] - 71) / 130, 0, 1));
      groundParch[i] = toHexQ(pc);
      texKey[i] = (t === 'lake' ? 'lake' : d != null && d >= 200 ? 'ocean' : 'shelf') + ':' + (hashInt(i) & 3);
      continue;
    }
    const foreign = t === 'foreign';
    isForeign[i] = foreign ? 1 : 0;
    let bt = foreign ? T.base?.[i] : t;
    if (!PAL[bt] || bt === 'lake' || bt === 'coast' || bt === 'ocean') bt = bt === 'lake' ? 'grassland' : 'plains';
    let c = PAL[bt];
    // 土地覆盖混合
    let sum = 0; let m = [0, 0, 0];
    for (const [k, col] of LC) { const v = T[k]?.[i]; if (v > 0) { sum += v; m[0] += col[0] * v; m[1] += col[1] * v; m[2] += col[2] * v; } }
    if (sum > 0.05) c = mixc(c, [m[0] / sum, m[1] / sum, m[2] / sum], 0.3);
    let relief = foreign ? (ES?.[i] >= 260 ? 'mountains' : ES?.[i] >= 85 ? 'hills' : 'flat') : C.relief[i] || 'flat';
    let feat = foreign ? (T.lcTree?.[i] >= 0.5 ? (lat[i] < 23 ? 'jungle' : 'forest') : 'none') : C.feature[i] || 'none';
    if (FEAT_TINT[feat]) c = mixc(c, FEAT_TINT[feat][0], FEAT_TINT[feat][1]);
    const e = E?.[i] ?? 0;
    c = mixc(c, [176, 160, 128], clamp((e - 1000) / 2100, 0, 1) * 0.28);
    if (relief === 'mountains' && bt !== 'snow') c = mixc(c, [128, 116, 102], 0.32);
    if (e >= 5000 && bt !== 'snow') c = mixc(c, [200, 204, 208], 0.25);
    if (relief === 'hills') c = scl(c, 0.95);
    // 坡向阴影（西北光）+ 随机明暗
    const en = (d) => { const j = nb[i * 6 + d]; const v = j >= 0 ? E?.[j] : null; return v == null ? e : v; };
    const sh = (en(5) - en(2)) * 0.7 + (en(0) - en(3)) * 0.3;
    const shadeF = (1 + ((hashInt(i) & 1023) / 1023 - 0.5) * 0.08) * (1 + clamp(sh / 1400, -0.2, 0.2));
    c = scl(c, shadeF);
    if (foreign) { const l = c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11; c = mixc(scl(mixc(c, [l, l, l], 0.6), 0.7), [70, 82, 96], 0.25); fogSum[0] += c[0]; fogSum[1] += c[1]; fogSum[2] += c[2]; fogSum[3]++; }
    groundDay[i] = toHexQ(c);
    // 纹理
    const v = hashInt(i) % 6;
    const crop = T.lcCrop?.[i] || 0, built = T.lcBuilt?.[i] || 0, tree = T.lcTree?.[i] || 0, snowF = T.lcSnow?.[i] || 0;
    let tk;
    if (bt === 'snow' || snowF >= 0.5) tk = 'snow';
    else if (feat === 'marsh') tk = 'marsh';
    else if (feat === 'floodplain') tk = 'flood';
    else if (crop >= 0.2 && relief !== 'mountains') { const lv = crop >= 0.7 ? 9 : crop >= 0.45 ? 7 : 4; tk = (lat[i] < 31 && !foreign ? 'paddy' : 'crop') + ':' + lv; }
    else if (relief === 'mountains') tk = 'rock';
    else tk = bt === 'desert' ? 'desert' : bt === 'tundra' ? 'tundra' : bt === 'plains' ? 'plains' : 'grass';
    texKey[i] = tk.includes(':') ? tk + ':' + v : tk + ':0:' + v;
    // 城镇等级
    let lvl = built >= 0.6 ? 4 : built >= 0.4 ? 3 : built >= 0.25 ? 2 : built >= 0.12 ? 1 : 0;
    const ch = C.cityHex?.[i];
    if (ch && !foreign) {
      const pop = cityPop.get(ch) || 0;
      if (pop >= 1e7 && built >= 0.35) lvl = 5;
      else if (pop >= 5e6 && built >= 0.3) lvl = Math.max(lvl, 4);
      else if (built >= 0.06) lvl = Math.max(lvl, 2);
    }
    urban[i] = foreign ? 0 : lvl;
    // 夜色主题：基于真实建成区（lcBuilt）+ 经济产出（civ.gold）计算夜光强度，呈现胡焕庸线灯海
    if (foreign) {
      groundNight[i] = toHexQ([12, 17, 25]);
    } else {
      const luma = c[0] * 0.29 + c[1] * 0.58 + c[2] * 0.13;
      let nc = mixc([14, 23, 35], [luma * 0.25, luma * 0.29, luma * 0.36], 0.55);
      if (relief === 'mountains') nc = mixc(nc, [30, 44, 62], 0.38);
      if (bt === 'snow' || snowF >= 0.4) nc = mixc(nc, [56, 74, 96], 0.45);
      const gVal = C.gold?.[i];
      const builtTerm = built > 0 ? Math.pow(Math.min(1, built * 1.45), 0.52) : 0;
      const goldTerm = gVal != null && gVal > 0 ? clamp(Math.log10(1 + gVal * 1.8) / 3.1, 0, 1) : builtTerm * 0.85;
      const lit = clamp(builtTerm * 0.62 + goldTerm * 0.42 + (lvl >= 4 ? 0.2 : lvl >= 2 ? 0.1 : 0) + (ch ? 0.12 : 0), 0, 1);
      nightLit[i] = lit;
      if (lit > 0.1) nc = mixc(nc, lit > 0.65 ? [252, 206, 114] : [188, 128, 44], Math.pow(lit, 1.35) * 0.72);
      groundNight[i] = toHexQ(nc);
    }
    // 青铜古舆主题：仿宋明青绿山水 + 宣纸古舆色盘
    if (foreign) {
      groundParch[i] = toHexQ([194, 185, 165]);
    } else {
      let pc = bt === 'grassland' ? [174, 189, 146] : bt === 'plains' ? [216, 204, 168] : bt === 'desert' ? [224, 201, 152] : bt === 'tundra' ? [184, 186, 166] : [238, 234, 222];
      if (feat === 'forest' || feat === 'jungle') pc = mixc(pc, [118, 150, 116], 0.46);
      else if (feat === 'marsh') pc = mixc(pc, [142, 168, 154], 0.4);
      else if (crop >= 0.35) pc = mixc(pc, [214, 198, 134], 0.35);
      if (relief === 'mountains') pc = mixc(pc, [140, 148, 136], 0.42);
      else if (relief === 'hills') pc = mixc(pc, [176, 166, 138], 0.25);
      pc = scl(pc, 0.88 + 0.12 * shadeF);
      groundParch[i] = toHexQ(pc);
    }
    // 图章
    const st = [];
    const hb = clamp(Math.floor(((ER?.[i] ?? 1500) - 800) / 1200), 0, 2);
    if (relief === 'mountains') {
      const snow = snowF >= 0.25 || (EM?.[i] ?? 0) >= 6500 ? 2 : snowF >= 0.04 || (EM?.[i] ?? 0) >= 5600 ? 1 : 0;
      st.push(['m', `m:${v}:${snow}:${hb}:${bt === 'desert' ? 1 : 0}`]);
    } else if (relief === 'hills') st.push(['h', `h:${v}`]);
    if (lvl >= 2) st.push(['u', `u:${lvl}:${v}`]);
    else {
      const ttype = feat === 'jungle' ? 'j' : (lat[i] >= 42 || e >= 2600) ? 'c' : lat[i] < 27 ? 'b' : 'mix';
      let n = 0;
      if (feat === 'forest' || feat === 'jungle') n = tree >= 0.75 ? 10 : tree >= 0.55 ? 8 : tree >= 0.35 ? 6 : 4;
      else if (tree >= 0.3) n = 3; else if (tree >= 0.15 && relief !== 'mountains') n = 2;
      if (feat === 'jungle') n += 3;
      if (relief === 'mountains') n = Math.min(n, 4);
      if (lvl === 1) n = Math.min(n, 2);
      if (n) st.push(['t', `t:${ttype}:${n}:${v}:${relief === 'mountains' ? 1 : 0}`]);
      if (lvl === 1) st.push(['u', `u:1:${v}`]);
    }
    if (feat === 'marsh') st.push(['r', `r:${v}`]);
    if (feat === 'oasis') st.push(['p', `p:${v}`]);
    stamps[i] = st.length ? st : null;
  }
  // 特大城市（≥ 500 万）溢出：市中心格周边建成区较高的格升级为中高层街区，天际线连成一片
  const spillSrc = []; for (let i = 0; i < N; i++) { const ch = C.cityHex?.[i]; if (ch && urban[i] >= 4 && (cityPop.get(ch) || 0) >= 5e6) spillSrc.push(i); }
  for (const i of spillSrc) for (let k = 0; k < 6; k++) {
    const j = nb[i * 6 + k]; if (j < 0 || isForeign[j] || isWater[j]) continue;
    const bj = T.lcBuilt?.[j] || 0, to = bj >= 0.3 ? 4 : bj >= 0.15 ? 3 : 0;
    if (!to || urban[j] >= to) continue;
    urban[j] = to; const v = hashInt(j) & 3;
    stamps[j] = (stamps[j] || []).filter((x) => x[0] !== 't' && x[0] !== 'u'); stamps[j].push(['u', `u:${to}:${v}`]);
  }
  // 资源 → 改良设施（采矿 / 油气）；风电与水电在 energy 图层载入后补
  // 只给战略矿产画矿井（石料、非金属等加成资源太普遍，画出来是噪声）
  const MINE = new Set(['coal', 'iron', 'aluminum', 'rareEarth', 'lithium', 'tungsten', 'antimony', 'copper', 'uranium', 'gold']);
  for (let i = 0; i < N; i++) { const r = C.resource?.[i]; if (!r) continue; if (r === 'oil' || r === 'gas') icon[i] = 'oil'; else if (MINE.has(r)) icon[i] = 'mine'; }
  let energyState = 0; // 0 未载入 1 载入中 2 已合并
  const mergeEnergy = () => {
    const H = STORE.layers.energy?.hex; if (!H) return false;
    for (let i = 0; i < N; i++) {
      if (!china[i]) continue;
      if ((H.capHydroMW?.[i] || 0) >= 1000) icon[i] = 'dam';
      else if (!icon[i] && ((H.capWindMW?.[i] || 0) >= 300 || (H.windTurbines?.[i] || 0) >= 60)) icon[i] = 'wind';
      else if (!icon[i] && (H.oilWells?.[i] || 0) >= 20) icon[i] = 'oil';
    }
    energyState = 2; return true;
  };
  if (STORE.layers.energy) mergeEnergy();

  const edgeHex = new Uint8Array(N); for (let i = 0; i < N; i++) for (let d = 0; d < 6; d++) if (nb[i * 6 + d] < 0) { edgeHex[i] = 1; break; }
  // ---- 边 ----
  // 海岸：陆地格与水格之间；省界：中国境内不同省；国界：中国与境外陆地
  const coastE = [], provE = [], natE = [];
  for (let i = 0; i < N; i++) {
    for (let d = 0; d < 6; d++) {
      const j = nb[i * 6 + d]; if (j < 0) continue;
      if (!isWater[i] && isWater[j]) coastE.push(i, d);
      // 两侧都是水面格（近海岛礁、海湾）时不画省界色带
      if (china[i] && china[j] && provOf[i] !== provOf[j] && !(isWater[i] && isWater[j])) provE.push(i, d);
      if (china[i] && !china[j] && isForeign[j]) natE.push(i, d);
    }
  }
  const coastLand = new Uint8Array(N); for (let k = 0; k < coastE.length; k += 2) coastLand[coastE[k]] = 1;
  // ---- 省玩家色：贪心着色 ----
  const adj = new Map();
  for (let k = 0; k < provE.length; k += 2) { const a = provOf[provE[k]], b = provOf[nb[provE[k] * 6 + provE[k + 1]]]; if (!adj.has(a)) adj.set(a, new Set()); adj.get(a).add(b); }
  const provs = [...new Set(provOf.filter((p) => p >= 0))];
  for (const p of provs) if (!adj.has(p)) adj.set(p, new Set());
  provs.sort((a, b) => adj.get(b).size - adj.get(a).size || a - b);
  const provColor = new Map();
  for (const p of provs) {
    const used = new Set([...adj.get(p)].map((q) => provColor.get(q)).filter(Boolean));
    const start = hashInt(p) % PLAYER.length;
    let c = PLAYER[start]; for (let k = 0; k < PLAYER.length; k++) { const cc = PLAYER[(start + k) % PLAYER.length]; if (!used.has(cc)) { c = cc; break; } }
    provColor.set(p, c);
  }

  // ---- 网格以外的邻国陆地（worldland 图层：Natural Earth 陆地轮廓，异步载入）----
  const FOG_LAND_DAY = fogSum[3] ? toHex([fogSum[0] / fogSum[3], fogSum[1] / fogSum[3], fogSum[2] / fogSum[3]]) : '#5a6068';
  const OUT_SEA_DAY = toHex(mixc(PAL.ocean, PAL.deep, 0.35));
  const THEME_CFG = {
    day: { fog: FOG_LAND_DAY, sea: OUT_SEA_DAY, mist: 'rgba(24,48,74,0.92)', mist0: 'rgba(24,48,74,0)', mistSolid: '#18304a', lake: toHex(PAL.lake), worldLake: toHex(mixc(PAL.lake, [70, 82, 96], 0.45)), coastLandSea: '#2d6d97', oceanCss: '#0d2a47' },
    night: { fog: '#0b1018', sea: '#05111f', mist: 'rgba(4,12,24,0.94)', mist0: 'rgba(4,12,24,0)', mistSolid: '#040c18', lake: '#0d2e4a', worldLake: '#081d33', coastLandSea: '#0b243f', oceanCss: '#05111f' },
    parchment: { fog: '#c2b9a4', sea: '#b2a68d', mist: 'rgba(166,154,130,0.92)', mist0: 'rgba(166,154,130,0)', mistSolid: '#a69a82', lake: '#97b0a8', worldLake: '#a8b5ab', coastLandSea: '#c4baa2', oceanCss: '#a69a82' },
  };
  const tcfg = () => THEME_CFG[curTheme] || THEME_CFG.day;
  const applyThemeDom = () => {
    document.body.dataset.theme = curTheme;
    document.documentElement.style.setProperty('--ocean', tcfg().oceanCss);
  };
  applyThemeDom();
  const [wx0, wy0, wx1, wy1] = map.allBounds;
  let worldLand = null, worldLakes = null;
  const loadWorld = () => {
    if (!STORE.has('worldland')) return;
    STORE.layer('worldland').then((L) => {
      if (!L?.rings) return;
      const u = L.unit || 100;
      const mk = (rings) => { const p = new Path2D(); for (const r of rings) { p.moveTo(r[0] * u, r[1] * u); for (let q = 2; q < r.length; q += 2) p.lineTo(r[q] * u, r[q + 1] * u); p.closePath(); } return p; };
      worldLand = mk(L.rings); worldLakes = mk(L.lakes || []);
      api.invalidate();
    }).catch((e) => console.warn('tiles: worldland', e));
  };

  // ---- 海岸线：把陆 / 水之间的格边连成折线，再用 Chaikin 平滑（浪花线、沙滩、浅滩、湖面都沿平滑线画）----
  const coastChains = []; // {pts: Float64Array [x,y,...] 世界坐标, closed, lake, bbox}
  {
    const segs = []; const keyOf = (x, y) => Math.round(x / 20) + ',' + Math.round(y / 20);
    const ends = new Map();
    for (let k = 0; k < coastE.length; k += 2) {
      const i = coastE[k], d = coastE[k + 1], j = nb[i * 6 + d];
      const [a, b] = DIR_EDGE[d];
      const ax = map.cx[i] + CORNERS[a][0] * s, ay = map.cy[i] + CORNERS[a][1] * s, bx = map.cx[i] + CORNERS[b][0] * s, by = map.cy[i] + CORNERS[b][1] * s;
      const sg = { ax, ay, bx, by, ka: keyOf(ax, ay), kb: keyOf(bx, by), lake: C.terrain[j] === 'lake', used: false };
      segs.push(sg);
      for (const kk of [sg.ka, sg.kb]) { let l = ends.get(kk); if (!l) ends.set(kk, (l = [])); l.push(sg); }
    }
    const other = (sg, kk) => (sg.ka === kk ? [sg.bx, sg.by, sg.kb] : [sg.ax, sg.ay, sg.ka]);
    for (const s0 of segs) {
      if (s0.used) continue; s0.used = true;
      const pts = [[s0.ax, s0.ay], [s0.bx, s0.by]];
      let closed = false;
      // 向 b 端延伸
      let kk = s0.kb;
      for (;;) {
        const nx = (ends.get(kk) || []).find((q) => !q.used && q.lake === s0.lake);
        if (!nx) break; nx.used = true;
        const [x, y, k2] = other(nx, kk);
        if (k2 === s0.ka) { closed = true; break; }
        pts.push([x, y]); kk = k2;
      }
      if (!closed) { // 向 a 端延伸
        kk = s0.ka;
        for (;;) {
          const nx = (ends.get(kk) || []).find((q) => !q.used && q.lake === s0.lake);
          if (!nx) break; nx.used = true;
          const [x, y, k2] = other(nx, kk);
          pts.unshift([x, y]); kk = k2;
        }
      }
      let Pp = pts;
      for (let it = 0; it < 2; it++) { // Chaikin × 2
        const Q = []; const n = Pp.length;
        if (!closed) Q.push(Pp[0]);
        for (let q = 0; q < (closed ? n : n - 1); q++) { const p0 = Pp[q], p1 = Pp[(q + 1) % n]; Q.push([p0[0] * 0.75 + p1[0] * 0.25, p0[1] * 0.75 + p1[1] * 0.25], [p0[0] * 0.25 + p1[0] * 0.75, p0[1] * 0.25 + p1[1] * 0.75]); }
        if (!closed) Q.push(Pp[n - 1]);
        Pp = Q;
      }
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; const fa = new Float64Array(Pp.length * 2);
      Pp.forEach(([x, y], q) => { fa[2 * q] = x; fa[2 * q + 1] = y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; });
      coastChains.push({ pts: fa, closed, lake: s0.lake, bbox: [x0, y0, x1, y1] });
    }
  }
  // 湖岸格：用相邻陆地的底色把湖格超出平滑岸线的角补成陆地（湖面因此是圆滑的，不是六边形台阶）
  const lakeShoreIdx = new Int32Array(N).fill(-1);
  for (let i = 0; i < N; i++) if (C.terrain[i] === 'lake') for (let d = 0; d < 6; d++) { const j = nb[i * 6 + d]; if (j >= 0 && !isWater[j]) { lakeShoreIdx[i] = j; break; } }

  // ---- 农田：世界锚定的田块图案（每约 280 km 一个方向），田块跨格连续 ----
  const CROP_TW = 34000; // 图案一块的世界尺寸（米）
  const CROP_ANG = [0, 0.32, -0.28, 0.62, -0.55, 1.45];
  const cropAng = (i) => CROP_ANG[hashInt((Math.floor(map.cx[i] / 280000) * 7349) ^ (Math.floor(map.cy[i] / 280000) * 1931 + 77)) % CROP_ANG.length];
  const cropPats = new Map();
  function cropPattern(ctx, kind, S) {
    const key = kind + '|' + S.toFixed(7);
    let p = cropPats.get(key); if (p !== undefined) return p;
    const px = Math.round(CROP_TW * S);
    if (px < 14 || px > 1400) { cropPats.set(key, null); return null; }
    const cv = document.createElement('canvas'); cv.width = cv.height = px; const g = cv.getContext('2d');
    const rand = rng(hashStr(kind));
    const paddy = kind === 'paddy';
    const cols = paddy ? ['#8fb85a', '#7aa84e', '#a4c46c', '#6f9e58', '#9bbf7a'] : ['#cdbb55', '#b2b04c', '#ddc673', '#98a646', '#c8a95a', '#a9b866'];
    const rows = 7, fh = px / rows, lw = Math.max(0.5, px * 0.003);
    for (let r = 0; r < rows; r++) {
      let x = 0; const y = r * fh;
      while (x < px - 1) {
        let w = px * (0.1 + rand() * 0.22); if (px - x - w < px * 0.07) w = px - x;
        g.globalAlpha = rand() < 0.2 ? 0.28 : 0.55 + rand() * 0.25; g.fillStyle = cols[(rand() * cols.length) | 0]; g.fillRect(x, y, w - lw, fh - lw); g.globalAlpha = 1;
        if (fh > 9) { g.strokeStyle = paddy ? 'rgba(170,215,215,0.38)' : 'rgba(90,75,30,0.26)'; g.lineWidth = Math.max(0.5, fh * 0.05); g.beginPath(); const nF = Math.max(2, Math.round(fh / 3.5)); for (let q = 1; q < nF; q++) { const yy = y + (q * (fh - lw)) / nF; g.moveTo(x + lw, yy); g.lineTo(x + w - 2 * lw, yy); } g.stroke(); }
        g.strokeStyle = 'rgba(60,72,30,0.2)'; g.lineWidth = lw; g.strokeRect(x, y, w - lw, fh - lw);
        x += w;
      }
    }
    p = ctx.createPattern(cv, 'repeat'); cropPats.set(key, p); return p;
  }
  // ---- 雾中陆地的明暗斑 ----
  let fogPat = null;
  function fogPattern(ctx) {
    if (fogPat) return fogPat;
    const T3 = 256, cv = document.createElement('canvas'); cv.width = cv.height = T3; const g = cv.getContext('2d');
    const rand = rng(7);
    for (let k = 0; k < 40; k++) {
      const x = rand() * T3, y = rand() * T3, r = 14 + rand() * 46, light = rand() < 0.5;
      for (const [ox, oy] of [[0, 0], [-T3, 0], [0, -T3], [-T3, -T3], [T3, 0], [0, T3]]) { const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r); gr.addColorStop(0, light ? 'rgba(200,205,200,0.10)' : 'rgba(20,26,34,0.12)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x + ox - r, y + oy - r, 2 * r, 2 * r); }
    }
    g.fillStyle = 'rgba(30,34,40,0.18)'; for (let k = 0; k < 500; k++) g.fillRect(rand() * T3, rand() * T3, 1, 1);
    fogPat = ctx.createPattern(cv, 'repeat'); return fogPat;
  }
  // ---- 水面波纹图案（屏幕尺寸固定，锚定在世界坐标上）----
  let wavePat = null, waveDpr = 0;
  function wavePattern(ctx, dpr) {
    if (wavePat && waveDpr === dpr) return wavePat;
    const T2 = Math.round(84 * dpr), cv = document.createElement('canvas'); cv.width = cv.height = T2; const g = cv.getContext('2d');
    const rand = rng(99); g.lineCap = 'round'; g.lineWidth = Math.max(0.8, 0.9 * dpr);
    for (let k = 0; k < 16; k++) {
      const x = rand() * T2, y = rand() * T2, l = (4 + rand() * 5) * dpr;
      g.strokeStyle = k % 3 ? 'rgba(190,225,245,0.16)' : 'rgba(5,20,40,0.18)';
      for (const [ox, oy] of [[0, 0], [-T2, 0], [0, -T2], [-T2, -T2]]) { g.beginPath(); g.moveTo(x + ox - l, y + oy); g.quadraticCurveTo(x + ox, y + oy - l * 0.45, x + ox + l, y + oy); g.stroke(); }
    }
    wavePat = ctx.createPattern(cv, 'repeat'); waveDpr = dpr; return wavePat;
  }

  // ---- 空间分箱 ----
  const BIN = 100000;
  const nbx = Math.ceil((wx1 - wx0) / BIN) + 1, nby = Math.ceil((wy1 - wy0) / BIN) + 1;
  const bins = Array.from({ length: nbx * nby }, () => []);
  for (let i = 0; i < N; i++) bins[Math.floor((map.cy[i] - wy0) / BIN) * nbx + Math.floor((map.cx[i] - wx0) / BIN)].push(i);
  const hexesIn = (x0, y0, x1, y1) => {
    const out = [];
    if (x1 < wx0 || y1 < wy0 || x0 > wx1 || y0 > wy1) return out;
    const bx0 = clamp(Math.floor((x0 - wx0) / BIN), 0, nbx - 1), bx1 = clamp(Math.floor((x1 - wx0) / BIN), 0, nbx - 1);
    const by0 = clamp(Math.floor((y0 - wy0) / BIN), 0, nby - 1), by1 = clamp(Math.floor((y1 - wy0) / BIN), 0, nby - 1);
    for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) for (const i of bins[by * nbx + bx]) { const x = map.cx[i], y = map.cy[i]; if (x >= x0 && x <= x1 && y >= y0 && y <= y1) out.push(i); }
    return out.sort((a, b) => a - b);
  };

  // ---- 分块缓存 ----
  const CH = 512, PAD = 2;
  const chunks = new Map(); // key → canvas
  const pool = []; // 被淘汰的分块画布，重复使用（避免频繁分配大画布）
  let lowCv = null; // 共用的低分辨率海面画布
  const stats = { chunks: 0, built: 0, lastChunkMs: 0, sprites: 0, bytes: 0 };
  const bucketOf = (k) => 2 ** (Math.ceil(Math.log2(k) * 3 - 1e-6) / 3);
  const lodOf = (Rpx) => (Rpx < 10 ? 'far' : Rpx < 22 ? 'mid' : Rpx < 44 ? 'near' : 'close');
  const pIdx = (p) => Math.max(0, PLAYER.indexOf(provColor.get(p)));

  function renderChunk(kb, dpr, ix, iy) {
    const t0 = performance.now();
    const S = kb * dpr, WW = CH / S; // 每块世界宽度（米）
    const X0 = ix * WW - PAD / S, Y0 = iy * WW - PAD / S; // 画布左上角对应的世界坐标
    const size = CH + 2 * PAD;
    const cv = pool.pop() || document.createElement('canvas'); if (cv.width !== size) cv.width = cv.height = size;
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    const Rd = s * S, Rc = s * kb; // 设备 / CSS 像素半径
    const mg = s * 1.8;
    const list = hexesIn(X0 - mg, Y0 - mg, X0 + size / S + mg, Y0 + size / S + mg);
    const P = (i) => [(map.cx[i] - X0) * S + PAD, (map.cy[i] - Y0) * S + PAD];
    const toWorld = () => ctx.setTransform(S, 0, 0, S, -X0 * S + PAD, -Y0 * S + PAD);
    const TC = tcfg(), isNight = curTheme === 'night', isParch = curTheme === 'parchment';
    // 1. 网格以外：海 + 邻国陆地（雾色）+ 大湖
    ctx.fillStyle = TC.sea; ctx.fillRect(0, 0, size, size);
    if (worldLand) { toWorld(); ctx.fillStyle = TC.fog; ctx.fill(worldLand); ctx.fillStyle = TC.worldLake; ctx.fill(worldLakes); ctx.setTransform(1, 0, 0, 1, 0, 0); }
    // 2. 网格内的海：低分辨率画再放大，深浅自然过渡
    if (list.length) {
      const f = clamp(Math.round(Rd / 1.6), 1, 10);
      const lw = Math.ceil(size / f) + 1;
      if (!lowCv) lowCv = document.createElement('canvas');
      if (lowCv.width < lw) lowCv.width = lowCv.height = lw;
      const lg = lowCv.getContext('2d'); lg.setTransform(1, 0, 0, 1, 0, 0); lg.globalAlpha = 1; lg.clearRect(0, 0, lowCv.width, lowCv.height);
      const byCol = new Map();
      // 网格最外圈向外柔和延伸一点，避免网格边缘露出硬台阶
      for (const i of list) { if (!edgeHex[i]) continue; lg.globalAlpha = isWater[i] ? 0.45 : 0.3; lg.fillStyle = groundOf(i); lg.beginPath(); const [x, y] = P(i); hexAt(lg, x / f, y / f, (Rd * 1.8) / f); lg.fill(); }
      lg.globalAlpha = 1;
      for (const i of list) { if (!isWater[i] && !coastLand[i]) continue; const c = isWater[i] ? groundOf(i) : TC.coastLandSea; let a = byCol.get(c); if (!a) byCol.set(c, (a = [])); a.push(i); }
      for (const [c, arr] of byCol) { lg.fillStyle = c; lg.beginPath(); for (const i of arr) { const [x, y] = P(i); hexAt(lg, x / f, y / f, (Rd * 1.08) / f); } lg.fill(); }
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(lowCv, 0, 0, lw, lw, 0, 0, lw * f, lw * f);
    }
    // 2b. 波纹：整块铺一层（陆地随后盖住）
    if (Rc >= 2.5) {
      const wp = wavePattern(ctx, dpr), T2 = Math.round(84 * dpr);
      wp.setTransform(new DOMMatrix().translateSelf((-X0 * S) % T2, (-Y0 * S) % T2));
      ctx.globalAlpha = clamp((Rc - 2.5) / 4, 0.3, 1) * (isNight ? 0.45 : isParch ? 0.65 : 1); ctx.fillStyle = wp; ctx.fillRect(0, 0, size, size); ctx.globalAlpha = 1;
    }
    if (worldLand) { // 网格外陆地盖住波纹；再叠一层雾中地貌的明暗斑（世界锚定，只是质感，不代表任何数据）
      toWorld(); ctx.fillStyle = TC.fog; ctx.fill(worldLand);
      ctx.save(); ctx.clip(worldLand); ctx.setTransform(1, 0, 0, 1, 0, 0);
      const fp = fogPattern(ctx), T3 = 256; fp.setTransform(new DOMMatrix().translateSelf((-X0 * S) % T3, (-Y0 * S) % T3));
      ctx.globalAlpha = isNight ? 0.35 : isParch ? 0.14 : 1;
      ctx.fillStyle = fp; ctx.fillRect(0, 0, size, size); ctx.restore();
      ctx.globalAlpha = 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (!list.length) { stats.built++; stats.lastChunkMs = Math.round(performance.now() - t0); return cv; }
    // 3. 浅滩光带（陆地会盖住一半）
    const cx1 = X0 + size / S;
    const chainsIn = coastChains.filter((c) => !(c.bbox[2] < X0 - mg || c.bbox[0] > cx1 + mg || c.bbox[3] < Y0 - mg || c.bbox[1] > Y0 + size / S + mg));
    const chainPath = (pred) => {
      ctx.beginPath();
      for (const c of chainsIn) { if (!pred(c)) continue; const p = c.pts; ctx.moveTo((p[0] - X0) * S + PAD, (p[1] - Y0) * S + PAD); for (let q = 2; q < p.length; q += 2) ctx.lineTo((p[q] - X0) * S + PAD, (p[q + 1] - Y0) * S + PAD); if (c.closed) ctx.closePath(); }
    };
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (Rc >= 4) {
      chainPath(() => true);
      if (isNight) {
        ctx.strokeStyle = 'rgba(42,118,168,0.16)'; ctx.lineWidth = Rd * 0.65; ctx.stroke();
        ctx.strokeStyle = 'rgba(110,186,232,0.12)'; ctx.lineWidth = Rd * 0.25; ctx.stroke();
      } else if (isParch) {
        ctx.strokeStyle = 'rgba(98,128,124,0.22)'; ctx.lineWidth = Rd * 0.72; ctx.stroke();
        ctx.strokeStyle = 'rgba(72,96,94,0.18)'; ctx.lineWidth = Rd * 0.32; ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(96,196,206,0.22)'; ctx.lineWidth = Rd * 0.72; ctx.stroke();
        ctx.strokeStyle = 'rgba(130,224,224,0.18)'; ctx.lineWidth = Rd * 0.34; ctx.stroke();
      }
    }
    // 4. 陆地底色
    const byCol = new Map();
    for (const i of list) { if (isWater[i]) continue; const c = groundOf(i); let a = byCol.get(c); if (!a) byCol.set(c, (a = [])); a.push(i); }
    const sc = 1 + 0.8 / Rd;
    for (const [c, arr] of byCol) { ctx.fillStyle = c; ctx.beginPath(); for (const i of arr) { const [x, y] = P(i); hexAt(ctx, x, y, Rd * sc); } ctx.fill(); }
    // 4b. 湖：湖岸格先补成岸边陆地色，再按平滑岸线填湖面（不再是六边形台阶）
    if (Rc >= 3) {
      byCol.clear();
      for (const i of list) { const j = lakeShoreIdx[i]; if (j < 0) continue; const c = groundOf(j); let a = byCol.get(c); if (!a) byCol.set(c, (a = [])); a.push(i); }
      if (byCol.size) {
        for (const [c, arr] of byCol) { ctx.fillStyle = c; ctx.beginPath(); for (const i of arr) { const [x, y] = P(i); hexAt(ctx, x, y, Rd * 1.02); } ctx.fill(); }
        chainPath((c) => c.lake && c.closed); ctx.fillStyle = TC.lake; ctx.fill('evenodd');
      }
    }
    // 5. 地表纹理（农田用世界锚定图案，其它按格精灵）
    if (Rc >= 5 && !isNight) {
      const rb = pickRb(Rd);
      const texAlpha = isParch ? 0.56 : 1;
      const crops = new Map();
      for (const i of list) {
        if (isWater[i]) continue;
        const tk = texKey[i];
        if (!isForeign[i] && (tk.startsWith('crop') || tk.startsWith('paddy'))) { const ck = (tk.startsWith('paddy') ? 'paddy' : 'crop') + '|' + cropAng(i) + '|' + tk.split(':')[1]; let a = crops.get(ck); if (!a) crops.set(ck, (a = [])); a.push(i); continue; }
        const [x, y] = P(i);
        ctx.globalAlpha = (isForeign[i] ? 0.35 : Rc < 8 ? 0.7 : 1) * texAlpha;
        blit(ctx, getSprite('tex', tk, rb), x, y, Rd);
      }
      ctx.globalAlpha = 1;
      for (const [ck, arr] of crops) {
        const [kind, ang, lv] = ck.split('|');
        const pat = cropPattern(ctx, kind, S);
        if (!pat) { ctx.globalAlpha = (Rc < 8 ? 0.7 : 1) * texAlpha; for (const i of arr) { const [x, y] = P(i); blit(ctx, getSprite('tex', texKey[i], rb), x, y, Rd); } ctx.globalAlpha = 1; continue; }
        pat.setTransform(new DOMMatrix().translateSelf(-X0 * S + PAD, -Y0 * S + PAD).rotateSelf(+ang * 180 / Math.PI));
        ctx.fillStyle = pat; ctx.globalAlpha = (lv === '4' ? 0.75 : 0.9) * texAlpha;
        ctx.beginPath(); for (const i of arr) { const [x, y] = P(i); hexAt(ctx, x, y, Rd * 1.01); } ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    // 6. 网格线（只在陆地，很淡：地块读作连续地貌，而不是马赛克）
    if (Rc > 11) {
      ctx.beginPath();
      for (const i of list) { if (isWater[i]) continue; const [x, y] = P(i); for (let d = 0; d < 3; d++) { const [a, b] = DIR_EDGE[d]; ctx.moveTo(x + CORNERS[a][0] * Rd, y + CORNERS[a][1] * Rd); ctx.lineTo(x + CORNERS[b][0] * Rd, y + CORNERS[b][1] * Rd); } }
      ctx.strokeStyle = isNight ? `rgba(180,210,245,${Math.min(0.08, (Rc - 11) * 0.005).toFixed(3)})` : isParch ? `rgba(82,58,32,${Math.min(0.11, (Rc - 11) * 0.006).toFixed(3)})` : `rgba(0,0,0,${Math.min(0.07, (Rc - 11) * 0.005).toFixed(3)})`;
      ctx.lineWidth = dpr; ctx.lineCap = 'butt'; ctx.stroke();
    }
    // 7. 浪花线（沿平滑岸线）
    chainPath(() => true);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (isNight) {
      ctx.strokeStyle = 'rgba(104,172,224,0.34)'; ctx.lineWidth = Math.max(0.8, clamp(Rc * 0.06, 0.8, 2.2)) * dpr; ctx.stroke();
    } else if (isParch) {
      ctx.strokeStyle = 'rgba(66,48,28,0.52)'; ctx.lineWidth = clamp(Rc * 0.09, 0.9, 2.8) * dpr; ctx.stroke();
      if (Rc >= 6) { ctx.strokeStyle = 'rgba(244,236,216,0.45)'; ctx.lineWidth = clamp(Rc * 0.04, 0.5, 1.4) * dpr; ctx.stroke(); }
    } else if (Rc < 4) { ctx.strokeStyle = 'rgba(240,226,180,0.5)'; ctx.lineWidth = 1.1 * dpr; ctx.stroke(); }
    else {
      ctx.strokeStyle = 'rgba(214,196,150,0.55)'; ctx.lineWidth = clamp(Rc * 0.12, 1, 5) * dpr; ctx.stroke(); // 沙
      ctx.strokeStyle = 'rgba(242,252,252,0.62)'; ctx.lineWidth = clamp(Rc * 0.06, 0.7, 3) * dpr; ctx.stroke(); // 浪花
      if (Rc >= 22) { ctx.save(); ctx.translate(0, Rd * 0.1); ctx.strokeStyle = 'rgba(235,248,250,0.28)'; ctx.lineWidth = clamp(Rc * 0.03, 0.6, 2) * dpr; ctx.stroke(); ctx.restore(); }
    }
    // 8. 立体图章（按行序 = 由北向南，近处压远处）；同类起伏的相邻格之间加「桥」，山脉 / 丘陵连成一线
    if (Rc >= 4) {
      const rb = pickRb(Rd);
      const stampAlpha = isNight ? 0.34 : isParch ? 0.78 : 1;
      for (const i of list) {
        const st = stamps[i]; if (!st) continue;
        const [x, y] = P(i);
        for (const [k, key] of st) {
          if (isNight && k !== 'm' && k !== 'h') continue; // 夜色下只保留山脉/丘陵剪影，城镇改由夜光灯海呈现
          if (k === 'm' ? Rc < 4.5 : k === 'u' ? Rc < (urban[i] >= 3 ? 4 : 7) : Rc < 6) continue;
          if (k !== 'm' && k !== 'u' && Rc < 9 && (k === 'r' || k === 'p')) continue;
          ctx.globalAlpha = (isForeign[i] ? 0.35 : 1) * stampAlpha;
          blit(ctx, getSprite('stamp', k === 'u' ? key + ':' + pIdx(provOf[i]) : key, rb), x, y, Rd);
          if (k === 'm' || (k === 'h' && Rc >= 6)) for (const d of [0, 5, 4]) {
            const j = nb[i * 6 + d]; if (j < 0 || !stamps[j]?.some((q) => q[0] === k)) continue;
            const [xj, yj] = P(j);
            const bk = k === 'm' ? key.replace(/^m:(\d):\d/, (_, v) => `m:${(+v + 3) % 6}:0`) : key;
            blit(ctx, getSprite('stamp', bk, rb), (x + xj) / 2, (y + yj) / 2 + Rd * 0.08, Rd * 0.62);
          }
        }
      }
      ctx.globalAlpha = 1;
    }
    // 8b. 华灯夜色模式：真实建成区与 GDP 驱动的「卫星夜光灯海」
    if (isNight) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const i of list) {
        if (!china[i] || isWater[i]) continue;
        const lit = nightLit[i];
        if (lit < 0.09) continue;
        const [x, y] = P(i);
        const rad = Rd * (0.95 + lit * 1.45);
        const gr = ctx.createRadialGradient(x, y, 0, x, y, rad);
        const a0 = Math.min(0.88, lit * 0.78);
        if (lit >= 0.62) {
          gr.addColorStop(0, `rgba(255,244,205,${a0.toFixed(3)})`);
          gr.addColorStop(0.32, `rgba(255,196,82,${(a0 * 0.68).toFixed(3)})`);
          gr.addColorStop(0.7, `rgba(218,118,28,${(a0 * 0.22).toFixed(3)})`);
          gr.addColorStop(1, 'rgba(0,0,0,0)');
        } else {
          gr.addColorStop(0, `rgba(255,210,118,${(a0 * 0.72).toFixed(3)})`);
          gr.addColorStop(0.45, `rgba(220,132,36,${(a0 * 0.28).toFixed(3)})`);
          gr.addColorStop(1, 'rgba(0,0,0,0)');
        }
        ctx.fillStyle = gr;
        ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
        // 放大后增加细腻街区灯火颗粒（按格内确定性分布）
        if (Rc >= 4.5 && lit >= 0.16) {
          const rand = rng(hashInt(i ^ 0x51a7));
          const dots = Math.min(28, Math.round(3 + lit * lit * (Rc >= 14 ? 24 : 10)));
          for (let q = 0; q < dots; q++) {
            const ang = rand() * TAU, dist = Math.sqrt(rand()) * Rd * (0.35 + 0.52 * (1 - lit * 0.3));
            const dx = x + Math.cos(ang) * dist, dy = y + Math.sin(ang) * dist * 0.88;
            const sz = Math.max(0.8, (0.7 + rand() * 1.1) * dpr * clamp(Rc / 14, 0.65, 1.45));
            ctx.fillStyle = q < 3 && lit > 0.55 ? 'rgba(255,250,224,0.85)' : rand() < 0.7 ? 'rgba(255,212,112,0.72)' : 'rgba(240,152,64,0.58)';
            ctx.fillRect(dx - sz / 2, dy - sz / 2, sz, sz);
          }
        }
      }
      ctx.restore();
    }
    // 9. 改良设施图标
    if (Rc >= 28 && !isNight) {
      if (energyState === 0 && STORE.has('energy')) { energyState = 1; STORE.layer('energy').then(() => { if (mergeEnergy()) api.invalidate(); }).catch((e) => { console.warn('tiles: energy', e); energyState = 2; }); }
      const rb = pickRb(Rd);
      for (const i of list) { if (!icon[i]) continue; const [x, y] = P(i); blit(ctx, getSprite('icon', icon[i], rb), x - Rd * 0.46, y + Rd * 0.42, Rd * 0.8); }
    }
    stats.built++; stats.lastChunkMs = Math.round(performance.now() - t0); stats.sprites = SPRITES.size;
    return cv;
  }
  const touchLRU = (key, v) => { chunks.delete(key); chunks.set(key, v); };
  // LRU 按字节封顶（约 48 MB），至少保留当前视口需要的块；淘汰的画布进池子重用
  const BYTES = (CH + 2 * PAD) ** 2 * 4;
  function trimLRU(keep) {
    const cap = Math.max(keep + 4, Math.floor(48e6 / BYTES));
    while (chunks.size > cap) { const k = chunks.keys().next().value; const cv = chunks.get(k); chunks.delete(k); if (pool.length < 6) pool.push(cv); else cv.width = cv.height = 0; }
    stats.chunks = chunks.size; stats.bytes = chunks.size * BYTES;
  }
  let pendingTimer = 0;

  // ---- 视角模式 ----
  const modeOf = () => {
    const res = APP.state.lensRes;
    if (!res) return APP.state.lensShownRes?.tiles || { mode: 'full' };
    return res.tiles || { mode: 'tint' };
  };
  const visList = (map, pred) => { const out = []; const vis = map._vis; for (let i = 0; i < N; i++) if (vis[i] && pred(i)) out.push(i); return out; };
  const fillHexes = (ctx, map, arr, scale) => { for (let j = 0; j < arr.length; j += 96) { ctx.beginPath(); const e = Math.min(arr.length, j + 96); for (let q = j; q < e; q++) map.hexPath(ctx, arr[q], scale); ctx.fill(); } };

  // 海雾：网格外接矩形以外渐变到不透明（随主题切换海雾色）
  const EXT = 320000;
  function drawMist(ctx, map) {
    const TC = tcfg();
    const k = map.k, ox = map.ox, oy = map.oy, W = map.W, H = map.H, B = 260000;
    const X = (x) => (x - ox) * k, Y = (y) => (y - oy) * k;
    const a0 = X(wx0), b0 = Y(wy0), a1 = X(wx1), b1 = Y(wy1), d = B * k;
    ctx.save();
    const p = new Path2D(); p.rect(-10, -10, W + 20, H + 20); p.rect(a0 - d, b0 - d, a1 - a0 + 2 * d, b1 - b0 + 2 * d);
    ctx.fillStyle = TC.mist; ctx.fill(p, 'evenodd');
    const strip = (x0, y0, x1, y1, gx0, gy0, gx1, gy1) => { const g = ctx.createLinearGradient(gx0, gy0, gx1, gy1); g.addColorStop(0, TC.mist0); g.addColorStop(1, TC.mist); ctx.fillStyle = g; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); };
    strip(a0 - d, b0 - d, a0, b1 + d, a0, 0, a0 - d, 0);
    strip(a1, b0 - d, a1 + d, b1 + d, a1, 0, a1 + d, 0);
    strip(a0, b0 - d, a1, b0, 0, b0, 0, b0 - d);
    strip(a0, b1, a1, b1 + d, 0, b1, 0, b1 + d);
    ctx.restore();
  }
  const renderer = {
    ownsGrid: true,
    // 画进地图视口缓存（ctx 已带 dpr 变换；map.ox/oy/W/H 此时就是缓存画布的范围）
    drawBase(ctx, map) {
      const TC = tcfg();
      const k = map.k, dpr = map.dpr, kb = bucketOf(k), S = kb * dpr, WW = CH / S;
      const x0 = map.ox, y0 = map.oy, x1 = map.ox + map.W / k, y1 = map.oy + map.H / k;
      const ix0 = Math.floor(x0 / WW), ix1 = Math.floor(x1 / WW), iy0 = Math.floor(y0 / WW), iy1 = Math.floor(y1 / WW);
      const t0 = performance.now(); let missing = 0, needed = 0;
      const todo = [];
      for (let iy = iy0; iy <= iy1; iy++) for (let ix = ix0; ix <= ix1; ix++) {
        // 网格外接矩形外扩 EXT 以外的块只有海雾：不缓存，直接填色
        const bx0 = ix * WW, by0 = iy * WW;
        if (bx0 > wx1 + EXT || by0 > wy1 + EXT || bx0 + WW < wx0 - EXT || by0 + WW < wy0 - EXT) { todo.push([ix, iy, null]); continue; }
        needed++;
        const key = curTheme + '|' + kb.toFixed(9) + '|' + dpr + '|' + ix + '|' + iy;
        let c = chunks.get(key);
        if (!c && performance.now() - t0 < 50) { c = renderChunk(kb, dpr, ix, iy); chunks.set(key, c); }
        else if (c) touchLRU(key, c);
        if (!c) missing++;
        todo.push([ix, iy, c]);
      }
      trimLRU(needed);
      ctx.fillStyle = TC.mistSolid; ctx.fillRect(0, 0, map.W, map.H);
      if (missing) { // 来不及画的块：先用平面底色顶上
        const vis = map._vis;
        const by = new Map(); for (let i = 0; i < N; i++) { if (!vis[i]) continue; const c = groundOf(i); let a = by.get(c); if (!a) by.set(c, (a = [])); a.push(i); }
        for (const [c, arr] of by) { ctx.fillStyle = c; fillHexes(ctx, map, arr, 1.03); }
        clearTimeout(pendingTimer); pendingTimer = setTimeout(() => map.redraw(), 30);
      }
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      const f = k / kb;
      for (const [ix, iy, c] of todo) {
        if (!c) continue;
        const dx = (ix * WW - x0) * k, dy = (iy * WW - y0) * k;
        const ax = Math.round(dx * dpr) / dpr, ay = Math.round(dy * dpr) / dpr;
        const bx = Math.round((dx + CH / dpr * f) * dpr) / dpr, by = Math.round((dy + CH / dpr * f) * dpr) / dpr;
        ctx.drawImage(c, PAD, PAD, CH, CH, ax, ay, bx - ax, by - ay);
      }
      drawMist(ctx, map);
      // 视角着色
      const mode = modeOf();
      if (mode.mode === 'full') return true;
      if (mode.mode === 'dim') {
        const land = visList(map, (i) => china[i] && !isWater[i]);
        ctx.fillStyle = `rgba(8,14,22,${mode.dim ?? 0.5})`; fillHexes(ctx, map, land, 1.02);
        if (mode.tint) {
          const by = new Map(); for (const i of land) { const c = mode.tint(i); if (!c) continue; let a = by.get(c); if (!a) by.set(c, (a = [])); a.push(i); }
          ctx.globalAlpha = mode.alpha ?? 0.6; for (const [c, arr] of by) { ctx.fillStyle = c; fillHexes(ctx, map, arr, 1.02); } ctx.globalAlpha = 1;
        }
        return true;
      }
      // 数据视角：中国境内去饱和 → 半透明视角色
      const land = visList(map, (i) => china[i] && !isWater[i] && map.fill[i]);
      ctx.save();
      ctx.globalCompositeOperation = 'saturation'; ctx.fillStyle = '#808080'; ctx.globalAlpha = 0.9; fillHexes(ctx, map, land, 1.02);
      ctx.restore();
      const by = new Map(); for (const i of land) { const c = map.fill[i]; let a = by.get(c); if (!a) by.set(c, (a = [])); a.push(i); }
      const Rpx = s * k;
      ctx.globalAlpha = mode.alpha ?? (Rpx < 6 ? 0.86 : Rpx < 22 ? 0.8 : 0.74);
      for (const [c, arr] of by) { ctx.fillStyle = c; fillHexes(ctx, map, arr, 1.02); }
      ctx.globalAlpha = 1;
      return true;
    },
    // 省界：内侧玩家色光带 + 暗线 + 浅色虚线；国界：亮金线带辉光（古舆下改为朱砂双线）
    drawBorders(ctx, map) {
      const k = map.k, ox = map.ox, oy = map.oy, vis = map._vis, Rpx = s * k;
      const full = modeOf().mode === 'full';
      const isNight = curTheme === 'night', isParch = curTheme === 'parchment';
      const bandA = isNight ? (full ? 0.28 : 0.24) : isParch ? (full ? 0.42 : 0.34) : (full ? 0.62 : 0.45);
      // 色带宽度按屏幕像素（3–5 px），从全国视图起就清楚可见
      const bw = clamp(Rpx * 0.17, 3, 5);
      const t = clamp(bw / (Rpx * 0.866), 0.05, 0.9);
      const byC = new Map();
      for (let q = 0; q < provE.length; q += 2) {
        const i = provE[q]; if (!vis[i]) continue;
        const c = provColor.get(provOf[i]); let a = byC.get(c); if (!a) byC.set(c, (a = [])); a.push(i, provE[q + 1]);
      }
      for (let q = 0; q < natE.length; q += 2) { const i = natE[q]; if (!vis[i]) continue; const c = provColor.get(provOf[i]); let a = byC.get(c); if (!a) byC.set(c, (a = [])); a.push(i, natE[q + 1]); }
      const band = (arr, tt) => {
        ctx.beginPath();
        for (let q = 0; q < arr.length; q += 2) {
          const i = arr[q], [a, b] = DIR_EDGE[arr[q + 1]];
          const cx = (map.cx[i] - ox) * k, cy = (map.cy[i] - oy) * k, r = s * k;
          const ax = cx + CORNERS[a][0] * r, ay = cy + CORNERS[a][1] * r, bx = cx + CORNERS[b][0] * r, by = cy + CORNERS[b][1] * r;
          ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(bx + (cx - bx) * tt, by + (cy - by) * tt); ctx.lineTo(ax + (cx - ax) * tt, ay + (cy - ay) * tt); ctx.closePath();
        }
        ctx.fill();
      };
      for (const [c, arr] of byC) {
        ctx.fillStyle = c; ctx.globalAlpha = bandA * 0.35; band(arr, Math.min(0.95, t * 1.9));
        ctx.globalAlpha = bandA; band(arr, t);
      }
      ctx.globalAlpha = 1;
      const lines = (arr, once) => {
        ctx.beginPath();
        for (let q = 0; q < arr.length; q += 2) {
          const i = arr[q], d = arr[q + 1]; if (!vis[i]) continue;
          const j = nb[i * 6 + d]; if (once && j < i && vis[j]) continue;
          const [a, b] = DIR_EDGE[d]; const cx = (map.cx[i] - ox) * k, cy = (map.cy[i] - oy) * k, r = s * k;
          ctx.moveTo(cx + CORNERS[a][0] * r, cy + CORNERS[a][1] * r); ctx.lineTo(cx + CORNERS[b][0] * r, cy + CORNERS[b][1] * r);
        }
      };
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      lines(provE, true);
      ctx.strokeStyle = isNight ? 'rgba(90,145,205,0.42)' : isParch ? 'rgba(66,44,24,0.52)' : 'rgba(15,10,5,0.55)';
      ctx.lineWidth = clamp(Rpx * 0.09, 0.8, 2.2); ctx.stroke();
      if (Rpx >= 4) {
        ctx.setLineDash([clamp(Rpx * 0.35, 2, 9), clamp(Rpx * 0.25, 2, 6)]);
        ctx.strokeStyle = isNight ? 'rgba(235,206,140,0.34)' : isParch ? 'rgba(130,86,42,0.5)' : 'rgba(255,236,190,0.55)';
        ctx.lineWidth = clamp(Rpx * 0.04, 0.6, 1.3); ctx.stroke(); ctx.setLineDash([]);
      }
      lines(natE, false);
      if (isParch) {
        ctx.strokeStyle = 'rgba(168,52,38,0.22)'; ctx.lineWidth = clamp(Rpx * 0.42, 3.2, 9); ctx.stroke();
        ctx.strokeStyle = 'rgba(72,26,18,0.72)'; ctx.lineWidth = clamp(Rpx * 0.16, 1.8, 4.2); ctx.stroke();
        ctx.strokeStyle = 'rgba(196,64,46,0.92)'; ctx.lineWidth = clamp(Rpx * 0.09, 1.2, 2.8); ctx.stroke();
      } else {
        ctx.strokeStyle = isNight ? 'rgba(255,204,96,0.28)' : 'rgba(255,200,90,0.22)'; ctx.lineWidth = clamp(Rpx * 0.4, 3, 9); ctx.stroke();
        ctx.strokeStyle = 'rgba(30,20,6,0.6)'; ctx.lineWidth = clamp(Rpx * 0.16, 1.8, 4.5); ctx.stroke();
        ctx.strokeStyle = isNight ? 'rgba(255,222,140,0.92)' : 'rgba(255,232,160,0.85)'; ctx.lineWidth = clamp(Rpx * 0.08, 1.2, 3); ctx.stroke();
      }
    },
  };

  const onThemeChange = [];
  const api = {
    get theme() { return curTheme; },
    setTheme(t) {
      if (t !== 'day' && t !== 'night' && t !== 'parchment') return;
      if (t === curTheme) return;
      curTheme = t;
      try { localStorage.setItem(THEME_KEY, t); } catch { /* */ }
      applyThemeDom();
      api.invalidate();
      for (const f of onThemeChange) { try { f(t); } catch (e) { console.warn('tiles theme cb', e); } }
      APP.urlState?.schedule?.('state');
    },
    onThemeChange,
    nightLit,
    provColor: (ad) => provColor.get(+ad) || '#9aa8b8',
    groundColor: (i) => groundOf(i) || null,
    urbanLevel: (i) => urban[i] || 0,
    isWater: (i) => !!isWater[i], isForeign: (i) => !!isForeign[i],
    lod: (m = MAP) => lodOf(m.s * m.k),
    invalidate() { for (const cv of chunks.values()) if (pool.length < 6) pool.push(cv); chunks.clear(); stats.chunks = 0; MAP.redraw(); },
    stats, renderer,
  };
  app.tiles = api;
  app.urlExtras.push({
    serialize: () => (curTheme !== 'day' ? 'theme=' + curTheme : null),
    apply: (s) => { if (s.theme === 'day' || s.theme === 'night' || s.theme === 'parchment') api.setTheme(s.theme); },
  });
  map.tileRenderer = renderer;
  loadWorld();
  // main.js 的金色省界线由 drawBorders 取代；保留地级市分界（调淡）
  // main.js 给两组边界打了 id（'prov' / 'city'）；颜色匹配只作旧版兜底
  map.borderSets = map.borderSets.filter((b) => b.id !== 'prov' && !/245,\s*210,\s*122/.test(b.color));
  for (const b of map.borderSets) if (b.id === 'city' || /255,\s*240,\s*200/.test(b.color)) { b.color = 'rgba(255,240,200,0.2)'; b.minPx = 10; }
  map.redraw();
}
