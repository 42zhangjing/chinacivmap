// 人口领域 · 生成 data/layers/population.json
// 读取 raw/population/ 中的缓存（先运行 node pipeline/population-fetch.mjs 下载）。
//
// 方法概要
//  1) WorldPop 2020 1km UN-adjusted 栅格（CHN + HKG + MAC + TWN）逐像元落到 hex，同时用 DataV 县界做扫描线栅格化，
//     得到 (县, hex) 两级的 WorldPop 人口 → 用作县内分配权重。
//  2) 七普（2020-11-01）分县常住人口（citypopulation.de 转录自 NBS《中国人口普查分县资料2020》），
//     与 DataV 县级代码对齐（代码 → 同省同名 → 手工映射），再按 WorldPop 权重分摊到 hex：hex 字段 pop 合计严格等于七普县值。
//     无普查数的单位（台湾、金门）用 WorldPop 原值；港澳用 2021 年普查（citypopulation 分区表）。
//  3) 县级详情页：性别、城乡、年龄（0-14/15-64/65+ 与 10 岁组）→ 县/地/省三级汇总。
//  4) 维基百科：省级七普受教育程度、2024/2025 年末常住人口；地级 2020 城区/城镇人口。
//  5) 2025 年末常住人口（5b 节）：省（维基 + 人工检索 population-2025-curated.mjs）→ 地级（公报值，或省内余量按七普比例估算）
//     → 县（七普 × 地级 2025/2020 比率）→ hex（同一 WorldPop 权重）。hex.pop 为 2025，hex.pop2020 为七普。
import fs from 'node:fs';
import path from 'node:path';
import { fromFile } from 'geotiff';
import { PROV_2025, CITY_2025 } from './population-2025-curated.mjs';
import { ROOT, loadGrid, loadCounties, hexOfLonLat, landHexOfLonLat, writeLayer, roundArr, HEX_AREA_KM2 } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/population');
const CP = path.join(RAW, 'cp');
const G = loadGrid();
const C = loadCounties();
const N = G.count;
const TODAY = '2026-11-26';
const log = (...a) => console.log(...a);
const gaps = [];

// ------------------------------------------------------------------ 1. 县界栅格化 + WorldPop
const units = []; // {adcode, rings:[[lon,lat]...] per polygon}
{
  const B = path.join(ROOT, 'raw/boundaries');
  const read = (n) => { const f = path.join(B, n); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
  const country = read('100000_full.json');
  const add = (ad, geom) => { if (geom && C.byAdcode[ad]) units.push({ adcode: String(ad), geom }); };
  for (const P of country.features) {
    const pp = P.properties;
    if (pp.level !== 'province') continue;
    const pj = read(`${pp.adcode}_full.json`);
    if (!pj) { add(pp.adcode, P.geometry); continue; }
    const isMuni = pj.features.every((f) => f.properties.level === 'district');
    for (const Cf of pj.features) {
      const cp = Cf.properties;
      if (!Cf.geometry) continue;
      const cj = cp.childrenNum ? read(`${cp.adcode}_full.json`) : null;
      if (isMuni || !cj) add(cp.adcode, Cf.geometry);
      else for (const D of cj.features) add(D.properties.adcode, D.geometry);
    }
  }
}
const unitIdx = new Map(units.map((u, i) => [u.adcode, i]));
log('units with geometry', units.length);

const cacheFile = path.join(RAW, 'wp_county_hex.json');
let wpHex, wpCH; // wpHex: Float64Array(N)；wpCH: {adcode: {hex: pop}}
let wpLost = 0, wpTotals = {};
if (fs.existsSync(cacheFile) && !process.argv.includes('--rebuild')) {
  const j = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  wpHex = Float64Array.from(j.wpHex); wpCH = j.wpCH; wpLost = j.wpLost; wpTotals = j.wpTotals;
  log('loaded cached WorldPop aggregation');
} else {
  wpHex = new Float64Array(N); wpCH = {};
  for (const iso of ['chn', 'hkg', 'mac', 'twn']) {
    const tif = await fromFile(path.join(RAW, `${iso}_ppp_2020_1km_Aggregated_UNadj.tif`));
    const im = await tif.getImage();
    const W = im.getWidth(), H = im.getHeight();
    const [ox, oy] = im.getOrigin(); const [rx, ry] = im.getResolution(); // ry < 0
    const data = (await im.readRasters({ interleave: true }));
    // 扫描线栅格化县界 → owner
    const owner = new Int32Array(W * H); // unit index + 1
    const lonMin = ox, lonMax = ox + W * rx, latMax = oy, latMin = oy + H * ry;
    units.forEach((u, ui) => {
      const polys = u.geom.type === 'Polygon' ? [u.geom.coordinates] : u.geom.type === 'MultiPolygon' ? u.geom.coordinates : [];
      for (const poly of polys) {
        let la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity;
        for (const ring of poly) for (const [lo, la] of ring) { if (la < la0) la0 = la; if (la > la1) la1 = la; if (lo < lo0) lo0 = lo; if (lo > lo1) lo1 = lo; }
        if (lo1 < lonMin || lo0 > lonMax || la1 < latMin || la0 > latMax) continue;
        const r0 = Math.max(0, Math.floor((la1 - oy) / ry - 0.5)), r1 = Math.min(H - 1, Math.ceil((la0 - oy) / ry - 0.5));
        if (r1 < r0) continue;
        const buckets = Array.from({ length: r1 - r0 + 1 }, () => []);
        for (const ring of poly) {
          for (let k = 0, n = ring.length; k < n; k++) {
            const [xa, ya] = ring[k], [xb, yb] = ring[(k + 1) % n];
            if (ya === yb) continue;
            const yl = Math.min(ya, yb), yh = Math.max(ya, yb);
            // 像元中心纬度 lat(r) = oy + (r+0.5)*ry ；求 yl <= lat < yh 的行
            const ra = Math.max(r0, Math.ceil((yh - oy) / ry - 0.5)), rb = Math.min(r1, Math.floor((yl - oy) / ry - 0.5));
            for (let r = ra; r <= rb; r++) {
              const lat = oy + (r + 0.5) * ry;
              if (lat < yl || lat >= yh) continue;
              buckets[r - r0].push(xa + (lat - ya) * (xb - xa) / (yb - ya));
            }
          }
        }
        for (let r = r0; r <= r1; r++) {
          const xs = buckets[r - r0]; if (xs.length < 2) continue;
          xs.sort((a, b) => a - b);
          for (let k = 0; k + 1 < xs.length; k += 2) {
            const c0 = Math.max(0, Math.ceil((xs[k] - ox) / rx - 0.5)), c1 = Math.min(W - 1, Math.floor((xs[k + 1] - ox) / rx - 0.5));
            for (let c = c0; c <= c1; c++) owner[r * W + c] = ui + 1;
          }
        }
      }
    });
    let tot = 0, lost = 0, noOwner = 0;
    for (let r = 0; r < H; r++) {
      const lat = oy + (r + 0.5) * ry;
      for (let c = 0; c < W; c++) {
        const v = data[r * W + c];
        if (!(v > 0)) continue;
        tot += v;
        const lon = ox + (c + 0.5) * rx;
        let h = hexOfLonLat(lon, lat);
        if (h < 0 || !G.hexes[h].land) h = landHexOfLonLat(lon, lat, 3);
        if (h < 0) { lost += v; continue; }
        wpHex[h] += v;
        let ui = owner[r * W + c] - 1;
        let ad = ui >= 0 ? units[ui].adcode : String(G.hexes[h].county ?? '');
        if (ui < 0) noOwner += v;
        if (!ad) continue;
        const m = (wpCH[ad] ??= {});
        m[h] = (m[h] || 0) + v;
      }
    }
    wpTotals[iso] = tot; wpLost += lost;
    log(iso, 'WorldPop total', Math.round(tot), 'lost', Math.round(lost), 'no county owner (assigned to hex dominant county)', Math.round(noOwner));
  }
  fs.writeFileSync(cacheFile, JSON.stringify({ wpHex: Array.from(wpHex, (v) => +v.toFixed(1)), wpCH: Object.fromEntries(Object.entries(wpCH).map(([a, m]) => [a, Object.fromEntries(Object.entries(m).map(([h, v]) => [h, +v.toFixed(1)]))])), wpLost, wpTotals }));
}
const wpCounty = {};
for (const [ad, m] of Object.entries(wpCH)) wpCounty[ad] = Object.values(m).reduce((s, v) => s + v, 0);

// ------------------------------------------------------------------ 2. citypopulation 分县表
const num = (s) => { const t = String(s ?? '').replace(/[,\s]/g, ''); return /^-?\d+(\.\d+)?$/.test(t) ? +t : null; };
function parseList(file) {
  const h = fs.readFileSync(file, 'utf8');
  const heads = [...h.matchAll(/data-colhead="C (\d{4})-[^"]*"/g)].map((m) => m[1]);
  const nCols = heads.length / 1; // 表头只出现一次
  const rows = [];
  for (const m of h.matchAll(/<tr[^>]*onclick="javascript:sym\('([^']+)'\)"[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...m[2].matchAll(/<td class="(\w+)"[^>]*>([\s\S]*?)<\/td>/g)].map((x) => [x[1], x[2]]);
    const o = { code: m[1], pops: {} }; let pi = 0;
    const ar = m[2].match(/data-area="([\d.]+)"/); if (ar) o.area = +ar[1];
    for (const [k, v] of cells) {
      const txt = v.replace(/<[^>]+>/g, '').replace(/&#\d+;/g, '').trim();
      if (k === 'rpop') { o.pops[heads[pi++]] = num(txt); }
      else if (k === 'rname') o.name = txt;
      else if (k === 'rstatus') o.status = txt;
      else if (k === 'rnative') o.native = txt;
    }
    rows.push(o);
  }
  return { heads, rows, nCols };
}
const SLUGS = fs.readdirSync(CP).filter((f) => /^list_/.test(f) && f !== 'list_prov.html');
const cpRows = [];
for (const f of SLUGS) {
  const { rows } = parseList(path.join(CP, f));
  for (const r of rows) { r.list = f.slice(5, -5); cpRows.push(r); }
}
// 详情页：性别/城乡/年龄
function parseDetail(code) {
  const f = path.join(CP, `d_${code}.html`);
  if (!fs.existsSync(f)) return null;
  const h = fs.readFileSync(f, 'utf8');
  const out = {};
  for (const m of h.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const t = m[1].replace(/<[^>]+>/g, '|').split('|').map((s) => s.trim()).filter(Boolean);
    if (t.length === 2 && num(t[1]) != null) out[t[0]] = num(t[1]);
  }
  return Object.keys(out).length ? out : null;
}
const DETAIL_KEYS = { Males: 'male', Females: 'female', Urban: 'urban', Rural: 'rural', '0-14 years': 'a0_14', '15-64 years': 'a15_64', '65+ years': 'a65p',
  '0-9 years': 'a0_9', '10-19 years': 'a10_19', '20-29 years': 'a20_29', '30-39 years': 'a30_39', '40-49 years': 'a40_49', '50-59 years': 'a50_59', '60-69 years': 'a60_69', '70-79 years': 'a70_79', '80+ years': 'a80p' };
const COUNT_KEYS = ['p2000', 'p2010', 'p2020', ...Object.values(DETAIL_KEYS)];

// 对齐到 DataV 县级代码
const MANUAL = { // cp code -> DataV adcode（来源：citypopulation 行内注记 / 民政部区划调整公告）
  '340208': '340209', // 三山区 2020 年撤销并入弋江区
  '440312': '440307', // 大鹏新区（功能区，原属龙岗区）
  '460321': '460301', '460322': '460302', // 西沙/南沙群岛 → 三沙市西沙区/南沙区
  '620201': '620200', // 嘉峪关市辖区 → DataV 嘉峪关市
  '632857': '632825', // 大柴旦行委 → 海西州直辖
  '232761': '232718', '232762': '232718', // 加格达奇区、松岭区 → DataV 加格达奇区
};
const REMAINDER = { // 无对应 DataV 县的功能区：并入所属地级单位，按 WorldPop 在该地级单位内分配
  '620171': '620100', // 兰州新区
  '232763': '232700', '232764': '232700', // 大兴安岭 新林区、呼中区
};
const base = (s) => String(s || '').replace(/\s+/g, '').replace(/(自治县|自治旗|县|区|市|旗|特区|林区)$/, '');
const dvByProvBase = new Map();
for (const [ad, u] of Object.entries(C.byAdcode)) {
  const k = String(u.prov) + '|' + base(u.name);
  if (!dvByProvBase.has(k)) dvByProvBase.set(k, []);
  dvByProvBase.get(k).push(ad);
}
const county = {}; // DataV adcode -> counts
const detailMismatch = new Map(); // cp code -> 详情页合计与 p2020 相差 >1%
const cityRemainder = {}; // city adcode -> counts
const matchLog = { code: 0, name: 0, manual: 0, remainder: 0, unmatched: [] };
const HKMO = { hongkong: '810000', macau: '820000' };
function addCounts(target, key, r, det) {
  const o = (target[key] ??= { srcCodes: [] });
  o.srcCodes.push(r.code);
  const vals = { p2000: r.pops['2000'], p2010: r.pops['2010'], p2020: r.pops['2020'] };
  if (det) for (const [k, kk] of Object.entries(DETAIL_KEYS)) if (det[k] != null) vals[kk] = det[k];
  // 每组细项只有在该来源单位齐全时才累加，并记录该组覆盖的人口（分母）
  for (const k of ['p2000', 'p2010', 'p2020']) if (vals[k] != null) o[k] = (o[k] || 0) + vals[k];
  if (r.area != null) o.areaCP = (o.areaCP || 0) + r.area; else o.areaMissing = true;
  for (const [g, keys] of Object.entries(GROUPS)) {
    // 详情页省略为 0 的行（如深圳各区没有“乡村”行）：组内任一项存在即视为该组齐全，缺项按 0
    if (vals.p2020 == null || !keys.some((k) => vals[k] != null)) continue;
    // 修正：详情页的分组合计与列表页 p2020 可能不同口径（“含开发区部分”等单位），
    // 先按该单位自身的组内合计求比例，再乘以 p2020 —— 等价于把细项缩放到 p2020 后再累加
    const gsum = keys.reduce((t, k) => t + (vals[k] || 0), 0);
    if (!(gsum > 0)) continue;
    const sc = vals.p2020 / gsum;
    if (Math.abs(sc - 1) > 0.01 && !detailMismatch.has(r.code)) detailMismatch.set(r.code, { native: r.native, p2020: vals.p2020, detail: gsum, group: g });
    for (const k of keys) o[k] = (o[k] || 0) + (vals[k] || 0) * sc;
    o['cov_' + g] = (o['cov_' + g] || 0) + vals.p2020;
  }
}
const GROUPS = { sex: ['male', 'female'], urb: ['urban', 'rural'], age3: ['a0_14', 'a15_64', 'a65p'], age10: ['a0_9', 'a10_19', 'a20_29', 'a30_39', 'a40_49', 'a50_59', 'a60_69', 'a70_79', 'a80p'] };
const usedDV = new Set();
for (const r of cpRows.filter((r) => /^\d{6}$/.test(r.code) && !HKMO[r.list])) {
  const det = parseDetail(r.code);
  let ad = null, how = null;
  if (MANUAL[r.code]) { ad = MANUAL[r.code]; how = 'manual'; }
  else if (REMAINDER[r.code]) { addCounts(cityRemainder, REMAINDER[r.code], r, det); matchLog.remainder++; continue; }
  else if (C.byAdcode[r.code] && (base(C.byAdcode[r.code].name) === base(r.native) || !dvByProvBase.has(r.code.slice(0, 2) + '0000|' + base(r.native)))) { ad = r.code; how = 'code'; }
  if (!ad) {
    const cands = (dvByProvBase.get(r.code.slice(0, 2) + '0000|' + base(r.native)) || []);
    const pick = cands.find((a) => a.slice(0, 4) === r.code.slice(0, 4)) || cands[0];
    if (pick) { ad = pick; how = 'name'; }
  }
  if (!ad) { matchLog.unmatched.push(`${r.code} ${r.native}`); continue; }
  matchLog[how]++;
  addCounts(county, ad, r, det);
  usedDV.add(ad);
}
// 港澳：分区（2021 年中普查）
const T2S = { '區': '区', '灣': '湾', '東': '东', '龍': '龙', '黃': '黄', '觀': '观', '門': '门', '貢': '贡', '離': '离', '島': '岛' };
const t2s = (s) => s.replace(/[區灣東龍黃觀門貢離島]/g, (m) => T2S[m]).replace(/([^区])$/, '$1区');
// 澳门堂区（citypopulation 代码 → DataV）：1 花地瑪堂 2 聖安多尼堂(花王堂) 3 望德堂 4 大堂 5 風順堂 6 氹仔(嘉模堂) 7 路環(含路氹城, 圣方济各堂)；
// DataV 另有 820007 路凼填海区，普查不单列，其人口含在 6/7 中
const MACAU = { 1: '820001', 2: '820002', 3: '820003', 4: '820004', 5: '820005', 6: '820006', 7: '820008' };
const hkmoYear = {};
for (const r of cpRows.filter((r) => HKMO[r.list])) {
  const prov = HKMO[r.list];
  if (prov === '810000' && r.status !== 'District Council') continue;
  if (prov === '820000' && r.status !== 'Parish') continue;
  const years = Object.keys(r.pops).sort(); const y = years[years.length - 1];
  hkmoYear[prov] = y;
  const nm = t2s(r.native);
  const ad = prov === '820000' ? MACAU[r.code] : Object.keys(C.byAdcode).find((a) => String(C.byAdcode[a].prov) === prov && C.byAdcode[a].name === nm);
  if (!ad) { matchLog.unmatched.push(`${r.list} ${r.native}`); continue; }
  const o = (county[ad] ??= { srcCodes: [], hkmo: true });
  o.srcCodes.push(r.code); o.p2020 = (o.p2020 || 0) + (r.pops[y] || 0); o.censusYear = y; if (r.area != null) o.areaCP = (o.areaCP || 0) + r.area; else o.areaMissing = true;
  usedDV.add(ad);
}
const dvMissing = Object.keys(C.byAdcode).filter((a) => !usedDV.has(a));
log('match', JSON.stringify({ ...matchLog, unmatched: matchLog.unmatched.length }), 'DataV without census:', dvMissing.map((a) => a + C.byAdcode[a].name).join(' '));
if (matchLog.unmatched.length) gaps.push('citypopulation 中未能对齐 DataV 的单位：' + matchLog.unmatched.join('、'));

// ------------------------------------------------------------------ 3. hex 分配
const pop = new Float64Array(N), popCensusOnly = new Float64Array(N);
function distribute(ad, value, out) {
  const m = wpCH[ad]; const tot = wpCounty[ad] || 0;
  if (m && tot > 0) { for (const [h, v] of Object.entries(m)) out[h] += value * v / tot; return; }
  const hw = C.byAdcode[ad]?.hexes || [];
  for (const { hex, w } of hw) out[hex] += value * w;
}
let censusSum = 0, wpFallback = 0;
for (const ad of Object.keys(C.byAdcode)) {
  const v = county[ad]?.p2020;
  if (v != null) { distribute(ad, v, pop); censusSum += v; }
  else if (wpCH[ad]) { for (const [h, x] of Object.entries(wpCH[ad])) pop[h] += x; wpFallback += wpCounty[ad]; }
}
// 功能区余量：按 WorldPop 在地级单位内分配
for (const [city, o] of Object.entries(cityRemainder)) {
  const ads = Object.keys(C.byAdcode).filter((a) => String(C.byAdcode[a].city) === city);
  const tot = ads.reduce((s, a) => s + (wpCounty[a] || 0), 0);
  for (const a of ads) distribute(a, o.p2020 * (wpCounty[a] || 0) / tot, pop);
  censusSum += o.p2020;
}
log('census total distributed', censusSum, 'WorldPop fallback (TW/Kinmen etc.)', Math.round(wpFallback));
// 稳健：所有陆地 hex 非 null
const popOut = Array.from(pop, (v, i) => (G.hexes[i].land > 0 ? v : (v > 0 ? v : null)));
const density = Array.from(pop, (v, i) => (G.hexes[i].land > 0 ? v / (HEX_AREA_KM2 * G.hexes[i].land) : null));
const wpOut = Array.from(wpHex, (v, i) => (G.hexes[i].land > 0 || v > 0 ? v : null));

// ------------------------------------------------------------------ 4. 县 / 地 / 省 表
const rate = (a, b) => (a != null && b ? a / b : null);
function derive(o) {
  if (!o || o.p2020 == null) return {};
  const P = o.p2020;
  // 某组细项覆盖人口 ≥ 95% 才给比例，分母用覆盖人口（例：福建沙县区、长泰区、龙海区与深圳大鹏新区缺年龄详情）
  const den = (g) => (o['cov_' + g] >= 0.95 * P ? o['cov_' + g] : null);
  const sh = (x, g) => (den(g) && x != null ? 100 * x / den(g) : null);
  const a60p = den('age10') ? o.a60_69 + o.a70_79 + o.a80p : null;
  return {
    pop2020: P, pop2010: o.p2010 ?? null, pop2000: o.p2000 ?? null,
    growth1020: o.p2010 ? (P / o.p2010 - 1) * 100 : null,
    urbanRate2020: sh(o.urban, 'urb'),
    sexRatio2020: den('sex') && o.female ? 100 * o.male / o.female : null,
    share0_14: sh(o.a0_14, 'age3'),
    share15_64: sh(o.a15_64, 'age3'),
    share15_59: den('age3') && a60p != null ? 100 - sh(o.a0_14, 'age3') - sh(a60p, 'age10') : null,
    share60p: sh(a60p, 'age10'),
    share65p: sh(o.a65p, 'age3'),
    share80p: sh(o.a80p, 'age10'),
    dependency: den('age3') && o.a15_64 ? 100 * (o.a0_14 + o.a65p) / o.a15_64 : null,
  };
}
const countyD = {};
for (const ad of Object.keys(C.byAdcode)) if (county[ad]) countyD[ad] = derive(county[ad]);
// 汇总
function agg(keyFn) {
  const out = {};
  const addTo = (k, o) => { const t = (out[k] ??= {}); for (const kk of Object.keys(o)) if (typeof o[kk] === 'number') t[kk] = (t[kk] || 0) + o[kk]; };
  for (const [ad, o] of Object.entries(county)) { if (o.hkmo) continue; const k = keyFn(ad); if (k) addTo(k, o); }
  for (const [city, o] of Object.entries(cityRemainder)) { const k = keyFn(null, city); if (k) addTo(k, o); }
  return out;
}
const cityKey = (ad, city) => String(city ?? C.byAdcode[ad].city);
const provKey = (ad, city) => String(city ? C.cities[city].prov : C.byAdcode[ad].prov);
const cityAgg = agg(cityKey), provAgg = agg(provKey);
// 港澳直接放到 city/prov
for (const prov of ['810000', '820000']) {
  const s = Object.entries(county).filter(([a, o]) => o.hkmo && String(C.byAdcode[a].prov) === prov).reduce((s, [, o]) => s + o.p2020, 0);
  if (s) { cityAgg[prov] = { p2020: s }; provAgg[prov] = { p2020: s }; }
}
const cityD = Object.fromEntries(Object.entries(cityAgg).map(([k, o]) => [k, derive(o)]));
const provD = Object.fromEntries(Object.entries(provAgg).map(([k, o]) => [k, derive(o)]));
// 地级 / 省级：优先使用 citypopulation 对该地级/省级单位自身的详情页（直接来自 NBS 地级/省级汇总表），
// 仅当其详情合计与列表页 2020 总人口相差 ≤1% 时采用（防止代码碰撞或口径不同）；否则保留分县加总（已按单位缩放）
const DETAIL_FIELDS = ['urbanRate2020', 'sexRatio2020', 'share0_14', 'share15_64', 'share15_59', 'share60p', 'share65p', 'share80p', 'dependency'];
const ownDetailUse = { city: 0, prov: 0, cityReject: [], provReject: [] };
function ownDetail(file, P) {
  const det = parseDetail(file); if (!det || !P) return null;
  const T = (det.Males || 0) + (det.Females || 0);
  if (!T || Math.abs(T / P - 1) > 0.01) return { reject: T };
  const o = { srcCodes: [] }; // addCounts 会写入 p2020
  addCounts({ x: o }, 'x', { code: 'own:' + file, native: file, pops: { 2020: P } }, det);
  return derive(o);
}
for (const r of cpRows.filter((r) => /^\d{4}$/.test(r.code) && !HKMO[r.list])) {
  const ad = r.code + '00'; if (!cityD[ad] || C.cities[ad]?.kind === 'municipality') continue;
  const d = ownDetail(r.code, r.pops['2020']); if (!d) continue;
  if (d.reject != null) { ownDetailUse.cityReject.push(`${r.native}(${d.reject} vs ${r.pops['2020']})`); continue; }
  for (const k of DETAIL_FIELDS) if (d[k] != null) cityD[ad][k] = d[k];
  ownDetailUse.city++;
}
{
  const { rows } = parseList(path.join(CP, 'list_prov.html'));
  for (const r of rows) {
    const ad = r.code.padEnd(6, '0'); if (!provD[ad]) continue;
    const d = ownDetail('P' + r.code, r.pops['2020']); if (!d) continue;
    if (d.reject != null) { ownDetailUse.provReject.push(`${r.native}(${d.reject} vs ${r.pops['2020']})`); continue; }
    for (const k of DETAIL_FIELDS) if (d[k] != null) provD[ad][k] = d[k];
    // 直辖市：地级行同省级
    if (cityD[ad] && C.cities[ad]?.kind === 'municipality') for (const k of DETAIL_FIELDS) if (d[k] != null) cityD[ad][k] = d[k];
    ownDetailUse.prov++;
  }
}
log('own detail pages used: city', ownDetailUse.city, 'prov', ownDetailUse.prov, 'rejected city', ownDetailUse.cityReject.length, ownDetailUse.cityReject.slice(0, 10), 'prov', ownDetailUse.provReject);
log('county detail basis mismatches (>1%)', detailMismatch.size, [...new Map([...detailMismatch].map(([c, v]) => [c, v]))].slice(0, 8).map(([c, v]) => `${c} ${v.native} ${v.p2020} vs ${v.detail}`));
// 一致性检查：年龄三组之和 = 100，城镇化 ≤ 100
{
  const bad = [];
  for (const [lvl, D] of [['county', countyD], ['city', cityD], ['prov', provD]]) for (const [ad, d] of Object.entries(D)) {
    if (d.share0_14 != null && Math.abs(d.share0_14 + d.share15_64 + d.share65p - 100) > 0.3) bad.push(`${lvl} ${ad} age`);
    if (d.urbanRate2020 != null && (d.urbanRate2020 > 100.001 || d.urbanRate2020 < 0)) bad.push(`${lvl} ${ad} urb`);
  }
  log('consistency violations', bad.length, bad.slice(0, 10));
  if (bad.length) throw new Error('detail consistency check failed');
}
// 校核：地级/省级详情页（citypopulation 直接给出的地级/省级合计）
const checks = [];
for (const r of cpRows.filter((r) => /^\d{4}$/.test(r.code))) {
  const ad = C.cities[r.code + '00'] ? r.code + '00' : C.cities[r.code.slice(0, 2) + '0000'] ? r.code.slice(0, 2) + '0000' : null;
  if (!ad || !cityAgg[ad] || C.cities[ad].kind === 'municipality') continue;
  const d = Math.abs(cityAgg[ad].p2020 - r.pops['2020']) / r.pops['2020'];
  if (d > 0.002) checks.push(`${r.native} 汇总 ${cityAgg[ad].p2020} vs 表 ${r.pops['2020']}`);
}
if (checks.length) log('prefecture sum mismatches:', checks.length, checks.slice(0, 15));
// 用地级详情页补齐汇总不完整的地级（例如区划变动）——仅记录
const provChecks = [];
{
  const { rows } = parseList(path.join(CP, 'list_prov.html'));
  for (const r of rows) {
    const ad = r.code.padEnd(6, '0');
    if (provAgg[ad] && r.pops['2020']) {
      const d = provAgg[ad].p2020 - r.pops['2020'];
      if (Math.abs(d) > 10) provChecks.push(`${r.native}: 分县合计 ${provAgg[ad].p2020} vs 省表 ${r.pops['2020']}`);
    }
  }
}
if (provChecks.length) { log('province mismatches', provChecks); gaps.push('分县合计与省级普查数不一致：' + provChecks.join('；')); }

// ------------------------------------------------------------------ 5. 维基百科：省级受教育程度、2024/2025 常住人口；地级城区人口
const wiki = (t) => JSON.parse(fs.readFileSync(path.join(RAW, 'wiki', t + '.json'), 'utf8')).parse.wikitext['*'];
const provByShort = {};
for (const [ad, c] of Object.entries(C.cities)) if (String(c.prov) === ad || c.kind === 'municipality' || c.kind === 'province') provByShort[c.provName.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '')] = String(c.prov);
for (const c of Object.values(C.byAdcode)) provByShort[c.provName.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '')] = String(c.prov);
const provOf = (s) => provByShort[String(s).replace(/\[\[|\]\]/g, '').replace(/.*\|/, '').replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '').trim()];
const wikiProv = { univ: {}, hs: {}, illit: {}, pop2024: {}, pop2025: {} };
{
  const w = wiki('中华人民共和国各省级行政区人口列表');
  const sec = w.slice(w.indexOf('== 2020年第七次人口普查分省指标'), w.indexOf('== 2010年第六次人口普查分省指标'));
  for (const row of sec.split(/\n\|-[^\n]*\n/).slice(1)) {
    const cells = row.split('\n').map((l) => l.replace(/^\|\s*/, '').replace(/^style="[^"]*"\s*\|\s*/, '').trim()).filter((l) => l && !l.startsWith('|}'));
    const name = cells.find((c) => /\[\[/.test(c)); if (!name) continue;
    const ad = provOf(name); if (!ad) continue;
    const i = cells.indexOf(name); const v = cells.slice(i + 1).map(num);
    // 总人口, 比重, 男, 女, 0-14, 15-64, 65+, 大学, %, 高中, %, 初中, %, 小学, %, 文盲
    wikiProv.univ[ad] = v[8]; wikiProv.hs[ad] = v[10];
  }
  const s2 = w.slice(w.indexOf('=== 近年比较 ==='), w.indexOf('=== 主要比較 ==='));
  for (const row of s2.split(/\n\|-[^\n]*\n/).slice(1)) {
    const rawCells = row.split('\n').map((l) => l.replace(/^\|\s*/, ''));
    const cells = rawCells.map((l) => l.replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, '').trim());
    const ad = provOf(cells[0]); if (!ad) continue;
    if (num(cells[1]) != null) wikiProv.pop2024[ad] = num(cells[1]) * 1e4;
    if (num(cells[2]) != null) {
      wikiProv.pop2025[ad] = num(cells[2]) * 1e4;
      // 2025 列的引用（多为各省统计公报 URL）；命名引用 <ref name=x /> 回查首次定义
      let ref = rawCells[2]?.match(/url\s*=\s*([^\s|}]+)/)?.[1];
      const nm = !ref && rawCells[2]?.match(/<ref name\s*=\s*"?([^"\/>]+?)"?\s*\/>/)?.[1];
      if (nm) { const i = s2.search(new RegExp('<ref name\\s*=\\s*"?' + nm.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"?\\s*>')); if (i >= 0) ref = s2.slice(i, i + 2000).match(/url\s*=\s*([^\s|}]+)/)?.[1]; }
      (wikiProv.ref2025 ??= {})[ad] = ref || 'https://zh.wikipedia.org/wiki/中华人民共和国各省级行政区人口列表';
    }
  }
}
const cityByName = {};
for (const [ad, c] of Object.entries(C.cities)) { cityByName[c.name] = ad; cityByName[c.name.replace(/(市|地区|盟)$/, '')] = ad; }
const wikiCity = { urbanCore: {}, town: {} }; const wikiCityMiss = [];
const wikiCounty = { urbanCore: {}, town: {} };
const countyByProvName = {};
for (const [ad, u] of Object.entries(C.byAdcode)) (countyByProvName[u.prov + '|' + u.name] ??= []).push(ad);
{
  const w = wiki('中華人民共和國城市人口排名');
  for (const line of w.split('\n')) {
    const m = line.match(/^\|\[\[([^\]|]+)(?:\|[^\]]*)?\]\]\s*\|\|\s*\[\[([^\]|]+)(?:\|([^\]]*))?\]\][^|]*\|\|([^|]*)\|\|([\d,]*)\|\|([\d,]*)\|\|([\d,]*)/);
    if (!m) continue;
    const nm = m[2].replace(/\s/g, '');
    let ad = cityByName[nm] || cityByName[nm.replace(/(市|地区|盟)$/, '')];
    if (!ad) { const p = provOf(m[1]); if (p && /直辖市/.test(m[4])) ad = p; }
    if (!ad) { // 县级市：按 省 + 县名 对到 DataV 县级单位
      const p = provOf(m[1]); const cn = nm.replace(/[（(].*$/, '');
      const cs = p ? countyByProvName[p + '|' + cn] : null;
      const cs2 = cs?.length ? cs : (p ? dvByProvBase.get(p + '|' + base(cn)) : null);
      if (cs2 && cs2.length === 1 && !cs?.length) { if (num(m[7]) != null) wikiCounty.urbanCore[cs2[0]] = num(m[7]); if (num(m[6]) != null) wikiCounty.town[cs2[0]] = num(m[6]); continue; }
      if (cs && cs.length === 1) { if (num(m[7]) != null) wikiCounty.urbanCore[cs[0]] = num(m[7]); if (num(m[6]) != null) wikiCounty.town[cs[0]] = num(m[6]); continue; }
      wikiCityMiss.push(nm); continue;
    }
    if (num(m[7]) != null) wikiCity.urbanCore[ad] = num(m[7]);
    if (num(m[6]) != null) wikiCity.town[ad] = num(m[6]);
  }
}
// 最新年份常住人口：维基百科省级/地级条目信息框（population_total + population_as_of，多引自当地统计公报）
function wikiFile(title) {
  const f = path.join(RAW, 'wiki', ('zh_' + title + '_s0.json').replace(/[\/:*?"<>|]/g, '_'));
  if (!fs.existsSync(f)) return null;
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  return j.parse ? j.parse.wikitext['*'] : null;
}
function wikiTitle(title) {
  const f = path.join(RAW, 'wiki', ('zh_' + title + '_s0.json').replace(/[\/:*?"<>|]/g, '_'));
  try { return JSON.parse(fs.readFileSync(f, 'utf8')).parse?.title || title; } catch { return title; }
}
function infoboxPop(w) {
  if (!w) return null;
  const lines = w.split('\n');
  const L = lines.find((l) => /^\s*\|\s*(人口|population_total)\s*=/.test(l));
  const Y = lines.find((l) => /^\s*\|\s*(人口年份|population_as_of)\s*=/.test(l));
  if (!L) return null;
  const body = L.replace(/^\s*\|\s*(人口|population_total)\s*=\s*/, '');
  const txt = body.replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, '').replace(/\{\{[^}]*\}\}/g, '').replace(/\[\[[^\]]*\]\]/g, '');
  const m = txt.match(/(\d[\d,]*(?:\.\d+)?)/); if (!m) return null;
  let v = +m[1].replace(/,/g, '');
  const wan = /万/.test(txt) || v < 1e5;
  if (wan) v *= 1e4;
  const year = Y ? +(Y.match(/(\d{4})/)?.[1] || 0) || null : null;
  let ref = body.match(/url\s*=\s*([^\s|}]+)/)?.[1] || null;
  if (!ref) {
    const nm = body.match(/<ref name\s*=\s*"?([^"\/>]+?)"?\s*\/>/)?.[1];
    if (nm) {
      const i = w.search(new RegExp('<ref name\\s*=\\s*"?' + nm.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"?\\s*>'));
      if (i >= 0) ref = w.slice(i, i + 3000).match(/url\s*=\s*([^\s|}]+)/)?.[1] || null;
    }
  }
  return { v, year, ref, huji: /户籍/.test(txt) };
}
const latest = { prov: {}, city: {} }; const latestRej = [];
function takeLatest(target, ad, title, censusPop) {
  const r = infoboxPop(wikiFile(title)); if (!r || !r.year) return false;
  r.title = wikiTitle(title);
  if (r.year <= 2020) return false; // 2020 即七普本身，不重复
  // 信息框常把户籍人口当常住人口：要求相对七普的年均变化 ≤ 3%（另加 3% 余量），且文字里不含“户籍”
  const allow = 0.03 * (r.year - 2020) + 0.03;
  if (r.huji || (censusPop && Math.abs(Math.log(r.v / censusPop)) > allow)) { latestRej.push(`${title} ${r.v} (${r.year}) vs 七普 ${censusPop}`); return false; }
  r.ref = r.ref || 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(r.title || title);
  target[ad] = r; return true;
}
for (const [ad, o] of Object.entries(provD)) {
  if (['810000', '820000'].includes(ad)) continue;
  const name = Object.values(C.byAdcode).find((u) => String(u.prov) === ad)?.provName;
  takeLatest(latest.prov, ad, name, o.pop2020);
}
for (const [ad, c] of Object.entries(C.cities)) {
  if (c.kind !== 'prefecture' && c.kind !== 'direct-county') continue;
  takeLatest(latest.city, ad, c.name, cityD[ad]?.pop2020) || takeLatest(latest.city, ad, `${c.name} (${c.provName})`, cityD[ad]?.pop2020);
}
for (const [ad, c] of Object.entries(C.cities)) if (c.kind === 'municipality' && latest.prov[ad]) latest.city[ad] = latest.prov[ad];
if (latestRej.length) gaps.push('维基信息框最新人口相对七普年均变化超过 3%（+3% 余量）或注明户籍、判为户籍口径而舍弃：' + latestRej.join('；'));
log('latest pop: prov', Object.keys(latest.prov).length, 'city', Object.keys(latest.city).length, 'rejected', latestRej.length);
if (wikiCityMiss.length) gaps.push('维基「城市人口排名」中未对上 DataV 地级单位的：' + wikiCityMiss.join('、'));
log('wiki prov 2024', Object.keys(wikiProv.pop2024).length, 'univ', Object.keys(wikiProv.univ).length, 'wiki city urbanCore', Object.keys(wikiCity.urbanCore).length, 'miss', wikiCityMiss.length);

// ------------------------------------------------------------------ 5b. 2025 年末常住人口：省 → 地 → 县 → hex
// 省级：维基近年比较表（引各省统计公报）优先；其余省份用人工检索表 PROV_2025（population-2025-curated.mjs）。
// 两者都有且相差 <0.1% 时取位数更多的那个（如吉林 2296.69 万）。
const MAINLAND = Object.keys(provD).filter((k) => !['810000', '820000', '710000'].includes(k));
const prov2025 = {};
for (const ad of MAINLAND) {
  const w = wikiProv.pop2025[ad], c = PROV_2025[ad];
  if (w != null && c) {
    const agree = Math.abs(c.wan * 1e4 / w - 1) < 0.001;
    if (!agree) gaps.push(`省级 2025 常住人口：维基 ${w / 1e4} 万与检索值 ${c.wan} 万（${c.src}）不一致，采用维基`);
    prov2025[ad] = { v: agree && !Number.isInteger(c.wan) ? c.wan * 1e4 : w, src: wikiProv.ref2025?.[ad], src2: c.url, secondary: false, via: '维基百科省级人口列表' };
  } else if (w != null) prov2025[ad] = { v: w, src: wikiProv.ref2025?.[ad], secondary: false, via: '维基百科省级人口列表' };
  else if (c) prov2025[ad] = { v: c.wan * 1e4, src: c.url, secondary: !!c.secondary, via: c.src };
  else gaps.push(`省级 2025 常住人口缺失：${ad}`);
}
// 全国核对：国家统计局 2025 年统计公报 年末全国人口（含现役军人，31 省合计一般比全国少约 200 万）
let nbs2025 = null;
{
  const f = path.join(RAW, 'y2025', 'nbs_tjgb2025.html');
  if (fs.existsSync(f)) { const t = fs.readFileSync(f, 'utf8').replace(/<[^>]+>/g, ''); const m = t.match(/年末全国人口(?:\[\d+\])?\s*(\d+)\s*万人/); if (m) nbs2025 = +m[1] * 1e4; }
}
const provSum2025 = MAINLAND.reduce((s, a) => s + (prov2025[a]?.v || 0), 0);
log('prov 2025 coverage', Object.keys(prov2025).length, '/ 31; sum', provSum2025, 'NBS national', nbs2025, 'diff', nbs2025 && nbs2025 - provSum2025);

// 地级：检索到的 2025 公报值（CITY_2025）直接采用。
// 公报辖区与 DataV/七普分县辖区不同的 4 个地级（COMPOSITE）：公报值作为“已发布核心”，只估算公报未覆盖的县（missing），
//   西安/咸阳另按西咸新区咸阳片区做转移（transfer）。这些地级仍标 pop2025Est = true（部分估算），核心值与 URL 记在 notes。
// 未发布的地级与 COMPOSITE 的 missing 县：省内余量 = 省 pop2025 − 已发布地级之和 − COMPOSITE 核心之和，按七普人口比例分配；
// 若余量对应的变化率偏离全省平均（省 pop2025/pop2020）超过 ±15%，改用全省平均比率（并记入缺口）。
// 西咸新区咸阳片区（七普）= 西安七普公报 12952907 人（注[2]“包括西咸咸阳片区”）− 西安 13 区县七普合计；
//   咸阳七普公报 3959842 人（剔除西咸、不含杨陵区）+ 杨陵区 + 该片区 = 咸阳分县合计，两侧恒等（76.96 万）。
//   2025 年该片区人数按西安公报口径同比例变化（1323.63 / 1295.2907）估算，从西安核心转给咸阳。
const XA_CENSUS_PUB = 12952907;
const COMPOSITE = {
  130600: { scope: '公报口径：含定州市，不含雄安新区雄县、容城、安新三县（地图上的保定含这三县）', missing: ['130629', '130632', '130638'], note: '保定市 2025 公报“年末全市(含定州)常住人口1008.61万人”不含雄安新区；DataV 辖区另含雄县、容城、安新三县，三县按省内余量估算后相加（高阳县龙化乡划入雄安的部分仍在高阳，未扣除）' },
  220500: { scope: '公报口径：不含梅河口市（地图上的通化含梅河口）', missing: ['220581'], note: '通化市 2025 公报“年末全市常住总人口为114.70万人”，注[1]“本公报中数据均不含梅河口数据”；DataV 辖区含梅河口市，梅河口按省内余量估算后相加（梅河口 2025 公报未检索到）' },
  610100: { scope: '公报口径：沿用七普口径，含西咸新区咸阳片区约 77 万人，比地图上西安 13 个区县的范围大', missing: [], transfer: -1, note: '西安市 2025 公报“年末常住人口1323.63万人”沿用七普口径（含西咸新区咸阳片区）；扣除该片区（七普 76.96 万，按西安公报口径同比例变化估算）得到 DataV 13 区县口径' },
  610400: { scope: '公报口径：不含西咸新区直管区（含共管区）和杨凌示范区，比地图上咸阳的范围小', missing: ['610403'], transfer: +1, note: '咸阳市 2025 公报“年末全市常住人口403.77万人”不含西咸新区直管区（含共管区）及杨凌示范区；加上西咸新区咸阳片区（同西安扣除值）与杨陵区（按省内余量估算，杨凌 2025 公报未检索到）' },
};
const xaOwn2020 = Object.keys(county).filter((a) => String(C.byAdcode[a]?.city) === '610100').reduce((s, a) => s + (county[a].p2020 || 0), 0);
const XIXIAN_XY_2020 = XA_CENSUS_PUB - xaOwn2020;
const XIXIAN_XY_2025 = CITY_2025[610100] ? XIXIAN_XY_2020 * CITY_2025[610100].wan * 1e4 / XA_CENSUS_PUB : 0;
log('西咸新区咸阳片区 2020', XIXIAN_XY_2020, '2025 est', Math.round(XIXIAN_XY_2025));
const city2025 = {}; // ad -> {v, est, src, secondary, note, method}
const countyRatioOverride = {}; // COMPOSITE missing 县 -> 余量比率
const provCity2025Check = [];
for (const p of MAINLAND) {
  const P25 = prov2025[p]?.v; const P20 = provD[p]?.pop2020; if (!P25 || !P20) continue;
  if (C.cities[p]?.kind === 'municipality') { city2025[p] = { v: P25, est: false, src: prov2025[p].src, secondary: prov2025[p].secondary, method: '直辖市整体 = 省级值' }; continue; }
  const members = Object.keys(C.cities).filter((a) => String(C.cities[a].prov) === p && cityD[a]?.pop2020 > 0);
  const comp = members.filter((a) => CITY_2025[a] && COMPOSITE[a]);
  const pub = members.filter((a) => CITY_2025[a] && !COMPOSITE[a]);
  const rest = members.filter((a) => !CITY_2025[a]);
  for (const a of pub) city2025[a] = { v: CITY_2025[a].wan * 1e4, est: false, src: CITY_2025[a].url, secondary: !!CITY_2025[a].secondary, via: CITY_2025[a].src };
  const missCounties = comp.flatMap((a) => COMPOSITE[a].missing);
  const core = comp.reduce((s, a) => s + CITY_2025[a].wan * 1e4, 0);
  const resid = P25 - pub.reduce((s, a) => s + city2025[a].v, 0) - core;
  const rest20 = rest.reduce((s, a) => s + cityD[a].pop2020, 0) + missCounties.reduce((s, a) => s + (county[a]?.p2020 || 0), 0);
  const R = P25 / P20;
  let f = R, method = '';
  if (rest20 > 0) {
    f = resid / rest20; method = '省内余量按七普比例分配';
    const label = [...rest.map((a) => C.cities[a].name), ...missCounties.map((a) => C.byAdcode[a].name)].join('、');
    if (!(f / R > 0.85 && f / R < 1.15)) { gaps.push(`${C.cities[members[0]].provName}：余量比率 ${(f / R).toFixed(3)}×全省平均，超出 ±15%，${label} 改用全省平均比率 ${R.toFixed(4)}`); f = R; method = '七普 × 全省 pop2025/pop2020'; }
    log('2025 remainder', C.cities[members[0]].provName, label, 'ratio', f.toFixed(4), 'prov avg', R.toFixed(4));
  }
  for (const a of rest) city2025[a] = { v: cityD[a].pop2020 * f, est: true, src: 'estimate', method, note: '未检索到 2025 公报常住人口' };
  for (const a of comp) {
    const c = COMPOSITE[a];
    const miss = c.missing.reduce((s, x) => s + (county[x]?.p2020 || 0) * f, 0);
    for (const x of c.missing) countyRatioOverride[x] = f;
    const v = CITY_2025[a].wan * 1e4 + miss + (c.transfer || 0) * XIXIAN_XY_2025;
    city2025[a] = { v, est: true, src: 'estimate', method: '公报值（辖区不同）+ 未覆盖县按省内余量' + (c.transfer ? ' ± 西咸新区咸阳片区' : ''), note: c.note, scope: c.scope, reported: CITY_2025[a].wan * 1e4, reportedUrl: CITY_2025[a].url, reportedSecondary: !!CITY_2025[a].secondary };
  }
  const sum = members.reduce((s, a) => s + city2025[a].v, 0);
  if (Math.abs(sum - P25) > 500) provCity2025Check.push(`${C.cities[members[0]].provName} 地级合计 ${(sum / 1e4).toFixed(2)} 万 vs 省 ${(P25 / 1e4).toFixed(2)} 万（差 ${((sum - P25) / 1e4).toFixed(2)} 万，地级全部已发布，未强行配平）`);
}
const nPub = Object.values(city2025).filter((o) => !o.est).length, nEst = Object.values(city2025).filter((o) => o.est).length;
log('city 2025 published', nPub, 'estimated', nEst, 'prov-sum mismatches', provCity2025Check);
if (provCity2025Check.length) gaps.push('2025 地级合计与省级值不一致（全部地级已发布，口径差异）：' + provCity2025Check.join('；'));
gaps.push('2025 地级估算（' + nEst + ' 个）：' + Object.entries(city2025).filter(([, o]) => o.est).map(([a]) => C.cities[a].name + (COMPOSITE[a] ? '（公报值辖区不同，部分估算）' : '')).join('、'));
// 县级：七普县值 × 所在地级 pop2025/pop2020（直辖市各区用全市统一比率）；功能区余量同比例
const cityRatio25 = Object.fromEntries(Object.entries(city2025).map(([a, o]) => [a, o.v / cityD[a].pop2020]));
const compCoreRatio = Object.fromEntries(Object.keys(COMPOSITE).filter((a) => city2025[a]).map((a) => {
  const m25 = COMPOSITE[a].missing.reduce((s, x) => s + (county[x]?.p2020 || 0) * (countyRatioOverride[x] ?? 0), 0);
  const m20 = COMPOSITE[a].missing.reduce((s, x) => s + (county[x]?.p2020 || 0), 0);
  return [a, (city2025[a].v - m25) / (cityD[a].pop2020 - m20)];
}));
const county2025 = {};
for (const [ad, o] of Object.entries(county)) {
  if (o.hkmo || o.p2020 == null) continue;
  const own = String(C.byAdcode[ad].city), comp = COMPOSITE[own];
  // COMPOSITE 地级：未覆盖县用余量比率，其余县用（地级 − 未覆盖县）/（七普 − 未覆盖县）
  const r = countyRatioOverride[ad] ?? (comp ? compCoreRatio[own] : undefined) ?? cityRatio25[own] ?? cityRatio25[String(C.byAdcode[ad].prov)];
  if (r != null) county2025[ad] = o.p2020 * r;
}
// hex：县 pop2025 按同一 WorldPop 权重分摊；台湾、金门（WorldPop 原值）与港澳（2021 普查）不变
const pop25 = new Float64Array(N);
for (const ad of Object.keys(C.byAdcode)) {
  const o = county[ad];
  if (o?.p2020 != null) distribute(ad, county2025[ad] ?? o.p2020, pop25);
  else if (wpCH[ad]) for (const [h, x] of Object.entries(wpCH[ad])) pop25[h] += x;
}
for (const [city, o] of Object.entries(cityRemainder)) {
  const ads = Object.keys(C.byAdcode).filter((a) => String(C.byAdcode[a].city) === city);
  const tot = ads.reduce((s, a) => s + (wpCounty[a] || 0), 0);
  for (const a of ads) distribute(a, o.p2020 * (cityRatio25[city] ?? 1) * (wpCounty[a] || 0) / tot, pop25);
}
const pop25Out = Array.from(pop25, (v, i) => (G.hexes[i].land > 0 ? v : (v > 0 ? v : null)));
const density25 = Array.from(pop25, (v, i) => (G.hexes[i].land > 0 ? v / (HEX_AREA_KM2 * G.hexes[i].land) : null));

// ------------------------------------------------------------------ 6. hex 广播字段（按 hex 主导县）
const bc = (field) => G.hexes.map((h) => (h.land > 0 && h.county != null && countyD[h.county]?.[field] != null ? countyD[h.county][field] : null));

// ------------------------------------------------------------------ 7. 输出
const col = (label, unit, values, desc, digits = 4) => ({ label, unit, desc, values: Object.fromEntries(Object.entries(values).filter(([, v]) => v != null && Number.isFinite(v)).map(([k, v]) => [k, +Number(v).toPrecision(digits)])) });
const pick = (D, f) => Object.fromEntries(Object.entries(D).map(([k, o]) => [k, o[f]]));
const SRC_CP = 'citypopulation.de（Thomas Brinkhoff）转录自国家统计局《中国人口普查分县资料2020》';
const tableCols = (D, lvl) => ({
  pop2020: col('七普常住人口', '人', pick(D, 'pop2020'), `2020-11-01 第七次全国人口普查常住人口。${SRC_CP}${lvl !== 'county' ? '；由分县值汇总' : ''}`, 9),
  pop2010: col('六普常住人口', '人', pick(D, 'pop2010'), `2010-11-01 第六次人口普查，按 2020 年区划回溯（${SRC_CP}）`, 9),
  pop2000: col('五普常住人口', '人', pick(D, 'pop2000'), `2000-11-01 第五次人口普查，按 2020 年区划回溯（${SRC_CP}）`, 9),
  growth1020: col('2010→2020 人口增长', '%', pick(D, 'growth1020'), '七普/六普 − 1', 3),
  urbanRate2020: col('城镇化率（七普）', '%', pick(D, 'urbanRate2020'), '七普城镇人口 / 常住人口', 3),
  sexRatio2020: col('性别比（七普）', '男/百女', pick(D, 'sexRatio2020'), '', 4),
  share0_14: col('0–14 岁占比', '%', pick(D, 'share0_14'), '七普', 3),
  share15_64: col('15–64 岁占比', '%', pick(D, 'share15_64'), '七普', 3),
  share15_59: col('15–59 岁占比', '%', pick(D, 'share15_59'), '七普（总人口 − 0–14 − 60+）', 3),
  share60p: col('60 岁及以上占比', '%', pick(D, 'share60p'), '七普（60–69 + 70–79 + 80+）', 3),
  share65p: col('65 岁及以上占比', '%', pick(D, 'share65p'), '七普', 3),
  share80p: col('80 岁及以上占比', '%', pick(D, 'share80p'), '七普', 3),
  dependency: col('总抚养比', '%', pick(D, 'dependency'), '(0–14 + 65+) / 15–64', 3),
});
const countyCols = tableCols(countyD, 'county');
const areaOf = (a) => (county[a]?.areaCP > 0 && !county[a].areaMissing ? county[a].areaCP : C.byAdcode[a].areaKm2);
countyCols.density2020 = col('人口密度（七普）', '人/km²', Object.fromEntries(Object.entries(countyD).map(([a, o]) => [a, areaOf(a) > 0 ? o.pop2020 / areaOf(a) : null])), '七普常住人口 / 行政区面积（citypopulation.de 所列面积；缺失时用网格估算面积 counties.json areaKm2）', 4);
countyCols.areaKm2 = col('行政区面积', 'km²', Object.fromEntries(Object.keys(countyD).map((a) => [a, areaOf(a)])), 'citypopulation.de 所列面积（多为二调/统计年鉴口径）；缺失时用网格估算', 4);
countyCols.wpPop2020 = col('WorldPop 2020 人口', '人', Object.fromEntries(Object.entries(wpCounty).map(([a, v]) => [a, v])), 'WorldPop 1km UN-adjusted 栅格按 DataV 县界汇总（对照用）', 4);
// 港澳分区（2021）单列
countyCols.popHKMO2021 = col('港澳分区人口（2021 普查）', '人', Object.fromEntries(Object.entries(county).filter(([, o]) => o.hkmo).map(([a, o]) => [a, o.p2020])), '香港 2021 人口普查（2021-06-30）、澳门 2021 人口普查（2021-08-07），citypopulation.de', 9);
for (const a of Object.keys(countyCols.pop2020.values)) if (county[a]?.hkmo) delete countyCols.pop2020.values[a];

const cityCols = tableCols(Object.fromEntries(Object.entries(cityD).filter(([k]) => !['810000', '820000'].includes(k))), 'city');
cityCols.urbanCore2020 = col('城区常住人口（七普）', '人', wikiCity.urbanCore, '维基百科「中華人民共和國城市人口排名」，引《中国人口普查分县资料2020》，2020 年区划', 9);
cityCols.townPop2020 = col('城镇人口（七普）', '人', wikiCity.town, '同上', 9);
cityCols.popLatest = { confidence: 'low', ...col('最新常住人口（低置信度）', '人', Object.fromEntries(Object.entries(latest.city).map(([k, r]) => [k, r.v])), '维基百科地级条目信息框 population_total / population_as_of（年份 2021–2025 不一；只收录相对七普年均变化 ≤3% 的值，以排除误填的户籍人口）。年份见 years；refs 为信息框所引统计公报 URL，无引用时为维基条目 URL（191 条中约 187 条无公报引用，界面上应标为低置信度）', 5), years: Object.fromEntries(Object.entries(latest.city).map(([k, r]) => [k, r.year])), refs: Object.fromEntries(Object.entries(latest.city).filter(([, r]) => r.ref).map(([k, r]) => [k, r.ref])) };
{
  const ratio = {};
  for (const [a, o] of Object.entries(county)) { const ms = o.srcCodes.filter((c) => detailMismatch.has(c)); if (ms.length) ratio[a] = ms.reduce((t, c) => t + detailMismatch.get(c).detail, 0) / ms.reduce((t, c) => t + detailMismatch.get(c).p2020, 0); }
  countyCols.detailBasisRatio = col('详情口径比（详情合计 / 七普总人口）', '倍', ratio, '仅列出相差 >1% 的县：citypopulation 详情页（性别/城乡/年龄）与列表页总人口口径不同（多为“含开发区部分”单位）。这些县的比例按详情页自身合计计算，代表的是略有不同的辖区，置信度较低', 4);
  gaps.push(`${Object.keys(ratio).length} 个县的性别/城乡/年龄详情与七普总人口口径相差 >1%（多为含/不含开发区部分），其比例按详情页自身合计计算，见 county.detailBasisRatio；地级/省级比例直接取地级/省级详情页（与七普公报一致），河北 11 个地级因详情页代码碰撞改用分县加总`);
}
countyCols.pop2025 = col('2025 年末常住人口（估算）', '人', county2025, '估算：七普县值 × 所在地级 pop2025/pop2020（直辖市各区用全市统一比率），即假定地级内各县同比例变化；不是官方分县数。港澳、台湾、金门无值', 6);
countyCols.urbanCore2020 = col('县级市城区常住人口（七普）', '人', wikiCounty.urbanCore, '维基百科「中華人民共和國城市人口排名」县级市部分，引《中国人口普查分县资料2020》', 9);
{
  // 对外显示值：辖区不同的地级用公报原值（o.reported），其余用 o.v；o.v（按地图边界）另存 pop2025MapBoundary，供县 / 格分摊
  const shown = (o) => o.reported ?? o.v, shownEst = (o) => (o.reported != null ? false : !!o.est);
  const vals = Object.fromEntries(Object.entries(city2025).map(([a, o]) => [a, shown(o)]));
  cityCols.pop2025 = {
    ...col('2025 年末常住人口', '人', vals, '已发布值：各地 2025 年统计公报的年末常住人口（多数经新闻、聚汇数据 gotohui、红黑人口库等二手页面转录，见 secondary；来源 URL 见 pop2025Source）。估算值（pop2025Est = true）：省 pop2025 减去省内已发布地级之和的余量，按七普人口比例分给未发布的地级。保定、通化、西安、咸阳显示公报原值，其公报辖区与地图边界不同（口径见 pop2025Scope；按地图边界折算的值见 pop2025MapBoundary），因此这几市与同省其他市相加不等于全省。直辖市 = 省级值', 6),
    secondary: Object.fromEntries(Object.entries(city2025).filter(([, o]) => (!o.est && o.secondary) || o.reportedSecondary).map(([a]) => [a, true])),
    notes: Object.fromEntries(Object.entries(city2025).filter(([, o]) => o.note).map(([a, o]) => [a, o.note + (o.reported ? `；公报值 ${(o.reported / 1e4).toFixed(2)} 万（${o.reportedUrl}）` : '')])),
  };
  cityCols.pop2025Source = { label: '2025 常住人口来源', unit: '', desc: 'URL（已发布值）或 estimate:<方法>（估算值）', values: Object.fromEntries(Object.entries(city2025).map(([a, o]) => [a, o.reportedUrl || (o.est ? 'estimate:' + o.method : o.src)])) };
  cityCols.pop2025Scope = { label: '2025 常住人口口径说明', unit: '', desc: '公报辖区与地图边界不同时的一句话说明', values: Object.fromEntries(Object.entries(city2025).filter(([, o]) => o.scope).map(([a, o]) => [a, o.scope])) };
  cityCols.pop2025MapBoundary = col('2025 常住人口（按地图边界折算）', '人', Object.fromEntries(Object.entries(city2025).filter(([, o]) => o.reported != null).map(([a, o]) => [a, o.v])), '公报辖区与地图边界不同的地级：公报值 ± 未覆盖部分的估算，用于县 / 格分摊', 6);
  cityCols.pop2025Est = { label: '2025 常住人口是否估算', unit: '', desc: 'true = 估算（无已发布 2025 值）；false = 已发布值（辖区不同的 4 市也是公报原值，见 pop2025Scope）', values: Object.fromEntries(Object.entries(city2025).map(([a, o]) => [a, shownEst(o)])) };
  cityCols.growth2025 = col('2020→2025 人口变化', '%', Object.fromEntries(Object.entries(city2025).map(([a, o]) => [a, (o.v / cityD[a].pop2020 - 1) * 100])), 'pop2025 / pop2020 − 1（2020 为七普 11-01 时点，2025 为年末，约 5.2 年）', 3);
}
cityCols.popHKMO2021 = col('港澳人口（2021 普查）', '人', { 810000: cityAgg['810000']?.p2020, 820000: cityAgg['820000']?.p2020 }, 'citypopulation.de 港澳 2021 普查分区合计', 9);
const provCols = tableCols(Object.fromEntries(Object.entries(provD).filter(([k]) => !['810000', '820000'].includes(k))), 'province');
provCols.pop2024 = col('2024 年末常住人口', '人', wikiProv.pop2024, '维基百科「中华人民共和国各省级行政区人口列表」近年比较表（汇编自各省统计公报/国家统计局），万人取整', 6);
provCols.pop2025 = { ...col('2025 年末常住人口', '人', Object.fromEntries(Object.entries(prov2025).map(([a, o]) => [a, o.v])), `31 省全覆盖：维基百科近年比较表（引各省统计公报）${Object.values(prov2025).filter((o) => o.via === '维基百科省级人口列表').length} 省，其余由人工检索各省统计公报转载/新闻（见 pop2025Source、secondary）。31 省合计 ${(provSum2025 / 1e4).toFixed(2)} 万；国家统计局 2025 年统计公报年末全国人口 ${nbs2025 ? nbs2025 / 1e4 : '?'} 万（含现役军人等，不分省）`, 7), secondary: Object.fromEntries(Object.entries(prov2025).filter(([, o]) => o.secondary).map(([a]) => [a, true])) };
provCols.pop2025Source = { label: '2025 常住人口来源', unit: '', desc: '省级统计公报 URL（或转载页面）', values: Object.fromEntries(Object.entries(prov2025).map(([a, o]) => [a, o.src])) };
provCols.growth2025 = col('2020→2025 人口变化', '%', Object.fromEntries(Object.entries(prov2025).map(([a, o]) => [a, (o.v / provD[a].pop2020 - 1) * 100])), 'pop2025 / pop2020 − 1', 3);
provCols.popLatest = { ...col('最新年末常住人口', '人', Object.fromEntries(Object.entries(latest.prov).map(([k, r]) => [k, r.v])), '维基百科省级条目信息框（人口/人口年份），多数引自 2024 或 2025 年统计公报；年份见 years，来源见 refs', 6), years: Object.fromEntries(Object.entries(latest.prov).map(([k, r]) => [k, r.year])), refs: Object.fromEntries(Object.entries(latest.prov).map(([k, r]) => [k, r.ref])) };
provCols.univShare2020 = col('大学（大专及以上）文化程度占比', '%', wikiProv.univ, '七普，维基百科转录国家统计局第七次人口普查公报', 4);
provCols.highSchoolShare2020 = col('高中（含中专）文化程度占比', '%', wikiProv.hs, '同上', 4);

const layer = {
  id: 'population', title: '人口', year: '2025（常住人口）/ 2020（七普结构）',
  sources: [
    { name: 'WorldPop Global 2000-2020 1km UN-adjusted (unconstrained), 2020, CHN/HKG/MAC/TWN', publisher: 'WorldPop, University of Southampton', url: 'https://data.worldpop.org/GIS/Population/Global_2000_2020_1km_UNadj/2020/CHN/chn_ppp_2020_1km_Aggregated_UNadj.tif', license: 'CC BY 4.0', retrieved: TODAY },
    { name: 'China: Administrative Division (census 2000/2010/2020, county level, with age/sex/urbanization detail)', publisher: 'citypopulation.de (Thomas Brinkhoff), data: National Bureau of Statistics of China', url: 'https://www.citypopulation.de/en/china/admin/', license: 'CC BY 4.0（网站声明）；原始数据 NBS', retrieved: TODAY },
    { name: '中华人民共和国各省级行政区人口列表', publisher: '维基百科（汇编自国家统计局七普公报、各省统计公报）', url: 'https://zh.wikipedia.org/wiki/中华人民共和国各省级行政区人口列表', license: 'CC BY-SA 4.0', retrieved: TODAY },
    { name: '中华人民共和国2025年国民经济和社会发展统计公报（年末全国人口，全国核对）', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/zxfb/202602/t20260228_1962662.html', license: '政府公开信息', retrieved: TODAY },
    { name: '各省、各地级 2025 年国民经济和社会发展统计公报：年末常住人口（人工检索整理，逐条 URL 见 province/city.pop2025Source）', publisher: '各省/市统计局；多数经第一财经、聚汇数据 gotohui.com、红黑人口库 hongheiku.com、马克集数等转录', url: 'https://www.gotohui.com/ranking/renkou/city/14', license: '政府公开信息 / 转录页面', retrieved: TODAY },
    { name: '中華人民共和國城市人口排名', publisher: '维基百科（引《中国人口普查分县资料2020》）', url: 'https://zh.wikipedia.org/wiki/中華人民共和國城市人口排名', license: 'CC BY-SA 4.0', retrieved: TODAY },
  ],
  hex: {
    pop: { label: '人口（2025）', unit: '人', desc: '2025 年末常住人口估算：县级 pop2025（七普县值 × 地级 2025/2020 比率；地级值来自 2025 统计公报或省内余量估算）在县内按 WorldPop 2020 1km 栅格分配到 hex。台湾、金门仍为 WorldPop 2020 原值，港澳仍为 2021 普查分区值——均不是 2025。所有陆地 hex 非空，可作其他图层的分配权重。', values: roundArr(pop25Out, 4) },
    pop2020: { label: '人口（七普 2020）', unit: '人', desc: '七普（2020-11-01）分县常住人口，在县内按 WorldPop 2020 1km 栅格分配到 hex（台湾、金门为 WorldPop 原值；港澳为 2021 普查分区按 WorldPop 分配）；按县加总严格等于七普值', values: roundArr(popOut, 4) },
    density: { label: '人口密度（2025）', unit: '人/km²', desc: 'pop（2025 估算）/ (hex 面积 × 陆地比例)', values: roundArr(density25, 3) },
    wpPop: { label: 'WorldPop 人口（原值）', unit: '人', desc: 'WorldPop 2020 1km UN-adjusted 直接汇总（未用普查校准）', values: roundArr(wpOut, 4) },
    growth1020: { label: '2010→2020 人口增长', unit: '%', desc: '所在县（hex 主导县）七普/六普 − 1', values: roundArr(bc('growth1020'), 3) },
    urbanRate: { label: '城镇化率', unit: '%', desc: '所在县七普城镇人口占比', values: roundArr(bc('urbanRate2020'), 3) },
    share65p: { label: '65 岁及以上占比', unit: '%', desc: '所在县七普', values: roundArr(bc('share65p'), 3) },
    share0_14: { label: '0–14 岁占比', unit: '%', desc: '所在县七普', values: roundArr(bc('share0_14'), 3) },
  },
  county: countyCols,
  city: cityCols,
  province: provCols,
  civ: {
    citySize: '城市人口规模 = 地级 pop2025（或 urbanCore2020 城区人口，七普）；建议 城市等级 = round(log2(城区人口/5万))，上海/北京/深圳/重庆主城约 8–9 级',
    food: '人口是食物消耗：每格食物盈余可用 农业产出 − pop × 人均口粮',
    growth: 'growth1020 → 城市增长率（东北、川渝农村负增长；深圳、成都、郑州、西安强增长）',
    amenity: '老龄化 share65p 高 → 宜居需求↑、生产力↓；dependency 抚养比作为“幸福度压力”',
    citizens: '市民数可按 pop / 10 万 取整，城镇化率决定 城市人口 vs 乡村（地块工人）比例',
  },
};
const file = writeLayer('population', layer);
log('wrote', file, (fs.statSync(file).size / 1e6).toFixed(2), 'MB');

// ------------------------------------------------------------------ 8. 自检
const sumBy = (pred) => G.hexes.reduce((s, h, i) => s + (pred(h) ? pop[i] : 0), 0);
const mainland = sumBy((h) => h.prov && !['710000', '810000', '820000'].includes(String(h.prov)));
const nullLand = G.hexes.filter((h, i) => h.land > 0 && popOut[i] == null).length;
log('hex pop total', Math.round(pop.reduce((a, b) => a + b, 0)), 'mainland (by hex prov)', Math.round(mainland), 'null land hexes', nullLand);
log('census mainland county sum', Object.entries(provAgg).filter(([k]) => !['810000', '820000'].includes(k)).reduce((s, [, o]) => s + o.p2020, 0));
{
  const m25 = G.hexes.reduce((s, h, i) => s + (h.prov && !['710000', '810000', '820000'].includes(String(h.prov)) ? pop25[i] : 0), 0);
  const c25 = Object.values(county2025).reduce((a, b) => a + b, 0) + Object.entries(cityRemainder).reduce((s, [c, o]) => s + o.p2020 * (cityRatio25[c] ?? 1), 0);
  log('hex pop2025 total', Math.round(pop25.reduce((a, b) => a + b, 0)), 'mainland (by hex prov)', Math.round(m25), 'county2025+remainder sum', Math.round(c25), 'prov2025 sum', provSum2025, 'NBS', nbs2025);
  for (const ad of ['310000', '440100', '440300', '130600', '610100', '610400', '320600']) log(ad, C.cities[ad]?.name, Math.round(city2025[ad]?.v), city2025[ad]?.est ? 'est' : 'pub', Math.round(cityD[ad]?.pop2020));
}
for (const ad of ['310000', '110000', '440300', '500000', '540000']) log(ad, C.cities[ad]?.name, JSON.stringify(cityD[ad] ? { pop: cityD[ad].pop2020, urb: cityD[ad].urbanRate2020?.toFixed(1), s65: cityD[ad].share65p?.toFixed(1) } : null));
fs.writeFileSync(path.join(RAW, 'gaps.json'), JSON.stringify({ gaps, dvMissing, checks, provChecks, provCity2025Check, nbs2025, provSum2025 }, null, 1));
