// 信仰领域 · 第 3 步：合并 OSM / Wikidata / 维基百科名录 / 省级调查估计 → data/layers/religion.json
// 只读缓存（先运行 religion-osm.mjs、religion-fetch-osm.mjs、religion-fetch-wiki.mjs）。
// 另读：raw/boundaries/*.json（县级多边形，做点落县）、data/layers/population.json（人口，做信众估计的权重）。
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
// 平面射线法判点（DataV 部分多边形环向与 d3 球面约定相反，d3.geoContains 会把它当成“补集”，故不用）
function ringHas(ring, x, y) {
  let ins = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
function geoContains(f, [x, y]) {
  const gm = f.geometry; const polysG = gm.type === 'Polygon' ? [gm.coordinates] : gm.coordinates;
  for (const p of polysG) { if (!ringHas(p[0], x, y)) continue; let hole = false; for (let k = 1; k < p.length; k++) if (ringHas(p[k], x, y)) { hole = true; break; } if (!hole) return true; }
  return false;
}
function geoBounds(f) {
  let w = 180, s = 90, e = -180, n = -90;
  const gm = f.geometry; const polysG = gm.type === 'Polygon' ? [gm.coordinates] : gm.coordinates;
  for (const p of polysG) for (const [x, y] of p[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  return [[w, s], [e, n]];
}
import { ROOT, loadGrid, loadCounties, hexOfLonLat, landHexOfLonLat, neighbors, writeLayer, roundArr } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/religion');
const TODAY = '2026-11-26';
const g = loadGrid();
const C = loadCounties();
const N = g.hexes.length;
const rd = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// ---------------- 传统分类 ----------------
export const TRAD = ['buddhist', 'tibetan', 'theravada', 'taoist', 'folk', 'muslim', 'catholic', 'christian', 'other', 'unknown'];
const TRAD_LABEL = {
  buddhist: '汉传佛教/未注明宗派的佛教', tibetan: '藏传佛教（含苯教）', theravada: '南传上座部佛教', taoist: '道教',
  folk: '民间信仰·儒·祖先祠庙', muslim: '伊斯兰教', catholic: '天主教', christian: '基督教新教/东正教等', other: '其他（印度教、神道、犹太教、多信仰等）', unknown: '未能判别',
};
const TIB_DEN = /tibet|vajra|gelug|nyingma|kagyu|sakya|jonang|宁玛|格鲁|噶举|萨迦|bon/i;
const TIB_SCRIPT = /[ༀ-࿿]/;
function classifyOSM(t) {
  const rel = (t.religion || '').toLowerCase(), den = (t.denomination || '').toLowerCase();
  const name = [t.name, t['name:zh'], t['name:zh-Hans'], t['name:en']].filter(Boolean).join(' ');
  if (rel.startsWith('buddhist') || rel === 'bon') {
    if (rel === 'bon' || TIB_DEN.test(den) || t['name:bo'] || TIB_SCRIPT.test(name)) return 'tibetan';
    if (/theravada|上座/.test(den)) return 'theravada';
    return 'buddhist';
  }
  if (rel === 'taoist') return 'taoist';
  if (['chinese_folk', 'confucian', 'ancestor', 'benzhu', 'tuzhu', 'animist', 'shamanic', 'shamanism', 'folk', 'mazu'].includes(rel)) return 'folk';
  if (rel === 'muslim' || rel === 'islam') return 'muslim';
  if (rel === 'christian') {
    if (/catholic/.test(den)) return 'catholic';
    return 'christian';
  }
  if (rel && rel !== 'none' && rel !== 'unknown') return 'other';
  // 无 religion 标签：按建筑类型与名称关键词判别
  // 简繁体与英文关键词都要覆盖（港澳台及部分大陆数据用繁体或英文）
  if (t.building === 'mosque' || /清真|礼拜寺|禮拜寺|拱北|伊斯兰|伊斯蘭|mosque|masjid|جامە|مەسچىت/i.test(name)) return 'muslim';
  if (/天主|圣母|聖母|catholic|cathedral|iglesia/i.test(name)) return 'catholic';
  if (['church', 'cathedral', 'chapel'].includes(t.building) || /教堂|基督|福音|礼拜堂|禮拜堂|聚会点|聚會所|church|chapel|iglisia/i.test(name)) return 'christian';
  if (/[֐-׿]/.test(name)) return 'other'; // 希伯来文：犹太会堂
  if (TIB_SCRIPT.test(name) || t['name:bo'] || /tibet|gompa|karmapa|milarepa|chorten|prayer flag|贡巴|玛尼堆|嘛呢/i.test(name)) return 'tibetan';
  if (/天后|妈祖|媽祖|关帝|關帝|关公|關公|城隍|土地|福德|龙王|龍王|娘娘|文庙|文廟|孔庙|孔廟|祠|財神|财神|药王|藥王|山神|岳庙|嶽廟|三圣|三聖|大王|北帝|洪聖|洪圣|水仙|水僊|王爺|王爷|千歲|社壇|井神|石敢当|shrine/i.test(name)) return 'folk';
  if (/寺|庵|禅|禪|佛|塔院|精舍|菩萨|菩薩|观音|觀音|罗汉|羅漢|stupa|monastery|vihara|buddh/i.test(name)) return 'buddhist';
  if (/观$|觀$|道观|道觀|道院|宫$|宮$|真武|玄帝|玉皇|三清|老君|吕祖|呂祖|祖師|祖师|太清|taoist/i.test(name)) return 'taoist';
  if (/庙|廟|殿|堂|宫|宮|temple/i.test(name)) return 'folk';
  if (t.building === 'temple' || t.building === 'shrine') return 'unknown';
  return 'unknown';
}
const WD_TRAD = {
  buddhist_temple: 'buddhist', tibetan_monastery: 'tibetan', vihara: 'buddhist', taoist_temple: 'taoist', chinese_temple: 'folk',
  confucius_temple: 'folk', mosque: 'muslim', church: 'christian', cathedral: 'catholic', catholic_cathedral: 'catholic',
};
const PRIORITY = ['tibetan', 'theravada', 'taoist', 'confucius', 'muslim', 'catholic', 'christian', 'folk', 'buddhist'];

// ---------------- 县级多边形（点落县） ----------------
const polys = [];
{
  const seen = new Set();
  const dir = path.join(ROOT, 'raw/boundaries');
  for (const fn of fs.readdirSync(dir)) {
    if (!fn.endsWith('.json')) continue;
    let j; try { j = rd(path.join(dir, fn)); } catch { continue; }
    for (const f of j.features || []) {
      const ad = String(f.properties?.adcode);
      if (!C.byAdcode[ad] || seen.has(ad) || !f.geometry) continue;
      seen.add(ad);
      polys.push({ ad, f, b: geoBounds(f) });
    }
  }
}
// 粗网格索引
const PIDX = new Map();
for (const p of polys) {
  const [[w, s], [e, n]] = p.b;
  for (let x = Math.floor(w); x <= Math.floor(e); x++) for (let y = Math.floor(s); y <= Math.floor(n); y++) {
    const k = x + ',' + y; if (!PIDX.has(k)) PIDX.set(k, []); PIDX.get(k).push(p);
  }
}
// 点 → {county, city, prov, hex}。港澳不在县表/县多边形里：落在港澳 hex 且在其范围框内时按 hex 归属。
let gapFill = 0;
const SAR_BOX = { 810000: [113.8, 22.13, 114.45, 22.57], 820000: [113.52, 22.1, 113.6, 22.22] };
function locate(lon, lat) {
  let h = hexOfLonLat(lon, lat);
  if (h < 0 || !g.hexes[h].land) h = landHexOfLonLat(lon, lat);
  let ad = countyOf(lon, lat);
  // 简化边界的缝隙：点所在 hex 完全是中国陆地（land≥0.99）时，用 hex 的主县兜底
  if (!ad && h >= 0 && g.hexes[h].land >= 0.99 && C.byAdcode[String(g.hexes[h].county)]) { ad = String(g.hexes[h].county); gapFill++; }
  if (ad) { const u = C.byAdcode[ad]; return { county: ad, city: String(u.city), prov: String(u.prov), hex: h }; }
  if (h >= 0) { const p = g.hexes[h].prov; const b = SAR_BOX[p]; if (b && lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]) return { county: null, city: String(p), prov: String(p), hex: h }; }
  return { county: null, city: null, prov: null, hex: h };
}
function countyOf(lon, lat) {
  const cand = PIDX.get(Math.floor(lon) + ',' + Math.floor(lat)) || [];
  for (const p of cand) {
    const [[w, s], [e, n]] = p.b;
    if (lon < w || lon > e || lat < s || lat > n) continue;
    if (geoContains(p.f, [lon, lat])) return p.ad;
  }
  return null;
}
console.log('county polygons', polys.length);

// ---------------- 1. OSM ----------------
const osmMetaLine = fs.readFileSync(path.join(RAW, 'osm_worship.ndjson'), 'utf8').split('\n', 1)[0];
const osmMeta = JSON.parse(osmMetaLine);
let osm = fs.readFileSync(path.join(RAW, 'osm_worship.ndjson'), 'utf8').trim().split('\n').slice(1).map(JSON.parse).filter((x) => x.t !== 'r');
osm.forEach((x) => { x.src = 'osm'; });
// 台湾：Overpass TSV
let twCount = 0;
{
  const dir = path.join(RAW, 'osm');
  if (fs.existsSync(dir)) for (const fn of fs.readdirSync(dir)) {
    const lines = fs.readFileSync(path.join(dir, fn), 'utf8').split('\n');
    const head = lines[0].split('\t').map((h) => h.replace(/^@/, '::').replace(/^::/, ''));
    for (const ln of lines.slice(1)) {
      if (!ln.trim()) continue;
      const v = ln.split('\t'); const o = {}; head.forEach((h, i) => { if (v[i]) o[h] = v[i]; });
      const lat = +o.lat, lon = +o.lon; if (!isFinite(lat) || !isFinite(lon)) continue;
      // 只取台湾（大陆部分以 PBF 为准）
      if (lat < 21.5 || lat > 26.5 || lon < 118 || lon > 124) continue;
      const tags = {}; for (const k of ['amenity', 'building', 'religion', 'denomination', 'name', 'name:zh', 'name:en', 'wikidata', 'historic', 'heritage']) if (o[k]) tags[k] = o[k];
      osm.push({ t: o.type === 'node' ? 'n' : 'w', id: +o.id, lon, lat, tags, src: 'overpass-tw', _tw: true });
    }
  }
}
// 去重：只有 building=* 而无 amenity 的要素，150 m 内已有场所则视为同一寺院的殿堂
const DEG = 0.0015;
const cellKey = (lon, lat) => Math.floor(lon / DEG) + ',' + Math.floor(lat / DEG);
const kept = []; const sp = new Map();
const near = (lon, lat, m) => {
  const cx = Math.floor(lon / DEG), cy = Math.floor(lat / DEG);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const k of sp.get((cx + dx) + ',' + (cy + dy)) || []) {
    const ddx = (k.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180), ddy = (k.lat - lat) * 110540;
    if (ddx * ddx + ddy * ddy < m * m) return k;
  }
  return null;
};
const addSp = (x) => { const k = cellKey(x.lon, x.lat); if (!sp.has(k)) sp.set(k, []); sp.get(k).push(x); };
const dedupKeyPrimary = new Set();
osm.sort((a, b) => (b.tags.amenity ? 1 : 0) - (a.tags.amenity ? 1 : 0));
let dupBuild = 0, dupTw = 0, junk = 0, dupName = 0;
// 同名去重：同一寺院常有 node + way 都带 amenity（或多个殿堂都标了寺名），150 m 内同名者只保留一个
const sameNameNear = (x, m) => { const nm = x.tags.name; if (!nm) return null; const cx = Math.floor(x.lon / DEG), cy = Math.floor(x.lat / DEG);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const k of sp.get((cx + dx) + ',' + (cy + dy)) || []) {
    if (k.tags.name !== nm) continue;
    const ddx = (k.lon - x.lon) * 111320 * Math.cos(x.lat * Math.PI / 180), ddy = (k.lat - x.lat) * 110540;
    if (ddx * ddx + ddy * ddy < m * m) return k;
  } return null; };
// 明显不是宗教场所的误标（幼儿园、公司、婚礼中心、牌坊、墓等）——仅在没有 religion 标签时剔除
const JUNK = /幼儿园|幼兒園|学校|學校|小学|中学|大学|公司|婚礼|婚禮|中心$|设计院|研究院|牌坊|墓$|墓道|安置点|酒店|宾馆|餐厅|小区|楼盘|乐居/;
for (const x of osm) {
  const key = x.t + x.id;
  if (dedupKeyPrimary.has(key)) { dupTw++; continue; }
  dedupKeyPrimary.add(key);
  if (!x.tags.amenity && near(x.lon, x.lat, 150)) { dupBuild++; continue; }
  { const d = sameNameNear(x, 150); if (d) { for (const k of ['wikidata', 'religion', 'denomination']) if (!d.tags[k] && x.tags[k]) d.tags[k] = x.tags[k]; dupName++; continue; } }
  const nm = x.tags.name || '';
  if (JUNK.test(nm)) { junk++; continue; }
  x.trad = classifyOSM(x.tags);
  kept.push(x); addSp(x);
}
console.log('osm raw', osm.length, 'kept', kept.length, 'building-dup', dupBuild, 'id-dup', dupTw, 'same-name-dup', dupName, 'junk', junk);

// ---------------- 2. Wikidata ----------------
const herLab = {};
for (const b of rd(path.join(RAW, 'wikidata/_heritage_labels.json')).results.bindings) herLab[b.h.value.split('/').pop()] = b.zh?.value || b.en?.value;
const wd = new Map();
for (const [cls, trad] of Object.entries(WD_TRAD)) {
  const f = path.join(RAW, 'wikidata', cls + '.json'); if (!fs.existsSync(f)) continue;
  for (const b of rd(f).results.bindings) {
    const q = b.item.value.split('/').pop();
    const m = b.coord.value.match(/Point\(([-\d.eE]+) ([-\d.eE]+)\)/); if (!m) continue;
    let o = wd.get(q);
    if (!o) { o = { qid: q, name: b.zh?.value || b.en?.value || q, en: b.en?.value || null, lon: +m[1], lat: +m[2], sl: +b.sl.value, trads: new Set(), her: new Set() }; wd.set(q, o); }
    o.trads.add(cls === 'confucius_temple' ? 'confucius' : trad);
    if (b.her) o.her.add(herLab[b.her.value.split('/').pop()] || b.her.value.split('/').pop());
  }
}
for (const o of wd.values()) {
  const pr = PRIORITY.find((p) => o.trads.has(p));
  o.trad = pr === 'confucius' ? 'folk' : pr;
  o.confucius = o.trads.has('confucius');
  // 宗派冲突（如同时属于佛寺与清真寺）以优先级为准，保留集合供核查
}
// 与 OSM 关联：OSM 的 wikidata 标签，或 300 m 内同传统的场所
const osmByQ = new Map(); for (const x of kept) if (x.tags.wikidata) osmByQ.set(x.tags.wikidata, x);
let wdLinked = 0, wdAdded = 0;
const core = (n) => (n || '').replace(/[（(].*?[)）]/g, '').replace(/寺院|寺|禅院|禪院|贡巴|清真寺|大寺|教堂|天主堂|monastery|gompa|mosque|church|temple/gi, '').replace(/s+/g, '').toLowerCase();
function nameNear(o, m) {
  const c1 = core(o.name), c2 = core(o.en); if (c1.length < 2 && c2.length < 3) return null;
  const cx = Math.floor(o.lon / DEG), cy = Math.floor(o.lat / DEG), R = Math.ceil(m / 111000 / DEG);
  let best = null, bd = Infinity;
  for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) for (const k of sp.get((cx + dx) + ',' + (cy + dy)) || []) {
    const kn = [k.tags.name, k.tags['name:zh'], k.tags['name:en']].filter(Boolean).map(core);
    if (!kn.some((x) => x && ((c1.length >= 2 && (x.includes(c1) || c1.includes(x)) && x.length >= 2) || (c2.length >= 3 && x === c2)))) continue;
    const ddx = (k.lon - o.lon) * 111320 * Math.cos(o.lat * Math.PI / 180), ddy = (k.lat - o.lat) * 110540, d = ddx * ddx + ddy * ddy;
    if (d < m * m && d < bd) { bd = d; best = k; }
  }
  return best;
}
const wdSites = [];
for (const o of wd.values()) {
  let hit = osmByQ.get(o.qid);
  if (!hit) {
    const k = near(o.lon, o.lat, 300);
    if (k && (k.trad === o.trad || k.trad === 'unknown' || (o.trad === 'tibetan' && k.trad === 'buddhist'))) hit = k;
  }
  if (!hit) hit = nameNear(o, 3000); // Wikidata 坐标常有数百米到数公里误差：3 km 内同名（核心名相同）也视为同一处
  if (hit) { hit.qid = hit.qid || o.qid; hit.wd = o; if (hit.trad === 'unknown' || (o.trad === 'tibetan' && hit.trad === 'buddhist')) hit.trad = o.trad; wdLinked++; }
  else { wdAdded++; }
  o.osm = hit || null;
  wdSites.push(o);
}
console.log('wikidata items', wd.size, 'linked to osm', wdLinked, 'added', wdAdded);

// ---------------- 统一场所表 ----------------
const sites = [];
for (const x of kept) sites.push({ lon: x.lon, lat: x.lat, trad: x.trad, name: x.tags.name || x.tags['name:zh'] || null, src: x.src, osm: x.t + x.id, wd: x.wd || null, tw: !!x._tw });
for (const o of wdSites) if (!o.osm) sites.push({ lon: o.lon, lat: o.lat, trad: o.trad, name: o.name, src: 'wikidata', osm: null, wd: o, tw: false });
let outside = 0;
for (const s of sites) {
  Object.assign(s, locate(s.lon, s.lat));
  if (!s.prov) { outside++; continue; }
}
const inSites = sites.filter((s) => s.prov && s.hex >= 0);
// 藏区规则：西藏自治区，以及县表中名称含“藏族”的自治州/自治县内，OSM 标为 buddhist 但未注明宗派的场所归为藏传佛教
// （这些地区汉传寺院极少；不这样处理会把阿里、那曲等地的寺院误显示为“汉传佛教”）。
const isTibetanArea = (ad) => { const u = C.byAdcode[ad]; return !!u && (u.prov === 540000 || /藏族/.test(u.cityName) || /藏族/.test(u.name)); };
let tibReassigned = 0;
let therReassigned = 0;
// 不论来源（OSM / Wikidata / 两者关联）都适用：Wikidata 的 Buddhist temple 类同样不区分宗派（布达拉宫、大昭寺即属此类）。
// OSM 在藏区标 denomination=theravada 的少数场所属误标（南传佛教只分布在云南傣族等地区），同样归为藏传。
for (const s of inSites) {
  if (!s.county || !isTibetanArea(s.county)) continue;
  if (s.trad === 'buddhist') { s.trad = 'tibetan'; tibReassigned++; }
  else if (s.trad === 'theravada') { s.trad = 'tibetan'; therReassigned++; }
}
console.log('buddhist→tibetan in Tibetan areas', tibReassigned, 'theravada→tibetan', therReassigned);
console.log('gap-filled by hex county', gapFill);
console.log('sites total', sites.length, 'outside China polygons', outside, 'in grid', inSites.length);

// ---------------- 3. 名录：汉传佛教全国重点寺院 / 道教全国重点宫观 / 名山 ----------------
const fill = {};
for (const b of rd(path.join(RAW, 'wiki/coords_wikidata_fill.json')).results.bindings) {
  const q = b.q.value.split('/').pop(); const m = b.coord?.value.match(/Point\(([-\d.eE]+) ([-\d.eE]+)\)/);
  if (m && !fill[q]) fill[q] = [+m[1], +m[2]];
}
for (const b of rd(path.join(RAW, 'wiki/coords_wikidata_fill_mountains.json')).results.bindings) {
  const q = b.q.value.split('/').pop(); const m = b.coord.value.match(/Point\(([-\d.eE]+) ([-\d.eE]+)\)/);
  if (m && !fill[q]) fill[q] = [+m[1], +m[2]];
}
const PROVS = new Set(['北京', '天津', '河北', '山西', '辽宁', '吉林', '黑龙江', '上海', '江苏', '浙江', '安徽', '福建', '江西', '山东', '河南', '湖北', '湖南', '广东', '广西', '四川', '重庆', '贵州', '云南', '陕西', '宁夏']);
const GROUP_MTN = new Set(['五台山', '普陀山', '九华山', '峨眉山']);
// 道教名录里作分组标题的山名链接（下设具体宫观的跳过；华山下的三处宫观无独立条目，用华山代表）
const TAO_GROUP = new Set(['丹江口市武当山', '都江堰市青城山']);
function nameMatchOSM(text, county) {
  // 名录条目无坐标时，用 OSM 同名场所兜底：去掉“XX市/XX县”前缀后的寺名，在同省内找
  const base = text.replace(/^.*?[市县区]/, '').replace(/（.*?）/g, '');
  for (const b of [base, base.replace(/^.*山/, '')]) {
    if (b.length < 2) continue;
    const c = kept.filter((x) => (x.tags.name || '').includes(b));
    if (c.length === 1) return c[0];
  }
  return null;
}
const curated = [];
function addCurated(listKey, kind, label, url, filterFn) {
  const { links, coords } = rd(path.join(RAW, `wiki/coords_${listKey}.json`));
  const seen = new Set();
  for (const l of links) {
    if (!filterFn(l)) continue;
    if (l.text === '大圣寺') continue; // 名录原文“南通市广教寺（大圣寺）”的别名链接，与广教寺是同一处
    if (l.text === '智者塔院') continue; // 名录原文“天台县国清寺（包括智者塔院）”，智者塔院并入国清寺，不单列
    // 道教名录“常道观（包括天师洞）”两个链接都指向条目“天师洞”，下面按 title 去重即并为一处
    if (seen.has(l.title)) continue; seen.add(l.title);
    const c = coords[l.title] || {};
    let lon = c.lon, lat = c.lat, how = 'zhwiki-coordinates';
    if (lon == null && c.qid && fill[c.qid]) { [lon, lat] = fill[c.qid]; how = 'wikidata-P625'; }
    if (lon == null) { const m = nameMatchOSM(l.text); if (m) { lon = m.lon; lat = m.lat; how = 'osm-name-match'; } }
    curated.push({ kind, list: label, listUrl: url, name: l.text, page: c.page || l.title, qid: c.qid || null, province: l.group, lon: lon ?? null, lat: lat ?? null, how: lon == null ? 'unlocated' : how,
      url: 'https://zh.wikipedia.org/wiki/' + encodeURIComponent((c.page || l.title).replace(/ /g, '_')) });
  }
}
const HAN_URL = 'https://zh.wikipedia.org/wiki/%E6%B1%89%E6%97%8F%E5%9C%B0%E5%8C%BA%E4%BD%9B%E6%95%99%E5%85%A8%E5%9B%BD%E9%87%8D%E7%82%B9%E5%AF%BA%E9%99%A2';
const TAO_URL = 'https://zh.wikipedia.org/wiki/%E9%81%93%E6%95%99%E5%85%A8%E5%9B%BD%E9%87%8D%E7%82%B9%E5%AE%AB%E8%A7%82';
addCurated('hanBuddhistKey', 'key_temple', '汉族地区佛教全国重点寺院（1983）', HAN_URL,
  (l) => !PROVS.has(l.text) && !GROUP_MTN.has(l.text) && !/[省市]$/.test(l.title) && l.text.length > 1);
addCurated('taoistKey', 'key_taoist', '道教全国重点宫观（1983）', TAO_URL,
  (l) => !PROVS.has(l.text) && !TAO_GROUP.has(l.text) && !/[省市]$/.test(l.title) && l.text.length > 1);
// 名录中没有维基链接的两处（navbox 只收了有链接的条目）。先核对名录原文确实列有它们，再定位：
// zhwiki 无条目、Wikidata 无同名项（2026-11-26 查询“碧霞祠/泰山碧霞祠/祖师殿/青城山祖师殿”均无坐标）、OSM PBF 里也没有，
// 只能用同山的已知坐标近似（25 km 格网下误差可忽略，located 字段注明）。
const mcEarly = rd(path.join(RAW, 'wiki/coords_mountains.json'));
{
  const j = rd(path.join(RAW, 'wiki/zh_道教全国重点宫观.json'));
  const txt = cheerio.load(j.parse.text['*']).text();
  const EXTRA = [
    { text: '泰安市泰山碧霞祠', need: '泰山碧霞祠', group: '山东', qid: null, lon: mcEarly['泰山'].lon, lat: mcEarly['泰山'].lat, how: 'approx: zhwiki「泰山」坐标（碧霞祠位于岱顶）' },
    { text: '都江堰市青城山祖师殿', need: '祖师殿', group: '四川', qid: null, lon: fill['Q21017439']?.[0], lat: fill['Q21017439']?.[1], how: 'approx: 同山天师洞 Wikidata Q21017439 P625' },
  ];
  for (const e of EXTRA) {
    if (!txt.includes(e.need)) { console.log('WARN taoist list text lacks', e.need); continue; }
    curated.push({ kind: 'key_taoist', list: '道教全国重点宫观（1983）', listUrl: TAO_URL, name: e.text, page: null, qid: e.qid, province: e.group,
      lon: e.lon ?? null, lat: e.lat ?? null, how: e.lon == null ? 'unlocated' : e.how, url: TAO_URL });
  }
}
// 名山
// 名山点位：山体中心常落在县界上。青城山（zhwiki 坐标在汶川县一侧）改用前山主庙常道观/天师洞（都江堰市）坐标；
// 梅里雪山（主峰卡瓦格博在滇藏界上，落到西藏左贡县）改用德钦县飞来寺（OSM w740111694，转山/朝拜的传统起点）。
const MTN_ANCHOR = { '青城山': { q: 'Q21017439', how: 'anchor: 常道观/天师洞 Wikidata P625' }, '梅里雪山': { osm: 'w740111694', how: 'anchor: 德钦飞来寺 OSM w740111694' } };
const MTN_LISTS = {
  '四大佛教名山': { url: 'https://zh.wikipedia.org/wiki/%E5%9B%9B%E5%A4%A7%E4%BD%9B%E6%95%99%E5%90%8D%E5%B1%B1', items: ['五台山', '峨眉山', '普陀山', '九华山'], trad: 'buddhist' },
  '四大道教名山': { url: 'https://zh.wikipedia.org/wiki/%E9%81%93%E6%95%99%E5%90%8D%E5%B1%B1', items: ['武当山', '青城山', '龙虎山', '齐云山'], trad: 'taoist' },
  '五岳': { url: 'https://zh.wikipedia.org/wiki/%E4%BA%94%E5%B2%B3', items: ['泰山', '华山', '衡山', '恒山', '嵩山'], trad: 'taoist' },
  '藏地神山': { url: null, items: ['冈仁波齐峰', '梅里雪山', '阿尼玛卿山'], trad: 'tibetan' },
};
const mc = rd(path.join(RAW, 'wiki/coords_mountains.json'));
for (const [lst, M] of Object.entries(MTN_LISTS)) for (const t of M.items) {
  const c = mc[t] || {};
  let lon = c.lon, lat = c.lat, how = 'zhwiki-coordinates';
  if (lon == null && c.qid && fill[c.qid]) { [lon, lat] = fill[c.qid]; how = 'wikidata-P625'; }
  const A = MTN_ANCHOR[t];
  if (A?.q && fill[A.q]) { [lon, lat] = fill[A.q]; how = A.how; }
  if (A?.osm) { const k = kept.find((x) => x.t + x.id === A.osm); if (k) { lon = k.lon; lat = k.lat; how = A.how; } }
  if (lon == null && t === '齐云山') {
    // zh.wikipedia「齐云山」条目：位于安徽省黄山市休宁县；条目与 Wikidata 均无坐标，用休宁县（341022）县表中心点近似
    const u = C.byAdcode['341022']; if (u) { lon = u.lon; lat = u.lat; how = 'county-centroid(休宁县)'; }
  }
  const url = 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(c.page || t);
  curated.push({ kind: 'holy_mountain', list: lst, listUrl: M.url || url, name: t, page: c.page || t, qid: c.qid || null, trad: M.trad, lon, lat, how, url });
}
for (const c of curated) {
  if (c.lon == null) continue;
  const L = locate(c.lon, c.lat); c.county = L.county; c.hex = L.hex;
}
console.log('curated', curated.length, 'unlocated', curated.filter((c) => c.lon == null).map((c) => c.name).join(','));

// ---------------- 4. 省级宗教构成（调查估计） ----------------
const EN_PROV = { Beijing: 110000, Tianjin: 120000, Hebei: 130000, Shanxi: 140000, 'Inner Mongolia': 150000, Liaoning: 210000, Jilin: 220000, Heilongjiang: 230000,
  Shanghai: 310000, Jiangsu: 320000, Zhejiang: 330000, Anhui: 340000, Fujian: 350000, Jiangxi: 360000, Shandong: 370000, Henan: 410000, Hubei: 420000, Hunan: 430000,
  Guangdong: 440000, Guangxi: 450000, Hainan: 460000, Chongqing: 500000, Sichuan: 510000, Guizhou: 520000, Yunnan: 530000, Tibet: 540000, Shaanxi: 610000, Gansu: 620000,
  Qinghai: 630000, Ningxia: 640000, Xinjiang: 650000 };
const survey = { ancestor: {}, buddhism: {}, christianity: {}, islam: {} };
const surveyFlags = {};
let surveyRev = null;
{
  const j = rd(path.join(RAW, 'wiki/en_Religion_in_China.json'));
  surveyRev = j.parse.revid;
  const $ = cheerio.load(j.parse.text['*']);
  const t = $('table.wikitable').filter((i, e) => $(e).text().includes('ancestorism')).first();
  const cols = ['ancestor', 'buddhism', 'christianity', 'islam'];
  t.find('tr').each((i, r) => {
    const td = $(r).find('td'); if (td.length < 5) return;
    const pn = $(td[0]).text().trim(); const ad = EN_PROV[pn]; if (!ad) return;
    cols.forEach((k, ci) => {
      const cell = $(td[ci + 1]);
      const notes = cell.find('sup a').map((x, a) => $(a).attr('href')).get();
      const s = cell.clone().find('sup').remove().end().text().trim();
      let v = null, flag = null;
      if (/^<\s*([\d.]+)%/.test(s)) { flag = 'below ' + s.match(/[\d.]+/)[0] + '%'; }
      else if (/[\d.]+%/.test(s)) { v = +s.match(/[\d.]+/)[0]; if (s.startsWith('~')) flag = 'approx'; }
      survey[k][ad] = v;
      if (flag || notes.length) (surveyFlags[ad] ||= {})[k] = [flag, ...notes].filter(Boolean).join(' ');
    });
  });
}
console.log('survey provinces', Object.keys(survey.buddhism).length);
const SURVEY_SRC = {
  ancestor: 'Chinese Spiritual Life Survey (CSLS) 2010，经 Wang Xiuhua (2015) 转引',
  buddhism: 'China Family Panel Studies (CFPS) 2012，经 Gai & Gao (2016) 转引；西藏、北京、内蒙古等个别格为其他文献的近似值',
  christianity: 'CFPS 2012（Gai & Gao 2016）；海南、北京、新疆、宁夏、青海、内蒙古格为 CGSS 2009（Wang 2015）',
  islam: 'Yang Zongde (2010)《中国当前穆斯林人口研究》（按传统信仰伊斯兰教民族人口推算），经 Min Junqing (2013) 转引',
};

// ---------------- 5. 汇总到 hex / 县 / 市 / 省 ----------------
const hexCount = Object.fromEntries(TRAD.map((t) => [t, new Float64Array(N)]));
const hexTotal = new Float64Array(N), hexNotable = new Float64Array(N), hexSL = new Float64Array(N);
const cty = {}; const city = {}; const prov = {};
for (const s of inSites) {
  hexCount[s.trad][s.hex]++; hexTotal[s.hex]++;
  for (const [o, k] of [[cty, s.county], [city, s.city], [prov, s.prov]]) {
    if (!k) continue;
    const r = (o[k] ||= Object.fromEntries([...TRAD, 'total', 'notable'].map((x) => [x, 0])));
    r[s.trad]++; r.total++;
    if (s.wd && s.wd.sl >= 3) r.notable++;
  }
  if (s.wd) { hexSL[s.hex] += s.wd.sl; if (s.wd.sl >= 3) hexNotable[s.hex]++; }
}
const keyHex = new Float64Array(N), mtnHex = new Float64Array(N);
for (const c of curated) {
  if (c.hex == null || c.hex < 0) continue;
  if (c.kind === 'holy_mountain') { mtnHex[c.hex] = 1; } else keyHex[c.hex]++;
}
// 信仰分（建议口径）：每处场所 1 分；Wikidata 有 ≥3 个语言条目的知名场所 +2；全国重点寺院/宫观 +5；
// 名山所在格 +10、相邻格 +3。
const faith = new Float64Array(N);
for (let i = 0; i < N; i++) faith[i] = hexTotal[i] + 2 * hexNotable[i] + 5 * keyHex[i] + 10 * mtnHex[i];
for (let i = 0; i < N; i++) if (mtnHex[i]) for (const j of neighbors(i)) if (g.hexes[j].land && !mtnHex[j]) faith[j] += 3;
// 主导传统（按场所计数，不计 unknown；并列取 TRAD 顺序靠前者）
const DOM_TRADS = TRAD.filter((t) => t !== 'unknown');
const dominant = new Array(N).fill(null);
for (let i = 0; i < N; i++) {
  if (!g.hexes[i].land) continue;
  let best = null, bv = 0;
  for (const t of DOM_TRADS) if (hexCount[t][i] > bv) { bv = hexCount[t][i]; best = t; }
  dominant[i] = best ? DOM_TRADS.indexOf(best) : null;
}
// 0..100 指数（log 尺度，对陆地格的 99 分位归一）
const lf = []; for (let i = 0; i < N; i++) if (g.hexes[i].land && faith[i] > 0) lf.push(Math.log1p(faith[i]));
lf.sort((a, b) => a - b); const p99 = lf[Math.floor(lf.length * 0.99)] || 1;
const faithIdx = Array.from(faith, (v, i) => (g.hexes[i].land ? Math.min(100, 100 * Math.log1p(v) / p99) : null));
// 信众指数：log(1+估计信众/格) 对陆地格 99 分位归一；与场所指数等权平均为 faithBlend（OSM 在穆斯林地区覆盖率仅约 3%，需要这条腿）
// （est 在后面计算，这里先占位，见下文）
// 圣地候选：有全国重点寺院/宫观或名山，或信仰分处于陆地格前 1%
const thr1 = Math.expm1(p99);
const holy = Array.from(faith, (v, i) => (!g.hexes[i].land ? null : mtnHex[i] ? 3 : keyHex[i] ? 2 : v >= thr1 ? 1 : 0));

// 信众估计：hex 人口 × 所在省（佛教+基督教+伊斯兰教）调查比例。祖先崇拜与其他重叠较大，不计入。
let pop = null;
try { pop = rd(path.join(ROOT, 'data/layers/population.json')).hex.pop.values; } catch { console.log('population layer missing; skip believersEst'); }
const share = {};
for (const ad of Object.values(EN_PROV)) {
  const b = survey.buddhism[ad], c = survey.christianity[ad], m = survey.islam[ad];
  if (b == null && c == null && m == null) continue;
  // 标为 "<0.2%" 的格按 0.1% 计；完全缺失（"–"）按 0 计并在 desc 说明
  const fl = surveyFlags[ad] || {};
  const val = (k, v) => (v != null ? v : /below/.test(fl[k] || '') ? 0.1 : 0);
  share[ad] = { b: val('buddhism', b), c: val('christianity', c), m: val('islam', m) };
}
const est = { buddhist: new Array(N).fill(null), christian: new Array(N).fill(null), muslim: new Array(N).fill(null) };
if (pop) for (let i = 0; i < N; i++) {
  const s = share[g.hexes[i].prov]; if (!s || pop[i] == null || !g.hexes[i].land) continue;
  est.buddhist[i] = pop[i] * s.b / 100; est.christian[i] = pop[i] * s.c / 100; est.muslim[i] = pop[i] * s.m / 100;
}

const believers = new Array(N).fill(null);
for (let i = 0; i < N; i++) if (est.buddhist[i] != null) believers[i] = est.buddhist[i] + est.christian[i] + est.muslim[i];
const lb = believers.filter((v) => v != null && v > 0).map((v) => Math.log1p(v)).sort((a, b) => a - b);
const b99 = lb[Math.floor(lb.length * 0.99)] || 1;
const blend = Array.from(faithIdx, (fi, i) => {
  if (fi == null) return null;
  if (believers[i] == null) return fi; // 港澳台无调查数据：只用场所指数
  // 只“抬升”不“压低”：省级调查在青海/四川藏区等处明显偏低（省均值稀释），场所指数在那里反而可靠
  return Math.max(fi, 0.5 * fi + 0.5 * Math.min(100, 100 * Math.log1p(believers[i]) / b99));
});
// 每万人场所数（县级，人口来自 population 图层 county.pop2020）
let cpop = {};
try { cpop = rd(path.join(ROOT, 'data/layers/population.json')).county.pop2020.values; } catch {}

// ---------------- 6. 官方总数 vs OSM 覆盖率 ----------------
// 国务院新闻办《中国保障宗教信仰自由的政策和实践》白皮书（2018-04）：依法登记宗教活动场所 14.4 万处
const OFFICIAL = { total: 144000, buddhist_all: 33500, han: 28000, tibetan: 3800, theravada: 1700, taoist: 9000, muslim: 35000, catholic: 6000, christian: 60000 };
{
  const wp = fs.readFileSync(path.join(RAW, 'wiki/govcn_whitepaper_2018.html'), 'utf8');
  for (const s of ['14.4万处', '3.35万座', '2.8万余座', '3800余座', '1700余座', '9000余座', '3.5万余处', '6000余处', '约6万处']) if (!wp.includes(s)) throw new Error('白皮书原文中找不到 ' + s + '，请核对 OFFICIAL');
}
const natl = Object.fromEntries(TRAD.map((t) => [t, 0])); let natlTot = 0;
for (const s of inSites) { if (s.tw || ['710000', '810000', '820000'].includes(s.prov)) continue; natl[s.trad]++; natlTot++; }
const coverage = {
  note: '大陆 OSM+Wikidata 场所数 ÷ 2018 白皮书登记数（不含港澳台）。OSM 未判别传统的场所未计入分项。',
  total: +(natlTot / OFFICIAL.total).toFixed(3),
  buddhistAll: +((natl.buddhist + natl.tibetan + natl.theravada) / OFFICIAL.buddhist_all).toFixed(3),
  tibetan: +(natl.tibetan / OFFICIAL.tibetan).toFixed(3), theravada: +(natl.theravada / OFFICIAL.theravada).toFixed(3),
  taoist: +(natl.taoist / OFFICIAL.taoist).toFixed(3), muslim: +(natl.muslim / OFFICIAL.muslim).toFixed(3),
  catholic: +(natl.catholic / OFFICIAL.catholic).toFixed(3), christian: +(natl.christian / OFFICIAL.christian).toFixed(3),
  counts: natl, official: OFFICIAL,
};
console.log('coverage', JSON.stringify(coverage));

// ---------------- 7. 输出 ----------------
const nz = (arr) => Array.from(arr, (v, i) => (g.hexes[i].land ? v : null));
const hex = {
  faithScore: { label: '信仰分', unit: '分', desc: '每处宗教场所 1 分（OSM + Wikidata 去重）；Wikidata ≥3 语言条目的知名场所 +2；汉传佛教全国重点寺院 / 道教全国重点宫观每处 +5；四大佛教名山、四大道教名山、五岳、藏地神山所在格 +10、相邻格 +3。', values: roundArr(nz(faith), 4) },
  faithIndex: { label: '信仰指数', unit: '0–100', desc: 'log(1+信仰分) 对陆地格 99 分位归一（≥99 分位记 100）。', values: roundArr(faithIdx, 3) },
  sites: { label: '宗教场所数', unit: '处', desc: 'OSM amenity=place_of_worship 等（大陆+港澳：Geofabrik 2026-11-24 PBF；台湾：Overpass）+ 未与 OSM 重合的 Wikidata 宗教建筑。OSM 只覆盖了官方登记数的一小部分（见 civ.coverage）。', values: nz(hexTotal) },
  dominant: { label: '主导传统', unit: '类别', desc: '格内场所数最多的传统（不含未判别）；值为下标：' + DOM_TRADS.map((t, i) => i + '=' + TRAD_LABEL[t]).join('，') + '；null=无场所。', categories: DOM_TRADS.map((t) => ({ id: t, label: TRAD_LABEL[t] })), values: dominant },
  faithBlend: { label: '信仰（综合）', unit: '0–100', desc: '建议作为《文明》信仰产出：max(faithIndex, 0.5×faithIndex+0.5×信众指数)，信众指数（log(1+佛教+基督教+伊斯兰教估计信众) 对陆地格 99 分位归一）。港澳台无省级调查，只用场所指数。', values: roundArr(blend, 3) },
  believersEst: { label: '信众（估计）', unit: '人', desc: '估计值：buddhistEst+christianEst+muslimEst，不含民间信仰/祖先崇拜。', values: roundArr(believers, 3) },
  holySite: { label: '圣地候选', unit: '级', desc: '3=名山所在格；2=有汉传佛教全国重点寺院/道教全国重点宫观；1=信仰分居陆地格前 1%；0=其他。', values: holy },
  notableSites: { label: '知名宗教场所', unit: '处', desc: 'Wikidata 上有 ≥3 个语言版本条目的宗教建筑数。', values: nz(hexNotable) },
  keySites: { label: '全国重点寺院/宫观', unit: '处', desc: '1983 年国务院批准的汉族地区佛教全国重点寺院（142 座，鸡足山铜瓦殿未能定位，计 141）与道教全国重点宫观（21 处；华山玉泉院/东道院/镇岳宫合为华山 1 点，计 19）。', values: nz(keyHex) },
};
for (const t of TRAD) hex['n_' + t] = { label: TRAD_LABEL[t] + '场所', unit: '处', desc: '按 OSM religion/denomination 标签判别；无标签时按名称关键词（寺/庵→佛教，观/宫→道教，清真/礼拜寺→伊斯兰教，教堂→基督教，庙/祠→民间信仰等）。', values: nz(hexCount[t]) };
if (pop) {
  hex.buddhistEst = { label: '佛教信众（估计）', unit: '人', desc: '估计值：格人口（population 图层）× 所在省佛教信仰比例（' + SURVEY_SRC.buddhism + '）。仅反映省级差异，省内为人口分布。', values: roundArr(est.buddhist, 3) };
  hex.christianEst = { label: '基督徒（估计）', unit: '人', desc: '估计值：格人口 × 所在省基督教比例（' + SURVEY_SRC.christianity + '）。', values: roundArr(est.christian, 3) };
  hex.muslimEst = { label: '穆斯林（估计）', unit: '人', desc: '估计值：格人口 × 所在省穆斯林比例（' + SURVEY_SRC.islam + '）。"<0.2%" 按 0.1% 计。', values: roundArr(est.muslim, 3) };
}
const colOf = (o, f) => Object.fromEntries(Object.entries(o).map(([k, r]) => [k, f(r)]));
const domOf = (r) => { let b = null, v = 0; for (const t of DOM_TRADS) if (r[t] > v) { v = r[t]; b = t; } return b ? TRAD_LABEL[b] : null; };
function tableCols(o, withPop) {
  const out = {
    sites: { label: '宗教场所数', unit: '处', values: colOf(o, (r) => r.total) },
    notableSites: { label: '知名宗教场所（Wikidata≥3 语言）', unit: '处', values: colOf(o, (r) => r.notable) },
    dominantTradition: { label: '主导传统（按场所数）', unit: '', values: colOf(o, domOf) },
  };
  for (const t of TRAD) out['n_' + t] = { label: TRAD_LABEL[t] + '场所', unit: '处', values: colOf(o, (r) => r[t]) };
  if (withPop) {
    out.sitesPer10k = { label: '每万人宗教场所', unit: '处/万人', desc: '人口为 population 图层七普常住人口', values: Object.fromEntries(Object.entries(o).filter(([k]) => cpop[k]).map(([k, r]) => [k, +(r.total / cpop[k] * 1e4).toPrecision(3)])) };
  }
  return out;
}
// 县级：确保所有县都有键（0 也是数据），台湾为单一单位
for (const ad of Object.keys(C.byAdcode)) cty[ad] ||= Object.fromEntries([...TRAD, 'total', 'notable'].map((x) => [x, 0]));
const keyByCounty = {}; for (const c of curated) if (c.county) keyByCounty[c.county] = (keyByCounty[c.county] || 0) + 1;
const county = tableCols(cty, true);
county.keySites = { label: '重点寺院/宫观/名山', unit: '处', values: keyByCounty };
const cityT = tableCols(city, false);
const provT = tableCols(prov, false);
provT.surveyAncestor = { label: '祖先崇拜（调查估计）', unit: '%', desc: '估计值。' + SURVEY_SRC.ancestor, values: survey.ancestor };
provT.surveyBuddhism = { label: '佛教信仰比例（调查估计）', unit: '%', desc: '估计值。' + SURVEY_SRC.buddhism, values: survey.buddhism };
provT.surveyChristianity = { label: '基督教信仰比例（调查估计）', unit: '%', desc: '估计值。' + SURVEY_SRC.christianity, values: survey.christianity };
provT.surveyIslam = { label: '穆斯林比例（估计）', unit: '%', desc: '估计值。' + SURVEY_SRC.islam + '；原表 "<0.2%" 的省份此处为 null，见 surveyNotes。', values: survey.islam };
provT.surveyNotes = { label: '调查数据备注', unit: '', values: colOf(surveyFlags, (r) => Object.entries(r).map(([k, v]) => k + ': ' + v).join('; ')) };

// 点要素：名录 + 知名 Wikidata 场所
const points = [];
for (const c of curated) {
  if (c.lon == null) continue;
  points.push({ kind: c.kind, name: c.name, lon: +c.lon.toFixed(5), lat: +c.lat.toFixed(5), hex: c.hex ?? -1,
    props: { list: c.list, tradition: c.trad || (c.kind === 'key_taoist' ? 'taoist' : 'buddhist'), qid: c.qid, county: c.county, located: c.how, source: c.url, listSource: c.listUrl } });
}
const notable = inSites.filter((s) => s.wd && s.wd.sl >= 3).sort((a, b) => b.wd.sl - a.wd.sl);
// 通名（孔庙、文庙、清真寺、天主堂……）单独显示无法区分，前面加县名（如 Q339822 → 曲阜孔庙）
const GENERIC = /^(孔庙|文庙|孔廟|文廟|清真寺|清真大寺|天主堂|基督教堂|教堂|城隍庙|关帝庙|天后宫|妈祖庙|东岳庙|观音寺|大佛寺)$/;
for (const s of notable) { s.wd.display = s.wd.name; if (GENERIC.test(s.wd.name) && s.county && C.byAdcode[s.county]) s.wd.display = C.byAdcode[s.county].name.replace(/(市|县|区|自治县)$/, '') + s.wd.name; }
const isRuin = (w) => /ruin|遗址|遺址|牌坊/i.test((w.en || '') + w.name);
for (const s of notable) points.push({ kind: 'notable_site', name: s.wd.display, lon: +s.lon.toFixed(5), lat: +s.lat.toFixed(5), hex: s.hex,
  props: { tradition: s.trad, qid: s.wd.qid, en: s.wd.en, sitelinks: s.wd.sl, heritage: [...s.wd.her].slice(0, 3), county: s.county, osm: s.osm, source: 'https://www.wikidata.org/wiki/' + s.wd.qid } });
// 奇观建议：Wikidata 语言条目数排名前 15 的宗教建筑（公开、可复现的“知名度”规则）
const wonders = notable.slice(0, 15).map((s, i) => ({ rank: i + 1, name: s.wd.display, en: s.wd.en, qid: s.wd.qid, sitelinks: s.wd.sl, tradition: s.trad, hex: s.hex, ...(isRuin(s.wd) ? { ruin: true } : {}) }));

// 全部场所另存一个点图层（体积大，前端按需加载）
const allPts = inSites.map((s) => [+s.lon.toFixed(4), +s.lat.toFixed(4), TRAD.indexOf(s.trad), s.hex, s.name || '', s.wd ? s.wd.qid : '', s.src === 'wikidata' ? 'wd' : s.osm]);

const SOURCES = [
  { name: 'OpenStreetMap 中国全量提取（china-261124.osm.pbf）', publisher: 'Geofabrik / OpenStreetMap contributors', url: osmMeta.url, license: 'ODbL 1.0', retrieved: TODAY, note: 'amenity=place_of_worship, amenity=monastery, building=temple|mosque|church|cathedral|chapel|monastery|shrine' },
  { name: 'OpenStreetMap Overpass API（台湾省）', publisher: 'OpenStreetMap contributors via maps.mail.ru / overpass-api.de', url: 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', license: 'ODbL 1.0', retrieved: TODAY },
  { name: 'Wikidata 宗教建筑（Buddhist temple Q5393308、Tibetan Buddhist monastery Q54074585、vihāra Q844619、Taoist temple Q1151612、Chinese temple Q2680845、temple of Confucius Q618618、mosque Q32815、church building Q16970、cathedral Q2977、Catholic cathedral Q56242215 及其直接子类，P17=Q148）', publisher: 'Wikimedia Foundation', url: 'https://query.wikidata.org/', license: 'CC0', retrieved: TODAY },
  { name: '汉族地区佛教全国重点寺院（1983 年国务院批转）', publisher: '中文维基百科', url: HAN_URL, license: 'CC BY-SA 4.0', retrieved: TODAY },
  { name: '道教全国重点宫观（1983）', publisher: '中文维基百科', url: TAO_URL, license: 'CC BY-SA 4.0', retrieved: TODAY },
  { name: '四大佛教名山 / 道教名山 / 五岳 / 冈仁波齐峰 / 梅里雪山 / 阿尼玛卿山 条目', publisher: '中文维基百科 + Wikidata P625', url: 'https://zh.wikipedia.org/wiki/%E5%9B%9B%E5%A4%A7%E4%BD%9B%E6%95%99%E5%90%8D%E5%B1%B1', license: 'CC BY-SA 4.0 / CC0', retrieved: TODAY },
  { name: 'Religion in China — 按省宗教构成表（CSLS 2010 / CFPS 2012 / CGSS 2009 / Yang 2010，估计值）', publisher: 'English Wikipedia（revid ' + surveyRev + '）', url: 'https://en.wikipedia.org/wiki/Religion_in_China', license: 'CC BY-SA 4.0', retrieved: TODAY },
  { name: '《中国保障宗教信仰自由的政策和实践》白皮书（宗教活动场所登记数）', publisher: '国务院新闻办公室', url: 'https://www.gov.cn/zhengce/2018-04/03/content_5279419.htm', license: '政府公开信息', retrieved: TODAY },
];

const layer = {
  id: 'religion', title: '信仰', year: '2026（OSM/Wikidata 快照）；调查 2009–2012；登记数 2018',
  sources: SOURCES,
  hex,
  county,
  city: cityT,
  province: provT,
  points,
  civ: {
    yield: 'faith',
    suggestion: '信仰产出建议用 faithBlend（场所 + 信众估计各半）。只用 faithScore 会严重低估新疆、宁夏等穆斯林地区（OSM 清真寺覆盖率约 3%），并高估台湾（OSM 台湾庙宇近乎完整，单省场所数超过大陆总和）。',
    holySiteRule: 'holySite≥2 的格优先放置圣地（Holy Site）区域；holySite=3（名山）给予 +2 相邻加成；每个城市圣地等级取其辖区内 holySite 最大值。',
    traditions: TRAD.map((t) => ({ id: t, label: TRAD_LABEL[t] })),
    wonders: { rule: 'Wikidata 语言条目数（sitelinks）最多的 15 座宗教建筑，作为“世界知名度”的可复现代理。按规则保留遗址类（如大三巴牌坊，ruin=true）：它是知名宗教建筑遗存，但已非活动场所，做游戏时可当文化奇观而非信仰奇观', list: wonders },
    coverage,
  },
};
const f1 = writeLayer('religion', layer);
const f2 = writeLayer('religion_sites', {
  id: 'religion_sites', title: '宗教场所（全部点）', year: '2026', sources: SOURCES.slice(0, 3), hex: {},
  pointColumns: ['lon', 'lat', 'traditionIndex', 'hex', 'name', 'wikidata', 'osmOrWd'], traditions: TRAD, pointRows: allPts,
});
console.log('wrote', f1, (fs.statSync(f1).size / 1e6).toFixed(2) + 'MB', f2, (fs.statSync(f2).size / 1e6).toFixed(2) + 'MB', 'points', points.length);
