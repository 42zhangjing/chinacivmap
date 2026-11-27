// 把 data/ 打包到 web/data/ 供前端加载。
//  web/data/grid.json      列式网格 + 行政区表
//  web/data/layers/<id>.json  每个图层的 hex 数值（列式）+ 点 + 线
//  web/data/table.json     县/市/省表格列（探索器）
//  web/data/manifest.json  所有字段的元数据与分位数（前端自动生成视角/探索器选项）
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadGrid, loadCounties } from '../lib/grid.mjs';
import { pinyin } from 'pinyin-pro';
// 搜索用拼音：去掉行政区通名后取「首字母|全拼」，如 北京市 → "bj|beijing"、重庆市 → "cq|chongqing"
const STRIP = /(壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区|自治州|自治县|自治旗|地区|林区|省|市|县|区|旗|盟)$/;
const pyOf = (name) => { const n = name.length > 2 ? name.replace(STRIP, '') : name; const a = pinyin(n, { toneType: 'none', type: 'array' }); return a.map((x) => x[0]).join('') + '|' + a.join(''); };

const OUT = path.join(ROOT, 'web/data');
fs.mkdirSync(path.join(OUT, 'layers'), { recursive: true });
const grid = loadGrid();
const C = loadCounties();

// ---- 行政区 ----
const counties = Object.values(C.byAdcode).sort((a, b) => a.adcode - b.adcode);
const countyIdx = new Map(counties.map((c, i) => [c.adcode, i]));
const provinces = {};
for (const c of counties) provinces[c.prov] = provinces[c.prov] || { adcode: c.prov, name: c.provName };
const g = {
  count: grid.count, hexSizeM: grid.hexSizeM, projection: grid.projection,
  q: grid.hexes.map((h) => h.q), r: grid.hexes.map((h) => h.r),
  land: grid.hexes.map((h) => h.land),
  county: grid.hexes.map((h) => (h.county != null ? countyIdx.get(h.county) : -1)),
  counties: counties.map((c) => [c.adcode, c.name, c.city, c.prov, c.lon, c.lat, c.areaKm2]),
  cities: C.cities, provinces,
  py: {
    county: counties.map((c) => pyOf(c.name)),
    city: Object.fromEntries(Object.values(C.cities).map((c) => [c.adcode, pyOf(c.name)])),
    prov: Object.fromEntries(Object.values(provinces).map((p) => [p.adcode, pyOf(p.name)])),
  },
};
fs.writeFileSync(path.join(OUT, 'grid.json'), JSON.stringify(g));

// ---- 图层 ----
function quantiles(vals) {
  const v = vals.filter((x) => x != null && isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  return { n: v.length, min: v[0], max: v[v.length - 1], q: [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99].map(q), sum: v.reduce((s, x) => s + x, 0) };
}
const manifest = { generated: new Date().toISOString(), layers: [] };
const table = { county: {}, city: {}, province: {} };
const dir = path.join(ROOT, 'data/layers');
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  let L;
  try { L = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { console.warn('skip bad', f, e.message); continue; }
  const id = L.id || f.replace(/\.json$/, '');
  const entry = { id, title: L.title || id, year: L.year, sources: L.sources || [], fields: [], tables: [], points: 0, lines: 0, civ: L.civ ? true : undefined };
  const web = { id, hex: {}, points: L.points || [], lines: L.lines || [] };
  for (const [k, fld] of Object.entries(L.hex || {})) {
    const vals = fld.values;
    if (!Array.isArray(vals) || vals.length !== grid.count) { console.warn(`  ${id}.${k}: bad length`); continue; }
    const numeric = vals.some((v) => typeof v === 'number');
    web.hex[k] = vals;
    entry.fields.push({ key: k, label: fld.label || k, unit: fld.unit || '', desc: fld.desc || '', type: numeric ? 'number' : 'category', stats: numeric ? quantiles(vals) : undefined, categories: numeric ? undefined : [...new Set(vals.filter((v) => v != null))].slice(0, 60) });
  }
  for (const lvl of ['county', 'city', 'province']) {
    for (const [k, fld] of Object.entries(L[lvl] || {})) {
      const key = `${id}.${k}`;
      table[lvl][key] = { label: fld.label || k, unit: fld.unit || '', desc: fld.desc || '', layer: id, values: fld.values };
      entry.tables.push({ level: lvl, key, label: fld.label || k, unit: fld.unit || undefined });
    }
  }
  entry.points = web.points.length; entry.lines = web.lines.length;
  if (L.civ) web.civ = L.civ;
  // 透传其它附加结构（列式点 pointColumns/pointRows、名单 lists、traditions 等）
  for (const k of Object.keys(L)) if (!['id', 'title', 'year', 'sources', 'hex', 'county', 'city', 'province', 'points', 'lines', 'civ'].includes(k)) web[k] = L[k];
  if (L.pointRows) entry.points = L.pointRows.length;
  fs.writeFileSync(path.join(OUT, 'layers', id + '.json'), JSON.stringify(web));
  manifest.layers.push(entry);
  console.log(id, entry.fields.length, 'hex fields', entry.tables.length, 'table cols', entry.points, 'points', entry.lines, 'lines');
}
fs.writeFileSync(path.join(OUT, 'table.json'), JSON.stringify(table));
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));

// ---- 行政区划名称修正（data/name-fixes.json：民政部 2025 年县以上行政区划代码表核对结果）----
// 只改显示名，内部代码（DataV adcode）不变，以免与各图层数据错位。
//   同名唯一的（错那县→错那市、米林县→米林市）：在所有输出文件里整体替换；
//   与他处重名的（重庆江北区 / 渝北区 → 两江新区，宁波也有江北区）：只按代码替换「代码 + 名称」相邻处。
{
  const NF = path.join(ROOT, 'data/name-fixes.json');
  if (fs.existsSync(NF)) {
    const fixes = JSON.parse(fs.readFileSync(NF, 'utf8')).fixes.filter((x) => x.oldName && x.newName && x.oldName !== x.newName);
    // 合并类（多个旧单位并入同一新单位）显示为「新名（原旧名）」
    const merged = new Map(); for (const x of fixes) merged.set(x.newName, (merged.get(x.newName) || 0) + 1);
    const disp = (x) => (merged.get(x.newName) > 1 ? `${x.newName}（原${x.oldName}）` : x.newName);
    const countyNames = new Map(); for (const c of g.counties) countyNames.set(c[1], (countyNames.get(c[1]) || 0) + 1);
    const files = [path.join(OUT, 'grid.json'), path.join(OUT, 'table.json'), path.join(OUT, 'manifest.json'), ...fs.readdirSync(path.join(OUT, 'layers')).map((x) => path.join(OUT, 'layers', x))];
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let n = 0;
    for (const file of files) {
      let t = fs.readFileSync(file, 'utf8'); const t0 = t;
      for (const x of fixes) {
        const nn = disp(x);
        if (countyNames.get(x.oldName) === 1 && merged.get(x.newName) === 1) t = t.split(x.oldName).join(nn);
        else {
          // grid.json 县表：[adcode,"name",...]；其它：{"adcode":…,"name":"…"} 或 {"ad":…,"name":"…"}
          t = t.replace(new RegExp('\\[' + x.adcode + ',"' + esc(x.oldName) + '"', 'g'), '[' + x.adcode + ',"' + nn + '"');
          t = t.replace(new RegExp('("(?:adcode|ad)":"?' + x.adcode + '"?,"name":")' + esc(x.oldName) + '"', 'g'), '$1' + nn + '"');
        }
      }
      if (t !== t0) { fs.writeFileSync(file, t); n++; }
    }
    console.log('name fixes applied:', fixes.map((x) => x.oldName + '→' + disp(x)).join('、'), '·', n, 'files');
  }
}
