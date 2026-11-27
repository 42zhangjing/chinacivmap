// 生成六边形网格 + 县级单位表。
// 输出 data/grid.json, data/counties.json, data/admin-outline.json（前端画省界/县界用的简化边界）
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, project, unproject, axialToXY, xyToAxial, HEX_SIZE_M, NEIGHBOR_DIRS, HEX_AREA_KM2 } from '../lib/grid.mjs';

const B = path.join(ROOT, 'raw/boundaries');
const read = (n) => { const f = path.join(B, n); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
const MIN_LAT = 17.5; // 南海诸岛（三沙）不入主网格，仅保留在县表里

// ---- 1. 县级单位 ----
const country = read('100000_full.json');
const units = []; // {adcode,name,level,city,cityName,prov,provName,geom}
const cityMeta = {}; // 地级（含直辖市整体）
for (const P of country.features) {
  const pp = P.properties;
  if (pp.level !== 'province') continue;
  const pj = read(`${pp.adcode}_full.json`);
  if (!pj) { // 台湾：无下级
    units.push({ adcode: pp.adcode, name: pp.name, level: 'province', city: pp.adcode, cityName: pp.name, prov: pp.adcode, provName: pp.name, geom: P.geometry, noStats: true });
    cityMeta[pp.adcode] = { adcode: pp.adcode, name: pp.name, prov: pp.adcode, provName: pp.name, kind: 'province' };
    continue;
  }
  const isMuni = pj.features.every((f) => f.properties.level === 'district');
  if (isMuni) cityMeta[pp.adcode] = { adcode: pp.adcode, name: pp.name, prov: pp.adcode, provName: pp.name, kind: 'municipality' };
  for (const C of pj.features) {
    const cp = C.properties;
    if (!C.geometry) continue;
    const cj = cp.childrenNum ? read(`${cp.adcode}_full.json`) : null;
    if (isMuni) {
      units.push({ adcode: cp.adcode, name: cp.name, level: cp.level, city: pp.adcode, cityName: pp.name, prov: pp.adcode, provName: pp.name, geom: C.geometry });
    } else if (cj) {
      cityMeta[cp.adcode] = { adcode: cp.adcode, name: cp.name, prov: pp.adcode, provName: pp.name, kind: 'prefecture' };
      for (const D of cj.features) {
        if (!D.geometry) continue;
        units.push({ adcode: D.properties.adcode, name: D.properties.name, level: D.properties.level, city: cp.adcode, cityName: cp.name, prov: pp.adcode, provName: pp.name, geom: D.geometry });
      }
    } else {
      // 不设区的地级市（东莞/中山/儋州/嘉峪关）或省直辖县级单位：自身既是县也是"城市"
      cityMeta[cp.adcode] = { adcode: cp.adcode, name: cp.name, prov: pp.adcode, provName: pp.name, kind: cp.level === 'city' && /市$/.test(cp.name) ? 'prefecture' : 'direct-county' };
      units.push({ adcode: cp.adcode, name: cp.name, level: cp.level, city: cp.adcode, cityName: cp.name, prov: pp.adcode, provName: pp.name, geom: C.geometry });
    }
  }
}
console.log('units', units.length, 'cities', Object.keys(cityMeta).length);

// ---- 2. 投影多边形 + bbox ----
function polysOf(geom) {
  if (geom.type === 'Polygon') return [geom.coordinates];
  if (geom.type === 'MultiPolygon') return geom.coordinates;
  return [];
}
let gx0 = Infinity, gy0 = Infinity, gx1 = -Infinity, gy1 = -Infinity;
for (const u of units) {
  u.rings = []; // 每个 polygon 的若干环（第一个外环，后面洞），投影后
  u.bbox = [Infinity, Infinity, -Infinity, -Infinity];
  let latSum = 0, lonSum = 0, n = 0;
  for (const poly of polysOf(u.geom)) {
    const pr = poly.map((ring) => {
      const out = new Float64Array(ring.length * 2);
      ring.forEach(([lon, lat], k) => {
        const [x, y] = project(lon, lat);
        out[2 * k] = x; out[2 * k + 1] = y;
        if (lat >= MIN_LAT) {
          if (x < u.bbox[0]) u.bbox[0] = x; if (y < u.bbox[1]) u.bbox[1] = y;
          if (x > u.bbox[2]) u.bbox[2] = x; if (y > u.bbox[3]) u.bbox[3] = y;
        }
        lonSum += lon; latSum += lat; n++;
      });
      return out;
    });
    u.rings.push(pr);
  }
  u.vcentroid = [lonSum / n, latSum / n];
  if (u.bbox[0] < gx0) gx0 = u.bbox[0]; if (u.bbox[1] < gy0) gy0 = u.bbox[1];
  if (u.bbox[2] > gx1) gx1 = u.bbox[2]; if (u.bbox[3] > gy1) gy1 = u.bbox[3];
}
function ringContains(r, x, y) {
  let inside = false;
  for (let i = 0, j = r.length / 2 - 1; i < r.length / 2; j = i++) {
    const xi = r[2 * i], yi = r[2 * i + 1], xj = r[2 * j], yj = r[2 * j + 1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function unitContains(u, x, y) {
  if (x < u.bbox[0] || x > u.bbox[2] || y < u.bbox[1] || y > u.bbox[3]) return false;
  for (const poly of u.rings) {
    if (!ringContains(poly[0], x, y)) continue;
    let hole = false;
    for (let k = 1; k < poly.length; k++) if (ringContains(poly[k], x, y)) { hole = true; break; }
    if (!hole) return true;
  }
  return false;
}
// 空间索引：粗格子 100 km
const CELL = 100000;
const cellIdx = new Map();
units.forEach((u, ui) => {
  if (!isFinite(u.bbox[0])) return;
  for (let cx = Math.floor(u.bbox[0] / CELL); cx <= Math.floor(u.bbox[2] / CELL); cx++)
    for (let cy = Math.floor(u.bbox[1] / CELL); cy <= Math.floor(u.bbox[3] / CELL); cy++) {
      const k = cx + ',' + cy; if (!cellIdx.has(k)) cellIdx.set(k, []); cellIdx.get(k).push(ui);
    }
});
let lastHit = -1;
function unitAt(x, y) {
  if (lastHit >= 0 && unitContains(units[lastHit], x, y)) return lastHit;
  const cand = cellIdx.get(Math.floor(x / CELL) + ',' + Math.floor(y / CELL));
  if (!cand) return -1;
  for (const ui of cand) if (unitContains(units[ui], x, y)) { lastHit = ui; return ui; }
  return -1;
}

// ---- 3. 扫描 hex，每个 hex 用 37 个子采样点（3 圈）估计陆地比例与县份额 ----
// 在 hex 内做规则的 37 点小 hex 网格
const SUB = [];
{
  const n = 3, small = HEX_SIZE_M / (n + 1); // 小格外接半径
  for (let dq = -n; dq <= n; dq++) for (let dr = -n; dr <= n; dr++) {
    if (Math.abs(dq + dr) > n) continue;
    SUB.push([small * Math.sqrt(3) * (dq + dr / 2), small * 1.5 * dr]);
  }
}
const [q0, r0] = xyToAxial(gx0, gy0), [q1, r1] = xyToAxial(gx1, gy1);
const rMin = Math.min(r0, r1) - 3, rMax = Math.max(r0, r1) + 3;
const cells = new Map(); // "q,r" -> {q,r,land, shares:Map}
for (let r = rMin; r <= rMax; r++) {
  const y = HEX_SIZE_M * 1.5 * r;
  const qa = Math.floor((gx0 / (HEX_SIZE_M * Math.sqrt(3))) - r / 2) - 3;
  const qb = Math.ceil((gx1 / (HEX_SIZE_M * Math.sqrt(3))) - r / 2) + 3;
  for (let q = qa; q <= qb; q++) {
    const [cx, cy] = axialToXY(q, r);
    const [, clat] = unproject(cx, cy);
    if (clat < MIN_LAT - 0.3) continue;
    const shares = new Map(); let land = 0;
    for (const [dx, dy] of SUB) {
      const ui = unitAt(cx + dx, cy + dy);
      if (ui >= 0) { land++; shares.set(ui, (shares.get(ui) || 0) + 1); }
    }
    if (land > 0) cells.set(q + ',' + r, { q, r, land: land / SUB.length, shares });
  }
}
console.log('land hexes', cells.size);

// 小单位（市辖区等）没有采到点：按顶点质心落到 hex 上
const unitHexes = units.map(() => []);
for (const [, c] of cells) for (const [ui, n] of c.shares) unitHexes[ui].push({ key: c.q + ',' + c.r, n });
let tiny = 0;
units.forEach((u, ui) => {
  if (unitHexes[ui].length) return;
  const [lon, lat] = u.vcentroid;
  if (lat < MIN_LAT) return; // 三沙
  const [x, y] = project(lon, lat);
  const [q, r] = xyToAxial(x, y);
  const k = q + ',' + r;
  if (!cells.has(k)) cells.set(k, { q, r, land: 0.05, shares: new Map() });
  cells.get(k).shares.set(ui, 0.5);
  unitHexes[ui].push({ key: k, n: 0.5 });
  tiny++;
});
console.log('tiny units placed by centroid', tiny);

// 海洋边缘：陆地 hex 外 2 圈
const landKeys = new Set(cells.keys());
const sea = new Set();
for (const k of landKeys) {
  const [q, r] = k.split(',').map(Number);
  for (let dq = -2; dq <= 2; dq++) for (let dr = -2; dr <= 2; dr++) {
    if (Math.abs(dq + dr) > 2) continue;
    const kk = (q + dq) + ',' + (r + dr);
    if (!landKeys.has(kk)) sea.add(kk);
  }
}

// ---- 4. 输出 ----
const keys = [...landKeys, ...sea].sort((a, b) => {
  const [qa, ra] = a.split(',').map(Number), [qb, rb] = b.split(',').map(Number);
  return ra - rb || qa - qb;
});
const keyToIdx = new Map(keys.map((k, i) => [k, i]));
const hexes = keys.map((k) => {
  const [q, r] = k.split(',').map(Number);
  const [x, y] = axialToXY(q, r);
  const [lon, lat] = unproject(x, y);
  const c = cells.get(k);
  const h = { q, r, lon: +lon.toFixed(4), lat: +lat.toFixed(4), land: c ? +c.land.toFixed(3) : 0 };
  if (c && c.shares.size) {
    let best = -1, bn = -1;
    for (const [ui, n] of c.shares) if (n > bn) { bn = n; best = ui; }
    h.county = units[best].adcode;
    h.city = units[best].city;
    h.prov = units[best].prov;
  }
  return h;
});
// 海岸：陆地 hex 邻接海洋 hex 或 land<0.9
for (const h of hexes) {
  if (!h.land) continue;
  h.coast = h.land < 0.9 || NEIGHBOR_DIRS.some(([dq, dr]) => { const j = keyToIdx.get((h.q + dq) + ',' + (h.r + dr)); return j === undefined || hexes[j].land === 0; }) ? 1 : 0;
}
// 注意：陆地比例<1 的内陆 hex（国境线）也会被标 coast，前端用 neighbor 是否为 sea 再判断真正海岸
const grid = {
  version: 1,
  projection: { type: 'conicEqualArea', parallels: [25, 47], rotate: [-105, 0], radius: 6371008.8 },
  hexSpacingM: 25000, hexSizeM: HEX_SIZE_M, hexAreaKm2: HEX_AREA_KM2, orientation: 'pointy',
  count: hexes.length, landCount: landKeys.size,
  hexes,
};
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data/grid.json'), JSON.stringify(grid));

const byAdcode = {};
units.forEach((u, ui) => {
  const hs = unitHexes[ui];
  const tot = hs.reduce((s, x) => s + x.n, 0);
  // 估计面积 km²（采样点数 × 每点面积）
  const areaKm2 = hs.reduce((s, x) => s + x.n, 0) * HEX_AREA_KM2 / SUB.length;
  byAdcode[u.adcode] = {
    adcode: u.adcode, name: u.name, level: u.level, city: u.city, cityName: u.cityName, prov: u.prov, provName: u.provName,
    lon: +u.vcentroid[0].toFixed(4), lat: +u.vcentroid[1].toFixed(4),
    areaKm2: +areaKm2.toFixed(0),
    noStats: u.noStats || undefined,
    offGrid: hs.length ? undefined : true,
    hexes: hs.map((x) => ({ hex: keyToIdx.get(x.key), w: +(x.n / tot).toFixed(4) })),
  };
});
fs.writeFileSync(path.join(ROOT, 'data/counties.json'), JSON.stringify({ count: units.length, cities: cityMeta, byAdcode }));
console.log('hexes total', hexes.length, 'sea', sea.size);
