// 交通领域 · 第 1 步：从 Geofabrik 的中国 OSM 全量 PBF 中抽取
//   高速公路(motorway)、干线公路(trunk)、铁路(rail，区分高铁)、地铁/轻轨(metro)、
//   火车站(railway=station/halt)、机场(aeroway=aerodrome) 的几何与标签。
// 输入：raw/transport/china-latest.osm.pbf（https://download.geofabrik.de/asia/china/ ，ODbL）
// 输出：raw/transport/osm_extract.ndjson（缓存，transport.mjs 读取）
// 纯 Node 实现的最小 PBF 解析器（无第三方依赖），两遍扫描：第 1 遍收集 way，第 2 遍取所需节点坐标。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/transport');
const PBF = process.env.TRANSPORT_PBF || path.join(RAW, 'china-latest.osm.pbf');
const OUT = process.env.TRANSPORT_OUT || path.join(RAW, 'osm_extract.ndjson');
const PBF_URL = 'https://download.geofabrik.de/asia/china/china-261124.osm.pbf';

async function ensurePbf() {
  if (fs.existsSync(PBF) && (process.env.TRANSPORT_PBF || fs.statSync(PBF).size > 1e9)) return;
  console.log('下载', PBF_URL, '（约 1.6 GB）…');
  const res = await fetch(PBF_URL, { headers: { 'User-Agent': 'chinaciv-research/0.1' } });
  if (!res.ok) throw new Error('PBF 下载失败 ' + res.status);
  const ws = fs.createWriteStream(PBF + '.part');
  for await (const chunk of res.body) ws.write(chunk);
  await new Promise((r) => ws.end(r));
  fs.renameSync(PBF + '.part', PBF);
}

// ---------- protobuf 读取 ----------
let B = null, P = 0;
function varint() {
  let b = B[P++];
  if (b < 128) return b;
  let v = b & 127, m = 128;
  for (;;) {
    b = B[P++];
    v += (b & 127) * m;
    if (b < 128) return v;
    m *= 128;
  }
}
function zz(n) { return n % 2 === 1 ? -(n + 1) / 2 : n / 2; }
function skip(wt) {
  if (wt === 0) varint();
  else if (wt === 2) { const l = varint(); P += l; }
  else if (wt === 1) P += 8;
  else if (wt === 5) P += 4;
  else throw new Error('wire type ' + wt);
}

// ---------- 过滤规则 ----------
const KEEP_TAGS = new Set(['name', 'name:zh', 'name:en', 'ref', 'highspeed', 'usage', 'service', 'maxspeed', 'oneway',
  'railway', 'highway', 'aeroway', 'iata', 'icao', 'station', 'subway', 'train', 'aerodrome:type', 'aerodrome', 'military', 'access', 'operator', 'public_transport', 'name:zh-Hans']);
const BAD_USAGE = new Set(['industrial', 'military', 'tourism', 'test', 'freight_industrial']);
function wayKind(t) {
  if (t.highway === 'motorway') return 'motorway';
  if (t.highway === 'trunk') return 'trunk';
  if (t.railway === 'rail') {
    if (t.service) return null;               // 站线/专用线/渡线
    if (t.usage && BAD_USAGE.has(t.usage)) return null;
    const ms = parseFloat(t.maxspeed);
    if (t.highspeed === 'yes' || (ms >= 200)) return 'hsr';
    return 'rail';
  }
  if (t.railway === 'subway' || t.railway === 'light_rail') return t.service ? null : 'metro';
  if (t.aeroway === 'aerodrome') return 'aerodrome';
  return null;
}
function nodeKind(t) {
  if ((t.railway === 'station' || t.railway === 'halt') && !['subway', 'light_rail', 'monorail', 'funicular', 'tram'].includes(t.station) && t.subway !== 'yes') return 'station';
  if (t.aeroway === 'aerodrome') return 'aerodrome';
  return null;
}
function pickTags(t) { const o = {}; for (const k in t) if (KEEP_TAGS.has(k)) o[k] = t[k]; return o; }

// ---------- 块读取 ----------
const fd = () => fs.openSync(PBF, 'r');
function* blobs(f, onlyOffsets = null) {
  const size = fs.fstatSync(f).size;
  const hdrLen = Buffer.alloc(4);
  let off = 0;
  const offs = onlyOffsets ? onlyOffsets.slice() : null;
  while (off < size) {
    if (offs) { if (!offs.length) return; off = offs.shift(); }
    fs.readSync(f, hdrLen, 0, 4, off);
    const hl = hdrLen.readUInt32BE(0);
    const hb = Buffer.alloc(hl); fs.readSync(f, hb, 0, hl, off + 4);
    B = hb; P = 0; let type = '', dsize = 0;
    while (P < hl) { const k = varint(), fn = k >>> 3, wt = k & 7;
      if (fn === 1) { const l = varint(); type = hb.toString('utf8', P, P + l); P += l; }
      else if (fn === 3) dsize = varint(); else skip(wt); }
    const bb = Buffer.alloc(dsize); fs.readSync(f, bb, 0, dsize, off + 4 + hl);
    const start = off; off += 4 + hl + dsize;
    if (type !== 'OSMData') continue;
    B = bb; P = 0; let raw = null, zdata = null;
    while (P < dsize) { const k = varint(), fn = k >>> 3, wt = k & 7;
      if (fn === 1) { const l = varint(); raw = bb.subarray(P, P + l); P += l; }
      else if (fn === 3) { const l = varint(); zdata = bb.subarray(P, P + l); P += l; }
      else skip(wt); }
    yield { offset: start, data: raw || zlib.inflateSync(zdata) };
  }
}
// 解析 PrimitiveBlock 外层：stringtable、groups、granularity、offsets
function parseBlock(buf) {
  B = buf; P = 0; const end = buf.length;
  let st = null; const groups = []; let gran = 100, latOff = 0, lonOff = 0;
  while (P < end) { const k = varint(), fn = k >>> 3, wt = k & 7;
    if (fn === 1) { const l = varint(); st = [P, P + l]; P += l; }
    else if (fn === 2) { const l = varint(); groups.push([P, P + l]); P += l; }
    else if (fn === 17) gran = varint(); else if (fn === 19) latOff = zz(varint()); else if (fn === 20) lonOff = zz(varint());
    else skip(wt); }
  return { buf, st, groups, gran, latOff, lonOff };
}
function strings(blk) {
  const out = []; const [s, e] = blk.st; B = blk.buf; P = s;
  while (P < e) { const k = varint(); const l = varint(); if ((k >>> 3) === 1) out.push(blk.buf.toString('utf8', P, P + l)); P += l; }
  return out;
}
function groupType(blk, g) { B = blk.buf; P = g[0]; const k = varint(); return k >>> 3; }
function packed(endFn) { const out = []; const l = varint(); const e = P + l; while (P < e) out.push(endFn()); return out; }

// ---------- 动态数组 ----------
class F64 { constructor(n = 1 << 20) { this.a = new Float64Array(n); this.n = 0; }
  push(v) { if (this.n === this.a.length) { const b = new Float64Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
  view() { return this.a.subarray(0, this.n); } }

async function main() {
  await ensurePbf();
  const t0 = Date.now();
  // ===== 第 1 遍：ways =====
  const f = fd();
  const ways = [];              // {id, kind, tags, r0, r1}
  const refs = new F64(1 << 24);
  const nodeBlobOffsets = [];
  const relTags = [];
  let nb = 0;
  for (const { offset, data } of blobs(f)) {
    nb++;
    const blk = parseBlock(data);
    let hasNodes = false, hasWays = false;
    for (const g of blk.groups) { const t = groupType(blk, g); if (t === 1 || t === 2) hasNodes = true; if (t === 3) hasWays = true; }
    if (hasNodes) nodeBlobOffsets.push(offset);
    let hasRels = false;
    for (const g of blk.groups) if (groupType(blk, g) === 4) hasRels = true;
    if (!hasWays && !hasRels) continue;
    const S = strings(blk);
    for (const g of blk.groups) {
      B = blk.buf; P = g[0];
      while (P < g[1]) { const k = varint(), fn = k >>> 3, wt = k & 7;
        if (fn === 4) { // relation：只取机场的标签（名称↔IATA 对照用）
          const l = varint(); const re = P + l; let id = 0, keys = [], vals = [];
          while (P < re) { const k2 = varint(), f2 = k2 >>> 3, w2 = k2 & 7;
            if (f2 === 1) id = varint(); else if (f2 === 2) keys = packed(varint); else if (f2 === 3) vals = packed(varint); else skip(w2); }
          const tags = {}; for (let i = 0; i < keys.length; i++) tags[S[keys[i]]] = S[vals[i]];
          if (tags.aeroway === 'aerodrome') relTags.push({ id, kind: 'aerodrome', tags: pickTags(tags) });
          P = re; continue;
        }
        if (fn !== 3) { skip(wt); continue; }
        const l = varint(); const we = P + l;
        let id = 0, keys = [], vals = [], rr = null;
        while (P < we) { const k2 = varint(), f2 = k2 >>> 3, w2 = k2 & 7;
          if (f2 === 1) id = varint();
          else if (f2 === 2) keys = packed(varint);
          else if (f2 === 3) vals = packed(varint);
          else if (f2 === 8) { rr = [P]; const l2 = varint(); rr.push(P, P + l2); P += l2; }
          else skip(w2); }
        const tags = {}; for (let i = 0; i < keys.length; i++) tags[S[keys[i]]] = S[vals[i]];
        const kind = wayKind(tags); if (!kind || !rr) { P = we; continue; }
        const save = P; P = rr[1]; const r0 = refs.n; let acc = 0;
        while (P < rr[2]) { acc += zz(varint()); refs.push(acc); if (kind === 'aerodrome') break; }
        P = save;
        ways.push({ id, kind, tags: pickTags(tags), r0, r1: refs.n });
      }
    }
    if (nb % 2000 === 0) console.log('pass1 blobs', nb, 'ways', ways.length, ((Date.now() - t0) / 1000).toFixed(0) + 's');
  }
  console.log('pass1 done: ways', ways.length, 'refs', refs.n, 'nodeBlobs', nodeBlobOffsets.length);
  // 需要的节点 id（排序去重）
  const need = Float64Array.from(refs.view()).sort();
  let u = 0; for (let i = 0; i < need.length; i++) if (i === 0 || need[i] !== need[i - 1]) need[u++] = need[i];
  const ids = need.subarray(0, u);
  const lat = new Float64Array(u).fill(NaN), lon = new Float64Array(u).fill(NaN);
  const find = (id) => { let lo = 0, hi = u - 1; while (lo <= hi) { const m = (lo + hi) >> 1; const v = ids[m]; if (v === id) return m; if (v < id) lo = m + 1; else hi = m - 1; } return -1; };
  console.log('unique nodes needed', u);
  // ===== 第 2 遍：nodes =====
  const tagNodes = [];
  let nb2 = 0;
  for (const { data } of blobs(f, nodeBlobOffsets)) {
    nb2++;
    const blk = parseBlock(data);
    const S = strings(blk);
    const g = blk.gran * 1e-9;
    for (const gr of blk.groups) {
      B = blk.buf; P = gr[0];
      while (P < gr[1]) { const k = varint(), fn = k >>> 3, wt = k & 7;
        if (fn !== 2) { skip(wt); continue; }   // 中国 PBF 全部是 DenseNodes
        const l = varint(); const de = P + l;
        let idR = null, latR = null, lonR = null, kvR = null;
        while (P < de) { const k2 = varint(), f2 = k2 >>> 3, w2 = k2 & 7;
          if (w2 !== 2) { skip(w2); continue; }
          const l2 = varint(); const r = [P, P + l2]; P += l2;
          if (f2 === 1) idR = r; else if (f2 === 8) latR = r; else if (f2 === 9) lonR = r; else if (f2 === 10) kvR = r; }
        // 并行游标解码
        let pi = idR[0], pa = latR[0], po = lonR[0], pk = kvR ? kvR[0] : -1;
        let id = 0, la = 0, lo = 0;
        while (pi < idR[1]) {
          P = pi; id += zz(varint()); pi = P;
          P = pa; la += zz(varint()); pa = P;
          P = po; lo += zz(varint()); po = P;
          let tags = null;
          if (pk >= 0) { P = pk; for (;;) { const kk = varint(); if (kk === 0) break; const vv = varint(); (tags ||= {})[S[kk]] = S[vv]; } pk = P; }
          const latD = blk.latOff * 1e-9 + g * la, lonD = blk.lonOff * 1e-9 + g * lo;
          const ix = find(id);
          if (ix >= 0) { lat[ix] = latD; lon[ix] = lonD; }
          if (tags) { const nk = nodeKind(tags); if (nk) tagNodes.push({ id, kind: nk, lon: +lonD.toFixed(6), lat: +latD.toFixed(6), tags: pickTags(tags) }); }
        }
        P = de;
      }
    }
    if (nb2 % 2000 === 0) console.log('pass2 blobs', nb2, '/', nodeBlobOffsets.length, ((Date.now() - t0) / 1000).toFixed(0) + 's');
  }
  fs.closeSync(f);
  // ===== 输出 =====
  // NDJSON：第一行元数据，之后每行一个要素 {t:'node'|'rel'|'way', ...}
  const rv = refs.view();
  let missing = 0;
  const stat = fs.statSync(PBF);
  const of = fs.openSync(OUT + '.part', 'w');
  fs.writeSync(of, JSON.stringify({ t: 'meta', url: PBF_URL, bytes: stat.size, mtime: stat.mtime, extracted: new Date().toISOString() }) + '\n');
  for (const n of tagNodes) fs.writeSync(of, JSON.stringify({ t: 'node', ...n }) + '\n');
  for (const r of relTags) fs.writeSync(of, JSON.stringify({ t: 'rel', ...r }) + '\n');
  const cnt = {};
  let buf = [];
  for (const w of ways) {
    const coords = [];
    for (let i = w.r0; i < w.r1; i++) { const ix = find(rv[i]); if (ix < 0 || Number.isNaN(lat[ix])) { missing++; continue; } coords.push([+lon[ix].toFixed(5), +lat[ix].toFixed(5)]); }
    cnt[w.kind] = (cnt[w.kind] || 0) + 1;
    buf.push(JSON.stringify({ t: 'way', id: w.id, kind: w.kind, tags: w.tags, n0: rv[w.r0], n1: rv[w.r1 - 1], coords }));
    if (buf.length >= 5000) { fs.writeSync(of, buf.join('\n') + '\n'); buf = []; }
  }
  if (buf.length) fs.writeSync(of, buf.join('\n') + '\n');
  fs.closeSync(of);
  fs.renameSync(OUT + '.part', OUT);
  console.log('missing node coords', missing, 'tagNodes', tagNodes.length, 'rels', relTags.length);
  console.log('wrote', OUT, cnt, ((Date.now() - t0) / 1000).toFixed(0) + 's');
}
main();
