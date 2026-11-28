import { noFaith, prefs, isReligionLens } from './prefs.js';
import { store } from './store.js';
import { HexMap } from './map.js?v=2.0.1';
import { fmt, pct } from './scales.js';
import { LENSES, numericLens, bindStore } from './lenses.js';

const ASSET_VER = new URL(import.meta.url).search;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const state = { lens: null, map: null, panelHex: -1 };
// 按顺序安装的功能模块（web/js/<name>.js）
const MODULES = ['tiles', 'civlenses', 'overlays', 'atmosphere', 'banners', 'cityview', 'provview', 'settler', 'corridor', 'atlas', 'advisors', 'explorer', 'rankings', 'sandbox', 'daily', 'help', 'toolbar', 'minimap', 'southsea', 'urlstate'];
const mods = {};
const FOLD = new Set(['城市', '探索', '排行']);
const TOP_ICONS = { 顾问: '🏛', 城市: '🏙', 探索: '🧭', 省份: '🗺', 沙盘: '🏛️', 纵览: '📏', 玩法: '🎯' };
let drawer = null; // 当前打开的左侧抽屉 {name, close}
// 模块共享的应用接口
export const app = {
  assetVer: ASSET_VER,    // 入口版本号查询串（如 ?v=2.0.1），透传给子模块与 CSS 避免缓存版本撕裂
  urlExtras: [],          // [{ serialize() → 'k=v' | ['k=v'] | null, apply(parsed, {initial}) }] 地址栏参数扩展（urlstate.js）
  lensFactories: [],      // [(id) → Lens | null | Promise] 按 id 现建视角（分享链接里的 rank:… 等）
  async lensFactory(id) { for (const f of this.lensFactories) { const L = await f(id); if (L) return L; } return null; },
  announce(t) { const el = document.getElementById('sr-live'); if (!el) return; el.textContent = ''; setTimeout(() => { el.textContent = t; }, 30); }, // 屏幕阅读器播报（aria-live）
  prefs,                  // 显示偏好（prefs.js）：religion 等
  store, state, LENSES, numericLens, mods,
  get map() { return state.map; },
  setLens: (...a) => setLens(...a), focusPlace: (...a) => focusPlace(...a), showHexPanel: (...a) => showHexPanel(...a),
  rebuildLensBar: () => buildLensBar(),
  panelSections: [],      // [(i, store) => html|''] 追加到格子面板
  onHexClick: [],         // [(i) => bool] 返回 true 表示已处理（如打开城市视图）
  onLensChange: [],       // [(L, res) => void] 视角切换完成（图例已渲染）后调用
  onLensBarRebuild: [],   // [() => void] 视角列表变化（模块增删视角后调用 app.rebuildLensBar()）
  renderLegend: null,     // (L, res, el) => void；toolbar 模块提供新样式图例，缺省用下面的简易图例
  // Esc 栈：{order, isOpen() → bool, close()}；order 越小越先关（见 onEsc 里的内置层顺序）
  escLayers: [],
  addEscLayer(order, isOpen, close) { this.escLayers.push({ order, isOpen, close }); this.escLayers.sort((a, b) => a.order - b.order); },
  // 顶栏按钮（顾问 / 城市 / 探索 等模块调用）：插在「分享」之前；窄屏只显示图标
  topButtons: (label, title, onclick, ic) => {
    // 兼容把图标写进 label 的调用（如「🏙️ 城市」）：拆成图标 + 文字
    const m = /^(\p{Extended_Pictographic}️?)\s*(.+)$/u.exec(label || '');
    if (m) { ic = ic || m[1]; label = m[2]; }
    const b = document.createElement('button'); b.className = 'topbtn'; b.title = title || label; b.setAttribute('aria-label', label); b.onclick = onclick;
    const icon = ic || TOP_ICONS[label] || '◆';
    b.innerHTML = `<span class="tb-ic" aria-hidden="true">${esc(icon)}</span><span class="tb-l">${esc(label)}</span>`;
    // 原作顶栏只有一个「顾问」按钮：「城市」「探索」收进顾问团的选择条（app.councilExtras）；没有顾问模块时再放回顶栏
    if (FOLD.has(label)) { app.councilExtras.push({ label, title: title || label, icon, onclick, btn: b }); return b; }
    document.querySelector('.top-actions').insertBefore(b, document.querySelector('#btn-share')); return b;
  },
  councilExtras: [],      // [{label, title, icon, onclick}] 收进顾问团选择条的入口（城市名录、数据探索器）
  openPanel(html) { $('#panel-body').innerHTML = html; $('#panel').classList.remove('hidden'); state.panelHex = -1; },
  openModal(html) { $('#modal-body').innerHTML = html; $('#modal').classList.remove('hidden'); return $('#modal-body'); },
  closeModal() { $('#modal').classList.add('hidden'); },
  closePanel() { closePanel(); },
  // 左侧抽屉（顾问 / 探索）互斥：打开一个时关掉另一个
  claimDrawer(name, close) { if (drawer && drawer.name !== name) { const d = drawer; drawer = null; try { d.close(); } catch (e) { console.warn(e); } } drawer = { name, close }; },
  releaseDrawer(name) { if (drawer?.name === name) drawer = null; },
};

async function boot() {
  await store.init();
  bindStore(store);
  // 尚未被精选视角覆盖的数值字段：自动生成视角（按图层分组）
  const covered = new Set(LENSES.flatMap((L) => L.covers || []));
  for (const m of store.manifest.layers) for (const f of m.fields) {
    if (f.type !== 'number' || covered.has(m.id + '.' + f.key)) continue;
    const L = numericLens({ id: `auto:${m.id}.${f.key}`, group: m.title, label: f.label, layer: m.id, field: f.key, desc: f.desc });
    L._store = store; L.auto = true; LENSES.push(L);
  }
  const map = new HexMap($('#map'), store.grid);
  state.map = map;
  const g = store.grid;
  const provOf = (i) => (i < 0 || g.county[i] < 0 ? -1 : store.counties[g.county[i]].prov);
  const cityOf = (i) => (i < 0 || g.county[i] < 0 ? -1 : store.counties[g.county[i]].city);
  map.borderSets = [
    { id: 'city', test: (i, j) => g.county[i] >= 0 && (j < 0 || cityOf(i) !== cityOf(j)) && provOf(i) === provOf(j), color: 'rgba(255,240,200,0.28)', width: (px) => (px > 10 ? 1 : 0.6), minPx: 4 },
    { id: 'prov', test: (i, j) => (g.county[i] >= 0 || (j >= 0 && g.county[j] >= 0)) && provOf(i) !== provOf(j), color: 'rgba(245,210,122,0.85)', width: (px) => (px > 10 ? 2.4 : 1.3) },
  ];
  map.onHover = onHover; map.onClick = onClick;
  // 功能模块：每个模块 export async function install(app)，各自只改自己的文件
  for (const name of MODULES) {
    try { const mod = await import(`./${name}.js${ASSET_VER}`); mods[name] = mod; if (mod.install) await mod.install(app); }
    catch (e) { console.warn('module', name, 'failed', e); }
  }
  // 宗教相关视角默认隐藏（prefs.religion；「图层」里可打开）
  if (!prefs.religion) for (const L of LENSES) if (isReligionLens(L)) L.available = () => false;
  if (!app.openAdvisors) for (const x of app.councilExtras) document.querySelector('.top-actions').insertBefore(x.btn, document.querySelector('#btn-share'));
  buildLensBar();
  bindUI();
  await setLens(LENSES.find((l) => l.default && l.available()) || LENSES.find((l) => l.available()));
  $('#loading').classList.add('hidden');
  window.__app = app; // 调试
}

// ---------- 视角 ----------
// 横向视角栏已移除：视角由 toolbar 模块的右下角工具条与「视角」选择卡负责。
// buildLensBar 只通知订阅者（toolbar 重建快捷按钮 / 选择卡）。
function buildLensBar() { for (const f of app.onLensBarRebuild) { try { f(); } catch (e) { console.warn(e); } } }
function markLens(L) { document.body.dataset.lens = L?.id || ''; for (const f of app.onLensBarRebuild) { try { f(L); } catch (e) { console.warn(e); } } }
let lensSeq = 0;
async function setLens(L) {
  if (!L) return;
  const seq = ++lensSeq;
  const prev = state.lensShown;
  state.lens = L;
  state.lensRes = null; $('#tooltip')?.classList.add('hidden'); // 载入期间不显示旧视角的 tooltip
  $('#legend .lens-err')?.remove();
  markLens(L);
  document.body.classList.add('lens-loading');
  try { await Promise.all((L.layers || []).map((id) => store.layer(id))); }
  catch (e) {
    console.warn('lens load failed', L.id, e);
    if (seq !== lensSeq) return;
    // 回到上一个视角，并在图例里给出重试
    state.lens = prev || null; if (prev) { markLens(prev); state.lensRes = state.lensShownRes; }
    const el = $('#legend');
    el.insertAdjacentHTML('afterbegin', `<div class="lens-err">「${esc(L.label)}」载入失败（网络错误）。<button class="link" type="button">点此重试</button></div>`);
    el.querySelector('.lens-err button').onclick = () => setLens(L);
    return;
  }
  finally { if (seq === lensSeq) document.body.classList.remove('lens-loading'); }
  if (seq !== lensSeq) return; // 期间又切了别的视角
  const map = state.map, N = store.grid.count;
  const res = L.compute(store); // {values?, color(i), legend, tooltip(i), legendExtra?}
  state.lensRes = res; state.lensShown = L; state.lensShownRes = res;
  for (let i = 0; i < N; i++) map.fill[i] = res.color(i);
  map.overlays = res.overlays || [];
  renderLegend(L, res);
  map.redraw();
  for (const f of app.onLensChange) { try { f(L, res); } catch (e) { console.warn(e); } }
  app.announce(`视角：${L.label}${L.desc ? '。' + L.desc : ''}`);
}
function renderLegend(L, res) {
  const el = $('#legend');
  if (app.renderLegend) { try { app.renderLegend(L, res, el); return; } catch (e) { console.warn('legend', e); } }
  let body = '';
  if (res.legend?.type === 'scale') {
    const s = res.legend.scale;
    body = `<div class="bar" style="background:linear-gradient(90deg,${s.pal.join(',')})"></div><div class="ticks">${(res.legend.ticks || s.ticks).map((t) => `<span>${fmt(t)}</span>`).join('')}</div><div class="nd"><i class="sw" style="background:${mods.civlenses?.NODATA || '#2a2f36'}"></i>无数据 / 不在统计口径内</div>`;
  } else if (res.legend?.type === 'cats' && res.legend.items?.length) {
    body = `<div class="cats">${res.legend.items.map(([c, n]) => `<span><i class="sw" style="background:${c}"></i>${n}</span>`).join('')}</div>`;
  }
  // 精选视角自带 legendExtra（分项切换 + 年份/分辨率/来源），此时不再重复列出发布方
  let tail = '';
  if (res.legendExtra) tail = `<div class="lx">${res.legendExtra}</div>`;
  else {
    const src = (L.layers || []).map((id) => store.meta(id)).filter(Boolean).flatMap((m) => m.sources.map((s) => s.publisher || s.name)).filter((v, i, a) => a.indexOf(v) === i).slice(0, 4).join('、');
    tail = `${L.desc ? `<div class="src">${esc(L.desc)}</div>` : ''}${src ? `<div class="src">来源：${esc(src)}</div>` : ''}`;
  }
  el.innerHTML = `<div class="lt">${esc(L.label)}${res.legend?.unit ? ` <small>（${esc(res.legend.unit)}）</small>` : ''}</div>${body}${tail}`;
}

// ---------- 交互 ----------
function onHover(i, e) {
  const tt = $('#tooltip');
  if (i < 0 || !e || e.pointerType === 'touch') { tt.classList.add('hidden'); return; }
  const c = store.countyOfHex(i);
  let lensLine = '';
  try { lensLine = state.lensRes?.tooltip ? state.lensRes.tooltip(i) : ''; } catch (err) { console.warn(err); }
  if (!c && !lensLine) { tt.classList.add('hidden'); return; }
  tt.innerHTML = `${c ? `<div class="t">${esc(c.name)}</div><div class="m">${esc(store.provName(c.prov))} · ${esc(store.cityName(c.city))}</div>` : ''}${lensLine ? `<div>${lensLine}</div>` : ''}`;
  tt.classList.remove('hidden');
  const r = $('#stage').getBoundingClientRect();
  const tw = tt.offsetWidth || 280, th = tt.offsetHeight || 120;
  let x = e.clientX - r.left + 14, y = e.clientY - r.top + 14;
  if (x + tw > r.width - 4) x = Math.max(4, e.clientX - r.left - tw - 10);
  if (y + th > r.height - 4) y = Math.max(4, e.clientY - r.top - th - 10);
  tt.style.left = x + 'px'; tt.style.top = y + 'px';
}
function onClick(i) {
  const map = state.map;
  map.selected = i; map.requestFrame(); // 选中框画在缓存之上，不必重建
  if (i < 0 || !store.countyOfHex(i)) { closePanel(); return; }
  for (const h of app.onHexClick) { try { if (h(i)) return; } catch (e) { console.warn(e); } }
  showHexPanel(i);
}
function closePanel() {
  $('#panel').classList.add('hidden'); state.panelHex = -1;
  if (state.map && state.map.selected >= 0) { state.map.selected = -1; state.map.requestFrame(); }
}

// ---------- 格子面板 ----------
// 每个领域挑几项关键字段；其余字段在「全部字段」里。未载入的图层在展开时才下载。
const DOMAINS = [
  ['population', ['pop', 'density', 'urbanRate', 'growth1020', 'share65p', 'share0_14']],
  ['economy', ['gdp', 'gdpDensity', 'gdpPrimary', 'gdpSecondary', 'gdpTertiary']],
  ['livelihood', ['income', 'incomeRes', 'avgWage', 'doctorsPer1k', 'healthRes', 'bedsPer1k', 'lifeExp', 'amenityIndex']],
  ['census', ['collegePer100k', 'avgYears15', 'eduRes', 'minorityShare', 'topMinorityIdx', 'ethRes', 'tertiaryShare']],
  ['agriculture', ['grain', 'rice', 'wheat', 'maize', 'topCrop', 'pigs', 'cattle', 'sheep']],
  ['energy', ['capTotalMW', 'dominantFuel', 'genEstGWh', 'coalOutputEst', 'gasOutputEst', 'windTurbines']],
  ['mining', ['mineralSites', 'majorSites', 'processingPlants', 'mineralScore']],
  ['transport', ['expresswayKm', 'hsrKm', 'hsrStations', 'airportPax', 'portCargo', 'distHsrStationKm', 'accessIndex']],
  ['science', ['univCount', 'univDoubleFirst', 'casInstitutes', 'keyLabs', 'rdModel', 'natureIndexShare']],
  ['culture', ['whs', 'wenbao', 'a5', 'museums', 'museum1', 'ich', 'historicCity']],
  ['religion', ['sites', 'dominant', 'keySites', 'believersEst']],
  ['hazards', ['riskTotal', 'riskMain', 'eqMaxMag', 'tcPerYear', 'floodFrac100', 'pm25_2021', 'tAnn', 'precip', 'koppen']],
  ['cities', ['cityTier', 'listedA', 'devZones', 'clusters']],
  ['terrain', ['elevMean', 'elevRange', 'slopeMean', 'lcTree', 'lcCrop', 'lcBuilt', 'riverName', 'lakeName']],
];
const openDomains = new Set(['population', 'economy']);
const NOSTATS = new Set([710000, 810000, 820000]); // 台湾、香港、澳门：大陆统计不含
const TAP = matchMedia('(hover: none)').matches ? '点按' : '悬停';
const HAZ_ZH = { quake: '地震', typhoon: '台风', flood: '洪水', drought: '干旱', landslide: '滑坡', dust: '沙尘' };
const YIELDS = [['food', '食物', '🌾'], ['production', '生产力', '⚙️'], ['gold', '金币', '🪙'], ['science', '科技', '🧪'], ['culture', '文化', '🎭'], ['faith', '信仰', '🙏']];
const MODEL_RE = /摊分|估算|估计|模型|推导|建议|代理|折算|校准|格局|派生|合成|GLW|SPAM|IPF/;
const isEst = (f) => MODEL_RE.test((f.label + (f.desc || '')).replace(/(县治所|治所)代理/g, '')); // 「否则县治所代理」只是定位方式，不是估算值
const isProv = (f) => /^省级/.test(f.desc || ''); // 全国各格都是省级值
// 编码字段的显式解码（desc 里没把每个值写全，或带空格）
const CODE_LABELS = {
  'cities.cityTier': { 6: '一线', 5: '新一线', 4: '二线', 3: '三线', 2: '四线', 1: '五线', 0.5: '未分级' },
  'census.autonomousLevel': { 0: '无', 1: '自治县/旗', 2: '自治州', 3: '自治区' },
  'transport.harbor': { 0: '无', 1: '其他港口（仅见于 NGA 世界港口索引）', 2: '内河主要港口', 3: '沿海主要港口' },
};

// 从 unit/desc 里解析「2=地级市直报, 1=省级」之类的编码说明
const codeCache = new Map();
function codeMap(layerId, f) {
  const k = layerId + '.' + f.key;
  if (!codeCache.has(k)) {
    const m = new Map(); const txt = `${f.unit || ''}；${f.desc || ''}`;
    for (const [, n, lab] of txt.matchAll(/(\d+(?:\.\d+)?)\s*=\s*([^,，;；=\s]+(?:（[^）]*）)?[^,，;；=\s\d]*)/g)) if (!m.has(+n)) m.set(+n, lab.replace(/[。.]$/, ''));
    codeCache.set(k, m);
  }
  return codeCache.get(k);
}
function fmtField(layerId, f, v) {
  const L = store.layers[layerId];
  if (f.key === 'dominantFuel') return mods.civlenses?.FUEL?.[v]?.[0] || String(v);
  if (f.key === 'riskMain') return HAZ_ZH[v] || String(v);
  if (f.key === 'topCrop') return L?.civ?.cropCodes?.[v] || String(v);
  if (f.key === 'topMinorityIdx' || f.key === 'autonomousEthnicIdx') return L?.civ?.ethnicList?.[v] || String(v);
  if (typeof v === 'string') return esc(v);
  const cl = CODE_LABELS[layerId + '.' + f.key]; if (cl && cl[v] != null) return esc(cl[v]);
  if (f.unit === '年') return String(v); // 年份不加千分位
  if (/Res$/.test(f.key) || f.key === 'dominant' || f.key === 'autonomousLevel' || f.key === 'harbor' || f.key === 'cityTier') {
    const lab = codeMap(layerId, f).get(v); if (lab) return esc(lab);
  }
  if (f.unit === '比例') return pct(v);
  if (f.unit === '0/1') return v ? '是' : '否';
  if (f.unit === '0–1' || f.unit === '0-1') return v.toFixed(2);
  if (/^\d+\s*[–-]\s*\d+$/.test(f.unit || '')) return `${fmt(v)} <small class="muted">（${esc(f.unit)}）</small>`;
  return fmt(v, f.unit && !/^(类别|code|id|adcode)$/.test(f.unit) ? f.unit : '');
}
function row(layerId, f, v, inKey) {
  const isRes = /Res$/.test(f.key); // 分辨率编码列：紧跟在对应字段后
  const est = !isRes && isEst(f), prov = !isRes && isProv(f);
  return `<span class="k" title="${esc(f.label + '：' + (f.desc || ''))}">${isRes && inKey ? '<span class="muted">↳ 数据分辨率</span>' : esc(f.label)}${prov ? '<i class="est prov" title="省级值：本省所有格相同，不是本地数字">省</i>' : ''}${est ? '<i class="est" title="含模型 / 估算 / 摊分，见字段说明">估</i>' : ''}</span><span class="v">${fmtField(layerId, f, v)}</span>`;
}
function domainHtml(id, keys, i) {
  const m = store.meta(id); if (!m) return '';
  const L = store.layers[id], open = openDomains.has(id);
  let inner;
  if (!L) inner = `<div class="pn-load">${open ? '载入中…' : '展开后载入本领域数据'}</div>`;
  else {
    const fm = new Map(m.fields.map((f) => [f.key, f]));
    const key = keys.map((k) => fm.get(k)).filter((f) => f && L.hex[f.key] && L.hex[f.key][i] != null);
    const shown = new Set(key.map((f) => f.key));
    const rest = m.fields.filter((f) => !shown.has(f.key) && L.hex[f.key] && L.hex[f.key][i] != null && f.type === 'number');
    const pubs = m.sources.map((s) => s.publisher || s.name).filter((v, k, a) => a.indexOf(v) === k);
    // 只列图层整体来源（不一定是本格数值的出处）；各省/市具体出处见方法说明
    const srcTxt = pubs.length > 2 ? `图层综合来源共 ${pubs.length} 家` : pubs.length ? `来源：${esc(pubs.join('、'))}` : '';
    inner = (key.length ? `<div class="kv">${key.map((f) => row(id, f, L.hex[f.key][i], true)).join('')}</div>` : '<div class="pn-load">本格无此领域数据</div>')
      + (rest.length ? `<details class="pn-all"><summary>全部字段（${rest.length}）</summary><div class="kv">${rest.map((f) => row(id, f, L.hex[f.key][i])).join('')}</div></details>` : '')
      + (key.length || rest.length ? `<div class="pn-src">${esc(m.year || '')}${srcTxt ? ' · ' + srcTxt : ''} · <span class="link" data-doc="${esc(id)}">方法说明</span></div>` : '');
  }
  return `<details class="pn-dom" data-layer="${esc(id)}"${open ? ' open' : ''}><summary>${esc(m.title.replace(/（.*$/, ''))}</summary>${inner}</details>`;
}
function civHtml(i) {
  const civ = store.layers.civ; if (!civ) return '';
  const H = civ.hex, CL = mods.civlenses || {};
  const total = civ.nation?.yields || {};
  const ys = YIELDS.filter(([k]) => noFaith(k)).map(([k, n, ic]) => {
    const v = H[k]?.[i]; const share = v != null && total[k] ? v / total[k] : null;
    return `<div class="pn-y" title="${esc(n)}：${esc(civ.nation?.pointMeaning?.[k] || '')}"><span class="ic">${ic}</span><b>${v == null ? '—' : fmt(v)}</b><small>${n}${share != null ? `<br>占全国 ${share >= 0.001 ? pct(share, share < 0.01 ? 2 : 1) : '&lt;0.1%'}` : ''}</small></div>`;
  }).join('');
  const t = H.terrain?.[i], rel = H.relief?.[i], feat = H.feature?.[i];
  const tname = [CL.TERRAIN?.[t]?.[0] || t, rel && rel !== 'flat' ? CL.RELIEF?.[rel] || rel : '', feat && feat !== 'none' ? CL.FEATURE?.[feat] || feat : ''].filter(Boolean).join(' · ');
  const T = store.layers.terrain?.hex || {};
  const terr = [];
  if (T.elevMean?.[i] != null) terr.push(`海拔 ${fmt(T.elevMean[i], 'm')}`);
  if (T.riverName?.[i]) terr.push(`河流：${esc(T.riverName[i])}`); else if (T.river?.[i]) terr.push('有河流');
  if (T.lakeName?.[i]) terr.push(`湖泊：${esc(T.lakeName[i])}`);
  const r = H.resource?.[i], ri = r ? civ.resources?.[r] : null;
  const res = r ? `<span class="chip res-${esc(ri?.class || '')}" title="${esc(ri?.rule || '')}">${CL.RES_EMOJI?.[r] || '◆'} ${esc(ri?.label || r)} <small>${esc(CL.RES_CLASS?.[ri?.class]?.[0] || '')}</small></span>` : '';
  const wids = civ.wondersByHex?.[i] || [];
  const wmap = state.wonderById || (state.wonderById = new Map((civ.wonders || []).map((w) => [w.id, w])));
  const wonders = wids.map((id) => wmap.get(id)).filter(Boolean).map((w) => `<span class="chip gold" title="${esc(w.rule || '')}${w.metric ? ` · ${esc(w.metric)} ${w.value ?? ''}${esc(w.unit || '')}` : ''}">★ ${esc(w.name)}</span>`).join('');
  const ys0 = H.yieldScore?.[i];
  const allNull = YIELDS.every(([k]) => H[k]?.[i] == null);
  const cty = store.countyOfHex(i), ns = cty && NOSTATS.has(cty.prov);
  const yHtml = allNull
    ? `<div class="pn-note">${ns ? '台湾省、香港、澳门暂无可比统计数据，本格产出未计算（不是零）。人口为 WorldPop 栅格或港澳普查值。' : '本格没有产出数据。'}</div>`
    : `<div class="pn-yields">${ys}</div>
    ${ns ? '<div class="pn-note warn">本格主体属港澳，但格内含部分大陆土地：产出与经济数值只来自格内大陆一侧（深圳 / 珠海）的摊分，不是港澳的数字。</div>' : ''}
    ${ys0 != null ? `<div class="pn-note">综合产出 ${fmt(ys0)} 倍全国格均值。点数由真实数据换算（${TAP}产出格看换算），省级统计按规则摊到格。</div>` : ''}`;
  return `<h3>文明产出 <small>本格 · 全国 = 各 100,000 点</small></h3>${yHtml}
    <h3>地形与资源</h3><div class="pn-terr"><b>${esc(tname || '—')}</b>${terr.length ? ` <span class="muted">· ${terr.join(' · ')}</span>` : ''}</div>
    ${res || wonders ? `<div class="pn-chips">${res}${wonders}</div>` : ''}`;
}
export function showHexPanel(i) {
  const c = store.countyOfHex(i); if (!c) return;
  const body = $('#panel-body'), same = state.panelHex === i, scroll = $('#panel').scrollTop;
  state.panelHex = i;
  const sections = app.panelSections.map((f) => { try { return f(i, store) || ''; } catch (e) { console.warn(e); return ''; } }).join('');
  const pn = store.provName(c.prov), cn = store.cityName(c.city);
  const unit = c.adcode === c.prov ? '省域' : c.adcode === c.city ? '市域' : NOSTATS.has(c.prov) ? '地区' : '县域';
  const place = [pn !== c.name ? pn : '', cn && cn !== pn && cn !== c.name ? cn : ''].filter(Boolean);
  body.innerHTML = `<h2><small class="pn-pre">本格 · 主要属于</small>${esc(c.name)}</h2><div class="sub">${place.map(esc).join(' · ')}${place.length ? ' · ' : ''}${unit}约 ${fmt(c.areaKm2)} km² · 本格 #${i}（约 541 km²）</div>
    ${civHtml(i)}${sections}
    <h3>关键数据 <small>按领域 · 点开展开</small></h3>
    <div class="pn-note">以下是本格的值，不是${unit}合计（格可能跨越相邻区县，点要素按格计）。许多统计只到县、地市或省一级，按面积、人口等权重摊到格；带「省」的字段全省同值，带「估」的字段含模型或估算（${TAP}字段名看口径）。</div>
    ${DOMAINS.map(([id, keys]) => domainHtml(id, keys, i)).join('')}`;
  $('#panel').classList.remove('hidden');
  if (same) $('#panel').scrollTop = scroll;
  else keepVisible(i);
  // 已展开但未载入的领域：载入后重绘
  const need = DOMAINS.filter(([id]) => openDomains.has(id) && store.has(id) && !store.layers[id]).map(([id]) => id);
  if (need.length) Promise.all(need.map((id) => store.layer(id).catch((e) => console.warn(e)))).then(() => { if (state.panelHex === i) showHexPanel(i); });
}
// 手机上面板是底部抽屉：选中的格若被挡住，把地图往上挪到可见区中间
function keepVisible(i) {
  const m = state.map; if (!m || window.innerWidth > 720 || i < 0) return;
  const stage = $('#stage').getBoundingClientRect(), pan = $('#panel').getBoundingClientRect();
  const visH = Math.max(80, pan.top - stage.top);
  const [, sy] = m.w2s(m.cx[i], m.cy[i]);
  if (sy > 30 && sy < visH - 30) return;
  setTimeout(() => { const [, y2] = m.w2s(m.cx[i], m.cy[i]); m._touched = true; m.oy += (y2 - visH / 2) / m.k; m.requestFrame(); }, 0);
}
function bindPanel() {
  const body = $('#panel-body');
  body.addEventListener('toggle', (e) => {
    const d = e.target; if (!d.classList?.contains('pn-dom')) return;
    const id = d.dataset.layer;
    if (d.open) openDomains.add(id); else openDomains.delete(id);
    if (d.open && !store.layers[id]) { const i = state.panelHex; store.layer(id).then(() => { if (state.panelHex === i && i >= 0) showHexPanel(i); }).catch((err) => console.warn(err)); }
  }, true);
  body.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-doc]'); if (!t || !app.openHelp) return;
    await app.openHelp('methods');
    $(`#modal-body .doc-pick button[data-doc="${CSS.escape(t.dataset.doc)}"]`)?.click();
    const sel = $('#modal-body .doc-select'); if (sel && window.innerWidth <= 720) { sel.value = t.dataset.doc; sel.dispatchEvent(new Event('change')); }
  });
}

function onEsc(e) {
  if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
  const vis = (el) => el && !el.classList.contains('hidden');
  const pk = document.querySelector('.ex-picker');
  if (vis(pk) && pk.contains(e.target)) return; // 探索器的列选择框自己处理
  const done = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  // 顺序：引导页 → 弹窗（快捷键 / 百科 / 城市列表…，总在最上层）→ 搜索 → 模块登记的浮层（分享 20、产出报告 30、视角选择 40、图层 50…）
  //       → 探索器列选择 → 输入框失焦 → 左侧抽屉（顾问 / 探索）→ 右侧面板（城市 / 省 / 格）
  const sp = $('#help-splash'); if (sp) { sp.querySelector('.hs-go')?.click(); return done(); }
  if (vis($('#modal'))) { app.closeModal(); return done(); }
  if (vis($('#search-results'))) { $('#search-results').classList.add('hidden'); $('#search').blur(); return done(); }
  for (const l of app.escLayers) { let open = false; try { open = l.isOpen(); } catch { /* */ } if (open) { try { l.close(); } catch (err) { console.warn(err); } return done(); } }
  if (vis(pk)) { pk.classList.add('hidden'); return done(); }
  if ($('#more-lenses')) { $('#more-lenses').remove(); return done(); }
  const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) { t.blur(); return done(); }
  if (drawer) { const d = drawer; drawer = null; try { d.close(); } catch (err) { console.warn(err); } return done(); }
  if (vis($('#panel'))) { $('#panel-close').click(); return done(); }
}
// 触屏上 title 看不到：点按带说明的字段名 / 产出格 / 标签，弹出说明
function bindTapInfo() {
  const pop = document.createElement('div'); pop.id = 'tap-info'; pop.className = 'hidden'; document.body.appendChild(pop);
  document.addEventListener('click', (e) => {
    const t = e.target.closest('#panel .kv .k[title], #panel .pn-y[title], #panel .chip[title], #panel .est[title], .modal-card .cv-y[title], .modal-card .cv-crow[title], .modal-card .cv-r[title]');
    if (!t || !t.title.trim() || (!matchMedia('(hover: none)').matches && !t.classList.contains('est'))) { if (!e.target.closest('#tap-info')) pop.classList.add('hidden'); return; }
    pop.textContent = t.title; pop.classList.remove('hidden');
    const r = t.getBoundingClientRect(), w = Math.min(300, window.innerWidth - 16);
    pop.style.width = w + 'px'; pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
    const top = r.bottom + 6; pop.style.top = (top + 120 > window.innerHeight ? Math.max(8, r.top - 6 - pop.offsetHeight) : top) + 'px';
  });
  document.addEventListener('scroll', () => pop.classList.add('hidden'), true);
}

function bindUI() {
  window.addEventListener('keydown', onEsc, true);
  bindTapInfo();
  $('#panel-close').onclick = () => closePanel();
  $('#modal-close').onclick = () => app.closeModal();
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') app.closeModal(); });
  // 「?」= 快捷键，「百科」= 说明与来源（help 模块提供；这里只做兜底）
  $('#btn-help').onclick = () => (app.openShortcuts ? app.openShortcuts() : app.openHelp?.('about'));
  $('#btn-almanac').onclick = () => (app.openAlmanac ? app.openAlmanac() : app.openHelp?.('intro'));
  $('#btn-share').onclick = (e) => (app.share ? app.share(e.currentTarget) : shareFallback(e.currentTarget));
  bindPanel();
  document.querySelectorAll('#zoomctl button').forEach((b) => b.onclick = () => {
    const m = state.map; if (b.dataset.z === 'home') m.home(); else m.zoomAt(m.W / 2, m.H / 2, b.dataset.z === 'in' ? 1.5 : 1 / 1.5);
  });
  // 双击 / 双击触屏：以该点放大 2 倍
  $('#map').addEventListener('dblclick', (e) => { e.preventDefault(); const m = state.map; m._touched = true; m.zoomAt(e.offsetX, e.offsetY, 2); });
  // 回合：用清单里的真实数据年份
  const yr = (id) => (store.meta(id)?.year || '').match(/\d{4}/)?.[0];
  const gy = yr('economy'), cy = yr('census');
  if (gy) $('#turn').innerHTML = `回合 <b>${esc(gy)}</b> · 统计年鉴 ${esc(gy)}${cy ? ` / 七普 ${esc(cy)}` : ''}`;
  // 手机：顶栏横向滚动时左右渐隐提示
  const sc = $('.tb-scroll'), tb = $('#topbar');
  const fades = () => { tb.classList.toggle('fade-l', sc.scrollLeft > 4); tb.classList.toggle('fade-r', sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 4); };
  sc.addEventListener('scroll', fades, { passive: true }); window.addEventListener('resize', fades); setTimeout(fades, 300);
  bindSearch();
}

// ---------- 搜索：城市 / 省 / 县；结果经 app.focusPlace（模块可包装，如城市视图、省视图） ----------
function bindSearch() {
  const inp = $('#search'), dd = $('#search-results'), wrap = $('.search-wrap');
  const civCities = new Map((store.layers.civ?.cities || []).map((c) => [c.adcode, c]));
  const provPop = new Map((store.layers.civ?.provinces || []).map((p) => [p.adcode, p.pop?.value]));
  const cityList = Object.values(store.grid.cities);
  const provList = Object.entries(store.grid.provinces || {}).map(([ad, p]) => ({ adcode: +ad, name: p.name }));
  let hits = [], act = 0;
  const popS = (v) => (v ? fmt(v) : '');
  const KIND = { city: '城市', province: '省级', county: '县级', place: '地名' };
  // 拼音（90-bundle 生成「首字母|全拼」）：只在输入是字母时用，前缀匹配
  const PY = store.grid.py || {};
  const isAscii = (q) => /^[a-z]+$/i.test(q);
  const pyHit = (py, q) => !!py && py.split('|').some((x) => x.startsWith(q.toLowerCase()));
  const pyTier = (py, q) => { if (!py) return 3; const [ini, full] = py.split('|'); const l = q.toLowerCase(); return ini === l || full === l ? 0 : ini.startsWith(l) || full.startsWith(l) ? 1 : 3; };
  const muniAds = new Set(cityList.filter((c) => c.kind === 'municipality' && provList.some((p) => p.adcode === c.adcode)).map((c) => c.adcode)); // 直辖市、港澳：只列城市一条
  const provAsCity = new Set(cityList.filter((c) => c.kind === 'province').map((c) => c.adcode)); // 台湾省：只列省级一条 // 直辖市 / 港澳：省级与城市同码，只列城市一条
  // 不在网格上的地名：南海诸岛各群岛、钓鱼岛及其附属岛屿（southsea 图层）
  const PLACE_ALIAS = { 南海诸岛: ['南海', 'nanhai', 'nhzd'], 钓鱼岛: ['钓鱼台', 'diaoyu', 'dyd'], 三沙: ['sansha'] };
  const places = () => {
    const L = store.layers.southsea; const out = [{ kind: 'place', name: '南海诸岛', sub: '三沙市 · 右下角附图', open: 'sansha' }];
    for (const l of L?.labels || []) out.push({ kind: 'place', name: l.name, sub: /钓鱼|尾屿/.test(l.name) ? '台湾省 · 钓鱼岛及其附属岛屿' : '海南省三沙市', x: l.x * (L.unit || 100), y: l.y * (L.unit || 100) });
    return out;
  };
  const render = () => {
    dd.innerHTML = hits.map((h, k) => `<div data-k="${k}" role="option"${k === act ? ' class="active"' : ''}><span class="nm">${esc(h.name)}</span><small>${KIND[h.kind]}${h.sub ? ' · ' + esc(h.sub) : ''}</small>${!h.pop && NOSTATS.has(h.prov) ? '<span class="pp nd">暂无数据</span>' : h.pop ? `<span class="pp" title="${esc(h.scope || (h.kind === 'city' ? '2025 年末全市常住人口' : '2025 年末常住人口'))}">${popS(h.pop)}${h.kind === 'city' ? ' 全市常住' : ''}${h.year && h.year !== 2025 ? ` · ${h.year}${h.year === 2021 ? ' 港澳普查' : ''}` : ''}${h.est ? ' <b class="est">估算</b>' : ''}</span>` : ''}</div>`).join('') || '<div class="none">无结果</div>';
    const r = wrap.getBoundingClientRect(), w = Math.min(320, window.innerWidth - 16);
    dd.style.width = w + 'px'; dd.style.top = r.bottom + 6 + 'px'; dd.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
  };
  // 排序：前缀匹配 > 去掉「省/市/县…」后前缀匹配 > 子串；同档按人口
  const strip = (n) => (n.length > 2 ? n.replace(/(壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区|自治州|自治县|自治旗|地区|省|市|县|区|旗|盟)$/, '') : n);
  const tier = (h, q) => (isAscii(q) ? pyTier(h.py, q) : h.name === q || strip(h.name) === q ? 0 : h.name.startsWith(q) ? 1 : 2);
  const nameHit = (name, py, q) => name.includes(q) || (isAscii(q) && pyHit(py, q));
  inp.addEventListener('input', () => {
    const q = inp.value.trim(); wrap.classList.toggle('has-q', !!q);
    if (!q) { hits = []; act = 0; dd.classList.add('hidden'); return; }
    const all = [
      ...places().filter((p) => p.name.includes(q) || (PLACE_ALIAS[p.name] || []).some((a) => a.startsWith(q.toLowerCase()) || a.includes(q))).map((p) => ({ ...p, py: (PLACE_ALIAS[p.name] || []).filter(isAscii).join('|') })),
      ...provList.filter((p) => !muniAds.has(p.adcode) && nameHit(p.name, PY.prov?.[p.adcode], q)).map((p) => ({ kind: 'province', ad: p.adcode, prov: p.adcode, name: p.name, sub: '', pop: provPop.get(p.adcode), py: PY.prov?.[p.adcode] })),
      ...cityList.filter((c) => !provAsCity.has(c.adcode) && nameHit(c.name, PY.city?.[c.adcode], q)).map((c) => ({ kind: 'city', ad: c.adcode, prov: c.prov, name: c.name, sub: muniAds.has(c.adcode) ? (c.adcode >= 810000 ? '特别行政区' : '直辖市') : c.provName || '', pop: civCities.get(c.adcode)?.pop?.value, est: !!civCities.get(c.adcode)?.pop?.est, scope: civCities.get(c.adcode)?.pop?.scope, year: civCities.get(c.adcode)?.pop?.year, py: PY.city?.[c.adcode] })),
      // 小于一格的城区也列出（定位到驻地所在格）；与城市同名的省级单县（如台湾省）不重复列
      ...store.counties.filter((c) => nameHit(c.name, PY.county?.[c.idx], q) && !(c.adcode === c.city && cityList.some((x) => x.adcode === c.city)) && !provList.some((p) => p.adcode === c.adcode)).map((c) => {
        const own = store.hexesOfCounty.get(c.adcode)?.length;
        const cn = store.cityName(c.city), pn = store.provName(c.prov);
        return { kind: 'county', ad: c.adcode, py: PY.county?.[c.idx], name: c.name, sub: (own ? '' : '小于一格 · ') + [cn, pn !== cn ? pn : ''].filter(Boolean).join(' · ') };
      }),
    ];
    const kOrd = { place: 0, province: 0, city: 1, county: 2 };
    hits = all.sort((a, b) => tier(a, q) - tier(b, q) || kOrd[a.kind] - kOrd[b.kind] || (b.pop || 0) - (a.pop || 0)).slice(0, 8);
    act = 0; render(); dd.classList.remove('hidden');
  });
  const pick = (k) => {
    const h = hits[k]; if (!h) return; dd.classList.add('hidden'); inp.value = h.name; inp.blur();
    if (h.kind !== 'place') { app.focusPlace(h); return; }
    if (h.open === 'sansha' || h.name === '南海诸岛') { app.focusPlace({ kind: 'city', ad: 460300, name: '三沙市' }); return; }
    // 地名：把镜头移到真实位置（这些岛礁不在六边形网格上，按南海诸岛 / 钓鱼岛叠加层画出）
    const m = state.map, kk = Math.max(m.k, 6 / m.s); m._touched = true; m.k = kk; m.ox = h.x - m.W / 2 / kk; m.oy = h.y - m.H / 2 / kk; m.redraw();
    app.announce?.(`已定位到${h.name}`);
  };
  dd.addEventListener('click', (e) => { const el = e.target.closest('[data-k]'); if (el) pick(+el.dataset.k); });
  inp.addEventListener('focus', () => { if (hits.length && inp.value.trim()) { render(); dd.classList.remove('hidden'); } });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (!inp.value.trim() || dd.classList.contains('hidden')) return; pick(act); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!hits.length) return; act = (act + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; render(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.search-wrap, #search-results')) dd.classList.add('hidden'); });
  window.addEventListener('resize', () => dd.classList.add('hidden'));
  $('.tb-scroll').addEventListener('scroll', () => dd.classList.add('hidden'), { passive: true });
}

// 分享兜底（urlstate 模块提供 app.share 时不用）：复制当前链接
function shareFallback(btn) {
  const url = location.href;
  const toast = (msg) => { let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); } t.textContent = msg; t.className = 'show'; clearTimeout(t._h); t._h = setTimeout(() => (t.className = ''), 2200); };
  (navigator.clipboard?.writeText(url) || Promise.reject()).then(() => toast('已复制当前视图链接'), () => { window.prompt('复制此链接：', url); });
  btn?.blur();
}
export function focusPlace(h) {
  let list = h.kind === 'city' ? store.hexesOfCity.get(h.ad) : h.kind === 'province' ? store.hexesOfProv.get(h.ad) : store.hexesOfCounty.get(h.ad);
  if (!list?.length && h.kind === 'county') { // 小于一格的区：退到驻地所在格
    const c = store.countyByAd.get(h.ad); const j = c && isFinite(c.lon) ? state.map.hexAt(...state.map.lonlat2s(c.lon, c.lat)) : -1;
    if (j >= 0) list = [j];
  }
  if (!list?.length && h.kind === 'city') { // 澳门、兵团城市等：在 25 km 网格上没有自己的格，只飞到中心点，不选中邻市的格
    const c = store.layers.civ?.cities?.find((x) => x.adcode === h.ad);
    const j = c && isFinite(c.lon) ? state.map.hexAt(...state.map.lonlat2s(c.lon, c.lat)) : -1;
    if (j >= 0) { state.map.flyToHexes([j]); closePanel(); }
    return;
  }
  if (!list?.length) return;
  state.map.flyToHexes(list);
  // 城市：优先城市中心格；否则取陆地比例最高的格
  const cityHex = h.kind === 'city' ? list.find((i) => store.layers.civ?.hex?.cityHex?.[i] === h.ad) : undefined;
  const centerHex = cityHex ?? list.reduce((best, i) => (store.grid.land[i] > (best < 0 ? -1 : store.grid.land[best]) ? i : best), -1);
  state.map.selected = centerHex; state.map.requestFrame(); showHexPanel(centerHex);
}

boot().catch((e) => { $('#loading').textContent = '载入失败：' + e.message; console.error(e); });
