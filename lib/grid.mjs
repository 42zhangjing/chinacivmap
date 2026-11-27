// 共享网格工具。所有数据管线都通过这里把数据落到六边形上。
// 网格: Albers 等积圆锥投影 (标准纬线 25°N/47°N, 中央经线 105°E)，
// 尖顶六边形，相邻中心距 25 km（对边距 25 km）。hex id 为 grid.json 中 hexes 数组下标。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { geoConicEqualArea } from 'd3-geo';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HEX_SPACING_M = 25000;               // 中心距
export const HEX_SIZE_M = HEX_SPACING_M / Math.sqrt(3); // 外接圆半径 ≈14434 m
export const HEX_AREA_KM2 = (3 * Math.sqrt(3) / 2) * (HEX_SIZE_M / 1000) ** 2; // ≈541 km²

export const projection = geoConicEqualArea()
  .parallels([25, 47]).rotate([-105, 0]).center([0, 0]).scale(6371008.8).translate([0, 0]);
// d3 的 y 轴向下；这里统一用 [x, y]（米，y 向下），只在本模块内部转换。

export function project(lon, lat) { return projection([lon, lat]); }
export function unproject(x, y) { return projection.invert([x, y]); }

// 轴坐标 (q, r) ↔ 平面坐标（尖顶）
export function axialToXY(q, r) {
  return [HEX_SIZE_M * Math.sqrt(3) * (q + r / 2), HEX_SIZE_M * 1.5 * r];
}
export function xyToAxial(x, y) {
  const qf = (Math.sqrt(3) / 3 * x - y / 3) / HEX_SIZE_M;
  const rf = (2 / 3 * y) / HEX_SIZE_M;
  // cube round
  let xc = qf, zc = rf, yc = -xc - zc;
  let rx = Math.round(xc), ry = Math.round(yc), rz = Math.round(zc);
  const dx = Math.abs(rx - xc), dy = Math.abs(ry - yc), dz = Math.abs(rz - zc);
  if (dx > dy && dx > dz) rx = -ry - rz; else if (dy > dz) ry = -rx - rz; else rz = -rx - ry;
  return [rx, rz];
}
export const NEIGHBOR_DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];

let _grid = null, _index = null;
export function loadGrid() {
  if (_grid) return _grid;
  _grid = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/grid.json'), 'utf8'));
  _index = new Map();
  _grid.hexes.forEach((h, i) => _index.set(h.q + ',' + h.r, i));
  return _grid;
}
export function loadCounties() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/counties.json'), 'utf8'));
}

// 经纬度 → hex 下标（不在网格内返回 -1）
export function hexOfLonLat(lon, lat) {
  loadGrid();
  const [x, y] = project(lon, lat);
  const [q, r] = xyToAxial(x, y);
  const i = _index.get(q + ',' + r);
  return i === undefined ? -1 : i;
}
// 经纬度 → 最近的陆地 hex（海上点如港口、海上风电，向内找 3 圈）
export function landHexOfLonLat(lon, lat, maxRing = 3) {
  const g = loadGrid();
  const [x, y] = project(lon, lat);
  const [q0, r0] = xyToAxial(x, y);
  let best = -1, bestD = Infinity;
  for (let dq = -maxRing; dq <= maxRing; dq++) for (let dr = -maxRing; dr <= maxRing; dr++) {
    if (Math.abs(dq + dr) > maxRing) continue;
    const i = _index.get((q0 + dq) + ',' + (r0 + dr));
    if (i === undefined || !g.hexes[i].land) continue;
    const [hx, hy] = axialToXY(q0 + dq, r0 + dr);
    const d = (hx - x) ** 2 + (hy - y) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}
export function neighbors(i) {
  const g = loadGrid();
  const h = g.hexes[i];
  const out = [];
  for (const [dq, dr] of NEIGHBOR_DIRS) {
    const j = _index.get((h.q + dq) + ',' + (h.r + dr));
    if (j !== undefined) out.push(j);
  }
  return out;
}

// 县级单位 → 它覆盖的 hex 列表 [{hex, w}]，w 为面积份额（和为 1）。
export function countyHexWeights(adcode) {
  const c = loadCounties();
  const u = c.byAdcode[adcode];
  if (!u) return [];
  return u.hexes;
}

// 把县级数值按面积（或给定权重 layer）摊到 hex 上。values: {adcode: number}
// weightsByHex: 可选 Float64Array（如人口）用于按人口而不是面积摊分。
export function allocateCountyValues(values, weightsByHex = null) {
  const g = loadGrid();
  const out = new Float64Array(g.hexes.length);
  for (const [ad, v] of Object.entries(values)) {
    if (v == null || Number.isNaN(v)) continue;
    const hw = countyHexWeights(ad);
    if (!hw.length) continue;
    let tot = 0;
    const ws = hw.map(({ hex, w }) => { const x = weightsByHex ? weightsByHex[hex] * w : w; tot += x; return x; });
    if (tot <= 0) { hw.forEach(({ hex, w }) => { out[hex] += v * w; }); continue; }
    hw.forEach(({ hex }, k) => { out[hex] += v * ws[k] / tot; });
  }
  return out;
}

// 写出一个图层文件 data/layers/<name>.json
// 约定格式见 SCHEMA.md
export function writeLayer(name, obj) {
  const file = path.join(ROOT, 'data/layers', name + '.json');
  fs.writeFileSync(file, JSON.stringify(obj));
  return file;
}
// 数值数组压缩：保留 sig 位有效数字
export function roundArr(arr, digits = 3) {
  return Array.from(arr, (v) => (v == null || Number.isNaN(v) ? null : +Number(v).toPrecision(digits)));
}
