// 信仰领域 · 第 1b 步（补充）：用 Overpass API 下载台湾省的宗教场所。
//   大陆+港澳来自 Geofabrik 中国 PBF（pipeline/religion-osm.mjs），该提取不含台湾，故台湾单独用 Overpass。
//   设 RELIGION_OVERPASS_ALL=1 可改为全网格分块（全国约 168 块、2–3 小时，仅在 PBF 不可用时作备选）。
//   nwr[amenity=place_of_worship] + nwr[amenity=monastery] + nwr[building=temple|mosque|church|cathedral|chapel|monastery|shrine]
//   out center → CSV，缓存到 raw/religion/osm/tile_<lat>_<lon>.tsv
// 礼貌访问：串行、每次查询前 sleep ≥ 3 s，429/502/504 指数退避，多个镜像轮换。
// 重复运行时已缓存的块直接跳过（删掉对应文件即可重下）。
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadGrid } from '../lib/grid.mjs';

const OUT = path.join(ROOT, 'raw/religion/osm');
fs.mkdirSync(OUT, { recursive: true });
const ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const STEP = 3; // 度
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const g = loadGrid();
// 只查有网格 hex 的块
const tiles = new Set();
const ALL = process.env.RELIGION_OVERPASS_ALL === '1';
for (const h of g.hexes) {
  if (!ALL && h.prov !== 710000) continue;
  const la = Math.floor(h.lat / STEP) * STEP, lo = Math.floor(h.lon / STEP) * STEP;
  tiles.add(la + ',' + lo);
}
const list = [...tiles].map((s) => s.split(',').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
console.log('tiles', list.length);

const COLS = '::type,::id,::lat,::lon,amenity,building,religion,denomination,name,"name:zh","name:en","name:bo","name:ug",wikidata,wikipedia,historic,heritage';
function query(s, w, n, e) {
  const bb = `(${s},${w},${n},${e})`;
  return `[out:csv(${COLS};true;"\\t")][timeout:180];(` +
    `nwr["amenity"="place_of_worship"]${bb};` +
    `nwr["amenity"="monastery"]${bb};` +
    `nwr["building"~"^(temple|mosque|church|cathedral|chapel|monastery|shrine)$"]${bb};` +
    `);out center;`;
}

let ep = 0;
async function fetchTile(la, lo) {
  const file = path.join(OUT, `tile_${la}_${lo}.tsv`);
  if (fs.existsSync(file)) return 'cached';
  const q = query(la, lo, la + STEP, lo + STEP);
  let wait = 5000;
  for (let attempt = 0; attempt < 10; attempt++) {
    await sleep(3000);
    const url = ENDPOINTS[ep % ENDPOINTS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'chinaciv-research/0.1', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
        signal: AbortSignal.timeout(240000),
      });
      const txt = await res.text();
      if (res.ok && txt.startsWith('@type')) {
        // 运行时错误（超时/内存）会以 remark 形式附在末尾——csv 模式下不明显，检查行数合理性
        fs.writeFileSync(file, txt);
        return txt.split('\n').length - 2;
      }
      console.log('  ', url.split('/')[2], res.status, txt.slice(0, 80).replace(/\s+/g, ' '));
    } catch (e) {
      console.log('  ', url.split('/')[2], 'ERR', e.message);
    }
    ep++;
    await sleep(wait);
    wait = Math.min(wait * 2, 120000);
  }
  return 'FAILED';
}

for (const [la, lo] of list) {
  const r = await fetchTile(la, lo);
  console.log(`tile ${la},${lo}:`, r);
}
