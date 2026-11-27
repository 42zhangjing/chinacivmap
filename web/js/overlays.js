// 地图叠加层：城市（旗标模块不在时的后备：按人口定大小，省会/首都星标）、奇观徽章、资源徽章、地形纹理、河湖、交通线、
// 各视角的点要素（电厂 / 矿山 / 高校 / 遗产 / 宗教场所 / 地震 / 台风）。
// 全部注册为 map.staticOverlays（画进离屏缓存，平移不重画），按缩放级别做细节分级（LOD）。
// 当前视角通过 compute() 结果里的 ov:[key] 声明需要哪些叠加层。
import { project } from './proj.js';
import { RES_EMOJI, RES_CLASS, FUEL, MINE_GROUPS } from './civlenses.js';

const TAU = Math.PI * 2;
let APP, STORE, MAP;
const on = (k) => (APP.state.lensRes?.ov || []).includes(k);

// ---------- 地图图层开关（toolbar 模块渲染成开关；urlstate 写进 #layers=） ----------
// 本模块给 app 增加：
//   app.mapLayers = 数组 [{id, key, label, icon, desc, get(), set(on), toggle(), on}]（只含有数据的图层；toolbar 按它渲染开关），
//   数组上另挂对象式接口：{
//     items: [{key, label, icon, default, available, note}],   // 全部图层（含无数据的 tradeRoutes），固定顺序
//     get(key) → bool, set(key, bool), toggle(key), all() → {key: bool},
//     serialize() → 'roads,rail,…'（当前打开的可用图层）, apply('roads,rail' | [keys])（只开列出的）,
//     isDefault() → bool, onChange: [(key, value) => void], redraw()
//   }
// 规则：开关关闭 → 该图层在任何视角下都不画；打开 → 按缩放门槛显示，「交通」等专题视角会放宽门槛并换成图例配色。
const LAYER_DEFS = [
  { key: 'roads', label: '道路（高速公路）', icon: '🛣️', default: true },
  { key: 'rail', label: '铁路 / 高铁', icon: '🚆', default: true },
  { key: 'portsAirports', label: '港口与机场', icon: '⚓', default: true },
  { key: 'wonders', label: '奇观', icon: '🏯', default: true },
  { key: 'tradeRoutes', label: '贸易路线', icon: '🐫', default: false, available: false, note: '暂无城市之间的货运 / 客流起讫（OD）数据，所以不画贸易路线，也不编造流向。' },
  { key: 'resources', label: '资源', icon: '💎', default: true },
];
const LAYER_ON = Object.fromEntries(LAYER_DEFS.map((d) => [d.key, d.default && d.available !== false]));
const lay = (k) => !!LAYER_ON[k];
function makeMapLayers() {
  const items = LAYER_DEFS.map((d) => ({ available: true, note: '', ...d }));
  const avail = (k) => items.some((d) => d.key === k && d.available);
  // 数组本身 = 可用图层条目（toolbar 按数组渲染开关），同时挂上对象式接口（urlstate 用）
  const arr = [];
  for (const d of items) {
    if (!d.available) continue;
    arr.push({ id: d.key, key: d.key, label: d.label, icon: d.icon, desc: d.desc || '', get: () => lay(d.key), set: (v) => api.set(d.key, v), toggle: () => api.toggle(d.key), get on() { return lay(d.key); } });
  }
  const api = Object.assign(arr, {
    items,
    get: (k) => lay(k),
    set(k, v) { if (!(k in LAYER_ON) || !avail(k)) return; v = !!v; if (LAYER_ON[k] === v) return; LAYER_ON[k] = v; api.redraw(); for (const f of api.onChange) { try { f(k, v); } catch (e) { console.warn(e); } } },
    toggle(k) { api.set(k, !lay(k)); },
    all: () => ({ ...LAYER_ON }),
    serialize: () => items.filter((d) => d.available && LAYER_ON[d.key]).map((d) => d.key).join(','),
    apply(list) { const s = new Set(Array.isArray(list) ? list : String(list || '').split(',').filter(Boolean)); for (const d of items) if (d.available) api.set(d.key, s.has(d.key)); },
    isDefault: () => items.every((d) => !d.available || LAYER_ON[d.key] === d.default),
    onChange: [],
    redraw() { MAP?.redraw(); },
  });
  return api;
}

// ---------- 预投影 ----------
function projPoints(list, fn) {
  const out = [];
  for (const p of list || []) { if (p.lon == null || p.lat == null) continue; const [x, y] = project(p.lon, p.lat); const o = fn ? fn(p) : {}; if (o === null) continue; out.push(Object.assign(o, { x, y, p })); }
  return out;
}
function projLines(lines) {
  return (lines || []).map((l) => {
    const c = l.coords || []; const xy = new Float64Array(c.length * 2);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    c.forEach(([lon, lat], j) => { const [x, y] = project(lon, lat); xy[2 * j] = x; xy[2 * j + 1] = y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; });
    return { ...l, coords: undefined, xy, bb: [x0, y0, x1, y1] };
  });
}
const cacheBy = (fn) => { const m = new Map(); return (k) => { if (!m.has(k)) m.set(k, fn(k)); return m.get(k); }; };

// ---------- 绘制工具 ----------
function inView(v, x, y) { return x >= v[0] && x <= v[2] && y >= v[1] && y <= v[3]; }
function bbInView(v, b) { return !(b[2] < v[0] || b[0] > v[2] || b[3] < v[1] || b[1] > v[3]); }
// 把多条线加到当前路径（屏幕距离 < minPx 的点跳过）
function addLines(ctx, map, arr, v, minPx = 1.2) {
  const k = map.k, ox = map.ox, oy = map.oy;
  for (const L of arr) {
    if (!bbInView(v, L.bb)) continue;
    const xy = L.xy, n = xy.length; if (n < 4) continue;
    let px = (xy[0] - ox) * k, py = (xy[1] - oy) * k; ctx.moveTo(px, py);
    for (let j = 2; j < n; j += 2) {
      const x = (xy[j] - ox) * k, y = (xy[j + 1] - oy) * k;
      if (j < n - 2 && Math.abs(x - px) + Math.abs(y - py) < minPx) continue;
      ctx.lineTo(x, y); px = x; py = y;
    }
  }
}
function stroke(ctx, color, w, dash) { ctx.strokeStyle = color; ctx.lineWidth = w; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.setLineDash(dash || []); ctx.stroke(); ctx.setLineDash([]); }
// emoji 精灵缓存（fillText 很慢，预渲染后 drawImage）
// 所有精灵放在同一张图集画布上（GPU 上只是一张纹理，比几百张小画布快得多）
const ATLAS = { cv: null, g: null, x: 0, y: 0, rowH: 0, size: 2048 };
function tint(hex, f) { // f > 0 变亮，f < 0 变暗；接受 #rgb / #rrggbb
  let h = hex.replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); h = h.slice(0, 6);
  const n = parseInt(h, 16); if (!isFinite(n)) return hex;
  const t = f > 0 ? 255 : 0, a = Math.abs(f); const ch = (v) => Math.round(v + (t - v) * a);
  return `rgb(${ch(n >> 16)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
}
const sprite = cacheBy((key) => {
  const [txt, px, dpr, ring, face] = key.split('\u0001'); const s = +px, d = +dpr;
  const S = Math.ceil(s * 1.3 * d);
  if (!ATLAS.cv) { ATLAS.cv = document.createElement('canvas'); ATLAS.cv.width = ATLAS.cv.height = ATLAS.size; ATLAS.g = ATLAS.cv.getContext('2d'); }
  if (ATLAS.x + S > ATLAS.size) { ATLAS.x = 0; ATLAS.y += ATLAS.rowH + 1; ATLAS.rowH = 0; }
  if (ATLAS.y + S > ATLAS.size) return null; // 图集满了（不应发生）
  const ax = ATLAS.x, ay = ATLAS.y; ATLAS.x += S + 1; ATLAS.rowH = Math.max(ATLAS.rowH, S);
  const g = ATLAS.g; g.save(); g.beginPath(); g.rect(ax, ay, S, S); g.clip(); g.translate(ax, ay); g.scale(d, d);
  const m = (S / d) / 2;
  if (ring) { // 圆形徽章：投影 + 渐变面 + 彩色环 + 上缘高光
    const r = s * 0.56;
    g.beginPath(); g.arc(m + s * 0.05, m + s * 0.08, r, 0, TAU); g.fillStyle = 'rgba(0,0,0,.35)'; g.fill();
    g.beginPath(); g.arc(m, m, r, 0, TAU);
    const base = face || '#16212d';
    const gr = g.createRadialGradient(m - r * 0.35, m - r * 0.45, r * 0.1, m, m, r); gr.addColorStop(0, tint(base, 0.22)); gr.addColorStop(1, tint(base, -0.3));
    g.fillStyle = gr; g.fill(); g.lineWidth = Math.max(1.2, s * 0.09); g.strokeStyle = ring; g.stroke();
    g.beginPath(); g.arc(m, m, r - g.lineWidth * 0.9, Math.PI * 1.1, Math.PI * 1.9); g.lineWidth = 0.8; g.strokeStyle = 'rgba(255,255,255,.35)'; g.stroke();
  }
  g.font = `${Math.round(s * (ring ? 0.66 : 0.95))}px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, m, m + s * 0.04); g.restore();
  return { ax, ay, S, size: S / d };
});
// 精灵只按少数几档尺寸渲染（彩色 emoji 栅格化很慢），绘制时再缩放到目标大小
const SIZES = [12, 16, 22, 30];
function drawEmoji(ctx, txt, x, y, px, ring = '', face = '') {
  const base = SIZES.find((s) => s >= px) || SIZES[SIZES.length - 1];
  const sp = sprite([txt, base, MAP.dpr, ring, face].join('\u0001'));
  if (!sp) return;
  const sz = sp.size * (px / base);
  ctx.drawImage(ATLAS.cv, sp.ax, sp.ay, sp.S, sp.S, x - sz / 2, y - sz / 2, sz, sz);
}
function star(ctx, x, y, r, n = 5) {
  for (let i = 0; i < n * 2; i++) { const a = -Math.PI / 2 + (i * Math.PI) / n, rr = i % 2 ? r * 0.45 : r; const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); }
  ctx.closePath();
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------- 标签（统一做碰撞避让，按优先级） ----------
let LABELS = [];
let OBST = []; // 标记（城市星/点）占位框：标签不压在别的城市标记上
function pushLabel(text, x, y, prio, { size = 12, color = '#f3ead2', dy = 0, weight = 600, serif = true, mr = 0, plate = false } = {}) { LABELS.push({ text, x, y: y + dy, ax: x, ay: y, mr, prio, size, color, weight, serif, plate }); }
function pushObstacle(x, y, r) { OBST.push([x - r, y - r, x + r, y + r]); }
function drawLabels(ctx, map) {
  LABELS.sort((a, b) => a.prio - b.prio);
  const boxes = []; const cell = 64; const grid = new Map();
  const hit = (b) => {
    const gx0 = Math.floor(b[0] / cell), gx1 = Math.floor(b[2] / cell), gy0 = Math.floor(b[1] / cell), gy1 = Math.floor(b[3] / cell);
    for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) for (const o of grid.get(gx + ',' + gy) || []) if (!(b[2] < o[0] || b[0] > o[2] || b[3] < o[1] || b[1] > o[3])) return true;
    return false;
  };
  const add = (b) => { const gx0 = Math.floor(b[0] / cell), gx1 = Math.floor(b[2] / cell), gy0 = Math.floor(b[1] / cell), gy1 = Math.floor(b[3] / cell); for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) { const k = gx + ',' + gy; let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(b); } };
  for (const o of OBST) add(o);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  let n = 0;
  for (const L of LABELS) {
    ctx.font = `${L.weight} ${L.size}px ${L.serif ? '"Noto Serif SC","Songti SC","SimSun",serif' : '"Noto Sans SC","Microsoft YaHei",sans-serif'}`;
    const w = ctx.measureText(L.text).width + (L.plate ? 10 : 0), h = L.size + (L.plate ? 6 : 0);
    // 候选位置：默认（上方）；带标记半径的城市标签再试 右 / 左 / 下
    const cands = [[L.x, L.y]];
    if (L.mr) { const gap = L.mr + 3; cands.push([L.ax + gap + w / 2, L.ay], [L.ax - gap - w / 2, L.ay], [L.ax, L.ay + gap + h / 2]); }
    let placed = null;
    for (const [x, y] of cands) {
      const b = [x - w / 2 - 2, y - h / 2 - 1, x + w / 2 + 2, y + h / 2 + 1];
      if (b[2] < 0 || b[0] > map.W || b[3] < 0 || b[1] > map.H) continue;
      if (hit(b)) continue;
      placed = [x, y, b]; break;
    }
    if (!placed) continue;
    const [x, y, b] = placed;
    add(b); boxes.push(b);
    if (L.plate) { // 名牌：深色底 + 金边
      const px0 = x - w / 2, py0 = y - h / 2;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(px0, py0, w, h, 3) : ctx.rect(px0, py0, w, h);
      ctx.fillStyle = 'rgba(14,20,27,0.88)'; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(201,164,92,0.8)'; ctx.stroke();
      ctx.fillStyle = L.color; ctx.fillText(L.text, x, y + 0.5);
      if (++n > 400) break;
      continue;
    }
    ctx.strokeStyle = 'rgba(8,14,22,0.92)'; ctx.lineWidth = 3.2; ctx.strokeText(L.text, x, y);
    ctx.fillStyle = L.color; ctx.fillText(L.text, x, y);
    if (++n > 400) break;
  }
  LABELS = []; OBST = [];
}

// ---------- 安装 ----------
export async function install(app) {
  APP = app; STORE = app.store; MAP = app.map;
  app.mapLayers = makeMapLayers();
  if (!document.getElementById('css-lenses')) { const l = document.createElement('link'); l.id = 'css-lenses'; l.rel = 'stylesheet'; l.href = 'css/lenses.css'; document.head.appendChild(l); }
  await Promise.all(['civ', 'terrain'].map((id) => STORE.layer(id)));
  const g = STORE.grid, civ = STORE.layers.civ;

  // 城市
  // 省会标记来自 cities 图层（1 MB）：先按直辖市/北京画，后台载入后再补上省会并重排
  let capOf = new Map();
  const cityObj = (c) => {
    if (c.lon == null) return null;
    const cp = capOf.get(String(c.adcode)) || {};
    const capital = c.adcode === 110000 ? 2 : cp.isCapital || c.kind === 'municipality' ? 1 : 0;
    const tier = c.tier || 7, pop = c.pop?.value || 0;
    const prio = capital === 2 ? 0 : capital ? 1 : tier <= 2 ? 2 : tier === 3 ? 3 : tier === 4 ? 4 : 5;
    let name = c.name.replace(/特别行政区$/, ''); if (name.length > 2) name = name.replace(/(市|地区|盟)$/, '');
    if (name.length > 5) name = name.replace(/(蒙古族|藏族|回族|彝族|苗族|侗族|土家族|布依族|哈尼族|傣族|景颇族|傈僳族|白族|壮族|朝鲜族|哈萨克|柯尔克孜|羌族)+.*自治州$/, '');
    return { name, capital, tier, pop, prio };
  };
  const CITIES = projPoints(civ.cities, cityObj).sort((a, b) => a.prio - b.prio || b.pop - a.pop);
  if (STORE.has('cities')) new Promise((r) => setTimeout(r, 1500)).then(() => (APP.banners ? null : STORE.layer('cities'))).then((L) => {
    if (!L) return; // 旗标模块在：不需要旧的省会星标
    capOf = new Map((L?.points || []).map((p) => [String(p.props.adcode), p.props]));
    for (const o of CITIES) Object.assign(o, cityObj(o.p));
    CITIES.sort((a, b) => a.prio - b.prio || b.pop - a.pop); MAP.redraw();
  }).catch((e) => console.warn('cities layer', e));
  // 奇观
  // 奇观徽章：[图标, 环色, 底色]；自然（绿）· 高校与科学（蓝）· 人文地标（金）· 宗教（淡紫）· 工程（钢灰）
  const WKIND = {
    heritage: ['🏯', '#ecc46a', '#6a4a1c'], natural: ['🏞️', '#8fd07a', '#3f6a34'], park: ['🌲', '#8fd07a', '#3f6a34'],
    university: ['🎓', '#8fb8ec', '#2c4a78'], science: ['🔭', '#8fb8ec', '#2c4a78'], religious: ['🛕', '#d6c3f0', '#4a3a6a'], engineering: ['🌉', '#c9d3dc', '#3b4652'],
  };
  const WONDERS = projPoints(civ.wonders, (w) => { const [emoji, ring, base] = WKIND[w.kind] || ['✦', '#ecc46a', '#6a4a1c']; return { emoji, ring, base }; });
  // 资源（格中心）
  const RES = []; const R = civ.hex.resource, RI = civ.resources || {};
  for (let i = 0; i < g.count; i++) if (R[i]) RES.push({ i, r: R[i], cls: RI[R[i]]?.class });
  // 总览（原作 overview）：每省只挑 2 处代表性的战略 / 奢侈资源——该省格数最多的类型优先，
  // 全国已被选过多次的类型降权；代表格取该省该类型各格中离其重心最近的一格。加成资源（石料、作物、牲畜）不进总览。
  const OVERVIEW = new Set();
  {
    const byProv = new Map();
    for (const o of RES) { if (o.cls !== 'strategic' && o.cls !== 'luxury') continue; const ci = g.county[o.i]; if (ci < 0) continue; const p = STORE.counties[ci].prov; let m = byProv.get(p); if (!m) byProv.set(p, (m = new Map())); let a = m.get(o.r); if (!a) m.set(o.r, (a = [])); a.push(o.i); }
    const picked = new Map(); const MX = MAP.cx, MY = MAP.cy;
    for (const [, m] of [...byProv].sort((a, b) => b[1].size - a[1].size)) {
      const types = [...m].map(([r, a]) => ({ r, a, sc: a.length / (1 + 1.5 * (picked.get(r) || 0)) })).sort((x, y) => y.sc - x.sc).slice(0, 2);
      for (const t of types) {
        let mx = 0, my = 0; for (const i of t.a) { mx += MX[i]; my += MY[i]; } mx /= t.a.length; my /= t.a.length;
        let best = t.a[0], bd = Infinity; for (const i of t.a) { const d = (MX[i] - mx) ** 2 + (MY[i] - my) ** 2; if (d < bd) { bd = d; best = i; } }
        OVERVIEW.add(best); picked.set(t.r, (picked.get(t.r) || 0) + 1);
      }
    }
  }

  // 各视角的点要素：按需（图层载入后）投影，缓存
  const lazy = cacheBy((key) => {
    const L = STORE.layers;
    switch (key) {
      case 'rivers': return projLines(L.terrain?.lines);
      case 'transportLines': { const ls = projLines(L.transport?.lines); return { hsr: ls.filter((l) => l.kind === 'hsr'), rail: ls.filter((l) => l.kind === 'rail'), exp: ls.filter((l) => l.kind === 'expressway') }; }
      case 'airports': return projPoints(L.transport?.points?.filter((p) => p.kind === 'airport'), (p) => ({ v: p.props.pax2025 || 0 })).sort((a, b) => b.v - a.v);
      case 'ports': return projPoints(L.transport?.points?.filter((p) => p.kind === 'port'), (p) => ({ v: p.props.cargo10kt2025 || 0 })).sort((a, b) => b.v - a.v);
      case 'hsrStations': return projPoints(L.transport?.points?.filter((p) => p.kind === 'hsr_station'));
      case 'power': return projPoints(L.energy?.points?.filter((p) => p.kind === 'power_plant'), (p) => ({ v: p.props.capacityMW || 0, c: FUEL[p.props.fuel]?.[1] || '#999' })).sort((a, b) => a.v - b.v);
      case 'mines': return projPoints(L.mining?.points?.filter((p) => p.kind === 'mine'), (p) => {
        const gs = p.props.groups || []; const grp = MINE_GROUPS.find(([ks]) => ks.some((k) => gs.includes(k))) || MINE_GROUPS[MINE_GROUPS.length - 1];
        return { c: grp[2], major: p.props.tier === 'major' };
      });
      case 'univ': return projPoints(L.science?.points?.filter((p) => p.kind === 'university' || p.kind === 'big_science' || p.kind === 'national_lab'), (p) => ({ top: p.kind !== 'university' || !!p.props.dfc, k985: !!p.props.is985 })).sort((a, b) => a.top - b.top);
      case 'heritage': return projPoints(L.culture?.points?.filter((p) => ['whs', 'a5', 'museum1', 'historic_city', 'wenbao'].includes(p.kind)));
      case 'faith': return projPoints(L.religion?.points);
      case 'faithAll': { const R = L.religion_sites; if (!R?.pointRows) return null; const ci = Object.fromEntries(R.pointColumns.map((c, j) => [c, j])); return R.pointRows.map((r) => { const [x, y] = project(r[ci.lon], r[ci.lat]); return { x, y, t: r[ci.traditionIndex] }; }); }
      case 'quake': return projPoints(L.hazards?.points?.filter((p) => p.kind === 'earthquake' || p.kind === 'volcano'));
      case 'typhoon': return projPoints(L.hazards?.points?.filter((p) => p.kind === 'typhoon_landfall'));
    }
    return [];
  });

  const ovs = [];
  // (0) 每次重建缓存时重置标签队列
  ovs.push({ under: true, draw: () => { LABELS = []; OBST = []; } });

  // (1) 地形纹理：山、丘、林、沼
  const T = civ.hex.terrain, RL = civ.hex.relief, F = civ.hex.feature, E = STORE.layers.terrain.hex.elevMean;
  ovs.push({ under: true, draw(ctx, map) {
    if (!on('terrainTex')) return;
    const ph = map.pxPerHex(); if (ph < 6) return;
    const vis = map._vis, k = map.k, ox = map.ox, oy = map.oy, rr = map.s * k;
    // 分批（每 48 个形状一条 Path2D）：大路径光栅化很慢
    const B = (apply) => { let p = new Path2D(), n = 0; const o = { get p() { if (++n > 48) { apply(p); p = new Path2D(); n = 1; } return p; }, done() { if (n) apply(p); } }; return o; };
    const lw = (w) => clamp(ph / w, 0.6, 2);
    const fillB = (c) => B((p) => { ctx.fillStyle = c; ctx.fill(p); }), strokeB = (c, w) => B((p) => { ctx.strokeStyle = c; ctx.lineWidth = w; ctx.lineCap = 'round'; ctx.stroke(p); });
    const mDarkB = fillB('rgba(52,42,32,0.85)'), mLightB = fillB('rgba(190,176,156,0.55)'), mSnowB = fillB('rgba(245,248,250,0.95)'), hillsB = strokeB('rgba(48,36,20,0.55)', lw(14));
    const treesB = fillB('rgba(22,52,22,0.8)'), jungleB = fillB('rgba(10,40,16,0.85)'), marshB = strokeB('rgba(160,215,235,0.75)', lw(16)), floodB = strokeB('rgba(70,90,30,0.6)', lw(18)), oasisB = fillB('rgba(40,110,60,0.9)');
    const big = ph >= 16;
    for (let i = 0; i < g.count; i++) {
      if (!vis[i]) continue;
      const t = T[i]; if (!t || t === 'ocean' || t === 'foreign' || t === 'lake' || t === 'coast') continue;
      const sx = (map.cx[i] - ox) * k, sy = (map.cy[i] - oy) * k;
      const h = ((i * 2654435761) >>> 0) / 4294967296; // 确定性抖动
      const r = RL[i], f = F[i];
      if (r === 'mountains') {
        const n = big ? 2 : 1;
        for (let m = 0; m < n; m++) {
          const w = rr * (n === 1 ? 0.62 : 0.5), hgt = w * 1.05, cx = sx + (n === 1 ? 0 : (m ? 0.3 : -0.3) * rr), cy = sy + (n === 1 ? 0.15 : m ? 0.25 : 0.05) * rr;
          const mDark = mDarkB.p; mDark.moveTo(cx - w, cy + hgt * 0.5); mDark.lineTo(cx, cy - hgt * 0.5); mDark.lineTo(cx + w, cy + hgt * 0.5); mDark.closePath();
          const mLight = mLightB.p; mLight.moveTo(cx, cy - hgt * 0.5); mLight.lineTo(cx + w, cy + hgt * 0.5); mLight.lineTo(cx + w * 0.25, cy + hgt * 0.5); mLight.closePath();
          if ((E[i] ?? 0) >= 4200 || t === 'snow') { const mSnow = mSnowB.p; mSnow.moveTo(cx - w * 0.32, cy - hgt * 0.18); mSnow.lineTo(cx, cy - hgt * 0.5); mSnow.lineTo(cx + w * 0.32, cy - hgt * 0.18); mSnow.closePath(); }
        }
      } else if (r === 'hills') {
        const w = rr * 0.32; const hills = hillsB.p;
        hills.moveTo(sx - w * 1.9, sy + w * 0.5); hills.quadraticCurveTo(sx - w * 0.9, sy - w * 0.9, sx + w * 0.1, sy + w * 0.5);
        hills.moveTo(sx - w * 0.3, sy + w * 0.2 - w * 0.4); hills.quadraticCurveTo(sx + w * 0.8, sy - w * 1.3, sx + w * 1.9, sy - w * 0.2);
      }
      if (f === 'forest' || f === 'jungle') {
        const P = (f === 'forest' ? treesB : jungleB).p, n = f === 'forest' ? 3 : 5, tr = rr * (f === 'forest' ? 0.13 : 0.12);
        for (let m = 0; m < n; m++) { const a = h * TAU + (m * TAU) / n, d = rr * (0.42 + 0.12 * ((h * (m + 3)) % 1)); const x = sx + Math.cos(a) * d, y = sy + Math.sin(a) * d * 0.85; P.moveTo(x + tr, y); P.arc(x, y, tr, 0, TAU); }
      } else if (f === 'marsh') {
        const marsh = marshB.p; for (let m = -1; m <= 1; m++) { const y = sy + m * rr * 0.28, w = rr * (0.35 - Math.abs(m) * 0.08); marsh.moveTo(sx - w, y); marsh.lineTo(sx + w, y); }
      } else if (f === 'floodplain') {
        const flood = floodB.p; for (let m = 0; m < 2; m++) { const y = sy + (m - 0.5) * rr * 0.4; flood.moveTo(sx - rr * 0.45, y); flood.quadraticCurveTo(sx, y - rr * 0.18, sx + rr * 0.45, y); }
      } else if (f === 'oasis') { const oasis = oasisB.p; const tr = rr * 0.16; oasis.moveTo(sx + tr, sy); oasis.arc(sx, sy, tr, 0, TAU); }
    }
    for (const x of [mDarkB, mLightB, mSnowB, hillsB, treesB, jungleB, marshB, floodB, oasisB]) x.done();
  } });

  // (2) 河流与湖泊
  ovs.push({ under: true, draw(ctx, map) {
    if (!on('rivers')) return;
    const ls = lazy('rivers'); if (!ls?.length) return;
    const ph = map.pxPerHex(), v = map.viewWorld(30), z = clamp(ph / 8, 0.5, 3);
    const lakes = ls.filter((l) => l.kind === 'lake');
    ctx.beginPath(); addLines(ctx, map, lakes, v, 0.8);
    ctx.fillStyle = '#3b7fb0'; ctx.fill(); stroke(ctx, '#7fb7da', 0.8);
    // 按等级分组画线：rank 越小越重要
    const buckets = new Map();
    for (const l of ls) {
      if (l.kind === 'lake') continue;
      let w;
      if (l.kind === 'river') { const rk = l.rank ?? 9; if (ph < 4 && rk > 6) continue; w = (0.5 + (10 - rk) * 0.28) * z; }
      else { const d = l.disCms || 30; if (ph < 4 && d < 1500) continue; if (ph < 7 && d < 300) continue; w = (0.35 + Math.log10(d) * 0.35) * z; }
      const key = Math.round(clamp(w, 0.5, 6) * 4) / 4;
      let a = buckets.get(key); if (!a) buckets.set(key, (a = [])); a.push(l);
    }
    for (const [w, arr] of buckets) { ctx.beginPath(); addLines(ctx, map, arr, v); stroke(ctx, '#4a9bd1', w); }
  } });

  // (3) 交通线
  // 交通图层在非交通视角下也要用（道路 / 铁路开关默认打开）：后台载入
  const needTransport = () => !STORE.layers.transport && (lay('roads') || lay('rail') || lay('portsAirports')) && (on('transport') || MAP.s * MAP.k >= 4);
  const loadTransport = () => { if (STORE.has('transport') && !STORE._loadingTr && needTransport()) { STORE._loadingTr = true; STORE.layer('transport').then(() => MAP.redraw()).catch((e) => { console.warn('transport layer', e); }).finally(() => { STORE._loadingTr = false; }); } };
  // 首屏（全国尺度）看不见道路铁路：缩放到 Rpx ≥ 4 或切到交通视角时再载入
  const draw0 = MAP.draw.bind(MAP); MAP.draw = function () { draw0(); if (!STORE.layers.transport && !STORE._loadingTr) loadTransport(); };
  app.mapLayers.onChange.push(loadTransport);
  const hasTr = () => !!STORE.layers.transport;
  const Rpx = (map) => map.s * map.k; // 六边形外接半径（屏幕 px），与原作的 Rpx 同义
  ovs.push({ under: true, draw(ctx, map) {
    if (!hasTr()) return;
    const lens = on('transport'), r = Rpx(map);
    const showRoads = lay('roads') && (lens || r >= 5), showRail = lay('rail') && (lens || r >= 5);
    if (!showRoads && !showRail) return;
    const T = lazy('transportLines'); const ph = map.pxPerHex(), v = map.viewWorld(30);
    if (lens) { // 交通视角：保持图例配色
      const z = clamp(ph / 10, 0.6, 2.5);
      if (showRoads) { ctx.beginPath(); addLines(ctx, map, T.exp, v); stroke(ctx, 'rgba(224,123,57,0.75)', 0.7 * z); }
      if (showRail) {
        ctx.beginPath(); addLines(ctx, map, T.rail, v); stroke(ctx, 'rgba(200,206,214,0.8)', 0.8 * z);
        ctx.beginPath(); addLines(ctx, map, T.hsr, v); stroke(ctx, 'rgba(20,16,8,0.7)', 2.6 * z);
        ctx.beginPath(); addLines(ctx, map, T.hsr, v); stroke(ctx, '#ffd76a', 1.4 * z);
      }
      return;
    }
    // 其它视角：原作风格（土黄色公路 + 深色铁路配枕木），在着色视角下淡到 55 %
    ctx.globalAlpha = on('terrainTex') ? 1 : 0.55;
    const w = clamp(r / 6, 0.7, 2.4);
    if (showRoads) {
      ctx.beginPath(); addLines(ctx, map, T.exp, v, 1.5);
      stroke(ctx, 'rgba(74,56,34,0.55)', w + 1.6); stroke(ctx, '#c9ab78', w);
      if (r >= 10) stroke(ctx, 'rgba(244,230,196,0.6)', w * 0.35);
    }
    if (showRail) {
      ctx.beginPath(); addLines(ctx, map, T.rail, v, 1.5);
      stroke(ctx, '#2a2522', w * 0.8);
      if (r >= 9) stroke(ctx, 'rgba(210,214,222,0.7)', w * 2, [1, 4.5]);
      ctx.beginPath(); addLines(ctx, map, T.hsr, v, 1.5); // 高铁：深色底线 + 浅蓝白虚线
      stroke(ctx, '#2a2522', w * 1.25 + 0.6); stroke(ctx, '#cfe8ff', w * 0.7, r >= 7 ? [5, 3] : []);
    }
    ctx.globalAlpha = 1;
  } });

  // (4) 视角点要素
  ovs.push({ cache: true, draw(ctx, map) {
    const ph = map.pxPerHex(), v = map.viewWorld(20), k = map.k, ox = map.ox, oy = map.oy;
    const S = (p) => [(p.x - ox) * k, (p.y - oy) * k];
    if (on('power')) {
      const min = ph < 6 ? 1000 : ph < 10 ? 300 : ph < 18 ? 50 : 0;
      for (const p of lazy('power')) {
        if (p.v < min || !inView(v, p.x, p.y)) continue;
        const [x, y] = S(p), r = clamp(Math.sqrt(p.v) / 12, 1.4, 11) * clamp(ph / 10, 0.7, 1.8);
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fillStyle = p.c + 'cc'; ctx.fill(); ctx.lineWidth = 0.8; ctx.strokeStyle = '#0b1420'; ctx.stroke();
        if (ph >= 14 && p.v >= (ph >= 30 ? 300 : 2000)) pushLabel(p.p.name.replace(/(股份有限公司|有限公司|有限责任公司)/g, ''), x, y, 8 - Math.log10(p.v), { size: 10.5, color: '#e9e1cc', dy: r + 7, weight: 400, serif: false });
      }
    }
    if (on('mines')) {
      for (const p of lazy('mines')) {
        if (!p.major && ph < 8) continue; if (!inView(v, p.x, p.y)) continue;
        const [x, y] = S(p), r = (p.major ? 4 : 2.2) * clamp(ph / 12, 0.7, 1.6);
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU);
        if (p.major) { ctx.fillStyle = '#0b1420'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = p.c; ctx.stroke(); } else { ctx.fillStyle = p.c; ctx.fill(); }
        if (p.major && ph >= 18) pushLabel(p.p.name, x, y, 7, { size: 10.5, dy: r + 7, weight: 400, serif: false, color: '#e2d29b' });
      }
    }
    if (on('univ')) {
      for (const p of lazy('univ')) {
        if (!p.top && ph < 9) continue; if (!inView(v, p.x, p.y)) continue;
        const [x, y] = S(p);
        if (p.p.kind === 'big_science' || p.p.kind === 'national_lab') { if (ph >= 6) drawEmoji(ctx, p.p.kind === 'big_science' ? '🔭' : '🧪', x, y, clamp(ph * 0.9, 12, 22), '#5fb3d9'); continue; }
        const r = (p.top ? 3.2 : 1.8) * clamp(ph / 12, 0.7, 1.6);
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fillStyle = p.top ? '#f5d27a' : '#8fc3e8'; ctx.fill(); ctx.lineWidth = 0.8; ctx.strokeStyle = '#0b1420'; ctx.stroke();
        if (p.k985 && ph >= 16 || p.top && ph >= 26) pushLabel(p.p.name, x, y, p.k985 ? 6 : 7.5, { size: 10.5, dy: r + 7, weight: 400, serif: false, color: '#cfe6f7' });
      }
    }
    if (on('heritage')) {
      for (const p of lazy('heritage')) {
        const kd = p.p.kind;
        if (kd === 'wenbao' ? ph < 18 : kd !== 'whs' && ph < 8) continue; if (!inView(v, p.x, p.y)) continue;
        const [x, y] = S(p);
        if (kd === 'wenbao') { ctx.fillStyle = '#c0705a'; ctx.fillRect(x - 1.5, y - 1.5, 3, 3); continue; }
        const em = kd === 'whs' ? (p.p.props?.category === 'Natural' ? '🏞️' : '🏯') : kd === 'a5' ? '⭐' : kd === 'museum1' ? '🏛️' : '🏮';
        drawEmoji(ctx, em, x, y, clamp(ph * 0.7, 11, 20));
        if (kd === 'whs' && ph >= 14 || ph >= 30) pushLabel(p.p.name.length > 12 ? p.p.name.slice(0, 11) + '…' : p.p.name, x, y, kd === 'whs' ? 5.5 : 7.5, { size: 10.5, dy: 12, weight: 400, serif: false, color: '#e8d3f5' });
      }
    }
    if (on('faith')) {
      if (ph >= 28) { // 全部宗教场所（3.5 万点），只在放大后
        const all = STORE.layers.religion_sites ? lazy('faithAll') : null;
        if (!all && !STORE._loadingRS) { STORE._loadingRS = true; STORE.layer('religion_sites').then(() => map.redraw()); }
        const TC = ['#f5d27a', '#e0604c', '#ff9f43', '#7ec46a', '#d9a066', '#4fc2b0', '#8fa3ff', '#5fb3d9', '#b07cd8', '#9aa8b8'];
        if (all) {
          const byT = new Map();
          for (const p of all) { if (!inView(v, p.x, p.y)) continue; let a = byT.get(p.t); if (!a) byT.set(p.t, (a = [])); a.push(p); }
          for (const [t, a] of byT) { ctx.fillStyle = TC[t] || '#9aa8b8'; for (let j = 0; j < a.length; j += 256) { ctx.beginPath(); for (let q = j; q < Math.min(a.length, j + 256); q++) { const [x, y] = S(a[q]); ctx.rect(x - 1.3, y - 1.3, 2.6, 2.6); } ctx.fill(); } }
        }
      }
      for (const p of lazy('faith')) {
        const kd = p.p.kind; if (kd === 'notable_site' && ph < 10) continue; if (!inView(v, p.x, p.y)) continue;
        const [x, y] = S(p);
        if (kd === 'notable_site') { ctx.beginPath(); ctx.arc(x, y, 2.2, 0, TAU); ctx.fillStyle = '#9fe0d8'; ctx.fill(); continue; }
        drawEmoji(ctx, kd === 'holy_mountain' ? '⛰️' : kd === 'key_taoist' ? '☯️' : '☸️', x, y, clamp(ph * 0.7, 11, 20));
        if (kd === 'holy_mountain' && ph >= 8 || ph >= 22) pushLabel(p.p.name, x, y, kd === 'holy_mountain' ? 5.5 : 7.5, { size: 10.5, dy: 12, weight: 400, serif: false, color: '#c8f0ea' });
      }
    }
    if (STORE.layers.transport) {
      // 交通视角：不受缩放门槛限制；其它视角：港口机场从 Rpx 5 起、高铁站从 Rpx 14 起（各自受开关控制）
      const lens = on('transport'), r = map.s * k;
      const showPA = lay('portsAirports') && (lens || r >= 5), showSt = lay('rail') && (lens ? ph >= 14 : r >= 14);
      if (showSt) for (const p of lazy('hsrStations')) { if (!inView(v, p.x, p.y)) continue; const [x, y] = S(p); ctx.beginPath(); ctx.arc(x, y, 2.4, 0, TAU); ctx.fillStyle = '#fff3c4'; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = '#7a5a10'; ctx.stroke(); }
      if (showPA) {
        const zs = lens ? 1 : clamp(r / 14, 0.7, 1);
        for (const p of lazy('ports')) {
          if (!lens && r < 9 && p.v < 10000) continue; if (!inView(v, p.x, p.y)) continue;
          const [x, y] = S(p); const s = clamp(8 + Math.sqrt(p.v) / 14, 9, 24) * zs; drawEmoji(ctx, '⚓', x, y, s, '#7fc8e8', '#1d4a66');
          if (ph >= 10 && p.v > 10000 || ph >= 20) pushLabel(p.p.name, x, y, 6, { size: 10.5, dy: s * 0.7 + 6, weight: 400, serif: false, color: '#cfe6f7' });
        }
        for (const p of lazy('airports')) {
          if (!p.v || (ph < 8 && p.v < 1e7)) continue; if (!inView(v, p.x, p.y)) continue;
          const [x, y] = S(p); const s = clamp(7 + Math.sqrt(p.v / 1e6) * 2.6, 9, 26) * zs; drawEmoji(ctx, '✈️', x, y, s, '#dfe6ee', '#3a4a5c');
        }
      }
    }
    if (on('quake')) {
      for (const p of lazy('quake')) {
        if (!inView(v, p.x, p.y)) continue; const [x, y] = S(p);
        if (p.p.kind === 'volcano') { ctx.beginPath(); ctx.moveTo(x, y - 6); ctx.lineTo(x + 5, y + 4); ctx.lineTo(x - 5, y + 4); ctx.closePath(); ctx.fillStyle = '#ff7043'; ctx.fill(); ctx.strokeStyle = '#1a0a08'; ctx.lineWidth = 1; ctx.stroke(); continue; }
        const m = p.p.props?.mag || 7, r = clamp((m - 6.5) * 5, 3, 14) * clamp(ph / 8, 0.7, 1.6);
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fillStyle = 'rgba(224,64,48,0.35)'; ctx.fill(); ctx.lineWidth = 1.4; ctx.strokeStyle = '#ff8a65'; ctx.stroke();
        if (ph >= 7 && m >= 7.5 || ph >= 14) pushLabel(`${p.p.props?.year || ''} M${m}`, x, y, 6, { size: 10.5, dy: r + 7, weight: 400, serif: false, color: '#ffccbc' });
      }
    }
    if (on('typhoon')) {
      for (const p of lazy('typhoon')) {
        if (!inView(v, p.x, p.y)) continue; const [x, y] = S(p); const w = p.p.props?.windMs || 20;
        ctx.beginPath(); ctx.arc(x, y, clamp((w - 15) / 4, 2, 9), 0, TAU); ctx.fillStyle = w >= 51 ? '#e0592c' : w >= 33 ? '#f5a443' : '#f2e27a'; ctx.fill(); ctx.lineWidth = 0.8; ctx.strokeStyle = '#0b1420'; ctx.stroke();
        if (ph >= 18) pushLabel(p.p.name, x, y, 7, { size: 10, dy: 10, weight: 400, serif: false });
      }
    }
  } });

  // (5) 资源图标
  ovs.push({ cache: true, draw(ctx, map) {
    if (!lay('resources')) return;
    const full = on('resIcons'), ph = map.pxPerHex();
    // 资源视角：全部显示。其它视角（同原作）：Rpx 6–22 只显示每省 2 处代表性战略 / 奢侈资源；
    // Rpx 22–44 显示全部战略 / 奢侈资源；Rpx ≥ 44 才加上加成资源（石料、作物、牲畜）
    const Rnow = map.s * map.k;
    if (!full && Rnow < 6) return;
    const vis = map._vis, k = map.k, ox = map.ox, oy = map.oy;
    if (full && ph < 9) {
      for (const cls of ['bonus', 'luxury', 'strategic']) {
        ctx.beginPath(); const r = ph < 5 ? 1.3 : 2;
        for (const o of RES) { if (o.cls !== cls || !vis[o.i]) continue; const x = (map.cx[o.i] - ox) * k, y = (map.cy[o.i] - oy) * k; ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); }
        ctx.fillStyle = RES_CLASS[cls][1]; ctx.fill();
      }
      return;
    }
    const s = full ? clamp(ph * 0.5, 12, 30) : clamp(ph * 0.3, 12, 20), off = full ? 0 : ph * 0.24;
    // 非资源视角：原作缩小时只显示少量代表性资源（避免满屏徽章）；Rpx < 22 时每约 3×3 格一枚，之后才逐格显示
    const R2 = map.s * map.k;
    const occ = full ? null : new Set(), cell = full ? s * 1.05 : R2 < 22 ? s * 1.3 : s * 1.05;
    for (const o of RES) {
      if (!vis[o.i]) continue;
      if (!full && (Rnow < 22 ? !OVERVIEW.has(o.i) : Rnow < 44 && o.cls === 'bonus')) continue;
      const x = (map.cx[o.i] - ox) * k + off, y = (map.cy[o.i] - oy) * k + off;
      if (occ) { const key = Math.round(x / cell) + ',' + Math.round(y / cell); if (occ.has(key)) continue; occ.add(key); }
      const col = RES_CLASS[o.cls]?.[1] || '#888';
      // 资源徽章：类别颜色的面 + 浅色环
      drawEmoji(ctx, RES_EMOJI[o.r] || '◆', x, y, s, tint(col, 0.45), tint(col, -0.15));
    }
  } });

  // (6) 奇观
  ovs.push({ cache: true, draw(ctx, map) {
    if (!lay('wonders')) return;
    const ph = map.pxPerHex(), v = map.viewWorld(20), k = map.k, ox = map.ox, oy = map.oy, r = map.s * k;
    if (r < 1.2) return;
    for (const w of WONDERS) {
      if (!inView(v, w.x, w.y)) continue;
      const x = (w.x - ox) * k, y = (w.y - oy) * k;
      if (r < 3.5) { // 全国视图：小圆点（底色 + 彩环）
        ctx.beginPath(); ctx.arc(x, y, r < 2.5 ? 2.4 : 3.2, 0, TAU); ctx.fillStyle = w.base; ctx.fill(); ctx.lineWidth = 1.3; ctx.strokeStyle = w.ring; ctx.stroke(); continue;
      }
      const s = clamp(r * 1.6, 12, 28);
      drawEmoji(ctx, w.emoji, x, y, s, w.ring, w.base);
      // 名牌（深色底、衬线、金边）从 Rpx 15 起
      if (r >= 15) pushLabel(w.p.name.length > 10 ? w.p.name.slice(0, 9) + '…' : w.p.name, x, y, 4 + (w.p.rank || 5) * 0.1, { size: 11, dy: s * 0.62 + 9, weight: 600, color: '#efe4c6', plate: true });
    }
  } });

  // (7) 城市（所有视角）+ 标签。旗标模块（banners）在时由它画城市旗标，这里只排点要素标签
  ovs.push({ cache: true, draw(ctx, map) {
    if (APP.banners) { drawLabels(ctx, map); return; }
    const ph = map.pxPerHex(), v = map.viewWorld(40), k = map.k, ox = map.ox, oy = map.oy;
    const maxPrio = ph < 4.5 ? 2 : ph < 7 ? 3 : ph < 10 ? 4 : 5;
    const zf = clamp(ph / 10, 0.75, 1.7);
    for (const c of CITIES) {
      if (c.prio > maxPrio) continue; if (!inView(v, c.x, c.y)) continue;
      const x = (c.x - ox) * k, y = (c.y - oy) * k;
      const r = clamp(1.8 + 1.25 * Math.sqrt(c.pop / 1e6), 2.2, 8) * zf;
      ctx.beginPath();
      if (c.capital) { star(ctx, x, y, r * (c.capital === 2 ? 1.9 : 1.55)); ctx.fillStyle = c.capital === 2 ? '#ff6a3d' : '#f5d27a'; }
      else { ctx.arc(x, y, r, 0, TAU); ctx.fillStyle = c.prio <= 3 ? '#f3ead2' : '#cfc6b0'; }
      ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = '#140f06'; ctx.stroke();
      const mr = r * (c.capital === 2 ? 1.9 : c.capital ? 1.55 : 1);
      pushObstacle(x, y, mr);
      const size = c.prio <= 1 ? 13.5 : c.prio === 2 ? 12.5 : c.prio === 3 ? 11.5 : 10.5;
      // 城市标签优先级高于奇观标签（奇观 prio 4+，此处把城市压到 0–3.9）
      pushLabel(c.name, x, y, Math.min(c.prio, 3.9), { size: size * clamp(ph / 14, 0.9, 1.15), dy: -(r * (c.capital ? 1.6 : 1) + size * 0.75), color: c.capital ? '#f7dc8f' : '#f3ead2', mr });
    }
    drawLabels(ctx, map);
  } });

  for (const o of ovs) o.mod = 'overlays';
  MAP.staticOverlays.push(...ovs);
  MAP.redraw();
}
