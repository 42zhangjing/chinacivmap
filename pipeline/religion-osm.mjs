// 信仰领域 · 第 1 步（主）：从 Geofabrik 中国 OSM 全量 PBF 抽取宗教场所
//   amenity=place_of_worship / amenity=monastery / building=temple|mosque|church|cathedral|chapel|monastery|shrine
//   节点取坐标，way 取节点均值作中心（relation 多边形只记标签与计数，不取几何——数量极少）。
// 输入：PBF（默认读取交通领域已下载的 raw/transport/china-latest.osm.pbf，只读；
//        也可用 RELIGION_PBF 指定；都没有时自行下载到 raw/religion/）。
//        来源 https://download.geofabrik.de/asia/china/ （ODbL 1.0）
// 输出：raw/religion/osm_worship.ndjson（第 1 行元数据，之后每行一个场所）
// 解析器为纯 Node 最小 PBF 实现，结构同 pipeline/transport-osm.mjs（复制而非引用，避免跨领域耦合）。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/religion');
fs.mkdirSync(RAW, { recursive: true });
const PBF_URL = 'https://download.geofabrik.de/asia/china/china-261124.osm.pbf';
const CANDIDATES = [process.env.RELIGION_PBF, path.join(ROOT, 'raw/transport/china-latest.osm.pbf'), path.join(RAW, 'china-latest.osm.pbf')].filter(Boolean);
const OUT = path.join(RAW, 'osm_worship.ndjson');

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
const BUILD = new Set(['temple', 'mosque', 'church', 'cathedral', 'chapel', 'monastery', 'shrine']);
function isWorship(t) { return t.amenity === 'place_of_worship' || t.amenity === 'monastery' || BUILD.has(t.building); }
const KEEP = ['amenity', 'building', 'religion', 'denomination', 'name', 'name:zh', 'name:zh-Hans', 'name:en', 'name:bo', 'name:ug', 'wikidata', 'wikipedia', 'historic', 'heritage', 'place_of_worship', 'disused', 'abandoned', 'ruins'];
function pick(t) { const o = {}; for (const k of KEEP) if (t[k] != null) o[k] = t[k]; return o; }
// 一些用 disused:amenity / historic=temple 等的场所不收（已废弃或纯遗址）
const MAX_REFS = 64; // way 中心用前 64 个节点的均值足够

const pbf = await ensurePbf();
const t0 = Date.now();
const f = fs.openSync(pbf, 'r');
const ways = []; const refs = []; const rels = []; const nodeOffsets = [];
let nb = 0;
for (const { offset, data } of blobs(f)) {
  nb++;
  const blk = parseBlock(data);
  let hasNodes = false, hasOther = false;
  for (const g of blk.groups) { const t = groupType(blk, g); if (t === 1 || t === 2) hasNodes = true; if (t === 3 || t === 4) hasOther = true; }
  if (hasNodes) nodeOffsets.push(offset);
  if (!hasOther) continue;
  const S = strings(blk);
  for (const g of blk.groups) {
    B = blk.buf; P = g[0];
    while (P < g[1]) { const k = varint(), fn = k >>> 3, wt = k & 7;
      if (fn !== 3 && fn !== 4) { skip(wt); continue; }
      const l = varint(); const we = P + l;
      let id = 0, keys = [], vals = [], rr = null;
      while (P < we) { const k2 = varint(), f2 = k2 >>> 3, w2 = k2 & 7;
        if (f2 === 1) id = varint(); else if (f2 === 2) keys = packed(varint); else if (f2 === 3) vals = packed(varint);
        else if (fn === 3 && f2 === 8) { const l2 = varint(); rr = [P, P + l2]; P += l2; } else skip(w2); }
      const tags = {}; for (let i = 0; i < keys.length; i++) tags[S[keys[i]]] = S[vals[i]];
      if (!isWorship(tags)) { P = we; continue; }
      if (fn === 4) { rels.push({ id, tags: pick(tags) }); P = we; continue; }
      if (!rr) { P = we; continue; }
      const save = P; P = rr[0]; const r = []; let acc = 0;
      while (P < rr[1] && r.length < MAX_REFS) { acc += zz(varint()); r.push(acc); }
      P = save;
      ways.push({ id, tags: pick(tags), refs: r });
      for (const x of r) refs.push(x);
    }
  }
  if (nb % 3000 === 0) console.log('pass1', nb, 'ways', ways.length, ((Date.now() - t0) / 1000).toFixed(0) + 's');
}
console.log('pass1 done ways', ways.length, 'rels', rels.length);
const need = Float64Array.from(refs).sort();
let u = 0; for (let i = 0; i < need.length; i++) if (i === 0 || need[i] !== need[i - 1]) need[u++] = need[i];
const ids = need.subarray(0, u);
const nlat = new Float64Array(u).fill(NaN), nlon = new Float64Array(u).fill(NaN);
const find = (id) => { let lo = 0, hi = u - 1; while (lo <= hi) { const m = (lo + hi) >> 1; const v = ids[m]; if (v === id) return m; if (v < id) lo = m + 1; else hi = m - 1; } return -1; };
const nodes = [];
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
        if (tags && isWorship(tags)) nodes.push({ t: 'n', id, lon: +lonD.toFixed(6), lat: +latD.toFixed(6), tags: pick(tags) });
      }
      P = de;
    }
  }
  if (nb2 % 3000 === 0) console.log('pass2', nb2, '/', nodeOffsets.length, ((Date.now() - t0) / 1000).toFixed(0) + 's');
}
fs.closeSync(f);
const st = fs.statSync(pbf);
const lines = [JSON.stringify({ t: 'meta', url: PBF_URL, file: path.relative(ROOT, pbf), bytes: st.size, mtime: st.mtime, extracted: new Date().toISOString(), relationsSkipped: rels.length })];
for (const n of nodes) lines.push(JSON.stringify(n));
let noCoord = 0;
for (const w of ways) {
  let sx = 0, sy = 0, n = 0;
  for (const r of w.refs) { const ix = find(r); if (ix >= 0 && !Number.isNaN(nlat[ix])) { sx += nlon[ix]; sy += nlat[ix]; n++; } }
  if (!n) { noCoord++; continue; }
  lines.push(JSON.stringify({ t: 'w', id: w.id, lon: +(sx / n).toFixed(6), lat: +(sy / n).toFixed(6), tags: w.tags }));
}
for (const r of rels) lines.push(JSON.stringify({ t: 'r', id: r.id, tags: r.tags }));
fs.writeFileSync(OUT, lines.join('\n') + '\n');
console.log('nodes', nodes.length, 'ways', ways.length - noCoord, 'ways w/o coords', noCoord, 'rels', rels.length, ((Date.now() - t0) / 1000).toFixed(0) + 's');
