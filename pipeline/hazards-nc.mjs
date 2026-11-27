// 读取 ChinaHighPM2.5 的 netCDF4(HDF5) 年均文件 → {lon[], lat[], data, W, Hh, fill, scale, offset}
// 依赖 h5wasm（安装在 raw/hazards/tools，不改项目 package.json）：
//   npm i --prefix raw/hazards/tools h5wasm@0.7.8
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { ROOT } from '../lib/grid.mjs';

let h5 = null;
const hiddenEnv = {};
async function lib() {
  if (h5) return h5;
  const p = path.join(ROOT, 'raw/hazards/tools/node_modules/h5wasm/dist/node/hdf5_hl.js');
  // emscripten 把 process.env 逐条转成 ASCII，含中文的环境变量（如工作目录）会触发断言 → 临时移除，首次打开文件后恢复
  for (const [k, v] of Object.entries(process.env)) if (/[^ -~]/.test(k + v)) { hiddenEnv[k] = v; delete process.env[k]; }
  // emscripten 的 ENV['_'] 取自 process.argv[1]（脚本路径含中文）→ 临时换成 ASCII
  const argv1 = process.argv[1];
  process.argv[1] = 'hazards-nc';
  h5 = await import(pathToFileURL(p).href);
  await h5.ready;
  process.argv[1] = argv1;
  return h5;
}

export async function readNcGrid(file, { verbose = false } = {}) {
  const L = await lib();
  // h5wasm 的 node 版直接用宿主文件系统（NODERAWFS），可直接打开真实路径
  const f = new L.File(file, 'r');
  Object.assign(process.env, hiddenEnv);
  try {
    const keys = f.keys();
    if (verbose) console.log('keys', keys);
    const pick = (re) => keys.find((k) => re.test(k));
    const kLon = pick(/^(lon|longitude|x)$/i), kLat = pick(/^(lat|latitude|y)$/i);
    const kVar = keys.find((k) => /pm/i.test(k)) || keys.find((k) => k !== kLon && k !== kLat);
    const dLon = f.get(kLon), dLat = f.get(kLat), dV = f.get(kVar);
    if (verbose) console.log(kLon, dLon.shape, kLat, dLat.shape, kVar, dV.shape, dV.dtype, dV.attrs && Object.fromEntries(Object.entries(dV.attrs).map(([k, a]) => [k, a.value])));
    const lon = Array.from(dLon.value), lat = Array.from(dLat.value);
    const attr = (n) => { try { const a = dV.attrs[n]; if (!a) return undefined; const v = a.value; return Array.isArray(v) || ArrayBuffer.isView(v) ? +v[0] : +v; } catch { return undefined; } };
    const fill = attr('_FillValue') ?? attr('missing_value');
    const scale = attr('scale_factor') ?? 1, offset = attr('add_offset') ?? 0;
    const data = dV.value;
    // 维度顺序：期望 [lat, lon]；若是 [lon, lat] 则转置
    let W = lon.length, Hh = lat.length, arr = data;
    if (dV.shape[0] === lon.length && dV.shape[1] === lat.length && lon.length !== lat.length) {
      arr = new Float32Array(W * Hh);
      for (let x = 0; x < W; x++) for (let y = 0; y < Hh; y++) arr[y * W + x] = data[x * Hh + y];
    }
    return { lon, lat, data: arr, W, Hh, fill, scale, offset };
  } finally { f.close(); }
}

if (process.argv[2] && path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const g = await readNcGrid(process.argv[2], { verbose: true });
  console.log(g.W, g.Hh, g.lon[0], g.lon.at(-1), g.lat[0], g.lat.at(-1), g.fill, g.scale, g.offset, g.data.slice(0, 5));
}
