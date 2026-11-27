// 网格以外的邻国陆地轮廓（只用于底图「战争迷雾」：把蒙古、中亚、印度等画成灰色陆地，而不是海）。
// 来源：Natural Earth 10m land + lakes（raw/terrain/ne，terrain.mjs 已下载的缓存；本脚本不联网）。
// 输出 data/layers/worldland.json：{ rings: [[x0,y0,x1,y1,...] 单位 100 m，投影同网格], lakes: [...] }
// 裁剪到网格外接矩形外扩 450 km，Douglas–Peucker 简化（容差 1.2 km）。不含任何统计数值。
import fs from 'node:fs';
import path from 'node:path';
import * as shapefile from 'shapefile';
import { ROOT, loadGrid, project, axialToXY, HEX_SIZE_M } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/terrain/ne');
async function readShp(name) {
  const base = path.join(RAW, name, name);
  const src = await shapefile.open(base + '.shp', base + '.dbf', { encoding: 'utf-8' });
  const out = []; for (;;) { const r = await src.read(); if (r.done) break; out.push(r.value); } return out;
}
const polysOf = (g) => (!g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);

const g = loadGrid();
let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
for (const h of g.hexes) { const [x, y] = axialToXY(h.q, h.r); a0 = Math.min(a0, x); a1 = Math.max(a1, x); b0 = Math.min(b0, y); b1 = Math.max(b1, y); }
const M = 450000, P = HEX_SIZE_M * 2;
const BOX = [a0 - P - M, b0 - P - M, a1 + P + M, b1 + P + M];

function clip(pts) { // Sutherland–Hodgman，对矩形
  const edges = [[0, BOX[0], 1], [0, BOX[2], -1], [1, BOX[1], 1], [1, BOX[3], -1]];
  let out = pts;
  for (const [ax, v, s] of edges) {
    const inp = out; out = []; if (!inp.length) break;
    const inside = (p) => (p[ax] - v) * s >= 0;
    for (let k = 0; k < inp.length; k++) {
      const p = inp[k], q = inp[(k + 1) % inp.length], ip = inside(p), iq = inside(q);
      if (ip) out.push(p);
      if (ip !== iq) { const t = (v - p[ax]) / (q[ax] - p[ax]); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
  }
  return out;
}
function dp(pts, tol) {
  if (pts.length < 4) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [i, j] = st.pop(); const [x0, y0] = pts[i], [x1, y1] = pts[j]; const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1;
    let best = -1, bd = tol;
    for (let k = i + 1; k < j; k++) { const d = Math.abs(dy * (pts[k][0] - x0) - dx * (pts[k][1] - y0)) / L; if (d > bd) { bd = d; best = k; } }
    if (best > 0) { keep[best] = 1; st.push([i, best], [best, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}
function rings(features, minArea) {
  const out = [];
  for (const f of features) for (const poly of polysOf(f.geometry)) {
    const outer = poly[0];
    // 粗筛：经纬度范围
    if (!outer.some(([lon, lat]) => lon > 35 && lon < 170 && lat > -15 && lat < 75)) continue;
    for (const ring of poly) {
      const pr = ring.filter(([lon]) => lon > 20 && lon < 190).map(([lon, lat]) => project(lon, lat));
      if (pr.length < 3) continue;
      let c = clip(pr); if (c.length < 3) continue;
      { const h = c.length >> 1; c = [...dp(c.slice(0, h + 1), 1200).slice(0, -1), ...dp([...c.slice(h), c[0]], 1200).slice(0, -1)]; } if (c.length < 3) continue;
      let A = 0; for (let k = 0; k < c.length; k++) { const p = c[k], q = c[(k + 1) % c.length]; A += p[0] * q[1] - q[0] * p[1]; }
      if (Math.abs(A / 2) < minArea) continue;
      out.push(c.flatMap(([x, y]) => [Math.round(x / 100), Math.round(y / 100)]));
    }
  }
  return out;
}
const land = rings(await readShp('ne_10m_land'), 60e6);
const lakes = rings((await readShp('ne_10m_lakes')).filter((f) => (f.properties.scalerank ?? 9) <= 4), 150e6);
const pts = land.reduce((s, r) => s + r.length / 2, 0);
const L = {
  id: 'worldland', title: '邻国陆地轮廓（底图）', year: 'Natural Earth v5',
  sources: [{ name: 'Natural Earth 10m land / lakes (v5)', publisher: 'Natural Earth', url: 'https://www.naturalearthdata.com/downloads/10m-physical-vectors/', license: 'Public domain', note: '只用于在网格以外把邻国画成雾中的陆地；不参与任何统计' }],
  hex: {}, unit: 100, box: BOX.map((v) => Math.round(v / 100)), rings: land, lakes,
};
fs.writeFileSync(path.join(ROOT, 'data/layers/worldland.json'), JSON.stringify(L));
console.log('worldland rings', land.length, 'points', pts, 'lakes', lakes.length);
