// culture 领域（文化与旅游）：从 raw/culture/ 缓存生成 data/layers/culture.json
//   node pipeline/culture-fetch.mjs     # 先下载（有缓存则跳过）
//   node pipeline/culture.mjs           # 生成图层；同时写出 raw/culture/pageview-candidates.json
//   node pipeline/culture-fetch.mjs views && node pipeline/culture.mjs   # 补浏览量后再跑一次，得到奇观排名
import fs from 'node:fs';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import * as shapefile from 'shapefile';
import { ROOT, loadGrid, loadCounties, hexOfLonLat, landHexOfLonLat, writeLayer, roundArr, project, neighbors } from '../lib/grid.mjs';
import { RAW, rawPath, haveRaw, readRaw, writeRaw, parsePoint, qid, stripWiki, wikiLinks, safeName, wikiPageInfo } from './culture-util.mjs';
import { parseWikitables } from './culture-wikitable.mjs';

process.env.CULTURE_OFFLINE = '1'; // 生成阶段只读缓存
const TODAY = '2026-11-26';
const log = (...a) => console.log('[culture]', ...a);
const G = loadGrid();
const C = loadCounties();
const N = G.count;
const gaps = [];

// ---------------- 行政区索引 ----------------
const T2S = Object.fromEntries('岡冈遺遗議议國国跡迹廬庐層层處处產产蹟迹歸归區区維维爾尔內内門门東东廣广雲云龍龙臺台灣湾縣县鄉乡鎮镇陽阳興兴華华嶺岭島岛蘇苏遼辽寧宁陝陕貴贵溝沟漢汉齊齐長长慶庆開开關关圖图黃黄濟济隴陇灤滦衛卫鄭郑張张楊杨劉刘陳陈萬万豐丰馬马歷历會会館馆園园廟庙傳传戰战紀纪寶宝劍剑樓楼臨临澤泽鹽盐壩坝灘滩嶼屿嶽岳峽峡寺寺偽伪滿满皇皇橋桥湯汤鳳凤餘余壽寿貢贡瀋沈潮潮'.match(/../g).map((p) => [p[0], p[1]]));
const t2s = (s) => (s || '').replace(/./g, (ch) => T2S[ch] || ch);

const provByCode = {}; // code -> name
for (const u of Object.values(C.byAdcode)) provByCode[u.prov] = u.provName;
const provShort = (n) => n.replace(/(壮族|回族|维吾尔)?自治区$|特别行政区$|省$|市$/, '');
const provLookup = new Map();
for (const [code, name] of Object.entries(provByCode)) { provLookup.set(name, +code); provLookup.set(provShort(name), +code); }
provLookup.set('内蒙古', 150000); provLookup.set('广西', 450000); provLookup.set('西藏', 540000); provLookup.set('宁夏', 640000); provLookup.set('新疆', 650000);
function provOf(text) {
  const s = t2s(stripWiki(text || ''));
  let best = null, bl = 0;
  for (const [k, v] of provLookup) if (k.length >= 2 && s.includes(k) && k.length > bl) { best = v; bl = k.length; }
  return best;
}
function shortName(n) {
  let m = /^(.{2,}?)((?:[^族]{1,4}族)+)?(自治县|自治旗|自治州)$/.exec(n);
  if (m) return m[1];
  m = /^(.{2,}?)(林区|特区|地区|新区|县|市|区|旗|盟)$/.exec(n);
  return m ? m[1] : n;
}
const counties = Object.values(C.byAdcode).filter((u) => u.level !== 'province');
const countiesByProv = {};
for (const u of counties) (countiesByProv[u.prov] ||= []).push({ code: u.adcode, full: u.name, short: shortName(u.name), city: u.city });
const citiesByProv = {};
for (const [code, c] of Object.entries(C.cities)) (citiesByProv[c.prov] ||= []).push({ code: +code, full: c.name, short: shortName(c.name), kind: c.kind });

// 在文本里找某省的县级单位：全名优先、越长越优先
function findCounty(text, prov, cityHint = null) {
  const s = t2s(stripWiki(text || ''));
  const list = prov ? countiesByProv[prov] || [] : counties.map((u) => ({ code: u.adcode, full: u.name, short: shortName(u.name), city: u.city }));
  let best = null, bs = -1;
  for (const c of list) {
    for (const [v, w] of [[c.full, 100], [c.short, 0]]) {
      if (v.length < 2 || !s.includes(v)) continue;
      const sc = w + v.length * 10 + (cityHint && c.city === cityHint ? 5 : 0);
      if (sc > bs) { bs = sc; best = c.code; }
    }
  }
  return best;
}
function findCity(text, prov) {
  const s = t2s(stripWiki(text || ''));
  let best = null, bs = -1;
  for (const c of citiesByProv[prov] || []) for (const [v, w] of [[c.full, 100], [c.short, 0]]) {
    if (v.length < 2 || !s.includes(v)) continue;
    const sc = w + v.length * 10; if (sc > bs) { bs = sc; best = c.code; }
  }
  return best;
}
// 精确匹配（名城用）：文本恰好等于某单位全名或简称
function exactUnit(name, prov) {
  const s = t2s(name).trim();
  for (const c of citiesByProv[prov] || []) if (c.full === s || c.short === s) return { level: 'city', code: c.code };
  for (const c of countiesByProv[prov] || []) if (c.full === s || c.short === s) return { level: 'county', code: c.code };
  return null;
}

// 人口最多的 hex（"治所"代理）：读取 population 图层（只读），没有就用面积权重最大的 hex
let POP = null;
try { POP = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/layers/population.json'), 'utf8')).hex.pop.values; } catch { POP = null; }
// 注意：只在本单位占格面积 ≥ 50% 的格里挑（否则邻市大城区格的一角会胜出，如德州市→济南槐荫区、眉山市→成都新津区）；
// 没有这样的格时退到本单位为主导的格，再退到全部相交格
function pickSeat(wByHex, isMine) {
  const all = [...wByHex];
  const big = all.filter(([, w]) => w >= 0.5), own = all.filter(([h]) => isMine(G.hexes[h]));
  let best = -1, bv = -Infinity;
  for (const [hex, w] of big.length ? big : own.length ? own : all) { const v = POP ? (POP[hex] || 0) * w : w; if (v > bv) { bv = v; best = hex; } }
  return best;
}
function seatHexOfCounty(code) {
  const u = C.byAdcode[code]; if (!u || !u.hexes.length) return -1;
  const m = new Map(); for (const { hex, w } of u.hexes) m.set(hex, (m.get(hex) || 0) + w);
  return pickSeat(m, (x) => x.county === code);
}
function seatHexOfCity(code) {
  const isProv = code % 10000 === 0;
  const m = new Map();
  for (const u of counties) if (u.city === code || (isProv && u.prov === code)) for (const { hex, w } of u.hexes) m.set(hex, Math.min(1, (m.get(hex) || 0) + w));
  if (!m.size) return -1;
  return pickSeat(m, (x) => (isProv ? x.prov === code : x.city === code));
}
const hexLL = (h) => [G.hexes[h].lon, G.hexes[h].lat];
// hex → 与之相交的县 [{code, share}]（share = 该县在此格的面积 / 格内各县面积和）
const HEXC = new Map();
for (const u of counties) for (const { hex, w } of u.hexes) (HEXC.get(hex) || HEXC.set(hex, []).get(hex)).push({ code: u.adcode, a: w * (u.areaKm2 || 0), lon: u.lon, lat: u.lat });
for (const arr of HEXC.values()) { const t = arr.reduce((x, y) => x + y.a, 0) || 1; for (const e of arr) e.share = e.a / t; }
// 点所属县：在相交的县里取质心最近者（格只记主导县，城区小区县会被吞掉）
function countyOfPoint(lon, lat, h) {
  const arr = HEXC.get(h); if (!arr || !arr.length) return h >= 0 ? G.hexes[h].county : null;
  if (arr.length === 1) return arr[0].code;
  let best = null, bd = Infinity;
  for (const e of arr) { const d = distKm(lon, lat, e.lon, e.lat) / Math.sqrt(Math.max(e.share, 0.05)); if (d < bd) { bd = d; best = e.code; } }
  return best;
}
function distKm(lon1, lat1, lon2, lat2) {
  const [x1, y1] = project(lon1, lat1), [x2, y2] = project(lon2, lat2);
  return Math.hypot(x1 - x2, y1 - y2) / 1000;
}
function hexOf(lon, lat) { let h = hexOfLonLat(lon, lat); if (h < 0 || !G.hexes[h].land) { const l = landHexOfLonLat(lon, lat); if (l >= 0) h = l; } return h; }
// 名录里属于某省的点若落在别省主导的格（coordOk 容许一圈邻格），挪到最近的本省格中心（如珠江口中华白海豚保护区的 OSM 中心落在香港）
function snapToProv(c, prov) {
  const h = hexOf(c.lon, c.lat); if (h < 0 || !prov || G.hexes[h].prov === prov) return c;
  const cand = [h, ...neighbors(h)].filter((j) => j >= 0 && G.hexes[j].prov === prov && G.hexes[j].land > 0);
  if (!cand.length) return c;
  cand.sort((a, b) => distKm(c.lon, c.lat, G.hexes[a].lon, G.hexes[a].lat) - distKm(c.lon, c.lat, G.hexes[b].lon, G.hexes[b].lat));
  return { ...c, lon: G.hexes[cand[0]].lon, lat: G.hexes[cand[0]].lat, snapped: true };
}
// 坐标是否落在期望的行政单位附近
function coordOk(lon, lat, { prov, city, county }) {
  if (lon == null || lat == null) return false;
  const h = hexOf(lon, lat); if (h < 0) return false;
  const hx = G.hexes[h];
  if (county) {
    const u = C.byAdcode[county];
    if (hx.county === county) return true;
    const lim = 25 + Math.sqrt(u.areaKm2 || 500) * 0.8;
    return distKm(lon, lat, u.lon, u.lat) < lim && (!prov || hx.prov === prov);
  }
  // 边界格只记主导县，因此允许落在相邻一圈格内
  const ring = [h, ...neighbors(h)].map((j) => G.hexes[j]);
  if (city) return ring.some((x) => x.city === city || (city % 10000 === 0 && x.prov === city));
  if (prov) return ring.some((x) => x.prov === prov);
  return true;
}

// ---------------- 维基百科链接坐标 ----------------
const WIKI_PAGES = ['国家5A级旅游景区', '国家一级博物馆', '国家历史文化名城', '中华人民共和国国家级自然保护区列表',
  '中华人民共和国国家公园', '国家级风景名胜区', '中国历史文化名镇', '中国历史文化名村'];
const WT = {};
for (const t of WIKI_PAGES) { const j = JSON.parse(readRaw(`wiki/zh-${t}.json`)); WT[t] = { text: j.parse.wikitext, revid: j.parse.revid }; }
let LINK = new Map();
{
  const all = new Set();
  for (const t of WIKI_PAGES) for (const l of wikiLinks(WT[t].text)) all.add(l.target);
  try { LINK = await wikiPageInfo([...all], 'zh', 'lists'); } catch (e) { log('link info not fully cached:', e.message); gaps.push('维基百科内链坐标未完整缓存：' + e.message); }
}
// 页面本身无 {{coord}} 时，用其 Wikidata 条目的 P625（culture-fetch.mjs qidcoords）
{
  const QC = new Map();
  for (const f of fs.existsSync(rawPath('wikidata')) ? fs.readdirSync(rawPath('wikidata')).filter((x) => x.startsWith('qidcoords-')) : []) {
    for (const b of JSON.parse(fs.readFileSync(rawPath('wikidata/' + f), 'utf8')).results.bindings) { const id = qid(b.i.value); const pt = parsePoint(b.c.value); if (pt && !QC.has(id)) QC.set(id, pt); }
  }
  let filled = 0;
  for (const v of LINK.values()) if (v && v.lat == null && v.qid && QC.has(v.qid)) { [v.lon, v.lat] = QC.get(v.qid); v.viaWd = true; filled++; }
  log('link coords filled from Wikidata', filled);
}
const linkInfo = (t) => LINK.get(t) || null;
// 依次尝试 raw 里的链接，返回第一个坐标合格的
function coordFromLinks(raw, expect, prefer = 'first') {
  let ls = wikiLinks(raw);
  if (prefer === 'last') ls = ls.reverse();
  for (const l of ls) {
    const i = linkInfo(l.target);
    if (i && i.lat != null && coordOk(i.lon, i.lat, expect)) return { lon: i.lon, lat: i.lat, title: i.title, qid: i.qid, src: 'zhwiki' };
  }
  return null;
}
const mainTitle = (raw) => { for (const l of wikiLinks(raw)) { const i = linkInfo(l.target); if (i) return i; } return null; };

// ---------------- Wikidata ----------------
function wd(name) {
  const dir = rawPath('wikidata');
  const f = fs.readdirSync(dir).find((x) => x.startsWith(name + '-'));
  if (!f) { gaps.push('Wikidata 查询未缓存：' + name); return []; }
  return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).results.bindings;
}
const wikiTitleFromUrl = (u) => (u ? decodeURIComponent(u.replace(/^https:\/\/[a-z]+\.wikipedia\.org\/wiki\//, '')).replace(/_/g, ' ') : null);

// 游客量 P1174：每个条目取最新年份
const VIS = new Map();
for (const b of wd('visitors')) {
  const id = qid(b.i.value); const y = b.t ? +b.t.value.slice(0, 4) : null; const v = +b.v.value;
  const cur = VIS.get(id);
  if (!cur || (y || 0) > (cur.year || 0)) VIS.set(id, { value: v, year: y, ref: b.ref?.value || null, label: b.l?.value });
}

// 奇观条目核对（culture-fetch.mjs enrich）：qid → { cls: P31 英文标签集合, zh, en, coord }；zh 标题 → qid
const ENR = new Map();
for (const f of fs.existsSync(rawPath('wikidata')) ? fs.readdirSync(rawPath('wikidata')).filter((x) => x.startsWith('enrich-')) : []) {
  for (const b of JSON.parse(fs.readFileSync(rawPath('wikidata/' + f), 'utf8')).results.bindings) {
    const id = qid(b.i.value); const e = ENR.get(id) || { cls: new Set(), zh: null, en: null, coord: null }; ENR.set(id, e);
    if (b.clsEn) e.cls.add(b.clsEn.value); else if (b.cls) e.cls.add(qid(b.cls.value));
    if (!e.zh && b.zhwiki) e.zh = wikiTitleFromUrl(b.zhwiki.value);
    if (!e.en && b.enwiki) e.en = wikiTitleFromUrl(b.enwiki.value);
    if (!e.coord && b.coord) e.coord = parsePoint(b.coord.value);
  }
}
let ZHQ = new Map();
const PREV_ENRICH = haveRaw('enrich-candidates.json') ? JSON.parse(readRaw('enrich-candidates.json')) : null;
if (PREV_ENRICH) { try { ZHQ = await wikiPageInfo(PREV_ENRICH.zhTitles, 'zh', 'enrich'); } catch { ZHQ = new Map(); } }
// 奇观排名不采用的条目类别（P31 英文标签）：人物、山脉、高原、河流、地理区域、行政区 —— 这些条目的浏览量不代表景区本身
// 规则：人物、大学 → 一律不用；山脉、高原、河流、地理区域、行政区 → 只有当条目名就是景区核心名时才用（黄山风景区↔黄山、漓江景区↔漓江 可以；
//       壶关太行山大峡谷八泉峡↔太行山、帕米尔旅游区↔帕米尔高原、北京（通州）大运河文化旅游景区↔北运河 不行）
const REJECT_ALWAYS = /^(human|university|public university|higher education institution|research university)$/i;
const REJECT_BIG = /^(mountain range|plateau|river|geographic region|region|mountain system|county of the People's Republic of China|district of the People's Republic of China|county-level city|prefecture-level city|city of the People's Republic of China|autonomous county of the People's Republic of China|dynasty|historical country|province of China)$/i;
const coreName = (n) => t2s(n || '').replace(/（[^）]*）|\([^)]*\)/g, '').replace(/\s+/g, '').replace(/(国家级|国家)?(风景名胜区|风景旅游区|生态文化旅游区|文化旅游区|旅游景区|风景区|旅游区|景区|名胜区|公园|博物馆|博物院|纪念馆)$/, '');
const rejectedCls = (q, name, title) => {
  const e = q && ENR.get(q); if (!e) return null;
  const always = [...e.cls].filter((c) => REJECT_ALWAYS.test(c)); if (always.length) return always.join('/');
  const big = [...e.cls].filter((c) => REJECT_BIG.test(c)); if (!big.length || name == null) return null;
  const cn = coreName(name), ct = coreName(title);
  if (ct && (cn === ct || cn.split(/[—·\-－–、]/)[0] === ct)) return null;
  return big.join('/');
};

// 按中文名精确查 Wikidata 标签得到的坐标（culture-fetch.mjs labels 步骤；名单由本脚本写出）
const LABEL = new Map();
const labelWanted = new Set();
for (const f of fs.existsSync(rawPath('wikidata')) ? fs.readdirSync(rawPath('wikidata')).filter((x) => x.startsWith('labels-')) : []) {
  for (const b of JSON.parse(fs.readFileSync(rawPath('wikidata/' + f), 'utf8')).results.bindings) {
    const pt = parsePoint(b.c?.value); if (!pt) continue;
    const k = b.name.value; (LABEL.get(k) || LABEL.set(k, []).get(k)).push([pt[0], pt[1], qid(b.i.value)]);
  }
}
function coordFromLabel(names, expect) {
  for (const n of names) {
    if (!n) continue; labelWanted.add(n);
    for (const [lon, lat, q] of LABEL.get(n) || []) if (coordOk(lon, lat, expect)) return { lon, lat, qid: q, src: 'wikidata-label' };
  }
  return null;
}

// Nominatim 兜底（culture-fetch.mjs nominatim；只用缓存）
const nominatimWanted = [];
function coordFromNominatim(queries, expect) {
  nominatimWanted.push({ queries });
  for (const q of queries) {
    const f = `nominatim/${safeName(q)}.json`;
    if (!haveRaw(f)) continue;
    let arr = []; try { arr = JSON.parse(readRaw(f)); } catch { continue; }
    // 只接受名称吻合、类别合理的结果（Nominatim 会返回同名道路、学校、政府机关等噪声）
    const core = t2s(q.split(' ')[0]).replace(/(国家级自然保护区|自然保护区|风景名胜区|国家公园|国家级)$/g, '').replace(/^(北京|天津|上海|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|内蒙古|广西|西藏|宁夏|新疆)(省|市)?/, '');
    for (const r of arr) {
      const cls = r.category || r.class;
      if (!/^(tourism|leisure|boundary|natural|historic)$/.test(cls) || (cls === 'boundary' && r.type === 'administrative')) continue;
      const seg = t2s(String(r.name || r.display_name.split(',')[0]));
      if (core.length < 2 || !(seg.includes(core) || (seg.length >= 4 && core.includes(seg)))) continue;
      const lon = +r.lon, lat = +r.lat;
      if (coordOk(lon, lat, expect)) return { lon, lat, src: 'nominatim', osm: r.osm_type + '/' + r.osm_id, cls, hitName: seg };
    }
  }
  return null;
}

// ---------------- 输出容器 ----------------
const points = [];
const F = {}; // hex 计数
const newArr = () => new Float64Array(N);
for (const k of ['whs', 'whsCultural', 'whsNatural', 'wenbao', 'wenbaoEarly', 'a5', 'museum1', 'museums', 'theatres', 'historicCity', 'historicTown', 'historicVillage',
  'scenic', 'reserve', 'nationalPark', 'nationalParkPilot', 'ich', 'ichPerforming', 'protectedFrac', 'intlProtectedFrac', 'pageviews']) F[k] = newArr();
const countyCnt = {}; // field -> {adcode: n}
const bumpCounty = (field, code, v = 1) => { if (!code) return; (countyCnt[field] ||= {}); countyCnt[field][code] = (countyCnt[field][code] || 0) + v; };
function addPoint(kind, name, lon, lat, props = {}, countyHint = null) {
  const hex = hexOf(lon, lat);
  const county = countyHint || (hex >= 0 ? countyOfPoint(lon, lat, hex) : null);
  const p = { kind, name, lon: +lon.toFixed(5), lat: +lat.toFixed(5), hex, props };
  if (county) p.county = county;
  points.push(p);
  return p;
}

// =============== 1. 世界遗产 ===============
const whsSites = [];
{
  const x = new XMLParser().parse(readRaw('unesco/whc-list.xml'));
  const rows = x.query.row.filter((r) => /(^|,)China(,|$)/.test(r.states));
  const wdWhs = new Map();
  for (const b of wd('whs')) {
    const rawId = String(b.whsId.value);
    const mm = /^(\d+)/.exec(rawId); if (!mm) continue;
    const id = mm[1];
    const isMain = /^\d+(bis|ter|quater|rev)?$/.test(rawId); // 否则是组成部分，如 439-001 故宫
    // 同一编号可能有多个条目（遗产本体 + 组成部分，如澳门历史城区/议事亭前地），先按条目收集
    const byQ = wdWhs.get(id) || new Map(); wdWhs.set(id, byQ);
    const q = qid(b.i.value);
    const cur = byQ.get(q) || { qid: q, zh: b.l?.value ? t2s(b.l.value) : null, zhRaw: b.l?.value || null, zhwiki: null, enwiki: null, coords: [], isMain };
    const pt = parsePoint(b.coord?.value); if (pt) cur.coords.push(pt);
    if (!cur.zhwiki && b.zhwiki) cur.zhwiki = wikiTitleFromUrl(b.zhwiki.value);
    if (!cur.enwiki && b.enwiki) cur.enwiki = wikiTitleFromUrl(b.enwiki.value);
    byQ.set(q, cur);
  }
  // 选与 UNESCO 英文名最吻合的条目（enwiki 标题词重合度），其次有 zhwiki 的
  const words = (t) => new Set(String(t || '').toLowerCase().replace(/<[^>]+>/g, '').split(/[^a-z]+/).filter((w) => w.length > 2 && !['the', 'and', 'its', 'with', 'including'].includes(w)));
  const pickWhs = (id, siteName) => {
    const byQ = wdWhs.get(id); if (!byQ) return {};
    const ws = words(siteName); let best = null, bs = -1;
    for (const c of byQ.values()) { const cw = words(c.enwiki); let o = 0; for (const w of cw) if (ws.has(w)) o++; const sc = (c.isMain ? 100 : 0) + o * 10 + (c.zhwiki ? 3 : 0) + (c.enwiki ? 1 : 0) - (cw.size > ws.size + 3 ? 2 : 0); if (sc > bs) { bs = sc; best = c; } }
    const all = [...byQ.values()];
    const out = { ...best, coords: best.coords.concat(...all.filter((c) => c !== best).map((c) => c.coords)) };
    if (!out.isMain || !out.zh) out.zh = (all.find((c) => c.isMain && c.zh) || {}).zh || null; // 只用遗产本体的中文名，避免把组成部分名当成遗产名
    // 浏览量候选：本体及各组成部分条目的 zh/en 维基条目，外加与中文标签同名的 zh 条目（如 "长城"）
    out.zhTitles = [...new Set(all.flatMap((c) => [c.zhwiki, c.isMain ? c.zhRaw : null, c.isMain ? c.zh : null]).filter(Boolean))];
    out.enTitles = [...new Set(all.map((c) => c.enwiki).filter(Boolean))];
    // 浏览量按"条目实体"计：同一个 Wikidata 条目的 zh + en 文章相加（不再把 A 条目的 zh 和 B 条目的 en 拼在一起）
    out.entities = all.filter((c) => c.zhwiki || c.enwiki).map((c) => ({ qid: c.qid, zh: c.zhwiki, en: c.enwiki, coord: c.coords[0] || null, from: c.isMain ? 'whs-item' : 'whs-component' }));
    // 本体中文标签（如 "长城"）对应的 zh 条目本身是另一个 Wikidata 条目（Q12501），它的 en 条目（Great Wall of China）从 enrich 步骤取得
    out.labelTitles = [...new Set(all.filter((c) => c.isMain).flatMap((c) => [c.zhRaw, c.zh]).filter((t) => t && !all.some((x) => x.zhwiki === t)))];
    return out;
  };
  const parts = new Map(); // siteId -> [[lon,lat,label]]
  for (const b of wd('whsParts')) {
    const pid = b.parentId ? String(b.parentId.value).split(/[-.]/)[0] : null; if (!pid) continue;
    const pt = parsePoint(b.coord.value); if (!pt) continue;
    (parts.get(pid) || parts.set(pid, []).get(pid)).push([pt[0], pt[1], b.l?.value || qid(b.i.value)]);
  }
  const inChina = (lon, lat) => { const h = hexOfLonLat(lon, lat); return h >= 0 && G.hexes[h].land > 0 && G.hexes[h].prov; };
  // UNESCO 中文版名录（官方中文名；个别新遗产在中文页上仍是英文名，则退回 Wikidata 本体中文标签）
  const UNZH = new Map();
  if (haveRaw('unesco/whc-list-zh.html')) {
    const re = /\/zh\/list\/(\d+)"[^>]*>([^<]+)<\/a>/g; let m;
    const html = readRaw('unesco/whc-list-zh.html');
    while ((m = re.exec(html))) if (!UNZH.has(m[1])) UNZH.set(m[1], m[2].trim());
  } else gaps.push('UNESCO 中文版名录未下载，世界遗产中文名用 Wikidata 标签');
  const cjk = (s) => /[一-鿿]/.test(s || '');
  for (const r of rows) {
    const id = String(r.id_number);
    const pois = [].concat(r.geolocations?.poi || []).filter((p) => ['cn', 'mo', 'hk'].includes(p.iso2)).map((p) => [+p.longitude, +p.latitude]);
    const w = pickWhs(id, String(r.site));
    const comp = [...pois.map((p) => [p[0], p[1], null]), ...(parts.get(id) || [])].filter((p) => inChina(p[0], p[1]));
    // 主点：UNESCO 名录里第一个（中国境内）POI —— 官方给出的首要组成部分（如 439 明清故宫 → 北京故宫，而非沈阳故宫）；
    // UNESCO 没有 POI 时才用 Wikidata 本体坐标
    const firstPoi = pois.find((p) => inChina(p[0], p[1]));
    // 浏览量实体：遗产本体及组成部分条目 + 本体中文标签对应的条目（如 "长城" → Q12501 → en "Great Wall of China"）
    const ents = (w.entities || []).slice();
    for (const t of w.labelTitles || []) {
      const inf = ZHQ.get(t); if (!inf || !inf.qid) continue;
      if (ents.some((e) => e.qid === inf.qid || e.zh === inf.title)) continue;
      if (rejectedCls(inf.qid, null, null)) continue;
      const e = ENR.get(inf.qid) || {};
      ents.push({ qid: inf.qid, zh: e.zh || inf.title, en: e.en || null, coord: e.coord || (inf.lat != null ? [inf.lon, inf.lat] : null), from: 'zh-label' });
    }
    let best = null;
    for (const e of ents) { const v = (cachedViews(e.zh, 'zh') || 0) + (cachedViews(e.en, 'en') || 0); if (!best || v > best.v) best = { ...e, v }; }
    // 主点：离"浏览量最高的实体"最近的组成部分（UNESCO POI / Wikidata 组成部分，100 km 内）——
    //   如 439 明清故宫 → 北京故宫（Forbidden City 条目），438 长城 → 北京八达岭一带（Great Wall of China 条目坐标在怀柔），
    //   而不是 UNESCO 列表里排第一的嘉峪关或 Wikidata 本体坐标（沈阳）；没有浏览量实体时用 UNESCO 第一个 POI
    const cands = [...pois.filter((p) => inChina(p[0], p[1])), ...(w.coords || []).filter((c) => inChina(c[0], c[1])), ...comp];
    let main = null, mainSrc = null;
    if (best && best.v && best.coord && cands.length) {
      let bd = Infinity; for (const c of cands) { const d = distKm(c[0], c[1], best.coord[0], best.coord[1]); if (d < bd) { bd = d; main = c; } }
      if (bd > 100) main = null; else mainSrc = 'nearest-to-top-article';
    }
    if (!main) { main = firstPoi || (w.coords || []).find((c) => inChina(c[0], c[1])) || comp[0]; mainSrc = firstPoi ? 'unesco-poi' : 'wikidata'; }
    if (!main) { gaps.push(`世界遗产 ${id} ${r.site} 无可用坐标`); continue; }
    const hexes = new Set(comp.map((c) => hexOf(c[0], c[1])).filter((h) => h >= 0));
    hexes.add(hexOf(main[0], main[1]));
    const cat = r.category; // Cultural / Natural / Mixed
    const unzh = UNZH.get(id);
    const nameZh = cjk(unzh) ? unzh : (w.zh || (best && best.v && cjk(best.zh) ? best.zh : null));
    const site = { id, nameEn: stripWiki(String(r.site)).replace(/<[^>]+>/g, ''), nameZh, nameZhSrc: cjk(unzh) ? 'unesco-zh' : w.zh ? 'wikidata' : nameZh ? 'top-article' : 'none', category: cat, year: +r.date_inscribed, danger: !!+r.danger,
      transnational: !!+r.transnational, criteria: r.criteria_txt, url: r.http_url, qid: w.qid || null, zhwiki: w.zhwiki || null, enwiki: w.enwiki || null,
      lon: main[0], lat: main[1], mainSrc, hexes: [...hexes], nComponents: comp.length, zhTitles: w.zhTitles || [], enTitles: w.enTitles || [],
      entities: ents, labelTitles: w.labelTitles || [], best };
    whsSites.push(site);
    const per = Math.max(0.25, 1 / Math.sqrt(hexes.size)); // 遗产在多格分布时每格份额
    for (const h of hexes) {
      F.whs[h] += 1;
      if (cat !== 'Natural') F.whsCultural[h] += 1;
      if (cat !== 'Cultural') F.whsNatural[h] += 1;
    }
    site.perHexWeight = per;
    const p = addPoint('whs', site.nameZh || site.nameEn, main[0], main[1], { id: +id, nameEn: site.nameEn, category: cat, year: site.year, criteria: site.criteria,
      transnational: site.transnational || undefined, danger: site.danger || undefined, nHexes: hexes.size, url: site.url, qid: site.qid, mainSrc, nameZhSrc: site.nameZhSrc });
    site.point = p;
    // 组成部分点（去掉与主点同格的重复）
    const seen = new Set([p.hex]);
    for (const c of comp) { const h = hexOf(c[0], c[1]); if (h < 0 || seen.has(h)) continue; seen.add(h); addPoint('whs_part', c[2] || (site.nameZh || site.nameEn), c[0], c[1], { whsId: +id, site: site.nameZh || site.nameEn }); }
  }
  // 县统计：每个遗产按其覆盖的县各计 1
  for (const s of whsSites) { const cs = new Set(s.hexes.map((h) => G.hexes[h].county).filter(Boolean)); for (const c of cs) bumpCounty('whs', c); }
  log('WHS', whsSites.length, 'cultural', whsSites.filter((s) => s.category === 'Cultural').length, 'natural', whsSites.filter((s) => s.category === 'Natural').length, 'mixed', whsSites.filter((s) => s.category === 'Mixed').length);
}

// =============== 2. 全国重点文物保护单位（Wikidata） ===============
const BATCH_BY_YEAR = { 1961: 1, 1982: 2, 1988: 3, 1996: 4, 2001: 5, 2006: 6, 2013: 7, 2019: 8 };
function wenbaoClass(type, name) {
  const s = (type || '') + ' ' + (name || '');
  if (/石窟|石刻|摩崖|造像|碑|岩画|经幢/.test(s)) return '石窟寺及石刻';
  if (/遗址|故城|城址|窑址|遺址|考古/.test(s) && !/旧址/.test(s)) return '古遗址';
  if (/墓|陵|坟|墳/.test(s)) return '古墓葬';
  if (/旧址|故居|纪念|烈士|会址|工业遗产|近代|革命/.test(s)) return '近现代重要史迹及代表性建筑';
  if (/寺|庙|塔|桥|楼|宫|祠|观|殿|建筑|城墙|园林|民居|宅|书院|牌坊|堂|衙|阁|会馆|长城|关|堡|园|庄|清真|教堂|戏台/.test(s)) return '古建筑';
  return '其他';
}
let wenbaoNoCoord = 0, wenbaoFallback = 0, WENBAO_UNITS = 0, WENBAO_MERGED = 0;
{
  const items = new Map();
  for (const b of wd('wenbao')) {
    const id = qid(b.i.value);
    const it = items.get(id) || { id, name: b.l?.value || null, coords: null, adm: new Set(), years: [], types: new Set(), zhwiki: wikiTitleFromUrl(b.zhwiki?.value) };
    const pt = parsePoint(b.coord?.value); if (pt && !it.coords) it.coords = pt;
    if (b.admL) it.adm.add(b.admL.value);
    if (b.start) it.years.push(+b.start.value.slice(0, 4));
    if (b.typeL && b.typeL.value !== '文物保护单位') it.types.add(b.typeL.value);
    items.set(id, it);
  }
  // Wikidata 常把一处国保拆成多个条目（本体 + 各组成部分，P361 指向本体）。合并规则：
  //   P361 父条目本身也是国保 → 归入父条目（沿链找根）；父条目不是国保但被 ≥2 个国保条目共用 → 这些条目算一处。
  //   每个合并后的单位在每个省只计 1 次（跨省单位如长城、大运河各省各计 1，与各省公布口径一致）；被合并的条目仍作为点输出（props.unit）
  const parentOf = new Map(), sharedKids = new Map();
  for (const b of wd('wenbaoParts')) {
    const c = qid(b.i.value), p = qid(b.p.value); if (c === p) continue;
    if (b.pw) { if (!parentOf.has(c)) parentOf.set(c, p); }
    else (sharedKids.get(p) || sharedKids.set(p, new Set()).get(p)).add(c);
  }
  const rootOf = (q) => { let cur = q; const seen = new Set(); while (parentOf.has(cur) && !seen.has(cur) && items.has(parentOf.get(cur))) { seen.add(cur); cur = parentOf.get(cur); } return cur; };
  const unitOf = new Map();
  for (const id of items.keys()) unitOf.set(id, rootOf(id));
  for (const [p, kids] of sharedKids) { const ks = [...kids].filter((k) => items.has(k) && unitOf.get(k) === k); if (ks.length >= 2) for (const k of ks) unitOf.set(k, 'P:' + p); }
  const unitSeen = new Set(); let wenbaoMerged = 0;
  const ordered = [...items.values()].sort((a, b) => (unitOf.get(a.id) === a.id ? 0 : 1) - (unitOf.get(b.id) === b.id ? 0 : 1));
  for (const it of ordered) {
    const y = it.years.length ? Math.min(...it.years) : null;
    const batch = y ? BATCH_BY_YEAR[y] || null : null;
    const type = [...it.types][0] || null;
    let lon, lat, geo = 'wikidata', county = null;
    if (it.coords) { [lon, lat] = it.coords; }
    else {
      // 无坐标：用 P131 行政区名在全国县表里唯一匹配
      for (const a of it.adm) {
        const m = counties.filter((u) => u.name === t2s(a));
        if (m.length === 1) { county = m[0].adcode; const h = seatHexOfCounty(county); if (h >= 0) { [lon, lat] = hexLL(h); geo = 'county'; } break; }
      }
      if (lon == null) { wenbaoNoCoord++; continue; }
      wenbaoFallback++;
    }
    const h = hexOf(lon, lat);
    if (h < 0 || !G.hexes[h].prov) continue; // 坐标在网格外（如南海诸岛）
    const unit = unitOf.get(it.id);
    const p = addPoint('wenbao', it.name || it.id, lon, lat, { batch, type, cls: wenbaoClass(type, it.name), qid: it.id, geo: geo === 'county' ? 'county' : undefined, unit: unit !== it.id ? unit : undefined }, county);
    const uk = unit + '|' + G.hexes[p.hex].prov;
    if (unitSeen.has(uk)) { p.props.merged = true; wenbaoMerged++; continue; }
    unitSeen.add(uk);
    F.wenbao[p.hex] += 1; if (batch && batch <= 3) F.wenbaoEarly[p.hex] += 1;
    bumpCounty('wenbao', p.county);
  }
  log('wenbao', items.size, 'no coords', wenbaoNoCoord, 'county fallback', wenbaoFallback, 'merged (P361)', wenbaoMerged, 'units counted', unitSeen.size);
  WENBAO_UNITS = unitSeen.size; WENBAO_MERGED = wenbaoMerged;
  if (wenbaoNoCoord) gaps.push(`全国重点文物保护单位：Wikidata 中 ${wenbaoNoCoord} 个条目既无坐标也无法按 P131 唯一定位到县，未计入`);
}

// =============== 3. 5A 景区（维基百科名录表 + 链接坐标） ===============
const wdA5 = new Map();
for (const b of wd('a5')) { const t = wikiTitleFromUrl(b.zhwiki?.value); const pt = parsePoint(b.coord?.value); if (t && pt && !wdA5.has(t)) wdA5.set(t, { pt, qid: qid(b.i.value) }); }
const a5List = [];
let A5_CITY = {}, A5_PROV = {}, A5_OFFICIAL = 0, A5_RECON = [], A5_WIKI_SUM = 0;
{
  const tabs = parseWikitables(WT['国家5A级旅游景区'].text).filter((t) => t.headers.some((h) => /景[點点]名称/.test(stripWiki(h))));
  const provCounts = {};
  for (const tb of tabs) {
    const hi = (re) => tb.headers.findIndex((h) => re.test(stripWiki(h)));
    const iP = hi(/省级/), iN = hi(/个数/), iC = hi(/地级/), iX = hi(/县级/), iS = hi(/景[點点]名称/), iB = hi(/批次/);
    for (const row of tb.rows.slice(1)) {
      if (row.length < 5) continue;
      const provRaw = row[iP]?.raw || '', cityRaw = row[iC]?.raw || '', ctyRaw = row[iX]?.raw || '', siteRaw = row[iS]?.raw || '', batchRaw = row[iB]?.raw || '';
      const prov = provOf(provRaw); if (!prov) { gaps.push('5A 表无法识别省份：' + stripWiki(provRaw)); continue; }
      provCounts[prov] = +stripWiki(row[iN]?.raw || '') || provCounts[prov];
      const name = stripWiki(siteRaw).replace(/\s+/g, '');
      if (!name) continue;
      const bt = stripWiki(batchRaw.replace(/<br\s*\/?>/g, ' '));
      const lastCancel = bt.lastIndexOf('取消'), lastRestore = Math.max(bt.lastIndexOf('恢复'), bt.lastIndexOf('復'));
      const revoked = lastCancel >= 0 && lastRestore < lastCancel;
      const date = (/(\d{4})\/(\d{2})\/(\d{2})/.exec(bt) || [])[0] || null;
      const city = findCity(cityRaw, prov) || (prov % 10000 === 0 && [110000, 120000, 310000, 500000].includes(prov) ? prov : null);
      const county = /跨/.test(stripWiki(ctyRaw)) ? null : findCounty(ctyRaw, prov, city);
      // 一个景区跨县时维基分多行（如 “金山（金山·焦山·北固山旅游景区）”），按括号里的官方名合并计数
      // 括号可嵌套，如 “土楼永定（土楼（永定·南靖）旅游景区）”：取第一个 “（” 到末尾 “）” 之间
      const gm = /^[^（]+（(.+(?:景区|旅游区|名胜区))）$/.exec(name);
      const group = prov + ':' + (gm ? gm[1] : name);
      a5List.push({ prov, city, county, name, siteRaw, revoked, date, group, ctyText: stripWiki(ctyRaw), cityText: stripWiki(cityRaw) });
    }
  }
  let geoStat = { zhwiki: 0, wikidata: 0, county: 0, city: 0, none: 0 };
  for (const a of a5List) {
    if (a.revoked) continue;
    const expect = { prov: a.prov, city: a.county ? null : a.city, county: a.county };
    let c = coordFromLinks(a.siteRaw, expect);
    if (!c) { for (const l of wikiLinks(a.siteRaw)) { const i = linkInfo(l.target); const w = i && wdA5.get(i.title); if (w && coordOk(w.pt[0], w.pt[1], expect)) { c = { lon: w.pt[0], lat: w.pt[1], title: i.title, qid: w.qid, src: 'wikidata' }; break; } } }
    if (!c) c = coordFromLabel([a.name, a.name.replace(/(旅游|风景|文化)*(景区|区)$/, '')], expect);
    else labelWanted.add(a.name);
    let geo = c ? c.src : null;
    if (!c && a.county) { const h = seatHexOfCounty(a.county); if (h >= 0) { const [lon, lat] = hexLL(h); c = { lon, lat }; geo = 'county'; } }
    if (!c && a.city) { const h = seatHexOfCity(a.city); if (h >= 0) { const [lon, lat] = hexLL(h); c = { lon, lat }; geo = 'city'; } }
    if (!c) { geoStat.none++; gaps.push('5A 景区无法定位：' + a.name); continue; }
    geoStat[geo]++;
    const mt = mainTitle(a.siteRaw);
    a.title = c.title || mt?.title || null; a.qid = c.qid || mt?.qid || null;
    const vis = a.qid ? VIS.get(a.qid) : null;
    a.point = addPoint('a5', a.name, c.lon, c.lat, { date: a.date, county: a.ctyText || undefined, geo, wiki: a.title || undefined, qid: a.qid || undefined,
      visitors: vis ? vis.value : undefined, visitorsYear: vis ? vis.year || undefined : undefined }, a.county || null);
    F.a5[a.point.hex] += 1;
    if (a.group !== a.prov + ':' + a.name) a.point.props.group = a.group.split(':')[1];
  }
  // 县/市/省计数：同一官方景区只计一次
  const sets = { county: new Map(), city: new Map(), prov: new Map() };
  for (const a of a5List) if (a.point && a.point.county) {
    const u = C.byAdcode[a.point.county]; if (!u) continue;
    for (const [lv, code] of [['county', u.adcode], ['city', u.city], ['prov', u.prov]]) { const m = sets[lv]; (m.get(code) || m.set(code, new Set()).get(code)).add(a.group); }
  }
  for (const [c, st] of sets.county) bumpCounty('a5', c, st.size);
  A5_CITY = Object.fromEntries([...sets.city].map(([k, v]) => [k, v.size]));
  A5_PROV = Object.fromEntries([...sets.prov].map(([k, v]) => [k, v.size]));
  A5_OFFICIAL = new Set(a5List.filter((a) => a.point).map((a) => a.group)).size;
  // 与维基表 "个数" 列核对（该列按省手填，可能未随摘牌/复牌更新）
  A5_RECON = Object.entries(provCounts).filter(([p, n]) => (A5_PROV[p] || 0) !== n).map(([p, n]) => ({ prov: +p, name: provByCode[p], wikiCount: n, layerCount: A5_PROV[p] || 0,
    rows: a5List.filter((a) => a.prov === +p).map((a) => a.name + (a.revoked ? '（已摘牌）' : '')) }));
  A5_WIKI_SUM = Object.values(provCounts).reduce((s, v) => s + v, 0);
  log('5A province mismatches vs wiki 个数', JSON.stringify(A5_RECON.map((r) => [r.name, r.wikiCount, r.layerCount])));
  const active = a5List.filter((a) => !a.revoked).length;
  log('5A rows', a5List.length, 'active', active, 'revoked', a5List.length - active, geoStat, 'sum of province counts', Object.values(provCounts).reduce((s, v) => s + v, 0));
}

// =============== 4. 国家一级博物馆 ===============
const museum1 = [];
{
  const tabs = parseWikitables(WT['国家一级博物馆'].text).filter((t) => t.headers.some((h) => /博物馆名称/.test(h)));
  const seen = new Set();
  for (const tb of tabs) for (const row of tb.rows.slice(1)) {
    const raw = row[0]?.raw || ''; if (!raw) continue;
    if (/<s>/.test(raw) || /降级/.test(raw)) continue;
    const name = stripWiki(raw).replace(/\s+/g, '');
    if (seen.has(name)) continue; seen.add(name);
    const batch = +stripWiki(row[1]?.raw || '') || null;
    const provTxt = stripWiki(row[2]?.raw || '');
    const prov = provTxt === '中央' ? null : provOf(provTxt);
    const expect = { prov };
    let c = coordFromLinks(raw, expect), geo = c ? 'zhwiki' : null;
    if (!c) { c = coordFromLabel([name, stripWiki(wikiLinks(raw)[0]?.text || '')], expect); geo = c ? c.src : null; } else labelWanted.add(name);
    // Nominatim 结果必须落在名称所指的市（如 "南昌汉代海昏侯国遗址博物馆" → 南昌市）；名称只带省名（"江西省…"）时，
    // 结果名称须与馆名完全一致，或为 tourism 类且与去掉省名后的馆名（≥6 字）一致 —— 否则会把 "江西省革命烈士纪念堂" 匹配到井冈山的同名纪念碑
    if (!c) {
      const cityN = prov ? findCity(name, prov) : null;
      const ps = prov ? provShort(provByCode[prov]) : '';
      const provPrefixed = prov && !cityN && prov % 10000 === 0 && ![110000, 120000, 310000, 500000].includes(prov) && name.startsWith(ps);
      c = coordFromNominatim([name], { prov, city: cityN || null });
      if (c && provPrefixed) {
        const stripped = t2s(name.slice(ps.length).replace(/^(省|自治区|壮族自治区|回族自治区|维吾尔自治区)/, ''));
        const ok = c.hitName === t2s(name) || (c.cls === 'tourism' && stripped.length >= 6 && c.hitName === stripped);
        if (!ok) { gaps.push('一级博物馆 Nominatim 结果名称不够确定，弃用：' + name + ' → ' + c.hitName); c = null; }
      }
      geo = c ? c.src : null;
    }
    if (!c && prov) { // 按名称里的地名找县/市
      const cty = findCounty(name, prov); const city = findCity(name, prov);
      const h = cty ? seatHexOfCounty(cty) : city ? seatHexOfCity(city) : seatHexOfCity(prov);
      if (h >= 0) { const [lon, lat] = hexLL(h); c = { lon, lat }; geo = cty ? 'county' : city ? 'city' : 'province-proxy'; if (!cty && !city) gaps.push('一级博物馆仅定位到省内人口最多的格（代理点）：' + name); }
    }
    if (!c) { gaps.push('一级博物馆无法定位：' + name); continue; }
    const mt = mainTitle(raw);
    const q = c.qid || mt?.qid || null; const vis = q ? VIS.get(q) : null;
    const m = { name, batch, prov, title: c.title || mt?.title || null, qid: q };
    m.point = addPoint('museum1', name, c.lon, c.lat, { batch, geo, wiki: m.title || undefined, qid: q || undefined, visitors: vis ? vis.value : undefined, visitorsYear: vis ? vis.year || undefined : undefined });
    F.museum1[m.point.hex] += 1; bumpCounty('museum1', m.point.county);
    museum1.push(m);
  }
  log('museum1', museum1.length, 'geo fallbacks', museum1.filter((m) => m.point.props.geo !== 'zhwiki').map((m) => m.name + ':' + m.point.props.geo).join(' '));
}

// =============== 5. 国家历史文化名城 ===============
const histCities = [];
const cityHistFlag = {};
{
  const tabs = parseWikitables(WT['国家历史文化名城'].text);
  // 按省份分列的表：第一列是省
  const tb = tabs.find((t) => t.rows.filter((r) => r.length >= 2 && provOf(r[0].raw) && r[1].raw.includes('、')).length > 20);
  for (const row of tb.rows) {
    if (row.length < 2) continue;
    const prov = provOf(row[0].raw); if (!prov) continue;
    // 顶层按 、 切分（链接内部不会有 、）
    for (let part of row[1].raw.split('、')) {
      part = part.trim(); if (!part) continue;
      const ls = wikiLinks(part);
      const mZhu = /主体在今([^）)]*)/.exec(part);
      let cand = [];
      if (mZhu) cand = wikiLinks(mZhu[1]).map((l) => l.target).concat([stripWiki(mZhu[1])]);
      for (const l of ls) cand.push(l.target, l.text);
      cand.push(stripWiki(part).replace(/（.*$/, '').replace(/[“”"]/g, ''));
      let unit = null;
      for (const s of cand) { unit = exactUnit(s.replace(/\s*\(.*\)$/, ''), prov); if (unit) break; }
      if (!unit) { for (const s of cand) { const cc = findCounty(s, prov); if (cc) { unit = { level: 'county', code: cc }; break; } } }
      const label = stripWiki(part).replace(/（.*$/, '').replace(/[“”"]/g, '');
      if (!unit) { gaps.push('历史文化名城无法匹配行政区：' + label); continue; }
      if (histCities.some((h) => h.unit.code === unit.code)) continue; // 如 海口/琼山 同指一处时去重
      const h = unit.level === 'city' ? seatHexOfCity(unit.code) : seatHexOfCounty(unit.code);
      const [lon, lat] = hexLL(h);
      const p = addPoint('historic_city', label, lon, lat, { level: unit.level, adcode: unit.code }, unit.level === 'county' ? unit.code : null);
      F.historicCity[h] = 1;
      const cityCode = unit.level === 'city' ? unit.code : C.byAdcode[unit.code].city;
      cityHistFlag[cityCode] = (cityHistFlag[cityCode] || 0) + 1;
      bumpCounty('historicCity', unit.level === 'county' ? unit.code : G.hexes[h].county);
      histCities.push({ label, unit, point: p });
    }
  }
  log('historic cities', histCities.length);
}

// =============== 6. 中国历史文化名镇 / 名村 ===============
function parseTownVillage(page, kind, field) {
  const lines = WT[page].text.split('\n');
  let prov = null, n = 0, geoStat = {};
  for (const line of lines) {
    const hm = /^===\s*(.+?)\s*===\s*$/.exec(line);
    if (hm) { prov = provOf(hm[1]); continue; }
    if (!prov || !/^\*\s*/.test(line)) continue;
    const body = line.replace(/^\*\s*/, '');
    const bm = /（(\d+)）\s*$/.exec(body); const batch = bm ? +bm[1] : null;
    const name = stripWiki(body).replace(/（\d+）\s*$/, '').trim();
    if (!name) continue;
    const county = findCounty(body, prov);
    const expect = { prov, county };
    let c = coordFromLinks(body, expect, 'last'), geo = c ? 'zhwiki' : null;
    if (!c && county) { const h = seatHexOfCounty(county); if (h >= 0) { const [lon, lat] = hexLL(h); c = { lon, lat }; geo = 'county'; } }
    if (!c) { const city = findCity(body, prov); const h = city ? seatHexOfCity(city) : -1; if (h >= 0) { const [lon, lat] = hexLL(h); c = { lon, lat }; geo = 'city'; } }
    if (!c) { gaps.push(`${kind === 'historic_town' ? '历史文化名镇' : '历史文化名村'}无法定位：${name}`); continue; }
    geoStat[geo] = (geoStat[geo] || 0) + 1;
    const p = addPoint(kind, name, c.lon, c.lat, { batch, geo }, county);
    F[field][p.hex] += 1; bumpCounty(field, p.county); n++;
  }
  log(page, n, geoStat);
}
parseTownVillage('中国历史文化名镇', 'historic_town', 'historicTown');
parseTownVillage('中国历史文化名村', 'historic_village', 'historicVillage');

// =============== 7. OSM 保护地（中心点，用于名称匹配定位） ===============
const osmProtected = [];
if (haveRaw('osm/protected.json')) {
  for (const e of JSON.parse(readRaw('osm/protected.json')).elements) {
    const name = e.tags?.name || e.tags?.['name:zh']; if (!name) continue;
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon; if (lat == null) continue;
    osmProtected.push({ name: t2s(name), lon, lat, tags: e.tags, type: e.type, id: e.id });
  }
} else gaps.push('OSM 保护地（Overpass）未下载，自然保护区/风景名胜区只能用维基坐标定位');
function osmFind(core, expect, re) {
  if (!core || core.length < 2) return null;
  const c = osmProtected.filter((o) => o.name.includes(core) && (!re || re.test(o.name)) && coordOk(o.lon, o.lat, expect));
  if (!c.length) return null;
  c.sort((a, b) => (a.type === 'relation' ? -1 : 0) - (b.type === 'relation' ? -1 : 0) || a.name.length - b.name.length);
  return c[0];
}

// =============== 8. 国家级风景名胜区 ===============
{
  const tabs = parseWikitables(WT['国家级风景名胜区'].text).filter((t) => t.headers.some((h) => /风景名胜区/.test(h)));
  let n = 0, geoStat = {};
  for (const tb of tabs) for (const row of tb.rows.slice(1)) {
    if (row.length < 2) continue;
    const prov = provOf(row[0].raw); if (!prov) continue;
    const raw = row[1].raw; const name = stripWiki(raw).replace(/\s+/g, '');
    const batch = stripWiki(row[2]?.raw || '');
    const core = name.replace(/风景名胜区$/, '').split(/[-—–·]/)[0];
    let c = null, geo = null;
    const o = osmFind(core, { prov }, /风景|名胜|景区/);
    if (o) { c = o; geo = 'osm'; }
    { const lc = coordFromLabel([name, '国家级' + name], { prov }); if (!c && lc) { c = lc; geo = lc.src; } }
    if (!c) { c = coordFromLinks(raw, { prov }); geo = c ? 'zhwiki' : null; }
    if (!c) { c = coordFromNominatim([name, core + ' ' + provByCode[prov]], { prov }); geo = c ? c.src : null; }
    if (!c) { const cty = findCounty(name, prov); const h = cty ? seatHexOfCounty(cty) : -1; if (h >= 0) { const [lon, lat] = hexLL(h); c = { lon, lat }; geo = 'county'; } }
    if (!c) { gaps.push('国家级风景名胜区无法定位：' + name); continue; }
    c = snapToProv(c, prov); if (c.snapped) { geo += '+snap'; gaps.push('国家级风景名胜区坐标落在外省主导格，已挪到最近的本省格：' + name); }
    geoStat[geo] = (geoStat[geo] || 0) + 1;
    const p = addPoint('scenic_area', name, c.lon, c.lat, { batch, geo });
    F.scenic[p.hex] += 1; bumpCounty('scenic', p.county); n++;
  }
  log('scenic areas', n, geoStat);
}

// =============== 9. 国家级自然保护区 ===============
{
  const lines = WT['中华人民共和国国家级自然保护区列表'].text.split('\n');
  let prov = null, n = 0, geoStat = {};
  for (const line of lines) {
    if (/^\*[^*]/.test(line)) { const p = provOf(line); if (p) prov = p; continue; }
    if (!prov || !/^\*\*/.test(line)) continue;
    const body = line.replace(/^\*\*\s*/, '');
    const name = stripWiki(body).replace(/\s+/g, '').replace(/\*$/, '');
    if (!/保护区/.test(name)) continue;
    const core = name.replace(/国家级自然保护区$/, '').replace(/^(新疆|甘肃|青海|四川|云南|西藏|内蒙古|黑龙江|吉林|辽宁|河北|山西|陕西|河南|湖北|湖南|江西|安徽|浙江|福建|广东|广西|海南|贵州|重庆|宁夏|山东|江苏|天津|北京|上海)/, '');
    let c = null, geo = null;
    const o = osmFind(core, { prov }, /保护区/);
    if (o) { c = o; geo = 'osm'; }
    { const lc = coordFromLabel([name, name.replace(/国家级自然保护区$/, '自然保护区')], { prov }); if (!c && lc) { c = lc; geo = lc.src; } }
    if (!c) { c = coordFromLinks(body, { prov }); geo = c ? 'zhwiki' : null; }
    if (!c) { c = coordFromNominatim([name, core + '自然保护区'], { prov }); geo = c ? c.src : null; }
    if (!c) { const cty = findCounty(name, prov); const h = cty ? seatHexOfCounty(cty) : -1; if (h >= 0) { const [lon, lat] = hexLL(h); c = { lon, lat }; geo = 'county'; } }
    if (!c) { gaps.push('国家级自然保护区无法定位：' + name); continue; }
    const cross = /\*\s*$/.test(body);
    if (!cross) { c = snapToProv(c, prov); if (c.snapped) { geo += '+snap'; gaps.push('国家级自然保护区坐标落在外省主导格，已挪到最近的本省格：' + name); } }
    geoStat[geo] = (geoStat[geo] || 0) + 1;
    const p = addPoint('nature_reserve', name, c.lon, c.lat, { geo, crossProvince: cross || undefined });
    F.reserve[p.hex] += 1; bumpCounty('reserve', p.county); n++;
  }
  log('nature reserves', n, geoStat);
}

// =============== 10. 国家公园 ===============
const parks = [];
{
  const text = WT['中华人民共和国国家公园'].text;
  const tabs = parseWikitables(text).filter((t) => t.headers.some((h) => /名称/.test(h)));
  tabs.forEach((tb, ti) => {
    const status = ti === 0 ? 'established' : 'pilot';
    for (const row of tb.rows.slice(1)) {
      const raw = row[0]?.raw || ''; const name = stripWiki(raw).replace(/^scope="row"\s*\|/, '').trim();
      if (!name) continue;
      const locRaw = row[2]?.raw || '';
      const provs = wikiLinks(locRaw).map((l) => provOf(l.target)).filter(Boolean);
      const areaM = /([\d,.]+)\s*平方千米/.exec(stripWiki(row[4]?.raw || ''));
      const areaKm2 = areaM ? +areaM[1].replace(/,/g, '') : null;
      const since = (/\{\{dts\|(\d{4})\|(\d+)\|(\d+)\}\}/.exec(row[3]?.raw || '') || []).slice(1, 4).join('-') || null;
      let c = coordFromLinks(raw, { prov: provs.length === 1 ? provs[0] : null });
      let geo = c ? 'zhwiki' : null;
      { const lc = coordFromLabel([name], { prov: provs.length === 1 ? provs[0] : null }); if (!c && lc) { c = lc; geo = lc.src; } }
      if (!c) { const o = osmFind(name.replace(/国家公园$/, '').replace(/^(福建|湖北|云南|浙江|湖南|北京|青海)/, ''), { prov: provs[0] || null }, /国家公园/); if (o) { c = o; geo = 'osm'; } }
            if (!c) { c = coordFromNominatim([name], { prov: provs.length === 1 ? provs[0] : null }); geo = c ? c.src : null; }
      if (!c) { gaps.push('国家公园无法定位：' + name); continue; }
      const p = addPoint('national_park', name, c.lon, c.lat, { status, areaKm2, since, provinces: provs, geo });
      F.nationalPark[p.hex] += 1; if (status === 'pilot') F.nationalParkPilot[p.hex] += 1; bumpCounty('nationalPark', p.county);
      parks.push({ name, status, title: mainTitle(raw)?.title || null, point: p });
    }
  });
  log('national parks', parks.map((p) => p.name + '(' + p.status + ')').join(' '));
}

// =============== 11. 多边形覆盖：OSM 国家公园/国家级自然保护区边界；WDPA 国际保护地 ===============
const hexLon = Float64Array.from(G.hexes, (h) => h.lon), hexLat = Float64Array.from(G.hexes, (h) => h.lat);
// 每格 7 个采样点（中心 + 6 个半径一半处），用经纬度近似
const SAMPLE = [[0, 0]].concat([0, 1, 2, 3, 4, 5].map((k) => [Math.cos(Math.PI / 3 * k + Math.PI / 6) * 0.5, Math.sin(Math.PI / 3 * k + Math.PI / 6) * 0.5]));
function pip(x, y, rings) { let inside = false; for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside; } return inside; }
function rasterize(polys, target) { // polys: [[ring,...], ...] 每个 polygon 的 ring 列表
  const R = G.hexSizeM / 1000; // km
  for (const rings of polys) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rings) for (const [x, y] of r) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    for (let i = 0; i < N; i++) {
      const lo = hexLon[i], la = hexLat[i];
      if (lo < x0 - 0.3 || lo > x1 + 0.3 || la < y0 - 0.3 || la > y1 + 0.3) continue;
      const dLat = R / 111, dLon = R / (111 * Math.cos(la * Math.PI / 180));
      let k = 0; for (const [sx, sy] of SAMPLE) if (pip(lo + sx * dLon, la + sy * dLat, rings)) k++;
      if (k) target[i] = Math.min(1, target[i] + k / SAMPLE.length);
    }
  }
}
let protectedNamed = 0;
if (haveRaw('osm/protectedGeom.json')) {
  const els = JSON.parse(readRaw('osm/protectedGeom.json')).elements;
  const polys = [];
  for (const e of els) {
    const name = t2s(e.tags?.name || ''); if (!/国家公园|国家级自然保护区/.test(name) && e.tags?.boundary !== 'national_park') continue;
    if (e.type === 'way' && e.geometry) { const r = e.geometry.map((g) => [g.lon, g.lat]); if (r.length > 3) { polys.push([r]); protectedNamed++; } }
    if (e.type === 'relation' && e.members) {
      // 外环、内环都放进同一 ring 列表，奇偶规则处理洞；先把首尾相接的 way 串起来
      const segs = e.members.filter((m) => m.type === 'way' && m.geometry).map((m) => m.geometry.map((g) => [g.lon, g.lat]));
      const rings = [];
      const pool = segs.slice();
      while (pool.length) {
        let ring = pool.shift();
        let guard = 0;
        while ((ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) && guard++ < 5000) {
          const end = ring[ring.length - 1];
          const k = pool.findIndex((s) => (s[0][0] === end[0] && s[0][1] === end[1]) || (s[s.length - 1][0] === end[0] && s[s.length - 1][1] === end[1]));
          if (k < 0) break;
          const s = pool.splice(k, 1)[0];
          ring = ring.concat(s[0][0] === end[0] && s[0][1] === end[1] ? s.slice(1) : s.slice().reverse().slice(1));
        }
        if (ring.length > 3) rings.push(ring);
      }
      if (rings.length) { polys.push(rings); protectedNamed++; }
    }
  }
  rasterize(polys, F.protectedFrac);
  log('OSM protected polygons', protectedNamed);
} else gaps.push('OSM 国家公园/国家级自然保护区边界（Overpass out geom）未下载，protectedFrac 为空');
{
  const base = rawPath('wdpa/x');
  const polys = [];
  const desigs = {};
  if (fs.existsSync(base)) {
    for (const d of fs.readdirSync(base).filter((x) => /_shp_\d$/.test(x))) {
      const shp = path.join(base, d, 'WDPA_WDOECM_Nov2026_Public_CHN_shp-polygons');
      if (!fs.existsSync(shp + '.shp')) continue;
      const src = await shapefile.open(shp + '.shp', shp + '.dbf', { encoding: 'utf-8' });
      for (;;) {
        const r = await src.read(); if (r.done) break;
        const g = r.value.geometry; if (!g) continue;
        desigs[r.value.properties.DESIG_ENG] = (desigs[r.value.properties.DESIG_ENG] || 0) + 1;
        if (g.type === 'Polygon') polys.push(g.coordinates);
        else if (g.type === 'MultiPolygon') for (const pc of g.coordinates) polys.push(pc);
      }
    }
    rasterize(polys, F.intlProtectedFrac);
    log('WDPA polygons', polys.length, desigs);
  } else gaps.push('WDPA 中国 shapefile 未解压到 raw/culture/wdpa/x');
}

// =============== 12. OSM / Wikidata 博物馆与剧院 ===============
function countOsm(file, field, filt = () => true) {
  if (!haveRaw(file)) return -1;
  let n = 0;
  for (const e of JSON.parse(readRaw(file)).elements) {
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon; if (lat == null || !filt(e)) continue;
    const h = hexOfLonLat(lon, lat); if (h < 0 || !G.hexes[h].prov) continue;
    F[field][h] += 1; bumpCounty(field, countyOfPoint(lon, lat, h)); n++;
  }
  return n;
}
let museumSrc = 'osm', theatreSrc = 'osm';
let nm = countOsm('osm/museums.json', 'museums');
if (nm < 0) { museumSrc = 'wikidata'; nm = 0; for (const b of wd('museums')) { const pt = parsePoint(b.coord.value); const h = pt ? hexOfLonLat(pt[0], pt[1]) : -1; if (h >= 0 && G.hexes[h].prov) { F.museums[h]++; bumpCounty('museums', G.hexes[h].county); nm++; } } gaps.push('OSM 博物馆未下载，博物馆数改用 Wikidata（明显偏少）'); }
let nt = countOsm('osm/theatres.json', 'theatres');
if (nt < 0) { theatreSrc = 'wikidata'; nt = 0; for (const b of wd('theatres')) { const pt = parsePoint(b.coord.value); const h = pt ? hexOfLonLat(pt[0], pt[1]) : -1; if (h >= 0 && G.hexes[h].prov) { F.theatres[h]++; bumpCounty('theatres', G.hexes[h].county); nt++; } } gaps.push('OSM 剧院未下载，剧院数改用 Wikidata（明显偏少）'); }
log('museums', museumSrc, nm, 'theatres', theatreSrc, nt);

// =============== 13. 国家级非物质文化遗产代表性项目（中国非物质文化遗产网） ===============
const ichProv = {}; let ichItems = 0, ichUnplaced = 0, ichByCode = 0; const ichCats = {};
{
  const files = fs.existsSync(rawPath('ihchina')) ? fs.readdirSync(rawPath('ihchina')).filter((f) => /^project-p\d+\.json$/.test(f)) : [];
  const seen = new Set();
  for (const f of files) {
    const j = JSON.parse(readRaw('ihchina/' + f));
    for (const r of j.list || []) {
      if (seen.has(r.id)) continue; seen.add(r.id);
      const num = r.project_num || '';
      if (!/^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+-\d+/.test(num)) continue; // 只保留 "Ⅷ-12" 式的国家级代表性项目编号
      ichItems++;
      const cat = r.type || ''; ichCats[cat] = (ichCats[cat] || 0) + 1;
      // 申报地区或单位：可能多个，以 ，、；分隔
      const parts = String(r.province || r.unit || '').split(/[，,、；;\s]+/).filter(Boolean);
      let placed = false; let lastProv = null;
      // 项目编号形如 "Ⅳ-132_02_530112"：末段是申报单位的行政区划代码，优先使用
      const codeM = /_(\d{6})[a-z*]?$/.exec(num);
      if (codeM) {
        const code = +codeM[1];
        const prov = Math.floor(code / 10000) * 10000;
        if (C.byAdcode[code] && C.byAdcode[code].level !== 'province') {
          const h = seatHexOfCounty(code); ichProv[prov] = (ichProv[prov] || 0) + 1;
          if (h >= 0) { F.ich[h] += 1; if (/戏剧|曲艺|音乐|舞蹈/.test(cat)) F.ichPerforming[h] += 1; bumpCounty('ich', code); placed = true; ichByCode++; }
          if (placed) continue;
        } else if (C.cities[code] && code % 10000 !== 0) {
          const h = seatHexOfCity(code); ichProv[prov] = (ichProv[prov] || 0) + 1;
          if (h >= 0) { F.ich[h] += 1; if (/戏剧|曲艺|音乐|舞蹈/.test(cat)) F.ichPerforming[h] += 1; bumpCounty('ich', G.hexes[h].county); placed = true; ichByCode++; }
          if (placed) continue;
        }
        // 代码已撤销（撤县设区等）或只到省级：退回按名称匹配
      }
      for (const part of parts) {
        const s = t2s(part);
        const prov = provOf(s) || lastProv; if (!prov) continue;
        if (provOf(s)) lastProv = prov;
        const rest = s.replace(/^.*?(省|自治区|特别行政区|北京市|天津市|上海市|重庆市)/, '');
        const cty = rest ? findCounty(rest, prov) : null;
        const city = rest ? findCity(rest, prov) : null;
        let h = -1, ccode = null;
        if (cty && (!city || (C.byAdcode[cty].city === city && t2s(rest).length > C.cities[city].name.length - 1))) { h = seatHexOfCounty(cty); ccode = cty; }
        else if (city) { h = seatHexOfCity(city); }
        ichProv[prov] = (ichProv[prov] || 0) + 1;
        if (h >= 0) { F.ich[h] += 1; if (/戏剧|曲艺|音乐|舞蹈/.test(cat)) F.ichPerforming[h] += 1; bumpCounty('ich', ccode || G.hexes[h].county); placed = true; }
      }
      if (!placed) ichUnplaced++;
    }
  }
  log('ICH by adcode', ichByCode, 'cats', JSON.stringify(ichCats)); log('ICH items', ichItems, 'not placed at county/city level', ichUnplaced, 'pages', files.length);
  if (!files.length) gaps.push('中国非物质文化遗产网名录未下载');
  else gaps.push(`国家级非遗：${ichUnplaced} 个项目的申报主体只到省级或为中央单位（如中国艺术研究院），只计入省级合计，不落格`);
}

// =============== 14. 浏览量、游客量、奇观排名 ===============
function cachedViews(title, lang) {
  if (!title) return null;
  const f = `pageviews/${lang}-2025-${safeName(title)}.json`;
  if (!haveRaw(f) && !fs.existsSync(rawPath(f))) return null;
  const txt = fs.readFileSync(rawPath(f), 'utf8'); if (!txt) return 0;
  try { return JSON.parse(txt).items.reduce((s, x) => s + x.views, 0); } catch { return 0; }
}
const candidates = [];
const enrichZh = new Set(), enrichQ = new Set();
for (const s of whsSites) {
  for (const e of s.entities) { if (e.zh) candidates.push({ kind: 'whs', zh: e.zh }); if (e.en) candidates.push({ kind: 'whs', en: e.en }); if (e.qid) enrichQ.add(e.qid); }
  for (const t of s.labelTitles) enrichZh.add(t);
}
for (const a of a5List) if (a.point && a.title) { candidates.push({ kind: 'a5', zh: a.title }); if (a.qid) enrichQ.add(a.qid); }
for (const m of museum1) if (m.title) { candidates.push({ kind: 'museum1', zh: m.title }); if (m.qid) enrichQ.add(m.qid); }
for (const p of parks) if (p.title) candidates.push({ kind: 'national_park', zh: p.title });
writeRaw('pageview-candidates.json', JSON.stringify(candidates, null, 0));
writeRaw('label-candidates.json', JSON.stringify([...labelWanted].sort()));
writeRaw('nominatim-candidates.json', JSON.stringify(nominatimWanted));
{ const next = { zhTitles: [...enrichZh].sort(), qids: [...enrichQ].sort() }; if (JSON.stringify(next) !== JSON.stringify(PREV_ENRICH)) { writeRaw('enrich-candidates.json', JSON.stringify(next)); gaps.push('奇观核对名单有变化：运行 node pipeline/culture-fetch.mjs enrich views 后重跑'); } }
let haveViews = 0;
const scoreOf = (zh, en) => { const a = cachedViews(zh, 'zh'), b = cachedViews(en, 'en'); if (a != null || b != null) haveViews++; return (a || 0) + (b || 0); };
// 每个世界遗产取浏览量最高的单个实体（zh + en 同一条目），并把浏览量记到该实体所在的格（若它落在遗产覆盖的格内，否则记到主点格）
for (const s of whsSites) {
  const best = s.best;
  for (const e of s.entities) scoreOf(e.zh, e.en); // 统计缓存命中
  s.views = best ? best.v : 0;
  let vh = s.point.hex;
  if (best && best.coord) { const h = hexOf(best.coord[0], best.coord[1]); if (s.hexes.includes(h)) vh = h; }
  s.viewsHex = vh;
  s.viewsEntity = best && best.v ? { qid: best.qid, zh: best.zh || null, en: best.en || null, from: best.from, zhViews: cachedViews(best.zh, 'zh') || 0, enViews: cachedViews(best.en, 'en') || 0 } : null;
  s.point.props.viewsArticles = best && best.v ? [best.zh, best.en].filter(Boolean).join(' / ') : undefined;
  s.point.props.views2025 = s.views || undefined;
  const v = s.qid && VIS.get(s.qid); if (v) { s.point.props.visitors = v.value; s.point.props.visitorsYear = v.year || undefined; }
}
// 5A / 一级博物馆 / 国家公园：zh 条目浏览量；条目若是人物、山脉、高原、河流、行政区等（Wikidata P31），不计浏览量
const clsRejected = [];
for (const a of a5List) if (a.point) { const bad = rejectedCls(a.qid, a.name, a.title); a.views = bad ? 0 : scoreOf(a.title, null); if (bad) { clsRejected.push(`${a.name}（${a.title}: ${bad}）`); a.point.props.viewsRejected = a.title + ': ' + bad; } a.point.props.views2025 = a.views || undefined; }
for (const m of museum1) { const bad = rejectedCls(m.qid, m.name, m.title); m.views = bad ? 0 : scoreOf(m.title, null); if (bad) { clsRejected.push(`${m.name}（${m.title}: ${bad}）`); m.point.props.viewsRejected = m.title + ': ' + bad; } m.point.props.views2025 = m.views || undefined; }
for (const p of parks) { p.views = scoreOf(p.title, null); p.point.props.views2025 = p.views || undefined; }
if (clsRejected.length) gaps.push('以下 5A/一级博物馆在名录里链接的维基条目不是景区本身（P31 类别），不计浏览量、不参与国家奇观排名：' + clsRejected.join('；'));
// 格浏览量：同一格内同一篇文章只计一次（故宫博物院既是 5A 又是一级博物馆，且与世界遗产"故宫"同格）
{
  const seen = new Set();
  const add = (h, lang, title, v) => { if (!title || !v || h < 0) return; const k = h + '|' + lang + '|' + title; if (seen.has(k)) return; seen.add(k); F.pageviews[h] += v; };
  for (const s of whsSites) if (s.viewsEntity) { add(s.viewsHex, 'zh', s.viewsEntity.zh, s.viewsEntity.zhViews); add(s.viewsHex, 'en', s.viewsEntity.en, s.viewsEntity.enViews); }
  for (const x of [...a5List.filter((a) => a.point), ...museum1, ...parks]) if (x.views) add(x.point.hex, 'zh', x.title, x.views);
}
log('pageview candidates', candidates.length, 'with cached views', haveViews);

const wonders = [];
if (haveViews > 0) {
  const cult = whsSites.filter((s) => s.category !== 'Natural').sort((a, b) => b.views - a.views);
  const nat = whsSites.filter((s) => s.category === 'Natural').sort((a, b) => b.views - a.views);
  const wOf = (tier, s, i) => ({ tier, rank: i + 1, name: s.nameZh || s.nameEn, nameEn: s.nameEn, source: 'whs', whsId: +s.id, views2025: s.views,
    articles: s.viewsEntity ? { qid: s.viewsEntity.qid, zh: s.viewsEntity.zh, zhViews: s.viewsEntity.zhViews, en: s.viewsEntity.en, enViews: s.viewsEntity.enViews, from: s.viewsEntity.from } : null,
    lon: s.lon, lat: s.lat, hex: s.point.hex });
  cult.slice(0, 25).forEach((s, i) => wonders.push(wOf('world', s, i)));
  nat.slice(0, 10).forEach((s, i) => wonders.push(wOf('natural', s, i)));
  // 国家奇观：5A + 一级博物馆 中不与世界遗产同格的，按浏览量
  const whsHex = new Set(whsSites.flatMap((s) => s.hexes));
  const whsTitles = new Set(whsSites.map((s) => s.zhwiki).filter(Boolean));
  const pool = [...a5List.filter((a) => a.point).map((a) => ({ x: a, src: 'a5' })), ...museum1.map((m) => ({ x: m, src: 'museum1' }))]
    .filter(({ x }) => x.views > 0 && !whsTitles.has(x.title) && !whsHex.has(x.point.hex));
  const seenT = new Set();
  pool.sort((a, b) => b.x.views - a.x.views).filter(({ x }) => { const k = x.title || x.name; if (seenT.has(k)) return false; seenT.add(k); return true; })
    .slice(0, 30).forEach(({ x, src }, i) => wonders.push({ tier: 'national', rank: i + 1, name: x.name, source: src, wiki: x.title, wikiQid: x.qid || null, wikiClass: x.qid && ENR.get(x.qid) ? [...ENR.get(x.qid).cls].join('/') || null : null, views2025: x.views, lon: x.point.lon, lat: x.point.lat, hex: x.point.hex }));
  for (const w of wonders) { const p = points.find((q) => q.hex === w.hex && (q.name === w.name || q.props.nameEn === w.nameEn)); if (p) p.props.wonder = w.tier + '#' + w.rank; }
} else gaps.push('浏览量尚未下载（运行 node pipeline/culture-fetch.mjs views 后重跑），奇观排名为空');

// =============== 15. 综合得分 ===============
// 文化 Culture（每格）：世界文化/混合遗产 8×份额 + 重点文保 1（前三批 2）+ 一级博物馆 3 + 其他博物馆 0.3 + 剧院 0.3
//                      + 名城 5 + 名镇 1.5 + 名村 1 + 国家级非遗项目 0.5
// 旅游 Tourism（每格）：世界遗产 6×份额 + 5A 4 + 国家级风景名胜区 2 + 国家公园 3（体制试点 1.5）+ 国家级自然保护区 1 + log10(1+维基浏览量，同格同文章去重)
const whsShareCult = newArr(), whsShareAll = newArr();
for (const s of whsSites) for (const h of s.hexes) { whsShareAll[h] += s.perHexWeight; if (s.category !== 'Natural') whsShareCult[h] += s.perHexWeight; }
const culture = newArr(), tourism = newArr();
for (let i = 0; i < N; i++) {
  culture[i] = 8 * whsShareCult[i] + F.wenbao[i] + F.wenbaoEarly[i] + 3 * F.museum1[i] + 0.3 * F.museums[i] + 0.3 * F.theatres[i]
    + 5 * F.historicCity[i] + 1.5 * F.historicTown[i] + F.historicVillage[i] + 0.5 * F.ich[i];
  tourism[i] = 6 * whsShareAll[i] + 4 * F.a5[i] + 2 * F.scenic[i] + 3 * (F.nationalPark[i] - F.nationalParkPilot[i]) + 1.5 * F.nationalParkPilot[i] + F.reserve[i] + (F.pageviews[i] > 0 ? Math.log10(1 + F.pageviews[i]) : 0);
}
// 县 / 市 / 省 汇总
// 县得分：每格得分按格内各县面积份额分摊
for (let i = 0; i < N; i++) { if (!culture[i] && !tourism[i]) continue; const arr = HEXC.get(i); if (!arr) continue; for (const e of arr) { if (culture[i]) bumpCounty('cultureScore', e.code, culture[i] * e.share); if (tourism[i]) bumpCounty('tourismScore', e.code, tourism[i] * e.share); } }
const sumUp = (byCounty, keyFn) => { const o = {}; for (const [c, v] of Object.entries(byCounty)) { const k = keyFn(+c); if (k) o[k] = (o[k] || 0) + v; } return o; };
const cityOf = (c) => { const u = C.byAdcode[c]; return u ? u.city : null; };
const provOfC = (c) => { const u = C.byAdcode[c]; return u ? u.prov : null; };
const roundObj = (o, d = 4) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +Number(v).toPrecision(d)]));

const LBL = {
  whs: ['世界遗产', '处', '覆盖该县的世界遗产（含组成部分）数；来源 UNESCO WHC + Wikidata 组成部分'],
  wenbao: ['全国重点文物保护单位', '处', 'Wikidata P1435=Q1188574 带坐标条目；按 P361 合并被拆开的组成部分，跨省单位各省各计 1'],
  a5: ['5A 级景区', '处', '维基百科《国家5A级旅游景区》名录表（文旅部公告），已剔除被摘牌未恢复者'],
  museum1: ['国家一级博物馆', '座', '维基百科《国家一级博物馆》名录（国家文物局 1–5 批）'],
  museums: ['博物馆（OSM）', '座', 'OpenStreetMap tourism=museum'],
  theatres: ['剧院/艺术中心（OSM）', '座', 'OpenStreetMap amenity=theatre/arts_centre/concert_hall'],
  historicCity: ['国家历史文化名城', '座', '维基百科《国家历史文化名城》按省份表（国务院公布）'],
  historicTown: ['中国历史文化名镇', '个', '维基百科《中国历史文化名镇》（住建部、国家文物局 1–7 批）'],
  historicVillage: ['中国历史文化名村', '个', '维基百科《中国历史文化名村》（住建部、国家文物局 1–7 批）'],
  scenic: ['国家级风景名胜区', '处', '维基百科《国家级风景名胜区》（国务院 1–9 批）'],
  reserve: ['国家级自然保护区', '处', '维基百科《中华人民共和国国家级自然保护区列表》，按 OSM/维基坐标定位'],
  nationalPark: ['国家公园（含试点）', '处', '维基百科《中华人民共和国国家公园》'],
  ich: ['国家级非遗代表性项目', '项', '中国非物质文化遗产网 国家级名录 申报地区（一个项目多地申报时各地各计 1）'],
  cultureScore: ['文化得分', '分', '见 civ.cultureFormula'],
  tourismScore: ['旅游得分', '分', '见 civ.tourismFormula'],
};
const countyOut = {}, cityOut = {}, provOut = {};
for (const [k, [label, unit, desc]] of Object.entries(LBL)) {
  const v = countyCnt[k] || {};
  countyOut[k] = { label, unit, desc, values: roundObj(v) };
  if (k === 'whs') continue; // 世界遗产跨县，市/省另算
  cityOut[k] = { label, unit, desc, values: roundObj(sumUp(v, cityOf)) };
  provOut[k] = { label, unit, desc, values: roundObj(sumUp(v, provOfC)) };
}
// 世界遗产：市、省按"覆盖该单位的遗产数"去重计
{
  const byCity = {}, byProv = {};
  for (const s of whsSites) {
    const cs = new Set(), ps = new Set();
    for (const h of s.hexes) { const x = G.hexes[h]; if (x.city) cs.add(x.city); if (x.prov) ps.add(x.prov); }
    for (const c of cs) byCity[c] = (byCity[c] || 0) + 1; for (const p of ps) byProv[p] = (byProv[p] || 0) + 1;
  }
  cityOut.whs = { label: '世界遗产', unit: '处', desc: '覆盖该市的世界遗产数（去重）', values: byCity };
  provOut.whs = { label: '世界遗产', unit: '处', desc: '覆盖该省的世界遗产数（去重）', values: byProv };
}
cityOut.a5 = { ...cityOut.a5, values: A5_CITY }; provOut.a5 = { ...provOut.a5, values: A5_PROV };
cityOut.historicCityFlag = { label: '国家历史文化名城（本市或下辖县市）', unit: '座', values: cityHistFlag };
provOut.ichAll = { label: '国家级非遗代表性项目（含省级/中央单位申报）', unit: '项', desc: '按申报地区所在省计，一个项目多省申报时各省各计 1', values: ichProv };

// =============== 16. 写图层 ===============
const hexField = (k, label, unit, desc, arr, digits = 3) => [k, { label, unit, desc, values: roundArr(Array.from(arr, (v) => (v ? v : 0)), digits) }];
const hex = Object.fromEntries([
  hexField('cultureScore', '文化得分', '分', '世界文化遗产 8×份额 + 重点文保 1（前三批 +1）+ 一级博物馆 3 + 博物馆/剧院 0.3 + 名城 5 + 名镇 1.5 + 名村 1 + 国家级非遗 0.5', culture),
  hexField('tourismScore', '旅游得分', '分', '世界遗产 6×份额 + 5A 4 + 风景名胜区 2 + 国家公园 3（体制试点 1.5）+ 自然保护区 1 + log10(1+维基浏览量，同格同文章只计一次)', tourism),
  hexField('whs', '世界遗产', '处', '该格内的世界遗产（主点或组成部分）数；UNESCO + Wikidata', F.whs),
  hexField('whsCultural', '世界文化/混合遗产', '处', 'UNESCO 类别 Cultural/Mixed', F.whsCultural),
  hexField('whsNatural', '世界自然/混合遗产', '处', 'UNESCO 类别 Natural/Mixed', F.whsNatural),
  hexField('wenbao', '全国重点文物保护单位', '处', 'Wikidata P1435=Q1188574（按 P361 合并组成部分后，每单位每省只在首个条目所在格计 1）', F.wenbao),
  hexField('wenbaoEarly', '前三批国保（1961–1988）', '处', 'Wikidata P1435 限定 P580 年份', F.wenbaoEarly),
  hexField('a5', '5A 级景区', '处', '维基百科名录 + 链接条目坐标（否则县治所代理）', F.a5),
  hexField('museum1', '国家一级博物馆', '座', '维基百科名录 + 链接条目坐标', F.museum1),
  hexField('museums', '博物馆', '座', museumSrc === 'osm' ? 'OpenStreetMap tourism=museum' : 'Wikidata 博物馆（P31/P279* Q33506）', F.museums),
  hexField('theatres', '剧院/艺术中心', '座', theatreSrc === 'osm' ? 'OpenStreetMap amenity=theatre/arts_centre/concert_hall' : 'Wikidata 剧院/音乐厅', F.theatres),
  hexField('historicCity', '国家历史文化名城', '0/1', '名城所在县/市人口最多的格记 1', F.historicCity),
  hexField('historicTown', '中国历史文化名镇', '个', '维基百科名录', F.historicTown),
  hexField('historicVillage', '中国历史文化名村', '个', '维基百科名录', F.historicVillage),
  hexField('scenic', '国家级风景名胜区', '处', '点位：OSM 保护地名称匹配 > 维基坐标 > 县治所', F.scenic),
  hexField('reserve', '国家级自然保护区', '处', '点位：OSM 保护地名称匹配 > 维基坐标 > 县治所', F.reserve),
  hexField('nationalPark', '国家公园（点）', '处', '正式设立 + 体制试点', F.nationalPark),
  hexField('nationalParkPilot', '国家公园体制试点（点）', '处', '其中尚未正式设立的体制试点区', F.nationalParkPilot),
  hexField('protectedFrac', '国家公园/国家级自然保护区覆盖', '0–1', 'OSM 边界多边形（名称含"国家公园/国家级自然保护区"）在格内的覆盖比例（7 点采样）', F.protectedFrac, 2),
  hexField('intlProtectedFrac', '国际保护地覆盖', '0–1', 'WDPA 公开部分：拉姆萨尔湿地、人与生物圈保护区、世界自然遗产边界（7 点采样）', F.intlProtectedFrac, 2),
  hexField('ich', '国家级非遗代表性项目', '项', '中国非物质文化遗产网；落在申报县/市人口最多的格', F.ich),
  hexField('ichPerforming', '国家级非遗·表演艺术类', '项', '传统戏剧、曲艺、传统音乐、传统舞蹈类项目（剧院广场参考）', F.ichPerforming),
  hexField('pageviews', '维基百科浏览量（2025）', '次', '格内世界遗产/5A/一级博物馆/国家公园条目 2025 年浏览量合计（zh；世界遗产另加同一条目的 en）；同格同一篇文章只计一次；世界遗产记在浏览量最高条目所在的组成部分格', F.pageviews),
]);
// 没有陆地的格：null
for (const f of Object.values(hex)) f.values = f.values.map((v, i) => (G.hexes[i].land > 0 ? v : (v ? v : null)));

const sources = [
  { name: 'World Heritage List (XML)', publisher: 'UNESCO World Heritage Centre', url: 'https://whc.unesco.org/en/list/xml/', license: 'UNESCO 网站使用条款（署名、非商业）', retrieved: TODAY },
  { name: 'Wikidata SPARQL：世界遗产及组成部分、全国重点文物保护单位(Q1188574)、5A(Q6838244)、博物馆、剧院、年游客量(P1174)', publisher: 'Wikimedia Foundation', url: 'https://query.wikidata.org/', license: 'CC0 1.0', retrieved: TODAY },
  ...WIKI_PAGES.map((t) => ({ name: '维基百科：' + t + (WT[t].revid ? '（revid ' + WT[t].revid + '）' : ''), publisher: 'zh.wikipedia.org（据文旅部/国家文物局/国务院/住建部公告整理）', url: 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(t), license: 'CC BY-SA 4.0', retrieved: TODAY })),
  { name: '国家级非物质文化遗产代表性项目名录', publisher: '中国非物质文化遗产网·中国非物质文化遗产数字博物馆', url: 'https://www.ihchina.cn/project.html', license: '公开信息（政府网站）', retrieved: TODAY },
  { name: 'OpenStreetMap（Overpass API）：tourism=museum、amenity=theatre/arts_centre/concert_hall、boundary=protected_area/national_park、leisure=nature_reserve', publisher: 'OpenStreetMap contributors', url: 'https://overpass-api.de/', license: 'ODbL 1.0', retrieved: TODAY },
  { name: 'WDPA/WD-OECM Nov 2026 China public (shapefile)', publisher: 'UNEP-WCMC & IUCN, Protected Planet', url: 'https://www.protectedplanet.net/country/CHN', license: 'WDPA 使用条款（非商业、署名）', retrieved: TODAY },
  { name: 'Wikimedia REST API pageviews（2025-01..2025-12，user agent）', publisher: 'Wikimedia Foundation', url: 'https://wikimedia.org/api/rest_v1/', license: 'CC0（统计数据）', retrieved: TODAY },
];
const kindsCount = {}; for (const p of points) kindsCount[p.kind] = (kindsCount[p.kind] || 0) + 1;
const layer = {
  id: 'culture', title: '文化与旅游', year: '2025–2026',
  sources, hex, county: countyOut, city: cityOut, province: provOut, points,
  civ: {
    cultureFormula: hex.cultureScore.desc,
    tourismFormula: hex.tourismScore.desc,
    wonderRule: '世界奇观 = 中国世界文化/混合遗产按 2025 年维基百科浏览量取前 25；自然奇观 = 世界自然遗产前 10。每处遗产的浏览量 = 其候选条目（遗产本体、各组成部分、本体中文标签对应条目）中"同一 Wikidata 条目的 zh + en 文章浏览量之和"最高者（见 wonders[].articles）；奇观点位 = 离该条目坐标最近的组成部分。国家奇观 = 5A 景区 + 国家一级博物馆中不与世界遗产同名/同格者，按名录所链 zh 条目 2025 年浏览量取前 30；条目若为人物/大学，或为山脉/高原/河流/行政区且不是景区核心名（如 壶关太行山大峡谷八泉峡↔太行山），则不计（见 wonders[].wikiClass 与点属性 viewsRejected）。浏览量来自 Wikimedia REST API，可复现。年游客量（Wikidata P1174）覆盖太少，只作为点属性展示。',
    wonders,
    districtHints: {
      theaterSquare: '剧院广场：theatres（OSM 剧院/艺术中心）+ museum1 + museums 高的城市',
      holySite: '圣地：宗教类世界遗产/重点文保（五台山、峨眉山、布达拉宫等），信仰另见 faith 领域',
      nationalPark: '国家公园：protectedFrac ≥ 0.5 且 nationalPark/reserve 点所在格',
      seasideResort: '海滨度假：5A/风景名胜区位于 coast 格',
    },
    counts: kindsCount,
    a5OfficialSites: A5_OFFICIAL,
    a5WikiCountSum: A5_WIKI_SUM,
    a5Reconciliation: A5_RECON,
    wenbaoUnits: WENBAO_UNITS, wenbaoMergedItems: WENBAO_MERGED,
  },
};
const file = writeLayer('culture', layer);
log('wrote', file, (fs.statSync(file).size / 1e6).toFixed(2), 'MB', 'points', points.length, kindsCount);
writeRaw('gaps.json', JSON.stringify(gaps, null, 1));
log('gaps', gaps.length);
