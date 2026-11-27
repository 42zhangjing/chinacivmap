// economy 领域：把 Chen et al. (2022) 全球 1 km 修正实际 GDP 栅格（2019 年，百万 2017 美元/像元，World Mollweide）
// 聚合到 hex 与县级单位，作为「地级 GDP → 县 / hex」的空间分配权重。
// 输入: raw/economy/chen2022/2019GDP.tif（由本脚本 --download 从 figshare 用 HTTP Range 只取 2019 年分卷）
// 输出: raw/economy/chen2022/agg2019.json  {hex:[...], county:{adcode:value}, unit:'百万2017美元'}
// 用法: node pipeline/economy-chen.mjs [--download]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fromFile } from 'geotiff';
import { ROOT, loadGrid, loadCounties, hexOfLonLat } from '../lib/grid.mjs';

const DIR = path.join(ROOT, 'raw/economy/chen2022');
fs.mkdirSync(DIR, { recursive: true });
const TIF = path.join(DIR, '2019GDP.tif');
const OUT = path.join(DIR, 'agg2019.json');
const FIGSHARE = 'https://ndownloader.figshare.com/files/31456837'; // "Real GDP.zip" 3.1 GB, figshare article 17004523

async function download() {
  // 外层 zip 是 stored（不压缩）的分年 zip；"updated real GDP/2019.zip" 的本地头偏移与大小来自中央目录（见 sources/economy.md）
  const OFF = 3033585285, LEN = 89779488;
  const part = path.join(DIR, 'part2019.bin');
  execFileSync('curl', ['-s', '-L', '-m', '1800', '-r', `${OFF}-${OFF + LEN + 400}`, '-o', part, FIGSHARE], { stdio: 'inherit' });
  const fd = fs.openSync(part, 'r'); const h = Buffer.alloc(64); fs.readSync(fd, h, 0, 64, 0);
  if (h.readUInt32LE(0) !== 0x04034b50) throw new Error('bad local header');
  const start = 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
  const out = fs.openSync(path.join(DIR, '2019.zip'), 'w'); const buf = Buffer.alloc(1 << 24);
  let pos = start, left = LEN;
  while (left > 0) { const n = fs.readSync(fd, buf, 0, Math.min(buf.length, left), pos); fs.writeSync(out, buf, 0, n); pos += n; left -= n; }
  fs.closeSync(out); fs.closeSync(fd);
  execFileSync('unzip', ['-o', path.join(DIR, '2019.zip'), '2019GDP.tfw', '2019GDP.tif', '-d', DIR], { stdio: 'inherit' });
}

// ESRI World Mollweide（球面，R = 6378137）反算
const R = 6378137;
function invMollweide(x, y) {
  const s = y / (R * Math.SQRT2);
  if (Math.abs(s) > 1) return null;
  const th = Math.asin(s);
  const lat = Math.asin((2 * th + Math.sin(2 * th)) / Math.PI);
  const lon = (Math.PI * x) / (2 * Math.SQRT2 * R * Math.cos(th));
  if (Math.abs(lon) > Math.PI) return null;
  return [lon * 180 / Math.PI, lat * 180 / Math.PI];
}
function fwdMollweide(lon, lat) {
  const phi = lat * Math.PI / 180; let th = phi;
  for (let k = 0; k < 50; k++) { const d = -(2 * th + Math.sin(2 * th) - Math.PI * Math.sin(phi)) / (2 + 2 * Math.cos(2 * th)); th += d; if (Math.abs(d) < 1e-12) break; }
  return [R * 2 * Math.SQRT2 / Math.PI * (lon * Math.PI / 180) * Math.cos(th), R * Math.SQRT2 * Math.sin(th)];
}

// ---- 县级多边形（DataV），用于混合 hex 内像元归属 ----
function loadCountyPolys(C) {
  const B = path.join(ROOT, 'raw/boundaries');
  const polys = {};
  for (const f of fs.readdirSync(B).filter((f) => f.endsWith('_full.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(B, f), 'utf8'));
    for (const ft of j.features || []) {
      const ad = ft.properties && ft.properties.adcode;
      if (!ad || !C.byAdcode[ad] || polys[ad] || !ft.geometry) continue;
      const g = ft.geometry;
      const ps = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      polys[ad] = ps.map((p) => {
        let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
        for (const [x, y] of p[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        return { rings: p, bb: [x0, y0, x1, y1] };
      });
    }
  }
  return polys;
}
function inRing(x, y, ring) {
  let ins = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
function inPolys(x, y, ps) {
  for (const p of ps) {
    if (x < p.bb[0] || x > p.bb[2] || y < p.bb[1] || y > p.bb[3]) continue;
    if (!inRing(x, y, p.rings[0])) continue;
    let hole = false; for (let k = 1; k < p.rings.length; k++) if (inRing(x, y, p.rings[k])) { hole = true; break; }
    if (!hole) return true;
  }
  return false;
}

async function aggregate() {
  const G = loadGrid(); const C = loadCounties();
  const polys = loadCountyPolys(C);
  // hex → 覆盖它的县列表
  const hexCounties = new Map();
  for (const [ad, u] of Object.entries(C.byAdcode)) for (const { hex } of u.hexes) {
    if (!hexCounties.has(hex)) hexCounties.set(hex, []); hexCounties.get(hex).push(ad);
  }
  const tfw = fs.readFileSync(TIF.replace(/\.tif$/, '.tfw'), 'utf8').trim().split(/\s+/).map(Number);
  const [px, , , py, cx, cy] = tfw; // 左上像元中心
  const tiff = await fromFile(TIF); const im = await tiff.getImage();
  const W = im.getWidth(), H = im.getHeight();
  // 中国范围窗口
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (let lon = 73; lon <= 136; lon += 0.5) for (let lat = 17; lat <= 54; lat += 0.5) {
    const [x, y] = fwdMollweide(lon, lat); xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
  }
  const c0 = Math.max(0, Math.floor((xmin - cx) / px)), c1 = Math.min(W, Math.ceil((xmax - cx) / px) + 1);
  const r0 = Math.max(0, Math.floor((cy - ymax) / -py)), r1 = Math.min(H, Math.ceil((cy - ymin) / -py) + 1);
  console.log('window cols', c0, c1, 'rows', r0, r1);
  const TH = [0, 0.3, 1, 3, 10]; // 噪声底：每像元减去 t（百万美元）后取正
  const hexSum = TH.map(() => new Float64Array(G.hexes.length));
  const county = TH.map(() => ({}));
  const hist = {}; // log10 分箱的像元数（只统计中国境内）
  let tot = 0, totIn = 0, pip = 0;
  const STEP = 256;
  for (let ra = r0; ra < r1; ra += STEP) {
    const rb = Math.min(r1, ra + STEP);
    const [data] = await im.readRasters({ window: [c0, ra, c1, rb] });
    const w = c1 - c0;
    for (let r = ra; r < rb; r++) {
      const y = cy + r * py;
      for (let c = c0; c < c1; c++) {
        const v = data[(r - ra) * w + (c - c0)];
        if (!(v > 0) || v > 1e6) continue;
        const ll = invMollweide(cx + c * px, y); if (!ll) continue;
        const [lon, lat] = ll;
        if (lon < 73 || lon > 136 || lat < 17 || lat > 54) continue;
        tot += v;
        const h = hexOfLonLat(lon, lat); if (h < 0) continue;
        const cs = hexCounties.get(h); if (!cs) continue; // 网格外圈（邻国 / 海）不计
        let ad = null;
        if (cs.length === 1) { ad = cs[0]; if (polys[ad] && !inPolys(lon, lat, polys[ad])) ad = null; }
        else { pip++; for (const a of cs) if (polys[a] && inPolys(lon, lat, polys[a])) { ad = a; break; } }
        if (!ad) continue; // 落在边界外（邻国、海）
        TH.forEach((t, k) => { const x = v - t; if (x > 0) { hexSum[k][h] += x; county[k][ad] = (county[k][ad] || 0) + x; } }); totIn += v;
        const b = Math.floor(Math.log10(v) * 4) / 4; hist[b] = (hist[b] || 0) + 1;
      }
    }
    process.stdout.write(`\r rows ${rb}/${r1}`);
  }
  console.log('\n window total', tot.toFixed(0), 'in China units', totIn.toFixed(0), 'mixed-hex PIP pixels', pip);
  fs.writeFileSync(OUT, JSON.stringify({ source: 'Chen et al. 2022, Sci Data 9:202, figshare 10.6084/m9.figshare.17004523', year: 2019, unit: '百万2017年美元（修正实际GDP）', total: totIn, thresholds: TH, hist,
    byThreshold: TH.map((t, k) => ({ t, hex: Array.from(hexSum[k], (v) => +v.toPrecision(5)), county: Object.fromEntries(Object.entries(county[k]).map(([a, v]) => [a, +v.toPrecision(6)])) })) }));
  console.log('wrote', OUT);
}

if (process.argv.includes('--download') || !fs.existsSync(TIF)) await download();
await aggregate();
