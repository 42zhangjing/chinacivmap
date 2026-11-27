// 南海诸岛：断续线（DataV 100000_JD，共 10 段，含台湾岛以东一段）+ 三沙市岛礁 + 南海诸岛附图底图。
// 样式参照自然资源部标准地图服务（横版中国地图：主图画到南海北部，右下角加「南海诸岛」附图）。
// 输出 data/layers/southsea.json：坐标与网格同一 Albers 投影，单位 unit 米（取整）。不含任何统计数值。
//   dashes:  断续线各段（多边形环）            ——主图与附图都画
//   islands: 三沙市西沙区 / 南沙区岛礁多边形   ——主图与附图都画
//   china:   附图范围内的中国陆地（省级多边形，简化）
//   land:    附图范围内的其它陆地（Natural Earth 10m land，简化）
//   labels:  群岛名称与位置
//   inset:   附图取景范围（世界坐标）
import fs from 'node:fs';
import path from 'node:path';
import * as shapefile from 'shapefile';
import { ROOT, project } from '../lib/grid.mjs';

const U = 100; // 输出单位：100 m
const B = path.join(ROOT, 'raw/boundaries');
const read = (n) => JSON.parse(fs.readFileSync(path.join(B, n), 'utf8'));
const polysOf = (g) => (!g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);

// 附图取景：东经 105.5–123.5°，北纬 1.9–24.8°（四角投影后的外接矩形）
const LON0 = 105.5, LON1 = 123.5, LAT0 = 1.9, LAT1 = 24.8;
let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
for (let k = 0; k <= 20; k++) for (const [lon, lat] of [[LON0 + (LON1 - LON0) * k / 20, LAT0], [LON0 + (LON1 - LON0) * k / 20, LAT1], [LON0, LAT0 + (LAT1 - LAT0) * k / 20], [LON1, LAT0 + (LAT1 - LAT0) * k / 20]]) {
  const [x, y] = project(lon, lat); bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y);
}
const BOX = [bx0, by0, bx1, by1];

function clip(pts) { // Sutherland–Hodgman，对 BOX 矩形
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
const area = (c) => { let A = 0; for (let k = 0; k < c.length; k++) { const p = c[k], q = c[(k + 1) % c.length]; A += p[0] * q[1] - q[0] * p[1]; } return Math.abs(A / 2); };
const enc = (c) => c.flatMap(([x, y]) => [Math.round(x / U), Math.round(y / U)]);
// 多边形 → 投影、裁剪、简化后的环
function ringsOf(geoms, { tol, minArea, doClip = true }) {
  const out = [];
  for (const g of geoms) for (const poly of polysOf(g)) {
    const outer = poly[0];
    if (doClip && !outer.some(([lon, lat]) => lon > LON0 - 3 && lon < LON1 + 3 && lat > LAT0 - 3 && lat < LAT1 + 3)) continue;
    let c = outer.map(([lon, lat]) => project(lon, lat));
    if (doClip) c = clip(c);
    if (c.length < 3) continue;
    if (tol) { const h = c.length >> 1; const s = [...dp(c.slice(0, h + 1), tol).slice(0, -1), ...dp([...c.slice(h), c[0]], tol).slice(0, -1)]; if (s.length >= 3) c = s; }
    if (area(c) < minArea) continue;
    out.push(enc(c));
  }
  return out;
}

// 1) 断续线：DataV 全国边界里的 100000_JD（每段是一个细长多边形），不裁剪、不简化
const country = read('100000_full.json');
const jd = country.features.find((f) => f.properties.adcode === '100000_JD');
if (!jd) throw new Error('100000_full.json 里没有 100000_JD（断续线）');
const dashes = ringsOf([jd.geometry], { tol: 0, minArea: 0, doClip: false });

// 2) 三沙市岛礁：西沙区 + 南沙区（DataV 460300_full），不简化（岛礁本身只有几百米）
const sansha = read('460300_full.json');
const islands = ringsOf(sansha.features.map((f) => f.geometry), { tol: 0, minArea: 0, doClip: false });

// 3) 附图里的中国陆地：省级多边形（简化 1.5 km，去掉 < 3 km² 的碎片——岛礁单独画）
const china = ringsOf(country.features.filter((f) => f.properties.level === 'province').map((f) => f.geometry), { tol: 1500, minArea: 3e6 });

// 4) 附图里的其它陆地：Natural Earth 10m land（含中国，前端先画它再盖中国）
async function readShp(name) {
  const base = path.join(ROOT, 'raw/terrain/ne', name, name);
  const src = await shapefile.open(base + '.shp', base + '.dbf', { encoding: 'utf-8' });
  const out = []; for (;;) { const r = await src.read(); if (r.done) break; out.push(r.value.geometry); } return out;
}
const land = ringsOf(await readShp('ne_10m_land'), { tol: 1500, minArea: 20e6 });

// 5) 群岛名称（位置为各群岛大致中心，取自维基百科条目坐标）
const LABELS = [
  ['东沙群岛', 116.72, 20.70], ['西沙群岛', 112.00, 16.50], ['中沙群岛', 114.40, 15.90],
  ['黄岩岛', 117.76, 15.15], ['南沙群岛', 114.00, 10.00], ['曾母暗沙', 112.27, 3.97],
];
// 钓鱼岛及其附属岛屿（台湾省宜兰县）：岛太小（钓鱼岛约 4 km²），落不成陆地格，赤尾屿还在网格以外，
// 因此和南海岛礁一样按真实位置单独画出并标注。多边形取自 DataV 台湾省边界（710000）里东经 123° 以东、北纬 25.3° 以北的岛屿。
const tw = country.features.find((f) => String(f.properties.adcode) === '710000');
const diaoyuPolys = polysOf(tw.geometry).filter((p) => { const r = p[0]; const lon = r.reduce((s, q) => s + q[0], 0) / r.length, lat = r.reduce((s, q) => s + q[1], 0) / r.length; return lon > 123 && lat > 25.3; });
if (diaoyuPolys.length < 3) throw new Error('DataV 台湾省边界里没找到钓鱼岛、黄尾屿、赤尾屿');
islands.push(...ringsOf([{ type: 'MultiPolygon', coordinates: diaoyuPolys }], { tol: 0, minArea: 0, doClip: false }));
LABELS.push(['钓鱼岛', 123.476, 25.746], ['黄尾屿', 123.683, 25.923], ['赤尾屿', 124.557, 25.898]);
const labels = LABELS.map(([name, lon, lat]) => { const [x, y] = project(lon, lat); return { name, lon, lat, x: Math.round(x / U), y: Math.round(y / U) }; });

const L = {
  id: 'southsea', title: '南海诸岛、断续线与钓鱼岛（底图）', year: 'DataV.GeoAtlas / Natural Earth v5',
  sources: [
    { name: 'DataV.GeoAtlas 全国边界 100000_full（含断续线 100000_JD）与三沙市边界 460300_full', publisher: '阿里云 DataV', url: 'https://datav.aliyun.com/portal/school/atlas/area_selector', license: '公开下载', note: '断续线 10 段（含台湾岛以东一段）；岛礁为三沙市西沙区、南沙区多边形；钓鱼岛、黄尾屿、赤尾屿取自台湾省边界 710000' },
    { name: '标准地图服务（版式参照：横版中国地图右下角「南海诸岛」附图）', publisher: '自然资源部', url: 'http://bzdt.ch.mnr.gov.cn/', license: '版式参照', note: '本页地图非标准地图原图，仅参照其版式绘制' },
    { name: 'Natural Earth 10m land (v5)', publisher: 'Natural Earth', url: 'https://www.naturalearthdata.com/downloads/10m-physical-vectors/', license: 'Public domain', note: '附图中的周边陆地' },
  ],
  hex: {}, unit: U, inset: BOX.map((v) => Math.round(v / U)), dashes, islands, china, land, labels,
};
fs.writeFileSync(path.join(ROOT, 'data/layers/southsea.json'), JSON.stringify(L));
console.log('southsea dashes', dashes.length, 'islands', islands.length, 'china', china.length, 'land', land.length, 'bytes', JSON.stringify(L).length);
