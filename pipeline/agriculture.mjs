// 农业领域图层：data/layers/agriculture.json
// 读 raw/agriculture/ 下的缓存（先跑 node pipeline/agriculture-fetch.mjs），生成每格作物产量、牲畜头数、食物指数与资源建议。
//
// 方法概要
//  1) FAO GAEZ v4 主题 6（2010，基于 IFPRI SPAM 2010 的 5′ 作物分布）→ 每个 5′ 像元 3×3 子采样落到 hex 上；
//     落在 Natural Earth 10m 外国多边形上的子像元丢弃（NE 按实际控制线划分，藏南地区为中国领土、目前被印度非法占据，这部分子像元也被丢弃，见下）。
//     依赖：data/layers/terrain.json（fishCandidate 用 hex.oceanFrac）。
//  2) 粮食作物用国家统计局 2025 年分省粮食总产量 + 全国分品种产量做双向比例拟合（IPF）：
//     保留 SPAM 的空间格局，总量对齐 2025 年官方数字。棉花按 2025 年分省棉花产量逐省校准。
//     糖料、油料、茶叶按 2025 年全国总量等比缩放（无分省数据）。
//  3) FAO GLW4 2015 牲畜分布（头数，分区密度法 Da）同样落到 hex。
//  4) 县/地级/省汇总、食物指数、每格资源建议。
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { fromFile } from 'geotiff';
import * as shapefile from 'shapefile';
import AdmZip from 'adm-zip';
import { ROOT, loadGrid, loadCounties, hexOfLonLat, writeLayer, roundArr, neighbors, HEX_AREA_KM2 } from '../lib/grid.mjs';
import { GAEZ_CROPS, GLW4, NBS_PAGES } from './agriculture-fetch.mjs';
import { decode } from './agriculture-bulletins.mjs';

const RAW = path.join(ROOT, 'raw/agriculture');
const grid = loadGrid();
const counties = loadCounties();
const N = grid.count;
const H = grid.hexes;
const RETRIEVED = '2026-11-26';

// ---------- 栅格 → hex ----------
// 中国范围窗口（含台湾、海南；南海诸岛不在网格内）
const BBOX = { w: 73, e: 136, s: 17, n: 54 };
const SUB = 3; // 每像元 3×3 子采样

// ---------- 国界掩膜（Natural Earth 10m，事实控制线） ----------
// 网格用的 DataV 边界（中国领土全境，含藏南地区）在藏南及与尼泊尔/不丹/缅甸接壤的细条上与 NE 实际控制线不一致；SPAM/GLW4 在这些像元里放的是印度等邻国统计的作物和牲畜，不是我国统计，故不计入。
// 这里把 NE 国家多边形扫描线栅格化到 1/60° 位图：1 = 中国大陆/台湾/香港/澳门，2 = 其他国家，0 = 海。
// 子像元落在 2（邻国陆地）上的一律丢弃；落在海上（0）但所在 hex 有中国陆地的仍保留（沿海像元的产量本就属于岸上）。
const MRES = 60;
const MW = (BBOX.e - BBOX.w) * MRES, MH = (BBOX.n - BBOX.s) * MRES;
const mask = new Uint8Array(MW * MH);
{
  const zip = new AdmZip(path.join(RAW, 'ne', 'ne_10m_admin_0_countries.zip'));
  const ent = (ext) => zip.getEntries().find((e) => e.entryName.endsWith('ne_10m_admin_0_countries.' + ext)).getData();
  const src = await shapefile.open(ent('shp'), ent('dbf'), { encoding: 'utf-8' });
  const CN = new Set(['CHN', 'TWN', 'HKG', 'MAC']);
  for (let r = await src.read(); !r.done; r = await src.read()) {
    const g = r.value.geometry; if (!g) continue;
    const code = CN.has(r.value.properties.ADM0_A3) ? 1 : 2;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    for (const poly of polys) {
      const rows = new Map(); // 行 → 交点 x（列坐标）
      for (const ring of poly) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const y1 = (BBOX.n - ring[j][1]) * MRES - 0.5, y2 = (BBOX.n - ring[i][1]) * MRES - 0.5;
        const x1 = (ring[j][0] - BBOX.w) * MRES - 0.5, x2 = (ring[i][0] - BBOX.w) * MRES - 0.5;
        if (y1 === y2) continue;
        const lo = Math.max(0, Math.ceil(Math.min(y1, y2))), hi = Math.min(MH - 1, Math.ceil(Math.max(y1, y2)) - 1);
        for (let y = lo; y <= hi; y++) { const x = x1 + ((y - y1) * (x2 - x1)) / (y2 - y1); (rows.get(y) || rows.set(y, []).get(y)).push(x); }
      }
      for (const [y, xs] of rows) {
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const a = Math.max(0, Math.ceil(xs[k])), b = Math.min(MW - 1, Math.floor(xs[k + 1]));
          for (let x = a; x <= b; x++) mask[y * MW + x] = code;
        }
      }
    }
  }
}
const maskAt = (lon, lat) => {
  const x = Math.floor((lon - BBOX.w) * MRES), y = Math.floor((BBOX.n - lat) * MRES);
  return x < 0 || y < 0 || x >= MW || y >= MH ? 2 : mask[y * MW + x];
};
const mapCache = new Map();
function pixelHexMap(origin, res, x0, y0, W, Hh) {
  const key = [origin[0], origin[1], res[0], res[1], x0, y0, W, Hh].join(',');
  if (mapCache.has(key)) return mapCache.get(key);
  const m = new Int32Array(W * Hh * SUB * SUB);
  let k = 0;
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    for (let sy = 0; sy < SUB; sy++) for (let sx = 0; sx < SUB; sx++) {
      const lon = origin[0] + (x0 + x + (sx + 0.5) / SUB) * res[0];
      const lat = origin[1] + (y0 + y + (sy + 0.5) / SUB) * res[1];
      const h = hexOfLonLat(lon, lat);
      m[k++] = h >= 0 && H[h].land > 0 && maskAt(lon, lat) !== 2 ? h : -1;
    }
  }
  mapCache.set(key, m);
  return m;
}
async function rasterToHex(file, scale = 1) {
  const tif = await fromFile(file);
  const im = await tif.getImage();
  const origin = im.getOrigin(), res = im.getResolution();
  const nod = im.getGDALNoData();
  const x0 = Math.max(0, Math.floor((BBOX.w - origin[0]) / res[0]));
  const x1 = Math.min(im.getWidth(), Math.ceil((BBOX.e - origin[0]) / res[0]));
  const y0 = Math.max(0, Math.floor((BBOX.n - origin[1]) / res[1]));
  const y1 = Math.min(im.getHeight(), Math.ceil((BBOX.s - origin[1]) / res[1]));
  const W = x1 - x0, Hh = y1 - y0;
  const [band] = await im.readRasters({ window: [x0, y0, x1, y1] });
  const m = pixelHexMap(origin, res, x0, y0, W, Hh);
  const out = new Float64Array(N);
  const ss = SUB * SUB;
  for (let p = 0; p < W * Hh; p++) {
    let v = band[p];
    if (!(v > 0) || v > 1e30 || (nod != null && v === nod)) continue;
    v = (v * scale) / ss;
    for (let s = 0; s < ss; s++) { const h = m[p * ss + s]; if (h >= 0) out[h] += v; }
  }
  return out;
}

// ---------- 国家统计局公告解析 ----------
const PROV_BY_NAME = {};
for (const c of Object.values(counties.byAdcode)) PROV_BY_NAME[c.provName] = c.prov;
function provCode(name) {
  name = name.replace(/\s+/g, '');
  for (const [full, ad] of Object.entries(PROV_BY_NAME)) if (full.startsWith(name) || full.replace(/(省|市|自治区|壮族|回族|维吾尔|特别行政区)/g, '') === name) return ad;
  return null;
}
function parseProvTable(file, mustHave) {
  const $ = cheerio.load(fs.readFileSync(file, 'utf8'));
  let best = null;
  $('table').each((_, t) => {
    const rows = [];
    $(t).find('tr').each((__, tr) => rows.push($(tr).find('td,th').map((___, td) => $(td).text().replace(/\s+/g, '')).get()));
    if (rows.some((r) => r[0] === mustHave) && rows.some((r) => r[0] === '新疆')) best = best || rows;
  });
  if (!best) throw new Error('table not found in ' + file);
  const out = {};
  for (const r of best) {
    if (!r[0] || r[0] === '全国总计') { if (r[0]) out.national = r.slice(1).map((x) => (x === '' ? null : +x)); continue; }
    const ad = provCode(r[0]);
    if (ad) out[ad] = r.slice(1).map((x) => (x === '' || isNaN(+x) ? null : +x));
  }
  return out;
}
function communiqueText() {
  const t = fs.readFileSync(path.join(RAW, 'nbs/communique2025.html'), 'utf8');
  return t.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, '');
}
function grab(text, re) { const m = text.match(re); if (!m) throw new Error('communique: ' + re); return +m[1]; }

// ---------- 主流程 ----------
const gaez = {}; // code -> {prd, har}
for (const code of Object.keys(GAEZ_CROPS)) {
  gaez[code] = {};
  for (const v of ['prd', 'har']) {
    const f = path.join(RAW, 'gaez', `${code}_2010_${v}.tif`);
    if (!fs.existsSync(f)) { console.warn('missing', f); continue; }
    // prd: 1000 t（或 mln GK$），har: 1000 ha
    gaez[code][v] = await rasterToHex(f, v === 'har' ? 1000 : (['cc2', 'frt', 'veg', 'fdd', 'nes', 'pls'].includes(code) ? 1e6 : 1000));
  }
}
const valF = path.join(RAW, 'gaez', 'all_2010_val.tif');
const cropVal = fs.existsSync(valF) ? await rasterToHex(valF, 1000) : null; // 1000 GK$ → GK$
const live = {};
for (const [k, g] of Object.entries(GLW4)) {
  const f = path.join(RAW, 'glw4', g.file);
  if (fs.existsSync(f)) live[k] = await rasterToHex(f, 1); else console.warn('missing', f);
}

const sumArr = (a, pred = () => true) => { let s = 0; for (let i = 0; i < N; i++) if (pred(i)) s += a[i]; return s; };
const isMain = (i) => H[i].land > 0 && ![710000, 810000, 820000].includes(H[i].prov); // 大陆 31 省
const provList = [...new Set(H.filter((h) => h.land > 0).map((h) => h.prov))].sort();

// --- 2025 官方数字 ---
const grainTab = parseProvTable(path.join(RAW, 'nbs/grain2025.html'), '全国总计'); // [area kha, output 万吨, yield kg/ha]
const cottonTab = parseProvTable(path.join(RAW, 'nbs/cotton2025.html'), '全国总计'); // [area kha, yield kg/ha, output 万吨]
const summerTab = fs.existsSync(path.join(RAW, 'nbs/summer2025.html')) ? (() => { try { return parseProvTable(path.join(RAW, 'nbs/summer2025.html'), '全国总计'); } catch (e) { console.warn(e.message); return null; } })() : null;
const ct = communiqueText();
const NAT = {
  grain: grab(ct, /全年粮食产量(\d+)万吨/), rice: grab(ct, /稻谷产量(\d+)万吨/), wheat: grab(ct, /小麦产量(\d+)万吨/),
  maize: grab(ct, /玉米产量(\d+)万吨/), soy: grab(ct, /大豆产量(\d+)万吨/), cotton: grab(ct, /棉花产量(\d+)万吨/),
  oil: grab(ct, /油料产量(\d+)万吨/), sugar: grab(ct, /糖料产量(\d+)万吨/), tea: grab(ct, /茶叶产量(\d+)万吨/),
  meat: grab(ct, /猪牛羊禽肉产量(\d+)万吨/), pork: grab(ct, /猪肉产量(\d+)万吨/), beef: grab(ct, /牛肉产量(\d+)万吨/),
  mutton: grab(ct, /羊肉产量(\d+)万吨/), poultry: grab(ct, /[；;，]禽肉产量(\d+)万吨/), eggs: grab(ct, /禽蛋产量(\d+)万吨/),
  milk: grab(ct, /牛奶产量(\d+)万吨/), pigStock: grab(ct, /年末生猪存栏(\d+)万头/), pigSlaughter: grab(ct, /生猪出栏(\d+)万头/),
  aquatic: grab(ct, /水产品总产量(\d+)万吨/), aquaculture: grab(ct, /养殖产量(\d+)万吨/), capture: grab(ct, /捕捞产量(\d+)万吨/),
};
console.log('2025 national (万吨):', JSON.stringify(NAT));

// --- 粮食 IPF：作物 × 省 ---
// 粮食口径：谷物 + 大豆 + 薯类（按 5:1 折粮）；SPAM 的豆类(pls)只有产值，不计入（全国豆类除大豆外约 300 万吨，误差 <0.5%）
const GRAIN = { rice: ['rcw', 1], wheat: ['whe', 1], maize: ['mze', 1], soy: ['soy', 1], millet: ['mlt', 1], sorghum: ['srg', 1], barley: ['brl', 1], otherCereal: ['oce', 1], tuber: ['rt1', 0.2], cassava: ['rt2', 0.2] };
const g2010 = {}; // 粮食当量（吨）
for (const [k, [code, f]] of Object.entries(GRAIN)) g2010[k] = Float64Array.from(gaez[code].prd, (v) => v * f);
const natTarget = { rice: NAT.rice * 1e4, wheat: NAT.wheat * 1e4, maize: NAT.maize * 1e4, soy: NAT.soy * 1e4 };
const restKeys = Object.keys(GRAIN).filter((k) => !(k in natTarget));
const restTarget = NAT.grain * 1e4 - Object.values(natTarget).reduce((a, b) => a + b, 0);
const provTarget = {};
for (const p of provList) if (grainTab[p]) provTarget[p] = grainTab[p][1] * 1e4;
// 省×品种 固定格：
//  (a) 冬小麦主产省：小麦 ≈ 2025 夏粮产量（这些省夏粮几乎全是冬小麦）；
//  (b) 能从境内访问到的省级统计公报里明确给出的分品种产量（目前只有黑龙江：水稻/玉米/大豆）。
const cellTarget = {}; // `${prov}|${crop}` -> 吨
// 新疆夏粮=冬小麦（北疆春小麦计入秋粮），用作新疆小麦的下限近似
// 这些省夏粮绝大部分是冬小麦 → 小麦固定为夏粮。夏粮还含大麦、蚕豆、豌豆、夏收马铃薯，所以小麦是偏高的近似：
// 华北各省很小，苏皖略高，湖北偏高最明显。试过让湖北小麦自由（只以夏粮为上限），IPF 结果反而只有夏粮的约 36%，
// 偏差更大（SPAM2010 湖北麦稻比与现状不符），故仍固定，并在 sources/agriculture.md 缺口中注明。
const WINTER_WHEAT = [110000, 120000, 130000, 140000, 320000, 340000, 370000, 410000, 420000, 610000, 650000];
const WHEAT_CAP_PROV = []; // 机制保留：列入此表的省只以夏粮为小麦上限
if (summerTab) for (const p of WINTER_WHEAT) if (summerTab[p] && summerTab[p][0] != null) cellTarget[p + '|wheat'] = summerTab[p][0] * 1e4;
const wheatCap = {};
if (summerTab) for (const p of WHEAT_CAP_PROV) if (summerTab[p] && summerTab[p][0] != null) wheatCap[p] = summerTab[p][0] * 1e4;
const bulletinFacts = {};
{ // 西藏公报：青稞产量（西藏粮食约八成是青稞；SPAM 的 barley 类即大麦/青稞）
  const f = path.join(RAW, 'bulletins/540000.html');
  if (fs.existsSync(f)) {
    const s = decode(fs.readFileSync(f)).replace(/<[^>]+>/g, '').replace(/\s+/g, '');
    const m = s.match(/青稞产量([\d.]+)万吨/), c = s.match(/其中，牛([\d.]+)万头/);
    if (m) { bulletinFacts[540000] = { barley: +m[1] }; cellTarget['540000|barley'] = +m[1] * 1e4; } else console.warn('西藏公报：未匹配到青稞产量');
    if (c) bulletinFacts[540000].cattleStock = +c[1];
  }
}
{
  const f = path.join(RAW, 'bulletins/230000.html');
  if (fs.existsSync(f)) {
    const s = decode(fs.readFileSync(f)).replace(/<[^>]+>/g, '').replace(/\s+/g, '');
    const m = s.match(/水稻、玉米、大豆分别为([\d.]+)万吨、([\d.]+)万吨、([\d.]+)万吨/);
    if (m) {
      bulletinFacts[230000] = { ...(bulletinFacts[230000] || {}), rice: +m[1], maize: +m[2], soy: +m[3] };
      cellTarget['230000|rice'] = +m[1] * 1e4; cellTarget['230000|maize'] = +m[2] * 1e4; cellTarget['230000|soy'] = +m[3] * 1e4;
    } else console.warn('黑龙江公报：未匹配到分品种产量');
  }
}
// 西藏：SPAM2010 几乎把西藏的麦类都记成小麦，大麦（青稞）格值只剩边境上越境溢入的尼泊尔大麦，
// 直接把 90.5 万吨青稞按 SPAM 大麦分配会全部落到聂拉木/樟木口岸一带。改用西藏境内「小麦+大麦+其他谷物」的格局作为青稞的初始空间分布。
if (cellTarget['540000|barley']) for (let i = 0; i < N; i++) if (H[i].prov === 540000 && H[i].land > 0) g2010.barley[i] = g2010.wheat[i] + g2010.barley[i] + g2010.otherCereal[i];
const isFixed = (p, k) => (p + '|' + k) in cellTarget;
const grain = {};
for (const k of Object.keys(GRAIN)) grain[k] = Float64Array.from(g2010[k]);
const provSum = (k) => { const ps = {}; for (let i = 0; i < N; i++) if (isMain(i)) ps[H[i].prov] = (ps[H[i].prov] || 0) + grain[k][i]; return ps; };
for (let it = 0; it < 60; it++) {
  // (0) 固定格
  for (const key of Object.keys(cellTarget)) {
    const [p, k] = key.split('|'); const ps = provSum(k)[p] || 0;
    if (ps > 0) for (let i = 0; i < N; i++) if (isMain(i) && H[i].prov == p) grain[k][i] *= cellTarget[key] / ps;
  }
  // (1) 行：全国分品种（只调整非固定格）
  const rowScale = (keys, target) => {
    let fixed = 0, free = 0;
    for (const k of keys) { const ps = provSum(k); for (const [p, v] of Object.entries(ps)) (isFixed(p, k) ? (fixed += v) : (free += v)); }
    const f = free > 0 ? Math.max(0, target - fixed) / free : 1;
    for (const k of keys) for (let i = 0; i < N; i++) if (isMain(i) && !isFixed(H[i].prov, k)) grain[k][i] *= f;
  };
  for (const k of Object.keys(natTarget)) rowScale([k], natTarget[k]);
  rowScale(restKeys, restTarget);
  // (1b) 小麦上限：江苏/安徽/湖北小麦 ≤ 2025 夏粮
  { const ps = provSum('wheat'); for (const [p, cap] of Object.entries(wheatCap)) if (ps[p] > cap) for (let i = 0; i < N; i++) if (isMain(i) && H[i].prov == p) grain.wheat[i] *= cap / ps[p]; }
  // (2) 列：分省粮食总量（只调整该省非固定品种）
  const fixedP = {}, freeP = {};
  for (let i = 0; i < N; i++) if (isMain(i)) { const p = H[i].prov; for (const k in grain) { if (isFixed(p, k)) fixedP[p] = (fixedP[p] || 0) + grain[k][i]; else freeP[p] = (freeP[p] || 0) + grain[k][i]; } }
  for (let i = 0; i < N; i++) {
    const p = H[i].prov; if (!isMain(i) || !provTarget[p] || !(freeP[p] > 0)) continue;
    const f = Math.max(0, provTarget[p] - (fixedP[p] || 0)) / freeP[p];
    for (const k in grain) if (!isFixed(p, k)) grain[k][i] *= f;
  }
}
const grainTotal = new Float64Array(N);
for (const k in grain) for (let i = 0; i < N; i++) grainTotal[i] += grain[k][i];
// 薯类回到鲜重（显示用）
const tuberFresh = Float64Array.from(grain.tuber, (v) => v / 0.2);

// --- 棉花：逐省校准到 2025（皮棉） ---
const cotton = Float64Array.from(gaez.cot.prd);
{
  const ps = {};
  for (let i = 0; i < N; i++) if (isMain(i)) ps[H[i].prov] = (ps[H[i].prov] || 0) + cotton[i];
  const listed = Object.entries(cottonTab).filter(([p, r]) => p !== 'national' && r[2] != null);
  const listedSum = listed.reduce((a, [, r]) => a + r[2] * 1e4, 0);
  const unlistedGaez = Object.keys(ps).filter((p) => !(cottonTab[p] && cottonTab[p][2] != null)).reduce((a, p) => a + ps[p], 0);
  for (let i = 0; i < N; i++) {
    if (!isMain(i)) continue;
    const p = H[i].prov, r = cottonTab[p];
    if (r && r[2] != null) cotton[i] *= ps[p] > 0 ? (r[2] * 1e4) / ps[p] : 0;
    else cotton[i] = 0; // 公告：未列出 = 不足 0.1 万吨或无棉花生产
  }
  console.log('cotton listed sum', listedSum, 'unlisted SPAM', unlistedGaez.toFixed(0));
}
// --- 全国等比：糖料、油料、茶叶 ---
function natScale(arrs, targetT) { const s = arrs.reduce((a, x) => a + sumArr(x, isMain), 0); const f = targetT / s; return arrs.map((x) => Float64Array.from(x, (v, i) => (isMain(i) ? v * f : v))); }
// SPAM/GAEZ 2010 在中国几乎没有甜菜（全国仅千吨级，新疆/内蒙古/黑龙江甜菜区为空），因此不输出甜菜列；
// 2025 全国糖料总量（含甜菜）全部按甘蔗格局分配 → 甘蔗区被高估（高估部分 = 甜菜占糖料的份额，本管线无分品种数据）。
const sugarBeetRawT = sumArr(gaez.sub.prd, isMain);
const [sugarcane] = natScale([gaez.suc.prd], NAT.sugar * 1e4);
const [rapeseed, groundnut, sunflower] = natScale([gaez.rsd.prd, gaez.grd.prd, gaez.sfl.prd], NAT.oil * 1e4);
const [tea] = natScale([gaez.cc2.har], NAT.tea * 1e4); // 用茶等饮料作物收获面积分配全国茶叶产量
const oilTotal = Float64Array.from(rapeseed, (v, i) => v + groundnut[i] + sunflower[i]);

// --- 牲畜 ---
// 牲畜单位（LU）换算系数：参照 FAO (2011)《Guidelines for the preparation of livestock sector reviews》附录的东亚/东南亚系数
// https://www.fao.org/4/i2294e/i2294e00.pdf 。该 PDF 未能在本机下载核对（FAO 站点返回的是知识库首页 HTML），
// 因此这些系数属于方法参数（设计选择），只用于食物指数与牧区资源排序，不作为统计数字输出。
const LU = { cattle: 0.65, buffaloes: 0.7, horses: 0.5, sheep: 0.1, goats: 0.1, pigs: 0.25, chickens: 0.01, ducks: 0.01 };
const lu = new Float64Array(N);
for (const [k, f] of Object.entries(LU)) if (live[k]) for (let i = 0; i < N; i++) lu[i] += live[k][i] * f;

// --- 收获面积合计 & 主导作物 ---
const harTotal = new Float64Array(N);
const topCrop = new Array(N).fill(null);
const topBest = new Float64Array(N);
for (const code of Object.keys(GAEZ_CROPS)) {
  const a = gaez[code].har; if (!a) continue;
  for (let i = 0; i < N; i++) { harTotal[i] += a[i]; if (a[i] > topBest[i] && !['fdd', 'nes'].includes(code)) { topBest[i] = a[i]; topCrop[i] = code; } }
}

// --- 食物指数 ---
// 种植业：SPAM 2010 主要作物总产值（GK$）；畜牧：GLW4 牲畜单位。各自除以全国陆地格均值后按 0.65/0.35 加权。
const landIdx = [...Array(N).keys()].filter((i) => H[i].land > 0);
const meanOf = (a) => landIdx.reduce((s, i) => s + a[i], 0) / landIdx.length;
const cv = cropVal || harTotal;
const mCV = meanOf(cv), mLU = meanOf(lu);
const foodIndex = new Array(N).fill(null);
const foodYield = new Array(N).fill(null);
for (const i of landIdx) {
  const x = 0.65 * (cv[i] / mCV) + 0.35 * (lu[i] / mLU);
  foodIndex[i] = x;
  foodYield[i] = x < 0.05 ? 0 : x < 0.4 ? 1 : x < 1.2 ? 2 : x < 2.5 ? 3 : x < 4 ? 4 : 5;
}

// --- 资源建议 ---
// 每种资源：按格值降序累计，前 SHARE 的全国产量所在格为"核心产区"；一格多候选时取 (格值/门槛值) 最大者。
const RES = {
  rice: { label: '稻米', arr: grain.rice, share: 0.25, kind: 'bonus' },
  wheat: { label: '小麦', arr: grain.wheat, share: 0.25, kind: 'bonus' },
  maize: { label: '玉米', arr: grain.maize, share: 0.25, kind: 'bonus' },
  soy: { label: '大豆', arr: grain.soy, share: 0.2, kind: 'bonus' },
  potato: { label: '马铃薯', arr: tuberFresh, share: 0.15, kind: 'bonus' },
  cotton: { label: '棉花', arr: cotton, share: 0.6, kind: 'luxury' },
  tea: { label: '茶叶', arr: tea, share: 0.3, kind: 'luxury', provCap: 0.2 },
  sugar: { label: '甘蔗', arr: sugarcane, share: 0.3, kind: 'luxury' },
  rapeseed: { label: '油菜', arr: rapeseed, share: 0.2, kind: 'bonus' },
  peanut: { label: '花生', arr: groundnut, share: 0.2, kind: 'bonus' },
  tobacco: { label: '烟草', arr: gaez.tob.prd, share: 0.2, kind: 'luxury' },
  fruit: { label: '水果', arr: gaez.frt.prd, share: 0.12, kind: 'luxury' },
  banana: { label: '香蕉', arr: gaez.ban.prd, share: 0.3, kind: 'luxury' },
  cattle: { label: '牛', arr: Float64Array.from(live.cattle, (v, i) => v + (live.buffaloes ? live.buffaloes[i] : 0)), share: 0.1, kind: 'bonus', luFactor: 0.65 },
  sheep: { label: '羊', arr: Float64Array.from(live.sheep, (v, i) => v + (live.goats ? live.goats[i] : 0)), share: 0.1, kind: 'bonus', luFactor: 0.1 },
  pigs: { label: '猪', arr: live.pigs, share: 0.12, kind: 'bonus' },
  poultry: { label: '家禽', arr: Float64Array.from(live.chickens, (v, i) => v + (live.ducks ? live.ducks[i] : 0)), share: 0.12, kind: 'bonus' },
  horses: { label: '马', arr: live.horses, share: 0.1, kind: 'strategic' },
};
const resource = new Array(N).fill(null);
const resScore = new Float64Array(N);
const resCount = {};
for (const [id, r] of Object.entries(RES)) {
  if (!r.arr) continue;
  // 牧业资源按「头数 × 该畜种占本格牲畜单位比重」排序，突出专业牧区（如内蒙古、青藏高原），而不是农区散养
  const key = r.luFactor ? Float64Array.from(r.arr, (v, i) => (lu[i] > 0 ? v * Math.min(1, (v * r.luFactor) / lu[i]) : 0)) : r.arr;
  const idx = landIdx.filter((i) => isMain(i) || H[i].prov === 710000).sort((a, b) => key[b] - key[a]);
  const tot = idx.reduce((s, i) => s + r.arr[i], 0);
  let cum = 0, cut = 0;
  let core = [];
  for (const i of idx) { if (cum >= r.share * tot) break; cum += r.arr[i]; core.push(i); cut = key[i]; }
  // provCap：单省最多占核心格数的该比例（茶叶：SPAM2010 饮料作物的省际分布失真，川渝过多、闽皖鄂过少，限制单省份额以免资源全落在川渝）
  if (r.provCap) {
    const maxP = Math.ceil(r.provCap * core.length), nP = {};
    cum = 0; core = [];
    for (const i of idx) {
      if (cum >= r.share * tot) break;
      const p = H[i].prov; if ((nP[p] || 0) >= maxP) continue;
      nP[p] = (nP[p] || 0) + 1; cum += r.arr[i]; core.push(i); cut = key[i];
    }
  }
  for (const i of core) { const sc = key[i] / cut; if (sc > resScore[i]) { resScore[i] = sc; resource[i] = id; } }
}
// 渔业：沿海格且未分配其它资源 → 候选海鱼（具体产量缺分省数据）
// 名茶产地（人工名单；每条附来源 URL，并校验名称确实出现在缓存的维基百科「中国十大名茶」条目中）
// SPAM2010 的「饮料作物」在中国的省际分布明显失真（福建、安徽、湖北偏低），用名茶产地补足茶叶资源。
const WIKI_TEA = 'https://zh.wikipedia.org/wiki/%E4%B8%AD%E5%9B%BD%E5%8D%81%E5%A4%A7%E5%90%8D%E8%8C%B6';
const FAMOUS_TEA = [
  { tea: '西湖龙井', page: '西湖龙井', county: '西湖区', city: '杭州市', url: 'https://zh.wikipedia.org/wiki/%E8%A5%BF%E6%B9%96%E9%BE%99%E4%BA%95' },
  { tea: '碧螺春', page: '碧螺春', county: '吴中区', city: '苏州市', url: 'https://zh.wikipedia.org/wiki/%E7%A2%A7%E8%9E%BA%E6%98%A5' },
  { tea: '信阳毛尖', page: '信阳毛尖', county: '浉河区', city: '信阳市', url: 'https://zh.wikipedia.org/wiki/%E4%BF%A1%E9%98%B3%E6%AF%9B%E5%B0%96' },
  { tea: '都匀毛尖', page: '都匀毛尖', county: '都匀市', city: '黔南布依族苗族自治州', url: 'https://zh.wikipedia.org/wiki/%E9%83%BD%E5%8C%80%E6%AF%9B%E5%B0%96' },
  { tea: '黄山毛峰', page: '黄山毛峰', county: '黄山区', city: '黄山市', url: 'https://zh.wikipedia.org/wiki/%E9%BB%84%E5%B1%B1%E6%AF%9B%E5%B3%B0' },
  { tea: '六安瓜片', page: '六安瓜片', county: '裕安区', city: '六安市', url: 'https://zh.wikipedia.org/wiki/%E5%85%AD%E5%AE%89%E7%93%9C%E7%89%87' },
  { tea: '君山银针', page: '君山银针', county: '君山区', city: '岳阳市', url: 'https://zh.wikipedia.org/wiki/%E5%90%9B%E5%B1%B1%E9%93%B6%E9%92%88' },
  { tea: '安溪铁观音', page: '铁观音', county: '安溪县', city: '泉州市', url: 'https://zh.wikipedia.org/wiki/%E9%93%81%E8%A7%82%E9%9F%B3' },
  { tea: '武夷岩茶', page: '武夷岩茶', county: '武夷山市', city: '南平市', url: 'https://zh.wikipedia.org/wiki/%E6%AD%A6%E5%A4%B7%E5%B2%A9%E8%8C%B6' },
  { tea: '祁门红茶', page: '祁门红茶', county: '祁门县', city: '黄山市', url: 'https://zh.wikipedia.org/wiki/%E7%A5%81%E9%97%A8%E7%BA%A2%E8%8C%B6' },
  { tea: '太平猴魁', page: '太平猴魁', county: '黄山区', city: '黄山市', url: 'https://zh.wikipedia.org/wiki/%E5%A4%AA%E5%B9%B3%E7%8C%B4%E9%AD%81' },
  { tea: '安化黑茶', page: '黑茶', county: '安化县', city: '益阳市', url: 'https://zh.wikipedia.org/wiki/%E9%BB%91%E8%8C%B6' },
  { tea: '蒙顶山茶', page: '蒙山茶', county: '名山区', city: '雅安市', url: 'https://zh.wikipedia.org/wiki/%E8%92%99%E5%B1%B1%E8%8C%B6' },
  { tea: '庐山云雾', page: '庐山云雾', county: '庐山市', city: '九江市', url: 'https://zh.wikipedia.org/wiki/%E5%BA%90%E5%B1%B1%E4%BA%91%E9%9B%BE' },
  { tea: '普洱茶', page: '普洱茶', county: '思茅区', city: '普洱市', url: 'https://zh.wikipedia.org/wiki/%E6%99%AE%E6%B4%B1%E8%8C%B6' },
];
const teaPoints = [];
{
  const wt = JSON.parse(fs.readFileSync(path.join(RAW, 'tea/wiki_top10tea.json'), 'utf8')).parse.wikitext;
  const byName = Object.values(counties.byAdcode);
  for (const t of FAMOUS_TEA) {
    if (!wt.includes(t.tea)) { console.warn('名茶不在维基条目中，跳过', t.tea); continue; }
    const c = byName.find((x) => x.name === t.county && x.cityName === t.city);
    if (!c) { console.warn('名茶产地未匹配县', t.tea, t.county); continue; }
    // 产地核对：名茶条目自身的 wikitext 里是否出现县名（去掉区/县/市后缀）或地级市名
    const pf = path.join(RAW, 'tea', `wiki_${t.page}.json`);
    let pt = '';
    try { pt = JSON.parse(fs.readFileSync(pf, 'utf8')).parse?.wikitext || ''; } catch { /* 未缓存 */ }
    const stem = (n) => n.replace(/(自治县|自治州|布依族苗族|区|县|市)+$/g, '').replace(/布依族苗族$/, '');
    const verified = !pt ? 'page-not-cached' : pt.includes(stem(t.county)) ? 'county-named' : pt.includes(stem(t.city)) ? 'city-named-only' : 'not-stated';
    if (verified !== 'county-named') console.warn('名茶产地核对', t.tea, t.county, verified);
    let h = hexOfLonLat(c.lon, c.lat);
    if (h < 0 || !(H[h].land > 0)) h = c.hexes.slice().sort((a, b) => b.w - a.w)[0]?.hex ?? -1;
    if (h < 0) continue;
    resource[h] = 'tea';
    teaPoints.push({ kind: 'famous_tea', name: t.tea, lon: c.lon, lat: c.lat, hex: h, props: { county: c.name, adcode: c.adcode, city: c.cityName, source: t.url, list: WIKI_TEA, countyCheck: verified } });
  }
}
// 海洋渔业候选：有中国陆地、且自身含海 ≥ 5% 或邻接海洋格（oceanFrac ≥ 0.5）的格。
// 海洋比例取地形图层 terrain.hex.oceanFrac（Natural Earth 10m 陆地以外的子采样比例）。
// 不用 grid.coast：它在陆地边境（邻国陆地 land===0）也会标 1。
let fishCandidate;
{
  const tf = path.join(ROOT, 'data/layers/terrain.json');
  if (!fs.existsSync(tf)) throw new Error('需要先生成 terrain 图层（fishCandidate 依赖 terrain.hex.oceanFrac）');
  const of = JSON.parse(fs.readFileSync(tf, 'utf8')).hex.oceanFrac.values;
  fishCandidate = H.map((h, i) => (h.land > 0 ? ((of[i] || 0) >= 0.05 || neighbors(i).some((j) => (of[j] || 0) >= 0.5) ? 1 : 0) : null));
}
for (const r of resource) if (r) resCount[r] = (resCount[r] || 0) + 1;
console.log('resource counts', JSON.stringify(resCount));

// ---------- 县/地级/省汇总 ----------
// 县值 = Σ_hex 格值 × (县在该格的面积 / 该格陆地面积)
const hexLandKm2 = H.map((h) => (h.land || 0) * HEX_AREA_KM2);
function toCounty(arr, digits = 3) {
  const out = {};
  for (const [ad, c] of Object.entries(counties.byAdcode)) {
    if (!c.hexes.length) continue;
    let s = 0;
    for (const { hex, w } of c.hexes) if (hexLandKm2[hex] > 0) s += arr[hex] * Math.min(1, (w * c.areaKm2) / hexLandKm2[hex]);
    out[ad] = +s.toPrecision(digits);
  }
  return out;
}
function countyToCity(cv) {
  const out = {};
  for (const [ad, v] of Object.entries(cv)) { const c = counties.byAdcode[ad]; if (!c) continue; out[c.city] = (out[c.city] || 0) + v; }
  for (const k in out) out[k] = +out[k].toPrecision(4);
  return out;
}
function toProv(arr) {
  const out = {};
  for (const i of landIdx) out[H[i].prov] = (out[H[i].prov] || 0) + arr[i];
  for (const k in out) out[k] = +out[k].toPrecision(4);
  return out;
}

// ---------- 输出 ----------
const SRC = {
  gaez: { name: 'FAO GAEZ v4 主题6 实际产量与产出 2010（基于 IFPRI SPAM 2010，5′ 栅格）', publisher: 'FAO / IIASA', url: 'https://gaez.fao.org/pages/data-access-download', catalog: 'https://gaez-services.fao.org/server/rest/services/res06/ImageServer', license: 'CC BY-NC-SA 3.0 IGO', retrieved: RETRIEVED },
  glw4: { name: 'Gridded Livestock of the World 4 (GLW4) 2015, 5′ 分区密度法', publisher: 'FAO (Harvard Dataverse)', url: 'https://dataverse.harvard.edu/dataverse/glw', license: 'CC0 1.0', retrieved: RETRIEVED },
  grain: { name: '国家统计局关于2025年粮食产量数据的公告（分省）', publisher: '国家统计局', url: NBS_PAGES.grain2025, license: '政府公开数据', retrieved: RETRIEVED },
  cotton: { name: '国家统计局关于2025年棉花产量的公告（分省）', publisher: '国家统计局', url: NBS_PAGES.cotton2025, license: '政府公开数据', retrieved: RETRIEVED },
  summer: { name: '国家统计局关于2025年夏粮产量数据的公告（分省）', publisher: '国家统计局', url: NBS_PAGES.summer2025, license: '政府公开数据', retrieved: RETRIEVED },
  comm: { name: '中华人民共和国2025年国民经济和社会发展统计公报', publisher: '国家统计局', url: NBS_PAGES.communique2025, license: '政府公开数据', retrieved: RETRIEVED },
  wikiTea: { name: '维基百科「中国十大名茶」条目（名茶产地人工名单）', publisher: 'Wikipedia', url: 'https://zh.wikipedia.org/wiki/%E4%B8%AD%E5%9B%BD%E5%8D%81%E5%A4%A7%E5%90%8D%E8%8C%B6', license: 'CC BY-SA 4.0', retrieved: RETRIEVED },
  hlj: { name: '2025年黑龙江省国民经济和社会发展统计公报', publisher: '黑龙江省统计局', url: 'https://tjj.hlj.gov.cn/tjj/c106779/202603/c00_31925539.shtml', license: '政府公开数据', retrieved: RETRIEVED },
};
const land = (arr) => arr.map((v, i) => (H[i].land > 0 ? v : null));
const hexCol = (label, unit, desc, arr, digits = 3) => ({ label, unit, desc, values: roundArr(land(Array.from(arr)), digits) });

const hex = {
  grain: hexCol('粮食产量', '吨', '谷物+大豆+薯类(5:1折粮)。SPAM2010 空间格局，经 IPF 对齐国家统计局 2025 分省粮食总产与全国稻谷/小麦/玉米/大豆产量（台湾为 SPAM2010 原值）', grainTotal),
  rice: hexCol('稻谷', '吨', '稻谷（原粮）；GAEZ/SPAM2010 格局 × 2025 校准', grain.rice),
  wheat: hexCol('小麦', '吨', 'GAEZ/SPAM2010 格局 × 2025 校准', grain.wheat),
  maize: hexCol('玉米', '吨', 'GAEZ/SPAM2010 格局 × 2025 校准', grain.maize),
  soy: hexCol('大豆', '吨', 'GAEZ/SPAM2010 格局 × 2025 校准', grain.soy),
  tuber: hexCol('马铃薯/甘薯（鲜重）', '吨', 'GAEZ/SPAM2010 格局 × 2025 校准（粮食口径按 5:1 折算后校准，再还原鲜重）', tuberFresh),
  cotton: hexCol('棉花（皮棉）', '吨', 'GAEZ/SPAM2010 格局，逐省校准到国家统计局 2025 分省棉花产量', cotton),
  tea: hexCol('茶叶', '吨', 'GAEZ/SPAM2010「饮料作物」收获面积分配 2025 全国茶叶产量（无分省校准；云南含少量咖啡面积）', tea),
  sugarcane: hexCol('糖料（按甘蔗格局）', '吨', 'GAEZ/SPAM2010 甘蔗格局 × 2025 全国糖料总量（含甜菜）等比缩放；SPAM 在中国几乎无甜菜，甜菜产区（新疆、内蒙古、黑龙江）缺失，甘蔗区相应偏高', sugarcane),
  oilcrops: hexCol('油料（油菜籽+花生+向日葵）', '吨', 'GAEZ/SPAM2010 × 2025 全国油料总量等比缩放', oilTotal),
  rapeseed: hexCol('油菜籽', '吨', '同上', rapeseed),
  peanut: hexCol('花生', '吨', '同上', groundnut),
  tobacco: hexCol('烟叶', '吨', 'GAEZ/SPAM2010 原值（未校准）', gaez.tob.prd),
  fruitValue: hexCol('水果坚果产值', '国际元(2004–06)', 'GAEZ/SPAM2010 产值（SPAM 对水果只给产值）', gaez.frt.prd),
  vegValue: hexCol('蔬菜产值', '国际元(2004–06)', 'GAEZ/SPAM2010 产值', gaez.veg.prd),
  banana: hexCol('香蕉', '吨', 'GAEZ/SPAM2010 原值', gaez.ban.prd),
  harvestedHa: hexCol('农作物收获面积合计', '公顷', 'GAEZ/SPAM2010 24 类作物收获面积之和（复种计多次）', harTotal),
  cropValue: hexCol('种植业总产值', '国际元(2004–06)', 'GAEZ/SPAM2010 主要作物总产值', cv),
  cattle: hexCol('牛（含水牛）', '头', 'GLW4 2015 分区密度法', Float64Array.from(live.cattle, (v, i) => v + (live.buffaloes ? live.buffaloes[i] : 0))),
  sheep: hexCol('绵羊', '只', 'GLW4 2015', live.sheep),
  goats: hexCol('山羊', '只', 'GLW4 2015', live.goats),
  pigs: hexCol('猪', '头', 'GLW4 2015（存栏）', live.pigs),
  chickens: hexCol('鸡', '只', 'GLW4 2015', live.chickens),
  ducks: hexCol('鸭', '只', 'GLW4 2015', live.ducks),
  horses: hexCol('马', '匹', 'GLW4 2015', live.horses),
  livestockUnits: hexCol('牲畜单位', 'LU', 'GLW4 2015 头数 × 牲畜单位系数（牛0.65 水牛0.7 马0.5 羊0.1 猪0.25 禽0.01；参照 FAO 2011 i2294e 东亚系数，未下载核对，属方法参数）', lu),
  foodIndex: { label: '食物指数', unit: '相对全国格均值', desc: '0.65×种植业产值/全国格均值 + 0.35×牲畜单位/全国格均值；1 = 全国平均', values: roundArr(foodIndex, 3) },
  foodYield: { label: '建议食物产出', unit: '食物点', desc: '由食物指数分档：<0.05→0, <0.4→1, <1.2→2, <2.5→3, <4→4, ≥4→5', values: foodYield },
  topCrop: { label: '收获面积最大的作物', unit: 'code', desc: 'GAEZ 作物代码，见 civ.cropCodes', values: topCrop.map((c, i) => (H[i].land > 0 ? c : null)) },
  resource: { label: '建议农业资源', unit: 'id', desc: '按各资源全国产量累计前 N% 的核心格选出，一格一个；渔业不在此列（见 fishCandidate）', values: resource },
  fishCandidate: { label: '海洋渔业候选格', unit: '0/1', desc: '临海陆地格：自身含海 ≥5% 或邻接海洋比例 ≥0.5 的格（海洋比例来自 terrain.hex.oceanFrac，Natural Earth 10m）；缺少分省/格网渔业产量数据，仅作资源候选，由合并阶段落到相邻海洋格', values: fishCandidate },
};

const countyCols = {};
const cityCols = {};
for (const [k, unit, label] of [['grain', '吨', '粮食产量（模型）'], ['rice', '吨', '稻谷（模型）'], ['wheat', '吨', '小麦（模型）'], ['maize', '吨', '玉米（模型）'], ['soy', '吨', '大豆（模型）'], ['cotton', '吨', '棉花（模型）'], ['tea', '吨', '茶叶（模型）'], ['oilcrops', '吨', '油料（模型）'], ['sugarcane', '吨', '甘蔗（模型）'], ['cattle', '头', '牛 GLW4 2015'], ['sheep', '只', '绵羊 GLW4 2015'], ['goats', '只', '山羊 GLW4 2015'], ['pigs', '头', '猪 GLW4 2015'], ['chickens', '只', '鸡 GLW4 2015'], ['harvestedHa', '公顷', '农作物收获面积 SPAM2010']]) {
  const arr = hex[k].values.map((v) => v || 0);
  const cv2 = toCounty(arr);
  countyCols[k] = { label, unit, values: cv2 };
  cityCols[k] = { label, unit, values: countyToCity(cv2) };
}
{ // 县食物指数（面积加权平均）
  const fi = foodIndex.map((v) => v || 0);
  const vals = {};
  for (const [ad, c] of Object.entries(counties.byAdcode)) { let s = 0, w = 0; for (const { hex: h, w: ww } of c.hexes) if (H[h].land > 0) { s += fi[h] * ww; w += ww; } if (w > 0) vals[ad] = +(s / w).toPrecision(3); }
  countyCols.foodIndex = { label: '食物指数（面积加权）', unit: '相对全国格均值', values: vals };
}

const province = {};
const pv = (label, unit, values) => ({ label, unit, values });
const pick = (tab, col) => Object.fromEntries(Object.entries(tab).filter(([k, r]) => k !== 'national' && r[col] != null).map(([k, r]) => [k, r[col]]));
province.grainOutput2025 = pv('粮食总产量 2025（统计局）', '万吨', pick(grainTab, 1));
province.grainArea2025 = pv('粮食播种面积 2025（统计局）', '千公顷', pick(grainTab, 0));
province.grainYield2025 = pv('粮食单产 2025（统计局）', '公斤/公顷', pick(grainTab, 2));
province.cottonOutput2025 = pv('棉花产量 2025（统计局）', '万吨', pick(cottonTab, 2));
province.cottonArea2025 = pv('棉花播种面积 2025（统计局）', '千公顷', pick(cottonTab, 0));
if (summerTab) province.summerGrain2025 = pv('夏粮产量 2025（统计局）', '万吨', pick(summerTab, 0));
for (const k of ['rice', 'maize', 'soy', 'barley', 'cattleStock']) {
  const v = Object.fromEntries(Object.entries(bulletinFacts).filter(([, f]) => f[k] != null).map(([p, f]) => [p, f[k]]));
  if (Object.keys(v).length) province[k + 'Bulletin2025'] = pv({ rice: '水稻产量', maize: '玉米产量', soy: '大豆产量', barley: '青稞产量', cattleStock: '年末牛存栏' }[k] + ' 2025（省统计公报）', k === 'cattleStock' ? '万头' : '万吨', v);
}
for (const k of ['rice', 'wheat', 'maize', 'soy', 'tea', 'oilcrops', 'sugarcane', 'cattle', 'sheep', 'goats', 'pigs', 'chickens', 'ducks', 'horses']) {
  province[k + 'Model'] = pv(hex[k].label + '（格网汇总）', hex[k].unit, toProv(hex[k].values.map((v) => v || 0)));
}
{ const tot = Object.values(province.cottonOutput2025.values).reduce((a, b) => a + b, 0); province.cottonShare2025 = pv('占全国棉花产量比重 2025', '%', Object.fromEntries(Object.entries(province.cottonOutput2025.values).map(([k, v]) => [k, +(100 * v / cottonTab.national[2]).toFixed(1)]))); }

const layer = {
  id: 'agriculture',
  title: '农业（食物与农牧资源）',
  year: '2025（官方总量）/ 2010（作物空间格局）/ 2015（牲畜）',
  sources: Object.values(SRC),
  hex,
  county: countyCols,
  city: cityCols,
  province,
  points: teaPoints,
  national2025: { label: '2025 全国主要农产品产量（统计公报）', unit: '万吨（存栏/出栏为万头）', values: NAT },
  civ: {
    food: '食物 = foodYield（0–5）。城市工作格的食物可直接用它；粮仓城（食物指数前 5% 的格）可加 +1。',
    resources: Object.fromEntries(Object.entries(RES).map(([k, r]) => [k, { label: r.label, kind: r.kind, rule: `全国前 ${Math.round(r.share * 100)}% 产量所在格`, count: resCount[k] || 0 }]).concat([['fish', { label: '鱼（海岸）', kind: 'bonus', rule: '不在 hex.resource 中；见 hex.fishCandidate（临海陆地格，依据 terrain.hex.oceanFrac）', count: fishCandidate.filter((x) => x === 1).length }]])),
    yields: { rice: '+1 食物', wheat: '+1 食物', maize: '+1 食物', soy: '+1 食物', potato: '+1 食物', cattle: '+1 食物 +1 生产', sheep: '+1 食物 +1 生产', pigs: '+1 食物', poultry: '+1 食物', horses: '战略：骑兵单位', cotton: '奢侈：+1 宜居 +1 金币', tea: '奢侈：+1 宜居 +1 文化', sugar: '奢侈：+1 宜居', tobacco: '奢侈：+1 宜居 +1 金币', fruit: '奢侈：+1 宜居 +1 食物', banana: '奢侈：+1 宜居 +1 食物', rapeseed: '+1 食物', peanut: '+1 食物', fish: '+1 食物（需配合地形图层落到海洋格）' },
    cropCodes: GAEZ_CROPS,
    notes: '丝绸（桑蚕）无公开格网数据，未生成；建议由人工名单（如嘉兴、湖州、南充、宜州）补充并附来源。',
  },
};
const file = writeLayer('agriculture', layer);
console.log('wrote', file, (fs.statSync(file).size / 1e6).toFixed(2) + 'MB');

// ---------- 自检 ----------
const rank = (vals) => Object.entries(vals).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => (counties.cities[k]?.name || k) + ':' + v).join(' ');
console.log('grain model top prov', rank(toProv(grainTotal)));
console.log('cotton 2025 share', rank(province.cottonShare2025.values));
console.log('China mainland SPAM2010 raw (t): rice', sumArr(gaez.rcw.prd, isMain).toFixed(0), 'wheat', sumArr(gaez.whe.prd, isMain).toFixed(0), 'maize', sumArr(gaez.mze.prd, isMain).toFixed(0), 'cotton', sumArr(gaez.cot.prd, isMain).toFixed(0));
for (const k of Object.keys(live)) console.log('GLW4', k, (sumArr(live[k], isMain) / 1e4).toFixed(0), '万');
for (const k of ['tea', 'cattle', 'sheep', 'pigs']) console.log(k, 'top prov', rank(province[k + 'Model'].values));
