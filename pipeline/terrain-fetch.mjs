// 地形领域下载器（可单独运行，也被 terrain.mjs 调用；已缓存的文件会跳过）
//  1. AWS Terrain Tiles（terrarium PNG，z7，约 1 km/像素）
//  2. ESA WorldCover 2021 v200 每个 3°×3° COG 的第 5 级内部概览（1125×1125，约 300 m/像素），
//     通过 HTTP Range 只读概览，缓存为 gzip 的 Uint8 栅格
//  Natural Earth / HydroRIVERS / WorldClim 是一次性 zip 下载，见 ensureZips()
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { PNG } from 'pngjs';
import { fromUrl } from 'geotiff';
import { ROOT, loadGrid } from '../lib/grid.mjs';

export const RAW = path.join(ROOT, 'raw/terrain');
export const Z = 7;
export const WC_LEVEL = 5; // 36000/2^5 = 1125 px per 3°
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function lon2tile(lon, z) { return Math.floor((lon + 180) / 360 * 2 ** z); }
export function lat2tile(lat, z) {
  const r = lat * Math.PI / 180;
  return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z);
}

export function neededTiles() {
  const g = loadGrid();
  const set = new Set();
  for (const h of g.hexes) {
    for (const dl of [-0.3, 0, 0.3]) for (const dp of [-0.25, 0, 0.25]) {
      set.add(lon2tile(h.lon + dl, Z) + ',' + lat2tile(h.lat + dp, Z));
    }
  }
  return [...set].map((s) => s.split(',').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
export function neededWC() {
  const g = loadGrid();
  const set = new Set();
  for (const h of g.hexes) {
    for (const dl of [-0.3, 0, 0.3]) for (const dp of [-0.25, 0, 0.25]) {
      set.add(Math.floor((h.lat + dp) / 3) * 3 + ',' + Math.floor((h.lon + dl) / 3) * 3);
    }
  }
  return [...set].map((s) => s.split(',').map(Number));
}
export const wcName = (lat, lon) => `N${String(lat).padStart(2, '0')}E${String(lon).padStart(3, '0')}`;
export const wcUrl = (lat, lon) => `https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_${wcName(lat, lon)}_Map.tif`;
export const tileUrl = (x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`;

async function fetchRetry(url, tries = 4) {
  for (let k = 0; k < tries; k++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'chinaciv-research/0.1' } });
      if (res.status === 404 || res.status === 403) return null;
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (k === tries - 1) throw e;
      await sleep(1500 * (k + 1));
    }
  }
}

export async function fetchTiles() {
  const dir = path.join(RAW, `terrarium/${Z}`);
  fs.mkdirSync(dir, { recursive: true });
  const tiles = neededTiles();
  let got = 0, miss = 0;
  for (const [x, y] of tiles) {
    const f = path.join(dir, `${x}_${y}.png`);
    if (fs.existsSync(f) || fs.existsSync(f + '.none')) continue;
    const buf = await fetchRetry(tileUrl(x, y));
    if (!buf) { fs.writeFileSync(f + '.none', ''); miss++; continue; }
    PNG.sync.read(buf); // 校验
    fs.writeFileSync(f, buf); got++;
    await sleep(50);
  }
  console.log(`terrarium z${Z}: ${tiles.length} tiles needed, ${got} downloaded now, ${miss} missing`);
  return tiles;
}

export async function fetchWorldCover() {
  const dir = path.join(RAW, `worldcover/L${WC_LEVEL}`);
  fs.mkdirSync(dir, { recursive: true });
  const list = neededWC();
  let got = 0, none = 0;
  for (const [lat, lon] of list) {
    const f = path.join(dir, wcName(lat, lon) + '.u8.gz');
    if (fs.existsSync(f) || fs.existsSync(f + '.none')) continue;
    // 先 HEAD 判断是否存在（海洋格没有文件）
    const head = await fetch(wcUrl(lat, lon), { method: 'HEAD' }).catch(() => null);
    if (head && (head.status === 404 || head.status === 403)) { fs.writeFileSync(f + '.none', ''); none++; continue; }
    for (let k = 0; k < 4; k++) {
      try {
        const tif = await fromUrl(wcUrl(lat, lon));
        const img = await tif.getImage(WC_LEVEL);
        if (img.getWidth() !== 36000 >> WC_LEVEL) throw new Error('unexpected overview size ' + img.getWidth());
        const [band] = await img.readRasters();
        fs.writeFileSync(f, zlib.gzipSync(Buffer.from(band.buffer, band.byteOffset, band.byteLength)));
        got++;
        break;
      } catch (e) {
        console.warn('worldcover retry', wcName(lat, lon), e.message);
        if (k === 3) throw e;
        await sleep(3000 * (k + 1));
      }
    }
    if (got % 10 === 0) console.log('worldcover', got, 'tiles');
    await sleep(200);
  }
  console.log(`worldcover L${WC_LEVEL}: ${list.length} tiles needed, ${got} downloaded now, ${none} absent (ocean)`);
  return list;
}

const ZIPS = [
  ['ne', 'https://naciscdn.org/naturalearth/10m/physical/ne_10m_land.zip'],
  ['ne', 'https://naciscdn.org/naturalearth/10m/physical/ne_10m_ocean.zip'],
  ['ne', 'https://naciscdn.org/naturalearth/10m/physical/ne_10m_lakes.zip'],
  ['ne', 'https://naciscdn.org/naturalearth/10m/physical/ne_10m_rivers_lake_centerlines.zip'],
  ['ne', 'https://naciscdn.org/naturalearth/10m/cultural/ne_10m_admin_0_countries.zip'],
  ['hydrorivers', 'https://data.hydrosheds.org/file/HydroRIVERS/HydroRIVERS_v10_as_shp.zip'],
  ['worldclim', 'https://geodata.ucdavis.edu/climate/worldclim/2_1/base/wc2.1_10m_bio.zip'],
];
export async function ensureZips() {
  for (const [sub, url] of ZIPS) {
    const dir = path.join(RAW, sub);
    fs.mkdirSync(dir, { recursive: true });
    const zf = path.join(dir, path.basename(url));
    if (!fs.existsSync(zf)) {
      console.log('download', url);
      const buf = await fetchRetry(url);
      if (!buf) throw new Error('missing ' + url);
      fs.writeFileSync(zf, buf);
      await sleep(1000);
    }
    const stem = path.basename(url, '.zip');
    const marker = sub === 'ne' ? path.join(dir, stem) : sub === 'hydrorivers' ? path.join(dir, 'HydroRIVERS_v10_as_shp') : path.join(dir, 'wc2.1_10m_bio_1.tif');
    if (!fs.existsSync(marker)) {
      const args = sub === 'ne' ? ['-oq', zf, '-d', path.join(dir, stem)]
        : sub === 'worldclim' ? ['-oq', zf, 'wc2.1_10m_bio_1.tif', 'wc2.1_10m_bio_10.tif', 'wc2.1_10m_bio_11.tif', 'wc2.1_10m_bio_12.tif', '-d', dir]
        : ['-oq', zf, '-d', dir];
      execFileSync('unzip', args);
    }
  }
}

if ((process.argv[1] || '').endsWith('terrain-fetch.mjs')) {
  await ensureZips();
  await fetchTiles();
  await fetchWorldCover();
}
