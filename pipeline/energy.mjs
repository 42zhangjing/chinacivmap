// 能源领域图层：发电厂装机（分燃料）、分省发电量（Ember 2025）摊到电厂、煤/油/气/铀战略资源。
// 先运行 node pipeline/energy-fetch.mjs 下载缓存，再运行本脚本：node pipeline/energy.mjs
import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import shapefile from 'shapefile';

import { ROOT, loadGrid, loadCounties, hexOfLonLat, landHexOfLonLat, writeLayer, roundArr } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/energy');
const TODAY = '2026-11-26';
const g = loadGrid();
const C = loadCounties();
const N = g.count;
const log = (...a) => console.log(...a);
const exists = (f) => fs.existsSync(path.join(RAW, f));
const readJSON = (f) => JSON.parse(fs.readFileSync(path.join(RAW, f), 'utf8'));
const readCSV = (f) => Papa.parse(fs.readFileSync(path.join(RAW, f), 'utf8').split('\n').filter((l) => !l.startsWith('#')).join('\n'), { header: true, skipEmptyLines: true }).data;

// ---------- 省份对照 ----------
const PROV_CODE = { BJ: 110000, TJ: 120000, HE: 130000, SX: 140000, NM: 150000, LN: 210000, JL: 220000, HL: 230000, SH: 310000, JS: 320000, ZJ: 330000, AH: 340000, FJ: 350000, JX: 360000, SD: 370000, HA: 410000, HB: 420000, HN: 430000, GD: 440000, GX: 450000, HI: 460000, CQ: 500000, SC: 510000, GZ: 520000, YN: 530000, XZ: 540000, SN: 610000, GS: 620000, QH: 630000, NX: 640000, XJ: 650000 };
const PROV_NAME = {};
for (const u of Object.values(C.byAdcode)) PROV_NAME[u.prov] = u.provName;
const provByShort = {};
for (const [ad, n] of Object.entries(PROV_NAME)) provByShort[n.replace(/(省|市|自治区|壮族|回族|维吾尔|特别行政区)/g, '')] = +ad;
const provOfName = (n) => provByShort[n] ?? provByShort[n.replace(/(省|市|自治区)$/, '')];

// ---------- 县界（点落县） ----------
const countyFeat = new Map();
for (const f of fs.readdirSync(path.join(ROOT, 'raw/boundaries'))) {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'raw/boundaries', f), 'utf8'));
  for (const ft of j.features) {
    const ad = ft.properties.adcode;
    if (C.byAdcode[ad] && !countyFeat.has(ad) && ft.geometry) countyFeat.set(ad, { ft, bb: planarBounds(ft.geometry) });
  }
}
// 平面射线法（奇偶规则，与环的绕向无关；DataV 边界的绕向与 d3 球面约定相反，不能直接用 geoContains）
function polys(geom) { return geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : []; }
function planarBounds(geom) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of polys(geom)) for (const [x, y] of poly[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [[x0, y0], [x1, y1]];
}
function pip(geom, x, y) {
  let inside = false;
  for (const poly of polys(geom)) for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}
const countyList = [...countyFeat.entries()];
function countyOf(lon, lat, hex) {
  // 先试 hex 内主要县，再全表 bbox 预筛
  const tryAd = (ad) => { const e = countyFeat.get(+ad); return e && pip(e.ft.geometry, lon, lat); };
  if (hex >= 0 && g.hexes[hex].county && tryAd(g.hexes[hex].county)) return +g.hexes[hex].county;
  for (const [ad, { ft, bb }] of countyList) {
    const [[x0, y0], [x1, y1]] = bb;
    if (lon < x0 || lon > x1 || lat < y0 || lat > y1) continue;
    if (pip(ft.geometry, lon, lat)) return ad;
  }
  return null;
}
// 中国近海范围（渤海/黄海、东海、南海北部；粗略框，避开朝鲜半岛和越南沿岸）
const SEA_BOXES = [[117.5, 32, 124, 41], [117, 23.5, 125, 32], [108, 17, 119.5, 23.5]];
// 点 → {hex, county, prov, offshore}；境外点返回 null。海上点（海上风电、海上油气）落到最近的中国陆地 hex。
function place(lon, lat, allowOffshore = false) {
  const h0 = hexOfLonLat(lon, lat);
  const ad = countyOf(lon, lat, h0);
  if (ad) {
    const hex = h0 >= 0 && g.hexes[h0].land ? h0 : landHexOfLonLat(lon, lat, 3);
    return hex >= 0 ? { hex, county: ad, prov: C.byAdcode[ad].prov } : null;
  }
  if (!allowOffshore || !SEA_BOXES.some(([a, b, c, d]) => lon >= a && lon <= c && lat >= b && lat <= d)) return null;
  const hex = landHexOfLonLat(lon, lat, 4);
  if (hex < 0 || !g.hexes[hex].county) return null;
  const cty = +g.hexes[hex].county;
  return { hex, county: cty, prov: C.byAdcode[cty]?.prov ?? g.hexes[hex].prov, offshore: true };
}

// ---------- OSM（pipeline/energy-osm.mjs 从 Geofabrik PBF 抽出） ----------
const OSM = [];
let windTurbineCoords = [];
let osmMeta = null;
if (exists('osm_energy.ndjson')) {
  for (const line of fs.readFileSync(path.join(RAW, 'osm_energy.ndjson'), 'utf8').split('\n')) {
    if (!line) continue;
    const e = JSON.parse(line);
    if (e.t === 'meta') { osmMeta = e; continue; }
    if (e.t === 'wind_turbines') { windTurbineCoords = e.coords; continue; }
    e.type = { n: 'node', w: 'way', r: 'relation' }[e.t]; e._lon = e.lon; e._lat = e.lat; e.tags ??= {};
    OSM.push(e);
  }
} else console.warn('缺少 raw/energy/osm_energy.ndjson —— 先运行 node pipeline/energy-osm.mjs');
const osmIsPlant = (t) => t.power === 'plant';
const osmDead = (t) => t.disused === 'yes' || t.abandoned === 'yes' || t.construction || t.proposed;
const osmIsWell = (t) => /^(petroleum_well|pumpjack)$/.test(t.man_made || '');

// ---------- 1. 发电厂 ----------
const FUELS = ['coal', 'gas', 'oil', 'hydro', 'nuclear', 'wind', 'solar', 'other'];
const FUEL_ZH = { coal: '煤电', gas: '气电', oil: '油电', hydro: '水电', nuclear: '核电', wind: '风电', solar: '光伏/光热', other: '其他（生物质/垃圾/地热/潮汐等）' };
const plants = [];
const stats = { gppd: 0, wdAdded: 0, wdMatched: 0, osmAdded: 0, osmMatched: 0, osmNoCap: 0, wdNoCap: 0 };

// 1a. WRI GPPD
const gppdFuel = { Coal: 'coal', Gas: 'gas', Oil: 'oil', Hydro: 'hydro', Nuclear: 'nuclear', Wind: 'wind', Solar: 'solar', Geothermal: 'other', Biomass: 'other', Waste: 'other', Storage: 'other', Other: 'other' };
for (const r of readCSV('gppd.csv')) {
  if (r.country !== 'CHN') continue;
  const cap = +r.capacity_mw, lon = +r.longitude, lat = +r.latitude;
  if (!(cap > 0) || !isFinite(lon) || !isFinite(lat)) continue;
  plants.push({ name: r.name, lon, lat, fuel: gppdFuel[r.primary_fuel] || 'other', capMW: cap, src: ['GPPD'], year: r.commissioning_year ? Math.round(+r.commissioning_year) : null, id: r.gppd_idnr });
  stats.gppd++;
}

// 空间索引（0.1° 网格）
const idx = new Map();
const key = (lon, lat) => Math.floor(lon * 10) + ',' + Math.floor(lat * 10);
const addIdx = (p) => { const k = key(p.lon, p.lat); if (!idx.has(k)) idx.set(k, []); idx.get(k).push(p); };
plants.forEach(addIdx);
const distKm = (a, b) => { const dx = (a.lon - b.lon) * 111.32 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), dy = (a.lat - b.lat) * 110.57; return Math.hypot(dx, dy); };
function findMatch(p, km) {
  const cx = Math.floor(p.lon * 10), cy = Math.floor(p.lat * 10);
  let best = null, bd = km;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const q of idx.get((cx + dx) + ',' + (cy + dy)) || []) {
    if (q.fuel !== p.fuel) continue;
    if (namesConflict(p, q)) continue;
    const d = distKm(p, q);
    if (d < bd) { bd = d; best = q; }
  }
  return best;
}
// 距离匹配的否决条件：
//  · 两座都 ≥1 GW、都有中文名而中文名互不包含 → 不合并（如「常州发电」与「常州第二发电」）。
//    英文名不参与否决：GPPD 与 OSM 的拼音写法常不同（Bayanhua / Baiyinhua）。
//  · 装机相差 8 倍以上，且任何文字下名字都对不上 → 不合并（避免大站吞掉旁边的小站）。
const isCJK = (x) => /[一-鿿]/.test(x);
function namesConflict(p, q) {
  const big = p.capMW >= 1000 && q.capMW >= 1000;
  const ratio = Math.max(p.capMW, q.capMW) / Math.max(1e-6, Math.min(p.capMW, q.capMW));
  if (!big && ratio < 8) return false;
  const a = [p.name, p.nameZh].filter(Boolean), b = [q.name, q.nameZh].filter(Boolean);
  let cjkComparable = false;
  for (const x of a) for (const y of b) {
    if (isCJK(x) !== isCJK(y)) continue;
    const nx = normName(x), ny = normName(y);
    if (nx.length < 2 || ny.length < 2) continue;
    if (nx.includes(ny) || ny.includes(nx)) return false;
    if (isCJK(x)) cjkComparable = true;
  }
  return big ? cjkComparable : true;
}
const normName = (s) => (s || '').toLowerCase().replace(/hydro(electric|power)?|power|station|plant|dam|project|nuclear|thermal|coal[- ]fired|wind ?farm|generating|\(.*?\)|[\s\-_.,']/g, '').replace(/(水电站|水利枢纽工程|水利枢纽|核电站|电厂|发电厂|电站|大坝|长江)/g, '');
function findByName(p, km) {
  const nn = [normName(p.name), normName(p.nameZh)].filter((x) => x && x.length >= 3);
  if (!nn.length) return null;
  const R = Math.ceil(km / 10);
  const cx = Math.floor(p.lon * 10), cy = Math.floor(p.lat * 10);
  for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) for (const q of idx.get((cx + dx) + ',' + (cy + dy)) || []) {
    if (q.fuel !== p.fuel || distKm(p, q) > km) continue;
    const qn = [normName(q.name), normName(q.nameZh)];
    if (nn.some((a) => qn.includes(a))) return q;
  }
  return null;
}
function mergeIn(p, tag) {
  const R0 = p.fuel === 'solar' || p.fuel === 'wind' ? 3 : 5;
  let m = p.capMW >= 1000 ? (findByName(p, 30) || findMatch(p, R0)) : (findMatch(p, R0) || findByName(p, 30));
  // 大型电站名称独特：同名同燃料 200 km 内视为同一座（GPPD 个别大坝坐标偏差上百公里，如白鹤滩），坐标改用 Wikidata
  if (!m && p.capMW >= 1000) {
    m = findByName(p, 200);
    if (m && tag === 'Wikidata' && distKm(m, p) > 5) {
      const b = idx.get(key(m.lon, m.lat)); b.splice(b.indexOf(m), 1);
      m.coordFrom = 'Wikidata'; m.lonPrev = m.lon; m.latPrev = m.lat; m.lon = p.lon; m.lat = p.lat; addIdx(m);
    }
  }
  if (m) {
    if (p.capMW > m.capMW * 1.02) { m.capPrev = m.capMW; m.capMW = p.capMW; m.capFrom = tag; }
    if (!m.src.includes(tag)) m.src.push(tag);
    if (p.nameZh && !m.nameZh) m.nameZh = p.nameZh;
    if (p.year && !m.year) m.year = p.year;
    return true;
  }
  plants.push(p); addIdx(p); return false;
}
function fuelFromText(t) {
  t = (t || '').toLowerCase();
  if (/nuclear|核/.test(t)) return 'nuclear';
  if (/hydro|water|水电|水力|水库|抽水|pumped|dam|大坝|电站.*水/.test(t)) return 'hydro';
  if (/wind|风/.test(t)) return 'wind';
  if (/solar|photovolt|光伏|太阳能|光热/.test(t)) return 'solar';
  if (/coal|lignite|煤|火电|热电/.test(t)) return 'coal';
  if (/gas|lng|燃气|天然气/.test(t)) return 'gas';
  if (/oil|diesel|燃油|柴油/.test(t)) return 'oil';
  if (/biomass|biogas|waste|geotherm|tidal|生物质|垃圾|地热|潮汐/.test(t)) return 'other';
  return null;
}

// 1b. Wikidata 发电站（含装机）
const wdFile = exists('wd_powerstations_v3.json') ? 'wd_powerstations_v3.json' : null;
const WD_BAD_STATUS = /兴建中|计划|取消|退役|拆除|pre-construction|proposed|planned|under construction|cancel|decommission|demolish/i;
let wdSkipped = 0;
if (wdFile) {
  const items = new Map();
  for (const b of readJSON(wdFile).results.bindings) {
    const id = b.item.value.split('/').pop();
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.coord.value);
    if (!m) continue;
    const it = items.get(id) || { id, nameZh: b.itemLabel?.value, nameEn: b.enLabel?.value, lon: +m[1], lat: +m[2], types: new Set(), cap: 0 };
    if (b.typeLabel) it.types.add(b.typeLabel.value);
    if (b.statusLabel && WD_BAD_STATUS.test(b.statusLabel.value)) it.bad = true;
    if (b.end) it.bad = true;
    const yr = b.service?.value || b.start?.value;
    if (yr && +yr.slice(0, 4) > 2025) it.bad = true;
    if (yr) it.year = Math.min(it.year || 9999, +yr.slice(0, 4));
    if (b.cap) it.cap = Math.max(it.cap, +b.cap.value / 1e6); // W → MW
    items.set(id, it);
  }
  for (const it of items.values()) {
    if (it.bad || [...it.types].some((t) => /proposed|military|军事|计划/i.test(t))) { wdSkipped++; continue; }
    const fuel = fuelFromText([...it.types].join(' ') + ' ' + it.nameZh + ' ' + (it.nameEn || ''));
    if (!fuel) continue;
    if (!(it.cap >= 1) || it.cap > 30000) { stats.wdNoCap++; continue; }
    const p = { name: it.nameEn || it.nameZh, nameZh: /[一-鿿]/.test(it.nameZh) ? it.nameZh : undefined, lon: it.lon, lat: it.lat, fuel, capMW: it.cap, src: ['Wikidata'], id: it.id, year: it.year };
    if (mergeIn(p, 'Wikidata')) stats.wdMatched++; else stats.wdAdded++;
  }
}

// 1c. OSM power=plant
function parsePower(s) {
  if (!s) return null;
  s = String(s).trim().replace(/,/g, '.');
  const m = /^([\d.]+)\s*(gw|mw|kw|w|mwp|kwp|gwp)?/i.exec(s);
  if (!m) return null;
  const v = +m[1]; const u = (m[2] || 'w').toLowerCase().replace('p', '');
  const mw = u === 'gw' ? v * 1000 : u === 'mw' ? v : u === 'kw' ? v / 1000 : v / 1e6;
  return mw > 0 ? mw : null;
}
const osmPlantNoCap = new Float64Array(N);
const osmNoCapHexFuel = Object.fromEntries(FUELS.map((f) => [f, new Float64Array(N)])); // 用于风/光发电量的后备摊分
const osmNoCapByFuel = Object.fromEntries(FUELS.map((f) => [f, 0]));
{
  for (const e of OSM.filter((e) => osmIsPlant(e.tags))) {
    const t = e.tags || {};
    if (t.construction || t.proposed || t.disused === 'yes' || t.abandoned === 'yes' || t['disused:power']) continue; // 在建/规划/废弃
    const lon = e._lon, lat = e._lat;
    if (lon == null) continue;
    let fuel = null;
    const srcTag = (t['plant:source'] || t['generator:source'] || '').toLowerCase();
    if (/nuclear/.test(srcTag)) fuel = 'nuclear';
    else if (/hydro|water/.test(srcTag) || /pumped|water-storage/.test(t['plant:method'] || '')) fuel = 'hydro';
    else if (/wind/.test(srcTag)) fuel = 'wind';
    else if (/solar/.test(srcTag)) fuel = 'solar';
    else if (/coal|lignite/.test(srcTag)) fuel = 'coal';
    else if (/gas/.test(srcTag)) fuel = 'gas';
    else if (/oil|diesel/.test(srcTag)) fuel = 'oil';
    else if (/bio|waste|geotherm|tidal|wave/.test(srcTag)) fuel = 'other';
    else fuel = fuelFromText((t.name || '') + ' ' + (t['name:zh'] || '') + ' ' + (t['name:en'] || ''));
    if (!fuel) fuel = 'other';
    const cap = parsePower(t['plant:output:electricity']);
    const name = t['name:zh'] || t.name || t['name:en'] || '';
    // 没有名字的超大装机（≥1 GW）无法核实，按无装机处理
    if (!cap || cap > 30000 || (cap >= 1000 && !name)) {
      const pl = place(lon, lat, true);
      if (pl) { osmPlantNoCap[pl.hex]++; osmNoCapHexFuel[fuel][pl.hex]++; osmNoCapByFuel[fuel]++; stats.osmNoCap++; }
      continue;
    }
    const p = { name: t['name:en'] || name, nameZh: /[一-鿿]/.test(name) ? name : undefined, lon, lat, fuel, capMW: cap, src: ['OSM'], id: e.type[0] + e.id };
    if (mergeIn(p, 'OSM')) stats.osmMatched++; else stats.osmAdded++;
  }
}
stats.wdSkipped = wdSkipped;

// 1d. 合并后去重（含 GPPD 内部重复）：
//   · GPPD 同一 wepp_id → 同一电厂；
//   · 同燃料、≤0.3 km、装机相差 ≤15% → 同一电厂（GPPD 多来源重复登记，如前湾三条、惠州 LNG 两条）；
//   · 同燃料、≤1 km、名称有共同地名 token（中文互含或拼音 token 相同），且没有不同的期次标记 → 同一电厂。
//   保留装机较大者（不相加：期次子项如「台山扩建」2000 已含在「国华台山」5000 内）。
const gppdWepp = new Map();
for (const r of readCSV('gppd.csv')) if (r.country === 'CHN' && r.wepp_id) gppdWepp.set(r.gppd_idnr, r.wepp_id);
const LATIN_STOP = new Set('china guangdong guangxi yunnan sichuan fujian zhejiang jiangsu shandong hebei henan hubei hunan anhui jiangxi shanxi shaanxi gansu qinghai ningxia xinjiang guizhou hainan liaoning jilin heilongjiang inner mongolia beijing shanghai tianjin chongqing tibet power station plant coal gas hydro hydroelectric nuclear wind solar thermal cogen cogeneration project phase expansion extension unit units energy electric electricity generation generating company group huadian huaneng datang guodian guohua shenhua cpi spic chn china resources zhongdian lng ccgt chp heat heating fired co ltd the and of farm park pv'.split(' '));
const latinTokens = (s) => (s && !isCJK(s) ? s.toLowerCase().split(/[^a-z]+/).filter((t) => t.length >= 4 && !LATIN_STOP.has(t)) : []);
function sharePlaceName(p, q) {
  const a = [p.name, p.nameZh].filter(Boolean), b = [q.name, q.nameZh].filter(Boolean);
  for (const x of a) for (const y of b) {
    if (isCJK(x) && isCJK(y)) { const nx = normName(x), ny = normName(y); if (nx.length >= 2 && ny.length >= 2 && (nx.includes(ny) || ny.includes(nx))) return true; }
    else if (!isCJK(x) && !isCJK(y)) { const tx = [...new Set(latinTokens(x))].sort().join(' '), ty = [...new Set(latinTokens(y))].sort().join(' '); if (tx && tx === ty) return true; }
  }
  return false;
}
// 两座都有中文名且中文名互不包含 → 视为不同电厂（如「太仓港协鑫」与「国能太仓」）
function cjkNamesConflict(p, q) {
  const x = p.nameZh || (isCJK(p.name) ? p.name : null), y = q.nameZh || (isCJK(q.name) ? q.name : null);
  if (!x || !y) return false;
  const nx = normName(x), ny = normName(y);
  return !(nx.includes(ny) || ny.includes(nx));
}
// 扩建/expansion 不作否决：GPPD 常把扩建子项与全厂分列（台山扩建 2000 已含在国华台山 5000 内），取大值即可。
// 期次/机组/分厂标记不同 → 不同电厂（Tongyu 1A/1B、Toksun / Toksun I、一分厂/二分厂、Qili} H / U）
const SFX_RE = /^(\d+[a-z]?|[a-z]{1,2}\d*|i{1,3}|iv|vi?|phase|stage|one|two|three|four|five|second|third|cpv|\d+(st|nd|rd|th))$/;
const CJK_SFX_RE = /[一二三四五六七八九\d]+\s*(期|号|分厂|厂|级)|第[一二三四五六]/g;
// 两条都有拼音名且去掉通用词后毫无共同 token → 视为不同电厂（同坐标的不同风电场，如 Weichang Dishuihu / Zhuzixia）
function latinNamesConflict(p, q) {
  if (p.nameZh || q.nameZh) return false; // 有中文名的记录（经 Wikidata/OSM 核过）与纯 GPPD 英文名无法比较
  const x = [p.name].filter((n) => n && !isCJK(n)), y = [q.name].filter((n) => n && !isCJK(n));
  if (!x.length || !y.length) return false;
  const tx = latinTokens(x[0]), ty = new Set(latinTokens(y[0]));
  return tx.length > 0 && ty.size > 0 && !tx.some((t) => ty.has(t));
}
function suffixDiffer(p, q) {
  for (const [x, y] of [[p.name, q.name], [p.nameZh, q.nameZh]]) {
    if (!x || !y) continue;
    if (isCJK(x) && isCJK(y)) {
      const mx = (x.match(CJK_SFX_RE) || []).sort().join(','), my = (y.match(CJK_SFX_RE) || []).sort().join(',');
      if (mx !== my) return true;
    } else if (!isCJK(x) && !isCJK(y)) {
      const tx = new Set(x.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)), ty = new Set(y.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
      for (const t of tx) if (!ty.has(t) && SFX_RE.test(t)) return true;
      for (const t of ty) if (!tx.has(t) && SFX_RE.test(t)) return true;
    }
  }
  return false;
}
// 装机比：两条记录的当前值或 GPPD 原值（被 OSM/Wikidata 上调前）任一组合最接近即可
const capRatio = (p, q) => { let best = Infinity; for (const a of [p.capMW, p.capPrev]) for (const b of [q.capMW, q.capPrev]) if (a > 0 && b > 0) best = Math.min(best, Math.max(a, b) / Math.min(a, b)); return best; };
const dedupLog = [];
{
  const alive = new Set(plants);
  const absorb = (keep, drop, why, d) => {
    if (drop.capMW > keep.capMW) [keep, drop] = [drop, keep];
    for (const s of drop.src) if (!keep.src.includes(s)) keep.src.push(s);
    if (!keep.nameZh && drop.nameZh) keep.nameZh = drop.nameZh;
    if (!keep.year && drop.year) keep.year = drop.year;
    (keep.dupOf ??= []).push(drop.id);
    alive.delete(drop);
    dedupLog.push(`${why} ${d.toFixed(2)}km: 保留 ${keep.nameZh || keep.name} ${keep.capMW} ← 去掉 ${drop.nameZh || drop.name} ${drop.capMW}`);
    return keep;
  };
  // wepp_id
  const byWepp = new Map();
  for (const p of plants) { const w = p.src[0] === 'GPPD' && gppdWepp.get(p.id); if (!w) continue; if (!byWepp.has(w)) byWepp.set(w, []); byWepp.get(w).push(p); }
  for (const grp of byWepp.values()) { if (grp.length < 2) continue; let k = grp[0]; for (const q of grp.slice(1)) { const d = distKm(k, q), r = capRatio(k, q); if (q.fuel === k.fuel && d <= 1.5 && r <= 1.2 && (Math.min(k.capMW, q.capMW) >= 300 || !suffixDiffer(k, q))) k = absorb(k, q, 'wepp_id', d); } }
  // 空间近邻
  const live = [...alive].sort((a, b) => b.capMW - a.capMW);
  const grid = new Map();
  for (const p of live) { const k = key(p.lon, p.lat); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); }
  for (const p of live) {
    if (!alive.has(p)) continue;
    const cx = Math.floor(p.lon * 10), cy = Math.floor(p.lat * 10);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const q of grid.get((cx + dx) + ',' + (cy + dy)) || []) {
      if (q === p || !alive.has(q) || !alive.has(p) || q.fuel !== p.fuel) continue;
      const d = distKm(p, q);
      if (d > 1 || suffixDiffer(p, q) || cjkNamesConflict(p, q)) continue;
      if ((p.fuel === 'wind' || p.fuel === 'solar') && Math.max(p.capMW, q.capMW) < 100) continue; // 小风/光场同坐标多为不同项目（CDM 按乡镇定位）
      const ratio = capRatio(p, q);
      if (d <= 0.3 && ratio <= 1.15 && !latinNamesConflict(p, q)) absorb(p, q, '同址同装机', d);
      else if (ratio <= 4 && sharePlaceName(p, q)) absorb(p, q, '同址同名', d);
    }
  }
  plants.splice(0, plants.length, ...plants.filter((p) => alive.has(p)));
}
stats.dedupRemoved = dedupLog.length;
if (process.env.DEBUG_DEDUP) for (const l of dedupLog) console.log('DEDUP', l);

// 1e. Wikidata 标为在建/规划/退役的核电站，OSM 同名核电记录同样剔除（核电状态在 Wikidata 维护较好；其他燃料 Wikidata 状态常过时，不套用）
{
  const bad = [];
  if (wdFile) for (const b of readJSON(wdFile).results.bindings) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.coord.value);
    const isBad = (b.statusLabel && WD_BAD_STATUS.test(b.statusLabel.value)) || b.end || ((b.service?.value || b.start?.value) && +(b.service?.value || b.start?.value).slice(0, 4) > 2025);
    if (m && isBad && b.itemLabel?.value && isCJK(b.itemLabel.value) && /核/.test(b.itemLabel.value)) bad.push({ n: normName(b.itemLabel.value), lon: +m[1], lat: +m[2] });
  }
  const dropped = [];
  const keep = plants.filter((p) => {
    if (!(p.src.length === 1 && p.src[0] === 'OSM') || !p.nameZh || p.fuel !== 'nuclear') return true;
    const n = normName(p.nameZh);
    const hit = bad.find((b) => b.n.length >= 2 && n.includes(b.n) && distKm(p, b) < 30);
    if (hit) { dropped.push(`${p.nameZh} ${p.fuel} ${p.capMW}`); return false; }
    return true;
  });
  plants.splice(0, plants.length, ...keep);
  stats.osmDroppedByWdStatus = dropped;
}
log('plants', plants.length, stats);

// 落 hex / 县 / 省
const capHex = Object.fromEntries(FUELS.map((f) => [f, new Float64Array(N)]));
const capCounty = Object.fromEntries(FUELS.map((f) => [f, {}]));
const provCapFuel = {}; // prov -> fuel -> MW（只计入能落到某省的电厂）
let outside = 0;
for (const p of plants) {
  let pl = place(p.lon, p.lat, true);
  if (!pl && !p.src.includes('OSM')) {
    // GPPD/Wikidata 已标为中国的电站：界河上的水电站（如鸭绿江水丰、老虎哨）坐标常落在界线另一侧，归最近的中国陆地 hex
    const h = landHexOfLonLat(p.lon, p.lat, 2);
    if (h >= 0 && g.hexes[h].county && C.byAdcode[g.hexes[h].county]?.prov !== 710000) pl = { hex: h, county: +g.hexes[h].county, prov: C.byAdcode[g.hexes[h].county].prov, border: true };
  }
  if (!pl) { p.hex = -1; outside++; if (process.env.DEBUG_OUT) console.log('OUT', p.src.join('+'), p.name, p.fuel, p.capMW, p.lon, p.lat); continue; }
  const h = pl.hex, ad = pl.county, prov = pl.prov;
  p.hex = h; p.county = ad; p.prov = prov; p.offshore = pl.offshore || undefined;
  capHex[p.fuel][h] += p.capMW;
  if (ad) capCounty[p.fuel][ad] = (capCounty[p.fuel][ad] || 0) + p.capMW;
  if (prov) { provCapFuel[prov] ??= {}; provCapFuel[prov][p.fuel] = (provCapFuel[prov][p.fuel] || 0) + p.capMW; }
}
log('plants outside grid/China', outside);

// 风机（OSM power=generator + generator:source=wind 节点）
const windTurbines = new Float64Array(N);
let windTurbinesPlaced = 0;
for (const [lon, lat] of windTurbineCoords) { const pl = place(lon, lat, true); if (pl) { windTurbines[pl.hex]++; windTurbinesPlaced++; } }
log('wind turbines placed', windTurbinesPlaced, '/', windTurbineCoords.length);

// ---------- 2. Ember 分省发电量（最新完整年） ----------
const ember = readCSV('ember_chn_yearly.csv');
const emberYears = [...new Set(ember.map((r) => +r.Year))].sort();
const EY = emberYears[emberYears.length - 1];
const emberMap = { Coal: 'coal', Gas: 'gas', 'Other fossil': 'otherFossil', Hydro: 'hydro', Nuclear: 'nuclear', Wind: 'wind', Solar: 'solar', Bioenergy: 'other' };
const provGen = {}; // prov -> fuel -> TWh
const provGenTotal = {}, provGenPrev = {};
for (const r of ember) {
  const prov = PROV_CODE[r['Province code']];
  if (!prov) continue;
  const y = +r.Year, src = r['Electricity source'], v = +r['Generation (TWh)'];
  if (y === EY && emberMap[src]) { provGen[prov] ??= {}; provGen[prov][emberMap[src]] = (provGen[prov][emberMap[src]] || 0) + v; }
  if (src === 'Total generation' && y === EY) provGenTotal[prov] = v;
  if (src === 'Total generation' && y === EY - 5) provGenPrev[prov] = v;
}
log('Ember year', EY, 'provinces', Object.keys(provGen).length);
// 按省内同燃料装机份额把发电量摊到 hex；省内无该燃料电厂坐标时无法定位 → 记为未摊分
const genHex = new Float64Array(N);
const genHexFuel = Object.fromEntries([...FUELS, 'otherFossil'].map((f) => [f, new Float64Array(N)]));
let genTot = 0, genAlloc = 0;
const unalloc = {};
// Ember 键 → 用哪些燃料的装机做权重（主选；不行再用后备）。
// 「其他化石」（高炉/焦炉煤气、余热等工业自备）和生物质没有可靠的电厂坐标，按省内火电装机摊。
const GEN_GROUPS = {
  coal: [['coal']], gas: [['gas'], ['coal', 'oil']], hydro: [['hydro']], nuclear: [['nuclear']], wind: [['wind']], solar: [['solar']],
  other: [['other'], ['coal', 'gas', 'oil']], otherFossil: [['oil', 'coal', 'gas']],
};
// 单厂容量系数上限（年发电量 ≤ 装机×8760×CF）。风/光取偏高的典型值，避免把全省发电量堆到少数已知电厂上。
const CF_MAX = { coal: 0.85, gas: 0.8, oil: 0.6, hydro: 0.75, nuclear: 0.95, wind: 0.3, solar: 0.2, other: 0.7 };
const thermalHex = () => { const a = new Float64Array(N); for (let i = 0; i < N; i++) a[i] = capHex.coal[i] + capHex.gas[i] + capHex.oil[i]; return a; };
// 超上限部分的空间代理（hex 级），分两步：
//  ① 「未登记装机」代理：OSM 风机 ×2.5 MW/台、无装机标签的 OSM 风/光/水/生物质电站 ×20/10/10/10 MW/座（OSM 无装机光伏多为小型屋顶/渔光项目），
//     每格最多发 代理MW×8760×CF上限；
//  ② 仍有剩余（真实装机远多于 OSM 能看到的）：风电按风机数+已知风电装机、光伏/生物质按 √人口×陆地比例（分布式光伏、垃圾/秸秆电厂贴近人口，但不线性集中到特大城市）、
//     火电类按火电装机、水电按水电装机+无装机水电站数，不再设上限。
const popLayerFile = path.join(ROOT, 'data', 'layers', 'population.json');
const POP = fs.existsSync(popLayerFile) ? JSON.parse(fs.readFileSync(popLayerFile, 'utf8')).hex?.pop?.values : null;
const popW = new Float64Array(N);
for (let i = 0; i < N; i++) popW[i] = POP ? Math.sqrt(POP[i] || 0) * (g.hexes[i].land || 0) : (g.hexes[i].land || 0); // √人口：分布式光伏多在县域农村屋顶，不按特大城市人口线性集中
const fill = (fn) => { const a = new Float64Array(N); for (let i = 0; i < N; i++) a[i] = fn(i); return a; };
const PROXY_MW = {
  wind: fill((i) => windTurbines[i] * 2.5 + osmNoCapHexFuel.wind[i] * 20),
  solar: fill((i) => osmNoCapHexFuel.solar[i] * 10),
  hydro: fill((i) => osmNoCapHexFuel.hydro[i] * 10),
  other: fill((i) => osmNoCapHexFuel.other[i] * 10),
};
const PROXY_CF = { wind: CF_MAX.wind, solar: CF_MAX.solar, hydro: CF_MAX.hydro, other: CF_MAX.other };
const thermal = thermalHex();
const SPREAD = {
  wind: fill((i) => windTurbines[i] + capHex.wind[i] / 2.5 + osmNoCapHexFuel.wind[i] * 10),
  solar: popW, other: popW,
  hydro: fill((i) => capHex.hydro[i] + osmNoCapHexFuel.hydro[i] * 20),
  coal: thermal, gas: thermal, otherFossil: thermal,
  nuclear: capHex.nuclear,
};
// 返回实际摊出去的 GWh
function spreadRemainder(prov, k, rem) {
  const hs = hexByProvAll[prov] || [];
  let left = rem;
  const P = PROXY_MW[k];
  if (P) {
    const cand = hs.filter((h) => P[h] > 0);
    for (let iter = 0; iter < 20 && left > 1e-6; iter++) {
      const open = cand.filter((h) => genHexFuel[k][h] < (capHex[k]?.[h] || 0) * 8.76 * CF_MAX[k] + P[h] * 8.76 * PROXY_CF[k] - 1e-9);
      const tw = open.reduce((a, h) => a + P[h], 0);
      if (!(tw > 0)) break;
      let used = 0;
      for (const h of open) {
        const room = (capHex[k]?.[h] || 0) * 8.76 * CF_MAX[k] + P[h] * 8.76 * PROXY_CF[k] - genHexFuel[k][h];
        const v = Math.min(room, left * P[h] / tw);
        genHex[h] += v; genHexFuel[k][h] += v; used += v;
      }
      left -= used;
    }
    if (rem - left > 1e-6) overflowProxy[PROV_NAME[prov] + '·' + k] = +((rem - left) / 1000).toFixed(1);
  }
  if (left > 1e-6) {
    const W = SPREAD[k];
    const cand = W ? hs.filter((h) => W[h] > 0) : [];
    const tw = cand.reduce((a, h) => a + W[h], 0);
    if (tw > 0) {
      for (const h of cand) { const v = left * W[h] / tw; genHex[h] += v; if (genHexFuel[k]) genHexFuel[k][h] += v; }
      overflowNoProxy[PROV_NAME[prov] + '·' + k] = +(left / 1000).toFixed(1);
      left = 0;
    }
  }
  return rem - left;
}
const overflowProxy = {}, overflowNoProxy = {};
const plantsByProv = {};
const fallbackAlloc = {};
const hexByProvAll = {};
for (let i = 0; i < N; i++) { const pv = g.hexes[i].prov; if (pv && g.hexes[i].land) (hexByProvAll[pv] ??= []).push(i); }
for (const p of plants) if (p.hex >= 0 && p.prov) (plantsByProv[p.prov] ??= []).push(p);
const genByFuelProv = {}; // prov -> fuel(Ember 键) -> TWh（全国汇总用）
for (const [prov, fu] of Object.entries(provGen)) for (const [k, G] of Object.entries(fu)) {
  genTot += G;
  const ps = plantsByProv[prov] || [];
  let grp = null, K = 0;
  for (const cand of GEN_GROUPS[k] || []) { K = ps.filter((p) => cand.includes(p.fuel)).reduce((a, p) => a + p.capMW, 0); if (K > 0) { grp = cand; break; } }
  if (!grp) {
    // 省内没有该燃料的已知电厂：整份按代理/人口摊到 hex（不落到具体电厂）
    const done = spreadRemainder(prov, k, G * 1000);
    if (done > 0) { genAlloc += done / 1000; fallbackAlloc[PROV_NAME[prov] + '·' + k] = +(done / 1000).toFixed(1); if (G - done / 1000 < 0.05) continue; }
    if (G > 0.5) unalloc[PROV_NAME[prov] + '·' + k] = +G.toFixed(1);
    continue;
  }
  genAlloc += G;
  // 先按装机份额摊给电厂，但每座电厂的年发电量不超过 装机×8760×CF上限（多燃料累加共用一个上限）；
  // 超出部分（已知装机不足以发出该省发电量 → 装机被低估）按代理变量摊到 hex，不记到具体电厂。
  const sel = ps.filter((p) => grp.includes(p.fuel));
  let rem = G * 1000;
  for (let iter = 0; iter < 20 && rem > 1e-6; iter++) {
    const open = sel.filter((p) => (p.genEstGWh || 0) < p.capMW * 8.76 * CF_MAX[p.fuel] - 1e-9);
    const Ko = open.reduce((a, p) => a + p.capMW, 0);
    if (!(Ko > 0)) break;
    let used = 0;
    for (const p of open) {
      const room = p.capMW * 8.76 * CF_MAX[p.fuel] - (p.genEstGWh || 0);
      const v = Math.min(room, rem * p.capMW / Ko);
      p.genEstGWh = (p.genEstGWh || 0) + v; used += v;
      genHex[p.hex] += v;
      if (genHexFuel[k]) genHexFuel[k][p.hex] += v;
    }
    rem -= used;
  }
  if (rem > 1e-6) spreadRemainder(prov, k, rem);
}
stats.genOverflowToProxyTWh = overflowProxy; stats.genOverflowNoProxyTWh = overflowNoProxy;
log('gen overflow → proxy hexes (TWh)', overflowProxy, 'no proxy', overflowNoProxy);
log('generation allocated share', (genAlloc / genTot).toFixed(3), 'Ember total TWh', genTot.toFixed(0), 'hex total TWh', (genHex.reduce((a, b) => a + b, 0) / 1000).toFixed(0), 'unallocated >0.5TWh:', unalloc);

// ---------- 3. NBS 分省能源产量（2024） ----------
const nbs = {};
for (const r of readCSV('nbs/ndsj2025_C09-19_C09-14.csv')) {
  if (r.prov === '全国') continue;
  const ad = provOfName(r.prov);
  if (!ad) { console.warn('NBS province not matched', r.prov); continue; }
  nbs[ad] = Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'prov').map(([k, v]) => [k, v === '' ? null : +v]));
}

// ---------- 4. 煤矿 / 含煤区 ----------
const coalPts = []; // {name, lon, lat, w, src}
const usgsMines = await shapefile.read(path.join(RAW, 'usgs_coal/mines/mines.shp'), path.join(RAW, 'usgs_coal/mines/mines.dbf'));
for (const f of usgsMines.features) {
  const [lon, lat] = f.geometry.coordinates;
  const big = /> ?10/.test(f.properties.SIZE);
  coalPts.push({ name: null, lon, lat, w: big ? 10 : 5, src: 'USGS', size: f.properties.SIZE });
}
const coalBearing = await shapefile.read(path.join(RAW, 'usgs_coal/coal_bearing/coal_bearing.shp'), path.join(RAW, 'usgs_coal/coal_bearing/coal_bearing.dbf'));
const coalBearingHex = new Float64Array(N);
const sedBasins = await shapefile.read(path.join(RAW, 'usgs_coal/sed_basins/sed_basins.shp'), path.join(RAW, 'usgs_coal/sed_basins/sed_basins.dbf'));
const sedBasinHex = new Float64Array(N);
const sedBasinName = new Array(N).fill(null);
for (let i = 0; i < N; i++) {
  const h = g.hexes[i];
  if (!h.land) continue;
  for (const f of sedBasins.features) if (f.properties.NAME && pip(f.geometry, h.lon, h.lat)) { sedBasinHex[i] = 1; sedBasinName[i] = f.properties.NAME; break; }
}
const coalRegionName = new Array(N).fill(null);
for (let i = 0; i < N; i++) {
  const h = g.hexes[i];
  if (!h.land) continue;
  for (const f of coalBearing.features) if (pip(f.geometry, h.lon, h.lat)) { coalBearingHex[i] = 1; coalRegionName[i] = f.properties.NAME; break; }
}
let coalNonMine = 0;
{
  const seen = new Set();
  for (const e of OSM.filter((e) => !osmIsPlant(e.tags) && !osmIsWell(e.tags) && !osmDead(e.tags))) {
    const t = e.tags || {};
    const lon = e._lon, lat = e._lat;
    if (lon == null) continue;
    const name = t['name:zh'] || t.name || '';
    // 排除煤矿相关的非生产设施（医院、学校、住宅、站点、公司办公等）
    if (/医院|学校|小学|中学|宿舍|小区|社区|家属|公园|宾馆|酒店|派出所|车站|站$|路$|街$|村$|公交|超市|银行|办事处|俱乐部|广场|幼儿园|加油|烯烃|化工|焦化|洗煤|选煤|电厂|停产|关闭|废弃|闭坑|旧址|遗址/.test(name)) continue;
    if (t.highway || t.amenity || t.building === 'residential' || t.railway || t.public_transport || t.shop) continue;
    // resource=coal 也标在电厂/港口的输煤皮带（goods_conveyor，约 300 条，如深圳妈湾）、煤场、工厂上，这些不是煤矿
    if (/goods_conveyor|works|storage_tank|silo|bunker_silo|pier/.test(t.man_made || '') || t.landuse === 'landfill') { coalNonMine++; continue; }
    const isCoal = t.resource === 'coal' || /煤矿|煤业|露天矿|煤田/.test(name);
    if (!isCoal) continue;
    const k = name ? name + '@' + lon.toFixed(1) + lat.toFixed(1) : e.type + e.id;
    if (seen.has(k)) continue; seen.add(k);
    coalPts.push({ name: name || null, lon, lat, w: 1, src: 'OSM', id: e.type[0] + e.id });
  }
}
if (exists('wd_mines_all.json')) {
  // Wikidata 矿山：名称/类型/产品含 煤、Meikuang（煤矿拼音，多为 GeoNames 导入）、coal 的视为煤矿
  const items = new Map();
  for (const b of readJSON('wd_mines_all.json').results.bindings) {
    const id = b.item.value.split('/').pop();
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.coord.value);
    if (!m) continue;
    const it = items.get(id) || { id, name: b.itemLabel?.value, nameEn: b.enLabel?.value, lon: +m[1], lat: +m[2], txt: '' };
    it.txt += ' ' + (b.typeLabel?.value || '') + ' ' + (b.productLabel?.value || '') + ' ' + (b.statusLabel?.value || '');
    items.set(id, it);
  }
  for (const it of items.values()) {
    if (!/煤|meikuang|coal|lignite/i.test(it.name + ' ' + (it.nameEn || '') + it.txt)) continue;
    if (/关闭|废弃|closed|abandon/i.test(it.txt)) continue;
    coalPts.push({ name: it.name, nameEn: it.nameEn, lon: it.lon, lat: it.lat, w: 1, src: 'Wikidata', id: it.id });
  }
}
// USGS OFR 2010-1254（2007 年亚太矿业设施）：煤矿为分省汇总点（坐标只到整度），只作为大权重点；油气田单列
const usgs2007 = { coal: [], oil: [], gas: [] };
if (exists('usgs/USGS_ofr2010_1254_table.xlsx')) {
  const XLSX = (await import('xlsx')).default;
  const wb = XLSX.readFile(path.join(RAW, 'usgs/USGS_ofr2010_1254_table.xlsx'));
  for (const r of XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })) {
    if (r[2] !== 'China') continue;
    const com = String(r[3] || ''), lat = +r[9], lon = +r[10];
    const rec = { name: r[5], loc: r[4], lon, lat, cap: +r[17], units: r[18], status: r[16], precision: r[11] };
    if (/^Coal/.test(com)) usgs2007.coal.push(rec);
    else if (/Petroleum/.test(com)) usgs2007.oil.push(rec);
    else if (/Gas/.test(com)) usgs2007.gas.push(rec);
  }
  // 煤矿条目是「Mine in Shanxi」这类分省汇总、坐标取整度，不作为矿点（分省产量另有统计局数据）
}
const coalMineCount = new Float64Array(N);
for (const p of coalPts) { const pl = place(p.lon, p.lat, false); p.hex = pl ? pl.hex : -1; p.county = pl?.county; if (pl) coalMineCount[pl.hex]++; }

// ---------- 5. 油气 ----------
const oilPts = [], gasPts = [];
const oilWellCount = new Float64Array(N);
for (const e of OSM.filter((e) => osmIsWell(e.tags))) {
  const lon = e._lon, lat = e._lat;
  const pl = place(lon, lat, true);
  if (pl) oilWellCount[pl.hex]++;
}
{
  const seen = new Set();
  for (const e of OSM.filter((e) => !osmIsPlant(e.tags) && !osmIsWell(e.tags))) {
    const t = e.tags || {};
    const lon = e._lon, lat = e._lat;
    if (lon == null) continue;
    const name = t['name:zh'] || t.name || '';
    if (/医院|学校|小学|中学|宿舍|小区|社区|家属|公园|宾馆|酒店|派出所|车站|站$|路$|街$|大街|大道|公交|超市|银行|俱乐部|广场|幼儿园|加油站|中心$|基地$|生活|机场|村$|镇$|乡$/.test(name)) continue;
    // 以「XX气田/XX油田」命名的居民点（如青海涩北气田）就在油气田上，保留；其他地名、道路、站点、办公楼剔除
    const fieldPlace = t.place && name.length >= 4 && /(气田|油田)$/.test(name);
    if (!fieldPlace && (t.highway || t.amenity || t.railway || t.public_transport || t.shop || t.place || t.tourism || t.office || /^(commercial|office|residential|apartments|house|school|hospital)$/.test(t.building || ''))) continue;
    if (/公司$|分公司|大厦|研究院|研究所|事业部|指挥部|管理局|管理处|办公|科技|物资|储气库|净化厂|培训|医|宾馆|招待所|kV|线$|公寓|建筑|安装|工程|通信|队$|电厂|变电/.test(name)) continue;
    // 单口井（名称以「井」结尾）计入油井数，不算油气田点
    if (/井$/.test(name)) { const pl = place(lon, lat, true); if (pl) oilWellCount[pl.hex]++; continue; }
    if (/炼油|炼化|石化|油库|储运|储备|化工|销售|管道|输油|输气|加气|LNG|refiner|depot|storage/i.test(name + " " + (t.industrial || ""))) continue; // 下游设施不算油气田
    const isGas = (/气田|采气/.test(name) || /gas/.test(t.resource || '')) && !/油田/.test(name);
    const isOil = /油田|采油|油矿|油气田/.test(name) || /oil|petroleum/.test(t.resource || '') || t.industrial === 'wellsite';
    if (!isGas && !isOil) continue;
    const k = (name || e.type + e.id) + '@' + lon.toFixed(1) + lat.toFixed(1);
    if (seen.has(k)) continue; seen.add(k);
    const pt = { name: name || null, lon, lat, src: 'OSM', id: e.type[0] + e.id };
    if (isGas) gasPts.push(pt); else oilPts.push(pt);
  }
}
const droppedCoarse = [];
if (exists('wd_oilgasfields.json')) {
  for (const b of readJSON('wd_oilgasfields.json').results.bindings) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.coord.value);
    if (!m) continue;
    const ty = (b.typeLabel?.value || '') + ' ' + (b.itemLabel?.value || '') + ' ' + (b.enLabel?.value || '');
    // 坐标是整度（如苏里格气田 106°E 36°N，实际在鄂尔多斯 ~108.5°E 38.8°N）的条目精度不足，剔除
    if (Number.isInteger(+m[1]) && Number.isInteger(+m[2])) { droppedCoarse.push(b.itemLabel?.value); continue; }
    const pt = { name: b.itemLabel?.value, nameEn: b.enLabel?.value, lon: +m[1], lat: +m[2], src: 'Wikidata', id: b.item.value.split('/').pop() };
    if (/gas|气/.test(ty) && !/oil field|油田/.test(ty)) gasPts.push(pt); else oilPts.push(pt);
  }
}
// USGS 2007：剔除整度坐标的概略点（Field in Sichuan 105°E 30°N）；「Oil fields at Nanhai」指南海油田，坐标却落在佛山南海区，也剔除
const usgsOk = (r) => !(Number.isInteger(r.lon) && Number.isInteger(r.lat)) && !/Nanhai/i.test(r.name);
for (const r of [...usgs2007.oil, ...usgs2007.gas]) if (!usgsOk(r)) droppedCoarse.push(r.name);
for (const r of usgs2007.oil.filter(usgsOk)) oilPts.push({ name: r.name, lon: r.lon, lat: r.lat, src: 'USGS2007', capacity: `${r.cap} ${r.units}（2007）` });
for (const r of usgs2007.gas.filter(usgsOk)) gasPts.push({ name: r.name, lon: r.lon, lat: r.lat, src: 'USGS2007', capacity: `${r.cap} ${r.units}（2007）` });
const oilFieldCount = new Float64Array(N), gasFieldCount = new Float64Array(N);
for (const p of oilPts) { const pl = place(p.lon, p.lat, true); p.hex = pl ? pl.hex : -1; p.county = pl?.county; p.offshore = pl?.offshore; if (pl) oilFieldCount[pl.hex]++; }
for (const p of gasPts) { const pl = place(p.lon, p.lat, true); p.hex = pl ? pl.hex : -1; p.county = pl?.county; p.offshore = pl?.offshore; if (pl) gasFieldCount[pl.hex]++; }

// ---------- 6. 铀 ----------
const uraniumPts = [];
for (const e of OSM.filter((e) => !osmIsPlant(e.tags))) {
  const t = e.tags || {};
  const lon = e._lon, lat = e._lat;
  if (lon == null) continue;
  const name = t['name:zh'] || t.name || '';
  if (t.resource !== 'uranium' && !/铀矿/.test(name)) continue;
  if (t.highway || t.amenity || t.railway || t.place) continue;
  uraniumPts.push({ name: name || null, lon, lat, src: 'OSM', id: e.type[0] + e.id, hex: place(lon, lat, false)?.hex ?? -1 });
}

// ---------- 7. 省级产量摊到 hex（煤按矿点权重，气按气田/油田点） ----------
function allocateProvince(provVals, weightFn, fallbackFn) {
  const out = new Float64Array(N);
  const hexByProv = {};
  for (let i = 0; i < N; i++) { const p = g.hexes[i].prov; if (p && g.hexes[i].land) (hexByProv[p] ??= []).push(i); }
  const how = {};
  for (const [prov, v] of Object.entries(provVals)) {
    if (!v) continue;
    const hs = hexByProv[prov] || [];
    let w = hs.map(weightFn), tot = w.reduce((a, b) => a + b, 0);
    how[prov] = 'points';
    if (tot <= 0 && fallbackFn) { w = hs.map(fallbackFn); tot = w.reduce((a, b) => a + b, 0); how[prov] = 'fallback'; }
    if (tot <= 0) { how[prov] = 'none'; continue; }
    hs.forEach((h, k) => { if (w[k] > 0) out[h] += v * w[k] / tot; });
  }
  return { out, how };
}
const coalW = new Float64Array(N);
for (const p of coalPts) if (p.hex >= 0) coalW[p.hex] += p.w;
const coalProv = Object.fromEntries(Object.entries(nbs).map(([k, v]) => [k, v.coal_100Mt != null ? v.coal_100Mt * 10000 : 0])); // 万吨
const coalAlloc = allocateProvince(coalProv, (h) => coalW[h] * (coalBearingHex[h] ? 1 : 0.5), (h) => coalBearingHex[h]);
const gasProv = Object.fromEntries(Object.entries(nbs).map(([k, v]) => [k, v.gas_100Mm3 || 0]));
// 气：气田点 ×3 + 油田点 ×0.5 + 油井 ×0.02 + USGS 沉积盆地格 ×0.05（盆地项让四川、鄂尔多斯等气点稀少的省份按盆地铺开）；省内全无则按油井
const gasAlloc = allocateProvince(gasProv, (h) => gasFieldCount[h] * 3 + oilFieldCount[h] * 0.5 + oilWellCount[h] * 0.02 + sedBasinHex[h] * 0.05, (h) => oilWellCount[h]);
log('coal alloc', coalAlloc.how);
log('gas alloc', gasAlloc.how);

// 资源格：取累计占全国产量 80% 的最高 hex（产量越集中，格数越少）
function topShareFlags(arr, share = 0.8) {
  const idxs = [...arr.keys()].filter((i) => arr[i] > 0).sort((a, b) => arr[b] - arr[a]);
  const tot = idxs.reduce((a, i) => a + arr[i], 0);
  const flags = new Array(N).fill(0);
  let acc = 0;
  for (const i of idxs) { if (acc >= tot * share) break; flags[i] = 1; acc += arr[i]; }
  return flags;
}
const resCoal = topShareFlags(coalAlloc.out);
const resGas = topShareFlags(gasAlloc.out, 0.5);
// 石油没有分省产量（年鉴 9-19 不含原油），按油井 + 油田点判定
const oilScore = new Float64Array(N);
for (let i = 0; i < N; i++) oilScore[i] = oilWellCount[i] + 20 * oilFieldCount[i];
const resOil = Array.from(oilScore, (v) => (v >= 10 ? 1 : 0));
const resUranium = new Array(N).fill(0);
for (const p of uraniumPts) if (p.hex >= 0) resUranium[p.hex] = 1;

// ---------- 8. 汇总列 ----------
const capTotal = new Float64Array(N);
for (const f of FUELS) for (let i = 0; i < N; i++) capTotal[i] += capHex[f][i];
const dominant = new Array(N).fill(null);
for (let i = 0; i < N; i++) { let bf = null, bv = 0; for (const f of FUELS) if (capHex[f][i] > bv) { bv = capHex[f][i]; bf = f; } dominant[i] = bf; }

const nullIfOff = (arr, digits = 3) => roundArr(arr, digits).map((v, i) => (g.hexes[i].land ? v : (v ? v : null)));
const hex = {};
for (const f of FUELS) hex['cap' + f[0].toUpperCase() + f.slice(1) + 'MW'] = { label: FUEL_ZH[f] + '装机', unit: 'MW', desc: `已知坐标电厂的${FUEL_ZH[f]}装机容量合计。来源：WRI GPPD v1.3（约 2019–2021 年口径）为底，Wikidata/OSM 补充新增或更大装机（同燃料 5 km 内或同名视为同一电厂，取较大值；之后再做一轮去重：GPPD 同 wepp_id、≤0.3 km 同装机、≤1 km 同名且期次相同）。风/光明显低估，煤电约偏高 10–15%（见 sources/energy.md）。`, values: nullIfOff(capHex[f]) };
hex.capTotalMW = { label: '总装机', unit: 'MW', desc: '各燃料装机合计（同上口径）', values: nullIfOff(capTotal) };
hex.dominantFuel = { label: '主力电源', unit: '类别', desc: '格内装机最大的燃料类别：' + FUELS.join('/'), values: dominant };
hex.genEstGWh = { label: `估算发电量（${EY}）`, unit: 'GWh', desc: `Ember 分省分燃料发电量（${EY}）先按省内同燃料已知电厂装机份额摊到电厂，每厂不超过 装机×8760×容量系数上限（煤 0.85/气 0.8/水 0.75/核 0.95/风 0.30/光 0.20/生物质 0.7）；超出部分（已知装机不足，风光尤甚）摊到 hex：先给 OSM 风机（2.5 MW/台）和无装机电站（风 20/光 10/水 10/其他 10 MW/座）按同一系数上限，再剩余的风电按风机数+风电装机、光伏/生物质按 √人口、火电类按火电装机摊。因此 hex 值是「该格真实发电量的估计」，不能再除以 capXxxMW 求容量系数（格内有大量未登记装机）。电厂点上的 genEstGWh 只含封顶内的部分。已摊分 ${(genAlloc / genTot * 100).toFixed(1)}%。`, values: nullIfOff(genHex) };
for (const f of ['coal', 'hydro', 'nuclear', 'wind', 'solar', 'gas']) hex['gen' + f[0].toUpperCase() + f.slice(1) + 'GWh'] = { label: `${FUEL_ZH[f]}估算发电量（${EY}）`, unit: 'GWh', desc: '同 genEstGWh，分燃料', values: nullIfOff(genHexFuel[f]) };
hex.osmPlantsNoCap = { label: '无装机信息电厂数（OSM）', unit: '座', desc: 'OSM power=plant 中没有 plant:output:electricity 标签、未计入装机的电厂个数（多为小型光伏/风电/小水电）', values: nullIfOff(osmPlantNoCap) };
hex.windTurbines = { label: '风机数（OSM）', unit: '台', desc: 'OSM power=generator + generator:source=wind 节点个数（含海上风机，落到最近陆地格）。比装机字段更能反映风电基地的真实分布', values: nullIfOff(windTurbines) };
hex.coalMines = { label: '煤矿点数', unit: '个', desc: 'OSM（resource=coal 或名称含 煤矿/煤业/露天矿）+ Wikidata 煤矿 + USGS OF00-047 主要煤矿', values: nullIfOff(coalMineCount) };
hex.coalBearing = { label: '含煤区', unit: '0/1', desc: 'USGS OF 00-047 中国含煤区（1999）多边形覆盖格中心', values: Array.from(coalBearingHex, (v, i) => (g.hexes[i].land ? v : null)) };
hex.coalOutputEst = { label: '原煤产量估算（2024）', unit: '万吨', desc: '国家统计局年鉴 2025 表 9-19 分省原煤产量，按省内煤矿点（含煤区内权重 1，区外 0.5；USGS 大矿 5–10）摊到格；省内无矿点则按含煤区面积。仅表示空间分布，不是单矿产量。', values: nullIfOff(coalAlloc.out) };
hex.gasOutputEst = { label: '天然气产量估算（2024）', unit: '亿立方米', desc: '年鉴 2025 表 9-19 分省天然气产量，按省内气田点（×3）/油田点（×0.5）摊到格，没有点则按油井数。', values: nullIfOff(gasAlloc.out) };
hex.oilWells = { label: '油井数（OSM）', unit: '口', desc: 'OSM man_made=petroleum_well/pumpjack 个数（测绘完整度差异大，只作分布参考）', values: nullIfOff(oilWellCount) };
hex.oilFields = { label: '油田/采油点', unit: '个', desc: 'OSM 名称含 油田/采油/油矿 或 industrial=oil 等 + Wikidata 油田', values: nullIfOff(oilFieldCount) };
hex.gasFields = { label: '气田/采气点', unit: '个', desc: 'OSM 名称含 气田/采气 或 resource/industrial=gas + Wikidata 气田', values: nullIfOff(gasFieldCount) };
hex.sedBasin = { label: '沉积盆地', unit: '0/1', desc: 'USGS OF 00-047 中国主要构造沉积盆地（含油气盆地）覆盖格中心；盆地名见 civ.sedBasinNames', values: Array.from(sedBasinHex, (v, i) => (g.hexes[i].land ? v : null)) };
hex.resCoal = { label: '战略资源·煤', unit: '0/1', desc: '原煤产量估算最高、累计占全国 80% 的格', values: resCoal.map((v, i) => (g.hexes[i].land ? v : null)) };
hex.resOil = { label: '战略资源·石油', unit: '0/1', desc: 'OSM 油井数 + 20×油田点 ≥ 10 的格（没有分省原油产量可用）', values: Array.from(resOil, (v, i) => (g.hexes[i].land ? v : null)) };
hex.resGas = { label: '战略资源·天然气', unit: '0/1', desc: '天然气产量估算最高、累计占全国 50% 的格（盆地均摊使分布较平，取 50% 控制格数）', values: resGas.map((v, i) => (g.hexes[i].land ? v : null)) };
hex.resUranium = { label: '战略资源·铀', unit: '0/1', desc: 'OSM resource=uranium 或名称含 铀矿 的点（极稀疏，见缺口）', values: resUranium.map((v, i) => (g.hexes[i].land ? v : null)) };

// 县 / 市 / 省
const county = {}, city = {}, province = {};
const sumBy = (obj, keyFn) => { const o = {}; for (const [ad, v] of Object.entries(obj)) { const k = keyFn(ad); if (k == null) continue; o[k] = (o[k] || 0) + v; } return o; };
const r4 = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(+v).toPrecision(4)]));
const capCountyTot = {};
for (const f of FUELS) for (const [ad, v] of Object.entries(capCounty[f])) capCountyTot[ad] = (capCountyTot[ad] || 0) + v;
county.capTotalMW = { label: '电厂总装机', unit: 'MW', values: r4(capCountyTot) };
for (const f of ['coal', 'hydro', 'nuclear', 'wind', 'solar', 'gas']) county['cap' + f[0].toUpperCase() + f.slice(1) + 'MW'] = { label: FUEL_ZH[f] + '装机', unit: 'MW', values: r4(capCounty[f]) };
const countyCount = (pts) => { const o = {}; for (const p of pts) { if (p.hex == null || p.hex < 0 || !p.county) continue; o[p.county] = (o[p.county] || 0) + 1; } return o; };
county.coalMines = { label: '煤矿点数', unit: '个', values: countyCount(coalPts) };
county.oilGasFields = { label: '油气田点数', unit: '个', values: countyCount([...oilPts, ...gasPts]) };
const cityOf = (ad) => C.byAdcode[ad]?.city;
city.capTotalMW = { label: '电厂总装机', unit: 'MW', values: r4(sumBy(capCountyTot, cityOf)) };
for (const f of ['coal', 'hydro', 'nuclear', 'wind', 'solar']) city['cap' + f[0].toUpperCase() + f.slice(1) + 'MW'] = { label: FUEL_ZH[f] + '装机', unit: 'MW', values: r4(sumBy(capCounty[f], cityOf)) };
const genCity = {};
for (const p of plants) if (p.genEstGWh && p.county) { const c = cityOf(p.county); genCity[c] = (genCity[c] || 0) + p.genEstGWh; }
city.genEstGWh = { label: `估算发电量（${EY}）`, unit: 'GWh', values: r4(genCity) };

const pv = (fn) => Object.fromEntries(Object.entries(nbs).map(([k, v]) => [k, fn(v)]).filter(([, v]) => v != null));
province.coalOutput2024 = { label: '原煤产量（2024）', unit: '亿吨', values: pv((v) => v.coal_100Mt) };
province.gasOutput2024 = { label: '天然气产量（2024）', unit: '亿立方米', values: pv((v) => v.gas_100Mm3) };
province.cokeOutput2024 = { label: '焦炭产量（2024）', unit: '万吨', values: pv((v) => v.coke_10kt) };
province.elecGen2024 = { label: '发电量（2024，统计局）', unit: '亿千瓦时', values: pv((v) => v.gen_100GWh) };
province.hydroGen2024 = { label: '水电发电量（2024，统计局）', unit: '亿千瓦时', values: pv((v) => v.hydro_100GWh) };
province.elecUse2024 = { label: '全社会用电量（2024）', unit: '亿千瓦时', values: pv((v) => v.consumption_100GWh) };
province.elecSelfSufficiency2024 = { label: '电力自给率（发电/用电，2024）', unit: '倍', values: pv((v) => (v.gen_100GWh && v.consumption_100GWh ? +(v.gen_100GWh / v.consumption_100GWh).toFixed(3) : null)) };
province['genTotal' + EY] = { label: `发电量（${EY}，Ember）`, unit: 'TWh', values: r4(provGenTotal) };
const EMBER_ZH = { coal: '煤电', gas: '气电', otherFossil: '其他化石（工业余气/余热等）', hydro: '水电', nuclear: '核电', wind: '风电', solar: '太阳能', other: '生物质' };
for (const [f, zh] of Object.entries(EMBER_ZH)) {
  const vals = {}; for (const [p, fu] of Object.entries(provGen)) if (fu[f] != null) vals[p] = +fu[f].toFixed(3);
  province['gen' + f[0].toUpperCase() + f.slice(1) + EY] = { label: `${zh}发电量（${EY}，Ember）`, unit: 'TWh', values: vals };
}
const cleanShare = {};
for (const [p, fu] of Object.entries(provGen)) { const t = provGenTotal[p]; if (t) cleanShare[p] = +(((fu.hydro || 0) + (fu.nuclear || 0) + (fu.wind || 0) + (fu.solar || 0) + (fu.other || 0)) / t).toFixed(3); }
province['cleanShare' + EY] = { label: `清洁电力占比（${EY}）`, unit: '比例', values: cleanShare };
const growth = {};
for (const [p, t] of Object.entries(provGenTotal)) if (provGenPrev[p]) growth[p] = +(t / provGenPrev[p] - 1).toFixed(3);
province['genGrowth5y' + EY] = { label: `发电量五年增幅（${EY - 5}→${EY}）`, unit: '比例', values: growth };
const provCapTot = {};
for (const [p, fu] of Object.entries(provCapFuel)) provCapTot[p] = Object.values(fu).reduce((a, b) => a + b, 0);
province.capMappedMW = { label: '有坐标电厂装机合计', unit: 'MW', values: r4(provCapTot) };

// ---------- 9. 点要素 ----------
const points = [];
const FUEL_KIND = 'power_plant';
for (const p of plants) {
  if (p.capMW < 50 || p.hex == null || p.hex < 0 || !p.county) continue;
  points.push({ kind: FUEL_KIND, name: p.nameZh || p.name, lon: +p.lon.toFixed(4), lat: +p.lat.toFixed(4), hex: p.hex, props: { capacityMW: +p.capMW.toPrecision(4), fuel: p.fuel, nameEn: p.nameZh ? p.name : undefined, src: p.src.join('+'), id: p.id, year: p.year || undefined, genEstGWh: p.genEstGWh ? +p.genEstGWh.toPrecision(3) : undefined, county: p.county } });
}
for (const p of coalPts) if (p.hex >= 0 && g.hexes[p.hex].land) points.push({ kind: 'coal_mine', name: p.name || (p.src === 'USGS' ? `主要煤矿（USGS，${p.size}）` : '煤矿'), lon: +p.lon.toFixed(4), lat: +p.lat.toFixed(4), hex: p.hex, props: { src: p.src, id: p.id, size: p.size } });
for (const p of oilPts) if (p.hex >= 0) points.push({ kind: 'oil_field', name: p.name || '油田', lon: +p.lon.toFixed(4), lat: +p.lat.toFixed(4), hex: p.hex, props: { src: p.src, id: p.id, nameEn: p.nameEn, capacity: p.capacity, offshore: p.offshore } });
for (const p of gasPts) if (p.hex >= 0) points.push({ kind: 'gas_field', name: p.name || '气田', lon: +p.lon.toFixed(4), lat: +p.lat.toFixed(4), hex: p.hex, props: { src: p.src, id: p.id, nameEn: p.nameEn, capacity: p.capacity, offshore: p.offshore } });
for (const p of uraniumPts) if (p.hex >= 0) points.push({ kind: 'uranium', name: p.name || '铀矿', lon: +p.lon.toFixed(4), lat: +p.lat.toFixed(4), hex: p.hex, props: { src: p.src, id: p.id } });

// ---------- 10. 奇观候选：装机最大的电站 ----------
const wonders = plants.filter((p) => p.county).sort((a, b) => b.capMW - a.capMW).slice(0, 15).map((p) => ({ name: p.nameZh || p.name, fuel: p.fuel, capMW: p.capMW, hex: p.hex, county: C.byAdcode[p.county]?.name, src: p.src.join('+') }));

const layer = {
  id: 'energy',
  title: '能源',
  year: `${EY}（发电量）/ 2024（统计局产量）/ ~2020（电厂装机底表）`,
  sources: [
    { name: 'Global Power Plant Database v1.3.0', publisher: 'World Resources Institute', url: 'https://github.com/wri/global-power-plant-database', license: 'CC BY 4.0', retrieved: TODAY },
    { name: 'China subnational yearly electricity generation', publisher: 'Ember', url: 'https://files.ember-energy.org/public-downloads/generation/outputs/release_chn_subnational_generation_yearly.csv', license: 'CC BY 4.0', retrieved: TODAY },
    { name: '中国统计年鉴2025 表9-19 分地区主要能源产品产量、表9-14 分地区用电量', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/ndsj/2025/indexch.htm', license: '政府公开数据（注明来源）', retrieved: TODAY },
    { name: 'USGS Open-File Report 00-047: Coal-bearing regions and structural sedimentary basins of China (mines, coal_bearing)', publisher: 'U.S. Geological Survey', url: 'https://pubs.usgs.gov/of/2000/of00-047/', license: 'Public domain', retrieved: TODAY },
    { name: 'OpenStreetMap power=plant / 风机 / 煤矿 / 油气田 / 油井 / 铀矿（Geofabrik 中国 PBF 本地提取）', publisher: 'OpenStreetMap contributors', url: 'https://download.geofabrik.de/asia/china/', license: 'ODbL 1.0', retrieved: TODAY },
    { name: 'USGS OFR 2010-1254: Mineral Facilities of Asia and the Pacific, 2007（大庆、辽河等油田点）', publisher: 'U.S. Geological Survey', url: 'https://pubs.usgs.gov/of/2010/1254/', license: 'Public domain', retrieved: TODAY },
    { name: 'Wikidata 发电站（P2109 装机）、油气田、煤矿', publisher: 'Wikidata', url: 'https://query.wikidata.org/', license: 'CC0', retrieved: TODAY },
  ],
  stats: { plants: plants.length, ...stats, osmNoCapByFuel, emberYear: EY, genAllocatedShare: +(genAlloc / genTot).toFixed(3), unallocatedGenTWh: unalloc, fallbackAllocTWh: fallbackAlloc, coalPoints: coalPts.length, coalNonMineDropped: coalNonMine, droppedCoarsePoints: droppedCoarse, coalAllocMethod: coalAlloc.how, gasAllocMethod: gasAlloc.how, oilPoints: oilPts.length, gasPoints: gasPts.length, uraniumPoints: uraniumPts.length },
  hex, county, city, province, points,
  civ: {
    production: '生产力（部分）：genEstGWh（估算发电量）或 capTotalMW；建议 生产力 += log10(1+genEstGWh) 级别的加成；大型水电/核电格可作为「发电厂」区域建筑（水电站/核电站/燃煤电厂）。',
    strategicResources: { coal: 'resCoal', oil: 'resOil', gas: 'resGas（文明6 无天然气，可并入石油或作为新资源）', uranium: 'resUranium（数据极少，建议用核电站临近或保持稀有）' },
    wonderCandidates: wonders,
    sedBasinNames: Object.fromEntries([...new Set(sedBasinName.filter(Boolean))].map((n) => [n, sedBasinName.reduce((a, x) => a + (x === n ? 1 : 0), 0)])),
    notes: '奇观建议：按装机排名（三峡、白鹤滩、溪洛渡…），每类燃料取最大者。',
  },
};
const file = writeLayer('energy', layer);
const sz = fs.statSync(file).size;
log('wrote', file, (sz / 1e6).toFixed(2), 'MB; points', points.length);
log('top plants', wonders.slice(0, 8).map((w) => `${w.name} ${w.capMW} ${w.county}`));
