// science 领域：教育部高校名单读取 + 地理编码（Wikidata → OSM → Nominatim → 城市中心兜底）
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';
import { loadCounties, hexOfLonLat, loadGrid } from '../lib/grid.mjs';
import { rawPath, RAW, parsePoint } from './science-util.mjs';

export const MOE_XLS_NAME = 'W020260618416094865984.xls';

export function readMoeList() {
  const w = XLSX.read(fs.readFileSync(rawPath(MOE_XLS_NAME)));
  const r = XLSX.utils.sheet_to_json(w.Sheets[w.SheetNames[0]], { header: 1 });
  const out = []; let prov = null;
  for (const x of r) {
    if (typeof x[0] === 'string' && /（\d+所）/.test(x[0])) { prov = x[0].replace(/（.*$/, '').trim(); continue; }
    if (typeof x[0] !== 'number') continue;
    out.push({ seq: x[0], name: String(x[1]).trim(), code: String(x[2]).trim(), dept: String(x[3] || '').trim(), loc: String(x[4]).trim(), level: String(x[5] || '').trim(), note: String(x[6] || '').trim(), prov });
  }
  return out;
}

// ---------- 行政区解析 ----------
const C = loadCounties();
const provByName = {};
for (const u of Object.values(C.byAdcode)) provByName[u.provName] = u.prov;
const stripSuffix = (s) => s.replace(/(特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|省|市)$/, '');
export function provCode(name) {
  if (provByName[name]) return provByName[name];
  for (const [k, v] of Object.entries(provByName)) if (stripSuffix(k) === stripSuffix(name)) return v;
  return null;
}
// 返回 {city, county|null}
export function resolveLoc(loc, prov, allProv = true) {
  const cities = Object.values(C.cities).filter((c) => c.prov === prov);
  if (cities.length === 1 && cities[0].kind === 'municipality') return { city: cities[0].adcode };
  let c = cities.find((x) => x.name === loc);
  const base = loc.replace(/(市|州|地区|盟|县)$/, '');
  if (!c) c = cities.find((x) => x.name.startsWith(base));
  if (c) return { city: c.adcode };
  // 县级市（如 昆山市）
  const cty = Object.values(C.byAdcode).find((u) => u.prov === prov && (u.name === loc || u.name.startsWith(base)));
  if (cty) return { city: cty.city, county: cty.adcode };
  // 跨省办学（如 河北工业大学 在天津、西藏民族大学 在咸阳）：全国范围再找一次
  if (!allProv) return null;
  const c2 = Object.values(C.cities).find((x) => x.name === loc) || Object.values(C.cities).find((x) => x.name.startsWith(base) && base.length >= 2);
  if (c2) return { city: c2.adcode, crossProv: true };
  return null;
}
// 城市“中心”兜底：与城市同名的县级单位（如 恩施州→恩施市），否则按 1/面积 加权的县中心均值（偏向城区小区县）
// 结果用 adminOf 复核：落在海上/他市时，改用本市面积最小且中心点确在本市内的区县（通常是主城区）。
// 返回 {lon, lat, county|null, checked}；checked=false 表示没有边界可复核（如部分兵团城市）
export function cityCenterInfo(cityAd, countyAd) {
  if (countyAd) { const u = C.byAdcode[countyAd]; return { lon: u.lon, lat: u.lat, county: countyAd, checked: true }; }
  const us = Object.values(C.byAdcode).filter((u) => u.city === cityAd);
  const cn = C.cities[cityAd]?.name || '';
  const base = cn.replace(/(市|地区|盟)$/, '').replace(/(藏族|回族|蒙古族|哈萨克|柯尔克孜|朝鲜族|土家族|苗族|布依族|侗族|彝族|白族|哈尼族|壮族|傣族|景颇族|傈僳族|羌族|蒙古|自治州|州)+$/g, '');
  const ok = (lon, lat) => { const a = adminOf(lon, lat); return a && a.city === cityAd ? a : null; };
  const seat = us.find((u) => base.length >= 2 && u.name.startsWith(base) && /市$/.test(u.name));
  if (seat) { const a = ok(seat.lon, seat.lat); if (a) return { lon: seat.lon, lat: seat.lat, county: a.county ?? seat.adcode, checked: true }; }
  let sw = 0, x = 0, y = 0;
  for (const u of us) { const w = 1 / Math.max(u.areaKm2, 1); sw += w; x += u.lon * w; y += u.lat * w; }
  if (sw) { const a = ok(x / sw, y / sw); if (a) return { lon: x / sw, lat: y / sw, county: a.county, checked: true }; }
  for (const u of [...us].sort((p, q) => p.areaKm2 - q.areaKm2)) { const a = ok(u.lon, u.lat); if (a) return { lon: u.lon, lat: u.lat, county: a.county ?? u.adcode, checked: true }; }
  if (seat) return { lon: seat.lon, lat: seat.lat, county: seat.adcode, checked: false };
  return sw ? { lon: x / sw, lat: y / sw, county: null, checked: false } : null;
}
export function cityCenter(cityAd, countyAd) {
  const r = cityCenterInfo(cityAd, countyAd);
  return r ? [r.lon, r.lat] : null;
}

// ---------- 候选坐标 ----------
export function loadWikidataUniv() {
  const m = new Map(); // name -> [{item, lon, lat, en}]
  const dir = path.join(RAW, 'wikidata');
  for (const f of fs.readdirSync(dir).filter((f) => f.startsWith('univ-'))) {
    for (const b of JSON.parse(fs.readFileSync(path.join(dir, f))).results.bindings) {
      const p = parsePoint(b.coord.value); if (!p) continue;
      const n = b.name.value;
      if (!m.has(n)) m.set(n, []);
      const arr = m.get(n);
      if (!arr.some((a) => a.item === b.item.value)) arr.push({ item: b.item.value, lon: p[0], lat: p[1], en: b.en?.value || null });
    }
  }
  return m;
}
export function loadOsmUniv() {
  const o = JSON.parse(fs.readFileSync(rawPath('osm_univ.json')));
  const exact = new Map(); const all = [];
  for (const e of o.elements) {
    const lon = e.lon ?? e.center?.lon, lat = e.lat ?? e.center?.lat; if (lon == null) continue;
    const ns = new Set(['name', 'name:zh', 'name:zh-Hans', 'official_name', 'alt_name'].map((k) => e.tags[k]?.trim()).filter(Boolean));
    const rec = { id: e.type + '/' + e.id, lon, lat, names: [...ns] };
    all.push(rec);
    for (const n of ns) { if (!exact.has(n)) exact.set(n, []); exact.get(n).push(rec); }
  }
  return { exact, all };
}
export function loadNominatim() {
  const f = rawPath('nominatim.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
}

const G = loadGrid();
// ---------- 精确的点所在行政区（平面射线法，DataV 边界；hex 只有 25 km 粗分辨率，不能用来判断市/县归属） ----------
const BDIR = path.join(path.dirname(RAW), 'boundaries');
const bCache = new Map();
function feats(ad) {
  if (bCache.has(ad)) return bCache.get(ad);
  const f = path.join(BDIR, ad + '_full.json');
  const v = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).features.map((ft) => ({ ad: ft.properties.adcode, polys: ft.geometry.type === 'Polygon' ? [ft.geometry.coordinates] : ft.geometry.coordinates, bbox: bboxOf(ft.geometry) })) : null;
  bCache.set(ad, v);
  return v;
}
function bboxOf(g) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  for (const p of polys) for (const [x, y] of p[0]) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y; }
  return [a, b, c, d];
}
function inRing(x, y, ring) {
  let ins = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
function inFeat(ft, x, y) {
  const [a, b, c, d] = ft.bbox; if (x < a || x > c || y < b || y > d) return false;
  for (const p of ft.polys) { if (inRing(x, y, p[0]) && !p.slice(1).some((h) => inRing(x, y, h))) return true; }
  return false;
}
// 返回 {prov, city, county}（找不到返回 null）
export function adminOf(lon, lat) {
  const provs = feats(100000) || [];
  const P = provs.find((ft) => inFeat(ft, lon, lat));
  if (!P) return null;
  const cityF = feats(P.ad);
  if (!cityF) return { prov: P.ad, city: P.ad, county: null };
  const Cf = cityF.find((ft) => inFeat(ft, lon, lat));
  if (!Cf) return { prov: P.ad, city: null, county: null };
  // 直辖市的 _full 直接是区县
  if (C.cities[P.ad]?.kind === 'municipality') return { prov: P.ad, city: P.ad, county: Cf.ad };
  const cf = feats(Cf.ad);
  const K = cf ? cf.find((ft) => inFeat(ft, lon, lat)) : null;
  let county = K ? K.ad : null;
  if (!county && C.byAdcode[Cf.ad]) county = Cf.ad; // 不设区的地级市 / 省直辖县
  const cityAd = C.byAdcode[Cf.ad]?.city ?? Cf.ad;
  return { prov: P.ad, city: C.cities[cityAd] ? cityAd : Cf.ad, county };
}
export function hexInfo(lon, lat) {
  const h = hexOfLonLat(lon, lat);
  if (h < 0) return null;
  const a = adminOf(lon, lat);
  return { hex: h, ...G.hexes[h], ...(a || { prov: null, city: null, county: null }) };
}

// 校区名：“XX大学(YY校区)” “XX大学YY校区” “XX大学 东校区”
const campusRe = /^[\s(（·\-—]*[^()（）]{0,12}(校区|分校区|校本部|主校区|本部|新校区|老校区)[)）]?$/;

// Nominatim 是模糊搜索：只接受首段名称以校名开头、且不是道路/车站/住宅等的结果
export function nominatimOk(arr, name) {
  return (arr || []).filter((x) => {
    const dn0 = String(x.display_name || '').split(',')[0].trim();
    if (!dn0.startsWith(name)) return false;
    const rest = dn0.slice(name.length);
    if (rest && !campusRe.test(rest) && !/^[(（].*[)）]$/.test(rest)) return false;
    return !['highway', 'railway', 'public_transport'].includes(x.category) && !/residential|construction|commercial/.test(x.type);
  });
}
// 给一所学校选坐标，返回 {lon,lat,method,ref,hex}
export function geocodeUniv(u, wd, osm, nomi) {
  const prov = provCode(u.prov);
  const loc = resolveLoc(u.loc, prov);
  const inCity = (lon, lat) => { const h = hexInfo(lon, lat); return h && loc && h.city === loc.city; };
  const locProv = loc ? C.cities[loc.city]?.prov ?? prov : prov;
  const inProv = (lon, lat) => { const h = hexInfo(lon, lat); return h && h.prov === locProv; };
  const pick = (cands) => cands.find((c) => inCity(c.lon, c.lat)) || cands.find((c) => inProv(c.lon, c.lat)) || null;
  const tryList = [];
  const w = wd.get(u.name); if (w) tryList.push(['wikidata', w.map((x) => ({ ...x, ref: x.item }))]);
  const o = osm.exact.get(u.name); if (o) tryList.push(['osm', o.map((x) => ({ ...x, ref: 'https://www.openstreetmap.org/' + x.id }))]);
  const op = osm.all.filter((x) => x.names.some((n) => n.startsWith(u.name) && campusRe.test(n.slice(u.name.length))));
  if (op.length) tryList.push(['osm-campus', op.map((x) => ({ ...x, ref: 'https://www.openstreetmap.org/' + x.id }))]);
  const nm = nominatimOk(nomi[u.name], u.name); if (nm && nm.length) tryList.push(['nominatim', nm.map((x) => ({ lon: +x.lon, lat: +x.lat, ref: `https://www.openstreetmap.org/${x.osm_type}/${x.osm_id}` }))]);
  // 先找落在所在城市内的，再退到省内
  for (const [m, cands] of tryList) { const c = cands.find((c) => inCity(c.lon, c.lat)); if (c) return { lon: c.lon, lat: c.lat, method: m, ref: c.ref, prov, city: loc?.city }; }
  for (const [m, cands] of tryList) { const c = cands.find((c) => inProv(c.lon, c.lat)); if (c) return { lon: c.lon, lat: c.lat, method: m + '-otherCity', ref: c.ref, prov, city: loc?.city }; }
  if (!loc) return { lon: null, lat: null, method: 'unresolved', prov };
  const cc = cityCenterInfo(loc.city, loc.county);
  // 兜底点的市/县归属取自教育部「所在地」解析结果，而不是坐标反查
  return { lon: cc.lon, lat: cc.lat, method: 'cityCentroid', ref: null, prov, city: loc.city, fallbackAdmin: { city: loc.city, county: cc.county } };
}
