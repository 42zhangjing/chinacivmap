// 调试：对比整幅读取与窗口读取在某 hex 的 JRC 淹没比例（node pipeline/hazards-debug.mjs tile.tif lon lat）
import { fromFile } from 'geotiff';
import { hexOfLonLat } from '../lib/grid.mjs';
const [file, lon, lat] = [process.argv[2], +process.argv[3], +process.argv[4]];
const t = await fromFile(file); const im = await t.getImage();
const [x0, y0, x1, y1] = im.getBoundingBox(); const W = im.getWidth(), H = im.getHeight();
const target = hexOfLonLat(lon, lat);
const [ras] = await im.readRasters();
const dx = (x1 - x0) / W, dy = (y1 - y0) / H;
let n = 0, a = 0; const h = {};
for (let y = 0; y < H; y++) { const la = y1 - (y + 0.5) * dy; if (Math.abs(la - lat) > 0.3) continue;
  for (let x = 0; x < W; x++) { const lo = x0 + (x + 0.5) * dx; if (Math.abs(lo - lon) > 0.3) continue;
    if (hexOfLonLat(lo, la) !== target) continue; const v = ras[y * W + x]; n++; h[v] = (h[v] || 0) + 1; } }
console.log(target, n, JSON.stringify(h), ras.constructor.name, ras.length, W * H);
