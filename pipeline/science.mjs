// science 领域（教育与科技）：读取 raw/science/ 缓存，生成 data/layers/science.json
// 先运行 node pipeline/science-fetch.mjs 下载（已缓存的跳过），再运行本脚本。
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { ROOT, loadGrid, loadCounties, hexOfLonLat, landHexOfLonLat, allocateCountyValues, writeLayer, roundArr } from '../lib/grid.mjs';
import { rawPath, parsePoint, RAW } from './science-util.mjs';
import { readMoeList, geocodeUniv, loadWikidataUniv, loadOsmUniv, loadNominatim, provCode, resolveLoc, cityCenterInfo, adminOf, nominatimOk } from './science-geo.mjs';
import * as S from './science-sets.mjs';
import { FACILITIES } from './science-curated.mjs';
import { pdfLines } from './science-pdf.mjs';

const TODAY = '2026-11-26';
const G = loadGrid();
const C = loadCounties();
const N = G.hexes.length;
const gaps = [];
const log = (...a) => console.log(...a);

// ---------------- 点 → hex + 行政区（县界多边形判定；海上点退回最近陆地 hex 所属县） ----------------
function placePoint(lon, lat) {
  let hex = hexOfLonLat(lon, lat);
  if (hex < 0 || !G.hexes[hex].land) { const h2 = landHexOfLonLat(lon, lat); if (h2 >= 0) hex = h2; }
  if (hex < 0) return null;
  const a = adminOf(lon, lat);
  const county = a?.county ?? G.hexes[hex].county ?? null;
  const cu = county ? C.byAdcode[county] : null;
  return { hex, county, city: a?.city ?? (cu ? cu.city : G.hexes[hex].city), prov: a?.prov ?? (cu ? cu.prov : G.hexes[hex].prov) };
}
// 城市中心兜底：坐标经 adminOf 复核在本市内；市/县归属直接用目标市（不靠最近陆地格反查）
function placeCity(cad, countyAd) {
  const cc = cityCenterInfo(cad, countyAd); if (!cc) return null;
  const pl = placePoint(cc.lon, cc.lat); if (!pl) return null;
  const county = cc.county && C.byAdcode[cc.county]?.city === cad ? cc.county : (pl.city === cad ? pl.county : null);
  return { lon: cc.lon, lat: cc.lat, ...pl, county, city: cad, prov: C.cities[cad]?.prov ?? pl.prov };
}

// ---------------- 1. 高校 ----------------
const moe = readMoeList();
const wdU = loadWikidataUniv(), osmU = loadOsmUniv(), nomi = loadNominatim();
const s985 = S.set985(), s211 = S.set211(), dfc = S.setDfc();
// 校名变更：上海体育学院 2023 年更名上海体育大学（教育部 2026 名单用新名）
if (dfc.has('上海体育学院')) { dfc.set('上海体育大学', dfc.get('上海体育学院')); dfc.delete('上海体育学院'); }
const bc = S.bcur(2026); const bcBy = new Map(bc.map((r) => [r.name, r]));
const bcByEn = new Map(bc.map((r) => [r.en.toLowerCase(), r]));

// Nature Index 2026 Research Leaders（学术机构，中国；Share 2025）
function natureIndex() {
  const $ = cheerio.load(fs.readFileSync(rawPath('ni_2026_academic.html'), 'utf8'));
  const out = [];
  $('table').first().find('tr').slice(1).each((_, r) => {
    const td = $(r).find('td').toArray().map((c) => $(c).text().replace(/\s+/g, ' ').trim());
    if (td.length < 5) return;
    out.push({ pos: +td[0], name: td[1].replace(/,\s*China$/, '').replace(/\s*\([^)]*\)\s*$/, '').trim(), raw: td[1], share2024: +td[2], share2025: +td[3], count2025: +td[4] });
  });
  return out;
}
const NI = natureIndex();
// 英文名 → 中文名：软科英文名、Wikidata 英文标签
const enToZh = new Map();
for (const r of bc) enToZh.set(r.en.toLowerCase(), r.name);
for (const [zh, arr] of wdU) for (const a of arr) if (a.en && !enToZh.has(a.en.toLowerCase())) enToZh.set(a.en.toLowerCase(), zh);
const niByZh = new Map(); const niUnmatched = [];
// 英文名对不上软科/Wikidata 英文标签的，手工对照（只做名称对照，不含数值；中文名均在教育部 2026 名单中）
const niAlias = {
  'university of chinese academy of sciences': '中国科学院大学',
  'chinese academy of medical sciences & peking union medical college': '北京协和医学院',
  'china university of petroleum, east china': '中国石油大学（华东）',
  'wenzhou medical university': '温州医科大学',
  'shandong first medical university and shandong academy of medical sciences': '山东第一医科大学',
  'harbin medical university': '哈尔滨医科大学',
  'chinese university of hong kong, shenzhen': '香港中文大学（深圳）',
  'changsha university of science and technology': '长沙理工大学',
};
for (const r of NI) {
  const k = r.name.toLowerCase();
  const zh = enToZh.get(k) || niAlias[k] || enToZh.get(k.replace(/^the /, ''));
  if (zh) niByZh.set(zh, r); else niUnmatched.push(r.raw);
}

const geoStats = {};
const universities = [];
for (const u of moe) {
  const g = geocodeUniv(u, wdU, osmU, nomi);
  geoStats[g.method] = (geoStats[g.method] || 0) + 1;
  if (g.lon == null) { gaps.push(`高校未能定位：${u.name}（${u.prov} ${u.loc}）`); continue; }
  const pl = placePoint(g.lon, g.lat);
  if (!pl) { gaps.push(`高校坐标不在网格内：${u.name}`); continue; }
  if (g.fallbackAdmin) { pl.city = g.fallbackAdmin.city; pl.county = g.fallbackAdmin.county ?? (pl.city === g.fallbackAdmin.city ? pl.county : null); pl.prov = C.cities[pl.city]?.prov ?? pl.prov; delete g.fallbackAdmin; }
  const b = bcBy.get(u.name);
  const ni = niByZh.get(u.name);
  universities.push({
    ...u, ...g, ...pl,
    is985: s985.has(u.name), is211: s211.has(u.name), isDfc: dfc.has(u.name), dfcDisciplines: dfc.get(u.name) ?? null,
    bcurRank: b?.rank ?? null, bcurScore: b?.score ?? null, bcurResearch: b?.research ?? null,
    niShare2025: ni?.share2025 ?? null, niCount2025: ni?.count2025 ?? null, niPos: ni?.pos ?? null,
    private: /民办/.test(u.note), undergrad: u.level === '本科',
  });
}
log('universities', universities.length, geoStats);
log('flags 985/211/dfc', universities.filter((u) => u.is985).length, universities.filter((u) => u.is211).length, universities.filter((u) => u.isDfc).length);
for (const n of s211) if (!moe.some((u) => u.name === n)) gaps.push(`211 名单中不在 2026 教育部普通高校名单（多为军队院校，按规则不收录）：${n}`);
for (const n of dfc.keys()) if (!moe.some((u) => u.name === n)) gaps.push(`双一流名单中未在教育部名单直接匹配：${n}`);
log('NI matched', niByZh.size, 'unmatched', niUnmatched.length);
for (const n of niUnmatched) gaps.push(`Nature Index 机构未匹配到教育部名单：${n}`);

// 通用：机构名 → 坐标（Wikidata 标签缓存）
const wdNames = new Map();
for (const f of fs.readdirSync(path.join(RAW, 'wikidata')).filter((f) => f.startsWith('names-'))) {
  for (const b of JSON.parse(fs.readFileSync(path.join(RAW, 'wikidata', f))).results.bindings) {
    const p = parsePoint(b.coord?.value) || parsePoint(b.hq?.value); if (!p) continue;
    if (!wdNames.has(b.name.value)) wdNames.set(b.name.value, []);
    wdNames.get(b.name.value).push({ lon: p[0], lat: p[1], ref: b.item.value, viaHQ: !b.coord });
  }
}
const univByName = new Map(universities.map((u) => [u.name, u]));

// ---------------- 2. 中科院院属研究单位 ----------------
const casTree = JSON.parse(fs.readFileSync(path.join(RAW, 'wikidata', fs.readdirSync(path.join(RAW, 'wikidata')).find((f) => f.startsWith('cas-'))))).results.bindings;
const casTreeByZh = new Map();
for (const b of casTree) { const p = parsePoint(b.coord?.value) || parsePoint(b.hq?.value); if (p && b.zh) casTreeByZh.set(b.zh.value, { lon: p[0], lat: p[1], ref: b.item.value }); }
// 名称中的城市线索（只在 Wikidata 无坐标时用，定位到城市中心并标注）
function cityHint(name) {
  for (const c of Object.values(C.cities)) {
    const base = c.name.replace(/(市|地区|盟|自治州)$/, '');
    if (base.length >= 2 && name.includes(base)) return c.adcode;
  }
  return null;
}
const casInst = [];
for (const n of S.casNames()) {
  let hit = null, method = null;
  // 同一标签可能挂在多个 Wikidata 条目上（如「中国科学院近代物理研究所」也被误标在高能所 Q1665162 上）：
  // 先用中科院隶属树（P749/P361 下属单位）里的条目；再用标签缓存，且有城市线索时优先落在该市的候选
  const hint = cityHint(n);
  for (const v of S.casVariants(n)) {
    const w = [...(casTreeByZh.has(v) ? [{ ...casTreeByZh.get(v), tree: true }] : []), ...(wdNames.get(v) || [])];
    const inCNs = w.filter((x) => { const h = hexOfLonLat(x.lon, x.lat); return h >= 0 && G.hexes[h].land; });
    const inCN = (hint && inCNs.find((x) => adminOf(x.lon, x.lat)?.city === hint)) || inCNs[0];
    if (inCN) { hit = inCN; method = inCN.viaHQ ? 'wikidata-hq' : 'wikidata'; break; }
  }
  if (!hit) {
    const q = '中国科学院' + n.replace(/^中国科学院/, '').replace(/（.*?）/g, '');
    const r = nominatimOk(nomi[q], q).find((x) => hexOfLonLat(+x.lon, +x.lat) >= 0);
    if (r) { hit = { lon: +r.lon, lat: +r.lat, ref: `https://www.openstreetmap.org/${r.osm_type}/${r.osm_id}` }; method = 'nominatim'; }
  }
  let pl = null;
  if (!hit && hint) { pl = placeCity(hint); if (pl) { hit = { lon: pl.lon, lat: pl.lat, ref: null }; method = 'nameCityCentroid'; } }
  if (!hit) { gaps.push(`中科院单位未能定位（Wikidata 无坐标且名称无城市线索）：${n}`); continue; }
  pl ||= placePoint(hit.lon, hit.lat); if (!pl) continue;
  casInst.push({ name: n.startsWith('中国科学院') ? n : '中国科学院' + n, short: n, lon: hit.lon, lat: hit.lat, method, ref: hit.ref, ...pl });
}
log('CAS institutes', casInst.length, '/', S.casNames().length);
const casByShort = new Map(); for (const c of casInst) { casByShort.set(c.short, c); casByShort.set(c.name, c); casByShort.set(c.short.replace(/（.*?）/g, ''), c); }

// 机构名 → 已定位点（高校 / 中科院 / Wikidata 标签）
function locateOrg(name) {
  if (univByName.has(name)) return { ...univByName.get(name), how: 'university' };
  const nn = name.replace(/^中国科学院/, '');
  if (casByShort.has(name) || casByShort.has(nn)) return { ...(casByShort.get(name) || casByShort.get(nn)), how: 'cas' };
  const w = wdNames.get(name);
  if (w) { const x = w.find((x) => hexOfLonLat(x.lon, x.lat) >= 0); if (x) return { lon: x.lon, lat: x.lat, ref: x.ref, how: 'wikidata' }; }
  return null;
}

// ---------------- 3. 大科学装置 ----------------
const facilities = [];
for (const f of FACILITIES) {
  let hit = null, method = null;
  for (const l of f.labels) {
    const w = wdNames.get(l);
    const x = w && w.find((x) => { const h = hexOfLonLat(x.lon, x.lat); return h >= 0; });
    if (x) { hit = x; method = 'wikidata'; break; }
  }
  let pl = null;
  if (!hit && f.hostCity) {
    const cad = Object.values(C.cities).find((c) => c.name === f.hostCity)?.adcode;
    if (cad) { pl = placeCity(cad); if (pl) { hit = { lon: pl.lon, lat: pl.lat, ref: null }; method = 'hostCityCentroid'; } }
  }
  if (!hit) { const h = locateOrg(f.host) || locateOrg('中国科学院' + f.host); if (h) { hit = h; method = 'hostInstitution'; } }
  if (!hit) { gaps.push(`大科学装置未能定位：${f.name}`); continue; }
  pl ||= placePoint(hit.lon, hit.lat); if (!pl) continue;
  facilities.push({ name: f.name, kind: f.kind, host: f.host, lon: hit.lon, lat: hit.lat, method, ref: hit.ref || null, src: f.src, ...pl });
}
log('facilities', facilities.length, '/', FACILITIES.length, facilities.filter((f) => f.method !== 'wikidata').map((f) => f.name + ':' + f.method).join(', '));

// ---------------- 4. 国家实验室（维基表） ----------------
function locCity(loc) {
  loc = loc.replace('杨凌', '杨陵'); // 杨凌示范区的行政区名为咸阳市杨陵区
  // 形如「安徽合肥」「上海」「北京海淀」「广东深圳」「陕西杨凌」：先找地级名，找不到再找县级名
  const cs = Object.values(C.cities);
  let best = null;
  for (const c of cs) {
    const base = c.name.replace(/(市|地区|盟|自治州|特别行政区)$/, '');
    if (base.length >= 2 && loc.includes(base)) { if (!best || base.length > best.len) best = { c, len: base.length }; }
  }
  if (best) return best.c.adcode;
  for (const u of Object.values(C.byAdcode)) {
    const base = u.name.replace(/(示范区|新区|区|县|市|旗)$/, '');
    if (base.length >= 2 && loc.includes(base)) return u.city;
  }
  return null;
}
const natLabs = [];
for (const l of S.nationalLabs()) {
  const cad = locCity(l.loc);
  if (!cad) { gaps.push(`国家实验室所在地无法解析：${l.name}（${l.loc}）`); continue; }
  const pl = placeCity(cad); if (!pl) continue;
  natLabs.push({ ...l, method: 'cityCentroid', ...pl });
}
log('national labs', natLabs.length);

// ---------------- 5. 全国重点实验室（按第一依托单位定位） ----------------
const keyLabs = [];
const klStats = {};
for (const l of S.keyLabs()) {
  let hit = null, how = null, pl = null;
  // 依托单位坐标只在其落在表中「第一依托单位所在地」城市时采用；否则退到该市中心
  const cad = locCity(l.loc) || Object.values(C.cities).find((c) => c.name.startsWith(l.loc))?.adcode;
  for (const h of l.hosts) {
    const o = locateOrg(h); if (!o) continue;
    const p = placePoint(o.lon, o.lat); if (!p) continue;
    if (!cad || p.city === cad) { hit = o; how = o.how; pl = p; break; }
  }
  if (!hit && cad) { pl = placeCity(cad); if (pl) { hit = { lon: pl.lon, lat: pl.lat }; how = 'cityCentroid'; } }
  klStats[how || 'none'] = (klStats[how || 'none'] || 0) + 1;
  if (!hit) { gaps.push(`全国重点实验室未能定位：${l.name}（${l.hosts.join('、')}，${l.loc}）`); continue; }
  keyLabs.push({ ...l, lon: hit.lon, lat: hit.lat, method: how, ...pl });
}
log('key labs', keyLabs.length, klStats);

// ---------------- 6. 省级 R&D、专利 ----------------
function provAd(short) {
  const names = [...new Set(Object.values(C.byAdcode).map((u) => u.provName))];
  const full = names.find((n) => n.startsWith(short));
  return full ? provCode(full) : null;
}
const rdProv = {}, rdIntProv = {};
for (const r of S.nbsRdProvince()) { const ad = provAd(r.prov); if (!ad) { gaps.push('R&D 省名未匹配：' + r.prov); continue; } rdProv[ad] = r.rd; rdIntProv[ad] = r.intensity; }
log('R&D provinces', Object.keys(rdProv).length);

// CNIPA：省 + 15 个副省级城市（计划单列市/副省级省会，已含在所属省内）
const subProvCity = {};
function cnipaCols(file, col) {
  const prov = {}, city = {};
  for (const r of S.cnipaTable(file)) {
    const name = r[0], v = +r[col];
    if (name === '新疆兵团') continue;
    // 省名在前（31 行），其后是 15 个副省级城市；「吉林」只作为省出现
    const pad = provAd(name);
    if (pad && !(pad in prov)) { prov[pad] = v; continue; }
    const cad = Object.values(C.cities).find((c) => c.name.startsWith(name) && c.kind === 'prefecture')?.adcode;
    if (cad) city[cad] = v; else gaps.push(`专利表地区未匹配：${name}（${file}）`);
  }
  return { prov, city };
}
// b2: 地区|英文|总累计|2020|2024|2025 ; b5: 地区|英文|累计合计…个人(6)|2025合计|高校|科研机构|企业|事业单位|个人 ; a3: 地区|英文|2020|2024|2025 ; c2 同 a3
const invGrant = cnipaCols('y2025_b_b2', 5);
const invGrantUniv = cnipaCols('y2025_b_b5', 9);
const invGrantInst = cnipaCols('y2025_b_b5', 10);
const invGrantEnt = cnipaCols('y2025_b_b5', 11);
const invApp = cnipaCols('y2025_a_a3', 4);
const invForce = cnipaCols('y2025_c_c2', 4);
log('CNIPA prov', Object.keys(invGrant.prov).length, 'city', Object.keys(invGrant.city).length, Object.keys(invGrant.city).map((c) => C.cities[c].name).join(' '));

// ---------------- 7. 地级 R&D（省级公报附表；目前：广东 2025） ----------------
const rdCity = {}, rdIntCity = {}, rdCityYear = {};
async function parseCityTable(file, provAdcode, year) {
  const pages = await pdfLines(file);
  const cities = Object.values(C.cities).filter((c) => c.prov === provAdcode);
  let n = 0;
  let inTable = false;
  for (const items of pages.flat()) {
    const L = items.join('');
    if (/附表/.test(L) && /(各地市|各市|分市|各设区市)/.test(L)) inTable = true;
    if (!inTable) continue;
    // 行内文本项：汉字逐字分开（如「广 | 州 | 1037.05 | 3.24」）
    const name = items.filter((x) => /^[一-龥]+$/.test(x)).join('');
    const nums = items.filter((x) => /^-?\d+(\.\d+)?$/.test(x));
    if (nums.length !== 2 || name.length < 2 || name.length > 6) continue;
    const m = [null, name, nums[0], nums[1]];
    const c = cities.find((c) => c.name.startsWith(m[1]));
    if (!c) continue;
    rdCity[c.adcode] = +m[2]; rdIntCity[c.adcode] = +m[3]; rdCityYear[c.adcode] = year; n++;
  }
  return n;
}
const gdN = await parseCityTable(rawPath('prov/gd_2025.pdf'), 440000, 2025);
log('GD cities R&D', gdN);
// 直辖市：地级 = 省级
for (const ad of [110000, 120000, 310000, 500000]) { if (rdProv[ad] != null) { rdCity[ad] = rdProv[ad]; rdIntCity[ad] = rdIntProv[ad]; rdCityYear[ad] = 2025; } }

// ---------------- 8. 汇总到 hex / 县 / 市 ----------------
const zeros = () => new Float64Array(N);
const H = {
  univ: zeros(), univUG: zeros(), univVoc: zeros(), univDfc: zeros(), univ985: zeros(), univ211: zeros(),
  cas: zeros(), keyLab: zeros(), natLab: zeros(), bigSci: zeros(), ni: zeros(), bcurRes: zeros(), pts: zeros(),
};
// 科技点（institution score）权重——见 sources/science.md
const W = { ug: 2, voc: 0.5, dfc: 8, ni: 0.05, cas: 6, keyLab: 4, natLab: 15, bigSci: 10 };
const countyAgg = {}, cityAgg = {};
const add = (agg, key, field, v = 1) => { if (key == null) return; (agg[key] ||= {}); agg[key][field] = (agg[key][field] || 0) + v; };
for (const u of universities) {
  H.univ[u.hex]++; u.undergrad ? H.univUG[u.hex]++ : H.univVoc[u.hex]++;
  if (u.isDfc) H.univDfc[u.hex]++; if (u.is985) H.univ985[u.hex]++; if (u.is211) H.univ211[u.hex]++;
  if (u.niShare2025) H.ni[u.hex] += u.niShare2025;
  if (u.bcurResearch) H.bcurRes[u.hex] += u.bcurResearch;
  const p = (u.undergrad ? W.ug : W.voc) + (u.isDfc ? W.dfc : 0) + (u.niShare2025 || 0) * W.ni;
  H.pts[u.hex] += p;
  for (const [agg, key] of [[countyAgg, u.county], [cityAgg, u.city]]) {
    add(agg, key, 'univ'); add(agg, key, u.undergrad ? 'ug' : 'voc'); if (u.isDfc) add(agg, key, 'dfc'); if (u.is985) add(agg, key, 'u985'); if (u.is211) add(agg, key, 'u211');
    if (u.private) add(agg, key, 'priv'); if (u.niShare2025) add(agg, key, 'ni', u.niShare2025); add(agg, key, 'pts', p);
  }
}
for (const c of casInst) { H.cas[c.hex]++; H.pts[c.hex] += W.cas; for (const [agg, key] of [[countyAgg, c.county], [cityAgg, c.city]]) { add(agg, key, 'cas'); add(agg, key, 'pts', W.cas); } }
for (const l of keyLabs) { H.keyLab[l.hex]++; H.pts[l.hex] += W.keyLab; for (const [agg, key] of [[countyAgg, l.county], [cityAgg, l.city]]) { add(agg, key, 'keyLab'); add(agg, key, 'pts', W.keyLab); } }
for (const l of natLabs) { H.natLab[l.hex]++; H.pts[l.hex] += W.natLab; for (const [agg, key] of [[countyAgg, l.county], [cityAgg, l.city]]) { add(agg, key, 'natLab'); add(agg, key, 'pts', W.natLab); } }
for (const f of facilities) { H.bigSci[f.hex]++; H.pts[f.hex] += W.bigSci; for (const [agg, key] of [[countyAgg, f.county], [cityAgg, f.city]]) { add(agg, key, 'bigSci'); add(agg, key, 'pts', W.bigSci); } }

// 人口权重（可选依赖 population 图层）
let popHex = null;
try { popHex = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/layers/population.json'), 'utf8')).hex.pop.values; } catch { gaps.push('population 图层不可用：R&D 摊分退化为只按科技点 + 面积'); }

// R&D 摊分（模型估计）：区域 R&D 总额 × (0.5·人口份额 + 0.5·科技点份额)。区域 = 有地级数据的市（广东 21 市、4 直辖市），其余为省减去已分配地级市后的剩余。
const rdHex = zeros();
function spread(total, hexes) {
  let sp = 0, ss = 0;
  for (const i of hexes) { sp += popHex ? (popHex[i] || 0) : G.hexes[i].land; ss += H.pts[i]; }
  for (const i of hexes) {
    const a = sp > 0 ? (popHex ? (popHex[i] || 0) : G.hexes[i].land) / sp : 0;
    const b = ss > 0 ? H.pts[i] / ss : a;
    rdHex[i] += total * (0.5 * a + 0.5 * b);
  }
}
const hexByCity = {}, hexByProv = {};
G.hexes.forEach((h, i) => { if (!h.land) return; (hexByCity[h.city] ||= []).push(i); (hexByProv[h.prov] ||= []).push(i); });
for (const [ad, tot] of Object.entries(rdProv)) {
  const pad = +ad;
  const cityDone = Object.keys(rdCity).map(Number).filter((c) => (C.cities[c]?.prov === pad));
  let rest = tot;
  for (const c of cityDone) { if (c === pad) continue; spread(rdCity[c], hexByCity[c] || []); rest -= rdCity[c]; }
  const restHex = (hexByProv[pad] || []).filter((i) => !cityDone.includes(G.hexes[i].city) || G.hexes[i].city === pad);
  if (cityDone.includes(pad)) { spread(tot, hexByProv[pad] || []); continue; }
  if (rest > 0) spread(rest, restHex);
}
// 省级强度贴到每格（便于着色）
const rdIntHex = new Array(N).fill(null);
G.hexes.forEach((h, i) => { if (!h.land) return; const v = rdIntCity[h.city] ?? rdIntProv[h.prov]; rdIntHex[i] = v ?? null; });

// 发明专利授权（省级，2025）按 0.5·人口 + 0.5·科技点 摊分（15 个副省级城市用城市值）
const patHex = zeros();
for (const [ad, tot] of Object.entries(invGrant.prov)) {
  const pad = +ad;
  let rest = tot;
  const cs = Object.keys(invGrant.city).map(Number).filter((c) => C.cities[c]?.prov === pad);
  for (const c of cs) { spread2(patHex, invGrant.city[c], hexByCity[c] || []); rest -= invGrant.city[c]; }
  spread2(patHex, Math.max(rest, 0), (hexByProv[pad] || []).filter((i) => !cs.includes(G.hexes[i].city)));
}
function spread2(arr, total, hexes) {
  let sp = 0, ss = 0;
  for (const i of hexes) { sp += popHex ? (popHex[i] || 0) : G.hexes[i].land; ss += H.pts[i]; }
  for (const i of hexes) {
    const a = sp > 0 ? (popHex ? (popHex[i] || 0) : G.hexes[i].land) / sp : 0;
    const b = ss > 0 ? H.pts[i] / ss : a;
    arr[i] += total * (0.5 * a + 0.5 * b);
  }
}

// 科技产出（Civ Science）建议值：科技点 + R&D 每 10 亿元 1 点（对数压缩后由合并阶段决定，这里给原始与建议）
const sciHex = new Array(N).fill(null);
for (let i = 0; i < N; i++) {
  if (!G.hexes[i].land) continue;
  sciHex[i] = H.pts[i] + rdHex[i] / 10; // rdHex 单位：亿元 → 每 10 亿元 1 点
}

const landNull = (arr) => Array.from(arr, (v, i) => (G.hexes[i].land ? v : null));
const round = (arr, d = 3) => roundArr(landNull(arr), d);
const intArr = (arr) => Array.from(arr, (v, i) => (G.hexes[i].land ? Math.round(v) : null));

// ---------------- 9. 县 / 市 / 省 表格列 ----------------
const colFrom = (agg, field, opts = {}) => {
  const out = {};
  const keys = opts.keys || Object.keys(agg);
  for (const k of keys) { const v = agg[k]?.[field] || 0; if (v || opts.zero) out[k] = opts.round ? +v.toFixed(2) : v; }
  return out;
};
const allCounties = Object.keys(C.byAdcode).filter((k) => !C.byAdcode[k].noStats);
const statCities = Object.keys(C.cities).filter((k) => ![710000, 810000, 820000].includes(+k));
const provAgg = {};
for (const [cad, v] of Object.entries(cityAgg)) { const p = C.cities[cad]?.prov; if (!p) continue; for (const [f, x] of Object.entries(v)) add(provAgg, p, f, x); }
const statProvs = [...new Set(Object.values(C.byAdcode).map((u) => u.prov))].filter((p) => ![710000, 810000, 820000].includes(p));

// 市级 R&D 摊分值汇总（模型）
const rdCityModel = {};
G.hexes.forEach((h, i) => { if (h.land && rdHex[i]) rdCityModel[h.city] = (rdCityModel[h.city] || 0) + rdHex[i]; });
for (const k of Object.keys(rdCityModel)) rdCityModel[k] = +rdCityModel[k].toPrecision(4);

// ---------------- 10. 奇观与城区建议 ----------------
const topNI = universities.filter((u) => u.niShare2025).sort((a, b) => b.niShare2025 - a.niShare2025).slice(0, 10);
const campusCities = Object.entries(cityAgg).map(([cad, v]) => ({ cad: +cad, name: C.cities[cad]?.name, pts: v.pts || 0, univ: v.univ || 0, dfc: v.dfc || 0, ni: v.ni || 0, keyLab: v.keyLab || 0, cas: v.cas || 0 }))
  .sort((a, b) => b.pts - a.pts);

// ---------------- 11. 点要素 ----------------
const r4 = (x) => +(+x).toFixed(4);
const points = [];
for (const u of universities) points.push({
  kind: 'university', name: u.name, lon: r4(u.lon), lat: r4(u.lat), hex: u.hex,
  props: Object.fromEntries(Object.entries({ code: u.code, level: u.level, dept: u.dept, loc: u.loc, county: u.county, private: u.private || undefined, is985: u.is985 || undefined, is211: u.is211 || undefined, dfc: u.isDfc || undefined, dfcDisciplines: u.dfcDisciplines ?? undefined, bcurRank: u.bcurRank ?? undefined, bcurScore: u.bcurScore ?? undefined, bcurResearch: u.bcurResearch ?? undefined, niShare2025: u.niShare2025 ?? undefined, geo: u.method, geoRef: u.ref || undefined }).filter(([, v]) => v !== undefined)),
});
for (const c of casInst) points.push({ kind: 'cas_institute', name: c.name, lon: r4(c.lon), lat: r4(c.lat), hex: c.hex, props: { county: c.county, geo: c.method, geoRef: c.ref || undefined } });
for (const f of facilities) points.push({ kind: 'big_science', name: f.name, lon: r4(f.lon), lat: r4(f.lat), hex: f.hex, props: { type: f.kind, host: f.host, county: f.county, geo: f.method, geoRef: f.ref || undefined, src: f.src } });
for (const l of natLabs) points.push({ kind: 'national_lab', name: l.name, lon: r4(l.lon), lat: r4(l.lat), hex: l.hex, props: { field: l.field, loc: l.loc, year: l.year, county: l.county ?? undefined, geo: l.method } });
for (const l of keyLabs) points.push({ kind: 'key_lab', name: l.name, lon: r4(l.lon), lat: r4(l.lat), hex: l.hex, props: { field: l.field, hosts: l.hosts.join('、'), dept: l.dept, county: l.county, geo: l.method } });
for (const u of topNI) points.push({ kind: 'wonder', name: u.name, lon: r4(u.lon), lat: r4(u.lat), hex: u.hex, props: { rule: 'Nature Index 2026 Research Leaders（中国学术机构，Share 2025）前 10', niShare2025: u.niShare2025, niPos: u.niPos } });

// ---------------- 12. 写图层 ----------------
const SRC = [
  { name: '全国高等学校名单（截至2026年6月17日）附件1 全国普通高等学校名单', publisher: '教育部', url: 'http://www.moe.gov.cn/jyb_xxgk/s5743/s5744/202606/t20260618_1441074.html', license: '政府公开信息', retrieved: TODAY },
  { name: 'Wikidata SPARQL（高校/中科院/大科学装置坐标 P625、P159）', publisher: 'Wikimedia', url: 'https://query.wikidata.org/', license: 'CC0', retrieved: TODAY },
  { name: 'OpenStreetMap amenity=university|college（Overpass API）', publisher: 'OpenStreetMap contributors', url: 'https://overpass-api.de/', license: 'ODbL 1.0', retrieved: TODAY },
  { name: 'Nominatim 地理编码（仅补 Wikidata/OSM 未命中的高校）', publisher: 'OpenStreetMap Foundation', url: 'https://nominatim.openstreetmap.org/', license: 'ODbL 1.0', retrieved: TODAY },
  { name: '985工程 / 211工程 / 世界一流大学和一流学科（第二轮名单转录）', publisher: '维基百科（原始：教育部 2022-02 公布）', url: 'https://zh.wikipedia.org/wiki/世界一流大学和一流学科', license: 'CC BY-SA 4.0', retrieved: TODAY },
  { name: '软科中国大学排名 BCUR 2026（主榜，含「科学研究」指标得分）', publisher: '软科 ShanghaiRanking', url: 'https://www.shanghairanking.cn/rankings/bcur/2026', license: '公开网页，引用注明出处', retrieved: TODAY },
  { name: 'Nature Index 2026 Research Leaders — Leading academic institutions, China（Share 2025）', publisher: 'Springer Nature', url: 'https://www.nature.com/nature-index/research-leaders/2026/institution/academic/all/countries-China', license: '公开网页，引用注明出处', retrieved: TODAY },
  { name: '中国科学院 机构设置（院属单位）', publisher: '中国科学院', url: 'https://www.cas.cn/zz/', license: '政府公开信息', retrieved: TODAY },
  { name: '中华人民共和国国家重大科技基础设施列表 / 国家实验室列表 / 全国重点实验室', publisher: '维基百科', url: 'https://zh.wikipedia.org/wiki/全国重点实验室', license: 'CC BY-SA 4.0', retrieved: TODAY },
  { name: '2025年全国科技经费投入统计公报（附表：分地区 R&D 经费）', publisher: '国家统计局、科学技术部、财政部', url: 'https://www.stats.gov.cn/sj/zxfb/202610/t20261016_1965512.html', license: '政府公开信息', retrieved: TODAY },
  { name: '2025年知识产权统计年报（2-2、2-5、1-3、3-2 分地区发明专利）', publisher: '国家知识产权局', url: 'https://www.cnipa.gov.cn/tjxx/jianbao/year2025/indexy.html', license: '政府公开信息', retrieved: TODAY },
  { name: '2025年广东省科技经费投入统计公报（附表2 各地市 R&D 经费）', publisher: '广东省统计局、科学技术厅、财政厅', url: 'http://stats.gd.gov.cn/tjgb/content/post_4976133.html', license: '政府公开信息', retrieved: TODAY },
  { name: '人口图层 pop（用作 R&D/专利摊分权重之一）', publisher: 'chinaciv population 图层', url: 'data/layers/population.json', license: '见 sources/population.md', retrieved: TODAY },
];

const layer = {
  id: 'science', title: '教育与科技', year: '2025–2026',
  sources: SRC,
  hex: {
    science: { label: '科技产出（建议）', unit: '点', desc: '科技点（机构加权）+ 摊分 R&D 每 10 亿元 1 点。机构权重：本科 2、专科 0.5、双一流 +8、Nature Index Share×0.05、中科院院属单位 6、全国重点实验室 4、国家实验室 15、大科学装置 10。', values: round(sciHex) },
    sciencePoints: { label: '科研机构加权点', unit: '点', desc: '只含机构点（不含 R&D 摊分），权重同上', values: round(H.pts) },
    univCount: { label: '普通高校数', unit: '所', desc: '教育部 2026 名单，按学校坐标落格', values: intArr(H.univ) },
    univUndergrad: { label: '本科高校数', unit: '所', desc: '教育部名单「办学层次=本科」', values: intArr(H.univUG) },
    univVocational: { label: '高职（专科）院校数', unit: '所', desc: '教育部名单「办学层次=专科」', values: intArr(H.univVoc) },
    univDoubleFirst: { label: '双一流高校数', unit: '所', desc: '第二轮双一流建设高校（2022）', values: intArr(H.univDfc) },
    univ985: { label: '985 高校数', unit: '所', desc: '维基百科 985 工程列表（39 所）', values: intArr(H.univ985) },
    univ211: { label: '211 高校数', unit: '所', desc: '维基百科 211 工程列表（不含军队院校）', values: intArr(H.univ211) },
    natureIndexShare: { label: 'Nature Index 份额', unit: 'Share', desc: 'Nature Index 2026 Research Leaders，中国学术机构 Share 2025，按学校坐标落格', values: round(H.ni) },
    casInstitutes: { label: '中科院院属单位数', unit: '个', desc: '中科院官网机构设置「研究单位」', values: intArr(H.cas) },
    keyLabs: { label: '全国重点实验室数', unit: '个', desc: '维基百科全国重点实验室表，按第一依托单位定位', values: intArr(H.keyLab) },
    nationalLabs: { label: '国家实验室数', unit: '个', desc: '维基百科国家实验室列表，定位到所在城市中心', values: intArr(H.natLab) },
    bigScience: { label: '大科学装置数', unit: '个', desc: '国家重大科技基础设施（人工整理，坐标来自 Wikidata）', values: intArr(H.bigSci) },
    rdModel: { label: 'R&D 经费（摊分估计）', unit: '亿元', desc: '2025 年省级（广东为地市级）R&D 经费按 0.5·人口份额 + 0.5·科研机构点份额摊到格子；模型估计，非统计值', values: round(rdHex) },
    rdIntensity: { label: 'R&D 投入强度（所在省/市）', unit: '%', desc: '2025 年；广东各地市与 4 个直辖市用本级值，其余省份用省级值', values: rdIntHex },
    inventionGrantsModel: { label: '发明专利授权（摊分估计）', unit: '件', desc: '2025 年国内发明专利授权量（省级，15 个副省级城市用城市值）按 0.5·人口 + 0.5·科研机构点摊分；模型估计', values: round(patHex) },
  },
  county: {
    univCount: { label: '普通高校数', unit: '所', values: colFrom(countyAgg, 'univ', { keys: allCounties, zero: true }) },
    univUndergrad: { label: '本科高校数', unit: '所', values: colFrom(countyAgg, 'ug', { keys: allCounties }) },
    univVocational: { label: '高职（专科）院校数', unit: '所', values: colFrom(countyAgg, 'voc', { keys: allCounties }) },
    univPrivate: { label: '民办高校数', unit: '所', values: colFrom(countyAgg, 'priv', { keys: allCounties }) },
    univDoubleFirst: { label: '双一流高校数', unit: '所', values: colFrom(countyAgg, 'dfc', { keys: allCounties }) },
    natureIndexShare: { label: 'Nature Index 份额', unit: 'Share', values: colFrom(countyAgg, 'ni', { keys: allCounties, round: true }) },
    casInstitutes: { label: '中科院院属单位数', unit: '个', values: colFrom(countyAgg, 'cas', { keys: allCounties }) },
    keyLabs: { label: '全国重点实验室数', unit: '个', values: colFrom(countyAgg, 'keyLab', { keys: allCounties }) },
    bigScience: { label: '大科学装置数', unit: '个', values: colFrom(countyAgg, 'bigSci', { keys: allCounties }) },
    sciencePoints: { label: '科研机构加权点', unit: '点', values: colFrom(countyAgg, 'pts', { keys: allCounties, round: true }) },
  },
  city: {
    univCount: { label: '普通高校数', unit: '所', values: colFrom(cityAgg, 'univ', { keys: statCities, zero: true }) },
    univUndergrad: { label: '本科高校数', unit: '所', values: colFrom(cityAgg, 'ug', { keys: statCities, zero: true }) },
    univVocational: { label: '高职（专科）院校数', unit: '所', values: colFrom(cityAgg, 'voc', { keys: statCities, zero: true }) },
    univDoubleFirst: { label: '双一流高校数', unit: '所', values: colFrom(cityAgg, 'dfc', { keys: statCities }) },
    univ985: { label: '985 高校数', unit: '所', values: colFrom(cityAgg, 'u985', { keys: statCities }) },
    univ211: { label: '211 高校数', unit: '所', values: colFrom(cityAgg, 'u211', { keys: statCities }) },
    natureIndexShare: { label: 'Nature Index 份额', unit: 'Share', values: colFrom(cityAgg, 'ni', { keys: statCities, round: true }) },
    casInstitutes: { label: '中科院院属单位数', unit: '个', values: colFrom(cityAgg, 'cas', { keys: statCities }) },
    keyLabs: { label: '全国重点实验室数', unit: '个', values: colFrom(cityAgg, 'keyLab', { keys: statCities }) },
    nationalLabs: { label: '国家实验室数', unit: '个', values: colFrom(cityAgg, 'natLab', { keys: statCities }) },
    bigScience: { label: '大科学装置数', unit: '个', values: colFrom(cityAgg, 'bigSci', { keys: statCities }) },
    sciencePoints: { label: '科研机构加权点', unit: '点', values: colFrom(cityAgg, 'pts', { keys: statCities, round: true }) },
    rd2025: { label: 'R&D 经费（统计值）', unit: '亿元', desc: '广东省 2025 公报附表 2；直辖市取全国公报', values: rdCity },
    rdIntensity2025: { label: 'R&D 投入强度（统计值）', unit: '%', values: rdIntCity },
    rdModel2025: { label: 'R&D 经费（摊分估计）', unit: '亿元', desc: '格子摊分值按市汇总；广东/直辖市等于统计值', values: rdCityModel },
    inventionGrants2025: { label: '国内发明专利授权量', unit: '件', desc: '国家知识产权局 2025 年报 表2-2，15 个副省级城市', values: invGrant.city },
    inventionGrantsUniv2025: { label: '高校发明专利授权量', unit: '件', desc: '表2-5，15 个副省级城市', values: invGrantUniv.city },
    inventionApps2025: { label: '国内发明专利申请量', unit: '件', desc: '表1-3，15 个副省级城市', values: invApp.city },
    inventionInForce2025: { label: '有效发明专利量', unit: '件', desc: '表3-2，15 个副省级城市（2025 年底）', values: invForce.city },
  },
  province: {
    rd2025: { label: 'R&D 经费', unit: '亿元', desc: '2025年全国科技经费投入统计公报', values: rdProv },
    rdIntensity2025: { label: 'R&D 投入强度', unit: '%', values: rdIntProv },
    inventionGrants2025: { label: '国内发明专利授权量', unit: '件', values: invGrant.prov },
    inventionGrantsUniv2025: { label: '高校发明专利授权量', unit: '件', values: invGrantUniv.prov },
    inventionGrantsInst2025: { label: '科研机构发明专利授权量', unit: '件', values: invGrantInst.prov },
    inventionGrantsEnt2025: { label: '企业发明专利授权量', unit: '件', values: invGrantEnt.prov },
    inventionApps2025: { label: '国内发明专利申请量', unit: '件', values: invApp.prov },
    inventionInForce2025: { label: '有效发明专利量', unit: '件', values: invForce.prov },
    univCount: { label: '普通高校数（按坐标汇总）', unit: '所', values: colFrom(provAgg, 'univ', { keys: statProvs.map(String), zero: true }) },
    univDoubleFirst: { label: '双一流高校数', unit: '所', values: colFrom(provAgg, 'dfc', { keys: statProvs.map(String) }) },
    keyLabs: { label: '全国重点实验室数', unit: '个', values: colFrom(provAgg, 'keyLab', { keys: statProvs.map(String) }) },
  },
  points,
  civ: {
    yield: 'Science = sciencePoints + rdModel/10（每 10 亿元 R&D 1 点）；合并阶段可做 log 压缩',
    campusDistrict: '城市拥有 ≥1 所双一流高校，或 ≥5 所本科高校，或 ≥1 个中科院院属单位/全国重点实验室 → 学院（Campus）城区；按 sciencePoints 排名决定城区等级',
    campusCitiesTop: campusCities.slice(0, 20).map((c) => ({ city: c.cad, name: c.name, sciencePoints: +c.pts.toFixed(1), univ: c.univ, dfc: c.dfc, cas: c.cas, keyLabs: c.keyLab, natureIndexShare: +c.ni.toFixed(1) })),
    wonders: {
      rule: '科研奇观 = Nature Index 2026 Research Leaders 中国学术机构 Share 2025 前 10 名；大科学装置（FAST、中国散裂中子源、EAST、LHAASO 等）作为「伟大工程」类奇观候选（全部收录，points.kind=big_science）',
      universities: topNI.map((u) => ({ name: u.name, city: C.cities[u.city]?.name, niShare2025: u.niShare2025, niPos: u.niPos, bcurRank: u.bcurRank })),
    },
    greatPeople: '大科学家可按全国重点实验室/中科院院属单位所在城市生成',
  },
  meta: { geocode: geoStats, keyLabGeocode: klStats, counts: { universities: universities.length, casInstitutes: casInst.length, facilities: facilities.length, nationalLabs: natLabs.length, keyLabs: keyLabs.length } },
};
const file = writeLayer('science', layer);
fs.writeFileSync(path.join(RAW, 'gaps.json'), JSON.stringify(gaps, null, 1));
log('wrote', file, (fs.statSync(file).size / 1e6).toFixed(2), 'MB; points', points.length, 'gaps', gaps.length);
