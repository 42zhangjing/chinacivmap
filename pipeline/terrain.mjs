// 地形领域：海拔/起伏、土地覆盖、河湖、海陆判定、《文明》地形分类
// 运行：node pipeline/terrain.mjs   （首次会下载，之后读 raw/terrain 缓存）
// 输出：data/layers/terrain.json
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';
import { fromFile } from 'geotiff';
import * as shapefile from 'shapefile';
import { ROOT, loadGrid, loadCounties, unproject, axialToXY, HEX_SIZE_M, NEIGHBOR_DIRS, writeLayer, roundArr } from '../lib/grid.mjs';
import { RAW, Z, WC_LEVEL, ensureZips, fetchTiles, fetchWorldCover, wcName, neededTiles, neededWC } from './terrain-fetch.mjs';

const T0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
const TODAY = '2026-11-26';

// TERRAIN_OFFLINE=1 时只用已缓存文件（调试用）
const OFFLINE = process.env.TERRAIN_OFFLINE === '1';
if (!OFFLINE) await ensureZips();
const tiles = OFFLINE ? neededTiles() : await fetchTiles();
const wcList = OFFLINE ? neededWC() : await fetchWorldCover();

const g = loadGrid();
const N = g.count;
const H = g.hexes;

// ---------- 快速投影 + hex 查找（与 lib/grid.mjs 的 d3 Albers 完全一致，已数值核对） ----------
const DEG = Math.PI / 180, RE = 6371008.8;
const s1 = Math.sin(25 * DEG), s2 = Math.sin(47 * DEG), NN = (s1 + s2) / 2, CC = 1 + s1 * (2 * NN - s1), R0 = Math.sqrt(CC) / NN;
const rhoOf = (lat) => RE * Math.sqrt(CC - 2 * NN * Math.sin(lat * DEG)) / NN;
const thetaOf = (lon) => NN * (lon - 105) * DEG;
let qMin = Infinity, qMax = -Infinity, rMin = Infinity, rMax = -Infinity;
for (const h of H) { qMin = Math.min(qMin, h.q); qMax = Math.max(qMax, h.q); rMin = Math.min(rMin, h.r); rMax = Math.max(rMax, h.r); }
const QW = qMax - qMin + 1, RH = rMax - rMin + 1;
const IDX = new Int32Array(QW * RH).fill(-1);
H.forEach((h, i) => { IDX[(h.r - rMin) * QW + (h.q - qMin)] = i; });
const SQ3 = Math.sqrt(3);
function hexAtXY(x, y) {
  const qf = (SQ3 / 3 * x - y / 3) / HEX_SIZE_M, rf = (2 / 3 * y) / HEX_SIZE_M;
  let rx = Math.round(qf), rz = Math.round(rf); const yc = -qf - rf; let ry = Math.round(yc);
  const dx = Math.abs(rx - qf), dy = Math.abs(ry - yc), dz = Math.abs(rz - rf);
  if (dx > dy && dx > dz) rx = -ry - rz; else if (!(dy > dz)) rz = -rx - ry;
  const qi = rx - qMin, ri = rz - rMin;
  if (qi < 0 || qi >= QW || ri < 0 || ri >= RH) return -1;
  return IDX[ri * QW + qi];
}
function hexAtLL(lon, lat) {
  const rho = rhoOf(lat), t = thetaOf(lon);
  return hexAtXY(rho * Math.sin(t), -(RE * R0 - rho * Math.cos(t)));
}
const neigh = H.map((h) => NEIGHBOR_DIRS.map(([dq, dr]) => {
  const qi = h.q + dq - qMin, ri = h.r + dr - rMin;
  return qi < 0 || qi >= QW || ri < 0 || ri >= RH ? -1 : IDX[ri * QW + qi];
}).filter((j) => j >= 0));

// ---------- 1. 海拔（AWS Terrain Tiles terrarium z7） ----------
const eCnt = new Float64Array(N), eSum = new Float64Array(N), eSq = new Float64Array(N), eMin = new Float64Array(N).fill(Infinity), eMax = new Float64Array(N).fill(-Infinity);
const lCnt = new Float64Array(N), lSum = new Float64Array(N), lSq = new Float64Array(N), lMin = new Float64Array(N).fill(Infinity), lMax = new Float64Array(N).fill(-Infinity);
const wCnt = new Float64Array(N), wSum = new Float64Array(N); // 负值（海底/洼地）
const sCnt = new Float64Array(N), sSum = new Float64Array(N), sSteep = new Float64Array(N); // 坡度
// 有效陆地像素：Terrain Tiles 在内陆湖泊/河道/水库处有大量虚假深坑（如太湖、西江、临安 −2,199 m）。
// 中国陆地最低点为艾丁湖约 −154 m，因此：任何 < −160 m 的像素视为无数据；吐鲁番盆地（87.5–91.5°E, 41.8–43.8°N）
// 以外 < 0 m 的像素也视为无数据（中国其他地方没有低于海平面的陆地；含海格本来就只用 > 0 像素）。
const TURPAN = [87.5, 41.8, 91.5, 43.8];
const PIT_FLOOR = -160, PIT_ELSEWHERE = 0;
const inTurpan = (lon, lat) => lon >= TURPAN[0] && lon <= TURPAN[2] && lat >= TURPAN[1] && lat <= TURPAN[3];
const vCnt = new Float64Array(N), vSum = new Float64Array(N), vSq = new Float64Array(N), vMin = new Float64Array(N).fill(Infinity), vMax = new Float64Array(N).fill(-Infinity);
const pitCnt = new Float64Array(N);
const vals = Array.from({ length: N }, () => []); // 每格有效像素值（用于百分位）
{
  const n2 = 2 ** Z;
  const el = new Float32Array(256 * 256);
  let used = 0;
  for (const [tx, ty] of tiles) {
    const f = path.join(RAW, `terrarium/${Z}/${tx}_${ty}.png`);
    if (!fs.existsSync(f)) continue;
    const png = PNG.sync.read(fs.readFileSync(f));
    const d = png.data;
    for (let k = 0; k < 65536; k++) el[k] = d[4 * k] * 256 + d[4 * k + 1] + d[4 * k + 2] / 256 - 32768;
    const tcos = new Float64Array(256), tsin = new Float64Array(256);
    for (let c = 0; c < 256; c++) { const t = thetaOf((tx + (c + 0.5) / 256) / n2 * 360 - 180); tcos[c] = Math.cos(t); tsin[c] = Math.sin(t); }
    for (let r = 0; r < 256; r++) {
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty + (r + 0.5) / 256) / n2))) / DEG;
      const rho = rhoOf(lat), px = 2 * Math.PI * RE * Math.cos(lat * DEG) / (256 * n2);
      for (let c = 0; c < 256; c++) {
        const i = hexAtXY(rho * tsin[c], -(RE * R0 - rho * tcos[c]));
        if (i < 0) continue;
        const v = el[r * 256 + c];
        eCnt[i]++; eSum[i] += v; eSq[i] += v * v; if (v < eMin[i]) eMin[i] = v; if (v > eMax[i]) eMax[i] = v;
        if (v > 0) { lCnt[i]++; lSum[i] += v; lSq[i] += v * v; if (v < lMin[i]) lMin[i] = v; if (v > lMax[i]) lMax[i] = v; }
        else { wCnt[i]++; wSum[i] += v; }
        const floor = H[i].land > 0 ? (inTurpan((tx + (c + 0.5) / 256) / n2 * 360 - 180, lat) ? PIT_FLOOR : PIT_ELSEWHERE) : -Infinity;
        if (v >= floor) { vCnt[i]++; vSum[i] += v; vSq[i] += v * v; if (v < vMin[i]) vMin[i] = v; if (v > vMax[i]) vMax[i] = v; vals[i].push(v); }
        else pitCnt[i]++;
        if (r > 0 && r < 255 && c > 0 && c < 255 && v > 0 &&
          el[r * 256 + c + 1] >= floor && el[r * 256 + c - 1] >= floor && el[(r + 1) * 256 + c] >= floor && el[(r - 1) * 256 + c] >= floor) {
          const gx = (el[r * 256 + c + 1] - el[r * 256 + c - 1]) / (2 * px), gy = (el[(r + 1) * 256 + c] - el[(r - 1) * 256 + c]) / (2 * px);
          const sl = Math.atan(Math.hypot(gx, gy)) / DEG;
          sCnt[i]++; sSum[i] += sl; if (sl > 15) sSteep[i]++;
        }
      }
    }
    used++;
  }
  log('elevation tiles', used);
}

// ---------- 2. 土地覆盖（ESA WorldCover 2021 v200，概览级约 300 m） ----------
const WC_CLASSES = { 10: 0, 20: 1, 30: 2, 40: 3, 50: 4, 60: 5, 70: 6, 80: 7, 90: 8, 95: 9, 100: 10 };
const LC_KEYS = ['tree', 'shrub', 'grass', 'crop', 'built', 'bare', 'snow', 'water', 'wetland', 'mangrove', 'moss'];
const NL = LC_KEYS.length;
const lcCnt = new Float64Array(N * NL), lcTot = new Float64Array(N), lcNoData = new Float64Array(N);
const CODE2K = new Int8Array(256).fill(-1);
for (const [c, k] of Object.entries(WC_CLASSES)) CODE2K[+c] = k;
{
  const W = 36000 >> WC_LEVEL, step = 3 / W;
  let used = 0;
  for (const [lat0, lon0] of wcList) {
    const f = path.join(RAW, `worldcover/L${WC_LEVEL}`, wcName(lat0, lon0) + '.u8.gz');
    if (!fs.existsSync(f)) continue;
    const band = zlib.gunzipSync(fs.readFileSync(f));
    const tcos = new Float64Array(W), tsin = new Float64Array(W);
    for (let c = 0; c < W; c++) { const t = thetaOf(lon0 + (c + 0.5) * step); tcos[c] = Math.cos(t); tsin[c] = Math.sin(t); }
    for (let r = 0; r < W; r++) {
      const lat = lat0 + 3 - (r + 0.5) * step;
      const rho = rhoOf(lat);
      for (let c = 0; c < W; c++) {
        const i = hexAtXY(rho * tsin[c], -(RE * R0 - rho * tcos[c]));
        if (i < 0) continue;
        const k = CODE2K[band[r * W + c]];
        if (k < 0) { lcNoData[i]++; continue; }
        lcCnt[i * NL + k]++; lcTot[i]++;
      }
    }
    used++;
  }
  log('worldcover tiles', used);
}

// ---------- 多边形点包含（按纬度条带建边索引，奇偶规则） ----------
class PolyIndex {
  constructor(lat0 = 10, lat1 = 60, bh = 0.02) {
    this.lat0 = lat0; this.bh = bh; this.nb = Math.ceil((lat1 - lat0) / bh);
    this.bands = Array.from({ length: this.nb }, () => []);
  }
  addRing(ring, id) {
    for (let k = 0; k < ring.length - 1; k++) {
      const [x1, y1] = ring[k], [x2, y2] = ring[k + 1];
      if (y1 === y2) continue;
      const b0 = Math.max(0, Math.floor((Math.min(y1, y2) - this.lat0) / this.bh)), b1 = Math.min(this.nb - 1, Math.floor((Math.max(y1, y2) - this.lat0) / this.bh));
      for (let b = b0; b <= b1; b++) this.bands[b].push([x1, y1, x2, y2, id]);
    }
  }
  // 返回包含该点的 id 集合中奇数次穿越的那些 id（每个 id 是一个独立多边形/要素）
  hits(lon, lat) {
    const b = Math.floor((lat - this.lat0) / this.bh);
    if (b < 0 || b >= this.nb) return [];
    const par = new Map();
    for (const [x1, y1, x2, y2, id] of this.bands[b]) {
      if ((y1 > lat) !== (y2 > lat) && lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1) par.set(id, !par.get(id));
    }
    const out = [];
    for (const [id, v] of par) if (v) out.push(id);
    return out;
  }
}
const BB = [65, 10, 145, 60];
const inBB = (lon, lat) => lon >= BB[0] && lon <= BB[2] && lat >= BB[1] && lat <= BB[3];
async function readShp(name, sub = 'ne') {
  const base = path.join(RAW, sub, name, name);
  const src = await shapefile.open(base + '.shp', base + '.dbf', { encoding: 'utf-8' });
  const out = [];
  for (;;) { const r = await src.read(); if (r.done) break; out.push(r.value); }
  return out;
}
function polysOf(geom) { return !geom ? [] : geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : []; }
function linesOf(geom) { return !geom ? [] : geom.type === 'LineString' ? [geom.coordinates] : geom.type === 'MultiLineString' ? geom.coordinates : []; }
function touchesBB(coords) { for (const [x, y] of coords) if (inBB(x, y)) return true; return false; }

// 37 点 hex 子采样（与 01-grid 相同的小 hex 格）
const SUB = [];
{ const n = 3, small = HEX_SIZE_M / (n + 1); for (let dq = -n; dq <= n; dq++) for (let dr = -n; dr <= n; dr++) { if (Math.abs(dq + dr) > n) continue; SUB.push([small * SQ3 * (dq + dr / 2), small * 1.5 * dr]); } }
const subLL = H.map((h) => { const [cx, cy] = axialToXY(h.q, h.r); return SUB.map(([dx, dy]) => unproject(cx + dx, cy + dy)); });

// ---------- 3. 海陆（Natural Earth 10m land）+ 邻国 ----------
const oceanFrac = new Float64Array(N);
const foreignCountry = new Array(N).fill(null);
{
  const land = await readShp('ne_10m_land');
  const idx = new PolyIndex();
  let fid = 0;
  for (const f of land) for (const poly of polysOf(f.geometry)) { if (!touchesBB(poly[0])) continue; for (const ring of poly) idx.addRing(ring, 0); fid++; }
  for (let i = 0; i < N; i++) {
    let sea = 0;
    for (const [lon, lat] of subLL[i]) if (idx.hits(lon, lat).length === 0) sea++;
    oceanFrac[i] = sea / SUB.length;
  }
  log('ne land done');
  // 邻国：land===0 的格，看中心落在哪个国家（NE admin0，ADMIN 字段）
  const ctry = await readShp('ne_10m_admin_0_countries');
  const cidx = new PolyIndex();
  const cname = [];
  ctry.forEach((f, k) => {
    const ps = polysOf(f.geometry).filter((p) => touchesBB(p[0]));
    if (!ps.length) return;
    cname[k] = clean(f.properties.NAME_ZH) || clean(f.properties.NAME) || clean(f.properties.ADMIN);
    for (const p of ps) for (const ring of p) cidx.addRing(ring, k);
  });
  for (let i = 0; i < N; i++) {
    if (H[i].land) continue;
    const votes = new Map();
    for (const [lon, lat] of subLL[i]) for (const id of cidx.hits(lon, lat)) votes.set(id, (votes.get(id) || 0) + 1);
    let best = null, bv = 0;
    for (const [id, v] of votes) if (v > bv) { bv = v; best = id; }
    // NE 的「中华民国」多边形是中国台湾省，不是邻国：DataV 边界外的台湾离岛格不记邻国名
    if (best != null && cname[best] !== '中华民国') foreignCountry[i] = ({ '朝鲜民主主义人民共和国': '朝鲜' })[cname[best]] ?? cname[best];
  }
}

// ---------- 4. 湖泊（Natural Earth 10m lakes） ----------
const TRAD2SIMP = { '漢江': '汉江', '東江': '东江', '無定河': '无定河', '圖們江': '图们江', '九龍江': '九龙江', '駱馬湖': '骆马湖', '呼倫湖': '呼伦湖', '烏梁素海': '乌梁素海', '鄱湖': '鄱阳湖', '阿其克庫勒湖': '阿其克库勒湖' };
// NE 在中国境内沿用下游外国河名：境内格改为中国境内河段名；无法确认对应关系的（Hudi、Tista、Ganges）在中国格上置空
const IN_CHINA_NAME = { '湄公河': '澜沧江', '布拉马普特拉河': '雅鲁藏布江', '萨普特河': '朋曲', '卢希特河': '察隅河', '印度河': '狮泉河', '胡迪河': null, '提斯塔河': null, '恒河': null };
const EN_OVERRIDE = { 'Lancang': '澜沧江', 'Hailar': '海拉尔河', 'Dam': null, 'Ulgain Gobi': null };
const hasCN = (s) => Object.prototype.hasOwnProperty.call(IN_CHINA_NAME, s);
function clean(v) { return v == null ? '' : String(v).replace(/[\s\u0000]+$/u, '').replace(/^[\s\u0000]+/u, ''); }
const zh = (p) => {
  const en = clean(p.name);
  if (en && Object.prototype.hasOwnProperty.call(EN_OVERRIDE, en)) return EN_OVERRIDE[en];
  let s = clean(p.name_zh) || en || null;
  if (s && TRAD2SIMP[s]) s = TRAD2SIMP[s];
  return s;
};
const lakeFrac = new Float64Array(N);
const lakeName = new Array(N).fill(null);
const lakeLines = [];
{
  const lakes = await readShp('ne_10m_lakes');
  const idx = new PolyIndex();
  const names = [];
  lakes.forEach((f, k) => {
    const ps = polysOf(f.geometry).filter((p) => touchesBB(p[0]));
    if (!ps.length) return;
    names[k] = zh(f.properties);
    for (const p of ps) {
      for (const ring of p) idx.addRing(ring, k);
      lakeLines.push({ kind: 'lake', name: names[k], scalerank: f.properties.scalerank, coords: p[0] });
    }
  });
  for (let i = 0; i < N; i++) {
    const votes = new Map(); let n = 0;
    for (const [lon, lat] of subLL[i]) { const hs = idx.hits(lon, lat); if (hs.length) { n++; votes.set(hs[0], (votes.get(hs[0]) || 0) + 1); } }
    lakeFrac[i] = n / SUB.length;
    let best = null, bv = 0;
    for (const [id, v] of votes) if (v > bv) { bv = v; best = id; }
    if (best != null) lakeName[i] = names[best];
  }
  log('ne lakes done');
}

// ---------- 5. 河流：HydroRIVERS（流量/等级）+ Natural Earth（名称、前端线） ----------
const rivDis = new Float64Array(N), rivOrd = new Int8Array(N), rivUp = new Float64Array(N);
const rivName = new Array(N).fill(null), rivRank = new Int8Array(N).fill(99);
function walk(coords, stepDeg, fn) {
  for (let k = 0; k < coords.length; k++) {
    const [x1, y1] = coords[k];
    fn(x1, y1);
    if (k + 1 < coords.length) {
      const [x2, y2] = coords[k + 1];
      const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / stepDeg);
      for (let s = 1; s < n; s++) fn(x1 + (x2 - x1) * s / n, y1 + (y2 - y1) * s / n);
    }
  }
}
const STREAM_MIN_CMS = 60;
const hrLines = [];
{
  const base = path.join(RAW, 'hydrorivers/HydroRIVERS_v10_as_shp/HydroRIVERS_v10_as');
  const src = await shapefile.open(base + '.shp', base + '.dbf');
  let n = 0, kept = 0;
  for (;;) {
    const r = await src.read(); if (r.done) break; n++;
    const f = r.value, p = f.properties;
    if (p.DIS_AV_CMS < 1) continue;
    const cs = f.geometry.coordinates;
    if (!touchesBB(cs)) continue;
    kept++;
    walk(cs, 0.01, (lon, lat) => {
      const i = hexAtLL(lon, lat); if (i < 0) return;
      if (p.DIS_AV_CMS > rivDis[i]) rivDis[i] = p.DIS_AV_CMS;
      if (p.ORD_STRA > rivOrd[i]) rivOrd[i] = p.ORD_STRA;
      if (p.UPLAND_SKM > rivUp[i]) rivUp[i] = p.UPLAND_SKM;
    });
    if (p.DIS_AV_CMS >= STREAM_MIN_CMS) hrLines.push({ dis: p.DIS_AV_CMS, main: p.MAIN_RIV, next: p.NEXT_DOWN, id: p.HYRIV_ID, coords: cs });
  }
  log('hydrorivers records', n, 'kept', kept, 'line segs', hrLines.length);
}
const neRiverLines = [];
{
  const rivers = await readShp('ne_10m_rivers_lake_centerlines');
  for (const f of rivers) {
    const p = f.properties;
    for (const cs of linesOf(f.geometry)) {
      if (!touchesBB(cs)) continue;
      const name = zh(p);
      neRiverLines.push({ kind: p.featurecla === 'Lake Centerline' ? 'lake_centerline' : 'river', name, scalerank: p.scalerank, coords: cs });
      walk(cs, 0.01, (lon, lat) => {
        const i = hexAtLL(lon, lat); if (i < 0) return;
        if (name && H[i].land && hasCN(name) && IN_CHINA_NAME[name] == null) return; // 中国格上不用无法对应的外国河名，让次级河名胜出
        if (name && p.scalerank < rivRank[i]) { rivRank[i] = p.scalerank; rivName[i] = name; }
      });
    }
  }
  for (let i = 0; i < N; i++) if (H[i].land && rivName[i] && hasCN(rivName[i])) rivName[i] = IN_CHINA_NAME[rivName[i]];
  log('ne rivers', neRiverLines.length);
}

// ---------- 6. 气候常年值（WorldClim 2.1，10′，1970–2000），用于冻土/沙漠/雨林判定 ----------
async function readWC(b) {
  const t = await fromFile(path.join(RAW, `worldclim/wc2.1_10m_bio_${b}.tif`));
  const im = await t.getImage();
  const [ras] = await im.readRasters();
  return { ras, W: im.getWidth(), Hh: im.getHeight() };
}
function sampleBilinear({ ras, W, Hh }, lon, lat) {
  const fx = (lon + 180) / 360 * W - 0.5, fy = (90 - lat) / 180 * Hh - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  let s = 0, ws = 0;
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const x = x0 + dx, y = y0 + dy;
    if (x < 0 || x >= W || y < 0 || y >= Hh) continue;
    const v = ras[y * W + x];
    if (!(v > -1e30)) continue;
    const w = (1 - Math.abs(fx - x)) * (1 - Math.abs(fy - y));
    s += v * w; ws += w;
  }
  return ws > 0 ? s / ws : null;
}
const clim = {};
for (const [key, b] of [['tAnn', 1], ['tWarmQ', 10], ['tColdQ', 11], ['precip', 12]]) {
  const R = await readWC(b);
  clim[key] = H.map((h, hi) => {
    let v = sampleBilinear(R, h.lon, h.lat);
    if (v == null) { // 沿海：用子采样点平均
      let s = 0, n = 0;
      for (const [lon, lat] of subLL[hi]) { const u = sampleBilinear(R, lon, lat); if (u != null) { s += u; n++; } }
      v = n ? s / n : null;
    }
    return v;
  });
}
log('worldclim done');

// ---------- 7. 每格汇总 ----------
const f = (a, b) => (b > 0 ? a / b : null);
const elevMean = new Array(N), elevMin = new Array(N), elevMax = new Array(N), elevStd = new Array(N), slopeMean = new Array(N), steepFrac = new Array(N), seaDepth = new Array(N);
const elevP02 = new Array(N), elevP98 = new Array(N);
const lc = Object.fromEntries(LC_KEYS.map((k) => [k, new Array(N).fill(null)]));
const outside = new Array(N).fill(null);
const lcDen = new Float64Array(N);
for (let i = 0; i < N; i++) {
  const h = H[i];
  // 海岸格（有海）只用正海拔像素统计陆地部分；内陆格用全部像素（保留吐鲁番盆地等负海拔）
  // 内陆格用"有效像素"（剔除虚假深坑，见第 1 节），保留吐鲁番盆地真实负海拔
  const useLand = oceanFrac[i] > 0.02 || !h.land;
  const c = useLand ? lCnt[i] : vCnt[i];
  if (c > 0) {
    const m = (useLand ? lSum[i] : vSum[i]) / c;
    elevMean[i] = m;
    elevMin[i] = useLand ? lMin[i] : vMin[i];
    elevMax[i] = useLand ? lMax[i] : vMax[i];
    elevStd[i] = Math.sqrt(Math.max(0, (useLand ? lSq[i] : vSq[i]) / c - m * m));
    const a = useLand ? vals[i].filter((v) => v > 0) : vals[i];
    if (a.length) {
      a.sort((x, y) => x - y);
      const q = (p) => a[Math.min(a.length - 1, Math.max(0, Math.round(p * (a.length - 1))))];
      elevP02[i] = q(0.02); elevP98[i] = q(0.98);
    } else elevP02[i] = elevP98[i] = null;
  } else { elevMean[i] = elevMin[i] = elevMax[i] = elevStd[i] = elevP02[i] = elevP98[i] = null; }
  vals[i] = null;
  slopeMean[i] = f(sSum[i], sCnt[i]);
  steepFrac[i] = f(sSteep[i], sCnt[i]);
  seaDepth[i] = oceanFrac[i] > 0.3 && wCnt[i] > 0 ? wSum[i] / wCnt[i] : null;
  // 土地覆盖比例：分母 = 有效像素（WorldCover 海面为无数据，所以是"陆地+内陆水体"部分的构成）
  // WorldCover 近岸海面记为水体(80)，远海为无数据(0)。用 NE 海洋比例估计海面像素数，先扣无数据，剩余从水体里扣掉
  const all = lcTot[i] + lcNoData[i];
  const seaInWater = Math.min(lcCnt[i * NL + 7], Math.max(0, oceanFrac[i] * all - lcNoData[i]));
  lcCnt[i * NL + 7] -= seaInWater;
  const den = lcTot[i] - seaInWater;
  lcDen[i] = den;
  for (let k = 0; k < NL; k++) lc[LC_KEYS[k]][i] = den > 0.5 ? lcCnt[i * NL + k] / den : null;
  if (!h.land) outside[i] = oceanFrac[i] >= 0.5 ? 'ocean' : 'foreign';
}

// ---------- 8. 《文明》地形分类 ----------
const base = new Array(N), relief = new Array(N), feature = new Array(N);
const isWaterHex = new Uint8Array(N);
const P = clim.precip, TW = clim.tWarmQ, TC = clim.tColdQ;
for (let i = 0; i < N; i++) {
  const h = H[i];
  const inland = lc.water[i] ?? 0;
  // 海水格：NE 海洋比例 ≥ 0.5 且 DataV 陆地比例 < 0.5（NE 10m 海岸线粗，青岛/珠海/海口/崇明等城区格 NE 判为海，但 DataV 判为陆，以 DataV 为准）
  if (oceanFrac[i] >= 0.5 && !(h.land >= 0.45) && !(h.land >= 0.3 && (lc.built[i] ?? 0) >= 0.25)) { base[i] = 'ocean'; isWaterHex[i] = 1; continue; } // 稍后区分 coast/ocean
  // 湖：NE 湖泊面 或 WorldCover 水体（WorldCover 海面为无数据，水体=内陆水体）
  const lakeShare = Math.max(lakeFrac[i], inland * (1 - oceanFrac[i]));
  if (lakeShare >= 0.5) { base[i] = 'lake'; isWaterHex[i] = 2; continue; }
}
for (let i = 0; i < N; i++) {
  if (isWaterHex[i] !== 1) continue;
  const nearLand = neigh[i].some((j) => !isWaterHex[j]);
  const shallow = seaDepth[i] != null && seaDepth[i] > -200;
  base[i] = nearLand || shallow ? 'coast' : 'ocean';
}
const RULES = {
  mountainStd: 280, mountainRelief: 1500, mountainSlope: 22,
  mountainRangeAlt: 850, mountainStdAlt: 200, // 起伏区间 ≥ 850 m 且 sd ≥ 200 m 也算山（太行、燕山、北京西山）
  hillStd: 70, hillRelief: 380, hillSlope: 7,
  alpineElev: 4000, aridPrecip: 150,
};
const elevRange = Array.from({ length: N }, (_, i) => (elevP98[i] != null ? elevP98[i] - elevP02[i] : null));
for (let i = 0; i < N; i++) {
  if (isWaterHex[i]) { relief[i] = null; feature[i] = 'none'; continue; }
  const sd = elevStd[i] ?? 0, rl = elevRange[i] ?? 0, sl = slopeMean[i] ?? 0;
  relief[i] = sd >= RULES.mountainStd || sl >= RULES.mountainSlope || (rl >= RULES.mountainRelief && sl >= 15) || (rl >= RULES.mountainRangeAlt && sd >= RULES.mountainStdAlt) ? 'mountain'
    : sd >= RULES.hillStd || sl >= RULES.hillSlope || rl >= RULES.hillRelief ? 'hills' : 'flat';
  const tree = lc.tree[i] ?? 0, shrub = lc.shrub[i] ?? 0, grass = lc.grass[i] ?? 0, crop = lc.crop[i] ?? 0, bare = lc.bare[i] ?? 0, snow = lc.snow[i] ?? 0,
    wet = (lc.wetland[i] ?? 0) + (lc.mangrove[i] ?? 0), moss = lc.moss[i] ?? 0, water = lc.water[i] ?? 0;
  const pr = P[i] ?? 400, tw = TW[i] ?? 15, tc = TC[i] ?? 0;
  // 底面
  let b;
  if (snow >= 0.4) b = 'snow';
  else if (tw < 10 || (elevMean[i] >= RULES.alpineElev && tw < 12)) b = (snow >= 0.2 ? 'snow' : 'tundra'); // 最暖季均温 < 10 °C（≈ Köppen ET），或高原面 ≥ 4000 m 且 < 12 °C
  else if (bare >= 0.6 || (bare >= 0.4 && pr < 200)) b = 'desert';
  else if (pr >= 800 || ((crop + tree) >= 0.5 && pr >= 500)) b = 'grassland';
  else b = 'plains';
  // 极干旱区（年降水 < 150 mm）里以裸地+灌溉耕地为主的格：底面沙漠（地貌给绿洲）
  if ((b === 'plains' || b === 'grassland') && pr < RULES.aridPrecip && bare + crop >= 0.4) b = 'desert';
  base[i] = b;
  // 地貌
  let ft = 'none';
  const arid = pr < 250;
  if (wet >= 0.2 || (wet + water >= 0.3 && wet >= 0.08)) ft = 'marsh';
  else if (b === 'desert' && (crop + tree + wet) >= 0.12) ft = 'oasis';
  else if (relief[i] === 'flat' && rivDis[i] >= 400 && (elevMean[i] ?? 9999) < 1000) ft = 'floodplain';
  else if (relief[i] === 'flat' && (elevMean[i] ?? 9999) < 10 && (rivDis[i] >= 50 || water >= 0.1)) ft = 'floodplain'; // 三角洲/滨湖低地
  else if (tree >= 0.5 && tc >= 12 && pr >= 1200 && b !== 'tundra' && b !== 'snow') ft = 'jungle';
  else if (tree >= 0.45 && !arid) ft = 'forest';
  feature[i] = ft;
}
// 海岸标志：陆地格邻接海（coast/ocean）或自身含海 ≥ 5%
const coastFlag = new Array(N).fill(0);
for (let i = 0; i < N; i++) {
  if (isWaterHex[i] === 1) continue;
  if (oceanFrac[i] >= 0.05 || neigh[i].some((j) => isWaterHex[j] === 1)) coastFlag[i] = 1;
}
const river = new Array(N), majorRiver = new Array(N);
for (let i = 0; i < N; i++) { river[i] = isWaterHex[i] === 1 ? 0 : rivDis[i] >= 30 ? 1 : 0; majorRiver[i] = isWaterHex[i] === 1 ? 0 : rivDis[i] >= 1000 ? 1 : 0; }

// ---------- 9. 前端线要素 ----------
function simplify(pts, tol) { // Douglas–Peucker
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-12;
    let md = -1, mi = -1;
    for (let k = a + 1; k < b; k++) { const d = Math.abs(dy * (pts[k][0] - ax) - dx * (pts[k][1] - ay)) / L; if (d > md) { md = d; mi = k; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, k) => keep[k]);
}
function simplifyRing(ring, tol) { // 闭合环：从离起点最远的点切成两段分别简化
  const [x0, y0] = ring[0]; let m = 0, md = -1;
  ring.forEach(([x, y], k) => { const d = (x - x0) ** 2 + (y - y0) ** 2; if (d > md) { md = d; m = k; } });
  if (m === 0) return ring;
  const a = simplify(ring.slice(0, m + 1), tol), b = simplify(ring.slice(m), tol);
  return a.concat(b.slice(1));
}
// 只保留落在网格（中国 + 外围 2 圈）里的部分，按连续段切开
function clipToGrid(coords) {
  const runs = []; let cur = [];
  for (const c of coords) {
    if (hexAtLL(c[0], c[1]) >= 0) cur.push(c); else { if (cur.length > 1) runs.push(cur); cur = []; }
  }
  if (cur.length > 1) runs.push(cur);
  return runs;
}
const r3 = (v) => Math.round(v * 1000) / 1000;
const lines = [];
const chinaShare = (cs) => { let n = 0; for (const [x, y] of cs) { const i = hexAtLL(x, y); if (i >= 0 && H[i].land) n++; } return n / cs.length; };
for (const L of neRiverLines) {
  for (const run of clipToGrid(L.coords)) {
    const s = simplify(run, 0.012).map(([x, y]) => [r3(x), r3(y)]);
    if (s.length < 2) continue;
    let name = L.name;
    if (name && hasCN(name) && chinaShare(run) > 0.5) name = IN_CHINA_NAME[name];
    lines.push({ kind: L.kind === 'lake_centerline' ? 'river' : 'river', name, rank: L.scalerank, coords: s });
  }
}
for (const L of lakeLines) {
  if (hexAtLL(L.coords[0][0], L.coords[0][1]) < 0 && !L.coords.some(([x, y]) => hexAtLL(x, y) >= 0)) continue;
  const s = simplifyRing(L.coords, 0.008).map(([x, y]) => [r3(x), r3(y)]);
  if (s.length < 4) continue;
  lines.push({ kind: 'lake', name: L.name, rank: L.scalerank, coords: s });
}
// HydroRIVERS 河流（多年平均流量 ≥ STREAM_MIN_CMS）：按 MAIN_RIV 合并成长线后简化，补 NE 的不足（无名称）
{
  const byId = new Map(hrLines.map((s) => [s.id, s]));
  const hasUp = new Set(hrLines.map((s) => s.next));
  // 从每个源头段（没有达到阈值的上游段）顺流而下串起来，遇到已用段停止
  const used = new Set();
  const heads = hrLines.filter((s) => !hasUp.has(s.id)).sort((a, b) => b.dis - a.dis);
  for (const hd of heads) {
    let cur = hd; const pts = []; let maxDis = 0;
    while (cur && !used.has(cur.id)) {
      used.add(cur.id);
      if (pts.length) pts.pop();
      pts.push(...cur.coords);
      maxDis = Math.max(maxDis, cur.dis);
      cur = byId.get(cur.next);
    }
    if (cur && used.has(cur.id)) pts.push(cur.coords[0]); // 接到干流
    for (const run of clipToGrid(pts)) {
      const s = simplify(run, 0.015).map(([x, y]) => [r3(x), r3(y)]);
      if (s.length < 2) continue;
      lines.push({ kind: 'stream', name: null, disCms: Math.round(maxDis), coords: s });
    }
  }
}
log('lines', lines.length, 'bytes', JSON.stringify(lines).length);

// ---------- 10. 县/市/省汇总（按县在各 hex 的面积份额加权） ----------
const counties = loadCounties();
const cityAcc = {}, provAcc = {};
const COUNTY_FIELDS = {
  elevMean: { label: '平均海拔', unit: 'm', src: elevMean, agg: 'mean' },
  elevMax: { label: '最高海拔（近似）', unit: 'm', src: elevMax, agg: 'max' },
  elevMin: { label: '最低海拔（近似）', unit: 'm', src: elevMin, agg: 'min' },
  elevStd: { label: '地形起伏（海拔标准差）', unit: 'm', src: elevStd, agg: 'mean' },
  slopeMean: { label: '平均坡度', unit: '°', src: slopeMean, agg: 'mean' },
  forestFrac: { label: '林地比例', unit: '比例', src: lc.tree, agg: 'mean' },
  cropFrac: { label: '耕地比例', unit: '比例', src: lc.crop, agg: 'mean' },
  grassFrac: { label: '草地比例', unit: '比例', src: lc.grass, agg: 'mean' },
  shrubFrac: { label: '灌丛比例', unit: '比例', src: lc.shrub, agg: 'mean' },
  builtFrac: { label: '建成区比例', unit: '比例', src: lc.built, agg: 'mean' },
  bareFrac: { label: '裸地/荒漠比例', unit: '比例', src: lc.bare, agg: 'mean' },
  snowFrac: { label: '冰雪比例', unit: '比例', src: lc.snow, agg: 'mean' },
  waterFrac: { label: '内陆水体比例', unit: '比例', src: lc.water, agg: 'mean' },
  wetlandFrac: { label: '湿地比例', unit: '比例', src: lc.wetland, agg: 'mean' },
  precip: { label: '年降水量（1970–2000 常年值）', unit: 'mm', src: P, agg: 'mean' },
  tAnn: { label: '年均气温（1970–2000 常年值）', unit: '°C', src: clim.tAnn, agg: 'mean' },
};
const countyOut = Object.fromEntries(Object.entries(COUNTY_FIELDS).map(([k, d]) => [k, { label: d.label, unit: d.unit, values: {} }]));
countyOut.riverMaxDis = { label: '境内最大河流多年平均流量', unit: 'm³/s', values: {} };
countyOut.mountainShare = { label: '山地格占比', unit: '比例', values: {} };
countyOut.hillsShare = { label: '丘陵格占比', unit: '比例', values: {} };
countyOut.civTerrain = { label: '主导文明地形', unit: '', values: {} };
function agg(hexes, src, how) {
  let s = 0, w = 0, mx = -Infinity, mn = Infinity;
  for (const { hex, w: ww } of hexes) { const v = src[hex]; if (v == null) continue; s += v * ww; w += ww; mx = Math.max(mx, v); mn = Math.min(mn, v); }
  if (w === 0) return null;
  return how === 'max' ? mx : how === 'min' ? mn : s / w;
}
const tKey = (i) => (isWaterHex[i] ? base[i] : base[i] + (relief[i] !== 'flat' ? '+' + relief[i] : '') + (feature[i] !== 'none' ? '+' + feature[i] : ''));
for (const [ad, u] of Object.entries(counties.byAdcode)) {
  if (!u.hexes || !u.hexes.length) continue;
  const vals = {};
  for (const [k, d] of Object.entries(COUNTY_FIELDS)) {
    const v = agg(u.hexes, d.src, d.agg);
    vals[k] = v;
    countyOut[k].values[ad] = v == null ? null : +v.toPrecision(d.unit === '比例' ? 2 : 4);
  }
  countyOut.riverMaxDis.values[ad] = Math.round(Math.max(...u.hexes.map(({ hex }) => rivDis[hex])));
  let mw = 0, hw = 0, tw = 0; const tv = new Map();
  for (const { hex, w } of u.hexes) { tw += w; if (relief[hex] === 'mountain') mw += w; if (relief[hex] === 'hills') hw += w; const k = tKey(hex); tv.set(k, (tv.get(k) || 0) + w); }
  countyOut.mountainShare.values[ad] = +(mw / tw).toFixed(2);
  countyOut.hillsShare.values[ad] = +(hw / tw).toFixed(2);
  countyOut.civTerrain.values[ad] = [...tv].sort((a, b) => b[1] - a[1])[0][0];
  // 市/省累加（面积加权）
  const A = u.areaKm2 || 0;
  for (const [acc, key] of [[cityAcc, u.city], [provAcc, u.prov]]) {
    const a = (acc[key] ||= { A: 0, s: {}, w: {}, mx: {}, mn: {} });
    a.A += A;
    for (const [k, d] of Object.entries(COUNTY_FIELDS)) {
      const v = vals[k]; if (v == null) continue;
      if (d.agg === 'max') a.mx[k] = Math.max(a.mx[k] ?? -Infinity, v);
      else if (d.agg === 'min') a.mn[k] = Math.min(a.mn[k] ?? Infinity, v);
      else { a.s[k] = (a.s[k] || 0) + v * A; a.w[k] = (a.w[k] || 0) + A; }
    }
  }
}
function finishAcc(acc) {
  const out = {};
  for (const [k, d] of Object.entries(COUNTY_FIELDS)) {
    out[k] = { label: d.label, unit: d.unit, values: {} };
    for (const [key, a] of Object.entries(acc)) {
      const v = d.agg === 'max' ? a.mx[k] : d.agg === 'min' ? a.mn[k] : a.w[k] ? a.s[k] / a.w[k] : null;
      out[k].values[key] = v == null || !isFinite(v) ? null : +v.toPrecision(d.unit === '比例' ? 2 : 4);
    }
  }
  return out;
}

// ---------- 11. 写图层 ----------
const R2 = (a) => roundArr(a, 2), R3 = (a) => roundArr(a, 3), R4 = (a) => roundArr(a, 4);
const intArr = (a) => Array.from(a, (v) => (v == null || !isFinite(v) ? null : Math.round(v)));
const nullOutsideNoData = (arr) => arr.map((v, i) => (lcDen[i] > 0.5 ? v : null));
const layer = {
  id: 'terrain',
  title: '地形与水系',
  year: '2021',
  sources: [
    { name: 'AWS Terrain Tiles (Terrarium, z7 ≈ 1 km)', publisher: 'Mapzen / AWS Open Data（底层 SRTM、GMTED2010、ETOPO1 等）', url: 'https://registry.opendata.aws/terrain-tiles/', license: '见 https://github.com/tilezen/joerd/blob/master/docs/attribution.md', retrieved: TODAY },
    { name: 'ESA WorldCover 10m 2021 v200（内部概览第 5 级 ≈ 300 m）', publisher: 'European Space Agency', url: 'https://esa-worldcover.org/', license: 'CC BY 4.0', retrieved: TODAY },
    { name: 'Natural Earth 10m: land, lakes, rivers_lake_centerlines, admin_0_countries (v5)', publisher: 'Natural Earth', url: 'https://www.naturalearthdata.com/downloads/10m-physical-vectors/', license: 'Public domain', retrieved: TODAY },
    { name: 'HydroRIVERS v1.0 Asia', publisher: 'WWF / HydroSHEDS (Lehner & Grill 2013)', url: 'https://www.hydrosheds.org/products/hydrorivers', license: 'HydroSHEDS licence（免费，需署名）', retrieved: TODAY },
    { name: 'WorldClim 2.1 bioclim 10′（1970–2000）', publisher: 'WorldClim (Fick & Hijmans 2017)', url: 'https://www.worldclim.org/data/worldclim21.html', license: 'CC BY-SA 4.0（学术使用说明见网站）', retrieved: TODAY },
  ],
  hex: {
    elevMean: { label: '平均海拔', unit: 'm', desc: 'Terrain Tiles z7 像素（约 1 km）在 hex 内的平均；含海的格只统计海拔 > 0 的像素', values: intArr(elevMean) },
    elevMin: { label: '最低海拔', unit: 'm', desc: '同上，有效像素最小值（已剔除内陆虚假深坑：< −160 m，或吐鲁番盆地外 < 0 m）', values: intArr(elevMin) },
    elevMax: { label: '最高海拔', unit: 'm', desc: '同上，像素最大值（1 km 像素会削低尖峰：全网格最高为 K2 格约 8,368 m，珠峰格约 8,317 m）', values: intArr(elevMax) },
    elevP02: { label: '海拔第 2 百分位', unit: 'm', desc: 'hex 内有效像素海拔的 2% 分位数（稳健最低值）', values: intArr(elevP02) },
    elevP98: { label: '海拔第 98 百分位', unit: 'm', desc: 'hex 内有效像素海拔的 98% 分位数（稳健最高值）', values: intArr(elevP98) },
    elevRange: { label: '海拔起伏区间（p98−p2）', unit: 'm', desc: '稳健相对高差，用于丘陵/山脉判定', values: intArr(elevRange) },
    pitFrac: { label: '剔除的虚假深坑像素比例', unit: '比例', desc: 'Terrain Tiles 内陆湖泊/河道处的异常负值像素占比（质量标记）', values: R3(Array.from(pitCnt, (v, i) => (eCnt[i] && H[i].land > 0 && oceanFrac[i] <= 0.02 ? v / eCnt[i] : null))) },
    elevStd: { label: '地形起伏（海拔标准差）', unit: 'm', desc: 'hex 内 1 km 像素海拔的标准差', values: intArr(elevStd) },
    slopeMean: { label: '平均坡度', unit: '°', desc: '1 km 像素中心差分坡度的平均（分辨率导致偏低，宜作相对比较）', values: R3(slopeMean) },
    steepFrac: { label: '陡坡（>15°）比例', unit: '比例', desc: '1 km 像素坡度 > 15° 的占比', values: R2(steepFrac) },
    seaDepth: { label: '平均水深', unit: 'm', desc: '海洋格中海拔 ≤ 0 像素的平均（Terrain Tiles 含 ETOPO1 海底地形），负值', values: intArr(seaDepth) },
    ...Object.fromEntries(LC_KEYS.filter((k) => k !== 'moss' && k !== 'mangrove').map((k) => [
      'lc' + k[0].toUpperCase() + k.slice(1),
      { label: { tree: '林地', shrub: '灌丛', grass: '草地', crop: '耕地', built: '建成区', bare: '裸地/稀疏植被', snow: '冰雪', water: '水体（内陆）', wetland: '湿地（草本湿地+红树林）', mangrove: '红树林', moss: '苔藓地衣' }[k] + '比例', unit: '比例', desc: 'ESA WorldCover 2021 在 hex 内有效像素中的占比（海面为无数据，不计入分母）', values: R2(nullOutsideNoData(k === 'wetland' ? lc.wetland.map((v, i) => (v == null ? null : v + (lc.mangrove[i] || 0))) : lc[k])) },
    ])),
    oceanFrac: { label: '海洋比例', unit: '比例', desc: 'hex 内 37 个子采样点落在 Natural Earth 10m 陆地以外的比例', values: R2(oceanFrac) },
    lakeFrac: { label: '湖泊比例', unit: '比例', desc: 'hex 内 37 个子采样点落在 Natural Earth 10m 湖泊面内的比例', values: R2(lakeFrac) },
    lakeName: { label: '湖泊名', unit: '', desc: 'Natural Earth 10m lakes 的 name_zh（少量繁转简）', values: lakeName },
    riverDis: { label: '最大河流多年平均流量', unit: 'm³/s', desc: 'HydroRIVERS DIS_AV_CMS（模型估算的天然流量，1971–2000），hex 内穿过河段的最大值', values: R3(rivDis.map((v) => v || 0)) },
    riverOrder: { label: '河流 Strahler 等级', unit: '', desc: 'HydroRIVERS ORD_STRA 在 hex 内最大值', values: Array.from(rivOrd) },
    riverName: { label: '主要河流名', unit: '', desc: 'Natural Earth 10m rivers 中 scalerank 最小（最重要）的穿过 hex 的河流名', values: rivName.map((v, i) => (rivDis[i] >= 30 && !isWaterHex[i] ? v : null)) },
    river: { label: '河流（文明）', unit: '0/1', desc: '流量 ≥ 30 m³/s 的河流穿过', values: river },
    majorRiver: { label: '大河', unit: '0/1', desc: '流量 ≥ 1000 m³/s 的河流穿过', values: majorRiver },
    tAnn: { label: '年均气温', unit: '°C', desc: 'WorldClim 2.1 BIO1（1970–2000），hex 中心双线性插值', values: R3(clim.tAnn) },
    tWarmQ: { label: '最暖季均温', unit: '°C', desc: 'WorldClim 2.1 BIO10', values: R3(clim.tWarmQ) },
    tColdQ: { label: '最冷季均温', unit: '°C', desc: 'WorldClim 2.1 BIO11', values: R3(clim.tColdQ) },
    precip: { label: '年降水量', unit: 'mm', desc: 'WorldClim 2.1 BIO12', values: R3(P) },
    outside: { label: '网格外围类型', unit: '', desc: "land===0 的格：'ocean'（≥ 50% 子采样点在 NE 陆地外）或 'foreign'（邻国陆地）；中国格为 null", values: outside },
    foreignCountry: { label: '邻国', unit: '', desc: "outside 格所在国家（Natural Earth admin0 NAME_ZH）", values: foreignCountry },
    coast: { label: '沿海', unit: '0/1', desc: '非海洋格中，含海 ≥ 5% 或邻接海洋/海岸水格', values: coastFlag },
    base: { label: '文明地形·底面', unit: '', desc: 'grassland|plains|desert|tundra|snow|coast|ocean|lake，规则见 sources/terrain.md', values: base },
    relief: { label: '文明地形·起伏', unit: '', desc: 'flat|hills|mountain（水格为 null）', values: relief },
    feature: { label: '文明地形·地貌', unit: '', desc: 'forest|jungle|marsh|floodplain|oasis|none', values: feature },
  },
  county: countyOut,
  city: finishAcc(cityAcc),
  province: finishAcc(provAcc),
  lines,
  civ: {
    rules: RULES,
    note: '底面/起伏/地貌按 sources/terrain.md 的规则从海拔、起伏、坡度、WorldCover、WorldClim 推出；产出建议见 sources/terrain.md',
    yields: {
      grassland: { food: 2 }, plains: { food: 1, production: 1 }, desert: {}, tundra: { food: 1 }, snow: {},
      coast: { food: 1, gold: 1 }, ocean: { food: 1 }, lake: { food: 1, gold: 1 },
      hills: { production: 1 }, mountain: { impassable: true },
      forest: { production: 1 }, jungle: { food: 1 }, marsh: { food: 1 }, floodplain: { food: 3 }, oasis: { food: 3, gold: 1 },
    },
  },
};
const file = writeLayer('terrain', layer);
log('wrote', file, (fs.statSync(file).size / 1e6).toFixed(2), 'MB');

// ---------- 12. 统计 ----------
const tally = (arr, mask) => { const m = {}; arr.forEach((v, i) => { if (mask(i)) m[v] = (m[v] || 0) + 1; }); return m; };
const isCN = (i) => H[i].land > 0;
console.log('base (China hexes)', tally(base, isCN));
console.log('relief (China hexes)', tally(relief, isCN));
console.log('feature (China hexes)', tally(feature, isCN));
console.log('outside', tally(outside, (i) => !H[i].land));
