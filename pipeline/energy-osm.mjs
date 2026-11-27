// 能源领域 · OSM 抽取：从 Geofabrik 中国全量 PBF 抽出能源相关要素
//   power=plant；power=generator + generator:source=wind（只计风机个数）；
//   resource=coal/oil/gas/petroleum/uranium；industrial=mine/oil/gas/petroleum/wellsite；
//   man_made=mineshaft/adit/petroleum_well/pumpjack；名称含 煤矿/煤业/露天矿/煤田/油田/气田/采油/采气/油矿/铀矿 的任意要素。
// 节点取坐标；way 取前 64 个节点均值作中心；relation（多为多边形电厂/矿区）取成员 way 的节点均值。
// 输入：PBF（优先 ENERGY_PBF，其次交通领域已下载的 raw/transport/china-latest.osm.pbf（只读），都没有时下载到 raw/energy/）。
//       来源 https://download.geofabrik.de/asia/china/ （ODbL 1.0）
// 输出：raw/energy/osm_energy.ndjson（第 1 行元数据，之后每行一个要素）
// 为什么不用 Overpass：2026-11 公共实例普遍拥塞，整国查询 504，分块查询约 20 分钟/块（见 sources/energy.md）。
// 解析器是纯 Node 的最小 PBF 实现，结构参考 pipeline/religion-osm.mjs（复制而非引用，避免跨领域耦合），另加 relation 支持。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/energy');
fs.mkdirSync(RAW, { recursive: true });
const PBF_URL = 'https://download.geofabrik.de/asia/china/china-latest.osm.pbf';
const CANDIDATES = [process.env.ENERGY_PBF, path.join(RAW, 'china-latest.osm.pbf'), path.join(ROOT, 'raw/transport/china-latest.osm.pbf')].filter(Boolean);
const OUT = path.join(RAW, 'osm_energy.ndjson');

async function ensurePbf() {
  for (const p of CANDIDATES) if (fs.existsSync(p) && fs.statSync(p).size > 1e9) return p;
  const dst = path.join(RAW, 'china-latest.osm.pbf');
  console.log('下载', PBF_URL);
  const res = await fetch(PBF_URL, { headers: { 'User-Agent': 'chinaciv-research/0.1' } });
  if (!res.ok) throw new Error('PBF 下载失败 ' + res.status);
  const ws = fs.createWriteStream(dst + '.part');
  for await (const chunk of res.body) ws.write(chunk);
  await new Promise((r) => ws.end(r));
  fs.renameSync(dst + '.part', dst);
  return dst;
}

// ---------- protobuf ----------
let B = null, P = 0;
function varint() {
  let b = B[P++];
  if (b < 128) return b;
  let v = b & 127, m = 128;
  for (;;) { b = B[P++]; v += (b & 127) * m; if (b < 128) return v; m *= 128; }
}
function zz(n) { return n % 2 === 1 ? -(n + 1) / 2 : n / 2; }
function skip(wt) {
  if (wt === 0) varint(); else if (wt === 2) { const l = varint(); P += l; } else if (wt === 1) P += 8; else if (wt === 5) P += 4;
  else throw new Error('wire type ' + wt);
}
function* blobs(f, onlyOffsets = null) {
  const size = fs.fstatSync(f).size; const hdrLen = Buffer.alloc(4); let off = 0;
  const offs = onlyOffsets ? onlyOffsets.slice() : null;
  while (off < size) {
    if (offs) { if (!offs.length) return; off = offs.shift(); }
    fs.readSync(f, hdrLen, 0, 4, off);
    const hl = hdrLen.readUInt32BE(0);
    const hb = Buffer.alloc(hl); fs.readSync(f, hb, 0, hl, off + 4);
    B = hb; P = 0; let type = '', dsize = 0;
    while (P < hl) { const k = varint(), fn = k >>> 3, wt = k & 7;
      if (fn === 1) { const l = varint(); type = hb.toString('utf8', P, P + l); P += l; } else if (fn === 3) dsize = varint(); else skip(wt); }
    const bb = Buffer.alloc(dsize); fs.readSync(f, bb, 0, dsize, off + 4 + hl);
    const start = off; off += 4 + hl + dsize;
    if (type !== 'OSMData') continue;
    B = bb; P = 0; let raw = null, zdata = null;
    while (P < dsize) { const k = varint(), fn = k >>> 3, wt = k & 7;
      if (fn === 1) { const l = varint(); raw = bb.subarray(P, P + l); P += l; }
      else if (fn === 3) { const l = varint(); zdata = bb.subarray(P, P + l); P += l; } else skip(wt); }
    yield { offset: start, data: raw || zlib.inflateSync(zdata) };
  }
}
function parseBlock(buf) {
  B = buf; P = 0; const end = buf.length; let st = null; const groups = []; let gran = 100, latOff = 0, lonOff = 0;
  while (P < end) { const k = varint(), fn = k >>> 3, wt = k & 7;
    if (fn === 1) { const l = varint(); st = [P, P + l]; P += l; } else if (fn === 2) { const l = varint(); groups.push([P, P + l]); P += l; }
    else if (fn === 17) gran = varint(); else if (fn === 19) latOff = zz(varint()); else if (fn === 20) lonOff = zz(varint()); else skip(wt); }
  return { buf, st, groups, gran, latOff, lonOff };
}
function strings(blk) {
  const out = []; const [s, e] = blk.st; B = blk.buf; P = s;
  while (P < e) { const k = varint(); const l = varint(); if ((k >>> 3) === 1) out.push(blk.buf.toString('utf8', P, P + l)); P += l; }
  return out;
}
function groupType(blk, g) { B = blk.buf; P = g[0]; const k = varint(); return k >>> 3; }
function packed(fn) { const out = []; const l = varint(); const e = P + l; while (P < e) out.push(fn()); return out; }

// ---------- 过滤 ----------
const RES = new Set(['coal', 'oil', 'gas', 'petroleum', 'uranium', 'natural_gas', 'oil;gas', 'gas;oil']);
const IND = new Set(['mine', 'oil', 'gas', 'petroleum', 'wellsite', 'oil_well', 'mining']);
const MM = new Set(['mineshaft', 'adit', 'petroleum_well', 'pumpjack', 'oil_well']);
const NAME_RE = /煤矿|煤業|煤业|露天矿|煤田|油田|气田|氣田|采油|采气|油矿|铀矿|鈾礦/;
function isWind(t) { return t.power === 'generator' && /wind/.test(t['generator:source'] || ''); }
function isEnergy(t) {
  if (t.power === 'plant') return true;
  if (t.resource && RES.has(t.resource)) return true;
  if (t.industrial && IND.has(t.industrial)) return true;
  if (t.man_made && MM.has(t.man_made)) return true;
  const n = (t.name || '') + (t['name:zh'] || '');
  return n && NAME_RE.test(n);
}
const KEEP = ['power', 'plant:source', 'plant:method', 'plant:output:electricity', 'plant:type', 'generator:source', 'resource', 'industrial', 'man_made', 'landuse', 'name', 'name:zh', 'name:zh-Hans', 'name:en', 'operator', 'start_date', 'wikidata', 'disused', 'abandoned', 'highway', 'amenity', 'building', 'railway', 'public_transport', 'shop', 'place', 'tourism', 'office', 'military', 'construction', 'proposed', 'disused:power'];
function pick(t) { const o = {}; for (const k of KEEP) if (t[k] != null) o[k] = t[k]; return o; }
const MAX_REFS = 64;

const pbf = await ensurePbf();
const t0 = Date.now();
const f = fs.openSync(pbf, 'r');
const ways = []; const rels = []; const nodeOffsets = []; const wayOffsets = [];
let nb = 0;
// pass 1：way / relation 标签筛选（PBF 中 node→way→relation 顺序，relation 的成员 way 需要 pass 1b 再取）
for (const { offset, data } of blobs(f)) {
  nb++;
  const blk = parseBlock(data);
  let hasNodes = false, hasWays = false, hasRels = false;
  for (const g of blk.groups) { const t = groupType(blk, g); if (t === 1 || t === 2) hasNodes = true; if (t === 3) hasWays = true; if (t === 4) hasRels = true; }
  if (hasNodes) nodeOffsets.push(offset);
  if (hasWays) wayOffsets.push(offset);
  if (!hasWays && !hasRels) continue;
  const S = strings(blk);
  for (const g of blk.groups) {
    B = blk.buf; P = g[0];
    while (P < g[1]) { const k = varint(), fn = k >>> 3, wt = k & 7;
      if (fn !== 3 && fn !== 4) { skip(wt); continue; }
      const l = varint(); const we = P + l;
      let id = 0, keys = [], vals = [], rr = null, memR = null, typR = null;
      while (P < we) { const k2 = varint(), f2 = k2 >>> 3, w2 = k2 & 7;
        if (f2 === 1) id = varint(); else if (f2 === 2) keys = packed(varint); else if (f2 === 3) vals = packed(varint);
        else if (fn === 3 && f2 === 8) { const l2 = varint(); rr = [P, P + l2]; P += l2; }
        else if (fn === 4 && f2 === 9) { const l2 = varint(); memR = [P, P + l2]; P += l2; }
        else if (fn === 4 && f2 === 10) { const l2 = varint(); typR = [P, P + l2]; P += l2; }
        else skip(w2); }
      const tags = {}; for (let i = 0; i < keys.length; i++) tags[S[keys[i]]] = S[vals[i]];
      if (!isEnergy(tags)) { P = we; continue; }
      const save = P;
      if (fn === 4) {
        const mem = [];
        if (memR && typR) {
          P = memR[0]; const mids = []; let acc = 0; while (P < memR[1]) { acc += zz(varint()); mids.push(acc); }
          P = typR[0]; let i = 0; while (P < typR[1]) { const ty = varint(); if (ty === 1 && mem.length < 32) mem.push(mids[i]); i++; }
        }
        rels.push({ id, tags: pick(tags), memWays: mem });
      } else if (rr) {
        P = rr[0]; const r = []; let acc = 0;
        while (P < rr[1] && r.length < MAX_REFS) { acc += zz(varint()); r.push(acc); }
        ways.push({ id, tags: pick(tags), refs: r });
      }
      P = we;
    }
  }
  if (nb % 5000 === 0) console.log('pass1', nb, 'ways', ways.length, 'rels', rels.length, ((Date.now() - t0) / 1000).toFixed(0) + 's');
}
console.log('pass1 done ways', ways.length, 'rels', rels.length);

// pass 1b：取 relation 成员 way 的节点引用
const memWayIds = new Set(); for (const r of rels) for (const w of r.memWays) memWayIds.add(w);
const memWayRefs = new Map();
if (memWayIds.size) {
  for (const { data } of blobs(f, wayOffsets)) {
    const blk = parseBlock(data);
    for (const g of blk.groups) {
      B = blk.buf; P = g[0];
      while (P < g[1]) { const k = varint(), fn = k >>> 3, wt = k & 7;
        if (fn !== 3) { skip(wt); continue; }
        const l = varint(); const we = P + l; let id = 0, rr = null;
        while (P < we) { const k2 = varint(), f2 = k2 >>> 3, w2 = k2 & 7;
          if (f2 === 1) id = varint(); else if (f2 === 8) { const l2 = varint(); rr = [P, P + l2]; P += l2; } else skip(w2); }
        if (rr && memWayIds.has(id)) { P = rr[0]; const r = []; let acc = 0; while (P < rr[1] && r.length < 16) { acc += zz(varint()); r.push(acc); } memWayRefs.set(id, r); }
        P = we;
      }
    }
  }
  console.log('pass1b member ways', memWayRefs.size, '/', memWayIds.size);
}
for (const r of rels) { r.refs = []; for (const w of r.memWays) for (const x of memWayRefs.get(w) || []) if (r.refs.length < MAX_REFS) r.refs.push(x); }

// pass 2：节点坐标 + 带标签节点
const refs = []; for (const w of ways) for (const x of w.refs) refs.push(x); for (const r of rels) for (const x of r.refs) refs.push(x);
const need = Float64Array.from(refs).sort();
let u = 0; for (let i = 0; i < need.length; i++) if (i === 0 || need[i] !== need[i - 1]) need[u++] = need[i];
const ids = need.subarray(0, u);
const nlat = new Float64Array(u).fill(NaN), nlon = new Float64Array(u).fill(NaN);
const find = (id) => { let lo = 0, hi = u - 1; while (lo <= hi) { const m = (lo + hi) >> 1; const v = ids[m]; if (v === id) return m; if (v < id) lo = m + 1; else hi = m - 1; } return -1; };
const nodes = []; const windTurbines = [];
let nb2 = 0;
for (const { data } of blobs(f, nodeOffsets)) {
  nb2++;
  const blk = parseBlock(data); const S = strings(blk); const g = blk.gran * 1e-9;
  for (const gr of blk.groups) {
    B = blk.buf; P = gr[0];
    while (P < gr[1]) { const k = varint(), fn = k >>> 3, wt = k & 7;
      if (fn !== 2) { skip(wt); continue; }
      const l = varint(); const de = P + l; let idR = null, latR = null, lonR = null, kvR = null;
      while (P < de) { const k2 = varint(), f2 = k2 >>> 3, w2 = k2 & 7;
        if (w2 !== 2) { skip(w2); continue; }
        const l2 = varint(); const r = [P, P + l2]; P += l2;
        if (f2 === 1) idR = r; else if (f2 === 8) latR = r; else if (f2 === 9) lonR = r; else if (f2 === 10) kvR = r; }
      let pi = idR[0], pa = latR[0], po = lonR[0], pk = kvR ? kvR[0] : -1; let id = 0, la = 0, lo = 0;
      while (pi < idR[1]) {
        P = pi; id += zz(varint()); pi = P; P = pa; la += zz(varint()); pa = P; P = po; lo += zz(varint()); po = P;
        let tags = null;
        if (pk >= 0) { P = pk; for (;;) { const kk = varint(); if (kk === 0) break; const vv = varint(); (tags ||= {})[S[kk]] = S[vv]; } pk = P; }
        const latD = blk.latOff * 1e-9 + g * la, lonD = blk.lonOff * 1e-9 + g * lo;
        if (u) { const ix = find(id); if (ix >= 0) { nlat[ix] = latD; nlon[ix] = lonD; } }
        if (tags) {
          if (isWind(tags)) windTurbines.push([+lonD.toFixed(4), +latD.toFixed(4)]);
          else if (isEnergy(tags)) nodes.push({ t: 'n', id, lon: +lonD.toFixed(6), lat: +latD.toFixed(6), tags: pick(tags) });
        }
      }
      P = de;
    }
  }
  if (nb2 % 5000 === 0) console.log('pass2', nb2, '/', nodeOffsets.length, ((Date.now() - t0) / 1000).toFixed(0) + 's');
}
fs.closeSync(f);
const st = fs.statSync(pbf);
const lines = [JSON.stringify({ t: 'meta', url: PBF_URL, file: path.relative(ROOT, pbf), bytes: st.size, mtime: st.mtime, extracted: new Date().toISOString() })];
for (const n of nodes) lines.push(JSON.stringify(n));
let noCoord = 0;
const center = (refsArr) => { let sx = 0, sy = 0, n = 0; for (const r of refsArr) { const ix = find(r); if (ix >= 0 && !Number.isNaN(nlat[ix])) { sx += nlon[ix]; sy += nlat[ix]; n++; } } return n ? [sx / n, sy / n] : null; };
for (const w of ways) { const c = center(w.refs); if (!c) { noCoord++; continue; } lines.push(JSON.stringify({ t: 'w', id: w.id, lon: +c[0].toFixed(6), lat: +c[1].toFixed(6), tags: w.tags })); }
for (const r of rels) { const c = center(r.refs); if (!c) { noCoord++; continue; } lines.push(JSON.stringify({ t: 'r', id: r.id, lon: +c[0].toFixed(6), lat: +c[1].toFixed(6), tags: r.tags })); }
lines.push(JSON.stringify({ t: 'wind_turbines', coords: windTurbines }));
fs.writeFileSync(OUT, lines.join('\n') + '\n');
console.log('nodes', nodes.length, 'ways', ways.length, 'rels', rels.length, 'no coords', noCoord, 'wind turbines', windTurbines.length, ((Date.now() - t0) / 1000).toFixed(0) + 's');
