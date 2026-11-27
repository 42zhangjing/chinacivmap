// 交通领域 · 第 2 步：生成 data/layers/transport.json
// 依赖（全部缓存在 raw/transport/）：
//   osm_extract.ndjson        ← pipeline/transport-osm.mjs 从 Geofabrik China PBF 抽取（OSM，ODbL）
//   airports.csv              ← OurAirports（公有领域）
//   caac_2025_airports.xlsx   ← 中国民航局《2025年民航机场吞吐量排名》
//   mot_port_2025.csv         ← 交通运输部《2025年港口货物、集装箱吞吐量》PDF 转录（原件 mot_port_2025.pdf）
//   wpi_china.json            ← NGA World Port Index（Pub 150）中国港口（经 RIMES CKAN 镜像）
//   nbs2025_province_transport.csv ← 《中国统计年鉴2025》表16-3/16-11/16-13 转录（原图 nbs2025_C16-*.jpg）
// 运行：node pipeline/transport.mjs   （先运行一次 node pipeline/transport-osm.mjs）
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import XLSX from 'xlsx';
import Papa from 'papaparse';
import { ROOT, loadGrid, loadCounties, hexOfLonLat, landHexOfLonLat, neighbors, writeLayer, roundArr, project, unproject, HEX_AREA_KM2 } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/transport');
const EXTRACT = process.env.TRANSPORT_EXTRACT || path.join(RAW, 'osm_extract.ndjson');
const TODAY = '2026-11-26';
const r = (p) => path.join(RAW, p);

// 若缓存缺失则下载（小文件）；PBF 抽取由 transport-osm.mjs 负责
const DOWNLOADS = {
  'airports.csv': 'https://davidmegginson.github.io/ourairports-data/airports.csv',
  'caac_2025_airports.xlsx': 'https://www.caac.gov.cn/XXGK/XXGK/TJSJ/202602/P020260226360830390937.xlsx',
  'mot_port_2025.pdf': 'https://xxgk.mot.gov.cn/jigou/zhghs/202601/P020260130498887936897.pdf',
  'wd_airports_cn.json': 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent('SELECT ?item ?icao ?iata ?zh WHERE { ?item wdt:P239 ?icao; wdt:P17 wd:Q148. OPTIONAL{?item wdt:P238 ?iata} OPTIONAL{?item rdfs:label ?zh FILTER(lang(?zh)="zh")} }'),
  'wpi_china.json':'https://ckan.rimes.int/api/3/action/datastore_search?resource_id=23538e38-830f-4df1-b69d-4469fa6ee7af&limit=1000&filters=' + encodeURIComponent('{"Country Code":"China"}'),
};
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
for (const [f, url] of Object.entries(DOWNLOADS)) {
  if (fs.existsSync(r(f)) && fs.statSync(r(f)).size > 500) continue;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 chinaciv-research/0.1' } });
      if (!res.ok) throw new Error(res.status);
      fs.writeFileSync(r(f), Buffer.from(await res.arrayBuffer()));
      break;
    } catch (e) { console.warn('下载失败', f, e.message); await sleep(3000 * (i + 1)); }
  }
  await sleep(1500);
}
if (!fs.existsSync(EXTRACT)) { console.error('缺少', EXTRACT, '——请先运行 node pipeline/transport-osm.mjs'); process.exit(1); }

const grid = loadGrid();
const N = grid.count;
const C = loadCounties();

// ---------------------------------------------------------------- 县界点内判断
const hexCounties = Array.from({ length: N }, () => []);
for (const [ad, u] of Object.entries(C.byAdcode)) for (const { hex } of u.hexes) hexCounties[hex].push(ad);
const polys = new Map(); // adcode -> {bbox, rings}
{
  const add = (ft) => {
    const a = String(ft.properties.adcode);
    if (!C.byAdcode[a] || polys.has(a) || !ft.geometry) return;
    const rings = [];
    const g = ft.geometry;
    const ps = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
    for (const p of ps) for (const ring of p) { rings.push(ring); for (const [x, y] of ring) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
    polys.set(a, { bbox: [x0, y0, x1, y1], rings });
  };
  const dir = path.join(ROOT, 'raw/boundaries');
  for (const f of fs.readdirSync(dir)) if (f !== '100000_full.json') JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).features.forEach(add);
  JSON.parse(fs.readFileSync(path.join(dir, '100000_full.json'), 'utf8')).features.forEach(add); // 台湾省整体
}
function inPoly(a, x, y) {
  const p = polys.get(a); if (!p) return false;
  const [x0, y0, x1, y1] = p.bbox; if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  let inside = false;
  for (const ring of p.rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// 点 → 县 adcode（严格在中国境内返回县，否则若邻近中国陆地则返回最近陆地格的主县，否则 null）
function countyOf(lon, lat, hex = hexOfLonLat(lon, lat), loose = true) {
  if (hex >= 0) {
    const cands = hexCounties[hex];
    if (cands.length === 1 && grid.hexes[hex].land >= 0.999) return cands[0];
    for (const a of cands) if (inPoly(a, lon, lat)) return a;
    const nb = neighbors(hex);
    for (const j of nb) for (const a of hexCounties[j]) if (inPoly(a, lon, lat)) return a;
  }
  if (!loose) return null;
  const lh = landHexOfLonLat(lon, lat, 1);
  return lh >= 0 ? String(grid.hexes[lh].county) : null;
}
// 点 → 落格：优先选该点多边形所属县（ad）自己的格，避免点被吸到邻县/邻省主导的格里（hex 级按省汇总时错位）
// 顺序：原格(若格主县=ad) → 县 hexes 列表中格主县=ad 的最近格 → 同省最近格 → 县 hexes 列表中最近格 → 原格
function snapHex(lon, lat, ad, hex0) {
  const u = ad && C.byAdcode[ad];
  if (!u || !u.hexes || !u.hexes.length) return hex0;
  if (hex0 >= 0 && String(grid.hexes[hex0].county) === String(ad)) return hex0;
  const [x, y] = project(lon, lat);
  const d2 = (j) => { const [hx, hy] = project(grid.hexes[j].lon, grid.hexes[j].lat); return (hx - x) ** 2 + (hy - y) ** 2; };
  const near = (arr) => arr.reduce((b, j) => (b < 0 || d2(j) < d2(b) ? j : b), -1);
  const hs = u.hexes.map((h) => h.hex);
  let j = near(hs.filter((h) => String(grid.hexes[h].county) === String(ad))); if (j >= 0) return j;
  // 小市辖区常没有自己主导的格 → 在县格列表 + 周边两圈里找同地级市的最近格
  const ring = new Set(hs);
  if (hex0 >= 0) for (const a of neighbors(hex0)) { ring.add(a); for (const b of neighbors(a)) ring.add(b); }
  j = near([...ring].filter((h) => grid.hexes[h].land > 0 && String(grid.hexes[h].city) === String(u.city))); if (j >= 0) return j;
  j = near(hs.filter((h) => String(grid.hexes[h].prov) === String(u.prov))); if (j >= 0) return j;
  j = near(hs); return j >= 0 ? j : hex0;
}
const provOf = (ad) => (ad && C.byAdcode[ad] ? String(C.byAdcode[ad].prov) : null);
const cityOf = (ad) => (ad && C.byAdcode[ad] ? String(C.byAdcode[ad].city) : null);

// ---------------------------------------------------------------- 读取 OSM 抽取
const osmNodes = [], osmRels = [], osmWays = [];
let osmMeta = null;
{
  const rl = readline.createInterface({ input: fs.createReadStream(EXTRACT), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    const o = JSON.parse(line);
    if (o.t === 'meta') osmMeta = o; else if (o.t === 'node') osmNodes.push(o); else if (o.t === 'rel') osmRels.push(o); else osmWays.push(o);
  }
}
console.log('OSM ways', osmWays.length, 'nodes', osmNodes.length, 'rels', osmRels.length);

// ---------------------------------------------------------------- 1) 线路栅格化（500 m 细格去重：双线铁路/双向分离式高速只算一次）
const KINDS = ['hsr', 'rail', 'motorway', 'trunk', 'metro'];
const BIT = { hsr: 1, rail: 2, motorway: 4, trunk: 8, metro: 16 };
const CELL = 500;
let X0 = Infinity, Y0 = Infinity, X1 = -Infinity, Y1 = -Infinity;
for (const h of grid.hexes) { const [x, y] = project(h.lon, h.lat); X0 = Math.min(X0, x); Y0 = Math.min(Y0, y); X1 = Math.max(X1, x); Y1 = Math.max(Y1, y); }
X0 -= 30000; Y0 -= 30000; X1 += 30000; Y1 += 30000;
const NX = Math.ceil((X1 - X0) / CELL), NY = Math.ceil((Y1 - Y0) / CELL);
const raster = new Uint8Array(NX * NY);
const rawLenKm = Object.fromEntries(KINDS.map((k) => [k, 0]));
const projCache = (coords) => coords.map(([lo, la]) => project(lo, la));
for (const w of osmWays) {
  if (!BIT[w.kind] || w.coords.length < 2) continue;
  const b = BIT[w.kind];
  const pts = projCache(w.coords);
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const d = Math.hypot(bx - ax, by - ay);
    rawLenKm[w.kind] += d / 1000;
    const n = Math.max(1, Math.ceil(d / (CELL / 3)));
    for (let s = 0; s <= n; s++) {
      const x = ax + (bx - ax) * s / n, y = ay + (by - ay) * s / n;
      const cx = Math.floor((x - X0) / CELL), cy = Math.floor((y - Y0) / CELL);
      if (cx < 0 || cy < 0 || cx >= NX || cy >= NY) continue;
      raster[cy * NX + cx] |= b;
    }
  }
}
// 每个被线路经过的细格 ≈ CELL/(4/π) 米线路（随机走向直线穿过方格的期望格数为 L·(|cosθ|+|sinθ|)/CELL，平均 4/π）
const KM_PER_CELL = (CELL / 1000) / (4 / Math.PI);
const hexLen = Object.fromEntries(KINDS.map((k) => [k, new Float64Array(N)]));
const countyLen = Object.fromEntries(KINDS.map((k) => [k, {}]));
const totLenKm = Object.fromEntries(KINDS.map((k) => [k, 0]));
const cellCountyCache = new Map();
for (let i = 0; i < raster.length; i++) {
  const m = raster[i]; if (!m) continue;
  const cx = i % NX, cy = (i - cx) / NX;
  const [lon, lat] = unproject(X0 + (cx + 0.5) * CELL, Y0 + (cy + 0.5) * CELL);
  const hex = hexOfLonLat(lon, lat);
  if (hex < 0) continue;
  const ad = countyOf(lon, lat, hex, false);
  const inChina = !!ad;
  for (const k of KINDS) if (m & BIT[k]) {
    if (!inChina && !grid.hexes[hex].land) continue;     // 邻国境内的线路不计
    hexLen[k][hex] += KM_PER_CELL;
    totLenKm[k] += KM_PER_CELL;
    if (ad) countyLen[k][ad] = (countyLen[k][ad] || 0) + KM_PER_CELL;
  }
}
console.log('原始几何长度 km（含双线/双向重复）', Object.fromEntries(Object.entries(rawLenKm).map(([k, v]) => [k, Math.round(v)])));
console.log('去重后长度 km', Object.fromEntries(Object.entries(totLenKm).map(([k, v]) => [k, Math.round(v)])));

// ---------------------------------------------------------------- 2) 简化线路 lines[]
function buildLines(kind, { tolM, minKm, dedupeCell = 1000 }) {
  const ws = osmWays.filter((w) => w.kind === kind && w.coords.length >= 2);
  const keyOf = (w) => w.tags.name || w.tags['name:zh'] || w.tags.ref || '';
  // 端点索引，按名称合并首尾相接的 way
  const ends = new Map();
  const addEnd = (nid, i) => { const k = nid; if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); };
  ws.forEach((w, i) => { addEnd(w.n0, i); addEnd(w.n1, i); });
  const used = new Uint8Array(ws.length);
  const chains = [];
  for (let i = 0; i < ws.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const key = keyOf(ws[i]);
    let coords = ws[i].coords.slice(); let head = ws[i].n0, tail = ws[i].n1;
    const refs = new Set(); const addRef = (t) => { if (t) for (const x of t.split(';')) if (x.trim()) refs.add(x.trim()); }; addRef(ws[i].tags.ref);
    for (let dir = 0; dir < 2; dir++) {
      for (;;) {
        const end = dir === 0 ? tail : head;
        const cand = (ends.get(end) || []).find((j) => !used[j] && keyOf(ws[j]) === key);
        if (cand === undefined) break;
        used[cand] = 1; const w = ws[cand]; addRef(w.tags.ref);
        let c = w.coords;
        if (dir === 0) { if (w.n0 === end) { coords = coords.concat(c.slice(1)); tail = w.n1; } else { coords = coords.concat(c.slice().reverse().slice(1)); tail = w.n0; } }
        else { if (w.n1 === end) { coords = c.slice(0, -1).concat(coords); head = w.n0; } else { coords = c.slice().reverse().slice(0, -1).concat(coords); head = w.n1; } }
      }
    }
    const pts = projCache(coords);
    let len = 0; for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    chains.push({ name: key, ref: [...refs].join(';'), coords, pts, len });
  }
  chains.sort((a, b) => b.len - a.len);
  // 去重：与已保留线路 80% 以上重叠（1 km 格 ±1 格）的平行线（另一条轨道/对向车道）丢弃
  const occ = new Set();
  const cellKey = (x, y) => Math.floor((x - X0) / dedupeCell) * 100000 + Math.floor((y - Y0) / dedupeCell);
  const kept = [];
  for (const ch of chains) {
    const samples = [];
    for (let k = 1; k < ch.pts.length; k++) {
      const [ax, ay] = ch.pts[k - 1], [bx, by] = ch.pts[k];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (dedupeCell / 2)));
      for (let s = 0; s < n; s++) samples.push([ax + (bx - ax) * s / n, ay + (by - ay) * s / n]);
    }
    let hit = 0;
    for (const [x, y] of samples) {
      const cx = Math.floor((x - X0) / dedupeCell), cy = Math.floor((y - Y0) / dedupeCell);
      let h = false;
      for (let dx = -1; dx <= 1 && !h; dx++) for (let dy = -1; dy <= 1 && !h; dy++) if (occ.has((cx + dx) * 100000 + cy + dy)) h = true;
      if (h) hit++;
    }
    if (samples.length && hit / samples.length >= 0.8) continue;
    for (const [x, y] of samples) occ.add(cellKey(x, y));
    if (ch.len / 1000 < minKm) continue;
    kept.push(ch);
  }
  // Douglas–Peucker 简化（投影平面，米）
  const dp = (pts, tol) => {
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop(); let md = -1, mi = -1;
      const [ax, ay] = pts[a], [bx, by] = pts[b]; const L = Math.hypot(bx - ax, by - ay) || 1;
      for (let i = a + 1; i < b; i++) { const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / L; if (d > md) { md = d; mi = i; } }
      if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
    }
    return keep;
  };
  const out = kept.map((ch) => {
    const keep = dp(ch.pts, tolM);
    const coords = [];
    ch.coords.forEach((c, i) => { if (keep[i]) { const p = [+c[0].toFixed(3), +c[1].toFixed(3)]; const l = coords[coords.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) coords.push(p); } });
    const kindOut = kind === 'motorway' ? 'expressway' : kind;
    const o = { kind: kindOut, name: ch.name || null, coords };
    if (ch.ref && kind === 'motorway') o.ref = ch.ref;
    o.km = Math.round(ch.len / 1000);
    return o;
  }).filter((o) => o.coords.length >= 2);
  return { lines: out, nChains: chains.length };
}
const lineSets = {
  hsr: buildLines('hsr', { tolM: 600, minKm: 3 }),
  rail: buildLines('rail', { tolM: 900, minKm: 8 }),
  motorway: buildLines('motorway', { tolM: 900, minKm: 5 }),
};
const lines = [...lineSets.hsr.lines, ...lineSets.rail.lines, ...lineSets.motorway.lines];
for (const [k, v] of Object.entries(lineSets)) console.log('lines', k, 'chains', v.nChains, 'kept', v.lines.length, 'pts', v.lines.reduce((s, l) => s + l.coords.length, 0));

// ---------------------------------------------------------------- 3) 火车站（OSM railway=station/halt）
// 高铁站启发式：站点 400 m 内有高铁轨道，且最近的轨道是高铁（或高铁比普速线近/相差 ≤50 m）。
const SEGC = 2000;
const segIndex = { hsr: new Map(), rail: new Map() };
for (const w of osmWays) if (w.kind === 'hsr' || w.kind === 'rail') {
  const idx = segIndex[w.kind];
  const pts = projCache(w.coords);
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const cells = new Set();
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 500));
    for (let s = 0; s <= n; s++) cells.add(Math.floor((ax + (bx - ax) * s / n) / SEGC) + ',' + Math.floor((ay + (by - ay) * s / n) / SEGC));
    for (const c of cells) { if (!idx.has(c)) idx.set(c, []); idx.get(c).push([ax, ay, bx, by]); }
  }
}
function distTo(kind, x, y) {
  const idx = segIndex[kind];
  const cx = Math.floor(x / SEGC), cy = Math.floor(y / SEGC); let best = Infinity;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const [ax, ay, bx, by] of idx.get((cx + dx) + ',' + (cy + dy)) || []) {
    const vx = bx - ax, vy = by - ay; const L2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / L2));
    best = Math.min(best, Math.hypot(ax + t * vx - x, ay + t * vy - y));
  }
  return best;
}
const BAD_STATION = /(待建|规划|在建|筹建|废弃|已停|编组|调车|货场|线路所|车辆段|动车所|机务段|工务|货运站|港站|矿|专用)/;
const stations = [];
for (const n of osmNodes) {
  if (n.kind !== 'station') continue;
  const name = n.tags['name:zh'] || n.tags.name;
  if (!name || BAD_STATION.test(name)) continue;
  if (n.tags.usage && /industrial|freight/.test(n.tags.usage)) continue;
  const hex = hexOfLonLat(n.lon, n.lat); if (hex < 0) continue;
  const ad = countyOf(n.lon, n.lat, hex, false); if (!ad) continue;
  const [x, y] = project(n.lon, n.lat);
  const dh = distTo('hsr', x, y), dr = distTo('rail', x, y);
  stations.push({ name, lon: n.lon, lat: n.lat, hex: snapHex(n.lon, n.lat, ad, hex), ad, hsr: dh <= 400 && dh <= dr + 50 });
}
// 同名去重（同名站常被重复标注为多个节点）
const stSeen = new Map();
for (const s of stations) { const k = s.name.replace(/站$/, '') + '|' + s.ad; if (!stSeen.has(k) || (s.hsr && !stSeen.get(k).hsr)) stSeen.set(k, s); }
const stationsU = [...stSeen.values()];
console.log('stations', stationsU.length, 'hsr stations', stationsU.filter((s) => s.hsr).length);

// ---------------------------------------------------------------- 4) 机场：CAAC 2025 吞吐量 × OSM 名称/IATA × OurAirports 坐标
const oa = Papa.parse(fs.readFileSync(r('airports.csv'), 'utf8'), { header: true, skipEmptyLines: true }).data;
const oaCN = oa.filter((a) => ['CN', 'HK', 'MO', 'TW'].includes(a.iso_country));
const oaByCode = new Map();
for (const a of oaCN) for (const c of [a.icao_code, a.gps_code, a.ident, a.iata_code]) if (c) oaByCode.set(c, a);
const osmAero = [...osmNodes, ...osmRels, ...osmWays].filter((x) => x.kind === 'aerodrome' && !x.tags.military && (x.tags.iata || x.tags.icao))
  .map((x) => ({ name: x.tags['name:zh'] || x.tags.name || '', names: [x.tags.name, x.tags['name:zh'], x.tags['name:zh-Hans']].filter(Boolean).join('|'), iata: x.tags.iata, icao: x.tags.icao,
    lon: x.lon ?? x.coords?.[0]?.[0], lat: x.lat ?? x.coords?.[0]?.[1] }));
// Wikidata：中国境内有 ICAO 代码的机场的中文标签（CC0），作为第二匹配来源
const wdAero = fs.existsSync(r('wd_airports_cn.json')) ? JSON.parse(fs.readFileSync(r('wd_airports_cn.json'), 'utf8')).results.bindings
  .filter((b) => b.zh).map((b) => ({ name: b.zh.value, names: b.zh.value, icao: b.icao.value, iata: b.iata?.value })) : [];
const wb = XLSX.readFile(r('caac_2025_airports.xlsx'));
const caacRows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
const caacTotal = caacRows.find((row) => row[0] === '合计');
const caac = caacRows.filter((row) => typeof row[0] === 'string' && row[0] !== '合计' && [row[1], row[5], row[9]].some((v) => typeof v === 'number')).map((row) => ({
  caacName: row[0], paxRank: row[1], pax: row[2] ?? null, paxPrev: row[3] ?? null, cargoRank: row[5], cargoT: row[6] ?? null, movRank: row[9], movements: row[10] ?? null,
}));
// CAAC 名称 → ICAO 的人工对照（仅用于 OSM/OurAirports 中文名无法自动匹配的少数机场；对照依据见 ourairports.com/airports/<ICAO>/ 与 sources/transport.md）
const OA = 'https://ourairports.com/airports/';
const MANUAL_ICAO = {
  '乌兰浩特/义勒力特': { icao: 'ZBUL', src: OA + 'ZBUL/' },  // Ulanhot Yilelite Airport
  '二连浩特/赛乌素': { icao: 'ZBER', src: OA + 'ZBER/' },    // Erenhot Saiwusu International Airport
  '临沧/博尚': { icao: 'ZPLC', src: OA + 'ZPLC/' },          // Lincang Boshang Airport
  '巴里坤/大河': { icao: 'ZWLK', src: OA + 'ZWLK/' },        // Barkol Dahe Airport
  '神农架/红坪': { icao: 'ZHSN', src: OA + 'ZHSN/' },        // Shennongjia Hongping Airport
};
const airports = []; const unmatched = [];
// 候选统一格式 {name, names, icao, iata, lon?, lat?, src}
const oaCands = oaCN.filter((x) => x.iso_country === 'CN' && x.type !== 'closed' && /[一-鿿]/.test(x.keywords || ''))
  .map((x) => ({ name: x.keywords, names: x.keywords, icao: x.icao_code || x.gps_code || x.ident, iata: x.iata_code || undefined, src: 'ourairports-keywords' }));
const candSets = [osmAero.map((x) => ({ ...x, src: 'osm-name' })), wdAero.map((x) => ({ ...x, src: 'wikidata-label' })), oaCands];
const codeOf = (m) => m.icao || m.iata;
const claimed = new Set();
const matchOne = (a, phase) => {
  const [city, ap0] = a.caacName.split('/'); const ap = ap0 || city;
  for (const set of candSets) {
    let cs = set.filter((x) => x.names.includes(ap) && !claimed.has(codeOf(x)));
    if (!cs.length) continue;
    const withCity = cs.filter((x) => x.names.includes(city));
    if (withCity.length) cs = withCity; else if (phase === 1 && ap0) continue; // 第 1 阶段要求城市名也吻合
    if (cs.length > 1) { const c3 = cs.filter((x) => x.iata); if (c3.length) cs = c3; }
    return { ...cs[0], how: cs[0].src + (withCity.length ? '' : '(仅机场名)') + (cs.length > 1 ? '(多候选:' + cs.map((x) => x.name).join(',') + ')' : '') };
  }
  return null;
};
const matches = new Map();
for (const a of caac) if (MANUAL_ICAO[a.caacName]) { matches.set(a, { icao: MANUAL_ICAO[a.caacName].icao, how: 'manual' }); claimed.add(MANUAL_ICAO[a.caacName].icao); }
for (const phase of [1, 2]) for (const a of caac) {
  if (matches.has(a)) continue;
  const m = matchOne(a, phase); if (m) { matches.set(a, m); claimed.add(codeOf(m)); }
}
for (const a of caac) {
  const m = matches.get(a);
  if (!m) { unmatched.push(a.caacName); continue; }
  const o = oaByCode.get(m.icao) || oaByCode.get(m.iata);
  const lon = o ? +o.longitude_deg : m.lon, lat = o ? +o.latitude_deg : m.lat;
  if (lon == null || lat == null) { unmatched.push(a.caacName + '(无坐标)'); continue; }
  const hex = hexOfLonLat(lon, lat);
  let ad = countyOf(lon, lat, hex);
  // 三沙/永兴（西沙永兴岛）：岛太小，不在任何陆地格和县界多边形内 → 显式归西沙区（三沙市政府驻地永兴岛，https://zh.wikipedia.org/wiki/永兴岛）
  if (!ad && a.caacName.startsWith('三沙')) ad = '460301';
  const hex1 = hex >= 0 ? hex : landHexOfLonLat(lon, lat);
  airports.push({ ...a, osmName: m.name || null, iata: m.iata || o?.iata_code || null, icao: m.icao || o?.icao_code || o?.gps_code || null, oaName: o?.name || null, lon, lat, hex: snapHex(lon, lat, ad, hex1), ad, how: m.how });
}
fs.writeFileSync(r('airport_match_report.csv'), 'caacName,pax2025,icao,iata,matchedName,ourairportsName,lon,lat,county,how\n' + airports.map((a) => [a.caacName, a.pax, a.icao, a.iata, a.osmName, a.oaName, a.lon, a.lat, a.ad && C.byAdcode[a.ad]?.name, a.how].map((v) => JSON.stringify(v ?? '')).join(',')).join('\n'));
console.log('CAAC airports', caac.length, 'matched', airports.length, 'unmatched', unmatched);
// 港澳台：CAAC 不含，只给位置（无吞吐量）
const extraAirports = oaCN.filter((a) => ['HK', 'MO', 'TW'].includes(a.iso_country) && ['large_airport', 'medium_airport'].includes(a.type) && a.scheduled_service === 'yes' && !/air ?force|air ?base|military/i.test(a.name))
  .map((a) => ({ name: a.name, iata: a.iata_code || null, icao: a.icao_code || a.gps_code || null, lon: +a.longitude_deg, lat: +a.latitude_deg, region: a.iso_country }));

// ---------------------------------------------------------------- 5) 港口：交通运输部 2025 主要港口吞吐量 + WPI 位置
const motRows = Papa.parse(fs.readFileSync(r('mot_port_2025.csv'), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).join('\n'), { header: true, dynamicTyping: true }).data;
const wpi = JSON.parse(fs.readFileSync(r('wpi_china.json'), 'utf8')).result.records;
const wpiById = new Map(wpi.map((p) => [p['World Port Index Number'], p]));
const countyByName = (cityName, countyName) => {
  const hits = Object.values(C.byAdcode).filter((u) => u.name === countyName && (u.cityName === cityName || C.cities[u.city]?.name === cityName));
  if (hits.length !== 1) throw new Error('港口锚点县名不唯一/未找到: ' + cityName + countyName + ' → ' + hits.length);
  return hits[0];
};
// 港口位置锚点：优先用 WPI 坐标；WPI 无此港时，用主港区所在区县（counties.json 质心）。每条附依据 URL。
const ZW = 'https://zh.wikipedia.org/wiki/';
const PORT_ANCHOR = {
  '大连': { wpi: 60250 }, '营口': { wpi: 60220 }, '秦皇岛': { wpi: 60200 }, '黄骅': { county: ['沧州市', '黄骅市'], src: ZW + '黄骅港' },
  '唐山': { wpi: 60193 }, '天津': { wpi: 60190 }, '烟台': { wpi: 60160 }, '青岛': { wpi: 60140 }, '日照': { wpi: 60133 },
  '上海': { county: ['上海市', '浦东新区'], src: ZW + '上海港' }, '连云港': { wpi: 60130 }, '南通(沿海)': { county: ['南通市', '如东县'], src: ZW + '南通港' },
  '宁波舟山': { county: ['宁波市', '北仑区'], src: ZW + '宁波舟山港' }, '温州': { wpi: 59910 }, '福州': { wpi: 59860 }, '厦门': { wpi: 57870, county: ['厦门市', '海沧区'], src: ZW + '厦门港' },
  '汕头': { wpi: 57860 }, '深圳': { wpi: 57857 }, '广州': { county: ['广州市', '南沙区'], src: ZW + '广州港' }, '珠海': { wpi: 57821 }, '湛江': { wpi: 57770 },
  '北部湾港': { wpi: 57820 }, '海口': { wpi: 57760 }, '洋浦': { wpi: 57817 },
  '哈尔滨': { county: ['哈尔滨市', '道里区'], src: ZW + '哈尔滨港' }, '佳木斯': { county: ['佳木斯市', '向阳区'], src: ZW + '佳木斯港' },
  '济宁': { county: ['济宁市', '任城区'], src: ZW + '济宁港' }, '南京': { wpi: 60000 }, '镇江': { wpi: 59995 }, '苏州': { wpi: 59990 },
  '南通(沿江)': { wpi: 59991 }, '徐州': { county: ['徐州市', '邳州市'], src: ZW + '徐州港' }, '无锡': { wpi: 59985 }, '淮安': { county: ['淮安市', '清江浦区'], src: ZW + '淮安港' },
  '杭州': { county: ['杭州市', '拱墅区'], src: ZW + '杭州港' }, '嘉兴内河': { county: ['嘉兴市', '南湖区'], src: ZW + '嘉兴港' }, '湖州': { county: ['湖州市', '吴兴区'], src: ZW + '湖州港' },
  '马鞍山': { county: ['马鞍山市', '雨山区'], src: ZW + '马鞍山港' }, '芜湖': { wpi: 60010 }, '安庆': { wpi: 60030, county: ['安庆市', '迎江区'], src: ZW + '安庆港' }, '合肥': { county: ['合肥市', '包河区'], src: ZW + '合肥港' },
  '蚌埠': { county: ['蚌埠市', '蚌山区'], src: ZW + '蚌埠港' }, '南昌': { county: ['南昌市', '青山湖区'], src: ZW + '南昌港' }, '九江': { county: ['九江市', '浔阳区'], src: ZW + '九江港' },
  '周口': { county: ['周口市', '川汇区'], src: ZW + '周口港' }, '武汉': { wpi: 60060 }, '黄石': { county: ['黄石市', '黄石港区'], src: ZW + '黄石港' },
  '襄阳': { county: ['襄阳市', '樊城区'], src: ZW + '襄阳港' }, '荆州': { county: ['荆州市', '荆州区'], src: ZW + '荆州港' }, '宜昌': { county: ['宜昌市', '西陵区'], src: ZW + '宜昌港' },
  '长沙': { county: ['长沙市', '开福区'], src: ZW + '长沙港' }, '岳阳': { county: ['岳阳市', '岳阳楼区'], src: ZW + '城陵矶港' }, '常德': { county: ['常德市', '武陵区'], src: ZW + '常德港' },
  '佛山': { county: ['佛山市', '南海区'], src: ZW + '佛山港' }, '肇庆': { county: ['肇庆市', '端州区'], src: ZW + '肇庆港' }, '清远': { county: ['清远市', '清城区'], src: ZW + '清远港' },
  '南宁': { county: ['南宁市', '西乡塘区'], src: ZW + '南宁港' }, '柳州': { county: ['柳州市', '城中区'], src: ZW + '柳州港' }, '贵港': { county: ['贵港市', '港北区'], src: ZW + '贵港港' },
  '梧州': { county: ['梧州市', '万秀区'], src: ZW + '梧州港' }, '来宾': { county: ['来宾市', '兴宾区'], src: ZW + '来宾港' }, '重庆': { county: ['重庆市', '江北区'], src: ZW + '重庆港' },
  '泸州': { county: ['泸州市', '龙马潭区'], src: ZW + '泸州港' }, '宜宾': { county: ['宜宾市', '翠屏区'], src: ZW + '宜宾港' },
};
const ports = [];
const usedWpi = new Set();
for (const row of motRows) {
  if (!row.port || row.segment === 'total') continue;
  const an = PORT_ANCHOR[row.port];
  if (!an) throw new Error('港口缺锚点: ' + row.port);
  let lon, lat, loc;
  if (an.wpi) { const p = wpiById.get(an.wpi); lon = p.Longitude; lat = p.Latitude; usedWpi.add(an.wpi); loc = 'WPI ' + an.wpi + ' ' + p['Main Port Name']; }
  else { const u = countyByName(...an.county); lon = u.lon; lat = u.lat; loc = '区县质心 ' + an.county.join('') + '（' + an.src + '）'; }
  // WPI 坐标常在水面上（江心/港池），polygon 测试落到对岸县；有显式县锚点时用锚点县，WPI 锚点则先 polygon 测试
  const ad = an.county ? String(countyByName(...an.county).adcode) : countyOf(lon, lat);
  const hex = snapHex(lon, lat, ad, landHexOfLonLat(lon, lat));
  ports.push({ name: row.port, segment: row.segment, province: row.province, cargo10kt: row.cargo_10kt ?? null, foreign10kt: row.foreign_10kt ?? null, teu10k: row.teu_10k ?? null, lon, lat, hex, ad, loc });
}
const minorPorts = wpi.filter((p) => !usedWpi.has(p['World Port Index Number'])).map((p) => ({ name: p['Main Port Name'], wpi: p['World Port Index Number'], lon: p.Longitude, lat: p.Latitude, size: p['Harbor Size'], type: p['Harbor Type'], hex: landHexOfLonLat(p.Longitude, p.Latitude) }));
console.log('MOT ports', ports.length, 'other WPI harbors', minorPorts.length);

// ---------------------------------------------------------------- 6) hex 字段
const F = (fill = 0) => new Float64Array(N).fill(fill);
const H = { airportPax: F(), airportCargo: F(), airportMovements: F(), portCargo: F(), portTeu: F(), harbor: F(), railStations: F(), hsrStations: F() };
for (const a of airports) if (a.hex >= 0) { H.airportPax[a.hex] += a.pax || 0; H.airportCargo[a.hex] += a.cargoT || 0; H.airportMovements[a.hex] += a.movements || 0; }
for (const p of ports) if (p.hex >= 0) { H.portCargo[p.hex] += p.cargo10kt || 0; H.portTeu[p.hex] += p.teu10k || 0; H.harbor[p.hex] = Math.max(H.harbor[p.hex], p.segment === 'coastal' ? 3 : 2); }
// WPI 已知坐标错误：Chiwan（赤湾，深圳南山）在 WPI 中给成 110.03E,19.97N（海口附近）→ 点保留但加注，不计入 harbor 格
const WPI_BAD = { 57818: 'WPI 坐标疑误：赤湾港实际位于深圳南山区（约 113.87E, 22.47N），WPI 给出海口附近坐标；未计入 harbor 格' };
for (const p of minorPorts) if (WPI_BAD[p.wpi]) { p.note = WPI_BAD[p.wpi]; }
for (const p of minorPorts) if (p.hex >= 0 && !p.note) H.harbor[p.hex] = Math.max(H.harbor[p.hex], 1);
for (const s of stationsU) { H.railStations[s.hex]++; if (s.hsr) H.hsrStations[s.hex]++; }
// 多源 BFS：到最近高铁站 / 最近民航机场（2025 年有旅客吞吐）的格数
function bfs(srcSet) {
  const d = new Int32Array(N).fill(-1); const q = [];
  for (const i of srcSet) { if (d[i] < 0) { d[i] = 0; q.push(i); } }
  for (let h = 0; h < q.length; h++) { const i = q[h]; for (const j of neighbors(i)) if (d[j] < 0) { d[j] = d[i] + 1; q.push(j); } }
  return d;
}
const dHsr = bfs(stationsU.filter((s) => s.hsr).map((s) => s.hex));
// 港澳机场（CAAC 不统计，但确有定期航班）也作为“最近机场”源；台湾格整体置 null（见下）
const extraAirHex = extraAirports.filter((a) => a.region !== 'TW').map((a) => landHexOfLonLat(a.lon, a.lat)).filter((h) => h >= 0);
const dAir = bfs([...airports.filter((a) => a.pax > 0 && a.hex >= 0).map((a) => a.hex), ...extraAirHex]);
const dExp = bfs([...hexLen.motorway.keys()].filter((i) => hexLen.motorway[i] > 0));
const onLand = (i) => grid.hexes[i].land > 0;
// 台湾：Geofabrik china 抽取不含台湾（OSM 中台湾是单独抽取），线路/车站/距离全部无数据 → null；
// 港澳台：民航局/交通运输部统计不含 → 机场/港口吞吐字段 null（不是 0）
const isTW = (i) => grid.hexes[i].prov === 710000;
const noStats = (i) => [710000, 810000, 820000].includes(grid.hexes[i].prov);
const landOnly = (arr) => Array.from(arr, (v, i) => (isTW(i) ? null : onLand(i) ? v : (v ? v : null)));
const statOnly = (arr) => Array.from(arr, (v, i) => (noStats(i) ? null : onLand(i) ? v : (v ? v : null)));
const distOut = (d) => Array.from(d, (v, i) => (onLand(i) && !isTW(i) && v >= 0 ? v * 25 : null));
// 交通可达性指数（0–100）：线路密度 + 枢纽，log 压缩，供“道路/铁路”与贸易路线参考
const access = F();
for (let i = 0; i < N; i++) {
  if (!onLand(i)) continue;
  const s = 1.0 * Math.log1p(hexLen.motorway[i]) + 1.2 * Math.log1p(hexLen.hsr[i]) + 0.6 * Math.log1p(hexLen.rail[i]) + 0.3 * Math.log1p(hexLen.trunk[i]) + 0.4 * Math.log1p(hexLen.metro[i])
    + 0.25 * Math.log1p(H.airportPax[i] / 1e5) + 0.25 * Math.log1p(H.portCargo[i] / 100) + 0.5 * H.hsrStations[i];
  access[i] = s;
}
const amax = Math.max(...access);
// 注意 access 是 Float64Array，不能直接存 null → 单独生成普通数组
const accessOut = Array.from(access, (v, i) => (onLand(i) && !isTW(i) ? Math.round(100 * v / amax) : null));

const hex = {
  expresswayKm: { label: '高速公路里程', unit: 'km', desc: 'OSM highway=motorway，500 m 细格去重（双向分离式车道只算一次）后的每格长度。来源：OpenStreetMap（Geofabrik 2026-11-24）', values: roundArr(landOnly(hexLen.motorway), 3) },
  hsrKm: { label: '高速铁路里程', unit: 'km', desc: 'OSM railway=rail 且 highspeed=yes 或 maxspeed≥200，细格去重（双线只算一次）。来源：OpenStreetMap', values: roundArr(landOnly(hexLen.hsr), 3) },
  railKm: { label: '普速铁路里程', unit: 'km', desc: 'OSM railway=rail（不含高铁、站线/专用线 service=*、工业/军用 usage），细格去重。来源：OpenStreetMap', values: roundArr(landOnly(hexLen.rail), 3) },
  trunkKm: { label: '干线公路里程', unit: 'km', desc: 'OSM highway=trunk（多为国道/一级公路），细格去重。来源：OpenStreetMap', values: roundArr(landOnly(hexLen.trunk), 3) },
  metroKm: { label: '地铁/轻轨里程', unit: 'km', desc: 'OSM railway=subway|light_rail，细格去重。来源：OpenStreetMap', values: roundArr(landOnly(hexLen.metro), 3) },
  railStations: { label: '铁路客运站数', unit: '个', desc: 'OSM railway=station|halt（剔除地铁站、货场/编组站、待建站，同县同名去重）。来源：OpenStreetMap', values: landOnly(H.railStations) },
  hsrStations: { label: '高铁/城际站数', unit: '个', desc: '启发式：铁路客运站 400 m 内有高速/城际轨道（OSM highspeed=yes 或 maxspeed≥200）且最近轨道是该线路；含部分市域/城际铁路站，北京西等普速轨道更近的大站可能漏判。来源：OpenStreetMap', values: landOnly(H.hsrStations) },
  airportPax: { label: '机场旅客吞吐量(2025)', unit: '人次', desc: '民航局《2025年民航机场吞吐量排名》，机场所在格。', values: roundArr(statOnly(H.airportPax), 4) },
  airportCargo: { label: '机场货邮吞吐量(2025)', unit: '吨', desc: '民航局《2025年民航机场吞吐量排名》。', values: roundArr(statOnly(H.airportCargo), 4) },
  airportMovements: { label: '机场起降架次(2025)', unit: '架次', desc: '民航局《2025年民航机场吞吐量排名》。', values: roundArr(statOnly(H.airportMovements), 4) },
  portCargo: { label: '港口货物吞吐量(2025)', unit: '万吨', desc: '交通运输部《2025年港口货物、集装箱吞吐量》主要港口，落在港区（WPI 坐标或主港区区县）最近陆地格。', values: roundArr(statOnly(H.portCargo), 4) },
  portTeu: { label: '港口集装箱吞吐量(2025)', unit: '万TEU', desc: '交通运输部《2025年港口货物、集装箱吞吐量》。', values: roundArr(statOnly(H.portTeu), 4) },
  harbor: { label: '港口等级', unit: '级', desc: '3=交通运输部统计的沿海主要港口，2=内河主要港口，1=仅见于 NGA World Port Index 的其他港口，0=无。', values: statOnly(H.harbor) },
  distHsrStationKm: { label: '到最近高铁站距离', unit: 'km', desc: '六边形网格步数×25 km（多源 BFS），陆地格。', values: distOut(dHsr) },
  distAirportKm: { label: '到最近民航机场距离', unit: 'km', desc: '到 2025 年有旅客吞吐的民航机场所在格的网格距离（步数×25 km）。', values: distOut(dAir) },
  distExpresswayKm: { label: '到最近高速公路距离', unit: 'km', desc: '网格步数×25 km。', values: distOut(dExp) },
  accessIndex: { label: '交通可达性指数', unit: '0–100', desc: '派生：log 压缩的 高速+高铁+普铁+干线+地铁 线路长度、机场旅客、港口货物、高铁站加权和，归一到 100。权重见 pipeline/transport.mjs。', values: accessOut },
};

// ---------------------------------------------------------------- 7) 县 / 地级 / 省 表格列
const round = (v, d = 1) => (v == null ? null : +v.toFixed(d));
const sumBy = (items, keyFn, valFn) => { const o = {}; for (const it of items) { const k = keyFn(it); if (!k) continue; const v = valFn(it); if (v == null) continue; o[k] = (o[k] || 0) + v; } return o; };
const mapVals = (o, d = 1) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v, d)]));
const countyCols = {};
const cityCols = {};
const provCols = {};
const lenLabels = { motorway: ['expresswayKm', '高速公路里程(OSM)'], hsr: ['hsrKm', '高速铁路里程(OSM)'], rail: ['railKm', '普速铁路里程(OSM)'], trunk: ['trunkKm', '干线公路里程(OSM)'], metro: ['metroKm', '地铁/轻轨里程(OSM)'] };
for (const k of KINDS) {
  const [id, label] = lenLabels[k];
  const cv = countyLen[k];
  countyCols[id] = { label, unit: 'km', desc: 'OSM 线路按 500 m 细格去重后落入县界的长度', values: mapVals(cv) };
  cityCols[id] = { label, unit: 'km', values: mapVals(sumBy(Object.entries(cv), ([a]) => cityOf(a), ([, v]) => v)) };
  provCols[id + 'Osm'] = { label, unit: 'km', values: mapVals(sumBy(Object.entries(cv), ([a]) => provOf(a), ([, v]) => v)) };
}
// 线路密度（km / 100 km²）
countyCols.expresswayDensity = { label: '高速公路密度(OSM)', unit: 'km/百km²', values: mapVals(Object.fromEntries(Object.entries(countyLen.motorway).filter(([a]) => C.byAdcode[a]?.areaKm2 > 0).map(([a, v]) => [a, 100 * v / C.byAdcode[a].areaKm2])), 2) };
countyCols.railStations = { label: '铁路客运站数(OSM)', unit: '个', values: sumBy(stationsU, (s) => s.ad, () => 1) };
countyCols.hsrStations = { label: '高铁/城际站数(OSM，启发式)', unit: '个', values: sumBy(stationsU.filter((s) => s.hsr), (s) => s.ad, () => 1) };
countyCols.airportPax2025 = { label: '机场旅客吞吐量(2025)', unit: '人次', values: sumBy(airports, (a) => a.ad, (a) => a.pax) };
countyCols.airportCargo2025 = { label: '机场货邮吞吐量(2025)', unit: '吨', values: mapVals(sumBy(airports, (a) => a.ad, (a) => a.cargoT), 1) };
countyCols.portCargo2025 = { label: '港口货物吞吐量(2025)', unit: '万吨', values: sumBy(ports, (p) => p.ad, (p) => p.cargo10kt) };
for (const [id, col] of Object.entries({ railStations: countyCols.railStations, hsrStations: countyCols.hsrStations })) cityCols[id] = { ...col, values: sumBy(Object.entries(col.values), ([a]) => cityOf(a), ([, v]) => v) };
cityCols.airports = { label: '民航机场数(2025 有吞吐)', unit: '个', values: sumBy(airports.filter((a) => a.pax > 0), (a) => cityOf(a.ad), () => 1) };
cityCols.airportPax2025 = { label: '机场旅客吞吐量(2025)', unit: '人次', values: sumBy(airports, (a) => cityOf(a.ad), (a) => a.pax) };
cityCols.airportCargo2025 = { label: '机场货邮吞吐量(2025)', unit: '吨', values: mapVals(sumBy(airports, (a) => cityOf(a.ad), (a) => a.cargoT), 1) };
cityCols.portCargo2025 = { label: '港口货物吞吐量(2025)', unit: '万吨', desc: '交通运输部主要港口；按港口锚点所在地级市归属（宁波舟山港整体计入宁波，北部湾港整体计入钦州等，见 sources/transport.md）', values: sumBy(ports, (p) => cityOf(p.ad), (p) => p.cargo10kt) };
cityCols.portTeu2025 = { label: '港口集装箱吞吐量(2025)', unit: '万TEU', values: sumBy(ports, (p) => cityOf(p.ad), (p) => p.teu10k) };
// 省级：国家统计局年鉴表 + 民航/港口汇总
const nbs = Papa.parse(fs.readFileSync(r('nbs2025_province_transport.csv'), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).join('\n'), { header: true, dynamicTyping: true }).data.filter((x) => x.adcode && x.adcode !== 100000);
const NBS_COLS = {
  railKm: ['铁路营业里程(2024底)', 'km'], waterwayKm: ['内河航道里程(2024底)', 'km'], roadKm: ['公路里程(2024底)', 'km'], expresswayKm: ['高速公路里程(2024底)', 'km'],
  class1Km: ['一级公路里程(2024底)', 'km'], class2Km: ['二级公路里程(2024底)', 'km'],
  pax_total: ['客运量合计(2024，不含民航)', '万人'], pax_rail: ['铁路客运量(2024)', '万人'], pax_road: ['公路客运量(2024)', '万人'], pax_water: ['水路客运量(2024)', '万人'],
  frt_total: ['货运量合计(2024，不含民航管道)', '万吨'], frt_rail: ['铁路货运量(2024)', '万吨'], frt_road: ['公路货运量(2024)', '万吨'], frt_water: ['水路货运量(2024)', '万吨'],
};
for (const [k, [label, unit]] of Object.entries(NBS_COLS)) {
  const id = 'nbs_' + k.replace(/_(\w)/g, (_, c) => c.toUpperCase());
  provCols[id] = { label, unit, desc: '《中国统计年鉴2025》表16-3/16-11/16-13（分地区；客/货运合计不含“不分地区”的民航、管道）', values: Object.fromEntries(nbs.filter((x) => x[k] != null && x[k] !== '').map((x) => [String(x.adcode), x[k]])) };
}
provCols.airportPax2025 = { label: '机场旅客吞吐量(2025)', unit: '人次', values: sumBy(airports, (a) => provOf(a.ad), (a) => a.pax) };
provCols.airportCargo2025 = { label: '机场货邮吞吐量(2025)', unit: '吨', values: mapVals(sumBy(airports, (a) => provOf(a.ad), (a) => a.cargoT), 1) };
const motProv = motRows.filter((x) => !x.port && x.segment !== 'total' && !/合计/.test(x.province));
const provAd = Object.fromEntries(nbs.map((x) => [x.province, String(x.adcode)]));
provCols.portCargoCoastal2025 = { label: '沿海港口货物吞吐量(2025)', unit: '万吨', values: Object.fromEntries(motProv.filter((x) => x.segment === 'coastal').map((x) => [provAd[x.province], x.cargo_10kt])) };
provCols.portCargoInland2025 = { label: '内河港口货物吞吐量(2025)', unit: '万吨', values: Object.fromEntries(motProv.filter((x) => x.segment === 'inland').map((x) => [provAd[x.province], x.cargo_10kt])) };
provCols.portTeu2025 = { label: '港口集装箱吞吐量(2025，沿海+内河)', unit: '万TEU', values: sumBy(motProv, (x) => provAd[x.province], (x) => (x.teu_10k === '' ? null : x.teu_10k)) };

// ---------------------------------------------------------------- 8) 点要素
const paxSorted = airports.filter((a) => a.pax > 0).sort((a, b) => b.pax - a.pax);
const cargoPortsSorted = [...ports].sort((a, b) => (b.cargo10kt || 0) - (a.cargo10kt || 0));
const teuPortsSorted = [...ports].sort((a, b) => (b.teu10k || 0) - (a.teu10k || 0));
const points = [];
for (const a of airports) points.push({ kind: 'airport', name: a.caacName, lon: +a.lon.toFixed(4), lat: +a.lat.toFixed(4), hex: a.hex,
  props: { iata: a.iata, icao: a.icao, pax2025: a.pax, paxRank: a.paxRank ?? null, cargoT2025: a.cargoT != null ? Math.round(a.cargoT) : null, cargoRank: a.cargoRank ?? null, movements2025: a.movements, county: a.ad, top10: !!a.paxRank && a.paxRank <= 10, tier: a.pax >= 3e7 ? 'hub' : a.pax >= 1e7 ? 'major' : a.pax >= 1e6 ? 'regional' : 'local' } });
for (const a of extraAirports) points.push({ kind: 'airport', name: a.name, lon: +a.lon.toFixed(4), lat: +a.lat.toFixed(4), hex: hexOfLonLat(a.lon, a.lat), props: { iata: a.iata, icao: a.icao, region: a.region, pax2025: null, note: '港澳台机场不在民航局统计内' } });
for (const p of ports) points.push({ kind: 'port', name: p.name + '港', lon: +p.lon.toFixed(4), lat: +p.lat.toFixed(4), hex: p.hex,
  props: { segment: p.segment, province: p.province, cargo10kt2025: p.cargo10kt, foreign10kt2025: p.foreign10kt, teu10k2025: p.teu10k, cargoRank: cargoPortsSorted.indexOf(p) + 1, teuRank: p.teu10k ? teuPortsSorted.indexOf(p) + 1 : null, location: p.loc } });
for (const p of minorPorts) points.push({ kind: 'harbor', name: p.name, lon: +(+p.lon).toFixed(4), lat: +(+p.lat).toFixed(4), hex: p.hex, props: { wpi: p.wpi, harborSize: p.size, harborType: p.type, note: p.note || null } });
for (const s of stationsU.filter((s) => s.hsr)) points.push({ kind: 'hsr_station', name: s.name, lon: +s.lon.toFixed(4), lat: +s.lat.toFixed(4), hex: s.hex, props: { county: s.ad } });

// ---------------------------------------------------------------- 9) 文明映射建议
const civ = {
  notes: '高速公路/高铁 = 道路/铁路（移动力与贸易路线加成）；港口 = 港口城区（Harbor），按货物吞吐量定级；机场 = 航空港（Aerodrome），按旅客吞吐量定级；accessIndex 可作为贸易路线容量/商业中心加成。',
  wonders: {
    airportPaxNo1: paxSorted[0] ? { name: paxSorted[0].caacName, pax2025: paxSorted[0].pax, rule: '2025 年旅客吞吐量全国第一' } : null,
    portCargoNo1: cargoPortsSorted[0] ? { name: cargoPortsSorted[0].name, cargo10kt2025: cargoPortsSorted[0].cargo10kt, rule: '2025 年港口货物吞吐量全国第一' } : null,
    portTeuNo1: teuPortsSorted[0] ? { name: teuPortsSorted[0].name, teu10k2025: teuPortsSorted[0].teu10k, rule: '2025 年集装箱吞吐量全国第一' } : null,
  },
  topAirportsByPax: paxSorted.slice(0, 15).map((a) => ({ name: a.caacName, iata: a.iata, pax2025: a.pax })),
  topAirportsByCargo: [...airports].sort((a, b) => (b.cargoT || 0) - (a.cargoT || 0)).slice(0, 10).map((a) => ({ name: a.caacName, iata: a.iata, cargoT2025: Math.round(a.cargoT) })),
  topPortsByCargo: cargoPortsSorted.slice(0, 15).map((p) => ({ name: p.name, segment: p.segment, cargo10kt2025: p.cargo10kt })),
  topPortsByTeu: teuPortsSorted.slice(0, 10).map((p) => ({ name: p.name, teu10k2025: p.teu10k })),
  districtSuggestions: { harbor: '港口货物吞吐量 ≥ 1 亿吨（10000 万吨）的港口所在城市给港口城区；集装箱 ≥ 1000 万 TEU 再给“国际港口”特色', aerodrome: '旅客吞吐 ≥ 1000 万人次给航空港；≥ 3000 万人次为枢纽', railroad: 'hsrKm > 0 的格视为铁路；高铁站格给车站改良' },
};

// ---------------------------------------------------------------- 10) 输出
const sources = [
  { name: 'OpenStreetMap China extract (china-261124.osm.pbf)', publisher: 'Geofabrik / OpenStreetMap contributors', url: 'https://download.geofabrik.de/asia/china.html', license: 'ODbL 1.0', retrieved: TODAY, note: 'OSM 数据时间戳 ' + (osmMeta?.mtime || '') },
  { name: '2025年民航机场吞吐量排名', publisher: '中国民用航空局', url: 'https://www.caac.gov.cn/XXGK/XXGK/TJSJ/202602/P020260226360830390937.xlsx', license: '政府公开信息', retrieved: TODAY },
  { name: 'OurAirports airports.csv', publisher: 'OurAirports', url: 'https://davidmegginson.github.io/ourairports-data/airports.csv', license: 'Public Domain', retrieved: TODAY },
  { name: '2025年港口货物、集装箱吞吐量', publisher: '交通运输部综合规划司', url: 'https://xxgk.mot.gov.cn/jigou/zhghs/202601/t20260130_4199411.html', license: '政府公开信息', retrieved: TODAY },
  { name: 'World Port Index (Pub 150)', publisher: 'NGA（经 RIMES CKAN 镜像）', url: 'https://ckan.rimes.int/dataset/maritime-safety-information/resource/23538e38-830f-4df1-b69d-4469fa6ee7af', license: 'US Government public domain', retrieved: TODAY },
  { name: '中国统计年鉴2025 表16-3/16-11/16-13', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/ndsj/2025/indexch.htm', license: '政府公开信息', retrieved: TODAY },
];
const layer = {
  id: 'transport', title: '交通', year: '2025（民航/港口）· 2024（统计年鉴）· 2026-11（OSM 路网）', sources,
  hex, county: countyCols, city: cityCols, province: provCols, points, lines, civ,
  stats: {
    osmLengthKmDedup: Object.fromEntries(Object.entries(totLenKm).map(([k, v]) => [k, Math.round(v)])),
    osmLengthKmRawGeometry: Object.fromEntries(Object.entries(rawLenKm).map(([k, v]) => [k, Math.round(v)])),
    nbsNational2024: { railKm: 162110, expresswayKm: 190678, note: '《中国统计年鉴2025》表16-3 全国行' },
    caacTotal2025: caacTotal ? { pax: caacTotal[2], cargoT: Math.round(caacTotal[6]), movements: caacTotal[10] } : null,
    airportsMatched: airports.length, airportsUnmatched: unmatched, railStations: stationsU.length, hsrStations: stationsU.filter((s) => s.hsr).length,
  },
};
const file = writeLayer('transport', layer);
const sz = fs.statSync(file).size;
const linesSz = JSON.stringify(lines).length;
console.log('wrote', file, (sz / 1e6).toFixed(2), 'MB; lines', (linesSz / 1e6).toFixed(2), 'MB');
