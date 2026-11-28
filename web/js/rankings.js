// 排行榜（🏆，与「探索」并列，收在顾问团选择条里）：省级 31 个省区市 / 城市（城市视图里的全部城市单位）
//   · 指标全部取现有数据列（civ.json 的人口 / GDP / 人均 GDP / 六项产出，table.json 的收入、教育、城镇化、医疗…），
//     不改口径、不编数据；缺值显示「暂无」并排在最后。
//   · 点表头升降序；点一行 → 地图定位到该省 / 城市；「按此指标给地图上色」→ 生成视角 rank:<级别>:<指标>（五档分位，图例显示分档）。
//   · 每个指标显示年份与来源（沿用百科 / 来源信息：civ 规则、manifest 与 table.json 的字段说明）。
//   · 地址：rank=<prov|city>:<指标>:<asc|desc>（排行榜打开时）；上色视角走 lens=rank:…，分享链接可直接复原。
// 本模块给 app 增加：app.openRankings(level?, key?, dir?)。
import { fmt } from './scales.js';
import { noFaith } from './prefs.js';

let APP = null, STORE = null, EL = null;
let state = { level: 'prov', key: 'gdp', dir: 'desc' };
let T = null; // table.json（打开排行榜时才载入）
const NOSTATS = new Set([710000, 810000, 820000]);
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isN = (v) => typeof v === 'number' && isFinite(v);

// ---------- 指标 ----------
// get(row) → { v, est?, year? } | number | null；fmtV(v) → 显示文本；year / src：表头说明
const YK = [['food', '食物'], ['production', '生产力'], ['gold', '金币'], ['science', '科技'], ['culture', '文化'], ['faith', '信仰']];
const tv = (level, col, ad) => { const c = T?.[level]?.[col]; return c ? c.values?.[ad] ?? c.values?.[String(ad)] ?? null : null; };
const tMeta = (level, col) => T?.[level]?.[col] || null;
const layerSrc = (id) => { const m = STORE.meta(id); if (!m) return ''; const pubs = [...new Set((m.sources || []).map((s) => s.publisher || s.name).filter(Boolean))]; return pubs.slice(0, 2).join('、') + (pubs.length > 2 ? ' 等' : ''); };
const wan = (v) => (v >= 1e8 ? (v / 1e8).toFixed(2) + ' 亿' : (v / 1e4).toLocaleString('zh-CN', { maximumFractionDigits: v >= 1e7 ? 0 : 1 }) + ' 万');
const yuanYi = (v) => (v >= 1e4 ? (v / 1e4).toFixed(2) + ' 万亿' : v.toLocaleString('zh-CN', { maximumFractionDigits: v >= 1000 ? 0 : 1 }) + ' 亿');
const int = (v) => Math.round(v).toLocaleString('zh-CN');
const dec = (d) => (v) => v.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });

function provMetrics() {
  const M = [
    { key: 'pop', label: '人口', unit: '人', fmtV: wan, year: '2025 年末', src: '各省 2025 年统计公报', get: (p) => p.pop?.value ?? null },
    { key: 'gdp', label: 'GDP', unit: '亿元', fmtV: yuanYi, year: '2025', src: '各省 2025 年统计公报（经聚汇数据汇编）', get: (p) => p.gdp?.value ?? null },
    { key: 'gdppc', label: '人均 GDP', unit: '元', fmtV: int, col: 'economy.gdpPerCapita2025', layer: 'economy', get: (p) => tv('province', 'economy.gdpPerCapita2025', p.adcode) },
    { key: 'income', label: '居民人均可支配收入', unit: '元', fmtV: int, col: 'livelihood.income2025', layer: 'livelihood', yearNote: '2025（缺 2025 的省用 2024）',
      get: (p) => { const v = tv('province', 'livelihood.income2025', p.adcode); if (v != null) return { v, year: 2025 }; const w = tv('province', 'livelihood.income2024', p.adcode); return w != null ? { v: w, year: 2024 } : null; } },
    { key: 'college', label: '大学文化程度', unit: '人/10万人', fmtV: int, col: 'census.collegePer100k', layer: 'census', year: '2020（七普）', get: (p) => tv('province', 'census.collegePer100k', p.adcode) },
    { key: 'eduyears', label: '平均受教育年限', unit: '年', fmtV: dec(2), col: 'census.avgYears15', layer: 'census', year: '2020（七普）', get: (p) => tv('province', 'census.avgYears15', p.adcode) },
    { key: 'urban', label: '城镇化率', unit: '%', fmtV: dec(1), col: 'livelihood.urbanRate2025', layer: 'livelihood', yearNote: '2025（缺 2025 的省用 2020 七普）',
      get: (p) => { const v = tv('province', 'livelihood.urbanRate2025', p.adcode); if (v != null) return { v, year: 2025 }; const w = tv('province', 'population.urbanRate2020', p.adcode); return w != null ? { v: w, year: 2020 } : null; } },
    { key: 'doctors', label: '每千人医师', unit: '人', fmtV: dec(2), col: 'livelihood.doctorsPer1k2025', layer: 'livelihood', yearNote: '2025（缺 2025 的省用 2024）',
      get: (p) => { const v = tv('province', 'livelihood.doctorsPer1k2025', p.adcode); if (v != null) return { v, year: 2025 }; const w = tv('province', 'livelihood.doctorsPer1k2024', p.adcode); return w != null ? { v: w, year: 2024 } : null; } },
    { key: 'lifeexp', label: '出生预期寿命', unit: '岁', fmtV: dec(1), col: 'livelihood.lifeExp2019', layer: 'livelihood', year: '2019', get: (p) => tv('province', 'livelihood.lifeExp2019', p.adcode) },
  ];
  for (const [k, n] of YK) M.push({ key: 'y_' + k, label: n, unit: '点', fmtV: int, yield: k, year: '随分量（本图合成）', src: '本图合成，全国合计 100,000 点（见百科「产出」）', get: (p) => p.yields?.[k] ?? null });
  return M;
}
function cityMetrics() {
  const M = [
    { key: 'pop', label: '人口（全市常住）', unit: '人', fmtV: wan, year: '2025 年末（港澳 2021）', src: '各市 2025 年统计公报；54 市为估算（标 ≈）', get: (c) => (c.pop ? { v: c.pop.value, est: !!c.pop.est, year: c.pop.year } : null) },
    { key: 'gdp', label: 'GDP', unit: '亿元', fmtV: yuanYi, year: '2025', src: '各市 2025 年统计公报（多经聚汇数据汇编）；推算值标 ≈', get: (c) => (c.gdp ? { v: c.gdp.value, est: !!(c.gdp.method && !/^reported|official/.test(c.gdp.method)), year: c.gdp.year } : null) },
    { key: 'gdppc', label: '人均 GDP', unit: '元', fmtV: int, year: '2025', src: '官方人均 GDP，或 GDP ÷ 常住人口（标 ≈）', get: (c) => (c.gdpPerCap ? { v: c.gdpPerCap.value, est: !!c.gdpPerCap.est } : null) },
    { key: 'income', label: '居民人均可支配收入', unit: '元', fmtV: int, col: 'livelihood.income', layer: 'livelihood', yearNote: '最新公报年份（2022–2025，见单元格）',
      get: (c) => { const v = tv('city', 'livelihood.income', c.adcode), e = tv('city', 'livelihood.incomeEst', c.adcode), y = tv('city', 'livelihood.incomeYear', c.adcode); if (v != null) return { v, year: y }; return e != null ? { v: e, est: true, year: y } : null; } },
    { key: 'college', label: '大学文化程度', unit: '人/10万人', fmtV: int, col: 'census.collegePer100k', layer: 'census', year: '2020（七普）', get: (c) => tv('city', 'census.collegePer100k', c.adcode) },
    { key: 'eduyears', label: '平均受教育年限', unit: '年', fmtV: dec(2), col: 'census.avgYears15', layer: 'census', year: '2020（七普）', get: (c) => tv('city', 'census.avgYears15', c.adcode) },
    { key: 'urban', label: '城镇化率', unit: '%', fmtV: dec(1), col: 'livelihood.urbanRate', layer: 'livelihood', year: '最新公报', get: (c) => tv('city', 'livelihood.urbanRate', c.adcode) },
    { key: 'doctors', label: '每千人医师', unit: '人', fmtV: dec(2), col: 'livelihood.doctorsPer1k', layer: 'livelihood', year: '最新公报 / 2024 年鉴', get: (c) => tv('city', 'livelihood.doctorsPer1k', c.adcode) },
  ];
  for (const [k, n] of YK) M.push({ key: 'y_' + k, label: n, unit: '点', fmtV: int, yield: k, year: '随分量（本图合成）', src: '本图合成，全国合计 100,000 点（见百科「产出」）', get: (c) => c.yields?.[k] ?? null });
  return M;
}
const metricsOf = (level) => (level === 'prov' ? provMetrics() : cityMetrics()).filter((m) => !m.yield || noFaith(m.yield));
// 字段说明里的内部引用（meta.xxx、表号、URL 提示）不对外显示
const cleanDesc = (d) => {
  if (!d) return '';
  const t = STORE.humanize(String(d))
    .replace(/[；;，,]?[^；;，,（(]*(meta\.[\w.]+|URL 见)[^；;，,）)]*/g, '') // 「每省原文 URL 见 meta.xxx」之类
    .replace(/（\s*）|\(\s*\)/g, '').replace(/[；;，,\s]+$/, '').trim();
  return t.length > 70 ? t.slice(0, 70) + '…' : t;
};
// 年份与来源：显式给出的优先；否则取 table.json 字段说明 + 图层来源（与百科「数据来源」同源）
function metaOf(level, m) {
  const tm = m.col ? tMeta(level === 'prov' ? 'province' : 'city', m.col) : null;
  const year = m.yearNote || m.year || (STORE.meta(m.layer)?.year ? String(STORE.meta(m.layer).year).split('（')[0] : '');
  const src = m.src || [layerSrc(m.layer), cleanDesc(tm?.desc)].filter(Boolean).join('；');
  return { year, src, title: tm ? `${tm.label}：${tm.desc || ''}` : '' };
}
const norm = (x) => (x == null ? null : typeof x === 'object' ? (isN(x.v) ? x : null) : isN(x) ? { v: x } : null);

function rowsOf(level) {
  const civ = STORE.layers.civ;
  if (level === 'prov') return (civ.provinces || []).filter((p) => !NOSTATS.has(p.adcode)).map((p) => ({ ad: p.adcode, name: p.name, sub: '', raw: p }));
  return (civ.cities || []).map((c) => ({ ad: c.adcode, name: c.name, sub: c.provName && c.provName !== c.name ? c.provName.replace(/(省|市|自治区|壮族|回族|维吾尔|特别行政区)+$/, '') : '', raw: c }));
}

// ---------- 渲染 ----------
function render() {
  if (!EL) return;
  const { level, key, dir } = state;
  const ms = metricsOf(level); const m = ms.find((x) => x.key === key) || ms[0]; state.key = m.key;
  const rows = rowsOf(level).map((r) => ({ ...r, cells: Object.fromEntries(ms.map((x) => [x.key, norm(x.get(r.raw))])) }));
  const val = (r) => r.cells[m.key]?.v;
  rows.sort((a, b) => { const x = val(a), y = val(b); if (x == null && y == null) return a.name.localeCompare(b.name, 'zh'); if (x == null) return 1; if (y == null) return -1; return dir === 'asc' ? x - y : y - x; });
  let k = 0; for (const r of rows) r.rank = val(r) == null ? null : ++k;
  const missing = rows.length - k;
  const mm = metaOf(level, m);
  const cell = (x, c) => {
    const o = r0(c); if (!o) return '<td class="n nd">暂无</td>';
    const yr = o.year && !/^20(25)$/.test(String(o.year)) && x.yearNote ? `<small class="yr">${esc(o.year)}</small>` : '';
    return `<td class="n${x.key === m.key ? ' on' : ''}" title="${esc(o.est ? '估算值' : '')}">${o.est ? '≈' : ''}${esc(x.fmtV(o.v))}${yr}</td>`;
  };
  const r0 = (c) => c;
  EL.querySelector('.rk-body').innerHTML = `
    <div class="rk-metric">
      <div class="rk-mname"><b>${esc(m.label)}</b> <small>${esc(m.unit)}</small> · ${dir === 'desc' ? '从高到低' : '从低到高'}</div>
      <div class="rk-msrc"><span>年份：${esc(mm.year || '—')}</span><span title="${esc(mm.title)}">来源：${esc(mm.src || '—')}</span>${missing ? `<span class="warn">${missing} 个${level === 'prov' ? '省' : '城市'}暂无此项，排在最后</span>` : ''}</div>
      <button class="btn rk-paint" type="button">🎨 按此指标给地图上色</button>
    </div>
    <div class="rk-scroll" tabindex="0" aria-label="排行表，可横向滚动">
      <table class="rk-t">
        <thead><tr><th class="rk-rk">名次</th><th class="rk-nm">${level === 'prov' ? '省区市' : '城市'}</th>${ms.map((x) => { const xm = metaOf(level, x); return `<th class="n${x.key === m.key ? ' on' : ''}" data-key="${x.key}" aria-sort="${x.key === m.key ? (dir === 'desc' ? 'descending' : 'ascending') : 'none'}" title="${esc(`${x.label}（${x.unit}）\n年份：${xm.year}\n来源：${xm.src}`)}"><button type="button">${esc(x.label)}${x.key === m.key ? (dir === 'desc' ? ' ▼' : ' ▲') : ''}</button><small>${esc(x.unit)}</small></th>`; }).join('')}</tr></thead>
        <tbody>${rows.map((r) => `<tr data-ad="${r.ad}" tabindex="0"><td class="rk-rk">${r.rank ?? '—'}</td><td class="rk-nm"><span>${esc(r.name)}</span>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</td>${ms.map((x) => cell(x, r.cells[x.key])).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>
    <div class="rk-foot">点表头排序；点一行在地图上定位。≈ = 估算 / 推算值；「暂无」= 现有数据里没有这一项，不是零。年份不是 2025 的数值在单元格右下角注明。</div>`;
  EL.querySelectorAll('.rk-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.level === level));
}

// ---------- 按指标上色：视角 rank:<level>:<key> ----------
const CLASS_PAL = ['#4a3a1a', '#7a5a1c', '#b0801f', '#e0ab3c', '#f7dc8f']; // 5 档，暗 → 亮（金色系，与金币色阶一致）
async function rankLens(level, key) {
  if (!T) T = await STORE.loadTable();
  const m = metricsOf(level).find((x) => x.key === key); if (!m) return null;
  const CL = APP.mods.civlenses;
  const id = `rank:${level}:${key}`;
  return {
    id, group: '排行', label: `${m.label}（${level === 'prov' ? '省级' : '城市'}排行）`, desc: `按${level === 'prov' ? '省' : '城市'}的「${m.label}」分五档上色（每档单位数相同）`, layers: ['civ'], rank: true,
    available: () => true,
    compute(store) {
      const units = new Map(rowsOf(level).map((r) => [r.ad, norm(m.get(r.raw))?.v ?? null]));
      const vals = [...units.values()].filter(isN).sort((a, b) => a - b);
      const q = (p) => vals[Math.min(vals.length - 1, Math.floor(p * vals.length))];
      const br = [q(0.2), q(0.4), q(0.6), q(0.8)];
      const cls = (v) => (v == null ? -1 : v < br[0] ? 0 : v < br[1] ? 1 : v < br[2] ? 2 : v < br[3] ? 3 : 4);
      const g = store.grid, ctys = store.counties;
      const unitOf = (i) => { const ci = g.county[i]; if (ci < 0) return null; const c = ctys[ci]; return level === 'prov' ? c.prov : c.city; };
      const f = m.fmtV;
      const lab = [`< ${f(br[0])}`, `${f(br[0])} – ${f(br[1])}`, `${f(br[1])} – ${f(br[2])}`, `${f(br[2])} – ${f(br[3])}`, `≥ ${f(br[3])}`];
      return {
        color: (i) => { const o = CL?.outsideFill?.(i); if (o) return o; const v = units.get(unitOf(i)); const c = cls(v); return c < 0 ? (CL?.nd ? CL.nd(i) : '#2a2f36') : CLASS_PAL[c]; },
        legend: { type: 'cats', unit: m.unit, items: CLASS_PAL.map((c, k) => [c, lab[k]]).reverse() },
        legendExtra: `<div class="lx-meta"><div><b>年份</b>${esc(metaOf(level, m).year)}</div><div><b>来源</b>${esc(metaOf(level, m).src)}</div><div><b>分档</b>按${level === 'prov' ? '省' : '城市'}数五等分（每档约 ${Math.round(vals.length / 5)} 个），格子取所在${level === 'prov' ? '省' : '城市'}的值；暂无数据的为深灰</div></div>`,
        tooltip: (i) => { const u = unitOf(i); if (u == null) return ''; const v = units.get(u); const name = level === 'prov' ? store.provName(u) : store.cityName(u); return `${esc(name)} · ${esc(m.label)}：<b>${v == null ? '暂无' : esc(f(v)) + ' ' + esc(m.unit)}</b>`; },
      };
    },
  };
}
async function paint() {
  const L = await rankLens(state.level, state.key); if (!L) return;
  await APP.setLens(L);
  if (window.innerWidth <= 720) close();
}

// ---------- 打开 / 关闭 ----------
async function open(level, key, dir) {
  if (level) state.level = level === 'city' ? 'city' : 'prov';
  if (key) state.key = key;
  if (dir) state.dir = dir === 'asc' ? 'asc' : 'desc';
  if (!EL) build();
  EL.hidden = false; document.body.classList.add('rk-open');
  if (!T) { EL.querySelector('.rk-body').innerHTML = '<div class="rk-loading">正在载入统计表…</div>'; try { T = await STORE.loadTable(); } catch (e) { EL.querySelector('.rk-body').innerHTML = `<div class="rk-loading">统计表载入失败：${esc(e.message)}</div>`; return; } }
  render();
  APP.urlState?.schedule?.('state');
}
function close() { if (!EL || EL.hidden) return; EL.hidden = true; document.body.classList.remove('rk-open'); APP.urlState?.schedule?.('state'); }
const isOpen = () => !!EL && !EL.hidden;
function build() {
  EL = document.createElement('section'); EL.id = 'rankings'; EL.className = 'panel'; EL.hidden = true;
  EL.setAttribute('role', 'dialog'); EL.setAttribute('aria-label', '排行榜');
  EL.innerHTML = `<header class="rk-head"><span class="rk-title">🏆 排行榜</span><span class="rk-tabs" role="tablist"><button type="button" role="tab" data-level="prov">省级 · 31</button><button type="button" role="tab" data-level="city">城市</button></span><button class="icon-btn rk-x" type="button" aria-label="关闭排行榜">✕</button></header><div class="rk-body"></div>`;
  document.getElementById('stage').appendChild(EL);
  EL.addEventListener('click', (e) => {
    if (e.target.closest('.rk-x')) { close(); return; }
    const tab = e.target.closest('.rk-tabs button'); if (tab) { state.level = tab.dataset.level; render(); APP.urlState?.schedule?.('state'); return; }
    const th = e.target.closest('th[data-key]');
    if (th) { const k = th.dataset.key; state.dir = state.key === k && state.dir === 'desc' ? 'asc' : 'desc'; state.key = k; render(); APP.urlState?.schedule?.('state'); return; }
    if (e.target.closest('.rk-paint')) { paint(); return; }
    const tr = e.target.closest('tr[data-ad]'); if (tr) locate(+tr.dataset.ad);
  });
  EL.addEventListener('keydown', (e) => { const tr = e.target.closest?.('tr[data-ad]'); if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); locate(+tr.dataset.ad); } });
}
function locate(ad) {
  const name = state.level === 'prov' ? STORE.provName(ad) : STORE.cityName(ad);
  if (window.innerWidth <= 720) close(); // 手机：先收起排行榜，露出地图
  APP.focusPlace({ kind: state.level === 'prov' ? 'province' : 'city', ad, name });
  APP.announce?.(`已定位到${name}`);
}

export async function install(app) {
  APP = app; STORE = app.store;
  if (!STORE.has('civ')) return;
  if (!document.querySelector('link[data-mod="rankings"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/rankings.css'; l.dataset.mod = 'rankings'; document.head.appendChild(l); }
  app.topButtons('排行', '排行榜：省级与城市，按人口、GDP、收入、教育、六项产出等排序，可按指标给地图上色', () => (isOpen() ? close() : open()), '🏆');
  app.openRankings = open;
  if (typeof app.addEscLayer === 'function') app.addEscLayer(35, isOpen, close);
  // 分享链接里的 lens=rank:<level>:<key>
  app.lensFactories.push((id) => { const m = /^rank:(prov|city):([\w]+)$/.exec(id); return m ? rankLens(m[1], m[2]) : null; });
  // 地址：rank=<level>:<key>:<dir>
  app.urlExtras.push({
    serialize: () => (isOpen() ? `rank=${state.level}:${state.key}:${state.dir}` : null),
    apply: async (s, { initial }) => {
      if (s.rank) { const [lv, k, d] = String(s.rank).split(':'); await open(lv, k, d); }
      else if (!initial && isOpen()) close();
    },
  });
}
