// 灾害与气候图层 → data/layers/hazards.json
//   node pipeline/hazards.mjs            （先跑 hazards-fetch 的缓存下载，再从 raw/hazards 生成图层）
// 内容：地震（USGS ComCat M≥5，1900–）、活动断层（GEM）、台风（IBTrACS WP，1980–）、
//       气候常年值与柯本分类（WorldClim 2.1 10′）、百年一遇河流洪水淹没（JRC/GloFAS RP100）、
//       PM2.5（ChinaHighPM2.5 年均 1 km，2013/2021）、滑坡易发性（NASA 1 km）、全新世火山（Smithsonian GVP）
import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { fromFile } from 'geotiff';
import { ROOT, loadGrid, loadCounties, project, axialToXY, xyToAxial, writeLayer, roundArr } from '../lib/grid.mjs';
import { RAW, fetchAll, PM_YEARS } from './hazards-fetch.mjs';

const TODAY = new Date().toISOString().slice(0, 10);
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', ...a);

if (!process.argv.includes('--no-fetch')) await fetchAll();

const G = loadGrid();
const H = G.hexes;
const N = H.length;
const C = loadCounties();
const idx = new Map(H.map((h, i) => [h.q + ',' + h.r, i]));
const HXY = H.map((h) => axialToXY(h.q, h.r));
const isChina = (i) => i >= 0 && H[i].land > 0;

// 以平面距离找半径 R(米) 内的 hex：回调 (hexIndex, distMeters)
function hexesWithin(x, y, R, cb) {
  const [q0, r0] = xyToAxial(x, y);
  const k = Math.ceil(R / 21650) + 1; // 21.65 km = 行距
  for (let dq = -k; dq <= k; dq++) for (let dr = -k; dr <= k; dr++) {
    if (Math.abs(dq + dr) > k) continue;
    const i = idx.get((q0 + dq) + ',' + (r0 + dr));
    if (i === undefined) continue;
    const [hx, hy] = HXY[i];
    const d = Math.hypot(hx - x, hy - y);
    if (d <= R) cb(i, d);
  }
}
const hexAt = (lon, lat) => { const [x, y] = project(lon, lat); const [q, r] = xyToAxial(x, y); const i = idx.get(q + ',' + r); return i === undefined ? -1 : i; };

const sources = [];
const hex = {};
const points = [];

// =====================================================================
// 1. 地震
// =====================================================================
const quakes = [];
{
  const dir = path.join(RAW, 'usgs');
  const seen = new Set();
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).sort()) {
    const rows = Papa.parse(fs.readFileSync(path.join(dir, f), 'utf8'), { header: true, skipEmptyLines: true }).data;
    for (const r of rows) {
      if (r.type !== 'earthquake' || seen.has(r.id)) continue;
      seen.add(r.id);
      const lon = +r.longitude, lat = +r.latitude, mag = +r.mag;
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(mag)) continue;
      quakes.push({ id: r.id, time: r.time, year: +r.time.slice(0, 4), lon, lat, depth: +r.depth, mag, magType: r.magType, place: r.place });
    }
  }
  log('quakes', quakes.length);
}
const eqCount = new Float64Array(N), eqCount50 = new Float64Array(N), eqMax50 = new Array(N).fill(null), eqEnergy = new Float64Array(N), eqMaxYear = new Array(N).fill(null), eqCount7 = new Float64Array(N);
let quakesOnGrid = 0;
for (const e of quakes) {
  const [x, y] = project(e.lon, e.lat);
  const hi = hexAt(e.lon, e.lat);
  e.hex = hi;
  if (hi >= 0) { eqCount[hi]++; quakesOnGrid++; }
  const E = 10 ** (1.5 * e.mag + 4.8); // Gutenberg–Richter 能量（焦耳）
  // 50 km 内：计数、最大震级；能量按 50 km 内的 hex 平均分摊（类似“能量密度”）
  const near = [];
  hexesWithin(x, y, 50000, (i) => near.push(i));
  for (const i of near) {
    eqCount50[i]++;
    if (eqMax50[i] == null || e.mag > eqMax50[i]) { eqMax50[i] = e.mag; eqMaxYear[i] = e.year; }
    eqEnergy[i] += E / near.length;
  }
  if (e.mag >= 7) hexesWithin(x, y, 100000, (i) => { eqCount7[i]++; });
}
log('quakes on grid', quakesOnGrid);

// Wikidata 中文名匹配（M≥7）
const wdQuakes = [];
{
  const f = path.join(RAW, 'wikidata_quakes.json');
  if (fs.existsSync(f)) {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const by = new Map();
    for (const b of j.results.bindings) {
      const id = b.eq.value;
      const o = by.get(id) || { id, zh: null, en: null, time: null, mag: null, lon: null, lat: null };
      if (b.zh && (!o.zh || b.zh['xml:lang'] === 'zh-hans')) o.zh = b.zh.value;
      if (b.en) o.en = b.en.value;
      if (b.time) o.time = b.time.value;
      if (b.mag) o.mag = +b.mag.value;
      if (b.coord) { const m = b.coord.value.match(/Point\(([-\d.]+) ([-\d.]+)\)/); if (m) { o.lon = +m[1]; o.lat = +m[2]; } }
      by.set(id, o);
    }
    for (const o of by.values()) if (o.time && (o.zh || o.en)) wdQuakes.push(o);
  }
  log('wikidata quakes', wdQuakes.length);
}
function matchWikidata(e) {
  const t = Date.parse(e.time);
  let best = null, bestScore = Infinity;
  for (const w of wdQuakes) {
    const dt = Math.abs(Date.parse(w.time) - t) / 864e5;
    if (!(dt <= 2.0)) continue;
    // 标签里写了年份且与 USGS 年份不同 → 视为错配（如 Wikidata 条目日期有误）
    const ys = ((w.zh || '') + ' ' + (w.en || '')).match(/(1[89][0-9]{2}|20[0-9]{2})/g);
    if (ys && !ys.includes(String(e.year))) continue;
    let dkm = 0;
    if (w.lon != null) { const [x1, y1] = project(e.lon, e.lat), [x2, y2] = project(w.lon, w.lat); dkm = Math.hypot(x1 - x2, y1 - y2) / 1000; if (dkm > 400) continue; }
    const score = dt * 100 + dkm;
    if (score < bestScore) { bestScore = score; best = w; }
  }
  return best;
}
// 震中是否在中国境内：USGS place 末尾若为外国国名（且非 "border region"）→ 否；写明 China/Taiwan/Xizang → 是（格内有中国陆地即可）；
// 格内中国陆地 ≥ 0.95 时直接算境内（USGS place 只写最近的参考城镇，可能在境外）；其余按中国陆地份额 ≥ 0.5 判断（25 km 格，边境附近仍可能误判）
const FOREIGN = /(^|, )(Nepal|India|Myanmar|Burma|Pakistan|Afghanistan|Tajikistan|Kyrgyzstan|Kazakhstan|Mongolia|Russia|North Korea|South Korea|Japan|Philippines|Vietnam|Laos|Bhutan|Bangladesh|Uzbekistan)$/i;
function quakeInChina(e) {
  if (e.hex < 0 || !(H[e.hex].land > 0)) return false;
  const p = (e.place || '').trim();
  if (H[e.hex].land >= 0.95) return true; // 格几乎全为本项目底图的中国陆地（如 1976 龙陵：USGS 写作 "ENE of Bhamo, Myanmar"）
  if (FOREIGN.test(p) && !/border/i.test(p)) return false;
  if (/China|Taiwan|Xizang|Tibet/i.test(p)) return true;
  return H[e.hex].land >= 0.5;
}
let wdMatched = 0;
const usedWd = new Set();
for (const e of quakes.filter((e) => e.mag >= 7 && e.hex >= 0).sort((a, b) => b.mag - a.mag)) {
  const inChina = quakeInChina(e);
  let w = matchWikidata(e);
  if (w && usedWd.has(w.id)) w = { ...w, zh: (w.zh || w.en) + '（同期强震）', en: w.en ? w.en + ' (related event)' : null };
  else if (w) { usedWd.add(w.id); wdMatched++; }
  points.push({
    kind: 'earthquake', name: w?.zh || w?.en || `${e.year} 年 M${e.mag} 地震（${e.place}）`, lon: e.lon, lat: e.lat, hex: e.hex,
    props: { year: e.year, time: e.time, mag: e.mag, magType: e.magType, depthKm: e.depth, usgsId: e.id, usgsPlace: e.place, inChina, wikidata: w ? w.id : null, nameEn: w?.en || null },
  });
}
log('M7+ points', points.length, 'wikidata matched', wdMatched);
sources.push({ name: 'USGS ANSS Comprehensive Catalog (ComCat) FDSN event service，M≥5，1900 年至今', publisher: 'U.S. Geological Survey', url: 'https://earthquake.usgs.gov/fdsnws/event/1/', license: 'Public domain (U.S. Government)', retrieved: TODAY });
sources.push({ name: 'Wikidata：地震条目（Q7944）中文名/时间/坐标（仅用于 M≥7 点的命名）', publisher: 'Wikimedia Foundation', url: 'https://query.wikidata.org/', license: 'CC0', retrieved: TODAY });

hex.eqCount = { label: '震中数（M≥5，1900–）', unit: '次', desc: 'USGS ComCat 震中落在本格的 M≥5 地震数（1900 年至今）', values: Array.from(eqCount) };
hex.eqCount50 = { label: '50 km 内地震数（M≥5）', unit: '次', desc: 'USGS ComCat：格中心 50 km 内的 M≥5 震中数（1900 年至今），比单格计数平滑', values: Array.from(eqCount50) };
hex.eqMaxMag = { label: '50 km 内最大震级', unit: 'M', desc: 'USGS ComCat：格中心 50 km 内的最大震级（1900 年至今，M≥5）；无记录为 null', values: eqMax50 };
hex.eqMaxYear = { label: '最大地震年份', unit: '年', desc: '上述最大震级地震的年份', values: eqMaxYear };
hex.eqCount7 = { label: '100 km 内 M≥7 大地震数', unit: '次', desc: 'USGS ComCat：格中心 100 km 内 M≥7 地震数（1900 年至今）', values: Array.from(eqCount7) };
hex.eqEnergyLog = { label: '地震释放能量（对数）', unit: 'log10 J', desc: 'Σ 10^(1.5M+4.8) J，每次地震能量平分给震中 50 km 内各格；取 log10；0 表示无记录', values: roundArr(Array.from(eqEnergy, (v) => (v > 0 ? Math.log10(v) : 0)), 3) };

// =====================================================================
// 2. 活动断层（GEM Global Active Faults）
// =====================================================================
const faultKm = new Float64Array(N), faultSlip = new Array(N).fill(null), faultName = new Array(N).fill(null), faultType = new Array(N).fill(null);
const faultCovered = new Uint8Array(N);
{
  const f = path.join(RAW, 'gem_active_faults_harmonized.geojson');
  if (fs.existsSync(f)) {
    const gj = JSON.parse(fs.readFileSync(f, 'utf8'));
    const typeLen = Array.from({ length: N }, () => null);
    let nf = 0;
    const parseRate = (s) => { if (s == null) return null; const m = String(s).match(/\(?\s*([\d.]+)/); return m ? +m[1] : null; };
    for (const ft of gj.features) {
      const g = ft.geometry; if (!g) continue;
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      const p = ft.properties || {};
      const rate = parseRate(p.net_slip_rate);
      let touched = false;
      for (const L of lines) for (let k = 1; k < L.length; k++) {
        const [x1, y1] = project(L[k - 1][0], L[k - 1][1]), [x2, y2] = project(L[k][0], L[k][1]);
        const len = Math.hypot(x2 - x1, y2 - y1);
        const n = Math.max(1, Math.ceil(len / 2000));
        for (let s = 0; s < n; s++) {
          const t = (s + 0.5) / n;
          const [q, r] = xyToAxial(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
          const i = idx.get(q + ',' + r);
          if (i === undefined) continue;
          touched = true;
          faultKm[i] += len / n / 1000;
          if (rate != null && (faultSlip[i] == null || rate > faultSlip[i])) { faultSlip[i] = rate; if (p.name) faultName[i] = p.name; }
          if (!faultName[i] && p.name) faultName[i] = p.name;
          const st = p.slip_type || null;
          if (st) { typeLen[i] = typeLen[i] || {}; typeLen[i][st] = (typeLen[i][st] || 0) + len / n; }
        }
      }
      if (touched) nf++;
    }
    for (let i = 0; i < N; i++) if (typeLen[i]) faultType[i] = Object.entries(typeLen[i]).sort((a, b) => b[1] - a[1])[0][0];
    log('faults touching grid', nf);
    // ---- 覆盖范围掩膜：GEM harmonized 没有中国东部（华北/山东/东北/华东/华南）区域目录 ----
    // 只用“区域陆上目录”定义覆盖：Bird 2003（板块边界）与 GEM Faulted Earth（日本/琉球海域）不算。
    // 每个目录按 0.5° 网格记录有断层的格子，按纬度行在该目录最西/最东之间填满，再向外扩 1°；hex 中心落在并集内 → 已覆盖。
    const REGIONAL = new Set(['HimaTibetMap', 'EOS_SE_Asia', 'GEM_NE_Asia', 'Shyu Taiwan', 'EMME', 'philippines']);
    const CS = 0.5, cov = new Set(), rows = {};
    for (const ft of gj.features) {
      const g = ft.geometry; if (!g) continue;
      const c = ft.properties?.catalog_name; if (!REGIONAL.has(c)) continue;
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      for (const L of lines) for (const [x, y] of L) {
        if (!(x >= 60 && x <= 145 && y >= 10 && y <= 60)) continue;
        const key = c + '|' + Math.floor(y / CS);
        (rows[key] || (rows[key] = new Set())).add(Math.floor(x / CS));
      }
    }
    // 行内相邻有断层格之间若间隔 ≤ 3°（6 格）则填满（同一目录的连续覆盖），更大的空档视为目录外（如 EOS 东南亚 与台湾之间的华南大陆）
    for (const [key, set] of Object.entries(rows)) {
      const cy = +key.split('|')[1];
      const xs = [...set].sort((a, b) => a - b);
      const fill = (a, b) => { for (let yy = cy - 2; yy <= cy + 2; yy++) for (let xx = a; xx <= b; xx++) cov.add(xx + ',' + yy); };
      let a = xs[0], prev = xs[0];
      for (const x of xs.slice(1)) { if (x - prev > 6) { fill(a - 2, prev + 2); a = x; } prev = x; }
      fill(a - 2, prev + 2);
    }
    for (let i = 0; i < N; i++) faultCovered[i] = faultKm[i] > 0 || cov.has(Math.floor(H[i].lon / CS) + ',' + Math.floor(H[i].lat / CS)) ? 1 : 0;
    log('fault coverage hexes', faultCovered.reduce((a, b) => a + b, 0), 'of', N);
    sources.push({ name: 'GEM Global Active Faults Database（harmonized geojson）', publisher: 'Global Earthquake Model Foundation (Styron & Pagani 2020)', url: 'https://github.com/GEMScienceTools/gem-global-active-faults', license: 'CC BY-SA 4.0', retrieved: TODAY });
  }
}
hex.faultKm = { label: '活动断层长度', unit: 'km', desc: 'GEM Global Active Faults：穿过本格的断层迹线总长（按 2 km 步长采样）；GEM 目录未覆盖的区域（约 110–115°E 以东的华北、山东、东北、华东、华南大陆）为 null 而非 0（见 faultCovered）', values: roundArr(Array.from(faultKm, (v, i) => (faultCovered[i] ? v : null)), 3) };
hex.faultCovered = { label: '断层目录覆盖', unit: '0/1', desc: '1 = 本格位于 GEM 区域断层目录（HimaTibetMap / EOS 东南亚 / GEM 东北亚 / Shyu 台湾等）覆盖范围内；0 = 无目录（断层数据缺失，不等于没有断层，如郯庐断裂带、唐山/邢台/海城震区）', values: Array.from(faultCovered) };
hex.faultSlipRate = { label: '断层最大滑动速率', unit: 'mm/a', desc: 'GEM net_slip_rate 的首个（最可能）值，在本格断层中取最大', values: roundArr(faultSlip.map((v) => v), 3) };
hex.faultType = { label: '主要断层类型', unit: '', desc: 'GEM slip_type 中本格长度最大者（Reverse/Normal/Dextral/Sinistral… 等）', values: faultType };
hex.faultName = { label: '断层名', unit: '', desc: 'GEM name（英文/拼音，缺名则 null）', values: faultName };

// =====================================================================
// 3. 台风（IBTrACS WP，1980–）
// =====================================================================
const TC_START = 1980;
const tcPass = new Float64Array(N), tcPassTy = new Float64Array(N), tcMaxWind = new Array(N).fill(null), tcMaxName = new Array(N).fill(null);
let tcYears = 0, nStorms = 0, tcLastSeason = null;
{
  const f = path.join(RAW, 'ibtracs.WP.list.v04r01.csv');
  const text = fs.readFileSync(f, 'utf8');
  const lines = text.split('\n');
  const head = Papa.parse(lines[0]).data[0].map((s) => s.trim());
  const need = ['SID', 'SEASON', 'NAME', 'ISO_TIME', 'LAT', 'LON', 'TRACK_TYPE', 'USA_WIND', 'WMO_WIND', 'CMA_WIND'];
  const col = Object.fromEntries(need.map((k) => [k, head.indexOf(k)]));
  const storms = new Map();
  for (let li = 2; li < lines.length; li++) { // 第二行是单位
    const L = lines[li];
    const c1 = L.indexOf(','); const yr = +L.slice(c1 + 1, c1 + 5);
    if (!(yr >= TC_START)) continue;
    const a = L.split(','); // IBTrACS 字段内不含逗号（NAME 为大写字母，可能含 ':'）
    const r = Object.fromEntries(need.map((k) => [k, (a[col[k]] ?? '').trim()]));
    const season = +r.SEASON;
    if (!(season >= TC_START)) continue;
    if (r.TRACK_TYPE && r.TRACK_TYPE !== 'main') continue;
    const lat = +r.LAT, lon = +r.LON;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const w = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
    const wind = w(r.USA_WIND) ?? w(r.WMO_WIND) ?? w(r.CMA_WIND);
    let s = storms.get(r.SID);
    if (!s) { s = { sid: r.SID, name: r.NAME, season, pts: [] }; storms.set(r.SID, s); }
    s.pts.push({ lon, lat, wind, time: r.ISO_TIME });
  }
  const seasons = [...storms.values()].map((s) => s.season);
  tcLastSeason = Math.max(...seasons);
  tcYears = tcLastSeason - TC_START + 1;
  const R = 100000; // 100 km
  const landfalls = [];
  for (const s of storms.values()) {
    const maxAt = new Map(); // hex → max wind for this storm
    // 填补风速缺测：线性用前后值
    const P = s.pts;
    for (let k = 0; k < P.length; k++) if (P[k].wind == null) {
      let a = k - 1; while (a >= 0 && P[a].wind == null) a--;
      let b = k + 1; while (b < P.length && P[b].wind == null) b++;
      P[k].wind = a >= 0 && b < P.length ? (P[a].wind + P[b].wind) / 2 : a >= 0 ? P[a].wind : b < P.length ? P[b].wind : null;
    }
    let wasLand = null; const landfallDone = new Set(); // 每个陆块（台湾 / 海南 / 大陆）各记一次登陆
    for (let k = 0; k < P.length; k++) {
      const p = P[k];
      const [x2, y2] = project(p.lon, p.lat);
      const segs = [];
      if (k === 0) segs.push([x2, y2, p.wind]);
      else {
        const q = P[k - 1]; const [x1, y1] = project(q.lon, q.lat);
        const len = Math.hypot(x2 - x1, y2 - y1);
        const n = Math.max(1, Math.ceil(len / 10000));
        for (let j = 1; j <= n; j++) { const t = j / n; segs.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, (q.wind ?? 0) + ((p.wind ?? 0) - (q.wind ?? 0)) * t]); }
      }
      for (const [x, y, wnd] of segs) {
        if (!(wnd >= 34)) continue; // 至少热带风暴强度
        hexesWithin(x, y, R, (i) => { const m = maxAt.get(i); if (m === undefined || wnd > m) maxAt.set(i, wnd); });
      }
      // 登陆：从非中国陆地格进入中国陆地格（land ≥ 0.5）
      const hi = hexAt(p.lon, p.lat);
      const onLand = hi >= 0 && H[hi].land >= 0.5;
      if (wasLand === false && onLand) {
        // 在上一点（海上）与本点（陆上）之间按 ~2 km 步长插值，取首个落入中国陆地格（land ≥ 0.5）的位置作为登陆点
        const q = P[k - 1];
        const [qx, qy] = project(q.lon, q.lat);
        const nstep = Math.max(1, Math.ceil(Math.hypot(x2 - qx, y2 - qy) / 2000));
        let cross = { lon: p.lon, lat: p.lat, t: 1, hi };
        for (let j = 1; j <= nstep; j++) {
          const t = j / nstep, lon = q.lon + (p.lon - q.lon) * t, lat = q.lat + (p.lat - q.lat) * t;
          const h2 = hexAt(lon, lat);
          if (h2 >= 0 && H[h2].land >= 0.5) { cross = { lon, lat, t, hi: h2 }; break; }
        }
        const wnd = (q.wind ?? 0) + ((p.wind ?? 0) - (q.wind ?? 0)) * cross.t;
        const prov0 = String(H[cross.hi].prov);
        const mass = prov0 === '710000' ? 'taiwan' : prov0 === '460000' ? 'hainan' : 'mainland';
        if (wnd >= 64 && !landfallDone.has(mass)) {
          const tq = Date.parse(q.time.replace(' ', 'T') + 'Z'), tp = Date.parse(p.time.replace(' ', 'T') + 'Z');
          const time = Number.isFinite(tq) && Number.isFinite(tp) ? new Date(tq + (tp - tq) * cross.t).toISOString().slice(0, 16).replace('T', ' ') : p.time;
          landfalls.push({ s, p: { lon: +cross.lon.toFixed(3), lat: +cross.lat.toFixed(3), wind: wnd, time }, hi: cross.hi, mass });
          landfallDone.add(mass);
        }
      }
      wasLand = onLand;
    }
    if (maxAt.size) nStorms++;
    for (const [i, wnd] of maxAt) {
      tcPass[i]++;
      if (wnd >= 64) tcPassTy[i]++;
      if (tcMaxWind[i] == null || wnd > tcMaxWind[i]) { tcMaxWind[i] = wnd; tcMaxName[i] = `${s.name} (${s.season})`; }
    }
  }
  for (const { s, p, hi, mass } of landfalls) {
    const prov = H[hi].prov;
    points.push({ kind: 'typhoon_landfall', name: `${s.name}（${s.season}）`, lon: p.lon, lat: p.lat, hex: hi, props: { season: s.season, sid: s.sid, windKt: Math.round(p.wind), windMs: +(p.wind * 0.5144).toFixed(1), time: p.time, prov, landmass: mass } });
  }
  log('storms', storms.size, 'affecting grid', nStorms, 'typhoon landfalls', landfalls.length, 'last season', tcLastSeason);
  sources.push({ name: 'IBTrACS v04r01 西北太平洋（WP）路径 CSV', publisher: 'NOAA National Centers for Environmental Information (Knapp et al. 2010; Gahtan et al. 2024)', url: 'https://www.ncei.noaa.gov/products/international-best-track-archive', license: 'Public domain (NOAA)；引用见网站', retrieved: TODAY });
}
const kt2ms = (v) => (v == null ? null : +(v * 0.514444).toFixed(1));
hex.tcPasses = { label: '台风影响次数（1980–）', unit: '次', desc: `IBTrACS WP：热带气旋（≥34 kt，热带风暴及以上）路径经过格中心 100 km 内的个数，${TC_START}–${tcLastSeason}`, values: Array.from(tcPass) };
hex.tcPassesTyphoon = { label: '台风级（≥64 kt）影响次数', unit: '次', desc: '同上，仅计在 100 km 内时风速 ≥ 64 kt（台风/飓风级）', values: Array.from(tcPassTy) };
hex.tcPerYear = { label: '年均热带气旋影响', unit: '次/年', desc: `tcPasses / ${tcYears} 年`, values: roundArr(Array.from(tcPass, (v) => v / (tcYears || 1)), 3) };
hex.tcMaxWind = { label: '最大台风风速（100 km 内）', unit: 'm/s', desc: 'IBTrACS 路径点风速（优先 USA_WIND：JTWC 1 分钟平均；缺则 WMO_WIND/CMA_WIND），路径中心距格中心 ≤ 100 km 时的最大值', values: tcMaxWind.map(kt2ms) };
hex.tcMaxName = { label: '最强过境台风', unit: '', desc: 'IBTrACS NAME（季节）', values: tcMaxName };

// =====================================================================
// 4. 气候（WorldClim 2.1 10′，1970–2000）
// =====================================================================
async function readWcTif(file) {
  const t = await fromFile(file);
  const im = await t.getImage();
  const [raw] = await im.readRasters();
  const ras = Float32Array.from(raw);
  const nd = im.getGDALNoData();
  if (nd != null) for (let k = 0; k < ras.length; k++) if (raw[k] === nd) ras[k] = NaN; // prec 为 Int16（nodata −32768）
  return { ras, W: im.getWidth(), Hh: im.getHeight() };
}
function sampleBilinear({ ras, W, Hh }, lon, lat) {
  const fx = (lon + 180) / 360 * W - 0.5, fy = (90 - lat) / 180 * Hh - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  let s = 0, ws = 0;
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const x = x0 + dx, y = y0 + dy;
    if (x < 0 || x >= W || y < 0 || y >= Hh) continue;
    const v = ras[y * W + x];
    if (!(v > -1e30)) continue;
    const w = (1 - Math.abs(fx - x)) * (1 - Math.abs(fy - y));
    s += v * w; ws += w;
  }
  if (ws > 0) return s / ws;
  // 海岸：向外 2 像素找最近有效像素
  const cx = Math.round(fx), cy = Math.round(fy);
  for (let rr = 1; rr <= 2; rr++) {
    let s2 = 0, n2 = 0;
    for (let dy = -rr; dy <= rr; dy++) for (let dx = -rr; dx <= rr; dx++) {
      const x = cx + dx, y = cy + dy; if (x < 0 || x >= W || y < 0 || y >= Hh) continue;
      const v = ras[y * W + x]; if (v > -1e30) { s2 += v; n2++; }
    }
    if (n2) return s2 / n2;
  }
  return null;
}
const WC = path.join(RAW, 'worldclim');
const tavg = [], prec = [], tmin1 = [], tmax7 = [];
for (let m = 1; m <= 12; m++) {
  const mm = String(m).padStart(2, '0');
  const T = await readWcTif(path.join(WC, `wc2.1_10m_tavg_${mm}.tif`));
  tavg.push(H.map((h) => sampleBilinear(T, h.lon, h.lat)));
  const P = await readWcTif(path.join(WC, `wc2.1_10m_prec_${mm}.tif`));
  prec.push(H.map((h) => sampleBilinear(P, h.lon, h.lat)));
}
const bio = {};
for (const b of [1, 5, 6, 12, 15]) bio[b] = H.map(((R) => (h) => sampleBilinear(R, h.lon, h.lat))(await readWcTif(path.join(WC, `wc2.1_10m_bio_${b}.tif`))));
log('worldclim sampled');

function koppen(T, P) {
  if (T.some((v) => v == null) || P.some((v) => v == null)) return null;
  const MAT = T.reduce((a, b) => a + b, 0) / 12, MAP = P.reduce((a, b) => a + b, 0);
  const Thot = Math.max(...T), Tcold = Math.min(...T);
  const sumIdx = [3, 4, 5, 6, 7, 8], winIdx = [9, 10, 11, 0, 1, 2]; // 北半球：夏 = 4–9 月
  const Ps = sumIdx.map((k) => P[k]), Pw = winIdx.map((k) => P[k]);
  const Psum = Ps.reduce((a, b) => a + b, 0), Pwin = Pw.reduce((a, b) => a + b, 0);
  const Psdry = Math.min(...Ps), Pswet = Math.max(...Ps), Pwdry = Math.min(...Pw), Pwwet = Math.max(...Pw), Pdry = Math.min(...P);
  const Pth = Pwin >= 0.7 * MAP ? 2 * MAT : Psum >= 0.7 * MAP ? 2 * MAT + 28 : 2 * MAT + 14;
  if (Thot <= 10) return Thot > 0 ? 'ET' : 'EF';
  if (MAP < 10 * Pth) return (MAP < 5 * Pth ? 'BW' : 'BS') + (MAT >= 18 ? 'h' : 'k');
  if (Tcold >= 18) return Pdry >= 60 ? 'Af' : Pdry >= 100 - MAP / 25 ? 'Am' : 'Aw';
  const second = (Psdry < 40 && Psdry < Pwwet / 3) ? 's' : (Pwdry < Pswet / 10) ? 'w' : 'f';
  const n10 = T.filter((v) => v >= 10).length;
  let third = Thot >= 22 ? 'a' : n10 >= 4 ? 'b' : 'c';
  if (Tcold > 0) return 'C' + second + third;
  if (third === 'c' && Tcold < -38) third = 'd';
  return 'D' + second + third;
}
const KOPPEN_ZH = { Af: '热带雨林', Am: '热带季风', Aw: '热带草原', BWh: '热沙漠', BWk: '冷沙漠', BSh: '热草原', BSk: '冷草原（半干旱）', Cfa: '亚热带湿润', Cfb: '温带海洋性', Cfc: '亚寒带海洋性', Cwa: '亚热带季风（冬干）', Cwb: '亚热带高原（冬干）', Cwc: '亚寒带高原（冬干）', Csa: '地中海式', Csb: '温夏地中海式', Csc: '冷夏地中海式', Dfa: '湿润大陆性（热夏）', Dfb: '湿润大陆性（暖夏）', Dfc: '亚寒带', Dfd: '极寒亚寒带', Dwa: '季风大陆性（热夏）', Dwb: '季风大陆性（暖夏）', Dwc: '亚寒带季风', Dwd: '极寒亚寒带季风', Dsa: '大陆地中海式（热夏）', Dsb: '大陆地中海式（暖夏）', Dsc: '大陆地中海式（冷夏）', Dsd: '大陆地中海式（极寒）', ET: '苔原/高山苔原', EF: '冰原' };
const kop = H.map((h, i) => koppen(tavg.map((m) => m[i]), prec.map((m) => m[i])));
const MAPa = H.map((h, i) => (prec.some((m) => m[i] == null) ? null : prec.reduce((a, m) => a + m[i], 0)));
const MATa = bio[1];
const deMartonne = H.map((h, i) => (MAPa[i] == null || MATa[i] == null ? null : MAPa[i] / (MATa[i] + 10 > 1 ? MATa[i] + 10 : 1)));
const dryMonths = H.map((h, i) => (tavg[0][i] == null ? null : tavg.reduce((a, m, k) => a + (prec[k][i] < 2 * m[i] ? 1 : 0), 0))); // Gaussen：P < 2T
sources.push({ name: 'WorldClim 2.1 10′ 月均温 tavg、月降水 prec、bioclim（1970–2000 常年值）', publisher: 'WorldClim (Fick & Hijmans 2017)', url: 'https://www.worldclim.org/data/worldclim21.html', license: 'CC BY-SA 4.0（见网站使用说明）', retrieved: TODAY });
const R3 = (a) => roundArr(a, 3);
hex.tAnn = { label: '年均气温', unit: '°C', desc: 'WorldClim 2.1 BIO1，格中心双线性插值', values: R3(MATa) };
hex.tJan = { label: '1 月均温', unit: '°C', desc: 'WorldClim 2.1 tavg 1 月', values: R3(tavg[0]) };
hex.tJul = { label: '7 月均温', unit: '°C', desc: 'WorldClim 2.1 tavg 7 月', values: R3(tavg[6]) };
hex.tMaxHot = { label: '最热月平均最高温', unit: '°C', desc: 'WorldClim 2.1 BIO5', values: R3(bio[5]) };
hex.tMinCold = { label: '最冷月平均最低温', unit: '°C', desc: 'WorldClim 2.1 BIO6', values: R3(bio[6]) };
hex.precip = { label: '年降水量', unit: 'mm', desc: 'WorldClim 2.1 BIO12', values: R3(bio[12]) };
hex.precipSeason = { label: '降水季节性', unit: 'CV%', desc: 'WorldClim 2.1 BIO15（月降水变异系数），越大越集中于雨季', values: R3(bio[15]) };
hex.precipSummerShare = { label: '夏半年降水占比', unit: '比例', desc: '4–9 月降水 / 全年（WorldClim prec）', values: roundArr(H.map((h, i) => (MAPa[i] ? [3, 4, 5, 6, 7, 8].reduce((a, k) => a + prec[k][i], 0) / MAPa[i] : null)), 3) };
hex.aridity = { label: '干燥度（De Martonne 指数）', unit: '', desc: 'P/(T+10)，P 年降水 mm、T 年均温 °C；<10 干旱，10–20 半干旱，20–30 半湿润，>30 湿润', values: R3(deMartonne) };
hex.dryMonths = { label: '干旱月数（Gaussen）', unit: '月', desc: '月降水 < 2×月均温 的月份数（WorldClim）', values: dryMonths };
hex.koppen = { label: '柯本气候类型', unit: '', desc: '由 WorldClim 月均温/月降水按 Köppen–Geiger（Peel 2007 / Beck 2018 规则，C/D 以 0°C 分界）计算', values: kop };
// 中文名见 layer.civ.koppenZh（为控制体积不再逐格重复）

// =====================================================================
// 5. 洪水（JRC GloFAS 河流洪水 RP100 分级版）
// =====================================================================
const flCnt = new Float64Array(N), flAny = new Float64Array(N), flDeep = new Float64Array(N), flRaw = new Float64Array(N), flSpur = new Float64Array(N);
let spurTiles = 0;
{
  const dir = path.join(RAW, 'jrc_rp100');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('_reclass.tif')) : [];
  const B = 8; // 8×8 像素块 ≈ 720 m
  for (const f of files) {
    const t = await fromFile(path.join(dir, f));
    const im = await t.getImage();
    const W = im.getWidth(), Hh = im.getHeight();
    const [x0, y0, x1, y1] = im.getBoundingBox();
    const [ras] = await im.readRasters();
    const dx = (x1 - x0) / W, dy = (y1 - y0) / Hh;
    // Spurious_Depths 掩膜（同一瓦片网格；值 1 = 小河道 >10 m 可疑深水 + 2 km 缓冲）
    let spur = null;
    const sf = path.join(RAW, 'jrc_spurious', f.split('_RP100')[0] + '_spurious_depth_areas.tif');
    if (fs.existsSync(sf)) {
      const st = await fromFile(sf); const sim = await st.getImage();
      if (sim.getWidth() === W && sim.getHeight() === Hh) { [spur] = await sim.readRasters(); spurTiles++; }
      else log('spurious tile size mismatch', sf);
    }
    let anyHit = 0;
    for (let by = 0; by < Hh; by += B) {
      const lat = y1 - (by + B / 2) * dy;
      for (let bx = 0; bx < W; bx += B) {
        const lon = x0 + (bx + B / 2) * dx;
        const hi = hexAt(lon, lat);
        if (hi < 0) continue;
        let n = 0, a = 0, d = 0, ar = 0, sp = 0;
        for (let yy = by; yy < Math.min(by + B, Hh); yy++) {
          const row = yy * W;
          for (let xx = bx; xx < Math.min(bx + B, W); xx++) {
            const v = ras[row + xx]; n++;
            if (v >= 1 && v <= 4) {
              ar++;
              if (spur && spur[row + xx] === 1) { sp++; continue; } // 可疑深水区：不计入淹没
              a++; if (v >= 2) d++;
            }
          }
        }
        flCnt[hi] += n; flAny[hi] += a; flDeep[hi] += d; flRaw[hi] += ar; flSpur[hi] += sp; anyHit++;
      }
    }
    log('jrc', f, anyHit, spur ? 'masked' : 'no-mask');
  }
  log('jrc spurious masks applied', spurTiles, 'of', files.length);
  if (files.length) sources.push({ name: 'Global river flood hazard maps v2.1.2（GloFAS / LISFLOOD-FP），百年一遇（RP100）分级淹没水深，3″', publisher: 'European Commission JRC / Copernicus Emergency Management Service', url: 'https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/', license: 'CC BY 4.0（JRC Open Data）', retrieved: TODAY });
  if (spurTiles) sources.push({ name: 'GloFAS flood hazard v2.1.2 Spurious_Depths 掩膜（小河道 >10 m 可疑水深 + 2 km 缓冲）', publisher: 'European Commission JRC / CEMS', url: 'https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/Spurious_Depths/', license: 'CC BY 4.0（JRC Open Data）', retrieved: TODAY });
}
// 网格中心落在瓦片覆盖范围外（海洋）的像素块不存在 → 用 land 比例修正分母：只要 hex 被采样到就按采样像素计算
hex.floodFrac100 = { label: '百年一遇洪水淹没比例', unit: '比例', desc: 'JRC GloFAS RP100：本格内被模拟淹没（水深 > 0，不含永久水体）的像素比例；已剔除 JRC Spurious_Depths 掩膜内的淹没像素（不计为淹没，仍计入分母）；只含河流洪水，不含风暴潮/内涝；假设无堤防', values: roundArr(Array.from(flCnt, (n, i) => (n > 0 ? flAny[i] / n : null)), 3) };
hex.floodFrac100Unmasked = { label: '百年一遇淹没比例（未掩膜）', unit: '比例', desc: 'JRC GloFAS RP100 原始淹没像素比例（不剔除 Spurious_Depths）', values: roundArr(Array.from(flCnt, (n, i) => (n > 0 ? flRaw[i] / n : null)), 3) };
hex.floodSpuriousFrac = { label: '可疑洪水深度像素比例', unit: '比例', desc: 'JRC Spurious_Depths 掩膜内且被模拟淹没的像素占本格像素的比例', values: roundArr(Array.from(flCnt, (n, i) => (n > 0 ? flSpur[i] / n : null)), 3) };
hex.floodDeepFrac100 = { label: '百年一遇深水（≥1 m）比例', unit: '比例', desc: 'JRC GloFAS RP100：水深 ≥ 1 m 的像素比例（同样剔除掩膜内像素）', values: roundArr(Array.from(flCnt, (n, i) => (n > 0 ? flDeep[i] / n : null)), 3) };

// =====================================================================
// 6. PM2.5（ChinaHighPM2.5 年均 1 km）
// =====================================================================
const pm = {};
{
  const { readNcGrid } = await import('./hazards-nc.mjs');
  for (const y of PM_YEARS) {
    const f = path.join(RAW, 'chap', `CHAP_PM2.5_Y1K_${y}_V4.nc`);
    if (!fs.existsSync(f)) continue;
    const g = await readNcGrid(f);
    if (!g) continue;
    // 按格内像素平均（每 2 个像素取 1 个 ≈ 2 km）
    const s = new Float64Array(N), n = new Float64Array(N);
    const { lon, lat, data, W, Hh, fill, scale = 1, offset = 0 } = g;
    for (let yy = 0; yy < Hh; yy += 2) for (let xx = 0; xx < W; xx += 2) {
      const v = data[yy * W + xx];
      if (v == null || v === fill || !(v > -1e30) || Number.isNaN(v)) continue;
      const val = v * scale + offset;
      if (!(val >= 0 && val < 1000)) continue;
      const hi = hexAt(lon[xx], lat[yy]);
      if (hi < 0) continue;
      s[hi] += val; n[hi]++;
    }
    pm[y] = Array.from(s, (v, i) => (n[i] > 0 ? v / n[i] : null));
    log('pm', y, 'hexes', pm[y].filter((v) => v != null).length);
  }
  if (Object.keys(pm).length) sources.push({ name: `ChinaHighPM2.5 年均 1 km（CHAP V4，${PM_YEARS.join('/')}）`, publisher: 'Wei Jing 等，CHAP 数据集（Zenodo 10.5281/zenodo.6398971）', url: 'https://zenodo.org/records/6398971', license: 'CC BY 4.0', retrieved: TODAY });
}
for (const y of PM_YEARS) if (pm[y]) hex['pm25_' + y] = { label: `PM2.5 年均浓度 ${y}`, unit: 'μg/m³', desc: `ChinaHighPM2.5 ${y} 年均（1 km 像素在格内的平均）；仅覆盖中国（含港澳台）`, values: roundArr(pm[y], 3) };
if (pm[2013] && pm[2021]) hex.pm25Change = { label: 'PM2.5 变化 2013→2021', unit: '%', desc: '(2021 − 2013) / 2013', values: roundArr(pm[2021].map((v, i) => (v != null && pm[2013][i] ? (v / pm[2013][i] - 1) * 100 : null)), 3) };

// =====================================================================
// 7. 滑坡易发性（NASA，1 km，类别 1–5）
// =====================================================================
const lsMean = new Array(N).fill(null), lsHigh = new Array(N).fill(null);
{
  const f = path.join(RAW, 'landslide', 'global-landslide-susceptibility-map-2-27-23.tif');
  if (fs.existsSync(f)) {
    const t = await fromFile(f);
    const im = await t.getImage();
    const W = im.getWidth(), Hh = im.getHeight();
    const [gx0, gy0, gx1, gy1] = im.getBoundingBox();
    const dx = (gx1 - gx0) / W, dy = (gy1 - gy0) / Hh;
    const c0 = Math.max(0, Math.floor((70 - gx0) / dx)), c1 = Math.min(W, Math.ceil((138 - gx0) / dx));
    const r0 = Math.max(0, Math.floor((gy1 - 56) / dy)), r1 = Math.min(Hh, Math.ceil((gy1 - 14) / dy));
    const [ras] = await im.readRasters({ window: [c0, r0, c1, r1] });
    const w = c1 - c0;
    const s = new Float64Array(N), n = new Float64Array(N), hi4 = new Float64Array(N);
    const hist = {};
    for (let yy = r0; yy < r1; yy++) {
      const lat = gy1 - (yy + 0.5) * dy;
      for (let xx = c0; xx < c1; xx++) {
        const v = ras[(yy - r0) * w + (xx - c0)];
        hist[v] = (hist[v] || 0) + 1;
        if (!(v >= 1 && v <= 5)) continue;
        const hi = hexAt(gx0 + (xx + 0.5) * dx, lat);
        if (hi < 0 || !H[hi].land) continue;
        s[hi] += v; n[hi]++; if (v >= 4) hi4[hi]++;
      }
    }
    log('landslide hist', JSON.stringify(hist));
    for (let i = 0; i < N; i++) if (n[i] > 0) { lsMean[i] = s[i] / n[i]; lsHigh[i] = hi4[i] / n[i]; }
    sources.push({ name: 'Global Landslide Susceptibility Map（1 km，5 级）', publisher: 'NASA GSFC (Stanley & Kirschbaum 2017)', url: 'https://gpm.nasa.gov/landslides/data.html', license: 'NASA 开放数据（公共领域，需引用）', retrieved: TODAY });
  }
}
hex.landslideSusc = { label: '滑坡易发性（均值）', unit: '1–5', desc: 'NASA 全球滑坡易发性（1 very low … 5 very high）在格内 1 km 像素的平均', values: roundArr(lsMean, 3) };
hex.landslideHighFrac = { label: '滑坡高/极高易发比例', unit: '比例', desc: 'NASA 易发性 ≥ 4 的像素比例', values: roundArr(lsHigh, 3) };

// =====================================================================
// 8. 火山（Smithsonian GVP 全新世火山）
// =====================================================================
{
  const f = path.join(RAW, 'gvp_holocene.json');
  if (fs.existsSync(f)) {
    const gj = JSON.parse(fs.readFileSync(f, 'utf8'));
    let n = 0;
    for (const ft of gj.features) {
      const p = ft.properties || {};
      const [lon, lat] = ft.geometry?.coordinates || [];
      if (!Number.isFinite(lon)) continue;
      const hi = hexAt(lon, lat);
      if (hi < 0) continue;
      const ctry = p.Country || '';
      const inChina = /China|Taiwan/i.test(ctry) ? (ctry.includes('-') ? H[hi].land >= 0.5 : true) : false; // 跨境（如 China-North Korea）按格内陆地份额
      if (!(H[hi].land > 0) && !/China|Taiwan/i.test(p.Country || '')) continue;
      points.push({ kind: 'volcano', name: p.Volcano_Name, lon, lat, hex: hi, props: { country: p.Country, type: p.Primary_Volcano_Type, lastEruption: p.Last_Eruption_Year ?? null, elevationM: p.Elevation ?? null, gvpNumber: p.Volcano_Number, inChina } });
      n++;
    }
    log('volcanoes', n);
    sources.push({ name: 'Volcanoes of the World v5（全新世火山，WFS）', publisher: 'Smithsonian Institution Global Volcanism Program', url: 'https://volcano.si.edu/', license: '免费使用，需引用 Global Volcanism Program (2024)', retrieved: TODAY });
  }
}

// =====================================================================
// 9. 综合风险指数（0–1）与《文明》灾害映射
// =====================================================================
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const quakeRisk = H.map((h, i) => {
  const m = eqMax50[i];
  const a = m == null ? 0 : clamp01((m - 5) / 3);            // M5→0, M8→1
  const b = clamp01(Math.log10(1 + eqCount50[i]) / 2);        // 100 次 → 1
  if (!faultCovered[i]) return +((0.5 * a + 0.3 * b) / 0.8).toFixed(3); // 无断层目录：只用地震目录，权重重新归一
  const c = clamp01(faultSlip[i] == null ? 0 : faultSlip[i] / 10); // 10 mm/a → 1
  return +(0.5 * a + 0.3 * b + 0.2 * c).toFixed(3);
});
const tyRisk = H.map((h, i) => +clamp01(0.6 * clamp01(tcPass[i] / tcYears / 3) + 0.4 * clamp01(((tcMaxWind[i] ?? 34) - 34) / (140 - 34))).toFixed(3));
// 极干旱内流盆地（如罗布泊）里 GloFAS 的“淹没”多为 DEM 洼地伪影 → 按年降水 200 mm 线性折减
const floodRisk = H.map((h, i) => { const f = hex.floodFrac100.values[i]; return f == null ? null : +(clamp01(f / 0.5) * clamp01((bio[12][i] ?? 0) / 200)).toFixed(3); });
// 驼峰形：半干旱（干燥度≈10）最高；极端沙漠本就无农业，取 0.5
const droughtRisk = H.map((h, i) => { const d = deMartonne[i]; if (d == null) return null; return +(d >= 10 ? clamp01((30 - d) / 20) : 0.5 + 0.05 * Math.max(0, d)).toFixed(3); });
const landslideRisk = H.map((h, i) => (lsMean[i] == null ? null : +clamp01((lsMean[i] - 1) / 3).toFixed(3)));
// 沙尘暴代理：干旱 × 冬春大风区无风速数据，这里只用干燥度 + 夏半年降水比较低；直接以 BW/BS 气候 + 干燥度给出
const dustRisk = H.map((h, i) => { const k = kop[i]; if (!k || deMartonne[i] == null) return null; const base = k.startsWith('BW') ? 1 : k.startsWith('BS') ? 0.6 : 0; return +(base * clamp01((20 - deMartonne[i]) / 15)).toFixed(3); });
hex.riskQuake = { label: '地震风险指数', unit: '0–1', desc: '0.5×(50 km 内最大震级 M5→0…M8→1) + 0.3×log10(1+50 km 内 M≥5 次数)/2 + 0.2×断层滑动速率/10 mm/a；GEM 断层目录未覆盖的格（faultCovered=0，华北/山东/东北/华东/华南）只用前两项并除以 0.8 归一', values: quakeRisk };
hex.riskTyphoon = { label: '台风风险指数', unit: '0–1', desc: '0.6×(年均影响次数/3) + 0.4×(最大风速 34→140 kt 线性)', values: tyRisk };
hex.riskFlood = { label: '洪水风险指数', unit: '0–1', desc: '百年一遇淹没比例 / 0.5（截断到 1）× min(1, 年降水/200 mm)（抑制极干旱洼地伪影）', values: floodRisk };
hex.riskDrought = { label: '干旱风险指数', unit: '0–1', desc: 'De Martonne 干燥度 d：d≥10 时 (30−d)/20（截断），d<10（沙漠）时 0.5+0.05d', values: droughtRisk };
hex.riskLandslide = { label: '滑坡风险指数', unit: '0–1', desc: '(NASA 易发性均值 − 1) / 3', values: landslideRisk };
hex.riskDust = { label: '沙尘暴源区指数（代理）', unit: '0–1', desc: '柯本 BW=1 / BS=0.6 × (20 − 干燥度)/15；无观测沙尘数据，仅为气候代理', values: dustRisk };
const RISK_KEYS = [['quake', quakeRisk], ['typhoon', tyRisk], ['flood', floodRisk], ['drought', droughtRisk], ['landslide', landslideRisk], ['dust', dustRisk]];
const RISK_ZH = { quake: '地震', typhoon: '台风', flood: '洪水', drought: '干旱', landslide: '滑坡', dust: '沙尘' };
hex.riskMain = { label: '主要灾害', unit: '', desc: '六项风险指数中最高者（最高值 < 0.25 记为 null）', values: H.map((h, i) => { let best = null, bv = 0.25; for (const [k, a] of RISK_KEYS) if (a[i] != null && a[i] > bv) { bv = a[i]; best = k; } return best; }) };
hex.riskTotal = { label: '综合灾害指数', unit: '0–1', desc: '六项风险指数折半后的“概率并”：1 − Π(1 − r/2)；单项满分 → 0.5，多灾叠加趋近 1', values: H.map((h, i) => +(1 - RISK_KEYS.reduce((p, [, a]) => p * (1 - (a[i] ?? 0) / 2), 1)).toFixed(3)) };

// 只对中国陆地格及外围保留数值；外围（land==0）保留气候/台风/地震（作为视觉背景），PM2.5 与滑坡本来就只算陆地
// =====================================================================
// 10. 县/市/省 表格
// =====================================================================
let popW = null;
try {
  const P = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/layers/population.json'), 'utf8'));
  popW = P.hex.pop.values.map((v) => (v > 0 ? v : 0));
} catch { popW = null; }

const counties = C.byAdcode;
function countyAgg(values, { weights = null, mode = 'mean' } = {}) {
  const out = {};
  for (const [ad, u] of Object.entries(counties)) {
    if (!u.hexes?.length) continue;
    let s = 0, ws = 0, mx = null;
    const cat = {};
    for (const { hex: hi, w } of u.hexes) {
      const v = values[hi]; if (v == null) continue;
      const ww = weights ? weights[hi] * w : w;
      if (mode === 'max') { if (mx == null || v > mx) mx = v; continue; }
      if (mode === 'mode') { cat[v] = (cat[v] || 0) + w; continue; }
      s += v * ww; ws += ww;
    }
    if (mode === 'max') { if (mx != null) out[ad] = mx; }
    else if (mode === 'mode') { const e = Object.entries(cat).sort((a, b) => b[1] - a[1])[0]; if (e) out[ad] = e[0]; }
    else if (ws > 0) out[ad] = +(s / ws).toPrecision(4);
    else if (weights) { // 权重全为 0 时退回面积权重
      let s2 = 0, w2 = 0; for (const { hex: hi, w } of u.hexes) { const v = values[hi]; if (v != null) { s2 += v * w; w2 += w; } }
      if (w2 > 0) out[ad] = +(s2 / w2).toPrecision(4);
    }
  }
  return out;
}
// 地级/省级：县级面积（或人口）加权平均；max 取最大
function rollup(countyVals, key, { mode = 'mean', weightFn = null } = {}) {
  const acc = {};
  for (const [ad, v] of Object.entries(countyVals)) {
    const u = counties[ad]; if (!u || v == null) continue;
    const k = key === 'city' ? u.city : u.prov;
    const w = weightFn ? weightFn(ad) : u.areaKm2 || 1;
    const a = acc[k] || (acc[k] = { s: 0, w: 0, mx: null });
    if (mode === 'max') { if (a.mx == null || v > a.mx) a.mx = v; }
    else if (mode === 'sum') { a.s += v; a.w = 1; }
    else { a.s += v * w; a.w += w; }
  }
  const out = {};
  for (const [k, a] of Object.entries(acc)) out[k] = mode === 'max' ? a.mx : a.w > 0 ? +(a.s / a.w).toPrecision(4) : null;
  return out;
}
const countyPop = {};
if (popW) for (const [ad, u] of Object.entries(counties)) { let s = 0; for (const { hex: hi, w } of u.hexes || []) s += popW[hi] * w; countyPop[ad] = s; }
// 注：u.hexes 的 w 是“县面积在各格的份额”，乘以格人口只是近似；仅用作加权

// 县内震中数 / 最大震级（按震中所在县：取震中所在格的主县 hex.county）
const eqCountyN = {}, eqCountyMax = {}, eqCountyN6 = {};
for (const e of quakes) {
  if (e.hex < 0 || !H[e.hex].land) continue;
  const ad = H[e.hex].county; if (!ad) continue;
  eqCountyN[ad] = (eqCountyN[ad] || 0) + 1;
  if (e.mag >= 6) eqCountyN6[ad] = (eqCountyN6[ad] || 0) + 1;
  if (eqCountyMax[ad] == null || e.mag > eqCountyMax[ad]) eqCountyMax[ad] = e.mag;
}
for (const ad of Object.keys(counties)) if (counties[ad].hexes?.length) { eqCountyN[ad] ??= 0; eqCountyN6[ad] ??= 0; }

const countyCols = {
  eqEpicenters: { label: '县内震中数（M≥5，1900–）', unit: '次', desc: 'USGS ComCat；按震中所在格的主县归属', values: eqCountyN },
  eqEpicenters6: { label: '县内 M≥6 震中数', unit: '次', desc: '同上，M≥6', values: eqCountyN6 },
  eqMaxMagIn: { label: '县内最大震级', unit: 'M', desc: '同上', values: eqCountyMax },
  eqMaxMag50: { label: '50 km 内最大震级', unit: 'M', desc: '县域各格 eqMaxMag 的最大值', values: countyAgg(eqMax50, { mode: 'max' }) },
  faultKm: { label: '活动断层长度', unit: 'km', desc: 'GEM：县域所覆盖格的断层长度 × 面积份额之和（近似）；县域一半以上面积在 GEM 目录覆盖外时为 null', values: (() => { const o = {}; for (const [ad, u] of Object.entries(counties)) { if (!u.hexes?.length) continue; let s = 0, cw = 0, tw = 0; for (const { hex: hi, w } of u.hexes) { s += faultKm[hi] * (w * u.areaKm2 / G.hexAreaKm2); tw += w; if (faultCovered[hi]) cw += w; } if (cw >= 0.5 * tw) o[ad] = +s.toPrecision(3); } return o; })() },
  tcPerYear: { label: '年均台风影响次数', unit: '次/年', desc: 'IBTrACS：格 tcPerYear 的面积加权平均', values: countyAgg(hex.tcPerYear.values) },
  tcMaxWind: { label: '最大台风风速', unit: 'm/s', desc: 'IBTrACS：县域各格最大', values: countyAgg(hex.tcMaxWind.values, { mode: 'max' }) },
  tAnn: { label: '年均气温', unit: '°C', desc: 'WorldClim BIO1 面积加权（10′ 栅格；山地县会被高海拔部分拉低，城镇气候看 tAnnPop）', values: countyAgg(MATa) },
  tJan: { label: '1 月均温', unit: '°C', desc: 'WorldClim', values: countyAgg(tavg[0]) },
  tJul: { label: '7 月均温', unit: '°C', desc: 'WorldClim', values: countyAgg(tavg[6]) },
  tMaxHot: { label: '最热月平均最高温', unit: '°C', desc: 'WorldClim BIO5', values: countyAgg(bio[5]) },
  tMinCold: { label: '最冷月平均最低温', unit: '°C', desc: 'WorldClim BIO6', values: countyAgg(bio[6]) },
  tAnnPop: { label: '年均气温（人口加权）', unit: '°C', desc: 'WorldClim BIO1，县内格按人口加权：接近城镇/河谷所在处的气候（面积加权值会被山地拉低，如吐鲁番、拉萨）', values: countyAgg(MATa, { weights: popW }) },
  tJanPop: { label: '1 月均温（人口加权）', unit: '°C', desc: 'WorldClim tavg 1 月，县内格按人口加权', values: countyAgg(tavg[0], { weights: popW }) },
  tJulPop: { label: '7 月均温（人口加权）', unit: '°C', desc: 'WorldClim tavg 7 月，县内格按人口加权', values: countyAgg(tavg[6], { weights: popW }) },
  tMaxHotPop: { label: '最热月平均最高温（人口加权）', unit: '°C', desc: 'WorldClim BIO5，县内格按人口加权', values: countyAgg(bio[5], { weights: popW }) },
  precip: { label: '年降水量', unit: 'mm', desc: 'WorldClim BIO12', values: countyAgg(bio[12]) },
  aridity: { label: '干燥度（De Martonne）', unit: '', desc: 'WorldClim', values: countyAgg(deMartonne) },
  koppen: { label: '柯本气候类型（主）', unit: '', desc: '县域面积最大的柯本类型', values: countyAgg(kop, { mode: 'mode' }) },
  floodFrac100: { label: '百年一遇洪水淹没比例', unit: '比例', desc: 'JRC RP100', values: countyAgg(hex.floodFrac100.values) },
  landslideSusc: { label: '滑坡易发性', unit: '1–5', desc: 'NASA', values: countyAgg(lsMean) },
  riskTotal: { label: '综合灾害指数', unit: '0–1', desc: '格 riskTotal 面积加权', values: countyAgg(hex.riskTotal.values) },
};
for (const y of PM_YEARS) if (pm[y]) countyCols['pm25_' + y] = { label: `PM2.5 年均 ${y}（人口加权）`, unit: 'μg/m³', desc: 'ChinaHighPM2.5；县内格按人口（population 图层）加权，无人口时按面积', values: countyAgg(pm[y], { weights: popW }) };

const roll = (key) => {
  const o = {};
  const popWeight = (ad) => countyPop[ad] || 0.001;
  for (const [k, col] of Object.entries(countyCols)) {
    if (k === 'koppen') continue;
    const mode = /^eqEpicenters|^faultKm/.test(k) ? 'sum' : /Max/.test(k) && !/Pop$/.test(k) ? 'max' : 'mean';
    o[k] = { ...col, desc: col.desc + (mode === 'sum' ? '（县值求和）' : mode === 'max' ? '（县值最大）' : k.startsWith('pm25') || /Pop$/.test(k) ? '（县值按人口加权）' : '（县值按面积加权）'), values: rollup(col.values, key, { mode, weightFn: (k.startsWith('pm25') || /Pop$/.test(k)) && popW ? popWeight : null }) };
  }
  return o;
};
const cityCols = roll('city'), provCols = roll('province');
// faultKm 汇总：县值（覆盖外为 null）求和只在单元一半以上面积有县值时给出，否则 null（避免河北/山东等被当成“无断层”）
for (const [key, cols] of [['city', cityCols], ['province', provCols]]) {
  const tot = {}, ok = {};
  for (const [ad, u] of Object.entries(counties)) { if (!u.hexes?.length) continue; const k = key === 'city' ? u.city : u.prov; tot[k] = (tot[k] || 0) + (u.areaKm2 || 0); if (countyCols.faultKm.values[ad] != null) ok[k] = (ok[k] || 0) + (u.areaKm2 || 0); }
  const v = cols.faultKm.values;
  for (const k of Object.keys(v)) if (!((ok[k] || 0) >= 0.5 * (tot[k] || 0))) delete v[k];
  cols.faultKm.desc += '；单元一半以上面积不在 GEM 目录覆盖内时为 null';
}

// =====================================================================
// 11. 写出
// =====================================================================
const layer = {
  id: 'hazards',
  title: '灾害与气候',
  year: `地震 1900–${new Date().getUTCFullYear()} / 台风 ${TC_START}–${tcLastSeason} / 气候 1970–2000 / PM2.5 ${PM_YEARS.join('、')}`,
  sources,
  hex,
  county: countyCols,
  city: cityCols,
  province: provCols,
  points,
  civ: {
    lenses: {
      disasters: ['riskTotal', 'riskMain', 'riskQuake', 'riskTyphoon', 'riskFlood', 'riskDrought', 'riskLandslide', 'riskDust', 'eqMaxMag', 'tcPasses', 'floodFrac100', 'landslideSusc', 'faultKm'],
      climate: ['koppen', 'tAnn', 'tJan', 'tJul', 'precip', 'aridity', 'pm25_2021'],
    },
    disasters: {
      earthquake: { field: 'riskQuake', note: '每回合概率 ∝ riskQuake；震级抽样参考 eqMaxMag；断层格（faultKm>0）破坏城区/奇观' },
      typhoon: { field: 'riskTyphoon', note: '沿海台风季：tcPerYear 为每年触发期望；破坏改良设施，但给沿海格 +1 食物（降水）' },
      flood: { field: 'riskFlood', note: '类似《文明6》洪水：floodFrac100 高的河谷格会被淹没，损失改良但留下 +1 食物（冲积平原）' },
      drought: { field: 'riskDrought', note: '干旱：降低农田产出；aridity < 10 的格不能建农场除非有水源' },
      landslide: { field: 'riskLandslide', note: '山地格建设/道路被毁概率' },
      dust: { field: 'riskDust', note: '沙尘暴：BW/BS 源区，冬春向下风向（东/东南）扩散降低宜居度' },
    },
    amenity: { field: 'pm25_2021', note: 'PM2.5 > 35 μg/m³（国标二级）-1 宜居，> 75 -2；<15 +1' },
    koppenZh: KOPPEN_ZH,
    terrain: { field: 'koppen', note: 'EF/ET→雪地/苔原；BW→沙漠；BS→平原（草原）；A→雨林地貌；Cfa/Cwa→草地' },
  },
};
const file = writeLayer('hazards', layer);
log('wrote', file, (fs.statSync(file).size / 1e6).toFixed(2), 'MB', 'points', points.length);
