// 九位顾问：从 data/layers/*.json（含 civ.json）计算数据驱动的「顾问简报」。
// 不下载任何数据、不写任何手工数字：每条洞见的数字都由图层字段现算，并在 evidence 里列出字段。
// 输出 data/layers/advisors.json（顶层 insights 数组，无 hex 字段），随后运行 node pipeline/90-bundle.mjs。
//
// 胡焕庸线：黑龙江黑河（127.50°E, 50.25°N）— 云南腾冲（98.49°E, 25.02°N）两点连线（几何定义，非统计数）。
// 东南/西北两侧的面积、人口、GDP 等份额都由格（hex 中心经纬度）现算，格值来自各领域图层。
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadGrid, loadCounties, HEX_AREA_KM2, project } from '../lib/grid.mjs';

const grid = loadGrid();
const C = loadCounties();
const LD = path.join(ROOT, 'data/layers');
const L = {};
for (const f of fs.readdirSync(LD)) {
  if (!f.endsWith('.json') || f === 'advisors.json') continue;
  try { const j = JSON.parse(fs.readFileSync(path.join(LD, f), 'utf8')); L[j.id || f.replace(/\.json$/, '')] = j; } catch (e) { console.warn('skip', f, e.message); }
}
const has = (id) => !!L[id];

// ---------------- 工具 ----------------
const isNum = (v) => typeof v === 'number' && isFinite(v);
const provName = {}; for (const c of Object.values(C.byAdcode)) provName[c.prov] = c.provName;
const cityName = (ad) => C.cities[ad]?.name || provName[ad] || String(ad);
const cName = (ad) => { const c = C.byAdcode[ad]; return c ? c.name : String(ad); };
const cFull = (ad) => { const c = C.byAdcode[ad]; if (!c) return String(ad); return c.cityName && c.cityName !== c.name && c.cityName !== c.provName ? `${c.provName}${c.cityName}${c.name}` : `${c.provName}${c.name === c.provName ? '' : c.name}`; };
const ctFull = (ad) => { const c = C.cities[ad]; if (!c) return provName[ad] || String(ad); return c.provName && c.provName !== c.name ? `${c.provName}${c.name}` : c.name; };
const pName = (ad) => provName[ad] || String(ad);
// 不在主网格上的单位（三沙市等 offGrid）不参与排名，否则地图无法飞到那里
const gridCities = new Set(); for (const c of Object.values(C.byAdcode)) if (c.hexes?.length) gridCities.add(c.city);
const onGrid = (level, ad) => (level === 'county' ? (C.byAdcode[ad]?.hexes?.length || 0) > 0 : level === 'city' ? gridCities.has(ad) || !C.cities[ad] : true);
const isMainland = (ad) => { const p = Math.floor(+ad / 10000) * 10000; return ![710000, 810000, 820000].includes(p); };

function col(layer, level, field) {
  const fld = L[layer]?.[level]?.[field];
  if (!fld) return null;
  const m = new Map();
  for (const [k, v] of Object.entries(fld.values || {})) if (isNum(v) && isMainland(k) && onGrid(level, +k)) m.set(+k, v);
  m.label = fld.label; m.unit = fld.unit || ''; m.layer = layer; m.level = level; m.field = field;
  return m;
}
function strCol(layer, level, field) {
  const fld = L[layer]?.[level]?.[field]; if (!fld) return null;
  const m = new Map(); for (const [k, v] of Object.entries(fld.values || {})) if (v != null && v !== '' && isMainland(k)) m.set(+k, v);
  m.label = fld.label; return m;
}
const hexF = (layer, field) => L[layer]?.hex?.[field]?.values || null;
const sorted = (m, desc = true) => [...m.entries()].sort((a, b) => (desc ? b[1] - a[1] : a[1] - b[1]));
const sum = (m) => { let s = 0; for (const v of m.values()) s += v; return s; };
function ratio(a, b, f = (x, y) => x / y, filter = () => true) {
  const m = new Map(); for (const [k, x] of a) { const y = b.get(k); if (isNum(y) && y > 0 && filter(k, x, y)) m.set(k, f(x, y)); } return m;
}
function pearson(xm, ym, { logx = false, logy = false, filter = null } = {}) {
  const xs = [], ys = [];
  for (const [k, x] of xm) {
    const y = ym.get(k); if (!isNum(x) || !isNum(y)) continue;
    if (filter && !filter(k, x, y)) continue;
    if ((logx && x <= 0) || (logy && y <= 0)) continue;
    xs.push(logx ? Math.log10(x) : x); ys.push(logy ? Math.log10(y) : y);
  }
  const n = xs.length; if (n < 8) return { r: NaN, n };
  const mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  return { r: sxy / Math.sqrt(sxx * syy), n };
}
// 数字格式
function sig(v, d = 3) { if (!isNum(v)) return '—'; if (v === 0) return '0'; const p = Math.pow(10, d - Math.ceil(Math.log10(Math.abs(v)))); const r = Math.round(v * p) / p; return Math.abs(r) >= 1e4 ? r.toLocaleString('en-US') : String(+r.toPrecision(d)); }
function big(v, unit = '') {
  if (!isNum(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e8) return sig(v / 1e8) + ' 亿' + unit;
  if (a >= 1e4) return sig(v / 1e4) + ' 万' + unit;
  return sig(v) + (unit ? ' ' + unit : '');
}
const pct = (v, d = 1) => (isNum(v) ? (v * 100).toFixed(d) + '%' : '—');
const rr = (r) => (isNum(r) ? (r >= 0 ? '+' : '−') + Math.abs(r).toFixed(2) : '—');
function rWord(r) { const a = Math.abs(r); const s = a >= 0.7 ? '强' : a >= 0.4 ? '中等' : a >= 0.2 ? '弱' : '几乎没有'; return a < 0.2 ? '几乎没有线性相关' : `${s}${r > 0 ? '正' : '负'}相关`; }
const fmtList = (arr) => arr.join('、');

// 胡焕庸线（东南侧 = true）
const HU = { a: [98.49, 25.02], b: [127.5, 50.25] };
// 在本网格的 Albers 等积圆锥投影上取两点直线（经纬度平面上的直线会把成都等划到西北侧）
const HUa = project(...HU.a), HUb = project(...HU.b);
const huSide = (lon, lat) => { const p = project(lon, lat); return (HUb[0] - HUa[0]) * (p[1] - HUa[1]) - (HUb[1] - HUa[1]) * (p[0] - HUa[0]); };
const EAST_SIGN = Math.sign(huSide(121.47, 31.23)); // 以上海所在侧为东南侧
const eastOfHu = (lon, lat) => Math.sign(huSide(lon, lat)) === EAST_SIGN;
const hexEast = grid.hexes.map((h) => eastOfHu(h.lon, h.lat));
const mainlandHex = grid.hexes.map((h) => h.land > 0 && h.county != null && isMainland(h.county));
function huSplit(values, { weightArea = false } = {}) {
  let e = 0, w = 0;
  for (let i = 0; i < grid.count; i++) {
    if (!mainlandHex[i]) continue;
    const v = weightArea ? grid.hexes[i].land * HEX_AREA_KM2 : values[i];
    if (!isNum(v)) continue;
    if (hexEast[i]) e += v; else w += v;
  }
  return { east: e, west: w, eastShare: e / (e + w) };
}
function huMean(values, weights) { // 加权均值（东/西）
  let es = 0, ew = 0, ws = 0, ww = 0;
  for (let i = 0; i < grid.count; i++) {
    if (!mainlandHex[i]) continue; const v = values[i]; const wt = weights ? weights[i] : grid.hexes[i].land;
    if (!isNum(v) || !isNum(wt) || wt <= 0) continue;
    if (hexEast[i]) { es += v * wt; ew += wt; } else { ws += v * wt; ww += wt; }
  }
  return { east: es / ew, west: ws / ww };
}
const countyEast = new Map(Object.values(C.byAdcode).map((c) => [c.adcode, eastOfHu(c.lon, c.lat)]));

// 来源（按图层取发布者）
const srcOf = (...layers) => [...new Set(layers.flatMap((id) => (L[id]?.sources || []).map((s) => s.publisher || s.name)))].slice(0, 5);
const ev = (layer, level, field) => ({ layer, level, field, label: L[layer]?.[level]?.[field]?.label || L[layer]?.hex?.[field]?.label || field });

// ---------------- 洞见收集 ----------------
const insights = [];
let seq = 0;
function add(advisor, o) {
  const id = `${advisor}-${++seq}`;
  const lens = o.lens ? (Array.isArray(o.lens) ? o.lens : [o.lens]) : [];
  // 校验视角字段存在（hex 级）
  const lensOk = lens.filter((s) => { const [layer, field] = s.split('.'); return !!L[layer]?.hex?.[field]; });
  insights.push({
    id, advisor, kind: o.kind || 'ranking', title: o.title, text: o.text,
    evidence: o.evidence || [], sources: o.sources || [], resolution: o.resolution || '',
    stats: o.stats || undefined,
    action: { lens: lensOk[0] ? `auto:${lensOk[0]}` : null, lensField: lensOk[0] || null, lensAlt: lensOk.slice(1), place: o.place || null },
  });
}
const safe = (name, fn) => { try { fn(); } catch (e) { console.warn('  insight failed:', name, e.message); } };

// 共用列
const pop20 = col('population', 'county', 'pop2020');
const cityPop = col('population', 'city', 'pop2025');
const provPop = col('population', 'province', 'pop2025');
const gdpC = col('economy', 'county', 'gdp2024');
const gdpCity = col('economy', 'city', 'gdp2025');
const gdpProv = col('economy', 'province', 'gdp2025');
const gdpMethod = strCol('economy', 'county', 'gdpMethod');

// ======================= 科技顾问 =======================
safe('sci-rd-prov', () => {
  const rd = col('science', 'province', 'rd2025'); const tot = sum(rd); const top = sorted(rd).slice(0, 3);
  const share = top.reduce((s, [, v]) => s + v, 0) / tot;
  add('science', { title: 'R&D 经费：三省占全国近四成', kind: 'ranking',
    text: `2025 年研发经费前三：${top.map(([k, v]) => `${pName(k)} ${sig(v, 4)} 亿元`).join('、')}，合计占 31 省总额 ${sig(tot, 4)} 亿元的 ${pct(share)}。`,
    evidence: [ev('science', 'province', 'rd2025')], sources: srcOf('science'), resolution: '省级统计值（科技经费投入统计公报）；地图上的格值是按人口与科研机构摊分的模型值。',
    lens: 'science.rdModel', place: { kind: 'province', ad: top[0][0] } });
});
safe('sci-intensity', () => {
  const it = col('science', 'province', 'rdIntensity2025'); const s = sorted(it); const hi = s[0], lo = s[s.length - 1];
  add('science', { title: `研发强度：${pName(hi[0])}是${pName(lo[0])}的 ${sig(hi[1] / lo[1], 2)} 倍`, kind: 'contrast',
    text: `R&D 投入强度（R&D 经费 / GDP）最高的是${pName(hi[0])} ${hi[1]}%，其次${s.slice(1, 3).map(([k, v]) => `${pName(k)} ${v}%`).join('、')}；最低的是${pName(lo[0])} ${lo[1]}%。`,
    evidence: [ev('science', 'province', 'rdIntensity2025')], sources: srcOf('science'), resolution: '省级统计值。',
    lens: 'science.rdIntensity', place: { kind: 'province', ad: hi[0] } });
});
safe('sci-univ-city', () => {
  const u = col('science', 'city', 'univCount'); const s = sorted(u).slice(0, 5); const tot = sum(u);
  const df = col('science', 'city', 'univDoubleFirst'); const dft = sum(df); const dtop = sorted(df)[0];
  add('science', { title: `${cityName(dtop[0])}独占全国 ${pct(dtop[1] / dft, 0)} 的双一流高校`, kind: 'outlier',
    text: `全国 ${tot} 所普通高校中，最多的城市是${s.map(([k, v]) => `${cityName(k)} ${v} 所`).join('、')}。双一流高校更集中：${cityName(dtop[0])}一地 ${dtop[1]} 所，占全国 ${dft} 所的 ${pct(dtop[1] / dft)}。`,
    evidence: [ev('science', 'city', 'univCount'), ev('science', 'city', 'univDoubleFirst')], sources: srcOf('science'), resolution: '高校按校址坐标落到城市（点数据）。',
    lens: ['science.univDoubleFirst', 'science.univCount'], place: { kind: 'city', ad: dtop[0] } });
});
safe('sci-county-ni', () => {
  const ni = col('science', 'county', 'natureIndexShare'); const s = sorted(ni); const tot = sum(ni);
  const kl = col('science', 'county', 'keyLabs'); const klTop = sorted(kl)[0];
  add('science', { title: `${cName(s[0][0])}：一个区的 Nature Index 份额占全国 ${pct(s[0][1] / tot, 0)}`, kind: 'outlier',
    text: `按机构所在县区汇总，Nature Index 份额最高的是${cFull(s[0][0])}（${sig(s[0][1])}），占全国合计 ${sig(tot)} 的 ${pct(s[0][1] / tot)}；其后是${s.slice(1, 4).map(([k, v]) => `${cFull(k)}（${sig(v)}）`).join('、')}。全国重点实验室最多的县区是${cFull(klTop[0])}，${klTop[1]} 个。`,
    evidence: [ev('science', 'county', 'natureIndexShare'), ev('science', 'county', 'keyLabs')], sources: srcOf('science'), resolution: '机构点位按坐标落县。',
    lens: 'science.natureIndexShare', place: { kind: 'county', ad: s[0][0] } });
});
safe('sci-corr-rd-gdppc', () => {
  const it = col('science', 'province', 'rdIntensity2025'); const pc = col('economy', 'province', 'gdpPerCapita2025');
  const { r, n } = pearson(it, pc);
  add('science', { title: `研发强度与人均 GDP：r = ${rr(r)}（${n} 省）`, kind: 'correlation',
    text: `跨省看，R&D 投入强度与 2025 年人均地区生产总值${rWord(r)}（Pearson r = ${rr(r)}，n = ${n}）。越富的省份把越大比例的 GDP 投入研发——但这只是相关，不说明因果方向。`,
    evidence: [ev('science', 'province', 'rdIntensity2025'), ev('economy', 'province', 'gdpPerCapita2025')], sources: srcOf('science', 'economy'), resolution: '省级统计值。',
    stats: { r: +r.toFixed(3), n }, lens: 'science.rdIntensity' });
});
safe('sci-corr-city', () => {
  const sc = col('civ', 'city', 'science'); const { r, n } = pearson(sc, gdpCity, { logx: true, logy: true });
  const top = sorted(sc).slice(0, 5); const tot = sum(sc);
  add('science', { title: `科技产出前五城占全国 ${pct(top.reduce((s, [, v]) => s + v, 0) / tot, 0)}`, kind: 'correlation',
    text: `《文明》科技点（50% R&D 摊分 + 35% 科研机构 + 15% Nature Index）前五：${top.map(([k, v]) => `${cityName(k)} ${sig(v)}`).join('、')}，合计占全国 ${pct(top.reduce((s, [, v]) => s + v, 0) / tot)}。科技点与 GDP 在对数尺度上${rWord(r)}（r = ${rr(r)}，n = ${n} 个地级单位）。`,
    evidence: [ev('civ', 'city', 'science'), ev('economy', 'city', 'gdp2025')], sources: srcOf('civ', 'science', 'economy'), resolution: '科技点是合成指标（权重为设计选择，见 sources/civ.md）。',
    stats: { r: +r.toFixed(3), n }, lens: 'civ.science', place: { kind: 'city', ad: top[0][0] } });
});
safe('sci-hu', () => {
  const u = hexF('science', 'univCount'); const p = hexF('population', 'pop');
  const su = huSplit(u), sp = huSplit(p);
  add('science', { title: `胡焕庸线东南：${pct(su.eastShare)} 的高校`, kind: 'regional',
    text: `沿黑河—腾冲线把格子分成两半：东南侧集中了 ${pct(su.eastShare)} 的普通高校（${Math.round(su.east)} 所 vs 西北 ${Math.round(su.west)} 所），与人口份额 ${pct(sp.eastShare)} 几乎一致——高校跟着人走。`,
    evidence: [ev('science', 'hex', 'univCount'), ev('population', 'hex', 'pop')], sources: srcOf('science', 'population'), resolution: '按格中心所在侧划分；跨线的格整体归入一侧。',
    lens: 'science.univCount' });
});
safe('sci-census-sci', () => {
  const so = col('census', 'city', 'sciOneIn'); if (!so) return; const s = sorted(so, false);
  add('science', { title: `${cityName(s[0][0])}：每 ${sig(s[0][1], 2)} 名就业者就有 1 名科技人员`, kind: 'outlier',
    text: `七普长表中，科研人员 + 工程技术人员 + IT 服务人员占就业比例最高的地级单位是${s.slice(0, 3).map(([k, v]) => `${cityName(k)}（每 ${sig(v, 2)} 人 1 名）`).join('、')}；最低的是${cityName(s[s.length - 1][0])}（每 ${sig(s[s.length - 1][1], 3)} 人 1 名）。`,
    evidence: [ev('census', 'city', 'sciOneIn')], sources: srcOf('census'), resolution: `仅 ${so.size} 个地级单位有七普长表职业数据（10% 抽样）。`,
    place: { kind: 'city', ad: s[0][0] } });
});

// ======================= 经济顾问 =======================
safe('eco-prov', () => {
  const s = sorted(gdpProv); const tot = sum(gdpProv); const t5 = s.slice(0, 5);
  add('economy', { title: `五省贡献全国 ${pct(t5.reduce((a, [, v]) => a + v, 0) / tot, 0)} 的 GDP`, kind: 'ranking',
    text: `2025 年地区生产总值前五：${t5.map(([k, v]) => `${pName(k)} ${big(v * 1e8, '元')}`).join('、')}，合计占 31 省总和 ${big(tot * 1e8, '元')} 的 ${pct(t5.reduce((a, [, v]) => a + v, 0) / tot)}。最小的${pName(s[s.length - 1][0])}为 ${big(s[s.length - 1][1] * 1e8, '元')}。`,
    evidence: [ev('economy', 'province', 'gdp2025')], sources: srcOf('economy'), resolution: '省级统计值。',
    lens: ['civ.gold', 'economy.gdp'], place: { kind: 'province', ad: s[0][0] } });
});
safe('eco-pc-prov', () => {
  const pc = col('economy', 'province', 'gdpPerCapita2025'); const s = sorted(pc); const hi = s[0], lo = s[s.length - 1];
  add('economy', { title: `人均 GDP：${pName(hi[0])}是${pName(lo[0])}的 ${sig(hi[1] / lo[1], 2)} 倍`, kind: 'contrast',
    text: `2025 年人均地区生产总值最高的是${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${big(v, '元')}`).join('、')}；最低的是${s.slice(-2).map(([k, v]) => `${pName(k)} ${big(v, '元')}`).join('、')}。`,
    evidence: [ev('economy', 'province', 'gdpPerCapita2025')], sources: srcOf('economy'), resolution: '省级统计值。',
    lens: ['civ.gold', 'economy.gdp'], place: { kind: 'province', ad: hi[0] } });
});
safe('eco-lorenz', () => {
  const s = sorted(gdpC); const tot = sum(gdpC); const k1 = Math.ceil(s.length * 0.01), k10 = Math.ceil(s.length * 0.1);
  const a1 = s.slice(0, k1).reduce((a, [, v]) => a + v, 0) / tot, a10 = s.slice(0, k10).reduce((a, [, v]) => a + v, 0) / tot;
  const half = (() => { let acc = 0, i = 0; for (; i < s.length; i++) { acc += s[i][1]; if (acc >= tot / 2) break; } return i + 1; })();
  add('economy', { title: `${half} 个县区产出全国一半 GDP`, kind: 'outlier',
    text: `把 ${s.length} 个县级单位按 2024 年 GDP 排序：前 1%（${k1} 个）占 ${pct(a1)}，前 10%（${k10} 个）占 ${pct(a10)}；只需前 ${half} 个（${pct(half / s.length)}）就凑够全国一半。榜首是${s.slice(0, 3).map(([k, v]) => `${cFull(k)} ${big(v * 1e8, '元')}`).join('、')}。`,
    evidence: [ev('economy', 'county', 'gdp2024'), ev('economy', 'county', 'gdpMethod')], sources: srcOf('economy'), resolution: `县级 GDP 只有 ${[...gdpMethod.values()].filter((m) => m === 'reported' || m === 'city=reported').length} 个为官方实报，其余多为在地级市内按 Chen 2022 栅格与七普人口估算（见 gdpMethod）。`,
    lens: ['civ.gold', 'economy.gdp'], place: { kind: 'county', ad: s[0][0] } });
});
safe('eco-pc-county', () => {
  const rep = new Map([...gdpC].filter(([k]) => ['reported', 'city=reported'].includes(gdpMethod.get(k))));
  const pc = ratio(rep, pop20, (g, p) => (g * 1e8) / p, (k, g, p) => p >= 50000);
  const s = sorted(pc);
  add('economy', { title: `实报县里人均 GDP 最高：${cName(s[0][0])}`, kind: 'outlier',
    text: `只看 GDP 为官方实报的县级单位（${pc.size} 个，人口 ≥ 5 万），2024 GDP ÷ 七普人口最高的是${s.slice(0, 3).map(([k, v]) => `${cFull(k)}（${big(v, '元')}）`).join('、')}；最低是${cFull(s[s.length - 1][0])}（${big(s[s.length - 1][1], '元')}），相差 ${sig(s[0][1] / s[s.length - 1][1], 2)} 倍。`,
    evidence: [ev('economy', 'county', 'gdp2024'), ev('economy', 'county', 'gdpMethod'), ev('population', 'county', 'pop2020')], sources: srcOf('economy', 'population'), resolution: '分母用 2020 年七普人口（与 2024 GDP 年份不同，人口流入区会偏高）；估算县不参与，避免模型自证。',
    lens: ['civ.gold', 'economy.gdp'], place: { kind: 'county', ad: s[0][0] } });
});
safe('eco-hu', () => {
  const g = huSplit(hexF('economy', 'gdp')); const a = huSplit(null, { weightArea: true }); const p = huSplit(hexF('population', 'pop'));
  add('economy', { title: `胡焕庸线东南：${pct(a.eastShare, 0)} 的国土，${pct(g.eastShare, 0)} 的 GDP`, kind: 'regional',
    text: `东南侧面积 ${big(a.east, 'km²')}（${pct(a.eastShare)}），人口 ${pct(p.eastShare)}，2025 GDP ${pct(g.eastShare)}。西北侧地均 GDP 只有东南侧的 ${pct((g.west / a.west) / (g.east / a.east))}；人均 GDP 是东南侧的 ${pct((g.west / p.west) / (g.east / p.east))}。`,
    evidence: [ev('economy', 'hex', 'gdp'), ev('population', 'hex', 'pop')], sources: srcOf('economy', 'population'), resolution: '格级 GDP 为县级 GDP 摊分，按格中心所在侧划分。',
    stats: { eastAreaShare: +a.eastShare.toFixed(4), eastPopShare: +p.eastShare.toFixed(4), eastGdpShare: +g.eastShare.toFixed(4) }, lens: ['civ.gold', 'economy.gdp'] });
});
safe('eco-f500', () => {
  const f = col('cities', 'city', 'fortune500'); const s = sorted(f).filter(([, v]) => v > 0); const tot = sum(f);
  const la = col('cities', 'city', 'listedA'); const ls = sorted(la).slice(0, 3); const lt = sum(la);
  add('economy', { title: `${cityName(s[0][0])}坐拥 ${s[0][1]} 家世界 500 强总部`, kind: 'ranking',
    text: `数据中大陆世界 500 强总部共 ${tot} 家，分布在 ${s.length} 个城市：${s.slice(0, 4).map(([k, v]) => `${cityName(k)} ${v} 家`).join('、')}。A 股上市公司最多的是${ls.map(([k, v]) => `${cityName(k)} ${v} 家`).join('、')}（全国 ${lt} 家）。`,
    evidence: [ev('cities', 'city', 'fortune500'), ev('cities', 'city', 'listedA')], sources: srcOf('cities'), resolution: '按总部注册地落到城市。',
    lens: 'cities.listedA', place: { kind: 'city', ad: s[0][0] } });
});
safe('eco-corr-income', () => {
  const pc = col('economy', 'city', 'gdpPerCapita'); const inc = col('livelihood', 'city', 'income');
  const { r, n } = pearson(pc, inc, { logx: true, logy: true });
  const ratioM = ratio(inc, pc, (i, g) => i / g); const s = sorted(ratioM);
  add('economy', { title: `人均 GDP 与收入同向，但收入占比差很多：r = ${rr(r)}`, kind: 'correlation',
    text: `地级市人均 GDP 与居民人均可支配收入在对数尺度上${rWord(r)}（r = ${rr(r)}，n = ${n}）。收入占人均 GDP 比例最高的是${s.slice(0, 2).map(([k, v]) => `${cityName(k)}（${pct(v, 0)}）`).join('、')}，最低的是${s.slice(-2).map(([k, v]) => `${cityName(k)}（${pct(v, 0)}）`).join('、')}——资源型、重工业城市的产值更多留在企业而非居民。`,
    evidence: [ev('economy', 'city', 'gdpPerCapita'), ev('livelihood', 'city', 'income')], sources: srcOf('economy', 'livelihood'), resolution: `只有同时公布两项的 ${n} 个地级单位参与；收入年份 2023–2024 混合。`,
    stats: { r: +r.toFixed(3), n }, lens: 'livelihood.income', place: { kind: 'city', ad: s[s.length - 1][0] } });
});

// ======================= 农业顾问 =======================
const nat = L.agriculture?.national2025?.values || {};
safe('agr-grain', () => {
  const g = col('agriculture', 'province', 'grainOutput2025'); const s = sorted(g); const tot = nat.grain || sum(g); const t3 = s.slice(0, 3);
  add('agriculture', { title: `${pName(t3[0][0])}产粮全国第一`, kind: 'ranking',
    text: `2025 年粮食总产量前三：${t3.map(([k, v]) => `${pName(k)} ${sig(v, 4)} 万吨`).join('、')}，合计占全国 ${sig(tot, 5)} 万吨的 ${pct(t3.reduce((a, [, v]) => a + v, 0) / tot)}。最少的是${pName(s[s.length - 1][0])}，${sig(s[s.length - 1][1])} 万吨。`,
    evidence: [ev('agriculture', 'province', 'grainOutput2025')], sources: srcOf('agriculture'), resolution: '省级统计值（国家统计局公告）；格级粮食是 SPAM2010 作物格局校准到 2025 省总量的模型值。',
    lens: ['agriculture.grain', 'civ.food'], place: { kind: 'province', ad: t3[0][0] } });
});
safe('agr-percap', () => {
  const g = col('agriculture', 'province', 'grainOutput2025'); const pc = ratio(g, provPop, (x, p) => (x * 1e7) / p); const s = sorted(pc);
  const natPc = (nat.grain * 1e7) / sum(provPop);
  add('agriculture', { title: `人均粮食：${pName(s[0][0])} ${Math.round(s[0][1])} 公斤，${pName(s[s.length - 1][0])}仅 ${Math.round(s[s.length - 1][1])} 公斤`, kind: 'contrast',
    text: `2025 粮食产量 ÷ 2025 年末常住人口：最高${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${Math.round(v)} 公斤`).join('、')}，全国约 ${Math.round(natPc)} 公斤；最低${s.slice(-3).map(([k, v]) => `${pName(k)} ${Math.round(v)} 公斤`).join('、')}。粮仓在东北与中原，消费在沿海。`,
    evidence: [ev('agriculture', 'province', 'grainOutput2025'), ev('population', 'province', 'pop2025')], sources: srcOf('agriculture', 'population'), resolution: '省级；产量 2025 年、人口 2025 年末。',
    lens: ['agriculture.grain', 'civ.food'], place: { kind: 'province', ad: s[0][0] } });
});
safe('agr-yield', () => {
  const y = col('agriculture', 'province', 'grainYield2025'); const s = sorted(y);
  add('agriculture', { title: `单产冠军：${pName(s[0][0])} ${Math.round(s[0][1])} 公斤/公顷`, kind: 'outlier',
    text: `2025 年粮食单产最高${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${Math.round(v)}`).join('、')}（公斤/公顷）；最低${s.slice(-2).map(([k, v]) => `${pName(k)} ${Math.round(v)}`).join('、')}，相差 ${sig(s[0][1] / s[s.length - 1][1], 2)} 倍。`,
    evidence: [ev('agriculture', 'province', 'grainYield2025')], sources: srcOf('agriculture'), resolution: '省级统计值。',
    lens: ['agriculture.grain', 'civ.food'], place: { kind: 'province', ad: s[0][0] } });
});
safe('agr-cotton', () => {
  const c = col('agriculture', 'province', 'cottonOutput2025'); const s = sorted(c); const tot = nat.cotton || sum(c);
  add('agriculture', { title: `${pName(s[0][0])}：全国 ${pct(s[0][1] / tot, 0)} 的棉花`, kind: 'outlier',
    text: `2025 年全国棉花 ${sig(tot)} 万吨，${pName(s[0][0])}一省 ${sig(s[0][1], 4)} 万吨，占 ${pct(s[0][1] / tot)}；第二名${pName(s[1][0])}仅 ${sig(s[1][1])} 万吨。`,
    evidence: [ev('agriculture', 'province', 'cottonOutput2025')], sources: srcOf('agriculture'), resolution: '省级统计值。',
    lens: 'agriculture.cotton', place: { kind: 'province', ad: s[0][0] } });
});
safe('agr-county', () => {
  const g = col('agriculture', 'county', 'grain'); const s = sorted(g); const tot = sum(g);
  add('agriculture', { title: `产粮第一县（模型）：${cName(s[0][0])}`, kind: 'ranking',
    text: `按格网模型汇总到县，粮食产量最高的是${s.slice(0, 4).map(([k, v]) => `${cFull(k)}（${big(v * 1000, '公斤')}）`).join('、')}。前 100 个县占全国模型总量的 ${pct(s.slice(0, 100).reduce((a, [, v]) => a + v, 0) / tot)}。`,
    evidence: [ev('agriculture', 'county', 'grain')], sources: srcOf('agriculture'), resolution: '县值是 SPAM2010 作物格局 × 2025 省总量的模型分配，不是县统计数；面积大的县天然靠前。',
    lens: ['agriculture.grain', 'civ.food'], place: { kind: 'county', ad: s[0][0] } });
});
safe('agr-sheep', () => {
  const sh = col('agriculture', 'county', 'sheep'); const go = col('agriculture', 'county', 'goats'); const pg = col('agriculture', 'county', 'pigs');
  const ruminant = new Map([...sh].map(([k, v]) => [k, v + (go.get(k) || 0)]));
  const ratioM = ratio(ruminant, pop20, (x, p) => x / p, (k, x, p) => p >= 10000); const s = sorted(ratioM);
  const pigPop = ratio(pg, pop20, (x, p) => x / p, (k, x, p) => p >= 10000); const sp = sorted(pigPop);
  add('agriculture', { title: `${cName(s[0][0])}：每人 ${Math.round(s[0][1])} 只羊`, kind: 'outlier',
    text: `GLW4 2015 牲畜格网汇总到县，羊（绵羊+山羊）÷ 人口最高的是${s.slice(0, 3).map(([k, v]) => `${cFull(k)}（每人 ${sig(v, 2)} 只）`).join('、')}。`,
    evidence: [ev('agriculture', 'county', 'sheep'), ev('agriculture', 'county', 'goats'), ev('agriculture', 'county', 'pigs'), ev('population', 'county', 'pop2020')], sources: srcOf('agriculture', 'population'), resolution: '牲畜为 2015 年 5′ 栅格模型（存栏密度），人口 2020；仅人口 ≥ 1 万的县。',
    lens: 'agriculture.sheep', place: { kind: 'county', ad: s[0][0] } });
});
safe('agr-corr-precip', () => {
  const cf = col('terrain', 'county', 'cropFrac'); const pr = col('terrain', 'county', 'precip'); const { r, n } = pearson(pr, cf);
  const rice = col('agriculture', 'county', 'rice'); const gr = col('agriculture', 'county', 'grain');
  const rs = ratio(rice, gr, (a, b) => a / b, (k, a, b) => b > 1000); const r2 = pearson(pr, rs);
  add('agriculture', { title: `降水越多的县稻谷占比越高：r = ${rr(r2.r)}`, kind: 'correlation',
    text: `跨县看，年降水量与耕地比例${rWord(r)}（r = ${rr(r)}，n = ${n}）——耕地更多由地形决定；但降水与稻谷占粮食比重${rWord(r2.r)}（r = ${rr(r2.r)}，n = ${r2.n}），南稻北麦一目了然。`,
    evidence: [ev('terrain', 'county', 'precip'), ev('terrain', 'county', 'cropFrac'), ev('agriculture', 'county', 'rice'), ev('agriculture', 'county', 'grain')], sources: srcOf('terrain', 'agriculture'), resolution: '降水为 1970–2000 常年值；作物结构为模型县值。',
    stats: { r: +r2.r.toFixed(3), n: r2.n }, lens: 'agriculture.rice' });
});
safe('agr-hu', () => {
  const g = huSplit(hexF('agriculture', 'grain')); const lv = huSplit(hexF('agriculture', 'livestockUnits')); const a = huSplit(null, { weightArea: true });
  add('agriculture', { title: `胡焕庸线东南：${pct(g.eastShare, 0)} 的粮食，西北：${pct(1 - lv.eastShare, 0)} 的牲畜`, kind: 'regional',
    text: `东南侧（${pct(a.eastShare)} 的国土）产出 ${pct(g.eastShare)} 的粮食；西北侧粮食仅 ${pct(1 - g.eastShare)}，却拥有 ${pct(1 - lv.eastShare)} 的牲畜单位——农耕与游牧的分界在数据里依旧清晰。`,
    evidence: [ev('agriculture', 'hex', 'grain'), ev('agriculture', 'hex', 'livestockUnits')], sources: srcOf('agriculture'), resolution: '格级模型值，按格中心所在侧划分。',
    lens: 'agriculture.livestockUnits' });
});

// ======================= 工业顾问 =======================
safe('ind-city', () => {
  const p = col('civ', 'city', 'production'); const s = sorted(p).slice(0, 5); const tot = sum(p);
  add('industry', { title: `生产力之都：${cityName(s[0][0])}`, kind: 'ranking',
    text: `《文明》生产力点（60% 第二产业增加值 + 21% 发电 + 19% 采掘）前五：${s.map(([k, v]) => `${cityName(k)} ${sig(v)}`).join('、')}，合计 ${pct(s.reduce((a, [, v]) => a + v, 0) / tot)}（全国 = 100,000 点）。`,
    evidence: [ev('civ', 'city', 'production')], sources: srcOf('civ', 'economy', 'energy'), resolution: '合成指标；第二产业为县级 GDP × 产业占比，权重为设计选择。',
    lens: 'civ.production', place: { kind: 'city', ad: s[0][0] } });
});
safe('ind-secondary', () => {
  const s2 = col('economy', 'province', 'secondary2025'); const sh = ratio(s2, gdpProv, (a, b) => a / b); const s = sorted(sh);
  const big2 = sorted(s2).slice(0, 3);
  add('industry', { title: `工业比重最高：${pName(s[0][0])} ${pct(s[0][1], 0)}`, kind: 'contrast',
    text: `2025 年第二产业增加值占 GDP 比重最高的是${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${pct(v)}`).join('、')}，最低的是${s.slice(-2).map(([k, v]) => `${pName(k)} ${pct(v)}`).join('、')}。总量上，第二产业最大的是${big2.map(([k, v]) => `${pName(k)} ${big(v * 1e8, '元')}`).join('、')}。`,
    evidence: [ev('economy', 'province', 'secondary2025'), ev('economy', 'province', 'gdp2025')], sources: srcOf('economy'), resolution: '省级统计值。',
    lens: 'economy.gdpSecondary', place: { kind: 'province', ad: s[0][0] } });
});
safe('ind-coal', () => {
  const c = col('energy', 'province', 'coalOutput2024'); const s = sorted(c); const tot = sum(c); const t3 = s.slice(0, 3);
  add('industry', { title: `三省挖出全国 ${pct(t3.reduce((a, [, v]) => a + v, 0) / tot, 0)} 的煤`, kind: 'ranking',
    text: `2024 年原煤产量：${t3.map(([k, v]) => `${pName(k)} ${sig(v)} 亿吨`).join('、')}，合计占有数据省份总和 ${sig(tot)} 亿吨的 ${pct(t3.reduce((a, [, v]) => a + v, 0) / tot)}。`,
    evidence: [ev('energy', 'province', 'coalOutput2024')], sources: srcOf('energy'), resolution: `省级统计值（${c.size} 省有产量）；地图上的格值是按煤矿点摊分的估算。`,
    lens: 'energy.coalOutputEst', place: { kind: 'province', ad: t3[0][0] } });
});
safe('ind-elec', () => {
  const ss = col('energy', 'province', 'elecSelfSufficiency2024'); const s = sorted(ss);
  add('industry', { title: `电力输出大省：${pName(s[0][0])}发电是用电的 ${sig(s[0][1], 2)} 倍`, kind: 'contrast',
    text: `2024 年发电量 ÷ 全社会用电量：最高${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${sig(v, 2)}`).join('、')}（向外送电）；最低${s.slice(-3).map(([k, v]) => `${pName(k)} ${sig(v, 2)}`).join('、')}（靠外来电）。`,
    evidence: [ev('energy', 'province', 'elecSelfSufficiency2024')], sources: srcOf('energy'), resolution: '省级统计值。',
    lens: 'energy.genEstGWh', place: { kind: 'province', ad: s[0][0] } });
});
safe('ind-plant', () => {
  const pts = (L.energy.points || []).filter((p) => p.kind === 'power_plant' && isNum(p.props?.capacityMW)).sort((a, b) => b.props.capacityMW - a.props.capacityMW);
  const tot = pts.reduce((a, p) => a + p.props.capacityMW, 0); const t5 = pts.slice(0, 5); const ad = t5[0].props.county;
  const hydro = t5.filter((p) => p.props.fuel === 'hydro').length;
  add('industry', { title: `最大电站：${t5[0].name} ${big(t5[0].props.capacityMW * 1000, 'kW')}`, kind: 'outlier',
    text: `有装机数据的 ${pts.length} 座电厂中，最大的五座是${t5.map((p) => `${p.name}（${sig(p.props.capacityMW / 1000, 3)} GW）`).join('、')}，其中 ${hydro} 座是水电，五座合计占有坐标装机 ${sig(tot / 1000, 4)} GW 的 ${pct(t5.reduce((a, p) => a + p.props.capacityMW, 0) / tot)}。`,
    evidence: [{ layer: 'energy', level: 'points', field: 'capacityMW', label: '电厂装机（点）' }], sources: srcOf('energy'), resolution: '电厂底表约 2020 年（GPPD + Wikidata + OSM），之后新建电厂可能缺失。',
    lens: 'energy.capHydroMW', place: ad ? { kind: 'county', ad: +ad } : null });
});
safe('ind-clean', () => {
  const cs = col('energy', 'province', 'cleanShare2025'); const s = sorted(cs);
  const gt = col('energy', 'province', 'genTotal2025'); const w = [...cs].reduce((a, [k, v]) => a + v * (gt.get(k) || 0), 0) / sum(gt);
  add('industry', { title: `清洁电力：${pName(s[0][0])} ${pct(s[0][1], 0)}，${pName(s[s.length - 1][0])} ${pct(s[s.length - 1][1], 0)}`, kind: 'contrast',
    text: `2025 年（Ember）非化石发电占比最高${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${pct(v, 0)}`).join('、')}，最低${s.slice(-3).map(([k, v]) => `${pName(k)} ${pct(v, 0)}`).join('、')}；按发电量加权全国约 ${pct(w, 0)}。`,
    evidence: [ev('energy', 'province', 'cleanShare2025'), ev('energy', 'province', 'genTotal2025')], sources: srcOf('energy'), resolution: '省级（Ember 2025）。',
    lens: ['energy.genHydroGWh', 'energy.genWindGWh'], place: { kind: 'province', ad: s[0][0] } });
});
safe('ind-mfg', () => {
  const c = col('census', 'county', 'indC'); if (!c) return; const s = sorted(c);
  const e = col('census', 'county', 'ind_electronics'); const es = sorted(e);
  add('industry', { title: `${cName(s[0][0])}：${pct(s[0][1], 0)} 的就业在制造业`, kind: 'outlier',
    text: `七普长表就业结构中，制造业占比最高的县区是${s.slice(0, 3).map(([k, v]) => `${cFull(k)}（${pct(v, 0)}）`).join('、')}；电子设备制造占比最高的是${es.slice(0, 2).map(([k, v]) => `${cFull(k)}（${pct(v, 0)}）`).join('、')}。`,
    evidence: [ev('census', 'county', 'indC'), ev('census', 'county', 'ind_electronics')], sources: srcOf('census'), resolution: `仅 ${c.size} 个县区公开了七普长表行业数据（10% 抽样）。`,
    place: { kind: 'county', ad: s[0][0] } });
});
safe('ind-mining', () => {
  const re = col('mining', 'county', 'sites_rareEarth'); const ms = col('mining', 'city', 'mineralScore'); const s = sorted(ms).slice(0, 3);
  const reS = sorted(re); const reP = new Map(); for (const [k, v] of re) { const p = C.byAdcode[k]?.prov; reP.set(p, (reP.get(p) || 0) + v); } const rp = sorted(reP);
  add('industry', { title: `矿产得分最高：${cityName(s[0][0])}`, kind: 'ranking',
    text: `按已知矿山/矿床点加权，矿产得分最高的地级单位是${s.map(([k, v]) => `${cityName(k)}（${sig(v)}）`).join('、')}。稀土矿点共 ${sum(re)} 处，最多的省份是${rp.slice(0, 3).map(([k, v]) => `${pName(k)} ${v} 处`).join('、')}。`,
    evidence: [ev('mining', 'city', 'mineralScore'), ev('mining', 'county', 'sites_rareEarth')], sources: srcOf('mining'), resolution: '点位数据（USGS 等），反映已登记矿点，不等于储量或产量。',
    lens: 'mining.mineralScore', place: { kind: 'city', ad: s[0][0] } });
});

// ======================= 文化顾问 =======================
safe('cul-city', () => {
  const c = col('civ', 'city', 'culture'); const s = sorted(c).slice(0, 5); const tot = sum(c);
  add('culture', { title: `文化之都：${cityName(s[0][0])}`, kind: 'ranking',
    text: `《文明》文化点（70% 文化得分 + 30% 旅游得分）前五：${s.map(([k, v]) => `${cityName(k)} ${sig(v)}`).join('、')}，合计占全国 ${pct(s.reduce((a, [, v]) => a + v, 0) / tot)}。`,
    evidence: [ev('civ', 'city', 'culture')], sources: srcOf('civ', 'culture'), resolution: '合成指标（世界遗产、国保、博物馆、名城名镇、非遗、5A 景区等加权）。',
    lens: 'civ.culture', place: { kind: 'city', ad: s[0][0] } });
});
safe('cul-wenbao', () => {
  const w = col('culture', 'province', 'wenbao'); const s = sorted(w); const tot = sum(w);
  const pp = ratio(w, gdpProv, (a, b) => a / (b / 1e4)); const sp = sorted(pp);
  add('culture', { title: `国保最多：${pName(s[0][0])} ${s[0][1]} 处`, kind: 'ranking',
    text: `全国重点文物保护单位在大陆 31 省共 ${tot} 处${(() => { const raw = L.culture?.province?.wenbao?.values || {}; const x = [810000, 820000].reduce((t, k) => t + (isNum(raw[k]) ? raw[k] : 0), 0); return x ? `（另有港澳 ${x} 处，全部合计 ${tot + x} 处）` : ''; })()}；按坐标落省，最多的是${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${v} 处`).join('、')}。若按每万亿元 GDP 计，${pName(sp[0][0])}以 ${Math.round(sp[0][1])} 处遥遥领先——文物大省未必是经济大省。`,
    evidence: [ev('culture', 'province', 'wenbao'), ev('economy', 'province', 'gdp2025')], sources: srcOf('culture', 'economy'), resolution: '点位按坐标落省。',
    lens: 'culture.wenbao', place: { kind: 'province', ad: s[0][0] } });
});
safe('cul-wonder', () => {
  const ws = (L.civ.wonders || []).filter((w) => w.kind === 'heritage' || w.kind === 'natural').sort((a, b) => (b.value || 0) - (a.value || 0));
  const t = ws.slice(0, 3); const allW = L.civ.wonders || []; const byCity = new Map(); for (const w of allW) if (w.city) byCity.set(w.city, (byCity.get(w.city) || 0) + 1);
  const bc = [...byCity].sort((a, b) => b[1] - a[1]);
  add('culture', { title: `最受关注的奇观：${t[0].name}`, kind: 'ranking',
    text: `按 2025 年维基百科浏览量（中+英），遗产类奇观前三：${t.map((w) => `${w.name}（${big(w.value, '次')}）`).join('、')}。全部 ${allW.length} 座奇观中，${cityName(bc[0][0])}独揽 ${bc[0][1]} 座，其次${bc.slice(1, 3).map(([k, v]) => `${cityName(k)} ${v} 座`).join('、')}。`,
    evidence: [{ layer: 'civ', level: 'wonders', field: 'value', label: '奇观（按公开规则选出）' }, ev('culture', 'hex', 'pageviews')], sources: srcOf('civ', 'culture'), resolution: '奇观由公开规则排名选出（见 sources/civ.md）。',
    lens: 'culture.whs', place: t[0].city ? { kind: 'city', ad: t[0].city } : null });
});
safe('cul-ich', () => {
  const ich = col('culture', 'county', 'ich'); const s = sorted(ich);
  const ichP = ratio(ich, pop20, (a, p) => (a / p) * 1e5, (k, a, p) => p >= 100000); const sp = sorted(ichP);
  add('culture', { title: `非遗密度：${cName(sp[0][0])}每十万人 ${sig(sp[0][1], 2)} 项`, kind: 'outlier',
    text: `国家级非遗代表性项目按申报地落县：总数最多的是${s.slice(0, 3).map(([k, v]) => `${cFull(k)} ${v} 项`).join('、')}（省会主城区常代表全省申报）；按人口算（人口 ≥ 10 万），最密集的是${sp.slice(0, 3).map(([k, v]) => `${cFull(k)}（${sig(v, 2)} 项/十万人）`).join('、')}。`,
    evidence: [ev('culture', 'county', 'ich'), ev('population', 'county', 'pop2020')], sources: srcOf('culture', 'population'), resolution: '非遗项目按申报地区落县。',
    lens: 'culture.ich', place: { kind: 'county', ad: sp[0][0] } });
});
safe('cul-corr', () => {
  const cs = col('culture', 'city', 'cultureScore'); const { r, n } = pearson(cs, gdpCity, { logx: true, logy: true });
  const res = new Map(); { const xs = [], ys = [], ks = []; for (const [k, x] of cs) { const y = gdpCity.get(k); if (x > 0 && y > 0) { xs.push(Math.log10(y)); ys.push(Math.log10(x)); ks.push(k); } }
    const n2 = xs.length, mx = xs.reduce((a, b) => a + b) / n2, my = ys.reduce((a, b) => a + b) / n2; let b = 0, d = 0; for (let i = 0; i < n2; i++) { b += (xs[i] - mx) * (ys[i] - my); d += (xs[i] - mx) ** 2; } b /= d;
    for (let i = 0; i < n2; i++) res.set(ks[i], ys[i] - (my + b * (xs[i] - mx))); }
  const s = sorted(res).slice(0, 3);
  add('culture', { title: `文化与财富：r = ${rr(r)}，但有「文化超配」城市`, kind: 'correlation',
    text: `地级单位文化得分与 GDP 在对数尺度上${rWord(r)}（r = ${rr(r)}，n = ${n}）。按回归线算，文化得分比其经济体量预期高出最多的是${s.map(([k, v]) => `${cityName(k)}（${sig(Math.pow(10, v), 2)} 倍）`).join('、')}。`,
    evidence: [ev('culture', 'city', 'cultureScore'), ev('economy', 'city', 'gdp2025')], sources: srcOf('culture', 'economy'), resolution: '文化得分为点位加权合成（见 sources/culture.md）。',
    stats: { r: +r.toFixed(3), n }, lens: 'culture.cultureScore', place: { kind: 'city', ad: s[0][0] } });
});
safe('cul-hu', () => {
  const w = huSplit(hexF('culture', 'wenbao')); const wh = huSplit(hexF('culture', 'whs')); const a = huSplit(null, { weightArea: true });
  add('culture', { title: `胡焕庸线东南：${pct(w.eastShare, 0)} 的国保`, kind: 'regional',
    text: `东南侧集中了 ${pct(w.eastShare)} 的全国重点文物保护单位（${Math.round(w.east)} vs ${Math.round(w.west)} 处）和 ${pct(wh.eastShare)} 的世界遗产点位；西北侧占国土 ${pct(1 - a.eastShare)}，文物密度只有东南的 ${pct((w.west / a.west) / (w.east / a.east))}。`,
    evidence: [ev('culture', 'hex', 'wenbao'), ev('culture', 'hex', 'whs')], sources: srcOf('culture'), resolution: '按格中心所在侧划分。',
    lens: 'culture.wenbao' });
});
safe('cul-historic', () => {
  const hc = col('culture', 'province', 'historicCity'); const s = sorted(hc); const tot = sum(hc);
  const hv = col('culture', 'province', 'historicVillage'); const sv = sorted(hv);
  add('culture', { title: `历史文化名城：${pName(s[0][0])}最多`, kind: 'ranking',
    text: `${tot} 座国家历史文化名城中，最多的是${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${v} 座`).join('、')}；中国历史文化名村最多的是${sv.slice(0, 3).map(([k, v]) => `${pName(k)} ${v} 个`).join('、')}。`,
    evidence: [ev('culture', 'province', 'historicCity'), ev('culture', 'province', 'historicVillage')], sources: srcOf('culture'), resolution: '名录按坐标落省。',
    lens: 'culture.historicVillage', place: { kind: 'province', ad: sv[0][0] } });
});

// ======================= 宗教顾问 =======================
const TRAD = { n_buddhist: '汉传佛教', n_tibetan: '藏传佛教', n_theravada: '南传佛教', n_taoist: '道教', n_folk: '民间信仰/祠庙', n_muslim: '伊斯兰教', n_catholic: '天主教', n_christian: '基督教新教等', n_other: '其他' };
safe('rel-total', () => {
  const sites = col('religion', 'county', 'sites'); const tot = sum(sites);
  const parts = Object.entries(TRAD).map(([f, n]) => [n, sum(col('religion', 'county', f))]).sort((a, b) => b[1] - a[1]);
  add('religion', { title: `地图上的 ${big(tot, '处')}宗教场所`, kind: 'ranking',
    text: `OSM/Wikidata 快照中大陆共 ${tot.toLocaleString('en-US')} 处宗教场所；按传统：${parts.slice(0, 5).map(([n, v]) => `${n} ${v.toLocaleString('en-US')}（${pct(v / tot, 0)}）`).join('、')}。注意：这是制图密度，不是官方登记数。`,
    evidence: Object.keys(TRAD).map((f) => ev('religion', 'county', f)), sources: srcOf('religion'), resolution: 'OSM 场所覆盖率因地区与宗教差异很大（清真寺覆盖率约 3%，见 sources/religion.md）。',
    lens: ['civ.faith', 'religion.faithBlend'] });
});
safe('rel-dominant', () => {
  const d = strCol('religion', 'county', 'dominantTradition'); const cnt = new Map(); for (const v of d.values()) cnt.set(v, (cnt.get(v) || 0) + 1);
  const s = [...cnt].sort((a, b) => b[1] - a[1]);
  add('religion', { title: `${s[0][1]} 个县以${s[0][0].split('/')[0]}场所为主`, kind: 'ranking',
    text: `${d.size} 个有场所记录的县中，按场所数的主导传统：${s.slice(0, 5).map(([k, v]) => `${k.split('/')[0]} ${v} 县`).join('、')}。`,
    evidence: [ev('religion', 'county', 'dominantTradition')], sources: srcOf('religion'), resolution: '按县内 OSM/Wikidata 场所数取最多者；场所少的县结论不稳。',
    lens: 'religion.dominant' });
});
safe('rel-tibetan', () => {
  const t = col('religion', 'county', 'n_tibetan'); const byP = new Map(); for (const [k, v] of t) { const p = C.byAdcode[k]?.prov; byP.set(p, (byP.get(p) || 0) + v); } const s = [...byP].sort((a, b) => b[1] - a[1]); const tot = sum(t);
  const m = col('religion', 'county', 'n_muslim'); const byM = new Map(); for (const [k, v] of m) { const p = C.byAdcode[k]?.prov; byM.set(p, (byM.get(p) || 0) + v); } const sm = [...byM].sort((a, b) => b[1] - a[1]);
  add('religion', { title: `藏传佛教场所：${pct(s.slice(0, 3).reduce((a, [, v]) => a + v, 0) / tot, 0)} 在三省区`, kind: 'regional',
    text: `藏传佛教（含苯教）场所 ${tot} 处，最多的是${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${v}`).join('、')}；伊斯兰教场所最多的是${sm.slice(0, 3).map(([k, v]) => `${pName(k)} ${v}`).join('、')}。`,
    evidence: [ev('religion', 'county', 'n_tibetan'), ev('religion', 'county', 'n_muslim')], sources: srcOf('religion'), resolution: 'OSM 场所计数，按县代码汇总到省。',
    lens: 'religion.n_tibetan', place: { kind: 'province', ad: s[0][0] } });
});
safe('rel-percap', () => {
  const sp = col('religion', 'county', 'sitesPer10k'); const pp = new Map([...sp].filter(([k]) => (pop20.get(k) || 0) >= 50000)); const s = sorted(pp);
  add('religion', { title: `场所最密：${cName(s[0][0])}每万人 ${sig(s[0][1], 2)} 处`, kind: 'outlier',
    text: `人口 ≥ 5 万的县里，每万人宗教场所最多的是${s.slice(0, 3).map(([k, v]) => `${cFull(k)}（${sig(v, 2)}）`).join('、')}；全国县中位数为 ${sig(s[Math.floor(s.length / 2)][1], 2)}。`,
    evidence: [ev('religion', 'county', 'sitesPer10k')], sources: srcOf('religion', 'population'), resolution: 'OSM 制图密度影响很大。',
    lens: ['religion.sites', 'religion.faithBlend'], place: { kind: 'county', ad: s[0][0] } });
});
safe('rel-survey', () => {
  const b = col('religion', 'province', 'surveyBuddhism'); const c = col('religion', 'province', 'surveyChristianity'); const sb = sorted(b), sc = sorted(c);
  add('religion', { title: `调查：佛教信仰比例最高的是${pName(sb[0][0])}`, kind: 'contrast',
    text: `2009–2012 年抽样调查估计，佛教信仰比例最高${sb.slice(0, 3).map(([k, v]) => `${pName(k)} ${sig(v, 3)}%`).join('、')}；基督教比例最高${sc.slice(0, 3).map(([k, v]) => `${pName(k)} ${sig(v, 3)}%`).join('、')}。`,
    evidence: [ev('religion', 'province', 'surveyBuddhism'), ev('religion', 'province', 'surveyChristianity')], sources: srcOf('religion'), resolution: `省级调查估计（佛教 ${b.size} 省、基督教 ${c.size} 省有数据），格级信众是省比例 × 格人口。`,
    lens: ['religion.buddhistEst', 'religion.christianEst'], place: { kind: 'province', ad: sb[0][0] } });
});
safe('rel-key', () => {
  const pts = (L.religion.points || []).filter((p) => p.props?.list); const byList = new Map(); const byProv = new Map();
  for (const p of pts) { byList.set(p.props.list, (byList.get(p.props.list) || 0) + 1); const ad = +p.props.county; const pr = C.byAdcode[ad]?.prov; if (pr) byProv.set(pr, (byProv.get(pr) || 0) + 1); }
  const s = [...byProv].sort((a, b) => b[1] - a[1]);
  add('religion', { title: `重点寺观与名山：${pName(s[0][0])}最多`, kind: 'ranking',
    text: `名录共 ${pts.length} 处（${[...byList].map(([k, v]) => `${k} ${v}`).join('；')}）。按省：${s.slice(0, 4).map(([k, v]) => `${pName(k)} ${v}`).join('、')}。`,
    evidence: [{ layer: 'religion', level: 'points', field: 'key_temple', label: '全国重点寺院/宫观与名山（点）' }], sources: srcOf('religion'), resolution: '1983 年国务院确定的名录及传统名山，按坐标落县。',
    lens: 'religion.keySites', place: { kind: 'province', ad: s[0][0] } });
});
safe('rel-corr', () => {
  const sp = col('religion', 'county', 'sitesPer10k'); const ms = col('census', 'county', 'minorityShare'); if (!ms) return;
  const { r, n } = pearson(ms, sp, { filter: (k) => (pop20.get(k) || 0) >= 20000 });
  const el = col('terrain', 'county', 'elevMean'); const r2 = pearson(el, sp, { filter: (k) => (pop20.get(k) || 0) >= 20000 });
  add('religion', { title: `少数民族比例与场所密度：r = ${rr(r)}`, kind: 'correlation',
    text: `跨县看，少数民族人口比例与每万人宗教场所${rWord(r)}（r = ${rr(r)}，n = ${n}）；平均海拔与场所密度${rWord(r2.r)}（r = ${rr(r2.r)}，n = ${r2.n}）——高原寺院密集。`,
    evidence: [ev('census', 'county', 'minorityShare'), ev('religion', 'county', 'sitesPer10k'), ev('terrain', 'county', 'elevMean')], sources: srcOf('census', 'religion', 'terrain'), resolution: `民族比例只有 ${ms.size} 个县公开；仅人口 ≥ 2 万的县。`,
    stats: { r: +r.toFixed(3), n }, lens: 'religion.n_tibetan' });
});

// ======================= 人口顾问 =======================
safe('pop-hu', () => {
  const p = huSplit(hexF('population', 'pop')); const a = huSplit(null, { weightArea: true });
  add('population', { title: `胡焕庸线：${pct(a.eastShare, 0)} 的国土住着 ${pct(p.eastShare, 1)} 的人`, kind: 'regional',
    text: `用 WorldPop/七普格网现算：东南侧面积 ${pct(a.eastShare)}，人口 ${big(p.east, '人')}（${pct(p.eastShare)}）；西北侧 ${pct(1 - a.eastShare)} 的土地只住着 ${big(p.west, '人')}。人口密度相差 ${Math.round((p.east / a.east) / (p.west / a.west))} 倍。`,
    evidence: [ev('population', 'hex', 'pop')], sources: srcOf('population'), resolution: '格级人口（2020），按格中心所在侧划分。',
    stats: { eastAreaShare: +a.eastShare.toFixed(4), eastPopShare: +p.eastShare.toFixed(4) }, lens: ['population.density', 'population.pop'] });
});
safe('pop-growth', () => {
  const g = col('population', 'county', 'growth1020'); const f = new Map([...g].filter(([k]) => (pop20.get(k) || 0) >= 100000)); const s = sorted(f);
  add('population', { title: `十年人口增长最快：${cName(s[0][0])} +${Math.round(s[0][1])}%`, kind: 'outlier',
    text: `2010→2020（人口 ≥ 10 万的县区）增长最快的是${s.slice(0, 3).map(([k, v]) => `${cFull(k)} +${Math.round(v)}%`).join('、')}；减少最多的是${s.slice(-3).map(([k, v]) => `${cFull(k)} ${Math.round(v)}%`).join('、')}。`,
    evidence: [ev('population', 'county', 'growth1020')], sources: srcOf('population'), resolution: '六普/七普县级常住人口；部分县区边界调整会放大变化。',
    lens: 'population.growth1020', place: { kind: 'county', ad: s[0][0] } });
});
safe('pop-prov', () => {
  const g = col('population', 'province', 'growth1020'); const s = sorted(g); const neg = s.filter(([, v]) => v < 0);
  add('population', { title: `${neg.length} 个省份十年人口减少`, kind: 'contrast',
    text: `2010→2020 省级人口增长最快的是${s.slice(0, 3).map(([k, v]) => `${pName(k)} +${sig(v, 3)}%`).join('、')}；减少的有${neg.map(([k, v]) => `${pName(k)} ${sig(v, 2)}%`).join('、')}。`,
    evidence: [ev('population', 'province', 'growth1020')], sources: srcOf('population'), resolution: '省级普查值。',
    lens: 'population.growth1020', place: { kind: 'province', ad: s[s.length - 1][0] } });
});
safe('pop-age', () => {
  const o = col('population', 'county', 'share65p'); const y = col('population', 'county', 'share0_14');
  const fo = new Map([...o].filter(([k]) => (pop20.get(k) || 0) >= 50000)); const so = sorted(fo); const sy = sorted(new Map([...y].filter(([k]) => (pop20.get(k) || 0) >= 50000)));
  add('population', { title: `最老的县：${cName(so[0][0])}，${sig(so[0][1], 3)}% 在 65 岁以上`, kind: 'outlier',
    text: `七普（人口 ≥ 5 万）65 岁及以上占比最高的是${so.slice(0, 3).map(([k, v]) => `${cFull(k)} ${sig(v, 3)}%`).join('、')}；0–14 岁占比最高的是${sy.slice(0, 3).map(([k, v]) => `${cFull(k)} ${sig(v, 3)}%`).join('、')}。`,
    evidence: [ev('population', 'county', 'share65p'), ev('population', 'county', 'share0_14')], sources: srcOf('population'), resolution: '县级普查值。',
    lens: 'population.share65p', place: { kind: 'county', ad: so[0][0] } });
});
safe('pop-corr', () => {
  const o = col('population', 'county', 'share65p'); const g = col('population', 'county', 'growth1020');
  const { r, n } = pearson(g, o, { filter: (k, x) => x > -60 && x < 200 });
  add('population', { title: `人口流出与老龄化：r = ${rr(r)}`, kind: 'correlation',
    text: `跨县看，2010→2020 人口增长率与 65 岁以上占比${rWord(r)}（r = ${rr(r)}，n = ${n}）：年轻人走了，留下的人口自然更老。`,
    evidence: [ev('population', 'county', 'growth1020'), ev('population', 'county', 'share65p')], sources: srcOf('population'), resolution: '县级普查值；剔除增长率 < −60% 或 > 200% 的县（多为区划调整）。',
    stats: { r: +r.toFixed(3), n }, lens: 'population.share65p' });
});
safe('pop-density', () => {
  const d = col('population', 'county', 'density2020'); const s = sorted(d);
  const u = new Map([...col('population', 'city', 'urbanRate2020')].filter(([k]) => (cityPop.get(k) || 0) >= 300000)); const su = sorted(u);
  add('population', { title: `最密的县区：${cName(s[0][0])}每 km² ${big(s[0][1], '人')}`, kind: 'outlier',
    text: `七普人口密度最高的是${s.slice(0, 3).map(([k, v]) => `${cFull(k)}（${big(v)}）`).join('、')} 人/km²；最低的是${cFull(s[s.length - 1][0])}（${sig(s[s.length - 1][1], 2)} 人/km²）。地级城镇化率从${cityName(su[0][0])} ${sig(su[0][1], 3)}% 到${cityName(su[su.length - 1][0])} ${sig(su[su.length - 1][1], 3)}%。`,
    evidence: [ev('population', 'county', 'density2020'), ev('population', 'city', 'urbanRate2020')], sources: srcOf('population'), resolution: '县级普查值。',
    lens: 'population.density', place: { kind: 'county', ad: s[0][0] } });
});
safe('pop-edu', () => {
  const b = col('census', 'city', 'bachelorPlusPer100k'); if (!b) return; const s = sorted(b);
  const pc = col('census', 'city', 'collegePer100k'); const inc = col('livelihood', 'city', 'income'); const { r, n } = pearson(pc, inc);
  add('population', { title: `本科率最高：${cityName(s[0][0])}`, kind: 'correlation',
    text: `七普每 10 万人中本科及以上人数最多的是${s.slice(0, 3).map(([k, v]) => `${cityName(k)} ${big(v)}`).join('、')}（${b.size} 个地级单位有数据）。地级大学文化程度人口比例与居民收入${rWord(r)}（r = ${rr(r)}，n = ${n}）。`,
    evidence: [ev('census', 'city', 'bachelorPlusPer100k'), ev('census', 'city', 'collegePer100k'), ev('livelihood', 'city', 'income')], sources: srcOf('census', 'livelihood'), resolution: `七普公报，仅部分地级单位公开。`,
    stats: { r: +r.toFixed(3), n }, place: { kind: 'city', ad: s[0][0] } });
});

// ======================= 环境 / 灾害顾问 =======================
safe('haz-quake', () => {
  const pts = (L.hazards.points || []).filter((p) => p.kind === 'earthquake' && p.props?.inChina).sort((a, b) => b.props.mag - a.props.mag);
  const t = pts.slice(0, 4); const ep = col('hazards', 'county', 'eqEpicenters'); const se = sorted(ep);
  add('hazards', { title: `有记录最强地震：${t[0].name} M${t[0].props.mag}`, kind: 'ranking',
    text: `USGS 目录中境内最强的地震：${t.map((p) => { const nm = p.name.replace(/（[^）]*）/g, '').trim(); return /M[0-9]/.test(nm) ? nm : `${nm}（M${p.props.mag}）`; }).join('、')}。1900 年以来 M≥5 震中最多的县是${se.slice(0, 3).map(([k, v]) => `${cFull(k)} ${v} 次`).join('、')}。`,
    evidence: [{ layer: 'hazards', level: 'points', field: 'mag', label: '地震（点）' }, ev('hazards', 'county', 'eqEpicenters')], sources: srcOf('hazards'), resolution: '震中点位；早期地震定位误差可达数十公里。',
    lens: ['hazards.eqMaxMag', 'hazards.riskQuake'], place: se[0] ? { kind: 'county', ad: se[0][0] } : null });
});
safe('haz-typhoon', () => {
  const t = col('hazards', 'county', 'tcPerYear'); const s = sorted(t); const w = col('hazards', 'city', 'tcMaxWind'); const sw = sorted(w);
  add('hazards', { title: `台风最常光顾：${cName(s[0][0])}年均 ${sig(s[0][1], 2)} 次`, kind: 'ranking',
    text: `1980 年以来热带气旋影响次数（年均）最多的县是${s.slice(0, 3).map(([k, v]) => `${cFull(k)} ${sig(v, 2)}`).join('、')}；100 km 内出现过最大风速的城市是${sw.slice(0, 3).map(([k, v]) => `${cityName(k)} ${sig(v, 3)} m/s`).join('、')}。`,
    evidence: [ev('hazards', 'county', 'tcPerYear'), ev('hazards', 'city', 'tcMaxWind')], sources: srcOf('hazards'), resolution: 'IBTrACS 路径缓冲统计。',
    lens: ['hazards.tcPerYear', 'hazards.riskTyphoon'], place: { kind: 'county', ad: s[0][0] } });
});
safe('haz-pm', () => {
  const a = col('hazards', 'county', 'pm25_2013'), b = col('hazards', 'county', 'pm25_2021');
  let wa = 0, wb = 0, w = 0; for (const [k, p] of pop20) { const x = a.get(k), y = b.get(k); if (isNum(x) && isNum(y)) { wa += x * p; wb += y * p; w += p; } }
  const ca = col('hazards', 'city', 'pm25_2013'), cb = col('hazards', 'city', 'pm25_2021'); const ch = ratio(cb, ca, (y, x) => y - x); const s = sorted(ch, false); const hi = sorted(cb);
  add('hazards', { title: `PM2.5：八年降了 ${pct(1 - wb / wa, 0)}`, kind: 'contrast',
    text: `人口加权的县级 PM2.5 年均浓度从 2013 年 ${sig(wa / w, 3)} 降到 2021 年 ${sig(wb / w, 3)} μg/m³。降幅最大的城市是${s.slice(0, 3).map(([k, v]) => `${cityName(k)}（${sig(v, 3)}）`).join('、')} μg/m³；2021 年仍最高的是${hi.slice(0, 3).map(([k, v]) => `${cityName(k)} ${sig(v, 3)}`).join('、')}。`,
    evidence: [ev('hazards', 'county', 'pm25_2013'), ev('hazards', 'county', 'pm25_2021'), ev('population', 'county', 'pop2020')], sources: srcOf('hazards', 'population'), resolution: '卫星反演格网（人口加权到县/市）。',
    lens: ['hazards.pm25Change', 'hazards.pm25_2021'], place: { kind: 'city', ad: s[0][0] } });
});
safe('haz-temp', () => {
  const t = col('hazards', 'county', 'tJanPop'); const s = sorted(t); const hot = col('hazards', 'county', 'tMaxHotPop'); const sh = sorted(hot);
  add('hazards', { title: `最冷的县 1 月 ${sig(s[s.length - 1][1], 3)}°C，最暖的 1 月 ${sig(s[0][1], 3)}°C`, kind: 'contrast',
    text: `人口加权 1 月均温：最冷${s.slice(-2).reverse().map(([k, v]) => `${cFull(k)} ${sig(v, 3)}°C`).join('、')}，最暖${s.slice(0, 2).map(([k, v]) => `${cFull(k)} ${sig(v, 3)}°C`).join('、')}。最热月平均最高温最高的是${sh.slice(0, 2).map(([k, v]) => `${cFull(k)} ${sig(v, 3)}°C`).join('、')}。`,
    evidence: [ev('hazards', 'county', 'tJanPop'), ev('hazards', 'county', 'tMaxHotPop')], sources: srcOf('hazards'), resolution: 'WorldClim 1970–2000 常年值，按格人口加权到县。',
    lens: 'hazards.tJan', place: { kind: 'county', ad: s[s.length - 1][0] } });
});
safe('haz-risk', () => {
  const r = col('hazards', 'city', 'riskTotal'); const s = sorted(r); const ff = col('hazards', 'county', 'floodFrac100'); const sf = sorted(ff);
  add('hazards', { title: `综合灾害指数最高：${cityName(s[0][0])}`, kind: 'ranking',
    text: `地震、台风、洪水、干旱、滑坡、沙尘综合指数最高的地级单位是${s.slice(0, 3).map(([k, v]) => `${cityName(k)}（${sig(v, 2)}）`).join('、')}。百年一遇洪水淹没比例最高的县是${sf.slice(0, 3).map(([k, v]) => `${cFull(k)}（${pct(v, 0)}）`).join('、')}。`,
    evidence: [ev('hazards', 'city', 'riskTotal'), ev('hazards', 'county', 'floodFrac100')], sources: srcOf('hazards'), resolution: '综合指数为本项目合成（0–1，见 sources/hazards.md）。',
    lens: ['hazards.riskTotal', 'hazards.floodFrac100'], place: { kind: 'city', ad: s[0][0] } });
});
safe('haz-hu-precip', () => {
  const pr = hexF('hazards', 'precip') || hexF('terrain', 'precip'); const m = huMean(pr);
  let e400 = 0, eAll = 0; for (let i = 0; i < grid.count; i++) { if (!mainlandHex[i] || !hexEast[i] || !isNum(pr[i])) continue; eAll += grid.hexes[i].land; if (pr[i] >= 400) e400 += grid.hexes[i].land; }
  let w400 = 0, wAll = 0; for (let i = 0; i < grid.count; i++) { if (!mainlandHex[i] || hexEast[i] || !isNum(pr[i])) continue; wAll += grid.hexes[i].land; if (pr[i] < 400) w400 += grid.hexes[i].land; }
  add('hazards', { title: `胡焕庸线≈400 mm 等雨量线`, kind: 'regional',
    text: `面积加权年降水：东南侧平均 ${Math.round(m.east)} mm，西北侧 ${Math.round(m.west)} mm。东南侧 ${pct(e400 / eAll)} 的土地年降水 ≥ 400 mm，西北侧 ${pct(w400 / wAll)} 的土地 < 400 mm——人口分界与气候分界高度重合。`,
    evidence: [ev('hazards', 'hex', 'precip')], sources: srcOf('hazards'), resolution: 'WorldClim 1970–2000 常年值，按格中心所在侧划分。',
    lens: ['hazards.precip', 'terrain.precip'] });
});
safe('haz-corr', () => {
  const pm = col('hazards', 'county', 'pm25_2021'); const d = col('population', 'county', 'density2020'); const { r, n } = pearson(d, pm, { logx: true });
  const pa = hexF('culture', 'protectedFrac'); let prot = 0, land = 0; for (let i = 0; i < grid.count; i++) { if (!mainlandHex[i]) continue; land += grid.hexes[i].land; if (isNum(pa[i])) prot += Math.min(1, pa[i]) * grid.hexes[i].land; }
  add('hazards', { title: `人口密度与 PM2.5：r = ${rr(r)}`, kind: 'correlation',
    text: `跨县看，人口密度（对数）与 2021 年 PM2.5 ${rWord(r)}（r = ${rr(r)}，n = ${n}）。另一面：OSM / WDPA 中能匹配到边界的国家公园与国家级自然保护区约覆盖大陆陆地格的 ${pct(prot / land, 1)}——名录约 474 处国家级保护区只有部分找到了边界，实际覆盖更高。`,
    evidence: [ev('hazards', 'county', 'pm25_2021'), ev('population', 'county', 'density2020'), ev('culture', 'hex', 'protectedFrac')], sources: srcOf('hazards', 'population', 'culture'), resolution: '保护地覆盖按格面积比例累加（格内多块保护地不重复计）；只含 OSM / WDPA 中按名称匹配到边界的保护地（国家级自然保护区约 280 / 474 处有点位，边界更少），是下限而非全国真实覆盖率（见 sources/culture.md）。',
    stats: { r: +r.toFixed(3), n }, lens: ['hazards.pm25_2021', 'culture.protectedFrac'] });
});

// ======================= 交通与贸易顾问 =======================
safe('tr-air', () => {
  const pts = (L.transport.points || []).filter((p) => p.kind === 'airport' && isNum(p.props?.pax2025)).sort((a, b) => b.props.pax2025 - a.props.pax2025);
  const tot = pts.reduce((a, p) => a + p.props.pax2025, 0); const t3 = pts.slice(0, 3); const k10 = pts.slice(0, 10).reduce((a, p) => a + p.props.pax2025, 0);
  add('transport', { title: `最繁忙机场：${t3[0].name} ${big(t3[0].props.pax2025, '人次')}`, kind: 'ranking',
    text: `2025 年 ${pts.length} 个民航机场共 ${big(tot, '人次')}；前三${t3.map((p) => `${p.name}（${big(p.props.pax2025)}）`).join('、')}。前 10 名占全国 ${pct(k10 / tot)}。`,
    evidence: [{ layer: 'transport', level: 'points', field: 'pax2025', label: '机场旅客吞吐量（点）' }], sources: srcOf('transport'), resolution: '机场级统计（民航局 2025）。',
    lens: 'transport.airportPax', place: t3[0].props.county ? { kind: 'county', ad: +t3[0].props.county } : null });
});
safe('tr-port', () => {
  const c = col('transport', 'city', 'portCargo2025'); const t = col('transport', 'city', 'portTeu2025'); const sc = sorted(c), st = sorted(t);
  add('transport', { title: `港口：${cityName(sc[0][0])}货物第一，${cityName(st[0][0])}集装箱第一`, kind: 'ranking',
    text: `2025 年港口货物吞吐量前三：${sc.slice(0, 3).map(([k, v]) => `${cityName(k)} ${big(v * 1e4, '吨')}`).join('、')}；集装箱前三：${st.slice(0, 3).map(([k, v]) => `${cityName(k)} ${sig(v, 4)} 万 TEU`).join('、')}。`,
    evidence: [ev('transport', 'city', 'portCargo2025'), ev('transport', 'city', 'portTeu2025')], sources: srcOf('transport'), resolution: '港口统计按港口所在城市。',
    lens: ['transport.portCargo', 'transport.harbor'], place: { kind: 'city', ad: sc[0][0] } });
});
safe('tr-hsr', () => {
  const h = col('transport', 'province', 'hsrKmOsm'); const a = ratio(h, provPop, (x, p) => (x / p) * 1e6); const s = sorted(h); const sa = sorted(a);
  const tot = L.transport.stats?.osmLengthKmDedup?.hsr;
  add('transport', { title: `高铁里程（OSM）：${pName(s[0][0])}最长`, kind: 'ranking',
    text: `${tot ? `OSM 去重高铁约 ${big(tot, 'km')}。` : ''}按省：${s.slice(0, 3).map(([k, v]) => `${pName(k)} ${big(v, 'km')}`).join('、')}；按每百万人：${sa.slice(0, 3).map(([k, v]) => `${pName(k)} ${Math.round(v)} km`).join('、')}。`,
    evidence: [ev('transport', 'province', 'hsrKmOsm'), ev('population', 'province', 'pop2025')], sources: srcOf('transport', 'population'), resolution: 'OSM 路网（2026-11）几何长度，与官方营业里程口径不同。',
    lens: 'transport.hsrKm', place: { kind: 'province', ad: s[0][0] } });
});
safe('tr-remote', () => {
  const d = hexF('transport', 'distHsrStationKm'); const p = hexF('population', 'pop');
  let best = -1; for (let i = 0; i < grid.count; i++) if (mainlandHex[i] && isNum(d[i]) && (p[i] || 0) >= 20000 && (best < 0 || d[i] > d[best])) best = i;
  let near = 0, all = 0; for (let i = 0; i < grid.count; i++) if (mainlandHex[i] && isNum(d[i]) && isNum(p[i])) { all += p[i]; if (d[i] <= 50) near += p[i]; }
  const ad = grid.hexes[best].county;
  add('transport', { title: `${pct(near / all, 0)} 的人住在高铁站 50 km 内`, kind: 'outlier',
    text: `按格人口加权，${pct(near / all, 1)} 的人口所在格距最近高铁/城际站 ≤ 50 km。格人口 ≥ 2 万的格里离高铁最远的在${cFull(ad)}，约 ${Math.round(d[best])} km。`,
    evidence: [ev('transport', 'hex', 'distHsrStationKm'), ev('population', 'hex', 'pop')], sources: srcOf('transport', 'population'), resolution: '格中心到最近站点的直线距离（OSM 站点）。',
    lens: 'transport.distHsrStationKm', place: { kind: 'county', ad } });
});
safe('tr-hu', () => {
  const ac = hexF('transport', 'accessIndex'); const m = huMean(ac); const ex = huSplit(hexF('transport', 'expresswayKm')); const a = huSplit(null, { weightArea: true });
  add('transport', { title: `胡焕庸线东南：${pct(ex.eastShare, 0)} 的高速公路`, kind: 'regional',
    text: `东南侧（${pct(a.eastShare)} 的国土）拥有 ${pct(ex.eastShare)} 的高速公路里程；交通可达性指数面积均值东南 ${sig(m.east, 3)}、西北 ${sig(m.west, 3)}（0–100）。`,
    evidence: [ev('transport', 'hex', 'expresswayKm'), ev('transport', 'hex', 'accessIndex')], sources: srcOf('transport'), resolution: 'OSM 路网；按格中心所在侧划分。',
    lens: ['transport.accessIndex', 'transport.expresswayKm'] });
});
safe('tr-corr', () => {
  const ap = col('transport', 'city', 'airportPax2025'); const { r, n } = pearson(ap, gdpCity, { logx: true, logy: true });
  const pc = ratio(ap, cityPop, (x, p) => x / p, (k, x, p) => p >= 300000); const s = sorted(pc);
  add('transport', { title: `机场客流与 GDP：r = ${rr(r)}；旅游城市是例外`, kind: 'correlation',
    text: `有机场的地级单位，旅客吞吐量与 GDP 在对数尺度上${rWord(r)}（r = ${rr(r)}，n = ${n}）。人均客流最高的是${s.slice(0, 3).map(([k, v]) => `${cityName(k)}（每人 ${sig(v, 2)} 人次）`).join('、')}。`,
    evidence: [ev('transport', 'city', 'airportPax2025'), ev('economy', 'city', 'gdp2025'), ev('population', 'city', 'pop2025')], sources: srcOf('transport', 'economy', 'population'), resolution: '机场按所在城市汇总；人口用 2025 年末常住人口。',
    stats: { r: +r.toFixed(3), n }, lens: 'transport.airportPax', place: { kind: 'city', ad: s[0][0] } });
});
safe('tr-metro', () => {
  const m = col('transport', 'city', 'metroKm'); const s = sorted(m); const tot = sum(m);
  add('transport', { title: `地铁/轻轨：${cityName(s[0][0])} ${Math.round(s[0][1])} km`, kind: 'ranking',
    text: `OSM 中 ${m.size} 个城市有地铁/轻轨，共约 ${big(tot, 'km')}；最长的是${s.slice(0, 4).map(([k, v]) => `${cityName(k)} ${Math.round(v)} km`).join('、')}。`,
    evidence: [ev('transport', 'city', 'metroKm')], sources: srcOf('transport'), resolution: 'OSM 线路几何长度（含支线、复线去重后），与官方运营里程口径不同。',
    lens: 'transport.metroKm', place: { kind: 'city', ad: s[0][0] } });
});

// ---------------- 输出 ----------------
const ADVISORS = [
  { id: 'science', name: '科技顾问', icon: '🔬', domain: '科技', color: '#5fb3d9', motto: '知识就是力量。' },
  { id: 'economy', name: '经济顾问', icon: '💰', domain: '金币', color: '#e8b64c', motto: '国库充盈，方能远图。' },
  { id: 'agriculture', name: '农业顾问', icon: '🌾', domain: '食物', color: '#8bc34a', motto: '民以食为天。' },
  { id: 'industry', name: '工业顾问', icon: '⚙️', domain: '生产力', color: '#e0804c', motto: '工欲善其事，必先利其器。' },
  { id: 'culture', name: '文化顾问', icon: '🏛️', domain: '文化', color: '#c77dff', motto: '文以载道。' },
  { id: 'religion', name: '宗教顾问', icon: '🕯️', domain: '信仰', color: '#f0e6a0', motto: '信仰的版图同样真实。' },
  { id: 'population', name: '人口顾问', icon: '👥', domain: '人口', color: '#ff8fa3', motto: '人是一切的根本。' },
  { id: 'hazards', name: '环境与灾害顾问', icon: '🌋', domain: '灾害·气候', color: '#e0604c', motto: '敬畏自然。' },
  { id: 'transport', name: '交通与贸易顾问', icon: '🚄', domain: '交通·贸易', color: '#4dd0c0', motto: '路通则商通。' },
];
const counts = Object.fromEntries(ADVISORS.map((a) => [a.id, insights.filter((x) => x.advisor === a.id).length]));
console.log('insights per advisor', counts);
const out = {
  id: 'advisors', title: '顾问', year: '随各领域图层',
  sources: [{ name: '本项目各领域图层现算（data/layers/*.json，含 civ.json）', publisher: 'chinaciv pipeline/85-advisors.mjs', url: 'sources/civ.md', license: '随各图层', retrieved: new Date().toISOString().slice(0, 10) }],
  method: '每条洞见的数字都由 pipeline/85-advisors.mjs 从图层字段现算；相关系数为 Pearson r（n 为参与的单位数），只说明相关不说明因果。胡焕庸线取黑河（127.50°E, 50.25°N）—腾冲（98.49°E, 25.02°N）在本网格 Albers 等积圆锥投影上的直线，按格中心所在侧划分。',
  huLine: { a: HU.a, b: HU.b },
  advisors: ADVISORS,
  insights,
};
fs.writeFileSync(path.join(LD, 'advisors.json'), JSON.stringify(out, null, 1));
console.log('wrote data/layers/advisors.json', insights.length, 'insights');
