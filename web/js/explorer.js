// 数据探索器：任意县 / 地级 / 省级列 → 可排序筛选的表格 + 散点图，与主地图联动。
// 数据全部来自 data/table.json（由 pipeline/90-bundle.mjs 从 data/layers/*.json 的 county/city/province 列打包）。
import { fmt, makeScale } from './scales.js';

const ROW_H = 26, HEAD_H = 34;
const LEVELS = {
  county: { label: '县级', word: '县', kind: 'county', res: '县级数值：每个区县一行；上图时该县所有格涂同一颜色（不是 25 km 格点分辨率）。' },
  city: { label: '地级', word: '市', kind: 'city', res: '地级数值：每个地级单位（含直辖市整体、自治州、盟、省直辖县）一行；上图时该市所有格同色。' },
  province: { label: '省级', word: '省', kind: 'province', res: '省级数值：每个省级单位一行；上图时整省同色，省内差异不可见。' },
};
const DEF = { x: ['population.pop2020', 'civ.gold'], y: ['economy.gdp2025', 'civ.yieldTotal'] };
const LS_KEY = 'chinaciv.explorer.v1';

let app, store, T = null, root = null, els = {};
const S = {
  open: false, min: false, level: 'county',
  x: {}, y: {}, extra: { county: [], city: [], province: [] },
  logX: false, logY: false, sort: { key: '@x', dir: -1 },
  q: '', prov: '', onlyBoth: false, xmin: '', xmax: '',
  hover: -1, sel: -1,
};
let view = [];           // 当前筛选 + 排序后的单位下标
const unitsCache = {}, catCache = {}, valCache = new Map();

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isNum = (v) => typeof v === 'number' && isFinite(v);

// ---------- 安装 ----------
export async function install(a) {
  app = a; store = a.store;
  const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'css/explorer.css' + (app.assetVer || ''); document.head.appendChild(link);
  loadPrefs();
  app.topButtons('探索', '数据探索器：任意县 / 市 / 省数据列 → 表格 + 散点图，联动地图', () => toggle());
  app.onHexClick.push((i) => { if (S.open && T) selectFromHex(i); return false; });
  window.addEventListener('resize', () => { if (S.open && T) { renderHead(); drawScatter(); renderRows(); } });
}

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if (p) for (const k of ['level', 'x', 'y', 'extra', 'logX', 'logY', 'sort', 'onlyBoth']) if (p[k] !== undefined) S[k] = p[k];
    if (!LEVELS[S.level]) S.level = 'county';
  } catch (e) { /* 无痕模式等：忽略 */ }
}
function savePrefs() {
  try { localStorage.setItem(LS_KEY, JSON.stringify({ level: S.level, x: S.x, y: S.y, extra: S.extra, logX: S.logX, logY: S.logY, sort: S.sort, onlyBoth: S.onlyBoth })); } catch (e) { /* ignore */ }
}

async function toggle(force) {
  const want = force ?? !S.open;
  if (!want) { close(); return; }
  if (!root) build();
  S.open = true; root.classList.remove('hidden'); document.querySelector('#app')?.classList.add('ex-open'); app.claimDrawer?.('explorer', close);
  insetMap();
  if (!T) {
    els.body.classList.add('loading');
    els.status.textContent = '正在载入表格数据…';
    try { T = await store.loadTable(); } catch (e) { els.status.textContent = '表格载入失败：' + e.message; return; }
    els.body.classList.remove('loading');
  }
  setLevel(S.level, true);
}
// 桌面：抽屉盖住地图左侧，若用户还没动过地图，把全国视图缩进右侧可见区
function insetMap() {
  const m = app.map; if (!m || m._touched || window.innerWidth <= 720) return;
  const w = root.getBoundingClientRect().width + 20, st = document.querySelector('#stage')?.getBoundingClientRect();
  if (!st || w >= st.width * 0.8) return;
  m.home(); m.zoomAt(m.W, m.H / 2, (m.W - w) / m.W); m.redraw();
}
function close() {
  S.open = false; root?.classList.add('hidden'); document.querySelector('#app')?.classList.remove('ex-open'); app.releaseDrawer?.('explorer');
  S.sel = -1; S.hover = -1; setMapHighlight(null);
}

// ---------- 骨架 ----------
function build() {
  root = document.createElement('section');
  root.id = 'explorer'; root.className = 'hidden';
  root.innerHTML = `
  <div class="ex-head">
    <b class="ex-title">数据探索器</b>
    <div class="ex-tabs">${Object.entries(LEVELS).map(([k, L]) => `<button data-lv="${k}">${L.label}<small></small></button>`).join('')}</div>
    <span class="ex-sp"></span>
    <button class="ex-ic ex-min" title="收起 / 展开">▾</button>
    <button class="ex-ic ex-close" title="关闭">×</button>
  </div>
  <div class="ex-body">
    <div class="ex-axes">
      <div class="ex-axis"><span class="ex-ax">X</span><button class="ex-pick" data-ax="x"></button><label class="ex-chk"><input type="checkbox" data-log="x">对数</label><button class="ex-btn gold" data-map="x" title="按 X 列给主地图着色">在地图上显示</button></div>
      <div class="ex-axis"><span class="ex-ax">Y</span><button class="ex-pick" data-ax="y"></button><label class="ex-chk"><input type="checkbox" data-log="y">对数</label><button class="ex-btn" data-map="y" title="按 Y 列给主地图着色">上图</button></div>
      <div class="ex-axis ex-tools"><button class="ex-btn" data-act="swap" title="交换 X / Y">⇄ 交换</button><button class="ex-btn" data-act="add" title="向表格添加列（含文本列）">＋ 添加列</button><button class="ex-btn" data-act="csv" title="下载当前筛选与排序后的表格">CSV 下载</button></div>
    </div>
    <div class="ex-meta"></div>
    <div class="ex-plot"><canvas></canvas><div class="ex-stat"></div><div class="ex-tip hidden"></div></div>
    <div class="ex-filter">
      <input type="search" class="ex-q" placeholder="筛选名称 / 上级…">
      <select class="ex-prov"><option value="">全部省份</option></select>
      <span class="ex-rng">X ≥ <input class="ex-xmin" inputmode="decimal"> ≤ <input class="ex-xmax" inputmode="decimal"></span>
      <label class="ex-chk"><input type="checkbox" class="ex-both">仅 X、Y 都有值</label>
    </div>
    <div class="ex-status"></div>
    <div class="ex-table"><div class="ex-thead"></div><div class="ex-tbody"></div></div>
  </div>
  <div class="ex-picker hidden"></div>`;
  document.querySelector('#app').appendChild(root);
  const $ = (s) => root.querySelector(s);
  els = {
    body: $('.ex-body'), meta: $('.ex-meta'), plot: $('.ex-plot'), cv: $('.ex-plot canvas'), stat: $('.ex-stat'), tip: $('.ex-tip'),
    q: $('.ex-q'), prov: $('.ex-prov'), xmin: $('.ex-xmin'), xmax: $('.ex-xmax'), both: $('.ex-both'), status: $('.ex-status'),
    table: $('.ex-table'), thead: $('.ex-thead'), tbody: $('.ex-tbody'), picker: $('.ex-picker'),
  };
  $('.ex-close').onclick = () => close();
  $('.ex-min').onclick = () => { S.min = !S.min; root.classList.toggle('min', S.min); if (!S.min) { drawScatter(); renderRows(); } };
  root.querySelectorAll('[data-lv]').forEach((b) => b.onclick = () => setLevel(b.dataset.lv));
  root.querySelectorAll('.ex-pick').forEach((b) => b.onclick = () => openPicker({ title: `选择 ${b.dataset.ax.toUpperCase()} 轴列（仅数值列）`, numericOnly: true, current: S[b.dataset.ax][S.level], onPick: (k) => { S[b.dataset.ax][S.level] = k; savePrefs(); refreshAll(); } }));
  root.querySelectorAll('[data-log]').forEach((c) => c.onchange = () => { S[c.dataset.log === 'x' ? 'logX' : 'logY'] = c.checked; savePrefs(); drawScatter(); });
  root.querySelectorAll('[data-map]').forEach((b) => b.onclick = () => showOnMap(S[b.dataset.map][S.level], b.dataset.map === 'x' ? S.logX : S.logY));
  $('[data-act="swap"]').onclick = () => { const l = S.level; [S.x[l], S.y[l]] = [S.y[l], S.x[l]]; [S.logX, S.logY] = [S.logY, S.logX]; savePrefs(); refreshAll(); };
  $('[data-act="add"]').onclick = () => openPicker({ title: '向表格添加列', numericOnly: false, onPick: (k) => { const a = S.extra[S.level]; if (!a.includes(k)) a.push(k); savePrefs(); refreshAll(); } });
  $('[data-act="csv"]').onclick = downloadCSV;
  els.q.oninput = () => { S.q = els.q.value.trim(); recompute(); };
  els.prov.onchange = () => { S.prov = els.prov.value; recompute(); };
  els.xmin.oninput = els.xmax.oninput = () => { S.xmin = els.xmin.value.trim(); S.xmax = els.xmax.value.trim(); recompute(); };
  els.both.onchange = () => { S.onlyBoth = els.both.checked; savePrefs(); recompute(); };
  // 表格：虚拟滚动 + 事件委托
  let raf = 0;
  els.table.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; renderRows(); }); });
  els.tbody.addEventListener('pointerover', (e) => { const r = e.target.closest('.ex-row'); if (r) setHover(+r.dataset.u, 'table'); });
  els.table.addEventListener('pointerleave', () => setHover(-1, 'table'));
  els.tbody.addEventListener('click', (e) => { const r = e.target.closest('.ex-row'); if (r) selectUnit(+r.dataset.u, true); });
  els.thead.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm]'); if (rm) { e.stopPropagation(); S.extra[S.level] = S.extra[S.level].filter((k) => k !== rm.dataset.rm); savePrefs(); refreshAll(); return; }
    const mp = e.target.closest('[data-mapk]'); if (mp) { e.stopPropagation(); showOnMap(mp.dataset.mapk, false); return; }
    const h = e.target.closest('[data-sort]'); if (!h) return;
    const k = h.dataset.sort; S.sort = { key: k, dir: S.sort.key === k ? -S.sort.dir : (k === '@name' || k === '@parent' ? 1 : -1) };
    savePrefs(); recompute();
  });
  // 散点：悬停 / 点击
  els.cv.addEventListener('pointermove', (e) => { const u = nearestPoint(e.offsetX, e.offsetY); setHover(u, 'plot'); showTip(u, e.offsetX, e.offsetY); });
  els.cv.addEventListener('pointerleave', () => { setHover(-1, 'plot'); showTip(-1); });
  els.cv.addEventListener('click', (e) => { const u = nearestPoint(e.offsetX, e.offsetY); if (u >= 0) { selectUnit(u, true); scrollToUnit(u); } });
}

// ---------- 数据模型 ----------
function units(level = S.level) {
  if (unitsCache[level]) return unitsCache[level];
  const g = store.grid; let list;
  const H = (m, ad) => m.get(ad) || [];
  if (level === 'county') {
    list = store.counties.map((c) => {
      const cn = store.cityName(c.city), pn = store.provName(c.prov);
      const own = H(store.hexesOfCounty, c.adcode);
      // 面积小于一格的市辖区没有自己的格子：用县政府驻地附近的格子做定位（只用于高亮 / 飞往，不参与上图着色）
      let hexes = own, approx = false;
      if (!own.length && app.map && isFinite(c.lon)) { const [x, y] = app.map.lonlat2s(c.lon, c.lat), i = app.map.hexAt(x, y); if (i >= 0) { hexes = [i]; approx = true; } }
      return { ad: String(c.adcode), num: c.adcode, name: c.name, parent: cn && cn !== pn ? `${pn} · ${cn}` : pn, prov: c.prov, hexes, own, approx };
    });
  } else if (level === 'city') {
    list = Object.values(g.cities).sort((a, b) => a.adcode - b.adcode).map((c) => ({ ad: String(c.adcode), num: c.adcode, name: c.name, parent: c.provName || store.provName(c.prov), prov: c.prov, hexes: H(store.hexesOfCity, c.adcode) }));
  } else {
    list = Object.values(g.provinces).sort((a, b) => a.adcode - b.adcode).map((p) => ({ ad: String(p.adcode), num: p.adcode, name: p.name, parent: '', prov: p.adcode, hexes: H(store.hexesOfProv, p.adcode) }));
  }
  return (unitsCache[level] = list);
}
function catalog(level = S.level) {
  if (catCache[level]) return catCache[level];
  const order = new Map(store.manifest.layers.map((m, k) => [m.id, k]));
  const cols = Object.entries(T[level] || {}).map(([key, c]) => {
    const vs = Object.values(c.values || {});
    let nNum = 0, nAny = 0; for (const v of vs) { if (v == null || v === '') continue; nAny++; if (isNum(v)) nNum++; }
    return { key, label: c.label || key, unit: c.unit || '', desc: c.desc || '', layer: c.layer, numeric: nNum > 0 && nNum >= nAny * 0.9, n: nAny, layerTitle: store.meta(c.layer)?.title || c.layer };
  }).sort((a, b) => (order.get(a.layer) ?? 99) - (order.get(b.layer) ?? 99));
  const byKey = new Map(cols.map((c) => [c.key, c]));
  return (catCache[level] = { cols, byKey });
}
const col = (key, level = S.level) => catalog(level).byKey.get(key);
function vals(key, level = S.level) {
  const ck = level + '|' + key;
  if (valCache.has(ck)) return valCache.get(ck);
  const c = col(key, level), src = T[level]?.[key]?.values || {};
  const out = units(level).map((u) => { const v = src[u.ad]; return v == null || v === '' ? null : (c?.numeric ? (isNum(v) ? v : null) : v); });
  valCache.set(ck, out); return out;
}
function ensureAxes() {
  const l = S.level, cat = catalog(l);
  const firstNum = (skip) => cat.cols.find((c) => c.numeric && c.key !== skip)?.key;
  for (const ax of ['x', 'y']) {
    if (!cat.byKey.get(S[ax][l])?.numeric) S[ax][l] = DEF[ax].find((k) => cat.byKey.get(k)?.numeric) || firstNum(ax === 'y' ? S.x[l] : null);
  }
  S.extra[l] = (S.extra[l] || []).filter((k) => cat.byKey.has(k));
}
// 表格列：@x、@y、额外列
function tableCols() {
  const l = S.level, list = [{ id: '@x', key: S.x[l], tag: 'X' }, { id: '@y', key: S.y[l], tag: 'Y' }];
  for (const k of S.extra[l]) if (k !== S.x[l] && k !== S.y[l]) list.push({ id: k, key: k, extra: true });
  return list.filter((c) => c.key);
}

// ---------- 层级切换 / 刷新 ----------
function setLevel(level, first) {
  if (!first && level === S.level) return;
  S.level = level; S.sel = -1; S.hover = -1; setMapHighlight(null);
  ensureAxes(); savePrefs();
  root.querySelectorAll('[data-lv]').forEach((b) => { b.classList.toggle('on', b.dataset.lv === level); b.querySelector('small').textContent = units(b.dataset.lv).length.toLocaleString('zh-CN'); });
  // 省份筛选
  const provs = Object.values(store.grid.provinces).sort((a, b) => a.adcode - b.adcode);
  els.prov.innerHTML = `<option value="">全部省份</option>` + provs.map((p) => `<option value="${p.adcode}">${esc(p.name)}</option>`).join('');
  els.prov.value = S.prov; els.prov.disabled = level === 'province';
  refreshAll();
}
function refreshAll() {
  ensureAxes();
  const l = S.level, cx = col(S.x[l]), cy = col(S.y[l]);
  root.querySelector('[data-ax="x"]').innerHTML = cx ? `${esc(cx.label)}${cx.unit ? `<small>${esc(cx.unit)}</small>` : ''}` : '（无数值列）';
  root.querySelector('[data-ax="y"]').innerHTML = cy ? `${esc(cy.label)}${cy.unit ? `<small>${esc(cy.unit)}</small>` : ''}` : '（无数值列）';
  root.querySelector('[data-log="x"]').checked = S.logX; root.querySelector('[data-log="y"]').checked = S.logY;
  els.both.checked = S.onlyBoth; els.q.value = S.q; els.xmin.value = S.xmin; els.xmax.value = S.xmax;
  renderMeta();
  recompute();
}
function recompute() {
  const l = S.level, U = units(l), X = vals(S.x[l]), Y = vals(S.y[l]);
  const q = S.q.toLowerCase(), prov = S.prov && l !== 'province' ? +S.prov : 0;
  const lo = S.xmin !== '' && isFinite(+S.xmin) ? +S.xmin : -Infinity, hi = S.xmax !== '' && isFinite(+S.xmax) ? +S.xmax : Infinity;
  const out = [];
  for (let k = 0; k < U.length; k++) {
    const u = U[k];
    if (prov && u.prov !== prov) continue;
    if (q && !(u.name.toLowerCase().includes(q) || u.parent.toLowerCase().includes(q) || u.ad.startsWith(q))) continue;
    if ((lo > -Infinity || hi < Infinity) && !(X[k] != null && X[k] >= lo && X[k] <= hi)) continue;
    if (S.onlyBoth && (X[k] == null || Y[k] == null)) continue;
    out.push(k);
  }
  // 排序（空值总在最后）
  const { key, dir } = S.sort;
  const tc = tableCols();
  let get;
  if (key === '@name') get = (k) => U[k].name; else if (key === '@parent') get = (k) => U[k].parent;
  else { const c = tc.find((c) => c.id === key) || tc[0]; const V = vals(c.key); get = (k) => V[k]; }
  out.sort((a, b) => {
    const va = get(a), vb = get(b);
    if (va == null) return vb == null ? a - b : 1; if (vb == null) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir || a - b;
    return String(va).localeCompare(String(vb), 'zh-CN') * dir || a - b;
  });
  view = out;
  renderHead(); renderRows(); drawScatter();
  const nx = X.filter((v) => v != null).length;
  els.status.innerHTML = `显示 <b>${out.length.toLocaleString('zh-CN')}</b> / ${U.length.toLocaleString('zh-CN')} 个${LEVELS[l].word}级单位 · X 列有值 ${nx.toLocaleString('zh-CN')} 个 · 悬停高亮地图，点击飞往`;
}

// ---------- 列说明 ----------
function srcHtml(layerId) {
  const m = store.meta(layerId); if (!m) return '';
  const ss = m.sources || [];
  const one = (s) => (s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>` : esc(s.name)) + (s.publisher ? `<small>（${esc(s.publisher)}）</small>` : '');
  const head = ss.slice(0, 2).map(one).join('；');
  return `<details class="ex-src"><summary>来源：图层「${esc(m.title)}」${m.year ? ` · ${esc(m.year)}` : ''} · ${ss.length} 条来源${head ? '：' + head + (ss.length > 2 ? ' 等' : '') : ''}</summary><ol>${ss.map((s) => `<li>${one(s)}${s.license ? ` · ${esc(s.license)}` : ''}${s.retrieved ? ` · 获取 ${esc(s.retrieved)}` : ''}</li>`).join('')}</ol><div class="ex-note">方法与缺口说明见仓库 sources/${esc(layerId)}.md</div></details>`;
}
function metaCard(tag, c) {
  if (!c) return '';
  const total = units().length;
  const flag = /模型|估算|推导|摊分|分摊|折算|合成/.test(c.label + c.desc) ? '<span class="ex-flag" title="该列含模型或估算成分，见说明">含模型 / 估算</span>' : '';
  return `<div class="ex-card"><div class="ex-ct"><span class="ex-ax">${tag}</span><b>${esc(c.label)}</b>${c.unit ? `<span class="ex-unit">${esc(c.unit)}</span>` : ''}${flag}<span class="ex-n">${c.n.toLocaleString('zh-CN')} / ${total.toLocaleString('zh-CN')} 有值</span></div>
    <div class="ex-desc">${c.desc ? esc(c.desc) : '<i>（该列无额外说明）</i>'} <code>${esc(c.key)}</code></div>${srcHtml(c.layer)}</div>`;
}
function renderMeta() {
  const l = S.level;
  const noHex = l === 'county' ? units().filter((u) => u.own && !u.own.length).length : 0;
  const extra = noHex ? ` 另有 ${noHex.toLocaleString('zh-CN')} 个面积小于一格（约 541 km²）的区县在网格上没有独立格子，上图时看不到它们的值，点击时只定位到驻地附近的格子。` : '';
  els.meta.innerHTML = metaCard('X', col(S.x[l])) + metaCard('Y', col(S.y[l])) + `<div class="ex-res">${LEVELS[l].res}${extra}</div>`;
}

// ---------- 表格（虚拟化）----------
const colW = () => (window.innerWidth <= 720 ? [34, 92, 84, 92] : [46, 132, 128, 108]);
function gridTpl() { const [a, b, c, d] = colW(); return `${a}px ${b}px ${c}px ${tableCols().map(() => d + 'px').join(' ')}`; }
function renderHead() {
  const tc = tableCols(), s = S.sort;
  const arrow = (id) => (s.key === id ? (s.dir > 0 ? ' ▲' : ' ▼') : '');
  const tpl = gridTpl();
  els.thead.style.gridTemplateColumns = tpl;
  els.thead.innerHTML = `<div class="ex-th num">#</div><div class="ex-th" data-sort="@name">名称${arrow('@name')}</div><div class="ex-th" data-sort="@parent">上级${arrow('@parent')}</div>` +
    tc.map((t) => { const c = col(t.key); return `<div class="ex-th num${t.tag ? ' ax' : ''}" data-sort="${esc(t.id)}" title="${esc(c?.label)}${c?.unit ? '（' + esc(c.unit) + '）' : ''} — 点击排序">${t.tag ? `<i>${t.tag}</i>` : ''}<span>${esc(c?.label)}${arrow(t.id)}</span><em>${esc(c?.unit || '')}${c?.numeric ? ` <b data-mapk="${esc(t.key)}" title="在地图上显示此列">上图</b>` : ''}${t.extra ? ` <b data-rm="${esc(t.key)}" title="移除此列">×</b>` : ''}</em></div>`; }).join('');
  const cw = colW(), w = cw[0] + cw[1] + cw[2] + tc.length * cw[3];
  els.thead.style.width = els.tbody.style.width = w + 'px';
  els.tbody.style.height = view.length * ROW_H + 'px';
}
function cell(v) { return v == null ? '<span class="na">—</span>' : typeof v === 'number' ? fmt(v) : esc(v); }
function renderRows() {
  if (!root || S.min) return;
  const sc = els.table.scrollTop, h = els.table.clientHeight || 400;
  const a = Math.max(0, Math.floor((sc - HEAD_H) / ROW_H) - 6), b = Math.min(view.length, a + Math.ceil(h / ROW_H) + 14);
  const U = units(), tc = tableCols(), V = tc.map((t) => vals(t.key)), tpl = gridTpl();
  let html = '';
  for (let r = a; r < b; r++) {
    const k = view[r], u = U[k];
    html += `<div class="ex-row${k === S.sel ? ' sel' : ''}${k === S.hover ? ' hov' : ''}" data-u="${k}" style="top:${r * ROW_H}px;grid-template-columns:${tpl}"><div class="num rk">${r + 1}</div><div class="nm" title="${esc(u.name)} · ${u.ad}">${esc(u.name)}</div><div class="pa" title="${esc(u.parent)}">${esc(u.parent)}</div>${V.map((vs) => `<div class="num">${cell(vs[k])}</div>`).join('')}</div>`;
  }
  els.tbody.innerHTML = html || `<div class="ex-empty">没有符合筛选条件的单位</div>`;
}
function scrollToUnit(k) {
  const r = view.indexOf(k); if (r < 0) return;
  const top = HEAD_H + r * ROW_H, h = els.table.clientHeight;
  if (top < els.table.scrollTop + HEAD_H || top + ROW_H > els.table.scrollTop + h) els.table.scrollTop = Math.max(0, top - h / 2);
  renderRows();
}

// ---------- 散点图 ----------
let plot = null; // {px:Float32Array, py, ks:Int32Array}
function niceTicks(lo, hi, n = 5) {
  if (!(hi > lo)) return [lo];
  const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0)), r = step0 / mag;
  const step = (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10) * mag;
  const t = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) t.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return t;
}
function axisInfo(raw, log) {
  const tv = raw.map((v) => (v == null ? NaN : log ? (v > 0 ? Math.log10(v) : NaN) : v));
  let lo = Infinity, hi = -Infinity; for (const v of tv) if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (lo === hi) { lo -= 0.5; hi += 0.5; }
  const pad = (hi - lo) * 0.04; lo -= pad; hi += pad;
  let ticks;
  if (log) { ticks = []; for (let e = Math.ceil(lo); e <= Math.floor(hi); e++) ticks.push(e); if (ticks.length < 2) ticks = niceTicks(lo, hi, 4); }
  else ticks = niceTicks(lo, hi, 5);
  return { tv, lo, hi, ticks, lab: (t) => fmt(log ? 10 ** t : t) };
}
function drawScatter() {
  if (!root || S.min || !T) return;
  const cv = els.cv, W = els.plot.clientWidth, H = els.plot.clientHeight;
  if (!W || !H) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  const l = S.level, cx = col(S.x[l]), cy = col(S.y[l]);
  if (!cx || !cy) { plot = null; els.stat.textContent = ''; return; }
  const X = vals(cx.key), Y = vals(cy.key);
  const sub = (arr) => view.map((k) => arr[k]);
  const ax = axisInfo(sub(X), S.logX), ay = axisInfo(sub(Y), S.logY);
  const L = 54, R = 12, Tp = 10, B = 34, pw = W - L - R, ph = H - Tp - B;
  const sx = (v) => L + (v - ax.lo) / (ax.hi - ax.lo) * pw, sy = (v) => Tp + ph - (v - ay.lo) / (ay.hi - ay.lo) * ph;
  // 网格与坐标轴
  ctx.font = '11px ' + getComputedStyle(document.body).fontFamily; ctx.lineWidth = 1;
  ctx.strokeStyle = '#22384f'; ctx.fillStyle = '#9aa8b8';
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const t of ax.ticks) { const x = Math.round(sx(t)) + 0.5; if (x < L - 1 || x > W - R + 1) continue; ctx.beginPath(); ctx.moveTo(x, Tp); ctx.lineTo(x, Tp + ph); ctx.stroke(); ctx.fillText(ax.lab(t), x, Tp + ph + 4); }
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const t of ay.ticks) { const y = Math.round(sy(t)) + 0.5; if (y < Tp - 1 || y > Tp + ph + 1) continue; ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke(); ctx.fillText(ay.lab(t), L - 5, y); }
  ctx.strokeStyle = '#3a5470'; ctx.strokeRect(L + 0.5, Tp + 0.5, pw, ph);
  ctx.fillStyle = '#c9b98f'; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
  ctx.fillText(`X：${cx.label}${cx.unit ? '（' + cx.unit + '）' : ''}${S.logX ? ' · 对数' : ''}`, W - R, H - 1);
  ctx.save(); ctx.translate(11, Tp); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  ctx.fillText(`Y：${cy.label}${cy.unit ? '（' + cy.unit + '）' : ''}${S.logY ? ' · 对数' : ''}`, 0, 0); ctx.restore();
  // 点 + 统计
  const n0 = view.length, px = new Float32Array(n0), py = new Float32Array(n0), ks = new Int32Array(n0);
  let n = 0, sxv = 0, syv = 0, sxx = 0, syy = 0, sxy = 0;
  ctx.fillStyle = 'rgba(232,182,76,0.62)';
  const rad = n0 > 1500 ? 1.9 : n0 > 300 ? 2.6 : 3.6;
  ctx.beginPath();
  for (let r = 0; r < n0; r++) {
    const a = ax.tv[r], b = ay.tv[r]; if (!isFinite(a) || !isFinite(b)) continue;
    const x = sx(a), y = sy(b); px[n] = x; py[n] = y; ks[n] = view[r]; n++;
    ctx.moveTo(x + rad, y); ctx.arc(x, y, rad, 0, Math.PI * 2);
    sxv += a; syv += b; sxx += a * a; syy += b * b; sxy += a * b;
  }
  ctx.fill();
  plot = { px: px.subarray(0, n), py: py.subarray(0, n), ks: ks.subarray(0, n), sx, sy, ax, ay };
  let r = NaN;
  if (n >= 3) {
    const cov = sxy - sxv * syv / n, vx = sxx - sxv * sxv / n, vy = syy - syv * syv / n;
    r = cov / Math.sqrt(vx * vy);
    if (isFinite(r) && vx > 0) { // 最小二乘拟合线（在当前坐标变换空间）
      const slope = cov / vx, icpt = (syv - slope * sxv) / n;
      ctx.save(); ctx.beginPath(); ctx.rect(L, Tp, pw, ph); ctx.clip();
      ctx.strokeStyle = 'rgba(95,179,217,0.85)'; ctx.setLineDash([5, 4]); ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(sx(ax.lo), sy(icpt + slope * ax.lo)); ctx.lineTo(sx(ax.hi), sy(icpt + slope * ax.hi)); ctx.stroke(); ctx.restore();
    }
  }
  // 高亮点
  for (const [k, color, rr] of [[S.sel, '#ffffff', 6], [S.hover, '#f5d27a', 7]]) {
    if (k < 0) continue; const j = plot.ks.indexOf(k); if (j < 0) continue;
    ctx.beginPath(); ctx.arc(plot.px[j], plot.py[j], rr, 0, Math.PI * 2); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
  }
  const sp = (S.logX || S.logY) ? `（${[S.logX && 'log X', S.logY && 'log Y'].filter(Boolean).join('、')} 空间）` : '';
  const dropped = view.filter((k) => X[k] != null && Y[k] != null).length - n;
  els.stat.innerHTML = `Pearson <b>r = ${isFinite(r) ? r.toFixed(3) : '—'}</b>${sp} · <b>n = ${n.toLocaleString('zh-CN')}</b>${dropped > 0 ? ` <small>（${dropped} 个 ≤0 值不能取对数，已略去）</small>` : ''}`;
}
function nearestPoint(x, y) {
  if (!plot) return -1;
  let best = -1, bd = 12 * 12;
  for (let j = 0; j < plot.px.length; j++) { const dx = plot.px[j] - x, dy = plot.py[j] - y, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = plot.ks[j]; } }
  return best;
}
function showTip(k, x, y) {
  const tip = els.tip;
  if (k < 0) { tip.classList.add('hidden'); return; }
  const l = S.level, u = units()[k], cx = col(S.x[l]), cy = col(S.y[l]);
  tip.innerHTML = `<b>${esc(u.name)}</b>${u.parent ? `<small>${esc(u.parent)}</small>` : ''}<div>X ${esc(cx.label)}：${fmt(vals(cx.key)[k], cx.unit)}</div><div>Y ${esc(cy.label)}：${fmt(vals(cy.key)[k], cy.unit)}</div>`;
  tip.classList.remove('hidden');
  const W = els.plot.clientWidth;
  tip.style.left = Math.min(x + 12, W - 210) + 'px'; tip.style.top = Math.max(0, y - 64) + 'px';
}

// ---------- 地图联动 ----------
function setMapHighlight(k) {
  const m = app.map; if (!m) return;
  const u = k >= 0 ? units()[k] : null;
  m.highlight = u && u.hexes.length ? new Set(u.hexes) : null;
  m.redraw();
}
let hlTimer = 0;
function setHover(k, from) {
  if (k === S.hover) return;
  S.hover = k;
  // 地图高亮会重建离屏画布（约 15 ms）：表格里快速划过时合并成一次
  clearTimeout(hlTimer); hlTimer = setTimeout(() => setMapHighlight(S.hover >= 0 ? S.hover : S.sel), from === 'table' ? 90 : 0);
  if (from !== 'table') renderRows(); else els.tbody.querySelectorAll('.ex-row').forEach((r) => r.classList.toggle('hov', +r.dataset.u === k));
  drawScatter();
}
function selectUnit(k, fly) {
  S.sel = S.sel === k && !fly ? -1 : k;
  setMapHighlight(S.sel);
  renderRows(); drawScatter();
  if (fly && k >= 0) flyTo(units()[k]);
}
function flyTo(u) {
  const m = app.map; if (!m || !u.hexes.length) return;
  const narrow = window.innerWidth <= 720;
  if (!narrow && !u.approx && (S.level === 'county' || S.level === 'city')) app.focusPlace({ kind: S.level, ad: u.num, noCityView: true });
  else { m.flyToHexes(u.hexes); }
  // 让目标落在未被探索器 / 信息面板遮住的区域中央
  const cvR = m.cv.getBoundingClientRect(), exR = root.getBoundingClientRect();
  const pan = document.querySelector('#panel'), panR = pan && !pan.classList.contains('hidden') ? pan.getBoundingClientRect() : null;
  if (!narrow) {
    const left = Math.max(cvR.left, exR.right) - cvR.left, right = (panR ? Math.min(cvR.right, panR.left) : cvR.right) - cvR.left;
    if (right - left > 120) m.ox -= ((left + right) / 2 - m.W / 2) / m.k;
  } else {
    const bottom = Math.min(cvR.bottom, exR.top) - cvR.top;
    if (bottom > 80) m.oy -= (bottom / 2 - m.H / 2) / m.k;
  }
  setMapHighlight(S.sel);
  m.redraw();
}
function selectFromHex(i) {
  const c = store.countyOfHex(i); if (!c) return;
  const ad = String(S.level === 'county' ? c.adcode : S.level === 'city' ? c.city : c.prov);
  const k = units().findIndex((u) => u.ad === ad); if (k < 0) return;
  S.sel = k; setMapHighlight(k); scrollToUnit(k); drawScatter();
}
async function showOnMap(key, log) {
  const l = S.level, c = col(key); if (!c || !c.numeric) return;
  const U = units(l), V = vals(key, l), N = store.grid.count;
  if (store.has('terrain')) { try { await store.layer('terrain'); } catch (e) { /* 底色退化为海色 */ } }
  const hv = new Array(N).fill(null), uo = new Int32Array(N).fill(-1);
  U.forEach((u, k) => { for (const h of (u.own || u.hexes)) { uo[h] = k; hv[h] = V[k]; } });
  const uv = V.filter(isNum);
  const opts = { palette: 'gold', scale: log ? 'log' : 'auto' };
  if (uv.some((v) => v < 0) && uv.some((v) => v > 0)) { // 正负都有：发散色，0 居中
    const s = uv.slice().sort((a, b) => a - b), p = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
    const m = Math.max(Math.abs(p(0.02)), Math.abs(p(0.98))) || 1;
    Object.assign(opts, { palette: 'diverge', scale: 'linear', domain: [-m, m] });
  }
  const lv = LEVELS[l];
  const L = {
    id: `explorer:${l}:${key}`, group: '探索器', label: `${c.label}（${lv.label}）`, explorer: true,
    desc: `探索器 · ${lv.res}${c.desc ? ' ' + c.desc : ''}`,
    layers: [c.layer], available: () => true,
    compute(st) {
      const sc = makeScale(uv, opts), g = st.grid, out = st.layers.terrain?.hex?.outside;
      return {
        color: (i) => (g.county[i] < 0 ? (out?.[i] === 'foreign' ? '#23272b' : '#16324c') : sc.color(hv[i]) || '#2a2f36'),
        legend: { type: 'scale', scale: sc, unit: c.unit },
        tooltip: (i) => (uo[i] >= 0 ? `${esc(c.label)}：<b>${fmt(hv[i], c.unit)}</b><br><small>${lv.label}整体值 · ${esc(U[uo[i]].name)}</small>` : ''),
      };
    },
  };
  await app.setLens(L);
  setMapHighlight(S.sel);
}

// ---------- 列选择器 ----------
function openPicker({ title, numericOnly, current, onPick }) {
  const pk = els.picker, cat = catalog();
  pk.innerHTML = `<div class="ex-pk-head"><b>${esc(title)}</b><input type="search" placeholder="搜索列名 / 图层 / 说明 / 字段名…"><button class="ex-ic" title="关闭">×</button></div><div class="ex-pk-list"></div>`;
  pk.classList.remove('hidden');
  const inp = pk.querySelector('input'), list = pk.querySelector('.ex-pk-list');
  const total = units().length;
  const render = () => {
    const q = inp.value.trim().toLowerCase();
    const groups = new Map();
    for (const c of cat.cols) {
      if (numericOnly && !c.numeric) continue;
      if (q && !(c.label + ' ' + c.key + ' ' + c.layerTitle + ' ' + c.desc + ' ' + c.unit).toLowerCase().includes(q)) continue;
      if (!groups.has(c.layer)) groups.set(c.layer, []); groups.get(c.layer).push(c);
    }
    let html = '', cnt = 0;
    for (const [lid, cs] of groups) {
      cnt += cs.length;
      html += `<details${q || groups.size <= 2 || cs.some((c) => c.key === current) ? ' open' : ''}><summary>${esc(cs[0].layerTitle)} <small>${cs.length}</small></summary>` +
        cs.map((c) => `<div class="ex-item${c.key === current ? ' on' : ''}" data-k="${esc(c.key)}" title="${esc(c.desc)}"><span>${esc(c.label)}${c.numeric ? '' : ' <i>文本</i>'}</span><small>${esc(c.unit)}${c.unit ? ' · ' : ''}${c.n}/${total}</small></div>`).join('') + '</details>';
    }
    list.innerHTML = html || '<div class="ex-empty">没有匹配的列</div>';
    list.dataset.count = cnt;
  };
  render();
  inp.oninput = render;
  inp.onkeydown = (e) => { if (e.key === 'Escape') pk.classList.add('hidden'); if (e.key === 'Enter') list.querySelector('.ex-item')?.click(); };
  pk.querySelector('.ex-pk-head .ex-ic').onclick = () => pk.classList.add('hidden');
  list.onclick = (e) => { const it = e.target.closest('.ex-item'); if (!it) return; pk.classList.add('hidden'); onPick(it.dataset.k); };
  setTimeout(() => inp.focus(), 0);
}

// ---------- CSV ----------
function downloadCSV() {
  const l = S.level, U = units(), tc = tableCols();
  const q = (s) => { s = s == null ? '' : String(s); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['adcode', '名称', '上级', ...tc.map((t) => { const c = col(t.key); return `${c.label}${c.unit ? '（' + c.unit + '）' : ''} [${c.key}]`; })];
  const V = tc.map((t) => vals(t.key));
  const lines = [head.map(q).join(',')];
  for (const k of view) lines.push([U[k].ad, U[k].name, U[k].parent, ...V.map((vs) => vs[k])].map(q).join(','));
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `chinaciv-${l}-${tc.map((t) => t.key.split('.').pop()).slice(0, 3).join('-')}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
