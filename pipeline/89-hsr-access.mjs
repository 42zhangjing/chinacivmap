// 高铁通达：每个格子到北京 / 上海 / 广州 / 成都「最短几小时」（估算，非时刻表）。
// 输出 data/layers/hsraccess.json（hex：hsrTimeBJ / hsrTimeSH / hsrTimeGZ / hsrTimeCD（小时）、hsrStationKm（到最近高铁站的直线距离））
//
// 数据：OpenStreetMap 铁路（ODbL，raw/transport/osm_extract.ndjson，由 transport-osm.mjs 从 Geofabrik 中国抽取生成）。
//   没有使用时刻表：12306 用户协议不允许批量抓取，也没有找到可合法使用的公开批量时刻数据。
//
// 方法（全部为估算假设，写进图层说明与百科）：
//   1) 线网：railway=rail 中的高铁（highspeed=yes 或 maxspeed ≥ 200，kind=hsr）与普速铁路（kind=rail），按 OSM 顶点建图
//      （相邻线段共用同一 OSM 节点 → 坐标相同 → 自动连通）。
//   2) 每段速度 = 标注的 maxspeed（无标注：高铁 250、普速 120 km/h；上限 350）× 折减系数。
//      折减系数统一计入停站、加减速与限速区段：高铁 F_HSR 用一条公开报道的最快车次校准（见 CALIB），普速固定 0.6。
//   3) 车站：OSM railway=station，距高铁线顶点 ≤ 300 m 的算「高铁站」；车站接入距其 ≤ 600 m 的最近铁路顶点。
//   4) 目标：落在目标城市（北京 110000 / 上海 310000 / 广州 440100 / 成都 510100）内的全部高铁站，多源最短路（Dijkstra）。
//   5) 地面接驳：格子中心到车站的直线距离 × 1.3（绕路系数）÷ 60 km/h；在最近 8 个高铁站里取「接驳 + 乘车」最小值。
//   6) 不计换乘、候车、班次频率；台湾与大陆线网不相连，记空值。
//
// 运行：node --max-old-space-size=8000 pipeline/89-hsr-access.mjs
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { ROOT, loadGrid, loadCounties, hexOfLonLat, axialToXY, project } from '../lib/grid.mjs';

const SRC = path.join(ROOT, 'raw/transport/osm_extract.ndjson');
const G = loadGrid(); const C = loadCounties();
const N = G.hexes.length;
const log = (...a) => console.log(...a);

const TARGETS = [['BJ', 110000, '北京'], ['SH', 310000, '上海'], ['GZ', 440100, '广州'], ['CD', 510100, '成都']];
// 校准：京沪高铁 北京南—上海虹桥 最快车次约 4 小时 18 分（复兴号 G1/G2 等，铁路部门与媒体多年公开报道）
const CALIB = { from: '北京南', to: '上海虹桥', hours: 4.3, note: '京沪高铁北京南—上海虹桥最快车次约 4 小时 18 分（公开报道）' };
const F_RAIL = 0.6, DEF_HSR = 250, DEF_RAIL = 120, MAXV = 350, DETOUR = 1.3, ROAD_KMH = 60;

// ---------- 1. 读 OSM ----------
const key = (lon, lat) => Math.round(lon * 1e5) * 6e6 + Math.round(lat * 1e5); // 1 m 级坐标键（数值，避免字符串开销）
const vId = new Map(); const vLon = [], vLat = [], vHsr = [], vWay = []; let vInGiant = null, wIdx = 0;
const vid = (lon, lat, hsr) => { const k = key(lon, lat); let i = vId.get(k); if (i === undefined) { i = vLon.length; vId.set(k, i); vLon.push(lon); vLat.push(lat); vHsr.push(0); vWay.push(wIdx); } if (hsr) vHsr[i] = 1; return i; };
const eA = [], eB = [], eLen = [], eV = [], eH = []; // 边：两端顶点、长度 km、名义速度、是否高铁
const stations = [];
const hav = (lo1, la1, lo2, la2) => { const r = Math.PI / 180, dLa = (la2 - la1) * r, dLo = (lo2 - lo1) * r; const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(dLo / 2) ** 2; return 2 * 6371 * Math.asin(Math.sqrt(h)); };
const speedOf = (tags, hsr) => { const m = parseFloat(String(tags?.maxspeed || '').replace(/[^\d.]/g, '')); return Math.min(MAXV, isFinite(m) && m > 0 ? m : hsr ? DEF_HSR : DEF_RAIL); };
{
  const rl = readline.createInterface({ input: fs.createReadStream(SRC), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"kind":"hsr"') && !line.includes('"kind":"rail"') && !line.includes('"kind":"station"')) continue;
    const o = JSON.parse(line);
    if (o.t === 'node' && o.kind === 'station') { stations.push({ name: o.tags?.['name:zh'] || o.tags?.name || '', lon: o.lon, lat: o.lat }); continue; }
    if (o.t !== 'way' || !o.coords || o.coords.length < 2) continue;
    const hsr = o.kind === 'hsr'; const v = speedOf(o.tags, hsr); wIdx++;
    let prev = vid(o.coords[0][0], o.coords[0][1], hsr);
    for (let k = 1; k < o.coords.length; k++) {
      const cur = vid(o.coords[k][0], o.coords[k][1], hsr);
      if (cur !== prev) { eA.push(prev); eB.push(cur); eLen.push(hav(o.coords[k - 1][0], o.coords[k - 1][1], o.coords[k][0], o.coords[k][1])); eV.push(v); eH.push(hsr ? 1 : 0); }
      prev = cur;
    }
  }
}
const V = vLon.length;
log('vertices', V, 'edges', eA.length, 'stations', stations.length);

// ---------- 2. 车站接入 ----------
// 顶点空间索引（0.01° 网格）
const cell = (lon, lat) => Math.floor(lon * 100) * 100000 + Math.floor(lat * 100);
const grid = new Map(); for (let i = 0; i < V; i++) { const c = cell(vLon[i], vLat[i]); let a = grid.get(c); if (!a) grid.set(c, (a = [])); a.push(i); }
function nearestVertex(lon, lat, maxKm, hsrOnly) {
  let best = -1, bd = maxKm; const cx = Math.floor(lon * 100), cy = Math.floor(lat * 100), r = Math.ceil(maxKm / 0.9) + 1;
  for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
    const a = grid.get((cx + dx) * 100000 + (cy + dy)); if (!a) continue;
    for (const i of a) { if (hsrOnly && !vHsr[i]) continue; const d = hav(lon, lat, vLon[i], vLat[i]); if (d < bd) { bd = d; best = i; } }
  }
  return best;
}
vInGiant = new Uint8Array(V);
// 连通性修补：OSM 里线段在道岔、站场处常有几米到几百米的断口。把度为 1 的端点接到 250 m 内、属于别的连通块的最近顶点（等速补边）
{
  const comp = (() => { const deg0 = new Int32Array(V); for (let e = 0; e < eA.length; e++) { deg0[eA[e]]++; deg0[eB[e]]++; } return deg0; })();
  const uf = new Int32Array(V).map((_, i) => i); const find = (x) => { while (uf[x] !== x) { uf[x] = uf[uf[x]]; x = uf[x]; } return x; };
  for (let e = 0; e < eA.length; e++) { const a = find(eA[e]), b = find(eB[e]); if (a !== b) uf[a] = b; }
  let added = 0, hsrBridged = 0;
  for (let i = 0; i < V; i++) {
    if (comp[i] !== 1) continue; // 只处理线段端点
    if (vHsr[i]) { // 高铁正线在大站内常被 service=* 股道隔断：接到 2 km 内另一条高铁 way 的最近端点
      let bj = -1, bdh = 2; const cx0 = Math.floor(vLon[i] * 100), cy0 = Math.floor(vLat[i] * 100);
      for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) { const a = grid.get((cx0 + dx) * 100000 + (cy0 + dy)); if (!a) continue; for (const j of a) { if (!vHsr[j] || comp[j] !== 1 || vWay[j] === vWay[i] || j === i) continue; const d = hav(vLon[i], vLat[i], vLon[j], vLat[j]); if (d < bdh) { bdh = d; bj = j; } } }
      if (bj >= 0) { eA.push(i); eB.push(bj); eLen.push(bdh); eV.push(DEF_HSR); eH.push(1); const a = find(i), b = find(bj); if (a !== b) uf[a] = b; hsrBridged++; continue; }
    }
    const ri = find(i); let best = -1, bd = 0.25; const cx = Math.floor(vLon[i] * 100), cy = Math.floor(vLat[i] * 100);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const a = grid.get((cx + dx) * 100000 + (cy + dy)); if (!a) continue; for (const j of a) { if (find(j) === ri) continue; const d = hav(vLon[i], vLat[i], vLon[j], vLat[j]); if (d < bd) { bd = d; best = j; } } }
    if (best >= 0) { eA.push(i); eB.push(best); eLen.push(bd); eV.push(vHsr[i] && vHsr[best] ? DEF_HSR : DEF_RAIL); eH.push(vHsr[i] && vHsr[best] ? 1 : 0); const a = find(i), b = find(best); if (a !== b) uf[a] = b; added++; }
  }
  // 最大连通块：车站只接入它（避免接到孤立的站场股道）
  const size = new Map(); for (let i = 0; i < V; i++) { const r = find(i); size.set(r, (size.get(r) || 0) + 1); }
  const giant = [...size.entries()].sort((a, b) => b[1] - a[1])[0][0];
  for (let i = 0; i < V; i++) vInGiant[i] = find(i) === giant ? 1 : 0;
  log('gap edges added', added, 'hsr bridges', hsrBridged, 'giant component vertices', size.get(giant), 'of', V);
}
function nearestGiant(lon, lat, maxKm) {
  let best = -1, bd = maxKm; const cx = Math.floor(lon * 100), cy = Math.floor(lat * 100), r = Math.ceil(maxKm / 0.9) + 1;
  for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) { const a = grid.get((cx + dx) * 100000 + (cy + dy)); if (!a) continue; for (const i of a) { if (!vInGiant[i]) continue; const d = hav(lon, lat, vLon[i], vLat[i]) + (vHsr[i] ? 0 : 0.2); if (d < bd) { bd = d; best = i; } } }
  return best;
}
const hsrStations = []; const seenName = new Map();
for (const s of stations) {
  if (nearestVertex(s.lon, s.lat, 0.3, true) < 0) continue; // 不在高铁线 300 m 内：不算高铁站
  const v = nearestGiant(s.lon, s.lat, 1.5); if (v < 0) continue; // 接入主线网（1.5 km 内，优先高铁顶点）
  const hex = hexOfLonLat(s.lon, s.lat); const ci = hex >= 0 ? G.hexes[hex] : null;
  const rec = { ...s, v, city: ci?.city ?? null, prov: ci?.prov ?? null, snapKm: hav(s.lon, s.lat, vLon[v], vLat[v]) };
  const prev = seenName.get(s.name); // 重名车站（常见：同名地铁站节点）只留接入距离最近的一个
  if (prev && s.name) { if (rec.snapKm < prev.snapKm) Object.assign(prev, rec); continue; }
  hsrStations.push(rec); if (s.name) seenName.set(s.name, rec);
}
log('hsr stations', hsrStations.length);

// ---------- 3. 图（CSR）与 Dijkstra ----------
// 车站枢纽：每个高铁站一个虚拟顶点，接到站点 1.5 km 内每条铁路 way 的最近顶点（固定 3 分钟，计入站内换线）。
// 解决大站内高铁正线被 service=* 股道隔断、各线互不相连的问题；直通列车走正线顶点，不经过枢纽、不加时。
const HUB_MIN = 0.05; let hubEdges = 0;
hsrStations.forEach((s, k) => {
  const hub = V + k, perWay = new Map(); const cx = Math.floor(s.lon * 100), cy = Math.floor(s.lat * 100);
  for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) { const a = grid.get((cx + dx) * 100000 + (cy + dy)); if (!a) continue; for (const j of a) { const d = hav(s.lon, s.lat, vLon[j], vLat[j]); if (d > 1.5) continue; const w = vWay[j]; const p = perWay.get(w); if (!p || d < p[1]) perWay.set(w, [j, d]); } }
  for (const [j] of perWay.values()) { eA.push(hub); eB.push(j); eLen.push(HUB_MIN); eV.push(1); eH.push(2); hubEdges++; }
  s.v = hub;
});
log('station hubs', hsrStations.length, 'hub edges', hubEdges);
const VV = V + hsrStations.length;
const E = eA.length;
const deg = new Int32Array(VV + 1); for (let e = 0; e < E; e++) { deg[eA[e] + 1]++; deg[eB[e] + 1]++; }
for (let i = 0; i < VV; i++) deg[i + 1] += deg[i];
const adjTo = new Int32Array(2 * E), adjE = new Int32Array(2 * E), fill = deg.slice(0, VV);
for (let e = 0; e < E; e++) { adjTo[fill[eA[e]]] = eB[e]; adjE[fill[eA[e]]++] = e; adjTo[fill[eB[e]]] = eA[e]; adjE[fill[eB[e]]++] = e; }
function dijkstra(sources, fHsr) {
  const dist = new Float64Array(VV).fill(Infinity);
  // 二叉堆
  const hv = [], hd = [];
  const push = (v, d) => { hv.push(v); hd.push(d); let i = hv.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (hd[p] <= hd[i]) break; [hv[p], hv[i]] = [hv[i], hv[p]]; [hd[p], hd[i]] = [hd[i], hd[p]]; i = p; } };
  const pop = () => { const v = hv[0], d = hd[0]; const lv = hv.pop(), ld = hd.pop(); if (hv.length) { hv[0] = lv; hd[0] = ld; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < hv.length && hd[l] < hd[m]) m = l; if (r < hv.length && hd[r] < hd[m]) m = r; if (m === i) break; [hv[m], hv[i]] = [hv[i], hv[m]]; [hd[m], hd[i]] = [hd[i], hd[m]]; i = m; } } return [v, d]; };
  for (const s of sources) { dist[s] = 0; push(s, 0); }
  while (hv.length) {
    const [u, d] = pop(); if (d > dist[u]) continue;
    for (let k = deg[u]; k < deg[u + 1]; k++) {
      // eH=2：车站枢纽边（固定小时）
      const e = adjE[k], w = eH[e] === 2 ? eLen[e] : eLen[e] / (eV[e] * (eH[e] ? fHsr : F_RAIL));
      const nd = d + w, t = adjTo[k];
      if (nd < dist[t]) { dist[t] = nd; push(t, nd); }
    }
  }
  return dist;
}

// ---------- 4. 校准 F_HSR ----------
const st = (name) => hsrStations.find((s) => s.name === name);
const a = st(CALIB.from), b = st(CALIB.to);
if (!a || !b) throw new Error('找不到校准车站 ' + CALIB.from + ' / ' + CALIB.to);
const raw = dijkstra([b.v], 1)[a.v]; // F=1 时的纯理论时间（按标注速度满速跑）
const F_HSR = Math.min(1, raw / CALIB.hours);
log(`calibration: ${CALIB.from}→${CALIB.to} at nominal speed ${raw.toFixed(2)} h → F_HSR = ${F_HSR.toFixed(3)}`);

// ---------- 5. 每个目标 → 车站乘车时间 → 格子 ----------
// 高铁站空间索引（按投影坐标找最近 8 个）
const sXY = hsrStations.map((s) => project(s.lon, s.lat));
const out = {}; const checks = {};
const hexXY = G.hexes.map((h) => axialToXY(h.q, h.r));
const nearestK = (() => { // 预先算好每格最近 8 个高铁站（各目标共用）
  const cellKm = 50, gi = new Map(); sXY.forEach(([x, y], k) => { const c = Math.floor(x / (cellKm * 1e3)) * 100000 + Math.floor(y / (cellKm * 1e3)); let arr = gi.get(c); if (!arr) gi.set(c, (arr = [])); arr.push(k); });
  const res = new Array(N);
  for (let i = 0; i < N; i++) {
    if (!(G.hexes[i].county != null)) { res[i] = null; continue; }
    const [x, y] = hexXY[i]; const cx = Math.floor(x / 5e4), cy = Math.floor(y / 5e4); let cand = [];
    for (let r = 1; r <= 12 && cand.length < 8; r++) { cand = []; for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) { const arr = gi.get((cx + dx) * 100000 + (cy + dy)); if (arr) for (const k of arr) cand.push([k, Math.hypot(sXY[k][0] - x, sXY[k][1] - y) / 1e3]); } }
    res[i] = cand.sort((p, q) => p[1] - q[1]).slice(0, 8);
  }
  return res;
})();
const stationKm = nearestK.map((c) => (c && c.length ? +c[0][1].toFixed(1) : null));
for (const [code, cityAd, cname] of TARGETS) {
  const src = hsrStations.filter((s) => s.city === cityAd).map((s) => s.v);
  if (!src.length) throw new Error('目标城市没有高铁站：' + cname);
  const dist = dijkstra(src, F_HSR);
  const sT = hsrStations.map((s) => dist[s.v]);
  const vals = new Array(N).fill(null);
  for (let i = 0; i < N; i++) {
    const cand = nearestK[i]; if (!cand) continue;
    let best = Infinity; for (const [k, km] of cand) { const t = (km * DETOUR) / ROAD_KMH + sT[k]; if (t < best) best = t; }
    vals[i] = isFinite(best) ? +best.toFixed(2) : null;
  }
  out[code] = vals;
  checks[cname] = Object.fromEntries(['北京南', '上海虹桥', '广州南', '成都东', '武汉', '西安北', '郑州东', '昆明南', '乌鲁木齐', '拉萨', '哈尔滨西', '南宁东'].map((n) => { const s = st(n); return [n, s ? +dist[s.v].toFixed(2) : null]; }));
  log(cname, 'stations', src.length, 'sample', JSON.stringify(checks[cname]));
}

// ---------- 6. 写图层 ----------
const desc = (cname) => `从格子到${cname}的最短时间估算（小时）= 地面接驳（到高铁站直线距离 × ${DETOUR} ÷ ${ROAD_KMH} km/h）+ 高铁 / 铁路乘车（OSM 线网最短路；高铁按标注速度 × ${F_HSR.toFixed(2)}，普速 × ${F_RAIL}；用京沪最快车次校准）。估算，非时刻表；不含换乘、候车与班次频率。`;
const L = {
  id: 'hsraccess', title: '高铁通达（估算）', year: 'OSM 2026-11（线网）',
  sources: [
    { name: 'OpenStreetMap 铁路线与车站（Geofabrik 中国抽取 2026-11-24）', publisher: 'OpenStreetMap 贡献者', url: 'https://download.geofabrik.de/asia/china.html', license: 'ODbL 1.0', note: '高铁判定 highspeed=yes 或 maxspeed≥200；车站为 railway=station' },
    { name: '校准：' + CALIB.note, publisher: '公开报道', url: '', license: '事实数据', note: '只用于确定统一折减系数，不是时刻表' },
  ],
  hex: {
    hsrTimeBJ: { label: '到北京最短时间（高铁，估算）', unit: '小时', desc: desc('北京'), values: out.BJ },
    hsrTimeSH: { label: '到上海最短时间（高铁，估算）', unit: '小时', desc: desc('上海'), values: out.SH },
    hsrTimeGZ: { label: '到广州最短时间（高铁，估算）', unit: '小时', desc: desc('广州'), values: out.GZ },
    hsrTimeCD: { label: '到成都最短时间（高铁，估算）', unit: '小时', desc: desc('成都'), values: out.CD },
    hsrStationKm: { label: '到最近高铁站直线距离', unit: 'km', desc: 'OSM 高铁站（距高铁线 ≤300 m 的 railway=station）', values: stationKm },
  },
  meta: { method: { F_HSR: +F_HSR.toFixed(3), F_RAIL, DEF_HSR, DEF_RAIL, MAXV, DETOUR, ROAD_KMH, calib: CALIB, calibNominalHours: +raw.toFixed(2) }, hsrStations: hsrStations.length, checks },
};
fs.writeFileSync(path.join(ROOT, 'data/layers/hsraccess.json'), JSON.stringify(L));
log('wrote data/layers/hsraccess.json');

// ---------- 调试（HSR_DEBUG=1）：查某个车站接入是否正常 ----------
if (process.env.HSR_DEBUG) {
  const s0 = st(process.env.HSR_DEBUG);
  log('station', JSON.stringify({ name: s0.name, lon: s0.lon, lat: s0.lat, v: s0.v, snapKm: +s0.snapKm.toFixed(3), deg: deg[s0.v + 1] - deg[s0.v], city: s0.city }));
  const d = dijkstra([s0.v], F_HSR);
  log('from', s0.name, Object.fromEntries(['广州', '广州北', '广州东', '广州白云', '佛山西', '深圳北', '长沙南', '韶关', '清远', '北京南', '武汉'].map((n) => { const s = st(n); return [n, s ? +d[s.v].toFixed(2) : null]; })));
  const near = hsrStations.filter((s) => hav(s.lon, s.lat, s0.lon, s0.lat) < 3).map((s) => `${s.name}(${hav(s.lon, s.lat, s0.lon, s0.lat).toFixed(2)}km v=${s.v} hsr=${vHsr[s.v]})`);
  log('stations within 3 km', near.join(' '));
}
