// 城市视图用的精简数据：每个地级单位的人口结构、七普就业行业 / 职业构成、教育、经济结构、能源 / 矿产 / 农业 / 交通要点，
// 以及全国对照值和每格的人口与主要土地覆盖（城市视图里格上的小标签）。
// 不下载任何数据、不写任何手工数字：全部取自 data/layers/*.json 已有字段。
// 输出 data/layers/cityview.json（无 hex 字段，不生成视角），随后运行 node pipeline/90-bundle.mjs。
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadGrid, writeLayer } from '../lib/grid.mjs';

const grid = loadGrid();
const LD = path.join(ROOT, 'data/layers');
const L = {};
for (const id of ['census', 'population', 'economy', 'livelihood', 'cities', 'energy', 'mining', 'agriculture', 'transport', 'science', 'culture', 'terrain', 'civ']) {
  try { L[id] = JSON.parse(fs.readFileSync(path.join(LD, id + '.json'), 'utf8')); } catch (e) { console.warn('skip', id, e.message); }
}
const isNum = (v) => typeof v === 'number' && isFinite(v);
const r4 = (v) => (isNum(v) ? +v.toPrecision(4) : v);

// ---- 要取的字段（层.字段）。res: 'census' 的组在本市缺数据时用全省值，并记下口径 ----
const GROUPS = {
  ind: { layer: 'census', keys: [...'ABCDEFGHIJKLMNOPQRS'].map((k) => 'ind' + k).concat(['ind_software', 'ind_internet', 'ind_rnd', 'ind_electronics', 'ind_auto', 'ind_transportEquip', 'ind_textile', 'ind_apparel', 'ind_coal', 'ind_oilgas', 'ind_chemicals', 'ind_pharma', 'ind_steel', 'ind_electrical', 'ind_banking', 'ind_capitalMkt', 'ind_railway', 'ind_water', 'ind_air', 'ind_culture', 'primaryShare', 'secondaryShare', 'tertiaryShare', 'empSample']), weight: 'empSample' },
  occ: { layer: 'census', keys: ['occ_mgr', 'occ_pro', 'occ_clerk', 'occ_service', 'occ_farm', 'occ_prod', 'occ_other', 'occ_scientist', 'occ_engineerPro', 'occ_agriTech', 'occ_health', 'occ_finance', 'occ_legal', 'occ_teacher', 'occ_artist', 'occ_media', 'occ_itService', 'occ_retail', 'occ_hospitality', 'occ_transportSvc', 'occ_construction', 'occ_miner', 'occ_autoMaker', 'occ_electronicsMaker', 'occ_textileWorker', 'occ_apparelWorker', 'occ_driver', 'occ_farmer', 'occ_herder', 'occ_fisher', 'occ_forester', 'occSample'], weight: 'occSample' },
  edu: { layer: 'census', keys: ['collegePer100k', 'seniorPer100k', 'juniorPer100k', 'primaryPer100k', 'bachelorPlusShare25', 'avgYears15'], weight: 'pop' },
  eth: { layer: 'census', keys: ['minorityShare', 'topMinority', 'topMinorityShare', 'top3Ethnic'], weight: 'pop' },
};
const PLAIN = {
  population: ['pop2025', 'pop2025Est', 'growth2025', 'pop2020', 'pop2010', 'growth1020', 'urbanRate2020', 'sexRatio2020', 'share0_14', 'share15_59', 'share60p', 'share65p', 'share80p', 'urbanCore2020'],
  economy: ['primaryShare', 'secondaryShare', 'tertiaryShare', 'sectorYear', 'industryVA', 'fiscalRevenue2024', 'gdpGrowthNominal', 'gdpPerCapita', 'primaryShare2025', 'secondaryShare2025', 'tertiaryShare2025', 'fiscalRevenue2025', 'gdpGrowthNominal2025', 'gdpPerCapitaYear'],
  livelihood: ['income', 'incomeEst', 'incomeYear'],
  cities: ['listedA', 'listedManuf', 'listedFin', 'listedIT', 'listedStar', 'fortune500', 'clusters', 'etdz', 'hitech', 'ftzAreas'],
  energy: ['capTotalMW', 'capCoalMW', 'capHydroMW', 'capNuclearMW', 'capWindMW', 'capSolarMW', 'genEstGWh'],
  mining: ['mineralSites', 'majorSites', 'sites_iron', 'sites_copper', 'sites_aluminium', 'sites_leadZinc', 'sites_tin', 'sites_tungsten', 'sites_antimony', 'sites_rareEarth', 'sites_lithium', 'sites_gold', 'sites_silver', 'sites_fertilizer', 'sites_salt'],
  agriculture: ['grain', 'rice', 'wheat', 'maize', 'soy', 'cotton', 'tea', 'oilcrops', 'sugarcane', 'pigs', 'cattle', 'sheep', 'goats', 'chickens'],
  transport: ['airportPax2025', 'portCargo2025', 'portTeu2025', 'hsrKm', 'metroKm', 'expresswayKm'],
  science: ['univCount', 'univDoubleFirst', 'casInstitutes', 'rdModel2025'],
  culture: ['whs', 'a5', 'museum1', 'wenbao', 'ich'],
};

const fields = {};
const meta = (layer, key, lvl) => { const f = L[layer]?.[lvl]?.[key]; return f ? { label: f.label || key, unit: f.unit || '', layer, desc: (f.desc || '').slice(0, 90) } : null; };
for (const [g, def] of Object.entries(GROUPS)) for (const k of def.keys) { const m = meta(def.layer, k, 'city') || meta(def.layer, k, 'province'); if (m) fields[k] = m; }
for (const [layer, keys] of Object.entries(PLAIN)) for (const k of keys) { const m = meta(layer, k, 'city'); if (m) fields[layer + '.' + k] = m; }

const civ = L.civ;
const cities = {};
const provinces = {}; // 省级回退值只存一份
const provOf = (c) => c.prov;
for (const c of civ.cities) {
  const ad = String(c.adcode), pr = String(provOf(c));
  const noStats = [710000, 810000, 820000].includes(c.prov);
  const o = { res: {} };
  for (const [g, def] of Object.entries(GROUPS)) {
    const C = L[def.layer].city, P = L[def.layer].province;
    const probe = def.keys.find((k) => C[k]);
    let lvl = null;
    if (probe && def.keys.some((k) => C[k]?.values?.[ad] != null)) lvl = 'city';
    else if (!noStats && def.keys.some((k) => P[k]?.values?.[pr] != null)) lvl = 'province';
    if (!lvl) continue;
    o.res[g] = lvl;
    const src = lvl === 'city' ? C : P, key = lvl === 'city' ? ad : pr;
    const dst = {};
    for (const k of def.keys) { const v = src[k]?.values?.[key]; if (v != null) dst[k] = r4(v); }
    if (lvl === 'city') o[g] = dst; else ((provinces[pr] || (provinces[pr] = {}))[g] = dst);
  }
  for (const [layer, keys] of Object.entries(PLAIN)) {
    const C = L[layer]?.city; if (!C) continue;
    if (noStats && ['agriculture', 'economy', 'livelihood', 'population', 'science'].includes(layer)) continue; // 大陆统计 / 模型摊分不覆盖港澳台
    for (const k of keys) { const v = C[k]?.values?.[ad]; if (v != null && v !== 0) (o.x || (o.x = {}))[layer + '.' + k] = r4(v); }
  }
  cities[ad] = o;
}

// ---- 全国对照值（31 省加权；加权依据写进 method） ----
const national = {}, natMethod = {};
for (const [g, def] of Object.entries(GROUPS)) {
  const P = L[def.layer].province, W = P[def.weight]?.values || {};
  for (const k of def.keys) {
    if (k === def.weight || typeof Object.values(P[k]?.values || {})[0] !== 'number') continue;
    let s = 0, w = 0;
    for (const [pr, v] of Object.entries(P[k]?.values || {})) { const ww = W[pr]; if (isNum(v) && isNum(ww)) { s += v * ww; w += ww; } }
    if (w) national[k] = r4(s / w);
  }
  natMethod[g] = `31 省值按 census.province.${def.weight} 加权平均`;
}
// 七普全国公报值优先（census.civ.national）
for (const [k, v] of Object.entries(L.census.civ?.national || {})) if (isNum(v) && (k in national)) national[k] = v;
{ // 年龄结构：367 个地级单位按七普人口加权
  const P = L.population.city, W = P.pop2020.values;
  for (const k of ['share0_14', 'share15_59', 'share60p', 'share65p', 'share80p', 'urbanRate2020']) {
    let s = 0, w = 0; for (const [ad, v] of Object.entries(P[k]?.values || {})) { const ww = W[ad]; if (isNum(v) && isNum(ww)) { s += v * ww; w += ww; } }
    if (w) national['population.' + k] = r4(s / w);
  }
  let a = 0, b = 0; for (const [ad, v] of Object.entries(P.pop2020.values)) { const v0 = P.pop2010?.values?.[ad]; if (isNum(v) && isNum(v0)) { a += v; b += v0; } }
  if (b) national['population.growth1020'] = r4((a / b - 1) * 100);
  natMethod.population = '367 个地级单位按七普常住人口加权；增长为合计七普 ÷ 合计六普 − 1';
}
{ // 上市公司构成（全国 = 各市合计）
  const C = L.cities.city;
  for (const k of ['listedA', 'listedManuf', 'listedFin', 'listedIT', 'listedStar', 'fortune500']) { let s = 0; for (const v of Object.values(C[k]?.values || {})) if (isNum(v)) s += v; national['cities.' + k] = s; }
  natMethod.cities = '各市合计（cities 图层，按注册地）';
}

// ---- 排名：人均 GDP、人口增长（与 civ 的人口 / GDP 排名同一批 367 个单位） ----
const ranked = civ.cities.filter((c) => c.rank?.of);
const rank = (get) => { const a = ranked.map((c) => [c.adcode, get(c)]).filter(([, v]) => isNum(v)).sort((x, y) => y[1] - x[1]); const m = {}; a.forEach(([ad], i) => (m[ad] = i + 1)); return [m, a.length]; };
const [gpcRank, gpcN] = rank((c) => c.gdpPerCap?.value ?? null);
const [grRank, grN] = rank((c) => L.population.city.growth1020?.values?.[c.adcode]);
for (const c of civ.cities) { const o = cities[c.adcode]; o.rank = { gdpPerCap: gpcRank[c.adcode] ?? null, growth: grRank[c.adcode] ?? null }; }

// ---- 每格：人口 + 主要土地覆盖（只给有归属城市的格） ----
const own = civ.hex.owner.values;
const LC = ['lcTree', 'lcShrub', 'lcGrass', 'lcCrop', 'lcBuilt', 'lcBare', 'lcSnow', 'lcWater', 'lcWetland'];
const T = L.terrain.hex, popH = L.population.hex.pop.values;
const hexPop = [], hexLc = [], hexLcShare = [];
for (let i = 0; i < grid.count; i++) {
  if (own[i] == null) { hexPop.push(null); hexLc.push(null); hexLcShare.push(null); continue; }
  hexPop.push(isNum(popH[i]) ? +popH[i].toPrecision(3) : null);
  let best = -1, bv = 0; LC.forEach((k, j) => { const v = T[k]?.values?.[i]; if (isNum(v) && v > bv) { bv = v; best = j; } });
  hexLc.push(best >= 0 ? best : null); hexLcShare.push(best >= 0 ? Math.round(bv * 100) : null);
}

const out = {
  id: 'cityview', title: '城市视图（精简汇总）', year: '2020–2025',
  sources: [{ name: '本项目各领域图层现算（census / population / economy / livelihood / cities / energy / mining / agriculture / transport / science / culture / terrain / civ）', publisher: 'chinaciv pipeline/86-cityview.mjs', url: 'sources/civ.md', license: '随各图层', retrieved: new Date().toISOString().slice(0, 10) }],
  cv: {
    note: '城市视图用：不含新数据，只是把各图层的城市级字段汇到一起。七普行业 / 职业 / 教育 / 民族在本市缺数据时用全省值（res = province），前端须标明。',
    fields, national, natMethod, rankOf: { gdpPerCap: gpcN, growth: grN },
    cities, provinces,
    countyPop: Object.fromEntries(Object.entries(L.population.county?.pop2020?.values || {}).filter(([, v]) => isNum(v))), countyPopSrc: 'population.county.pop2020（七普常住人口）',
    hexInfo: { lcKeys: LC.map((k) => k.slice(2)), lcSrc: 'terrain.hex.lc*（ESA WorldCover 份额）', popSrc: 'population.hex.pop', pop: hexPop, lc: hexLc, lcShare: hexLcShare },
  },
};
const file = writeLayer('cityview', out);
console.log('wrote', file, (fs.statSync(file).size / 1024).toFixed(0) + ' KB', Object.keys(cities).length, 'cities');
const cnt = (g, lv) => Object.values(cities).filter((o) => o.res[g] === lv).length;
for (const g of Object.keys(GROUPS)) console.log(g, 'city', cnt(g, 'city'), 'province', cnt(g, 'province'));
