// 应用外壳：顶栏全国产出芯片（含《文明》式产出报告下拉）+ 右下角视角工具条（资源开关、图层、快捷视角、
// 「视角 ▾」分组选择卡、「更多字段…」）+ 新样式图例（直方图、色带悬停 / 拖动筛选区间、类别筛选）。
//
// 本模块给 app 增加：
//   app.renderLegend(L, res, el)   main.js 的 setLens 用它画图例
//   app.openLensPicker(view?)      打开视角选择卡（view = 'more' 直接进入全部字段）
//   app.closeToolbarPops()         关闭本模块的浮层（选择卡 / 图层 / 产出报告）
//   app.syncToolbar()              图层开关状态在别处改变后调用，刷新按钮与徽标
//   app.toggleResources()          资源图标开关（R 键）
//   app.cycleLens(dir)             L / Shift+L 循环视角
//   app.lensGroups()               [{id,name,icon,lenses:[L]}]，选择卡与百科「视角」页共用
// 读取（由其他模块提供，均可缺省）：
//   app.mapLayers = [{id, label, icon?, on|get(), set(on)|toggle(), desc?, src?}]；id 'resources' 视为资源图标开关
//   app.setMapLayer?(id, on)、app.openCity?(adcode)、app.openProvince?(adcode)、app.openAdvisors?(id)
import { fmt, pct, PALETTES } from './scales.js';
import { isReligionLens } from './prefs.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 隐私模式 */ } };
const RECENT_KEY = 'chinaciv.toolbar.recent.v1';
const TERRAIN_ID = 'civ:terrain', RES_LENS = 'civ:resource';
const NOSTATS = new Set([710000, 810000, 820000]);

let APP = null, STORE = null;

// ---------- 视角分组（按原作的分组改编；auto:* 为自动字段视角，存在才显示） ----------
const GROUPS = [
  { id: 'base', name: '基础', icon: '🗺️', ids: [TERRAIN_ID, RES_LENS, 'sim:settler', 'admin'] },
  { id: 'yield', name: '文明产出', icon: '⭐', ids: ['civ:total', 'civ:food', 'civ:production', 'civ:gold', 'civ:culture'] },
  { id: 'people', name: '人口', icon: '👥', ids: ['soc:density', 'soc:urban', 'soc:aging', 'soc:ethnic', 'auto:population.growth1020', 'auto:population.share0_14'] },
  { id: 'prosper', name: '繁荣', icon: '💰', ids: ['soc:income', 'eco:gdp', 'eco:sector', 'auto:livelihood.avgWage'] },
  { id: 'know', name: '知识', icon: '🎓', ids: ['soc:edu', 'civ:science', 'auto:census.avgYears15', 'auto:science.univCount'] },
  { id: 'daily', name: '日常生活', icon: '🏠', ids: ['eco:transport', 'eco:hsrtime', 'env:pm25', 'env:climate', 'auto:livelihood.doctorsPer1k', 'auto:livelihood.lifeExp', 'auto:livelihood.amenityIndex'] },
  { id: 'faith', name: '信仰', icon: '🛐', ids: ['civ:faith', 'auto:religion.sites', 'auto:religion.believersEst'] },
  { id: 'hazard', name: '灾害', icon: '⚠️', ids: ['env:hazard', 'auto:hazards.eqMaxMag', 'auto:hazards.tcPerYear', 'auto:hazards.floodFrac100'] },
  { id: 'land', name: '土地', icon: '🌲', ids: ['auto:terrain.lcTree', 'auto:terrain.lcCrop', 'auto:terrain.lcBuilt', 'auto:terrain.elevMean', 'eco:energy', 'eco:mining', 'auto:agriculture.grain'] },
];
// 每个视角的图标、色带（选择卡底部色条用，计算过的视角改用真实色带）、短名、高低含义
const META = {
  'civ:terrain': { icon: '⛰️', short: '地形', strip: ['#2d6d97', '#5f8f3a', '#a39a4c', '#d6c286', '#8a7a64', '#e4eaee'] },
  'civ:resource': { icon: '⛏️', strip: ['#e0604c', '#b07cd8', '#7ec46a'] },
  'sim:settler': { icon: '🏰', short: '选址评分', pal: 'viridis', better: 1 },
  admin: { icon: '🏳️', short: '行政区', strip: ['#e8b64c', '#5fb3d9', '#e0604c', '#7ec46a', '#b07cd8'] },
  'civ:total': { icon: '⭐', pal: 'gold', short: '总产出' }, 'civ:food': { icon: '🌾', pal: 'greens' }, 'civ:production': { icon: '⚙️', pal: 'earth' },
  'civ:gold': { icon: '💰', pal: 'gold' }, 'civ:science': { icon: '🔬', pal: 'blues' }, 'civ:culture': { icon: '🎭', pal: 'purples' }, 'civ:faith': { icon: '🛐', pal: 'teal' },
  'soc:density': { icon: '👥', pal: 'magma', short: '人口' }, 'soc:income': { icon: '💴', pal: 'gold', short: '收入', better: 1 },
  'soc:edu': { icon: '🎓', pal: 'blues', short: '学历', better: 1 }, 'soc:ethnic': { icon: '🧑‍🤝‍🧑', pal: 'purples' },
  'soc:aging': { icon: '👴', pal: 'reds' }, 'soc:urban': { icon: '🏙️', pal: 'teal' },
  'eco:gdp': { icon: '🏦', pal: 'gold', better: 1 }, 'eco:sector': { icon: '🏭', strip: ['#7ec46a', '#e0604c', '#5fb3d9'] },
  'eco:energy': { icon: '⚡', pal: 'dimgold' }, 'eco:mining': { icon: '⛏️', pal: 'earth' }, 'eco:transport': { icon: '🚄', pal: 'dimblue', better: 1 },
  'eco:hsrtime': { icon: '⏱️', short: '高铁通达', pal: 'gold', better: -1 },
  'env:hazard': { icon: '⚠️', pal: 'heat', better: -1 }, 'env:climate': { icon: '🌡️', pal: 'heat' }, 'env:pm25': { icon: '🌫️', pal: 'smog', better: -1 },
  // 自动字段视角：短名（全名在悬停提示里）与各自的图标
  'auto:population.growth1020': { icon: '📈', short: '人口增长', better: 0 }, 'auto:population.share0_14': { icon: '🧒', short: '儿童占比' },
  'auto:livelihood.avgWage': { icon: '💵', short: '平均工资', better: 1 }, 'auto:census.avgYears15': { icon: '📚', short: '受教育年限', better: 1 },
  'auto:science.univCount': { icon: '🏫', short: '高校数' }, 'auto:livelihood.doctorsPer1k': { icon: '🩺', short: '医生密度', better: 1 },
  'auto:livelihood.lifeExp': { icon: '❤️', short: '预期寿命', better: 1 }, 'auto:livelihood.amenityIndex': { icon: '🌇', short: '宜居指数', better: 1 },
  'auto:religion.sites': { icon: '⛩️', short: '宗教场所' }, 'auto:religion.believersEst': { icon: '📿', short: '信众估计' },
  'auto:hazards.eqMaxMag': { icon: '🌋', short: '地震', better: -1 }, 'auto:hazards.tcPerYear': { icon: '🌀', short: '台风', better: -1 },
  'auto:hazards.floodFrac100': { icon: '🌊', short: '洪水风险', better: -1 }, 'auto:terrain.lcTree': { icon: '🌲', short: '林地' },
  'auto:terrain.lcCrop': { icon: '🌾', short: '耕地' }, 'auto:terrain.lcBuilt': { icon: '🏘️', short: '建成区' },
  'auto:terrain.elevMean': { icon: '🏔️', short: '海拔' }, 'auto:agriculture.grain': { icon: '🍚', short: '粮食产量' },
};
const GROUP_ICON = {};
const palCache = new Map(); // lensId → 真实色带
const lensById = (id) => APP.LENSES.find((L) => L.id === id);
const avail = (L) => { try { if (!APP.prefs?.religion && isReligionLens(L)) return false; return L.more ? (L.moreAvailable ? L.moreAvailable() : true) : L.available(); } catch { return false; } };
const iconOf = (L) => META[L?.id]?.icon || GROUP_ICON[L?.id] || '◈';
const shortOf = (L) => META[L.id]?.short || L.label;
function stripOf(L) {
  const p = palCache.get(L.id) || META[L.id]?.strip || PALETTES[META[L.id]?.pal || 'gold'];
  return `linear-gradient(90deg,${p.join(',')})`;
}
export function lensGroups() {
  const used = new Set(); const out = [];
  for (const g of GROUPS) {
    const lenses = g.ids.map(lensById).filter((L) => L && avail(L));
    lenses.forEach((L) => { used.add(L.id); GROUP_ICON[L.id] = GROUP_ICON[L.id] || g.icon; });
    if (lenses.length) out.push({ id: g.id, name: g.name, icon: g.icon, lenses });
  }
  // 未归组的精选视角（其他模块新增的）放在「其他」
  const rest = APP.LENSES.filter((L) => !L.more && !used.has(L.id) && avail(L));
  if (rest.length) out.push({ id: 'other', name: '其他', icon: '◈', lenses: rest });
  return out;
}
const moreLenses = () => APP.LENSES.filter((L) => L.more && avail(L));

// ---------- 浮层管理 ----------
const pops = { picker: null, layers: null, report: null };
function closePop(k) { const p = pops[k]; if (!p) return; pops[k] = null; p.el.remove(); p.onClose?.(); sync(); }
function closeAll() { for (const k of Object.keys(pops)) closePop(k); }

// ======================================================================
// 顶栏：全国产出芯片 + 产出报告
// ======================================================================
const YIELDS = [
  { k: 'pop', name: '人口', ic: '👥', col: '#e8dcc0', lens: 'soc:density', adv: 'population' },
  { k: 'food', name: '食物', ic: '🌾', col: '#7fbf3f', lens: 'civ:food', adv: 'agriculture' },
  { k: 'production', name: '生产力', ic: '⚙️', col: '#d9823b', lens: 'civ:production', adv: 'industry' },
  { k: 'gold', name: '金币', ic: '💰', col: '#f2c94c', lens: 'civ:gold', adv: 'economy' },
  { k: 'science', name: '科技', ic: '🔬', col: '#4fa3e0', lens: 'civ:science', adv: 'science' },
  { k: 'culture', name: '文化', ic: '🎭', col: '#b07ce0', lens: 'civ:culture', adv: 'culture' },
  { k: 'faith', name: '信仰', ic: '🛐', col: '#e8d9a8', lens: 'civ:faith', adv: 'religion' },
  { k: 'unemployment', name: '失业率', ic: '📉', col: '#c9d3df', info: true },
];
const big = (v) => (v >= 1e12 ? (v / 1e12).toFixed(2) + '万亿' : v >= 1e8 ? (v / 1e8).toFixed(2) + '亿' : v >= 1e4 ? (v / 1e4).toFixed(v >= 1e6 ? 0 : 1) + '万' : fmt(v));
// 芯片显示真实统计量（civ.nation.real）；产出「点数」只在点开的排行面板里用
const yuan = (yi) => big(yi * 1e8) + '元'; // 亿元 → 「x 万亿元 / x 亿元」
function chipValue(y, n) {
  const R = n.real?.[y.k];
  if (y.k === 'pop') return n.pop?.value ? '31省 ' + big(n.pop.value) : '—';
  if (y.k === 'gold') return n.gdp?.value ? '31省 ' + yuan(n.gdp.value) : '—';
  if (y.k === 'unemployment') return R ? R.value + '%' : '—';
  if (!R) return n.yields?.[y.k] != null ? fmt(n.yields[y.k]) + ' 点' : '—';
  if (R.unit === '万吨') return (R.value / 1e4).toFixed(2) + '亿吨';
  if (R.unit === '亿元') return yuan(R.value);
  return (R.value >= 1e4 ? (R.value / 1e4).toFixed(2) + '万' : R.value.toLocaleString('zh-CN')) + R.unit;
}
function chipTip(y, n) {
  const R = n.real?.[y.k], P = n.pointMeaning?.[y.k] || '';
  const pts = `地图上的「${y.name}」是合成产出点（全国大陆合计 100,000 点，用于城市、省份排行）：${P}。点开看点数排行。`;
  if (y.k === 'pop') return `人口：31 省 2025 年末常住人口合计 ${n.pop?.value?.toLocaleString('zh-CN') || '—'} 人（各省统计公报）。${R?.nbsNote ? R.nbsNote + '；两者之差主要是不分省的现役军人等。' : ''}`;
  if (y.k === 'gold') return `金币 = GDP：31 省 2025 年地区生产总值合计 ${n.gdp?.value?.toLocaleString('zh-CN') || '—'} 亿元。${R?.nbsNote ? R.nbsNote + '。' : ''}${P}。`;
  if (y.k === 'unemployment') return R ? `${R.label}：${R.value}%（全年平均 ${R.avg}%）。来源：${R.src}。` : '';
  if (!R) return pts;
  const also = R.also ? `；另有${R.also.label} ${R.also.value.toLocaleString('zh-CN')} ${R.also.unit}` : '';
  return `${R.label}：${R.value.toLocaleString('zh-CN')} ${R.unit}${also}（${R.src}）。${pts}`;
}
function renderChips() {
  const civ = STORE.layers.civ, n = civ?.nation; const el = $('#yields'); if (!el || !n) return;
  el.innerHTML = YIELDS.map((y) => {
    if (y.k === 'faith' && !APP.prefs?.religion) return '';
    if (y.k === 'unemployment' && !n.real?.unemployment) return '';
    const tip = chipTip(y, n);
    return `<button class="ychip" data-y="${y.k}" style="--yc:${y.col}" title="${esc(tip)}" aria-haspopup="dialog" aria-expanded="false"><span class="yi">${y.ic}</span><b>${esc(chipValue(y, n))}</b><span class="yn">${y.name}</span></button>`;
  }).join('');
  el.onclick = (e) => { const b = e.target.closest('.ychip'); if (!b || b.dataset.y === 'unemployment') return; if (pops.report?.k === b.dataset.y) closePop('report'); else openReport(b.dataset.y, b); };
}
function rankRows(list, valOf, total, onClickAttr) {
  const rows = list.filter((x) => valOf(x) != null).sort((a, b) => valOf(b) - valOf(a)).slice(0, 8);
  const max = valOf(rows[0]) || 1;
  return rows.map((x, k) => `<button class="rp-row" ${onClickAttr(x)}><span class="rk">${k + 1}</span><span class="nm">${esc(x.name)}</span><span class="bar"><i style="width:${(100 * valOf(x) / max).toFixed(1)}%"></i></span><span class="v">${esc(fmt(valOf(x)))}${total ? `<small>${pct(valOf(x) / total, 1)}</small>` : ''}</span></button>`).join('');
}
async function popGrowth() {
  // 由各格「2010→2020 人口增长」与 2020 人口反推全国增长：Σpop2020 / Σ(pop2020 / (1+g)) − 1
  try {
    const P = await STORE.layer('population'); const fm = STORE.fieldMeta('population', 'growth1020');
    const pop = P?.hex?.pop2020 || P?.hex?.pop, g = P?.hex?.growth1020; // 格人口 pop 已是 2025 估计，增长反推用七普 pop2020 if (!pop || !g || !fm) return '';
    const div = fm.unit === '%' ? 100 : 1; let a = 0, b = 0;
    for (let i = 0; i < pop.length; i++) { if (STORE.grid.county[i] < 0 || pop[i] == null || g[i] == null || g[i] / div <= -1) continue; a += pop[i]; b += pop[i] / (1 + g[i] / div); }
    if (!(b > 0)) return '';
    const r = a / b - 1; if (!isFinite(r) || Math.abs(r) > 1) return '';
    return `<div class="rp-growth ${r >= 0 ? 'up' : 'down'}">${r >= 0 ? '▲' : '▼'} ${pct(r, 1)} <small>2010→2020，七普 / 六普（由各格所在县的增长率按格人口加权反推）</small></div>`;
  } catch { return ''; }
}
function openReport(k, btn) {
  closeAll();
  const civ = STORE.layers.civ, n = civ.nation, y = YIELDS.find((x) => x.k === k);
  const provs = (civ.provinces || []).filter((p) => !NOSTATS.has(p.adcode));
  const cities = civ.cities || [];
  let body = '';
  const provAttr = (p) => `data-prov="${p.adcode}"`, cityAttr = (c) => `data-city="${c.adcode}"`;
  if (k === 'pop') {
    const low = cities.filter((c) => c.pop?.confidence === 'low').length;
    body = `<div class="rp-big">${n.pop?.value?.toLocaleString('zh-CN') || '—'} <small>人</small></div><div class="rp-growth-slot"></div>
      <p class="rp-def">${esc(n.scope || '')}常住人口。来源：${esc(STORE.humanize(n.pop?.src || ''))}。</p>
      <div class="sec-h">省份</div>${rankRows(provs, (p) => p.pop?.value, n.pop?.value, provAttr)}
      <div class="sec-h">城市</div>${rankRows(cities, (c) => c.pop?.value, n.pop?.value, cityAttr)}
      ${low ? `<p class="rp-note">${low} 个城市的 2025 年人口是按全省余额估算的，标「估算」。</p>` : ''}`;
  } else {
    const f = civ.civ?.yieldFormulas?.[k];
    const parts = (f?.parts || []).map((p) => `<div class="rp-part" title="${esc(p.layer + '.' + p.field)}"><span>${esc(STORE.fieldMeta(p.layer, p.field)?.label || p.label || STORE.humanize(p.field))}</span><b>${Math.round(p.weight * 100)}%</b></div>`).join('');
    const tot = n.yields?.[k];
    body = `<div class="rp-big">${fmt(tot)} <small>点 · 全国合计</small></div>
      ${k === 'gold' && n.gdp?.value ? `<div class="rp-sub">= GDP ${n.gdp.value.toLocaleString('zh-CN')} ${esc(n.gdp.unit || '')}（${esc(n.gdp.year || '')}）</div>` : ''}
      ${k === 'science' && n.rdTotal?.value ? `<div class="rp-sub">全国 R&amp;D 经费 ${n.rdTotal.value.toLocaleString('zh-CN')} ${esc(n.rdTotal.unit || '')}</div>` : ''}
      <p class="rp-def">${esc(STORE.humanize(n.pointMeaning?.[k] || ''))}</p>
      ${parts ? `<div class="sec-h">构成</div><div class="rp-parts">${parts}</div>` : ''}
      <div class="sec-h">省份</div>${rankRows(provs, (p) => p.yields?.[k], tot, provAttr)}
      <div class="sec-h">城市</div>${rankRows(cities, (c) => c.yields?.[k], tot, cityAttr)}
      <p class="rp-note">各项产出的大陆合计都定为 100,000 点，权重是设计选择；省级统计按规则摊到格，格值是估算。</p>`;
  }
  const L = lensById(y.lens);
  const el = document.createElement('div'); el.className = 'panel tb-report'; el.setAttribute('role', 'dialog');
  el.innerHTML = `<div class="rp-head" style="--yc:${y.col}"><span class="rp-ic">${y.ic}</span><span class="rp-t">${y.name}</span><button class="icon-btn rp-x" aria-label="关闭">✕</button></div><div class="rp-body">${body}</div>
    <div class="rp-acts">${L && avail(L) ? `<button class="btn" data-lens="${esc(L.id)}">${iconOf(L)} ${esc(L.label)}视角</button>` : ''}${APP.openAdvisors ? `<button class="btn" data-adv="${y.adv}">🏛 顾问简报</button>` : ''}</div>`;
  document.body.appendChild(el);
  const r = btn.getBoundingClientRect(), w = Math.min(360, window.innerWidth - 16);
  el.style.width = w + 'px'; el.style.top = r.bottom + 6 + 'px'; el.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  el.style.maxHeight = `calc(100vh - ${r.bottom + 18}px)`;
  btn.setAttribute('aria-expanded', 'true'); btn.classList.add('open');
  pops.report = { el, k, onClose: () => { btn.setAttribute('aria-expanded', 'false'); btn.classList.remove('open'); } };
  if (k === 'pop') popGrowth().then((h) => { const s = $('.rp-growth-slot', el); if (s) s.innerHTML = h; });
  el.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.classList.contains('rp-x')) return closePop('report');
    if (t.dataset.lens) { closePop('report'); APP.setLens(lensById(t.dataset.lens)); }
    else if (t.dataset.adv) { closePop('report'); APP.openAdvisors?.(t.dataset.adv); }
    else if (t.dataset.prov) { closePop('report'); const ad = +t.dataset.prov; if (APP.openProvince) APP.openProvince(ad); else APP.focusPlace({ kind: 'province', ad }); }
    else if (t.dataset.city) { closePop('report'); const ad = +t.dataset.city; if (APP.openCity) APP.openCity(ad); else APP.focusPlace({ kind: 'city', ad }); }
  });
}

// ======================================================================
// 右下角工具条
// ======================================================================
function recent() { try { const a = JSON.parse(lsGet(RECENT_KEY) || 'null'); if (Array.isArray(a)) return a; } catch { /* */ } return ['soc:density', 'soc:income', 'soc:edu']; }
function pushRecent(id) {
  if (id === TERRAIN_ID) return;
  const a = recent(); if (a.includes(id)) return; // 已在快捷栏：不挪位置，免得按钮跳动
  a.unshift(id); lsSet(RECENT_KEY, JSON.stringify(a.slice(0, 3)));
}
const layersList = () => (Array.isArray(APP.mapLayers) ? APP.mapLayers : []);
const layerOn = (l) => (typeof l.get === 'function' ? !!l.get() : !!l.on);
function setLayer(l, on) {
  if (typeof l.set === 'function') l.set(on);
  else if (typeof l.toggle === 'function') { if (layerOn(l) !== on) l.toggle(); }
  else if (APP.setMapLayer) APP.setMapLayer(l.id, on);
  else l.on = on;
  sync();
}
let resFallbackPrev = null;
function resourcesOn() {
  const l = layersList().find((x) => x.id === 'resources');
  return l ? layerOn(l) : APP.state.lens?.id === RES_LENS;
}
function toggleResources() {
  const l = layersList().find((x) => x.id === 'resources');
  if (l) return setLayer(l, !layerOn(l));
  // 没有资源图标图层时：切到「资源」视角，再按一次回到之前的视角
  if (APP.state.lens?.id === RES_LENS) APP.setLens(resFallbackPrev || lensById(TERRAIN_ID));
  else { resFallbackPrev = APP.state.lens; APP.setLens(lensById(RES_LENS)); }
}

function buildDock() {
  const dock = $('#dock'); if (!dock) return;
  const cur = APP.state.lens;
  const quick = [TERRAIN_ID, ...recent()].map(lensById).filter((L) => L && avail(L));
  const inQuick = cur && quick.some((L) => L.id === cur.id);
  const nOn = layersList().filter((l) => l.id !== 'resources' && layerOn(l)).length;
  dock.innerHTML = `
    <button class="dk-btn dk-res${resourcesOn() ? ' on' : ''}" data-act="res" title="资源图标开 / 关（R）" aria-pressed="${resourcesOn()}"><span class="dk-ic">⛏️</span><span class="dk-l">资源</span></button>
    <button class="dk-btn dk-lay${pops.layers ? ' open' : ''}" data-act="layers" title="地图图层" aria-expanded="${!!pops.layers}"><span class="dk-ic">🗂️</span><span class="dk-l">图层</span>${nOn ? `<b class="dk-badge">${nOn}</b>` : ''}</button>
    <span class="dk-sep" aria-hidden="true"></span>
    ${quick.map((L) => `<button class="dk-btn dk-q${cur?.id === L.id ? ' on' : ''}" data-lens="${esc(L.id)}" title="${esc(L.label + (L.desc ? '：' + L.desc : ''))}"><span class="dk-ic">${iconOf(L)}</span><span class="dk-l">${esc(shortOf(L))}</span></button>`).join('')}
    <button class="dk-btn dk-pick${pops.picker ? ' open' : ''}${cur && !inQuick ? ' on' : ''}" data-act="pick" title="选择视角（L / Shift+L 循环）" aria-expanded="${!!pops.picker}"><span class="dk-l">${cur && !inQuick ? esc(cur.label) : '视角'}</span><span class="dk-caret">▾</span></button>`;
}
function sync() { buildDock(); }

// ---------- 图层浮层 ----------
function openLayers() {
  closeAll();
  const el = document.createElement('div'); el.className = 'panel tb-pop tb-layers'; el.setAttribute('role', 'dialog');
  const render = () => {
    const list = layersList().filter((l) => l.id !== 'resources' && (APP.prefs?.religion || !/faith|religion/.test(l.id)));
    el.innerHTML = `<div class="tp-head"><span>地图图层</span><button class="icon-btn tp-x" aria-label="关闭">✕</button></div>
      ${list.length ? list.map((l) => `<label class="ly-row" title="${esc(l.src || l.desc || '')}"><span class="ly-ic">${l.icon || '◆'}</span><span class="ly-l">${esc(l.label)}${l.desc ? `<small>${esc(l.desc)}</small>` : ''}</span><input type="checkbox" class="sw" data-id="${esc(l.id)}"${layerOn(l) ? ' checked' : ''}><i class="sw-track" aria-hidden="true"></i></label>`).join('') : '<p class="ly-none">暂无可切换的图层（道路、铁路、港口机场、奇观由地图图层模块提供）。</p>'}`;
  };
  render();
  // 显示偏好：宗教相关内容（默认隐藏；切换后重新载入页面）
  el.insertAdjacentHTML('beforeend', `<div class="ly-sep"></div><label class="ly-row" title="信仰产出、宗教场所 / 信众估计视角、省面板的「最突出：信仰」。默认隐藏；也可用地址参数 religion=1 打开"><span class="ly-ic">🛐</span><span class="ly-l">显示宗教 / 信仰内容<small>默认隐藏 · 切换后重新载入</small></span><input type="checkbox" class="sw" data-pref="religion"${APP.prefs?.religion ? ' checked' : ''}></label>`);
  el.addEventListener('change', (e) => { const p = e.target.closest('input[data-pref="religion"]'); if (p) { import('./prefs.js').then((m) => m.setReligion(p.checked)); return; } });
  el.addEventListener('change', (e) => { const t = e.target.closest('input[data-id]'); if (!t) return; const l = layersList().find((x) => x.id === t.dataset.id); if (l) setLayer(l, t.checked); });
  el.addEventListener('click', (e) => { if (e.target.closest('.tp-x')) closePop('layers'); });
  mountPop('layers', el, 240);
}
function mountPop(k, el, width) {
  const pop = $('#lens-pop'); pop.appendChild(el);
  pops[k] = { el, onClose: () => document.body.classList.toggle('tb-pop-open', !!(pops.picker || pops.layers)) };
  document.body.classList.add('tb-pop-open');
  el.style.width = `min(${width}px, calc(100vw - 16px))`;
  placePop(el);
  sync();
}
// 浮层放在图例上方；上方空间不够时改为盖住图例（贴在工具条上方）
function placePop(el) {
  const area = $('#lens-area'), dock = $('#dock'), leg = $('#legend');
  const top = $('#stage').getBoundingClientRect().top + 8;
  const dockTop = dock.getBoundingClientRect().top, legTop = leg.offsetHeight ? leg.getBoundingClientRect().top : dockTop;
  const above = legTop - 8 - top;
  const areaBottom = area.getBoundingClientRect().bottom;
  if (above >= Math.min(320, el.scrollHeight + 4)) { el.style.bottom = areaBottom - legTop + 8 + 'px'; el.style.maxHeight = above + 'px'; }
  else { el.style.bottom = areaBottom - dockTop + 8 + 'px'; el.style.maxHeight = dockTop - 8 - top + 'px'; el.classList.add('over-legend'); }
}

// ---------- 视角选择卡 ----------
function openPicker(view = 'groups') {
  closeAll();
  const el = document.createElement('div'); el.className = 'panel tb-pop tb-picker'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', '选择视角');
  const cur = APP.state.lens?.id;
  const tile = (L) => `<button class="lp-tile${L.id === cur ? ' on' : ''}" data-lens="${esc(L.id)}" title="${esc(L.label + (L.desc ? '：' + L.desc : ''))}"><span class="lp-med">${iconOf(L)}</span><span class="lp-n">${esc(shortOf(L))}</span><i class="lp-strip" style="background:${stripOf(L)}"></i></button>`;
  const groupsView = () => {
    const gs = lensGroups(); const nMore = moreLenses().length;
    return `<div class="tp-head"><span>选择视角</span><button class="icon-btn tp-x" aria-label="关闭">✕</button></div>
      <div class="lp-grid">${gs.map((g) => `<section class="lp-g"><h4><span>${g.icon}</span>${esc(g.name)}</h4><div class="lp-tiles">${g.lenses.map(tile).join('')}</div></section>`).join('')}</div>
      ${nMore ? `<button class="lp-more" data-view="more">更多字段… <small>${nMore} 个逐字段视角</small> ›</button>` : ''}`;
  };
  const moreView = () => {
    const groups = new Map();
    for (const L of moreLenses()) { if (!groups.has(L.group)) groups.set(L.group, []); groups.get(L.group).push(L); }
    return `<div class="tp-head"><button class="lp-back" data-view="groups" aria-label="返回">‹</button><span>全部字段</span><button class="icon-btn tp-x" aria-label="关闭">✕</button></div>
      <input type="search" class="lp-q" placeholder="搜索字段，如「医生」「降水」…" aria-label="搜索字段">
      <p class="lp-note">每个数值字段一个视角，直接按格值着色。行政单位的值铺到格时以该单位为分辨率，见各字段说明。</p>
      <div class="lp-list">${[...groups].map(([g, list]) => `<div class="lp-lg"><div class="lp-lgt">${esc(g)}</div>${list.map((L) => `<button data-lens="${esc(L.id)}" class="${L.id === cur ? 'on' : ''}" title="${esc(L.desc || '')}">${esc(L.label)}</button>`).join('')}</div>`).join('')}</div>`;
  };
  const show = (v) => {
    el.innerHTML = v === 'more' ? moreView() : groupsView(); el.dataset.view = v;
    if (v === 'more') {
      const inp = $('.lp-q', el);
      inp.oninput = () => { const q = inp.value.trim(); el.querySelectorAll('.lp-lg').forEach((g) => { let any = false; const gt = g.firstElementChild.textContent; g.querySelectorAll('button').forEach((b) => { const hit = !q || b.textContent.includes(q) || gt.includes(q) || (b.title || '').includes(q); b.hidden = !hit; any ||= hit; }); g.hidden = !any; }); };
      if (window.innerWidth > 720) inp.focus();
    }
    placePop(el);
  };
  el.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.classList.contains('tp-x')) return closePop('picker');
    if (t.dataset.view) return show(t.dataset.view);
    if (t.dataset.lens) { const L = lensById(t.dataset.lens); closePop('picker'); if (L) APP.setLens(L); }
  });
  mountPop('picker', el, 580);
  show(view);
}

// ======================================================================
// 图例
// ======================================================================
let band = null; // {t0, t1, locked, tArr, prevHL}
const BETTER = { 1: ['▲ 高者为佳', 'good'], '-1': ['▲ 高者为劣', 'bad'] };
function legendSources(L) {
  if ((L.layers || []).includes('civ') || String(L.id).startsWith('civ:')) return '国家统计局等，详见百科';
  return (L.layers || []).map((id) => STORE.meta(id)).filter(Boolean).flatMap((m) => m.sources.map((s) => s.publisher || s.name)).filter((v, i, a) => v && a.indexOf(v) === i).slice(0, 3).join('、');
}
function renderLegend(L, res, el) {
  clearBand(true);
  const isT = L.id === TERRAIN_ID;
  const leg = res.legend || {};
  const unit = leg.unit && !/^(类别|code|id)$/.test(leg.unit) ? leg.unit : '';
  let body = '';
  if (leg.type === 'scale' && leg.scale) {
    const s = leg.scale; const ticks = leg.ticks || s.ticks || [];
    palCache.set(L.id, s.pal);
    const tk = ticks.map((t, k) => `<span>${k === 0 ? '≤' : k === ticks.length - 1 ? '≥' : ''}${esc(fmt(t))}</span>`).join('');
    const bt = BETTER[META[L.id]?.better];
    const src = /来源/.test(res.legendExtra || '') ? '' : legendSources(L);
    body = `<div class="lg-scale" title="拖动选区间；拖两端的滑块调整">
        <canvas class="lg-hist" height="38"></canvas><div class="lg-bandbox"></div><div class="lg-h lg-h0" hidden aria-hidden="true"></div><div class="lg-h lg-h1" hidden aria-hidden="true"></div>
        <div class="lg-ramp" style="background:linear-gradient(90deg,${s.pal.join(',')})"></div>
      </div>
      <div class="lg-ticks">${tk}</div>
      <div class="lg-range"><span class="lg-rv">拖动直方图选区间，或用右侧快捷按钮</span><span class="lg-qb" role="group" aria-label="区间快捷"><button type="button" data-q="top" title="数值最高的 10% 格子">前10%</button><button type="button" data-q="bot" title="数值最低的 10% 格子">后10%</button><button type="button" data-q="all" title="清除区间，显示全部">全部</button></span></div>
      <div class="lg-meta">${bt ? `<span class="${bt[1]}">${bt[0]}</span>` : ''}${s.scale === 'log' ? '<span>对数色阶</span>' : ''}${src ? `<span>来源：${esc(src)}</span>` : ''}</div>
      <div class="lg-hint">悬停预览，拖动锁定区间<button class="lg-clear" hidden>清除筛选</button></div>
      <div class="lg-nd"><i style="background:${APP.mods.civlenses?.NODATA || '#2a2f36'}"></i>无数据</div><div class="lg-nd"><i style="background:${APP.mods.civlenses?.NOSTATS_FILL || '#aab4bf'}"></i>台湾省、香港、澳门暂无统计数据</div>`;
  } else if (leg.type === 'cats' && leg.items?.length) {
    const fill = APP.map.fill;
    const counts = new Map(leg.items.map(([c]) => [c, 0]));
    for (let i = 0; i < fill.length; i++) { const f = fill[i]; if (counts.has(f) && STORE.grid.county[i] >= 0) counts.set(f, counts.get(f) + 1); }
    body = `<div class="lg-cats">${leg.items.map(([c, n]) => { const k = counts.get(c); return k ? `<button class="lg-cat" data-c="${esc(c)}" title="只显示「${esc(n)}」（${k} 格）"><i style="background:${c}"></i>${esc(n)}</button>` : `<span class="lg-cat"><i style="background:${c}"></i>${esc(n)}</span>`; }).join('')}</div>`;
  }
  const extra = res.legendExtra ? `<div class="lx">${res.legendExtra}</div>` : '';
  const hasMeta = /lx-meta/.test(res.legendExtra || '');
  el.classList.toggle('more-open', false); el.classList.remove('expanded');
  el.classList.toggle('compact', window.innerWidth <= 720); // 手机：默认只显示标题与色带，点标题展开
  // 地形视角：原作不显示图例卡；这里只留一条标题（点标题 / ⓘ 展开地形分类与诚实说明）
  el.classList.toggle('lg-terrain', isT);
  el.innerHTML = `<div class="lg-head"><span class="lg-ic">${iconOf(L)}</span><div class="lg-name">${esc(L.label)}${unit ? ` <small>${esc(unit)}</small>` : ''}</div>${hasMeta || isT ? '<button class="lg-info" title="年份 · 分辨率 · 来源" aria-expanded="false">ⓘ</button>' : ''}${isT ? '' : '<button class="icon-btn lg-x" title="关闭视角，回到地形" aria-label="回到地形">✕</button>'}</div>
    ${L.desc ? `<div class="lg-desc">${esc(L.desc)}</div>` : ''}${body}${extra}`;
  if (leg.type === 'scale' && leg.scale) setupScale(el, res);
  pushRecent(L.id); sync();
  pops.picker && closePop('picker');
}
function drawHist(cv, res) {
  const s = res.legend.scale, vals = res.values; const w = cv.clientWidth || 270, dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(w * dpr); cv.height = Math.round(38 * dpr);
  const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!vals) return;
  const B = 44, bins = new Array(B).fill(0); const cty = STORE.grid.county;
  for (let i = 0; i < vals.length; i++) { const v = vals[i]; if (cty[i] < 0 || v == null || !isFinite(v)) continue; const t = Math.max(0, Math.min(1, s.f(v))); bins[Math.min(B - 1, Math.floor(t * B))]++; }
  const mx = Math.max(...bins) || 1, bw = w / B;
  for (let b = 0; b < B; b++) {
    const h = bins[b] ? Math.max(1.5, 36 * Math.sqrt(bins[b] / mx)) : 0;
    ctx.fillStyle = s.colors ? s.colors[Math.round(((b + 0.5) / B) * (s.colors.length - 1))] : '#c9a45c';
    ctx.fillRect(b * bw + 0.5, 38 - h, bw - 1, h);
  }
}
// 区间筛选（图例直方图）：两个滑块选区间，只高亮区间内的格子，其余变暗；快捷按钮 前10% / 后10% / 全部。
// 区间按「数值」记（不是色带位置），这样色带两端被截断的大量同值格子也能正确计入前 / 后 10%。
// 加载视角时预处理：有值格子的下标按数值排序（Uint32Array），拖动时只做二分查找 + 遍历一段下标。
let RANGE = null;
let PENDING_RANGE = null; // { lens, v: [v0, v1] } // 当前数值视角的区间筛选上下文 { vals, order, sv, f, inv, unit, set(v0, v1, locked), clear() }
function setupScale(el, res) {
  const box = $('.lg-scale', el), cv = $('.lg-hist', el), bb = $('.lg-bandbox', el), clr = $('.lg-clear', el);
  const h0 = $('.lg-h0', el), h1 = $('.lg-h1', el), rv = $('.lg-rv', el), qb = $('.lg-qb', el);
  requestAnimationFrame(() => drawHist(cv, res));
  RANGE = null;
  if (!res.values) { $('.lg-hint', el).hidden = true; if (qb) qb.hidden = true; return; }
  const s = res.legend.scale, vals = res.values, cty = STORE.grid.county, unit = res.legend.unit || '';
  // ---- 预处理：有值的大陆格按数值升序 ----
  const idx = []; for (let i = 0; i < vals.length; i++) { const v = vals[i]; if (cty[i] >= 0 && v != null && isFinite(v)) idx.push(i); }
  const order = Uint32Array.from(idx).sort((a, b) => vals[a] - vals[b]);
  const n = order.length, sv = new Float64Array(n); for (let k = 0; k < n; k++) sv[k] = vals[order[k]];
  const tOf = (v) => Math.max(0, Math.min(1, s.f(v)));
  // 色带位置 → 数值：在已排序的数值里找第一个 f(v) ≥ t 的值（两端返回 ±∞，表示不设边界）
  const vAtT = (t) => { if (t <= 0.0005) return -Infinity; if (t >= 0.9995) return Infinity; let a = 0, b = n; while (a < b) { const m = (a + b) >> 1; if (tOf(sv[m]) < t) a = m + 1; else b = m; } return a < n ? sv[a] : Infinity; };
  const lowerIdx = (v) => { let a = 0, b = n; while (a < b) { const m = (a + b) >> 1; if (sv[m] < v) a = m + 1; else b = m; } return a; };
  const upperIdx = (v) => { let a = 0, b = n; while (a < b) { const m = (a + b) >> 1; if (sv[m] <= v) a = m + 1; else b = m; } return a; };
  let raf = 0;
  const paint = () => {
    if (!band || band.v0 == null) return;
    const t0 = band.v0 === -Infinity ? 0 : tOf(band.v0), t1 = band.v1 === Infinity ? 1 : tOf(band.v1);
    bb.style.display = 'block'; bb.style.left = t0 * 100 + '%'; bb.style.width = Math.max(0.6, (t1 - t0) * 100) + '%';
    for (const [h, t] of [[h0, t0], [h1, t1]]) if (h) { h.hidden = !band.locked; h.style.left = t * 100 + '%'; }
    clr.hidden = !band.locked;
    const a = band.v0 === -Infinity ? 0 : lowerIdx(band.v0), b = band.v1 === Infinity ? n : upperIdx(band.v1);
    const cnt = Math.max(0, b - a);
    if (rv) rv.textContent = cnt ? `${fmt(sv[a])} – ${fmt(sv[b - 1])}${unit ? ' ' + unit : ''} · ${cnt.toLocaleString('zh-CN')} 格（${(cnt / n * 100).toFixed(cnt / n < 0.1 ? 1 : 0)}%）` : '区间内没有格子';
    if (!raf) raf = requestAnimationFrame(() => {
      raf = 0; if (!band || band.v0 == null) return;
      const a2 = band.v0 === -Infinity ? 0 : lowerIdx(band.v0), b2 = band.v1 === Infinity ? n : upperIdx(band.v1);
      const set = new Set(); for (let k = a2; k < b2; k++) set.add(order[k]);
      APP.map.highlight = set; APP.map.redraw();
    });
  };
  const set = (v0, v1, locked) => {
    if (!band || band.cat) band = { prevHL: band?.prevHL ?? APP.map.highlight };
    if (v0 > v1) [v0, v1] = [v1, v0];
    Object.assign(band, { v0, v1, locked });
    el.querySelectorAll('.lg-qb button').forEach((b) => b.classList.remove('on'));
    paint();
    if (locked) APP.urlState?.schedule?.('state');
  };
  const tAt = (e) => { const r = box.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  // 拖动：按在滑块上 = 移动该端；按在空白处 = 新拉一段区间
  let drag = null; // { edge: 0|1 } 或 { from: t }
  box.addEventListener('pointerdown', (e) => {
    e.preventDefault(); try { box.setPointerCapture(e.pointerId); } catch { /* 合成事件或指针已结束 */ }
    const hd = e.target.closest('.lg-h');
    if (hd && band?.locked) { drag = { edge: hd.classList.contains('lg-h0') ? 0 : 1 }; return; }
    const t = tAt(e); drag = { from: t }; set(vAtT(Math.max(0, t - 0.01)), vAtT(Math.min(1, t + 0.01)), true);
  });
  box.addEventListener('pointermove', (e) => {
    const t = tAt(e);
    if (drag?.edge === 0) set(vAtT(t), band.v1, true);
    else if (drag?.edge === 1) set(band.v0, vAtT(t), true);
    else if (drag) set(vAtT(Math.min(drag.from, t)), vAtT(Math.max(drag.from, t)), true);
    else if (e.pointerType === 'mouse' && !band?.locked) set(vAtT(Math.max(0, t - 0.08)), vAtT(Math.min(1, t + 0.08)), false);
  });
  const up = () => {
    if (drag && !('edge' in drag) && band) { // 只是点了一下：展开成 ±7% 的一段
      const t0 = band.v0 === -Infinity ? 0 : tOf(band.v0), t1 = band.v1 === Infinity ? 1 : tOf(band.v1);
      if (t1 - t0 < 0.03) set(vAtT(Math.max(0, t0 - 0.07)), vAtT(Math.min(1, t1 + 0.07)), true);
    }
    drag = null;
  };
  box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
  box.addEventListener('pointerleave', () => { if (!drag && band && !band.locked) clearBand(); });
  clr.onclick = () => { clearBand(); APP.urlState?.schedule?.('state'); };
  // 快捷按钮：按格子数的分位（同值的格子一起计入）
  if (qb) qb.onclick = (e) => {
    const b = e.target.closest('button[data-q]'); if (!b || !n) return;
    if (b.dataset.q === 'all') { clearBand(); APP.urlState?.schedule?.('state'); return; }
    if (b.dataset.q === 'top') set(sv[Math.min(n - 1, Math.floor(n * 0.9))], Infinity, true);
    else set(-Infinity, sv[Math.max(0, Math.ceil(n * 0.1) - 1)], true);
    b.classList.add('on');
  };
  RANGE = { lens: APP.state.lens?.id, n, set, clear: () => clearBand(), get: () => (band && band.locked && band.v0 != null ? [band.v0, band.v1] : null) };
  // 分享链接里的区间：图例画好后再套用（地址解析可能早于图例渲染）
  if (PENDING_RANGE && PENDING_RANGE.lens === APP.state.lens?.id) { const [v0, v1] = PENDING_RANGE.v; PENDING_RANGE = null; set(v0, v1, true); }
}
// 供 urlstate 读写：当前区间（数值）
export function getRange() { return RANGE?.get() || null; }
export function setRange(v0, v1) { PENDING_RANGE = { lens: APP.state.lens?.id, v: [v0, v1] }; if (RANGE && RANGE.n && RANGE.lens === APP.state.lens?.id) { PENDING_RANGE = null; RANGE.set(v0, v1, true); } }
function clearBand(silent) {
  if (!band) return;
  const prev = band.prevHL; band = null;
  APP.map.highlight = prev && prev.size ? prev : null; APP.map.redraw();
  if (!silent) { const bb = $('#legend .lg-bandbox'); if (bb) bb.style.display = 'none'; const c = $('#legend .lg-clear'); if (c) c.hidden = true; $('#legend .lg-cat.on')?.classList.remove('on'); document.querySelectorAll('#legend .lg-h').forEach((h) => { h.hidden = true; }); document.querySelectorAll('#legend .lg-qb button.on').forEach((b) => b.classList.remove('on')); const rv = $('#legend .lg-rv'); if (rv) rv.textContent = '拖动直方图选区间，或用右侧快捷按钮'; }
}
function bindLegend() {
  const el = $('#legend');
  el.addEventListener('click', (e) => {
    if (e.target.closest('.lg-x')) { clearBand(); APP.setLens(lensById(TERRAIN_ID)); return; }
    const info = e.target.closest('.lg-info');
    if (info) { const on = !el.classList.contains('more-open'); el.classList.toggle('more-open', on); el.classList.toggle('expanded', on); info.setAttribute('aria-expanded', on); return; }
    if (e.target.closest('.lg-head') && !e.target.closest('button') && el.classList.contains('lg-terrain')) { el.querySelector('.lg-info')?.click(); return; }
    if (e.target.closest('.lg-head') && !e.target.closest('button') && window.innerWidth <= 720) { el.classList.toggle('compact'); return; }
    const cat = e.target.closest('button.lg-cat');
    if (cat) {
      if (cat.classList.contains('on')) { clearBand(); return; }
      clearBand(true); el.querySelectorAll('.lg-cat.on').forEach((b) => b.classList.remove('on')); cat.classList.add('on');
      const c = cat.dataset.c, fill = APP.map.fill, set = new Set();
      for (let i = 0; i < fill.length; i++) if (fill[i] === c) set.add(i);
      band = { prevHL: APP.map.highlight, locked: true, cat: c };
      APP.map.highlight = set; APP.map.redraw();
    }
  });
}

// ======================================================================
// 键盘：L / Shift+L 循环视角，R 资源
// ======================================================================
function cycleLens(dir) {
  const list = [lensById(TERRAIN_ID), ...lensGroups().flatMap((g) => g.lenses).filter((L) => L.id !== TERRAIN_ID)].filter(Boolean);
  const k = list.findIndex((L) => L.id === APP.state.lens?.id);
  APP.setLens(list[(k + dir + list.length) % list.length]);
}
function onKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (!$('#modal').classList.contains('hidden') || $('#help-splash')) return;
  if (e.key === 'l' || e.key === 'L') { e.preventDefault(); cycleLens(e.shiftKey ? -1 : 1); }
  else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); toggleResources(); }
}

// ======================================================================
export async function install(app) {
  // 图例区间写进地址：band=<下限>,<上限>（数值；空 = 不设边界）
  const num = (v) => (v === -Infinity || v === Infinity ? '' : String(+Number(v).toPrecision(6)));
  app.urlExtras.push({
    serialize: () => { const r = getRange(); return r ? 'band=' + num(r[0]) + ',' + num(r[1]) : null; },
    apply: (s) => { if (s.band == null) return; const [a, b] = String(s.band).split(','); const v0 = a === '' || a == null ? -Infinity : +a, v1 = b === '' || b == null ? Infinity : +b; if (!isNaN(v0) && !isNaN(v1)) setRange(v0, v1); },
  });
  APP = app; STORE = app.store;
  if (!document.querySelector('link[href="css/toolbar.css"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/toolbar.css'; document.head.appendChild(l); }
  if (!STORE.layers.civ && STORE.has('civ')) { try { await STORE.layer('civ'); } catch (e) { console.warn('toolbar: civ', e); } }
  app.renderLegend = renderLegend;
  app.openLensPicker = (v) => openPicker(v);
  app.closeToolbarPops = closeAll;
  app.syncToolbar = sync;
  app.toggleResources = toggleResources;
  app.cycleLens = cycleLens;
  app.lensGroups = lensGroups;
  app.onLensBarRebuild.push(() => sync());
  if (Array.isArray(app.mapLayers?.onChange)) app.mapLayers.onChange.push(() => sync()); // overlays 模块：图层开关变化（含 R 键）
  renderChips();
  bindLegend();
  $('#dock').addEventListener('click', (e) => {
    const b = e.target.closest('.dk-btn'); if (!b) return;
    if (b.dataset.lens) { const L = lensById(b.dataset.lens); if (L) { closeAll(); APP.setLens(L); } }
    else if (b.dataset.act === 'res') toggleResources();
    else if (b.dataset.act === 'layers') { if (pops.layers) closePop('layers'); else openLayers(); }
    else if (b.dataset.act === 'pick') { if (pops.picker) closePop('picker'); else openPicker(); }
  });
  // 点外面关闭浮层
  document.addEventListener('pointerdown', (e) => {
    if (pops.report && !pops.report.el.contains(e.target) && !e.target.closest('.ychip')) closePop('report');
    for (const k of ['picker', 'layers']) if (pops[k] && !pops[k].el.contains(e.target) && !e.target.closest('#dock')) closePop(k);
  });
  // 打开弹窗（百科 / 快捷键 / 城市列表）时收起浮层
  const modal = $('#modal'); new MutationObserver(() => { if (!modal.classList.contains('hidden')) closeAll(); }).observe(modal, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', () => { closePop('report'); for (const k of ['picker', 'layers']) if (pops[k]) placePop(pops[k].el); });
  app.addEscLayer?.(30, () => !!pops.report, () => closePop('report'));
  app.addEscLayer?.(40, () => !!pops.picker, () => closePop('picker'));
  app.addEscLayer?.(50, () => !!pops.layers, () => closePop('layers'));
  app.addEscLayer?.(90, () => !!band?.locked, () => clearBand());
  document.addEventListener('keydown', onKey);
  sync();
}
