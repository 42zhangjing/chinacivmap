import { noFaith } from './prefs.js';
import { renderRadarSvg } from './radar.js';
// 省视图（对应原作的 state view）：点省内任意非城市格、搜索省名、或调用 app.openProvince(adcode) 打开。
// 地图：省外变暗（复用 map.highlight，画进离屏缓存，平移不重画），省界发光 + 行进虚线（约 4 s 后静止）。
// 右侧面板（手机为 55vh 底部抽屉）：头部（省/自治区/直辖市、省会）、人口/GDP/人均 GDP/收入卡片（年份 + 来源）、
// 全国排名奖章、六项产出与全国份额、民生、地级城市（横幅式，按人口排序，点击进入城市视图）、奇观、资源、
// 顾问洞见、地形构成（地形图层省级字段 + 本省格统计），以及被点击格的「本格」入口。
// 所有数字都来自 civ.json（provinces / cities / wonders / resources / hex.*）和 table.json（province / city 表），不编造。
//
// 本模块给 app 加的接口：
//   app.openProvince(adcode, opts?)  opts: {fly?: bool（默认 true）, hex?: 被点击的格}
//   app.closeProvince()
//   app.provView = { get current() → 省 adcode 或 null, get hex() → 被点击格或 -1 }
//   window 事件 'provview:change'  detail: {adcode|null}（供 urlstate 写 #prov=）
// 用到（若存在）：app.openCity(adcode) / app.mods.cityview.openCity、app.provColor(adcode)、app.tiles.provColor(adcode)、
//   app.openAdvisors(id)、app.searchProviders（数组，若 main 提供则 push 省搜索；否则直接往 #search-results 里插入省结果）。

let app, store, civ, map;
let table = null, tableP = null;
let cur = null;          // 当前省 adcode
let curHex = -1;         // 打开时点击的格
let myHl = null;         // 本模块设置的 map.highlight
let border = null;       // {path: Path2D(世界坐标), ad}
let animT0 = 0, animRaf = 0;
let panel, bodyEl;
let provList = [];       // civ.provinces
let byProv = new Map();
let wonderById = new Map();
let colorCache = new Map();

const NOSTATS = new Set([710000, 810000, 820000]);
const MUNI = new Set([110000, 120000, 310000, 500000]);
const SQ3 = Math.sqrt(3);
const CORNERS = [0, 1, 2, 3, 4, 5].map((k) => { const a = (Math.PI / 180) * (60 * k - 30); return [Math.cos(a), Math.sin(a)]; });
const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
const DIR_EDGE = [[0, 1], [5, 0], [4, 5], [3, 4], [2, 3], [1, 2]];
const PULSE_MS = 2 * Math.PI * 420 * 1.5; // 约 1.5 个周期后静止

const YIELDS = [
  ['food', '食物', '🌾', '#8fc95a'], ['production', '生产力', '⚙️', '#e0894a'], ['gold', '金币', '🪙', '#ecd08e'],
  ['science', '科技', '🔬', '#6ab8e6'], ['culture', '文化', '🎭', '#c48ae0'], ['faith', '信仰', '🛐', '#e8d9a8'],
];
const DISTRICT = {
  government: '🏛️', campus: '🎓', industrial: '🏭', commercial: '💰', harbor: '⚓', theater: '🎭',
  holySite: '🛕', aerodrome: '✈️', dam: '💧', entertainment: '🎡', neighborhood: '🏘️',
};
const WONDER_KIND = { heritage: ['🏯', '世界文化遗产'], natural: ['🏞️', '世界自然遗产'], park: ['🎫', '景区 / 博物馆'], university: ['🎓', '高校'], science: ['🔭', '大科学装置'], religious: ['🛕', '宗教建筑'], engineering: ['🌉', '工程'] };
const RES_CLASS = { strategic: ['战略', '#e0604c'], luxury: ['奢侈', '#b07cd8'], bonus: ['加成', '#7ec46a'] };
const PALETTE = ['#c0504d', '#4f81bd', '#9bbb59', '#8064a2', '#f79646', '#4bacc6', '#d4a017', '#2e8b57', '#c71585', '#6a7fdb', '#a0522d', '#5f9ea0'];
const COVER = [ // terrain.province 字段（ESA WorldCover 2021）
  ['forestFrac', '林地', '#3f7a3a'], ['cropFrac', '耕地', '#d6c25a'], ['grassFrac', '草地', '#93b85a'], ['shrubFrac', '灌丛', '#7f8f4a'],
  ['bareFrac', '裸地 / 荒漠', '#d8c08a'], ['snowFrac', '冰雪', '#e8eef2'], ['builtFrac', '建成区', '#c0504d'], ['waterFrac', '内陆水体', '#3b7fb0'], ['wetlandFrac', '湿地', '#4d7f73'],
];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x, d = 0) => (x == null || !isFinite(x) ? '—' : Number(x).toLocaleString('zh-CN', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const isPhone = () => window.matchMedia('(max-width: 720px)').matches;
function popShort(v) { if (v == null) return '—'; if (v >= 1e8) return num(v / 1e8, 2) + '亿'; if (v >= 1e4) return num(v / 1e4, v >= 1e6 ? 0 : 1) + '万'; return num(v); }
function gdpFmt(v) { if (v == null) return '—'; return v >= 1e4 ? num(v / 1e4, 2) + ' 万亿元' : num(v, 0) + ' 亿元'; }
function yfmt(v) { return v == null ? '—' : v >= 10 ? num(v, 0) : num(v, 1); }
function pctFmt(s) { if (s == null) return '—'; const p = s * 100; return (p >= 10 ? p.toFixed(1) : p >= 1 ? p.toFixed(1) : p >= 0.1 ? p.toFixed(2) : p > 0 ? '<0.1' : '0') + '%'; }
function shortName(n) { return String(n || '').replace(/(壮族|回族|维吾尔)?自治区$|特别行政区$|省$|市$/, ''); }
function kindOf(ad, name) {
  if (MUNI.has(ad)) return '直辖市';
  if (/特别行政区$/.test(name)) return '特别行政区';
  if (/自治区$/.test(name)) return '自治区';
  return '省';
}

// ---------- 数据 ----------
const T = (k) => table?.province?.[k];
const TV = (k, ad) => { const c = T(k); const v = c?.values?.[ad] ?? c?.values?.[String(ad)]; return v == null || v === '' ? null : v; };
function loadTable() {
  if (table) return Promise.resolve(table);
  if (!tableP) tableP = store.loadTable().then((t) => (table = t)).catch((e) => { tableP = null; throw e; });
  return tableP;
}
// 在 31 省（不含港澳台）里排名；dir = -1 表示越大越靠前
function rankOf(getV, ad, dir = -1) {
  const v0 = getV(ad); if (v0 == null || NOSTATS.has(ad)) return null;
  const vals = provList.filter((p) => !NOSTATS.has(p.adcode)).map((p) => getV(p.adcode)).filter((v) => v != null && isFinite(v));
  const k = 1 + vals.filter((v) => (dir < 0 ? v > v0 : v < v0)).length;
  return { k, of: vals.length };
}
function median(getV) {
  const vals = provList.filter((p) => !NOSTATS.has(p.adcode)).map((p) => getV(p.adcode)).filter((v) => v != null && isFinite(v)).sort((a, b) => a - b);
  if (!vals.length) return null;
  const m = vals.length >> 1; return { med: vals.length % 2 ? vals[m] : (vals[m - 1] + vals[m]) / 2, min: vals[0], max: vals[vals.length - 1] };
}
function layerSrc(id) {
  const m = store.meta(id); if (!m) return '';
  return m.sources.map((s) => s.publisher || s.name).filter((v, k, a) => a.indexOf(v) === k).slice(0, 2).join('、');
}
function capitalOf(ad) {
  if (MUNI.has(ad)) return { name: store.provName(ad), kind: '直辖市' };
  const c = table?.city?.['cities.capital']?.values; if (!c) return null;
  for (const [k, v] of Object.entries(c)) {
    if (v !== '省会' && v !== '首府' && v !== '特区') continue;
    const city = store.grid.cities[k];
    if (city && +city.prov === ad) return { ad: +k, name: city.name, kind: v };
  }
  return null;
}

// 省颜色：优先用 tiles / banners 提供的，否则贪心着色（12 色，相邻省不同色）
function provColor(ad) {
  try { const c = app.provColor?.(ad) || app.tiles?.provColor?.(ad); if (c) return c; } catch (e) { /* 忽略 */ }
  if (!colorCache.size) {
    const g = store.grid, adj = new Map();
    const provOf = (i) => (i < 0 || g.county[i] < 0 ? -1 : store.counties[g.county[i]].prov);
    for (let i = 0; i < g.count; i++) {
      const p = provOf(i); if (p < 0) continue;
      for (let d = 0; d < 6; d++) { const j = map.nb[i * 6 + d]; if (j < 0) continue; const q = provOf(j); if (q >= 0 && q !== p) { if (!adj.has(p)) adj.set(p, new Set()); adj.get(p).add(q); } }
    }
    const order = [...store.hexesOfProv.keys()].sort((a, b) => a - b);
    for (const p of order) {
      const used = new Set([...(adj.get(p) || [])].map((q) => colorCache.get(q)).filter(Boolean));
      colorCache.set(p, PALETTE.find((c) => !used.has(c)) || PALETTE[p % PALETTE.length]);
    }
  }
  return colorCache.get(ad) || '#c9a45c';
}

// ---------- 省界路径（世界坐标；首尾相接成环，虚线才连贯） ----------
function buildBorder(ad) {
  const list = store.hexesOfProv.get(ad) || [];
  const inP = new Uint8Array(store.grid.count); for (const i of list) inP[i] = 1;
  const s = map.s, next = new Map(), pt = new Map();
  const key = (x, y) => Math.round(x) + ',' + Math.round(y);
  for (const i of list) {
    const cx = map.cx[i], cy = map.cy[i];
    for (let d = 0; d < 6; d++) {
      const j = map.nb[i * 6 + d]; if (j >= 0 && inP[j]) continue;
      const [a, b] = DIR_EDGE[d];
      const ax = cx + CORNERS[a][0] * s, ay = cy + CORNERS[a][1] * s, bx = cx + CORNERS[b][0] * s, by = cy + CORNERS[b][1] * s;
      const ka = key(ax, ay), kb = key(bx, by);
      pt.set(ka, [ax, ay]); pt.set(kb, [bx, by]);
      if (!next.has(ka)) next.set(ka, []); next.get(ka).push(kb);
    }
  }
  const path = new Path2D(); let segs = 0;
  for (const [start, outs] of next) {
    while (outs.length) {
      let k = start; const p0 = pt.get(k); path.moveTo(p0[0], p0[1]);
      let guard = 0;
      while (guard++ < 1e6) {
        const o = next.get(k); if (!o || !o.length) break;
        const n = o.pop(); const p = pt.get(n); path.lineTo(p[0], p[1]); segs++;
        k = n; if (k === start) { path.closePath(); break; }
      }
    }
  }
  return { path, ad, segs };
}
function bboxOf(list) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const i of list) { const x = map.cx[i], y = map.cy[i]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0 - map.s, y0 - map.s, x1 + map.s, y1 + map.s];
}

// ---------- 地图叠加层：发光省界 ----------
const overlay = {
  _provview: true,
  draw(ctx, m) {
    if (!border || border.ad !== cur) return;
    const t = performance.now() - animT0, live = t < PULSE_MS;
    const p = live ? 0.5 + 0.5 * Math.sin(t / 420) : 0.5;
    const k = m.k;
    ctx.transform(k, 0, 0, k, -m.ox * k, -m.oy * k);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const w = (px) => px / k;
    ctx.strokeStyle = `rgba(255,200,90,${(0.12 + 0.10 * p).toFixed(3)})`; ctx.lineWidth = w(14); ctx.stroke(border.path);
    ctx.strokeStyle = `rgba(255,214,120,${(0.28 + 0.14 * p).toFixed(3)})`; ctx.lineWidth = w(6); ctx.stroke(border.path);
    ctx.strokeStyle = 'rgba(30,20,6,.85)'; ctx.lineWidth = w(3); ctx.stroke(border.path);
    ctx.strokeStyle = '#ffe7a3'; ctx.lineWidth = w(1.5);
    ctx.setLineDash([w(9), w(6)]); ctx.lineDashOffset = -w((Math.min(t, PULSE_MS) / 1000) * 22);
    ctx.stroke(border.path); ctx.setLineDash([]);
  },
};
function animate() {
  cancelAnimationFrame(animRaf);
  animT0 = performance.now();
  const step = () => { map.requestFrame(); if (cur && performance.now() - animT0 < PULSE_MS + 50) animRaf = requestAnimationFrame(step); };
  animRaf = requestAnimationFrame(step);
}

// 省的格：澳门等在 25 km 网格上没有自己的格 → 退到其城市中心格（只用于飞行与高亮）
function provHexes(ad) {
  const l = store.hexesOfProv.get(ad); if (l?.length) return l;
  return (civ.cities || []).filter((c) => c.prov === ad && Number.isInteger(c.hex) && c.hex >= 0).map((c) => c.hex);
}
// ---------- 相机：把省放进可见区域（扣掉面板） ----------
let flyRaf = 0;
function flyToProvince(ad) {
  const list = provHexes(ad); if (!list?.length) return;
  const [x0, y0, x1, y1] = bboxOf(list);
  const W = map.W, H = map.H, phone = isPhone();
  const pr = panel.getBoundingClientRect(), st = map.cv.getBoundingClientRect();
  // 可见区：桌面 = 面板左侧；手机 = 抽屉上方
  let L = 0, R = W, Tp = 0, B = H;
  if (phone) B = Math.max(120, pr.top - st.top); else R = Math.max(200, pr.left - st.left);
  const pad = phone ? 16 : 40;
  const vw = R - L - 2 * pad, vh = B - Tp - 2 * pad;
  let k = Math.min(vw / (x1 - x0), vh / (y1 - y0));
  const kMax = 60 / (map.s * SQ3); // 每格最多 60 px
  k = Math.min(k, kMax); if (!(k > 0) || !isFinite(k)) return;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const target = { k, ox: cx - (L + R) / 2 / k, oy: cy - (Tp + B) / 2 / k };
  const from = { k: map.k, cx: map.ox + (L + R) / 2 / map.k, cy: map.oy + (Tp + B) / 2 / map.k };
  const t0 = performance.now(), D = 750; map._touched = true;
  cancelAnimationFrame(flyRaf);
  const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
  const step = () => {
    const u = Math.min(1, (performance.now() - t0) / D), e = ease(u);
    const kk = Math.exp(Math.log(from.k) + (Math.log(target.k) - Math.log(from.k)) * e);
    const ccx = from.cx + (cx - from.cx) * e, ccy = from.cy + (cy - from.cy) * e;
    map.k = kk; map.ox = ccx - (L + R) / 2 / kk; map.oy = ccy - (Tp + B) / 2 / kk;
    if (u < 1) { map.requestFrame(); flyRaf = requestAnimationFrame(step); } else map.redraw();
  };
  flyRaf = requestAnimationFrame(step);
}

// ---------- 打开 / 关闭 ----------
export async function openProvince(ad, opts = {}) {
  ad = +ad;
  const p = byProv.get(ad); if (!p) return;
  app.announce?.(`已打开省份：${p.name}`);
  const same = cur === ad;
  cur = ad; curHex = opts.hex ?? (same ? curHex : -1);
  setTop();
  panel.classList.remove('hidden', 'pv-min');
  document.body.classList.add('pv-open');
  panel.style.setProperty('--pv-ribbon', provColor(ad));
  render();
  if (!same) {
    bodyEl.scrollTop = 0;
    const own = store.hexesOfProv.get(ad) || [], list = provHexes(ad);
    border = own.length ? buildBorder(ad) : null;
    if (list.length) { myHl = new Set(list); myHl.dimAlpha = 0.4; map.highlight = myHl; } // 原作省外压暗 rgba(6,10,18,.4)
    else { if (map.highlight === myHl) map.highlight = null; myHl = null; } // 不设空集合（否则全图压暗）
    map.redraw();
    animate();
    const fly = opts.fly ?? true;
    if (list.length && (fly || isPhone())) requestAnimationFrame(() => flyToProvince(ad));
    window.dispatchEvent(new CustomEvent('provview:change', { detail: { adcode: ad } }));
  }
  if (!table) loadTable().then(() => { if (cur === ad) render(); }).catch((e) => { console.warn('provview: table', e); if (cur === ad) render(true); });
}
export function closeProvince() {
  if (cur == null) return;
  cur = null; curHex = -1; border = null;
  cancelAnimationFrame(animRaf);
  panel.classList.add('hidden'); document.body.classList.remove('pv-open');
  if (map.highlight === myHl && myHl) { map.highlight = null; map.redraw(); }
  myHl = null; map.requestFrame();
  window.dispatchEvent(new CustomEvent('provview:change', { detail: { adcode: null } }));
}
function setTop() {
  const st = document.getElementById('stage'); if (!st) return;
  panel.style.setProperty('--pv-top', Math.round(st.getBoundingClientRect().top + 12) + 'px');
}

// ---------- 渲染 ----------
function sec(icon, title, inner, extra = '') { return `<section class="pv-sec"><h3 class="pv-h"><span>${icon} ${esc(title)}</span>${extra ? `<small>${extra}</small>` : ''}</h3>${inner}</section>`; }
function medal(r, label) {
  if (!r) return `<div class="pv-medal-w"><div class="pv-medal none">—</div><span>${esc(label)}</span></div>`;
  const cls = r.k <= 3 ? 'gold' : r.k <= 10 ? 'silver' : 'bronze';
  return `<div class="pv-medal-w" title="${esc(label)}：第 ${r.k} / ${r.of}"><div class="pv-medal ${cls}">${r.k}</div><span>${esc(label)}</span></div>`;
}
function popBest(ad) {
  for (const [k, y] of [['population.pop2025', '2025 年末'], ['population.pop2024', '2024 年末']]) { const v = TV(k, ad); if (v != null) return { v, year: y, col: k }; }
  const l = TV('population.popLatest', ad); if (l != null) return { v: l, year: '最新年末', col: 'population.popLatest' };
  const c = TV('census.pop', ad); if (c != null) return { v: c, year: '2020 七普', col: 'census.pop' };
  return null;
}
function colSrc(col) {
  const c = T(col); if (!c) return '';
  const lay = c.layer || col.split('.')[0];
  if (col === 'population.popLatest') return '维基百科省级条目信息框（多引自 2024/2025 年统计公报；逐省年份未随网页数据打包）';
  let d = (c.desc || '').trim();
  if (/^同上/.test(d) && col === 'population.pop2025') d = (T('population.pop2024')?.desc || '').replace(/，万人取整$/, '') + d.replace(/^同上/, '');
  return d ? d : `${store.meta(lay)?.title?.replace(/（.*$/, '') || lay} 图层省级表（本列未单独注明出处，见方法说明）`;
}

function render(tableFailed = false) {
  const ad = cur, p = byProv.get(ad); if (!p) return;
  const ns = NOSTATS.has(ad);
  const kind = kindOf(ad, p.name);
  const cap = table ? capitalOf(ad) : null;
  const hexes = store.hexesOfProv.get(ad) || [];
  const pop = table ? popBest(ad) : null;
  const pop2020 = TV('census.pop', ad), growth = TV('population.growth1020', ad);
  const gdp25 = TV('economy.gdp2025', ad), gdp = gdp25 ?? TV('economy.gdp2024', ad), gdpY = gdp25 != null ? '2025' : '2024';
  const gpc25 = TV('economy.gdpPerCapita2025', ad), gpc = gpc25 ?? TV('economy.gdpPerCapita2024', ad), gpcY = gpc25 != null ? '2025' : '2024';
  const inc25 = TV('livelihood.income2025', ad), inc = inc25 ?? TV('livelihood.income2024', ad), incY = inc25 != null ? '2025' : '2024';
  const loading = !table && !tableFailed;

  const head = `<header class="pv-head">
    <div class="pv-kicker">省视图 · ${esc(kind)}</div>
    <div class="pv-crest" aria-hidden="true"><span>${esc(shortName(p.name).slice(0, 2))}</span></div>
    <div class="pv-tt"><h2>${esc(p.name)}</h2>
      <div class="pv-subt">代码 ${ad}${cap ? ` · ${cap.kind === '直辖市' ? '直辖市' : `${esc(cap.kind)} <a href="#" class="pv-link" data-pv-city="${cap.ad}">★ ${esc(cap.name)}</a>`}` : loading ? ' · 省会载入中…' : ''}</div>
      ${pop ? `<div class="pv-popline" title="${esc(colSrc(pop.col))}"><b>${popShort(pop.v)}人</b> <small>${esc(pop.year)}</small>${growth != null ? ` · <span class="${growth >= 0 ? 'up' : 'down'}" title="六普→七普常住人口变化">${growth >= 0 ? '▲' : '▼'}${num(Math.abs(growth), 1)}% <small>2010→2020</small></span>` : ''}</div>` : ''}
    </div></header>`;

  let body = '';
  if (ns) body += `<div class="pv-note warn">⚠ ${esc(p.name)}暂无可比统计数据：人口、GDP、产出、排名在本图中没有可比数据，显示为「—」（不是零）。下面只列不依赖大陆统计的格数据（资源、地形）。</div>`;
  // 宗教内容隐藏时，「最突出」不取信仰，改取其余五项中人均倍数最高的一项
  let summary = p.summary, strongest = p.strongest;
  if (!noFaith('faith') && strongest === 'faith' && p.perCapitaVsNational) {
    const best = YIELDS.filter(([k]) => k !== 'faith' && p.perCapitaVsNational[k] != null).sort((a, b) => p.perCapitaVsNational[b[0]] - p.perCapitaVsNational[a[0]])[0];
    if (best) { strongest = best[0]; summary = `最突出：${best[1]}（人均约为全国的 ${+p.perCapitaVsNational[best[0]].toPrecision(2)} 倍）`; }
  }
  if (summary && !ns) body += `<div class="pv-summary">${esc(summary)}</div>`;

  // 本格
  if (curHex >= 0) {
    const c = store.countyOfHex(curHex);
    const CL = app.mods?.civlenses || {};
    const t = civ.hex.terrain?.[curHex], rel = civ.hex.relief?.[curHex], ft = civ.hex.feature?.[curHex];
    const tn = [CL.TERRAIN?.[t]?.[0] || '', rel && rel !== 'flat' ? CL.RELIEF?.[rel] || '' : '', ft && ft !== 'none' ? CL.FEATURE?.[ft] || '' : ''].filter(Boolean).join(' · ');
    if (c) body += `<div class="pv-hexrow"><span>📍 本格 <b>${esc(c.name)}</b>${store.cityName(c.city) && store.cityName(c.city) !== c.name ? ` · ${esc(store.cityName(c.city))}` : ''}${tn ? ` · ${esc(tn)}` : ''}</span><button class="pv-btn sm" data-pv-hex="${curHex}">本格详情 ›</button></div>`;
  }

  // 统计卡片
  if (!ns) {
    if (loading) body += `<div class="pv-note">正在载入省级统计表…</div>`;
    else if (!table) body += `<div class="pv-note warn">省级统计表载入失败（网络错误）。<button class="pv-btn sm" data-pv-retry>重试</button></div>`;
    else {
      const card = (label, val, year, src, extra = '') => `<div class="pv-card"${src ? ` title="来源：${esc(src)}"` : ''}><div class="pv-card-l">${esc(label)}${src ? ' <i class="pv-src-i">ⓘ</i>' : ''}</div><div class="pv-card-v">${val}</div><div class="pv-card-y">${esc(year)}${extra}</div></div>`;
      body += `<div class="pv-cards">
        ${card('人口', pop ? popShort(pop.v) + '人' : '—', pop ? pop.year : '无数据', pop ? colSrc(pop.col) : '', pop2020 != null && pop?.col !== 'census.pop' ? ` · 七普 ${popShort(pop2020)}` : '')}
        ${card('GDP', gdpFmt(gdp), gdpY, colSrc('economy.gdp' + gdpY))}
        ${card('人均 GDP', gpc != null ? num(gpc) + ' 元' : '—', gpcY, colSrc('economy.gdpPerCapita' + gpcY))}
        ${card('居民人均可支配收入', inc != null ? num(inc) + ' 元' : '—', incY, colSrc('livelihood.income' + incY))}
      </div>`;
      if (false) body += `<div class="pv-growth ${growth >= 0 ? 'up' : 'down'}">${growth >= 0 ? '▲' : '▼'} ${num(Math.abs(growth), 1)}% <span>2010→2020 常住人口（六普→七普）</span></div>`;
      const rPop = rankOf((a) => TV('population.pop2025', a) ?? TV('census.pop', a), ad), rG = rankOf((a) => TV('economy.gdp2025', a) ?? TV('economy.gdp2024', a), ad);
      const rPc = rankOf((a) => TV('economy.gdpPerCapita2025', a) ?? TV('economy.gdpPerCapita2024', a), ad), rI = rankOf((a) => TV('livelihood.income2025', a) ?? TV('livelihood.income2024', a), ad);
      body += `<div class="pv-medals">${medal(rPop, '人口（2025）')}${medal(rG, 'GDP')}${medal(rPc, '人均 GDP')}${medal(rI, '收入')}</div>
        <div class="pv-tiny">在大陆 31 个省级单位中排名（1 = 最大）；金 ≤ 3，银 ≤ 10，铜其余。人口排名用 2025 年末常住人口。</div>`;
    }
  }

  // 六项产出 + 六维雷达画像
  if (!ns) {
    const pm = civ.nation?.pointMeaning || {};
    const tiles = YIELDS.filter(([k]) => noFaith(k)).map(([k, l, ic, col]) => {
      const v = p.yields?.[k], sh = p.share?.[k], pc = p.perCapitaVsNational?.[k];
      const r = rankOf((a) => byProv.get(a)?.yields?.[k], ad);
      return `<div class="pv-y${strongest === k ? ' best' : ''}" style="--yc:${col}" title="${esc(l)}：${esc(pm[k] || '')}"><span class="pv-y-ic">${ic}</span><b>${yfmt(v)}</b><span class="pv-y-l">${l}</span>
        <span class="pv-y-bar"><i style="width:${Math.min(100, (sh || 0) / 0.15 * 100).toFixed(1)}%"></i></span>
        <span class="pv-y-s">全国 ${pctFmt(sh)}</span>${pc != null ? `<span class="pv-chip ${pc >= 1.25 ? 'hi' : pc <= 0.75 ? 'lo' : ''}" title="人均产出 ÷ 全国人均">人均×${pc >= 10 ? Math.round(pc) : (+pc).toPrecision(2)}</span>` : ''}${r ? `<span class="pv-y-r">第 ${r.k} / ${r.of}</span>` : ''}</div>`;
    }).join('');
    const pcv = p.perCapitaVsNational || {};
    const incMed = table ? median((a) => TV('livelihood.income2025', a) ?? TV('livelihood.income2024', a))?.med : null;
    const livRatio = inc != null && incMed ? inc / incMed : (gpc != null ? gpc / 95749 : null);
    const radar = renderRadarSvg([
      { label: '食物', icon: '🌾', ratio: pcv.food ?? null, color: '#8fc95a' },
      { label: '生产力', icon: '⚙️', ratio: pcv.production ?? null, color: '#e0894a' },
      { label: '金币', icon: '🪙', ratio: pcv.gold ?? null, color: '#ecd08e' },
      { label: '科技', icon: '🔬', ratio: pcv.science ?? null, color: '#6ab8e6' },
      { label: '文化', icon: '🎭', ratio: pcv.culture ?? null, color: '#c48ae0' },
      { label: inc != null ? '收入' : '人均GDP', icon: '🏡', ratio: livRatio, color: '#78d4a2' },
    ], { accent: provColor(ad), title: `${shortName(p.name)} · 人均六维画像`, note: '虚线为全国人均基准 ×1.0' });
    body += sec('⬡', '产出 · 全国排名', `${radar}<div class="pv-yields">${tiles}</div><div class="pv-tiny">点数：全国大陆每项合计 100,000 点；份额条满格 = 15%。${esc(pm.gold || '')}。</div>`);
  }

  // 民生
  if (!ns && table) {
    const rows = [
      ['population.urbanRate2020', '城镇化率', (v) => num(v, 1) + '%', '2020', -1],
      ['livelihood.lifeExp2019', '出生预期寿命', (v) => num(v, 1) + ' 岁', '2019', -1],
      ['livelihood.doctorsPer1k2024', '每千人执业（助理）医师', (v) => num(v, 2) + ' 人', '2024', -1],
      ['livelihood.housingAreaPerCap2020', '人均住房建筑面积', (v) => num(v, 1) + ' m²', '2020', -1],
      ['livelihood.urbanRuralRatio2024', '城乡收入比', (v) => num(v, 2) + ' 倍', '2024', 1],
      ['census.collegePer100k', '每 10 万人大学文化程度', (v) => num(v) + ' 人', '2020', -1],
    ].map(([col, label, f, yr, dir]) => {
      // 有 2025 年公报值时优先用 2025（livelihood.*2025），否则保留 2024
      if (/2024$/.test(col) && TV(col.replace(/2024$/, '2025'), ad) != null) { col = col.replace(/2024$/, '2025'); yr = '2025'; }
      const v = TV(col, ad); if (v == null) return '';
      const st = median((a) => TV(col, a)); const r = rankOf((a) => TV(col, a), ad, dir);
      const pos = st && st.max > st.min ? (v - st.min) / (st.max - st.min) : 0.5, mpos = st && st.max > st.min ? (st.med - st.min) / (st.max - st.min) : 0.5;
      const better = dir < 0 ? v >= st.med : v <= st.med;
      return `<div class="pv-stat" title="${esc(T(col)?.label || label)}：${esc(colSrc(col))}"><div class="pv-stat-h"><span>${esc(label)} <small>${yr}</small></span><b>${f(v)}</b></div>
        <div class="pv-meter ${better ? 'good' : 'bad'}"><i style="width:${(pos * 100).toFixed(1)}%"></i><em style="left:${(mpos * 100).toFixed(1)}%" title="31 省中位数 ${f(st.med)}"></em></div>
        <div class="pv-stat-f"><span>中位省 ${f(st.med)}</span>${r ? `<span>第 ${r.k} / ${r.of}${dir > 0 ? '（低者为先）' : ''}</span>` : ''}</div></div>`;
    }).join('');
    if (rows) body += sec('🏠', '民生', rows + '<div class="pv-tiny">刻度条：31 省最小值 → 最大值；竖线为中位省（由同一张表现算）。绿色＝优于中位省。</div>');
  }

  // 地级城市
  const cities = civ.cities.filter((c) => c.prov === ad).sort((a, b) => (b.pop?.value ?? -1) - (a.pop?.value ?? -1));
  if (cities.length) {
    const col = provColor(ad), capAd = cap?.ad ?? (MUNI.has(ad) ? ad : null);
    const rows = cities.map((c) => {
      const d = [...(c.districts || [])].sort((a, b) => b.level - a.level || b.score - a.score)[0];
      const med = d ? DISTRICT[d.type] || '⬡' : '';
      return `<button class="pv-city" data-pv-city="${c.adcode}" title="打开${esc(c.name)}城市视图">
        <span class="pv-cap" style="--pc:${col}">${c.pop?.value != null ? popShort(c.pop.value) : '—'}</span>
        <span class="pv-cn">${c.adcode === capAd ? '<i class="pv-star">★</i>' : ''}${esc(c.name)}${c.specialty ? `<small>${esc(c.specialty.title)}</small>` : ''}</span>
        ${med ? `<span class="pv-med" title="${esc(d.label)}（${d.level} 级）">${med}</span>` : ''}
        <span class="pv-cg">${c.gdp?.value != null ? `${c.gdp.method && !/^reported|official/.test(c.gdp.method) ? `≈${gdpFmt(+c.gdp.value.toPrecision(2))}<i class="pv-est" title="推算值（${esc(c.gdp.method)}），口径见城市视图">估</i>` : gdpFmt(c.gdp.value)}${c.gdp.year ? `<small>${c.gdp.year}</small>` : ''}` : '<small>无 GDP</small>'}</span><span class="pv-go">›</span></button>`;
    }).join('');
    const yrs = [...new Set(cities.map((c) => c.pop?.year).filter(Boolean))].sort();
    body += sec('🏙️', '地级城市', `<div class="pv-cities">${rows}</div><div class="pv-tiny">按常住人口排序；人口年份 ${yrs.length ? esc(yrs[0] + (yrs.length > 1 ? '–' + yrs[yrs.length - 1] : '')) : '—'}，GDP 年份见各行（推算值的口径见城市视图）。徽章＝最高级城区。</div>`, `${cities.length} 个`);
  }

  // 奇观
  const ws = (p.wonders || []).map((id) => wonderById.get(id)).filter(Boolean);
  if (ws.length) {
    body += sec('🏆', '奇观', `<div class="pv-wonders">${ws.slice(0, 8).map((w) => {
      const [ic, kn] = WONDER_KIND[w.kind] || ['★', w.kind];
      const val = typeof w.value === 'number' ? num(w.value, w.value < 1 ? 3 : 0) + (w.unit && w.unit !== 'Share' ? ' ' + w.unit : '') : '';
      return `<button class="pv-w" data-pv-fly="${Number.isInteger(w.hex) ? w.hex : ''}" title="${esc(w.rule || '')}"><span class="pv-w-ic">${ic}</span><span class="pv-w-n">${esc(w.name)}<small>${esc(kn)}${w.rank ? ` · 第 ${w.rank} 名` : ''}${w.metric && val ? ` · ${esc(w.metric)} ${esc(val)}` : ''}</small></span></button>`;
    }).join('')}</div>${ws.length > 8 ? `<div class="pv-tiny">另有 ${ws.length - 8} 座</div>` : ''}<div class="pv-tiny">奇观按公开规则选出（悬停看规则），全国共 ${civ.wonders?.length || 0} 座。</div>`, `${ws.length} 座`);
  }

  // 资源
  const res = p.resources || [];
  if (res.length) {
    const natR = civ.nation?.resources || {}, E = app.mods?.civlenses?.RES_EMOJI || {};
    body += sec('💎', '资源', `<div class="pv-res">${res.map((r) => {
      const meta = civ.resources?.[r.key] || {}, [cl, colr] = RES_CLASS[meta.class] || ['', '#888'];
      const nat = natR[r.key];
      return `<div class="pv-r" title="${esc(meta.rule || '')}"><span class="pv-r-ic">${E[r.key] || '◆'}</span><span class="pv-r-n">${esc(r.label)} <i style="color:${colr}">${cl}</i></span><span class="pv-r-v">${r.hexes} 格${nat ? `<small>全国 ${(r.hexes / nat * 100).toFixed(r.hexes / nat >= 0.1 ? 0 : 1)}%</small>` : ''}</span></div>`;
    }).join('')}</div><div class="pv-tiny">每格只标 1 种资源（战略 &gt; 奢侈 &gt; 加成）；格数反映地理分布，不代表产量。</div>`);
  }

  // 顾问洞见
  const ins = (store.layers.advisors?.insights || []).filter((x) => (x.action?.place?.kind === 'province' && +x.action.place.ad === ad) || (x.title + x.text).includes(p.name));
  if (ins.length) {
    const advs = new Map((store.layers.advisors.advisors || []).map((a) => [a.id, a]));
    body += sec('📜', '顾问洞见', ins.slice(0, 6).map((x) => { const a = advs.get(x.advisor); return `<div class="pv-ins" style="--ac:${a?.color || '#c9a45c'}"><div class="pv-ins-h"><span>${a?.icon || '📜'} ${esc(x.title)}</span>${app.openAdvisors ? `<button class="pv-link" data-pv-adv="${esc(x.advisor)}">${esc(a?.name || '顾问')} ›</button>` : ''}</div><div class="pv-ins-t">${esc(x.text)}</div>${x.resolution ? `<div class="pv-tiny">${esc(x.resolution)}</div>` : ''}</div>`; }).join('') + (ins.length > 6 ? `<div class="pv-tiny">另有 ${ins.length - 6} 条</div>` : ''), `${ins.length} 条`);
  }

  // 地形构成
  if (hexes.length) {
    const rel = civ.hex.relief || [], ter = civ.hex.terrain || [], ft = civ.hex.feature || [];
    let n = 0; const rc = { mountains: 0, hills: 0, flat: 0 }, tc = { desert: 0, snow: 0, tundra: 0 }, fc = { forest: 0, jungle: 0 };
    for (const i of hexes) { if (rel[i] == null) continue; n++; if (rc[rel[i]] != null) rc[rel[i]]++; if (tc[ter[i]] != null) tc[ter[i]]++; if (fc[ft[i]] != null) fc[ft[i]]++; }
    const share = (x) => (n ? x / n : 0);
    const chips = [['⛰️', '山脉', rc.mountains], ['🏔️', '丘陵', rc.hills], ['🟫', '平坦', rc.flat], ['🏜️', '沙漠', tc.desert], ['❄️', '雪地', tc.snow], ['🌲', '森林', fc.forest], ['🌴', '雨林', fc.jungle]]
      .filter(([, , c]) => c > 0).map(([ic, l, c]) => `<span class="pv-tchip"><b>${ic} ${l}</b>${pctFmt(share(c))}</span>`).join('');
    let cover = '';
    if (table) {
      const parts = COVER.map(([k, l, c]) => [l, c, TV('terrain.' + k, ad)]).filter(([, , v]) => v != null && v > 0.0005);
      if (parts.length) {
        const tot = parts.reduce((s, x) => s + x[2], 0) || 1;
        cover = `<div class="pv-sub">土地覆盖（省级，ESA WorldCover 2021）</div><div class="pv-stack">${parts.map(([l, c, v]) => `<i style="width:${(v / tot * 100).toFixed(2)}%;background:${c}" title="${esc(l)} ${pctFmt(v)}"></i>`).join('')}</div>
          <div class="pv-leg">${parts.filter(([, , v]) => v >= 0.005).map(([l, c, v]) => `<span><i style="background:${c}"></i>${esc(l)} ${pctFmt(v)}</span>`).join('')}</div>`;
      }
      const em = TV('terrain.elevMean', ad), ex = TV('terrain.elevMax', ad), sl = TV('terrain.slopeMean', ad), pr = TV('terrain.precip', ad), ta = TV('terrain.tAnn', ad);
      const kv = [em != null && `平均海拔 ${num(em)} m`, ex != null && `最高约 ${num(ex)} m`, sl != null && `平均坡度 ${num(sl, 1)}°`, pr != null && `年降水 ${num(pr)} mm`, ta != null && `年均气温 ${num(ta, 1)} °C`].filter(Boolean);
      if (kv.length) cover += `<div class="pv-kvline">${kv.join(' · ')}</div>`;
    }
    body += sec('🗺️', '地形构成', `<div class="pv-sub">地貌（本省 ${num(n)} 个陆地格的格数占比）</div><div class="pv-tchips">${chips || '<span class="pv-tiny">—</span>'}</div>${cover}
      <div class="pv-tiny">地貌按每格海拔均值与起伏判定（25 km 格，格内取样），是格数占比，不是面积统计。土地覆盖与海拔、气候为地形图层的省级汇总（${esc(layerSrc('terrain'))}）。</div>`);
  }

  body += `<footer class="pv-foot">数据：各领域统计（国家统计局、各省统计公报等）与本图合成的产出、奇观、资源；每个数字的来源见卡片与悬停说明。${app.openHelp ? '<button class="pv-link" data-pv-help>年鉴 ›</button>' : ''}</footer>`;
  bodyEl.innerHTML = head + `<div class="pv-scroll">${body}</div>`;
}

// ---------- 搜索 ----------
function provHits(q) {
  if (!q) return [];
  const rank = (n) => (n === q || shortName(n) === q ? 0 : n.startsWith(q) ? 1 : 2);
  return provList.filter((p) => p.name.includes(q) || shortName(p.name).includes(q)).sort((a, b) => rank(a.name) - rank(b.name)).slice(0, 4)
    .map((p) => ({ kind: 'province', ad: p.adcode, name: p.name, sub: kindOf(p.adcode, p.name) + '（省级）', _rank: rank(p.name) }));
}
function bindSearch() {
  // main 若提供 app.searchProviders，就走它；否则往结果下拉里插入省结果
  if (Array.isArray(app.searchProviders)) { app.searchProviders.push((q) => provHits(String(q || '').trim())); return; }
  const inp = document.getElementById('search'), dd = document.getElementById('search-results'); if (!inp || !dd) return;
  let hits = [];
  // main 自己已列出的省（新版 main 搜索含「省级」结果，经 app.focusPlace → 本模块）不再重复插入
  const mainHas = (name) => [...dd.querySelectorAll('[data-k]')].some((el) => (el.querySelector('.nm')?.textContent || el.firstChild?.textContent || '').trim() === name);
  const inject = () => {
    dd.querySelectorAll('.pv-hit').forEach((x) => x.remove());
    if (Array.isArray(app.searchProviders)) return;
    hits = hits.filter((h) => !mainHas(h.name));
    if (!hits.length) return;
    dd.querySelector('.none')?.remove();
    const html = hits.map((h, k) => `<div class="pv-hit" data-pv-k="${k}">${esc(h.name)}<small>省级 · ${esc(h.sub.replace('（省级）', ''))}</small></div>`).join('');
    dd.insertAdjacentHTML('afterbegin', html); dd.classList.remove('hidden');
  };
  inp.addEventListener('input', () => { hits = provHits(inp.value.trim()); setTimeout(inject, 0); });
  // main 的方向键会重绘下拉：重新插入
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { setTimeout(inject, 0); return; }
    if (e.key !== 'Enter' || !hits.length) return;
    hits = hits.filter((h) => !mainHas(h.name)); if (!hits.length) return;
    const q = inp.value.trim();
    const cityStarts = Object.values(store.grid.cities).some((c) => c.name.startsWith(q)) || store.counties.some((c) => c.name.startsWith(q));
    if (hits[0]._rank <= 1 && (!cityStarts || hits[0]._rank === 0)) { e.preventDefault(); e.stopImmediatePropagation(); pickHit(hits[0]); }
  });
  dd.addEventListener('click', (e) => { const el = e.target.closest('[data-pv-k]'); if (el) { e.stopPropagation(); pickHit(hits[+el.dataset.pvK]); } });
  const pickHit = (h) => { if (!h) return; dd.classList.add('hidden'); inp.value = h.name; inp.blur(); hits = []; openProvince(h.ad, { fly: true }); };
}

// ---------- 手机抽屉拖动 ----------
function bindSheet() {
  const grip = panel.querySelector('.pv-grip');
  let y0 = 0, h0 = 0, drag = false;
  grip.addEventListener('pointerdown', (e) => { if (!isPhone()) return; drag = true; y0 = e.clientY; h0 = panel.getBoundingClientRect().height; grip.setPointerCapture(e.pointerId); panel.classList.add('pv-dragging'); });
  grip.addEventListener('pointermove', (e) => { if (!drag) return; const h = Math.max(60, Math.min(window.innerHeight * 0.9, h0 - (e.clientY - y0))); panel.style.height = h + 'px'; });
  const end = (e) => {
    if (!drag) return; drag = false; panel.classList.remove('pv-dragging');
    const h = panel.getBoundingClientRect().height;
    if (Math.abs(e.clientY - y0) < 4) { panel.style.height = ''; panel.classList.toggle('pv-min'); return; } // 点按：收起 / 展开
    if (h < window.innerHeight * 0.18) closeProvince();
    panel.style.height = h < window.innerHeight * 0.18 ? '' : h + 'px';
  };
  grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
}

// ---------- 安装 ----------
export async function install(a) {
  app = a; store = a.store; map = a.map;
  if (!store.has('civ')) { console.warn('provview: civ 图层不存在'); return; }
  if (!document.getElementById('css-provview')) { const l = document.createElement('link'); l.id = 'css-provview'; l.rel = 'stylesheet'; l.href = 'css/provview.css'; document.head.appendChild(l); }
  civ = await store.layer('civ');
  provList = civ.provinces || [];
  byProv = new Map(provList.map((p) => [p.adcode, p]));
  wonderById = new Map((civ.wonders || []).map((w) => [w.id, w]));
  if (store.has('advisors')) store.layer('advisors').catch(() => {});

  panel = document.createElement('aside'); panel.id = 'pv-panel'; panel.className = 'pv hidden'; panel.setAttribute('aria-label', '省视图');
  panel.innerHTML = `<div class="pv-grip" title="拖动调整高度，点按收起"><i></i></div><button class="pv-close" title="关闭（Esc）" aria-label="关闭">✕</button><div class="pv-body"></div>`;
  (document.getElementById('app') || document.body).appendChild(panel);
  bodyEl = panel.querySelector('.pv-body');
  bindSheet();

  map.staticOverlays.push(overlay);

  // API
  app.openProvince = openProvince; app.closeProvince = closeProvince;
  app.provView = { get current() { return cur; }, get hex() { return curHex; } };

  // 点击：非城市中心的陆地格 → 打开所在省（城市中心格由 cityview / banners 先处理）
  app.onHexClick.push((i) => {
    const c = store.countyOfHex(i); if (!c || !byProv.has(c.prov)) return false;
    if (cur === c.prov) { curHex = i; render(); panel.classList.remove('hidden', 'pv-min'); return true; }
    openProvince(c.prov, { fly: false, hex: i });
    return true;
  });
  // 点海洋 / 邻国：关闭
  const origClick = map.onClick;
  map.onClick = (i, e) => { if (i < 0 || !store.countyOfHex(i)) closeProvince(); return origClick ? origClick(i, e) : undefined; };

  // focusPlace({kind:'province'}) → 省视图
  const origFocus = app.focusPlace;
  app.focusPlace = (h) => { if (h?.kind === 'province' && byProv.has(+h.ad)) return openProvince(+h.ad, { fly: true }); return origFocus(h); };

  bindSearch();

  panel.addEventListener('click', (e) => {
    const t = e.target.closest('[data-pv-city],[data-pv-hex],[data-pv-fly],[data-pv-adv],[data-pv-help],[data-pv-retry],.pv-close'); if (!t) return;
    e.preventDefault();
    if (t.classList.contains('pv-close')) return closeProvince();
    if (t.dataset.pvCity) {
      const ad = +t.dataset.pvCity, open = app.openCity || app.mods?.cityview?.openCity;
      if (open) open(ad); else app.focusPlace({ kind: 'city', ad });
      return;
    }
    if (t.dataset.pvHex) { const i = +t.dataset.pvHex; panel.classList.add('hidden'); map.selected = i; map.requestFrame(); app.showHexPanel(i); return; }
    if (t.dataset.pvFly) { const i = +t.dataset.pvFly; if (i >= 0 && store.countyOfHex(i)) { map.selected = i; curHex = i; map.flyToHexes([i], 40); render(); } return; }
    if (t.dataset.pvAdv) return app.openAdvisors?.(t.dataset.pvAdv);
    if (t.dataset.pvHelp != null) return app.openHelp?.('intro');
    if (t.dataset.pvRetry != null) { render(); loadTable().then(() => cur && render()).catch(() => cur && render(true)); }
  });
  // 「本格详情」关掉后回到省视图
  document.getElementById('panel-close')?.addEventListener('click', () => { if (cur != null) panel.classList.remove('hidden'); });
  // Esc：main 先处理弹窗 / 抽屉 / 格子面板（捕获阶段，处理后会停止传播），剩下的才轮到省视图
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || cur == null || e.defaultPrevented) return;
    const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault(); closeProvince();
  });
  window.addEventListener('resize', () => { if (cur != null) setTop(); });
  // 空闲时预取省级表（约 7 MB），首次打开更快
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 2500));
  // 空闲预载省级表（约 7 MB）：省流量模式或窄屏（手机）不预载，首次打开省视图时再载
  // table.json（解压约 7 MB）不再空闲预载：第一次打开省视图 / 探索器时才下载
}
