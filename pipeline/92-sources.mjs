// 汇总所有图层的数据来源 + sources/*.md 方法说明 → web/data/sources.json（「？」说明窗口用）
//   node pipeline/92-sources.mjs          （在 90-bundle.mjs 之后运行；manifest 不存在时直接读 data/layers）
// 输出：
//   layers[]      每个图层 id/title/year/来源条数
//   publishers[]  去重后的来源，按发布方归组；每条来源记录使用它的图层
//   docs[]        每个领域的方法说明 markdown（原文）+ 抽出的「缺口」章节
//   nation        civ.json 的全国汇总（顶栏产出条、映射说明用）
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/grid.mjs';
import * as OpenCC from 'opencc-js';
// 来源标题里的繁体页名（维基百科等）统一显示为简体
const T2S = OpenCC.Converter({ from: 'tw', to: 'cn' });

const OUT = path.join(ROOT, 'web/data/sources.json');
const LAYER_DIR = path.join(ROOT, 'data/layers');
const DOC_DIR = path.join(ROOT, 'sources');

// ---- 1. 图层与来源 ----
let layers = [];
const manifestPath = path.join(ROOT, 'web/data/manifest.json');
if (fs.existsSync(manifestPath)) {
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  layers = m.layers.map((l) => ({ id: l.id, title: l.title, year: l.year, sources: l.sources || [] }));
} else {
  for (const f of fs.readdirSync(LAYER_DIR).filter((f) => f.endsWith('.json')).sort()) {
    const L = JSON.parse(fs.readFileSync(path.join(LAYER_DIR, f), 'utf8'));
    layers.push({ id: L.id || f.replace(/\.json$/, ''), title: L.title, year: L.year, sources: L.sources || [] });
  }
}

// 发布方归组：同一机构的不同写法合并到一组（原写法保留在每条来源的 publisher 里）
const GROUPS = [
  [/wikidata/i, 'Wikidata'],
  [/维基|wikipedia|wikimedia/i, '维基百科 / Wikimedia'],
  [/openstreetmap|geofabrik|\bosm\b/i, 'OpenStreetMap 贡献者'],
  [/^国家统计局|国家统计局、|国务院第七次全国人口普查/, '国家统计局'],
  [/(省|市|自治区)统计局|各市统计局/, '各省、市统计局'],
  [/usgs|u\.s\. geological/i, '美国地质调查局 USGS'],
  [/^fao/i, '联合国粮农组织 FAO'],
  [/european commission jrc|copernicus/i, '欧盟委员会 JRC / Copernicus'],
  [/worldclim/i, 'WorldClim'],
  [/chinaciv|本项目/i, '本项目派生（其他图层）'],
  [/工业和信息化部/, '工业和信息化部'],
  [/证券交易所/, '证券交易所'],
  [/github/i, 'GitHub 开源整理'],
];
const groupOf = (p) => { for (const [re, g] of GROUPS) if (re.test(p || '')) return g; return (p || '未注明').trim(); };
const normUrl = (u) => {
  if (!u) return '';
  let s = String(u).trim();
  try { s = decodeURI(s); } catch { /* keep */ }
  return s.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/[/#]+$/, '').toLowerCase();
};

const byKey = new Map();
let rawCount = 0;
for (const L of layers) {
  for (const s of L.sources) {
    rawCount++;
    const key = normUrl(s.url) || 'name:' + (s.name || '').trim();
    let e = byKey.get(key);
    if (!e) {
      e = { names: [], url: s.url || '', publisher: [], group: groupOf(s.publisher), license: [], year: [], retrieved: [], notes: [], layers: [] };
      byKey.set(key, e);
    }
    const add = (arr, v) => { if (v != null && v !== '' && !arr.includes(String(v))) arr.push(String(v)); };
    add(e.names, T2S(String(s.name || '').replace(/（revid (undefined|null)）/g, ''))); add(e.publisher, typeof s.publisher === 'string' ? s.publisher.replace(/（revid (undefined|null)）/g, '') : s.publisher); add(e.license, s.license); add(e.year, s.year);
    add(e.retrieved, s.retrieved); add(e.notes, s.note); add(e.layers, L.id);
  }
}
const groups = new Map();
for (const e of byKey.values()) {
  if (!groups.has(e.group)) groups.set(e.group, []);
  groups.get(e.group).push(e);
}
const publishers = [...groups.entries()]
  .map(([name, list]) => ({ name, count: list.length, sources: list.sort((a, b) => b.layers.length - a.layers.length || a.names[0].localeCompare(b.names[0], 'zh')) }))
  .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));

// ---- 2. 方法说明 ----
const docs = [];
for (const f of fs.readdirSync(DOC_DIR).filter((f) => f.endsWith('.md')).sort()) {
  const md = fs.readFileSync(path.join(DOC_DIR, f), 'utf8').replace(/\r\n/g, '\n');
  const id = f.replace(/\.md$/, '');
  const title = (md.match(/^#\s+(.+)$/m) || [, id])[1].trim();
  // 抽出标题含「缺口」的二级/三级章节（到下一个同级或更高级标题为止）
  const lines = md.split('\n');
  const gaps = [];
  for (let k = 0; k < lines.length; k++) {
    const h = lines[k].match(/^(#{2,3})\s+(.*)$/);
    if (!h || !/缺口|局限|已知问题|失败/.test(h[2])) continue;
    const lvl = h[1].length; const body = [];
    let j = k + 1;
    for (; j < lines.length; j++) { const h2 = lines[j].match(/^(#{1,6})\s/); if (h2 && h2[1].length <= lvl) break; body.push(lines[j]); }
    gaps.push({ heading: h[2].trim(), md: body.join('\n').trim() });
    k = j - 1;
  }
  const layer = layers.find((l) => l.id === id);
  docs.push({ id, title, layerTitle: layer?.title || null, md, gaps });
}

// ---- 3. 全国汇总（来自 civ.json） ----
let nation = null;
const civPath = path.join(LAYER_DIR, 'civ.json');
if (fs.existsSync(civPath)) {
  const civ = JSON.parse(fs.readFileSync(civPath, 'utf8'));
  const n = civ.nation || {};
  nation = { scope: n.scope, yields: n.yields, pointMeaning: n.pointMeaning, pop: n.pop, gdp: n.gdp, rdTotal: n.rdTotal, landHexes: n.landHexes, meanYieldPerHex: n.meanYieldPerHex, wonders: n.wonders, cities: n.cities };
}

const out = {
  generated: new Date().toISOString(),
  counts: { layers: layers.length, rawSources: rawCount, sources: byKey.size, publishers: publishers.length, docs: docs.length },
  layers: layers.map((l) => ({ id: l.id, title: l.title, year: l.year, nSources: l.sources.length })),
  publishers, docs, nation,
};
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`sources.json: ${layers.length} layers, ${rawCount} source entries → ${byKey.size} unique, ${publishers.length} publisher groups, ${docs.length} docs, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
