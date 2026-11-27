// 80-civ：把 14 个领域图层合成为《文明》式图层 data/layers/civ.json（id "civ"，title "文明"）。
// 只读 data/grid.json、data/counties.json、data/layers/*.json，不联网，不引入任何新数字：
// 每个产出都是已有图层字段的线性组合（公式写在 civ.yieldFormulas 与 sources/civ.md）。
// 运行：node pipeline/80-civ.mjs && node pipeline/90-bundle.mjs
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadGrid, loadCounties, writeLayer } from '../lib/grid.mjs';

const grid = loadGrid();
const C = loadCounties();
const N = grid.count;
const H = grid.hexes;
const L = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data/layers', id + '.json'), 'utf8'));
const terrain = L('terrain'), population = L('population'), economy = L('economy'), livelihood = L('livelihood');
const census = L('census'), energy = L('energy'), mining = L('mining'), agriculture = L('agriculture');
const transport = L('transport'), science = L('science'), culture = L('culture'), religion = L('religion');
const cities = L('cities');
const hx = (layer, k) => { const f = layer.hex[k]; if (!f) throw new Error('missing hex field ' + layer.id + '.' + k); return f.values; };

const NOSTATS = new Set([710000, 810000, 820000]); // 台湾、香港、澳门：大陆统计不含
const isLand = (i) => H[i].land > 0;
// 格内有大陆县域面积才计产出（深圳与香港交界格等仍保留深圳部分）
const mainlandHex = new Uint8Array(N);
for (const u of Object.values(C.byAdcode)) if (!NOSTATS.has(u.prov)) for (const { hex } of u.hexes || []) mainlandHex[hex] = 1;
const inStats = (i) => isLand(i) && mainlandHex[i] === 1;
// 格内大陆县域面积占比：点要素类分量（文保、寺庙、矿点、电厂…）在与港澳台交界的格里乘以它，避免把港澳台的点算给大陆城市
const mlArea = new Float64Array(N), allArea = new Float64Array(N);
for (const u of Object.values(C.byAdcode)) for (const { hex, w } of u.hexes || []) { const a = w * (u.areaKm2 || 0); allArea[hex] += a; if (!NOSTATS.has(u.prov)) mlArea[hex] += a; }
const mlFrac = (i) => (allArea[i] > 0 ? mlArea[i] / allArea[i] : 1);
const TOTAL = 100000; // 每种产出全国（大陆，不含港澳台）合计 100,000 点

// ---------------------------------------------------------------- 产出 ----
// 一个分量 = 某个图层字段在大陆陆地格上的份额 × 权重 × TOTAL
function component(vals) {
  let s = 0;
  for (let i = 0; i < N; i++) if (inStats(i) && vals[i] > 0) s += vals[i];
  return { vals, sum: s };
}
function buildYield(parts) {
  const out = new Array(N).fill(null);
  for (const p of parts) { if (!p.stat) p.vals = p.vals.map((v, i) => (v > 0 ? v * mlFrac(i) : v)); p.c = component(p.vals); }
  for (let i = 0; i < N; i++) {
    if (!inStats(i)) continue;
    let y = 0;
    for (const p of parts) { const v = p.vals[i]; if (v > 0 && p.c.sum > 0) y += p.w * TOTAL * v / p.c.sum; }
    out[i] = y;
  }
  return out;
}
// 油气证据：
// - 石油「存在」= energy.resOil（OSM 油井 ≥10 或油田点）且（格内有油田点 / 所在县有油气田点 / 位于 USGS 构造沉积盆地）。
//   只取 0/1 存在，不用井数：OSM 油井数主要反映制图密度，不是产量（克拉玛依一地占全国 OSM 油井 36%，阿克苏占油田点 63%）。
// - 天然气：广东、海南的统计局天然气产量几乎全部来自南海海上气田，energy.gasOutputEst 却把它按陆上盆地格均摊（落到佛山、汕尾、临高等），
//   所以这两省只有格内有气田/油田点/油井时才计天然气（产出分量与资源都按此处理）。上海东海产量 energy 图层本来就没有摊到格。
const OFFSHORE_GAS_PROV = new Set([440000, 460000]);
const eOilWells = hx(energy, 'oilWells'), eOilFields = hx(energy, 'oilFields'), eGasFields = hx(energy, 'gasFields'), eSed = hx(energy, 'sedBasin');
const cOGF = energy.county.oilGasFields?.values || {};
const hasOilEvidence = (i) => !!hx(energy, 'resOil')[i] && ((eOilFields[i] || 0) > 0 || (cOGF[H[i].county] || 0) > 0 || !!eSed[i]);
const gasPointEvidence = (i) => (eGasFields[i] || 0) > 0 || (eOilFields[i] || 0) > 0 || (eOilWells[i] || 0) > 0;
const gasAllowed = (i) => !OFFSHORE_GAS_PROV.has(H[i].prov) || gasPointEvidence(i);
const oilPresence = H.map((h, i) => (h.land > 0 && hasOilEvidence(i) ? 1 : 0));
const gasMasked = hx(energy, 'gasOutputEst').map((v, i) => (H[i].land > 0 && gasAllowed(i) ? v : 0));

// ---- 县级输入值（县/市/省汇总直接用县自己的值，而不是把格产出再按面积×密度拆回去）----
// 县人口：2025 年末估计（population.county.pop2025 = 七普 × 所在市 2025/2020），缺失时回退七普
const cPop = { ...population.county.pop2020.values, ...(population.county.pop2025?.values || {}) }, cWp = population.county.wpPop2020?.values || {};
const mlCounties = Object.values(C.byAdcode).filter((u) => !NOSTATS.has(u.prov));
const countyPopOf = (u) => cPop[u.adcode] ?? cWp[u.adcode] ?? 0;
const fromCounty = (layer, field, fn) => () => { const v = layer.county[field].values; const o = {}; for (const u of mlCounties) { const x = fn ? fn(u) : v[u.adcode]; if (x != null) o[u.adcode] = x; } return o; };
const ecoCty = economy.county;
// 县 GDP：2025（economy.county.gdp2025），缺失时回退 2024
const cGdp = (ad) => ecoCty.gdp2025?.values[ad] ?? ecoCty.gdp2024.values[ad];
const countySecondary = () => { const o = {}; for (const u of mlCounties) { const g = cGdp(u.adcode), s = ecoCty.secondaryShare.values[u.adcode]; if (g != null && s != null) o[u.adcode] = g * s / 100; } return o; };
// R&D：按 sources/science.md 的同一公式在县一级重算：区域 R&D × (0.5 × 县人口份额 + 0.5 × 县科研机构点份额)；区域 = 广东各地市 / 直辖市 / 其余省
const countyRd = () => {
  const sp = science.county.sciencePoints.values, cityRd = science.city.rd2025.values, provRd = science.province.rd2025.values;
  const regionOf = (u) => (u.prov === 440000 && cityRd[u.city] != null ? 'c' + u.city : 'p' + u.prov);
  const regionTotal = (rk) => (rk[0] === 'c' ? cityRd[rk.slice(1)] : provRd[rk.slice(1)]);
  const agg = {};
  for (const u of mlCounties) { const rk = regionOf(u); const a = (agg[rk] = agg[rk] || { pop: 0, sp: 0 }); a.pop += countyPopOf(u); a.sp += sp[u.adcode] || 0; }
  // 广东省内没有地市值的县：省总额减去有地市值的部分
  const gdCity = Object.entries(cityRd).filter(([k]) => +k >= 440000 && +k < 450000).reduce((s, [, v]) => s + (v || 0), 0);
  const o = {};
  for (const u of mlCounties) {
    const rk = regionOf(u), a = agg[rk];
    let tot = regionTotal(rk); if (rk === 'p440000') tot = Math.max(0, (provRd[440000] || 0) - gdCity);
    if (!(tot > 0)) continue;
    const ps = a.pop > 0 ? countyPopOf(u) / a.pop : 0, ss = a.sp > 0 ? (sp[u.adcode] || 0) / a.sp : ps;
    o[u.adcode] = tot * (0.5 * ps + 0.5 * ss);
  }
  return o;
};
// 信众：与 religion.hex.believersEst 同口径（省调查比例 × 人口）；比例 = 该省格 believersEst 合计 ÷ 同省格人口合计
const countyBelievers = () => {
  const be = hx(religion, 'believersEst'), hp = hx(population, 'pop'), num = {}, den = {};
  for (let i = 0; i < N; i++) if (H[i].land > 0 && be[i] != null && hp[i] > 0) { num[H[i].prov] = (num[H[i].prov] || 0) + be[i]; den[H[i].prov] = (den[H[i].prov] || 0) + hp[i]; }
  const o = {}; for (const u of mlCounties) if (den[u.prov] > 0) o[u.adcode] = countyPopOf(u) * num[u.prov] / den[u.prov];
  return o;
};
// county: 县值来源；没有 county 的分量（格点模型类：发电、原煤、天然气、石油、foodIndex、faithScore）才把格值拆给县（split: 'area' 或 'areaDensity'）
const YIELD_DEF = {
  food: [
    { layer: 'agriculture', field: 'grain', stat: true, w: 0.5, vals: hx(agriculture, 'grain'), county: fromCounty(agriculture, 'grain'), countyFrom: 'agriculture.county.grain' },
    { layer: 'agriculture', field: 'foodIndex', w: 0.5, vals: hx(agriculture, 'foodIndex'), split: 'area' },
  ],
  production: [
    { layer: 'economy', field: 'gdpSecondary', stat: true, w: 0.6, vals: hx(economy, 'gdpSecondary'), county: countySecondary, countyFrom: 'economy.county.gdp2025 × secondaryShare' },
    { layer: 'energy', field: 'genEstGWh', w: 0.21, vals: hx(energy, 'genEstGWh'), split: 'areaDensity' },
    { layer: 'energy', field: 'coalOutputEst', w: 0.10, vals: hx(energy, 'coalOutputEst'), split: 'area' },
    { layer: 'energy', field: '石油存在（resOil 且有油田点/县油气田/沉积盆地，0/1）', label: '石油存在（有油田点、县油气田或沉积盆地的格记 1）', w: 0.01, vals: oilPresence, split: 'area' },
    { layer: 'energy', field: 'gasOutputEst（粤琼仅限有油气点的格）', label: '天然气产量估计（广东、海南只计有油气点的格）', w: 0.03, vals: gasMasked, split: 'area' },
    { layer: 'mining', field: 'mineralScore', w: 0.05, vals: hx(mining, 'mineralScore'), county: fromCounty(mining, 'mineralScore'), countyFrom: 'mining.county.mineralScore' },
  ],
  gold: [{ layer: 'economy', field: 'gdp', stat: true, w: 1, vals: hx(economy, 'gdp'), county: fromCounty(economy, 'gdp2025', (u) => cGdp(u.adcode)), countyFrom: 'economy.county.gdp2025（缺失回退 gdp2024）' }],
  science: [
    { layer: 'science', field: 'rdModel', stat: true, w: 0.5, vals: hx(science, 'rdModel'), county: countyRd, countyFrom: '区域 R&D × (0.5 县人口份额 + 0.5 县科研点份额)（与科技领域方法说明同一公式，县级重算）' },
    { layer: 'science', field: 'sciencePoints', w: 0.35, vals: hx(science, 'sciencePoints'), county: fromCounty(science, 'sciencePoints'), countyFrom: 'science.county.sciencePoints' },
    { layer: 'science', field: 'natureIndexShare', w: 0.15, vals: hx(science, 'natureIndexShare'), county: fromCounty(science, 'natureIndexShare'), countyFrom: 'science.county.natureIndexShare' },
  ],
  culture: [
    { layer: 'culture', field: 'cultureScore', w: 0.7, vals: hx(culture, 'cultureScore'), county: fromCounty(culture, 'cultureScore'), countyFrom: 'culture.county.cultureScore' },
    { layer: 'culture', field: 'tourismScore', w: 0.3, vals: hx(culture, 'tourismScore'), county: fromCounty(culture, 'tourismScore'), countyFrom: 'culture.county.tourismScore' },
  ],
  faith: [
    { layer: 'religion', field: 'faithScore', w: 0.5, vals: hx(religion, 'faithScore'), split: 'areaDensity' },
    { layer: 'religion', field: 'believersEst', stat: true, w: 0.5, vals: hx(religion, 'believersEst'), county: countyBelievers, countyFrom: '县人口 × 省调查比例（religion 同口径）' },
  ],
};
const YK = ['food', 'production', 'gold', 'science', 'culture', 'faith'];
const YLABEL = { food: '食物', production: '生产力', gold: '金币', science: '科技', culture: '文化', faith: '信仰' };
const Y = {};
for (const k of YK) Y[k] = buildYield(YIELD_DEF[k]);
const landStatsCount = H.filter((h, i) => inStats(i)).length;
const meanPerHex = TOTAL / landStatsCount;
const yieldScore = new Array(N).fill(null);
for (let i = 0; i < N; i++) if (inStats(i)) yieldScore[i] = YK.reduce((s, k) => s + Y[k][i] / meanPerHex, 0) / YK.length;
// 物理换算：1 点相当于多少原始量（只对单一分量的产出有意义）
const sumOf = (vals) => component(vals).sum;
const goldPerPoint = sumOf(hx(economy, 'gdp')) / TOTAL; // 亿元

// 显示用取整：≥10 保留 3 位有效数字，<10 保留 2 位小数；<0.005 记 0（空地）
const r = (v) => (v == null ? null : v < 0.005 ? 0 : v >= 10 ? +v.toPrecision(3) : Math.round(v * 100) / 100);

// ---------------------------------------------------------------- 地形 ----
const tBase = hx(terrain, 'base'), tRelief = hx(terrain, 'relief'), tFeature = hx(terrain, 'feature'), tOutside = hx(terrain, 'outside');
const terrainOut = new Array(N), reliefOut = new Array(N), featureOut = new Array(N);
for (let i = 0; i < N; i++) {
  if (!isLand(i)) { terrainOut[i] = tOutside[i] === 'ocean' ? 'ocean' : 'foreign'; reliefOut[i] = null; featureOut[i] = 'none'; continue; }
  terrainOut[i] = tBase[i];
  reliefOut[i] = tRelief[i] === 'mountain' ? 'mountains' : (tRelief[i] || (['ocean', 'coast', 'lake'].includes(tBase[i]) ? null : 'flat'));
  featureOut[i] = tFeature[i] || 'none';
}

// ---------------------------------------------------------------- 资源 ----
const RES = {
  // 战略
  coal: ['煤', 'strategic', 'energy.resCoal：原煤产量估算累计占全国 80% 的格'],
  oil: ['石油', 'strategic', 'energy.resOil（OSM 油井 ≥10 或油田点）且格内有油田点、所在县有油气田点或位于 USGS 构造沉积盆地；格数反映油田范围与 OSM 覆盖，不代表产量'],
  gas: ['天然气', 'strategic', 'energy.resGas：天然气产量估算累计占全国 50% 的格；广东、海南（产量来自海上）仅限格内有气田/油田点/油井'],
  uranium: ['铀', 'strategic', 'energy.resUranium / mining 铀矿点（数据极少）'],
  iron: ['铁', 'strategic', 'mining：该格得分最高矿种为铁'],
  aluminum: ['铝', 'strategic', 'mining：铝土矿/铝'],
  rareEarth: ['稀土', 'strategic', 'mining：稀土矿点'],
  lithium: ['锂', 'strategic', 'mining：锂矿点'],
  tungsten: ['钨', 'strategic', 'mining：钨矿点'],
  antimony: ['锑', 'strategic', 'mining：锑矿点'],
  alloyMetals: ['合金金属', 'strategic', 'mining：锰铬钒钛镍钴钼'],
  rareMetals: ['稀散金属', 'strategic', 'mining：铋镓锗铟铌钽等'],
  horses: ['马', 'strategic', 'agriculture：马匹数全国前 10% 的格（GLW4 2015）'],
  // 奢侈
  gold: ['黄金', 'luxury', 'mining：金矿点'],
  silver: ['白银', 'luxury', 'mining：银/铂族'],
  mercury: ['汞', 'luxury', 'mining：汞矿点'],
  jade: ['玉石', 'luxury', 'mining：玉石/宝石'],
  marble: ['大理石', 'luxury', 'mining：大理石'],
  salt: ['盐', 'luxury', 'mining：盐田/盐矿'],
  cotton: ['棉花', 'luxury', 'agriculture：产量前 60% 累计格'],
  tea: ['茶叶', 'luxury', 'agriculture：产量前 30% 累计格'],
  sugar: ['甘蔗', 'luxury', 'agriculture：产量前 30% 累计格'],
  tobacco: ['烟草', 'luxury', 'agriculture：产量前 20% 累计格'],
  fruit: ['水果', 'luxury', 'agriculture：水果坚果产值前 12% 累计格'],
  banana: ['香蕉', 'luxury', 'agriculture：产量前 30% 累计格'],
  // 加成
  copper: ['铜', 'bonus', 'mining：铜矿点'],
  leadZinc: ['铅锌', 'bonus', 'mining：铅锌矿点'],
  tin: ['锡', 'bonus', 'mining：锡矿点'],
  fertilizer: ['磷钾', 'bonus', 'mining：磷/钾盐'],
  industrialMinerals: ['非金属矿', 'bonus', 'mining：萤石石墨硼等'],
  stone: ['石料', 'bonus', 'mining：≥3 处采石场'],
  rice: ['稻米', 'bonus', 'agriculture：产量前 25% 累计格'],
  wheat: ['小麦', 'bonus', 'agriculture：产量前 25% 累计格'],
  maize: ['玉米', 'bonus', 'agriculture：产量前 25% 累计格'],
  soy: ['大豆', 'bonus', 'agriculture：产量前 20% 累计格'],
  potato: ['马铃薯', 'bonus', 'agriculture：产量前 15% 累计格'],
  rapeseed: ['油菜', 'bonus', 'agriculture：产量前 20% 累计格'],
  peanut: ['花生', 'bonus', 'agriculture：产量前 20% 累计格'],
  cattle: ['牛', 'bonus', 'agriculture：牛存栏前 10% 格'],
  sheep: ['羊', 'bonus', 'agriculture：羊存栏前 10% 格'],
  pigs: ['猪', 'bonus', 'agriculture：猪存栏前 12% 格'],
  poultry: ['家禽', 'bonus', 'agriculture：家禽前 12% 格'],
  fish: ['鱼', 'bonus', '临海格（agriculture.fishCandidate）且所在区县七普渔业生产人员占比 ≥ 全国 3 倍'],
};
const MINING_KEY = { rare_earth: 'rareEarth', lead_zinc: 'leadZinc', alloy_metals: 'alloyMetals', rare_metals: 'rareMetals', industrial_minerals: 'industrialMinerals' };
const candidates = Array.from({ length: N }, () => []);
const add = (i, k, from) => { if (RES[k]) candidates[i].push({ k, from }); };
const eRes = {
  coal: hx(energy, 'resCoal'),
  oil: H.map((h, i) => (h.land > 0 && hasOilEvidence(i) ? 1 : 0)),
  gas: hx(energy, 'resGas').map((v, i) => (v && H[i].land > 0 && gasAllowed(i) ? v : 0)),
  uranium: hx(energy, 'resUranium'),
};
const mRes = mining.civ.hexResource, aRes = hx(agriculture, 'resource'), fishCand = hx(agriculture, 'fishCandidate');
// 渔业：区县七普职业中类「渔业生产人员」占比（仅有区县长表的省份），全国值由各省值按长表就业人口加权
const provFisher = census.province.occ_fisher.values, provEmp = census.province.empSample.values;
let fN = 0, fD = 0;
for (const [p, v] of Object.entries(provFisher)) if (v != null && provEmp[p]) { fN += v * provEmp[p]; fD += provEmp[p]; }
const natFisher = fN / fD;
const cFisher = census.county.occ_fisher.values;
for (let i = 0; i < N; i++) {
  if (!isLand(i)) continue;
  for (const k of ['uranium', 'oil', 'gas', 'coal']) if (eRes[k][i]) add(i, k, 'energy');
  if (mRes[i]) add(i, MINING_KEY[mRes[i]] || mRes[i], 'mining');
  if (aRes[i]) add(i, aRes[i], 'agriculture');
  const cf = cFisher[H[i].county];
  if (fishCand[i] && cf != null && cf >= 3 * natFisher) add(i, 'fish', 'census+agriculture');
}
const resCount = {};
for (const c of candidates) for (const { k } of c) resCount[k] = (resCount[k] || 0) + 1;
const CLASS_RANK = { strategic: 0, luxury: 1, bonus: 2 };
const resourceOut = new Array(N).fill(null), resourceClassOut = new Array(N).fill(null), resourceAlt = {};
for (let i = 0; i < N; i++) {
  const c = candidates[i];
  if (!c.length) continue;
  c.sort((a, b) => {
    const ca = CLASS_RANK[RES[a.k][1]], cb = CLASS_RANK[RES[b.k][1]];
    if (ca !== cb) return ca - cb;
    if (a.k === 'oil' && b.k === 'gas') return -1; // 油气同格 → 石油（文明 6 无天然气）
    if (a.k === 'gas' && b.k === 'oil') return 1;
    return resCount[a.k] - resCount[b.k]; // 同类内越稀有越优先
  });
  resourceOut[i] = c[0].k; resourceClassOut[i] = RES[c[0].k][1];
  if (c.length > 1) resourceAlt[i] = c.slice(1).map((x) => x.k);
}

// ------------------------------------------------- 格 → 县/市/省 面积份额 ----
// 每个县的 hexes[{hex,w}] 中 w 为县面积落在该格的比例；格内县面积 = w × areaKm2
const hexParts = Array.from({ length: N }, () => []);
// 只用于没有县值的格点模型类分量：split 'area' 按面积；'areaDensity' 按 面积 × 县人口密度（电厂、寺庙多在人口密集一侧）。港澳台部分不参与拆分。
for (const u of Object.values(C.byAdcode)) for (const { hex, w } of u.hexes || []) {
  const area = w * (u.areaKm2 || 0), dens = (cPop[u.adcode] ?? cWp[u.adcode] ?? 0) / Math.max(u.areaKm2 || 1, 1);
  hexParts[hex].push({ county: u.adcode, city: u.city, prov: u.prov, lon: u.lon, lat: u.lat, a: area, b: area * dens, ml: !NOSTATS.has(u.prov) });
}
for (const parts of hexParts) {
  const ml = parts.filter((p) => p.ml);
  const ta = ml.reduce((s, p) => s + p.a, 0), tb = ml.reduce((s, p) => s + p.b, 0);
  for (const p of parts) { p.fa = !p.ml ? 0 : ta > 0 ? p.a / ta : 1 / ml.length; p.fb = !p.ml ? 0 : tb > 0 ? p.b / tb : p.fa; p.f = p.fa; }
}
// 县产出 = Σ 分量：有县值的分量 = 权重 × 100000 × 县值 / 大陆县值合计；没有县值的 = Σ 格分量 × 县在格内的份额
// 市、省 = 所辖县之和（保证 县 → 市 → 省 一致，且 GDP、二产、R&D、粮食、信众、文化/科研/矿产点不跨县界搬家）
const aggCounty = {};
for (const u of mlCounties) aggCounty[u.adcode] = { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0 };
const componentCountySums = {};
for (const k of YK) for (const p of YIELD_DEF[k]) {
  if (p.county) {
    const cv = p.county(); let s = 0; for (const v of Object.values(cv)) if (v > 0) s += v;
    p.countySum = s;
    if (s > 0) for (const [ad, v] of Object.entries(cv)) if (v > 0 && aggCounty[ad]) aggCounty[ad][k] += p.w * TOTAL * v / s;
  } else {
    for (let i = 0; i < N; i++) {
      const v = p.vals[i]; if (!(v > 0) || !(p.c.sum > 0) || !inStats(i)) continue;
      const y = p.w * TOTAL * v / p.c.sum;
      for (const q of hexParts[i]) if (q.ml && aggCounty[q.county]) aggCounty[q.county][k] += y * (p.split === 'area' ? q.fa : q.fb);
    }
  }
}
// GDP 为 0 的县（三沙西沙区/南沙区：economy 图层 chen-share 推算值为 0，实为无公开数据）金币记 null
const noGdpCounty = new Set(mlCounties.filter((u) => cGdp(u.adcode) === 0).map((u) => u.adcode));
function rollup(level) {
  const out = {};
  for (const u of mlCounties) {
    const key = u[level], a = aggCounty[u.adcode];
    const o = (out[key] = out[key] || { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0, noGdp: true });
    for (const k of YK) o[k] += a[k];
    if (!noGdpCounty.has(u.adcode)) o.noGdp = false;
  }
  return out;
}
for (const ad of noGdpCounty) aggCounty[ad].noGdp = true;
const aggCity = rollup('city'), aggProv = rollup('prov');

// ---------------------------------------------------------------- 奇观 ----
const wonders = [];
const cityOfHex = (h) => (h >= 0 && H[h] ? H[h].city : null);
function addWonder(w) {
  if (w.hex == null || w.hex < 0) return;
  const parts = hexParts[w.hex] || [];
  const cu = w.county != null ? C.byAdcode[w.county] : null;
  delete w.county;
  if (cu) w.city = cu.city;
  else if (parts.length > 1 && w.lon != null) { const best = parts.slice().sort((p, q) => ((p.lon - w.lon) ** 2 + (p.lat - w.lat) ** 2) - ((q.lon - w.lon) ** 2 + (q.lat - w.lat) ** 2))[0]; w.city = best.city; }
  else w.city = cityOfHex(w.hex);
  wonders.push(w);
}
// 1) 世界文化/混合遗产：按 2025 维基浏览量前 20（culture 图层 civ.wonders tier=world）
const cw = culture.civ.wonders;
for (const w of cw.filter((w) => w.tier === 'world').slice(0, 20)) addWonder({ id: 'whs-' + w.whsId, name: w.name, kind: 'heritage', lon: w.lon, lat: w.lat, hex: w.hex, rule: '中国世界文化/混合遗产，按 2025 年维基百科浏览量（zh+en）取前 20', metric: '维基浏览量 2025', value: w.views2025, unit: '次', rank: w.rank, source: 'https://whc.unesco.org/en/list/' + w.whsId, layer: 'culture' });
// 2) 世界自然遗产前 8
for (const w of cw.filter((w) => w.tier === 'natural').slice(0, 8)) addWonder({ id: 'whsn-' + w.whsId, name: w.name, kind: 'natural', lon: w.lon, lat: w.lat, hex: w.hex, rule: '中国世界自然遗产，按 2025 年维基百科浏览量取前 8', metric: '维基浏览量 2025', value: w.views2025, unit: '次', rank: w.rank, source: 'https://whc.unesco.org/en/list/' + w.whsId, layer: 'culture' });
// 3) 国家奇观：5A 景区/一级博物馆（不与世界遗产重合）浏览量前 8
for (const w of cw.filter((w) => w.tier === 'national').slice(0, 8)) addWonder({ id: (w.source === 'museum1' ? 'museum-' : 'a5-') + (w.wikiQid || w.rank), name: w.name, kind: w.source === 'museum1' ? 'museum' : 'park', lon: w.lon, lat: w.lat, hex: w.hex, rule: '5A 级景区与国家一级博物馆（排除世界遗产），按名录所链维基条目 2025 年浏览量取前 8', metric: '维基浏览量 2025', value: w.views2025, unit: '次', rank: w.rank, source: w.wiki ? 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(w.wiki) : 'culture 图层 civ.wonders', layer: 'culture' });
// 4) 大学：Nature Index 2026 Research Leaders（Share 2025）中国学术机构前 10
for (const p of science.points.filter((p) => p.kind === 'wonder')) {
  const u = science.points.find((q) => q.kind === 'university' && q.name === p.name);
  addWonder({ id: 'univ-' + (u?.props?.code || p.props.niPos), county: u?.props?.county, name: p.name, kind: 'university', lon: p.lon, lat: p.lat, hex: p.hex, rule: 'Nature Index 2026 Research Leaders 中国学术机构 Share 2025 前 10', metric: 'Nature Index Share 2025', value: p.props.niShare2025, unit: 'Share', rank: p.props.niPos, source: 'https://www.nature.com/nature-index/research-leaders/2026/institution/all/all/countries-China', layer: 'science' });
}
// 5) 大科学装置：国家重大科技基础设施中有独立坐标（Wikidata P625）的全部收录
for (const p of science.points.filter((p) => p.kind === 'big_science' && p.props.geo === 'wikidata')) {
  const qid = (p.props.geoRef || '').split('/').pop();
  const listSrc = p.props.src && !/Special:Search/.test(p.props.src) ? p.props.src : null;
  addWonder({ id: 'sci-' + qid, county: p.props.county, name: p.name, kind: 'science', lon: p.lon, lat: p.lat, hex: p.hex, rule: '国家重大科技基础设施中在 Wikidata 有独立坐标的装置（全部收录）', metric: '装置类型', value: p.props.type, unit: '', source: /^Q\d+$/.test(qid) ? 'https://www.wikidata.org/wiki/' + qid : p.props.geoRef, listSource: listSrc, layer: 'science' });
}
// 6) 宗教建筑：Wikidata 语言条目数排名，去掉已被世界遗产奇观包含者（与已入选世界遗产的主点或组成部分点 whs_part 相距 ≤ 2 km，或名称被包含），取前 10
const relList = religion.civ.wonders.list;
const kmDist = (a, b) => Math.hypot((a.lon - b.lon) * 111.32 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), (a.lat - b.lat) * 110.57);
const heritageIds = new Set(wonders.filter((x) => x.kind === 'heritage' && /^whs-/.test(x.id)).map((x) => +x.id.slice(4)));
const heritagePts = culture.points.filter((p) => (p.kind === 'whs' && heritageIds.has(+p.props.id)) || (p.kind === 'whs_part' && heritageIds.has(+p.props.whsId)));
let relN = 0;
const relSkipped = [];
for (const w of relList) {
  if (relN >= 10) break;
  const pt = religion.points.find((p) => p.props?.qid === w.qid);
  const near = pt && heritagePts.find((q) => kmDist(pt, q) <= 2);
  if (wonders.some((x) => x.kind === 'heritage' && x.name.includes(w.name)) || near) { relSkipped.push(w.name + (near ? '（属「' + near.name + '」）' : '')); continue; }
  addWonder({ id: 'rel-' + w.qid, county: pt?.props?.county, name: w.name, kind: w.ruin ? 'heritage' : 'religious', tradition: w.tradition, lon: pt?.lon ?? H[w.hex].lon, lat: pt?.lat ?? H[w.hex].lat, hex: w.hex, rule: '宗教建筑按 Wikidata 语言条目数（sitelinks）排名，去掉已包含在入选世界遗产奇观中者（相距 ≤2 km 或同名），取前 10' + (w.ruin ? '（遗址，按文化奇观计）' : ''), metric: 'Wikidata sitelinks', value: w.sitelinks, unit: '个语言', rank: w.rank, source: 'https://www.wikidata.org/wiki/' + w.qid, layer: 'religion' });
  relN++;
}
// 7) 工程：水电装机前 4、核电装机第 1、风电基地装机第 1（energy 图层电厂点，按装机）
const plants = energy.points.filter((p) => p.kind === 'power_plant' && p.props.capacityMW > 0 && !/抽水蓄能|蓄能/.test(p.name));
const topBy = (fuel, n) => plants.filter((p) => p.props.fuel === fuel).sort((a, b) => b.props.capacityMW - a.props.capacityMW).slice(0, n);
const FUEL = { hydro: '水电站', nuclear: '核电站', wind: '风电基地' };
for (const [fuel, n] of [['hydro', 4], ['nuclear', 1], ['wind', 1]]) topBy(fuel, n).forEach((p, k) => addWonder({ id: 'power-' + (p.props.id || p.name), county: p.props.county, name: p.name, kind: 'engineering', lon: p.lon, lat: p.lat, hex: p.hex, rule: `装机容量全国前 ${n} 的${FUEL[fuel]}（不含抽水蓄能）`, metric: '装机容量', value: p.props.capacityMW, unit: 'MW', rank: k + 1, source: 'energy 图层电厂点（' + (p.props.src || '') + '）', layer: 'energy' }));
// 8) 交通：旅客吞吐量第一机场、货物吞吐量第一港口、集装箱吞吐量第一港口
const airports = transport.points.filter((p) => p.kind === 'airport' && p.props.pax2025).sort((a, b) => b.props.pax2025 - a.props.pax2025);
if (airports[0]) { const p = airports[0]; addWonder({ id: 'airport-' + p.props.iata, name: p.name + '国际机场', kind: 'engineering', lon: p.lon, lat: p.lat, hex: p.hex, rule: '2025 年旅客吞吐量全国第一的机场', metric: '旅客吞吐量 2025', value: p.props.pax2025, unit: '人次', rank: 1, source: 'transport 图层（民航局 2025 机场生产统计公报）', layer: 'transport' }); }
const ports = transport.points.filter((p) => p.kind === 'port');
const portBy = (prop) => ports.filter((p) => p.props[prop] != null).sort((a, b) => b.props[prop] - a.props[prop])[0];
const portCargoKey = ports.length && Object.keys(ports[0].props).find((k) => /cargo/i.test(k));
const portTeuKey = ports.length && Object.keys(ports[0].props).find((k) => /teu/i.test(k));
const pc = portCargoKey && portBy(portCargoKey), pt = portTeuKey && portBy(portTeuKey);
if (pc) addWonder({ id: 'port-cargo-' + pc.hex, name: /港$/.test(pc.name) ? pc.name : pc.name + '港', kind: 'engineering', lon: pc.lon, lat: pc.lat, hex: pc.hex, rule: '2025 年港口货物吞吐量全国第一', metric: '货物吞吐量 2025', value: pc.props[portCargoKey], unit: '万吨', rank: 1, source: 'transport 图层（交通运输部 2025 港口统计）', layer: 'transport' });
if (pt && pt !== pc) addWonder({ id: 'port-teu-' + pt.hex, name: (/港$/.test(pt.name) ? pt.name : pt.name + '港') + '（集装箱）', kind: 'engineering', lon: pt.lon, lat: pt.lat, hex: pt.hex, rule: '2025 年港口集装箱吞吐量全国第一', metric: '集装箱吞吐量 2025', value: pt.props[portTeuKey], unit: '万TEU', rank: 1, source: 'transport 图层（交通运输部 2025 港口统计）', layer: 'transport' });
// 去重（同 id）
{ const seen = new Set(); for (let k = wonders.length - 1; k >= 0; k--) { if (seen.has(wonders[k].id)) wonders.splice(k, 1); else seen.add(wonders[k].id); } }
const wonderOut = new Array(N).fill(null);
for (const w of wonders) if (wonderOut[w.hex] == null) wonderOut[w.hex] = w.id;
const wondersByHex = {};
for (const w of wonders) (wondersByHex[w.hex] = wondersByHex[w.hex] || []).push(w.id);
const sharedHexWonders = Object.values(wondersByHex).filter((a) => a.length > 1).flatMap((a) => a.slice(1));

// ---------------------------------------------------------------- 城市 ----
const cityPts = new Map(cities.points.map((p) => [String(p.props.adcode), p]));
const cityHexOut = new Array(N).fill(null);
const ownerOut = H.map((h) => (h.land > 0 && h.city != null ? h.city : null));
const popC = population.city, ecoC = economy.city;
const cen = census.city, cenNat = census.civ.citizens.national;
const CIT = [['scientist', '科学家'], ['engineer', '工人'], ['farmer', '农民'], ['merchant', '商人'], ['artist', '文化'], ['doctor', '医生'], ['admin', '官员']];
// 七普职业大类 → 市民（census.civ.citizens.desc）；key 'engineer' 是沿用的字段名，实指「生产制造及有关人员」，工程技术人员算在科学家里
const CIT_DESC = { scientist: '科学研究 + 工程技术 + IT 服务人员', engineer: '生产制造及有关人员（字段名 engineer，实为产业工人；工程师计入科学家）', farmer: '农林牧渔生产及辅助人员', merchant: '社会生产服务和生活服务人员', artist: '文艺体育 + 新闻出版 + 教学人员', doctor: '卫生专业技术人员', admin: '单位负责人 + 办事人员' };
const hexPop = hx(population, 'pop'), occRes = hx(census, 'occRes');
const cityHexList = {};
for (let i = 0; i < N; i++) for (const p of hexParts[i]) (cityHexList[p.city] = cityHexList[p.city] || []).push([i, p.fa]);
const DIST_TYPE = { holy: 'holySite' };
const DIST_LABEL = { government: '政府广场', campus: '学院', industrial: '工业区', commercial: '商业中心', harbor: '港口', theater: '剧院广场', holySite: '圣地', aerodrome: '航空港', dam: '水坝', entertainment: '娱乐区', neighborhood: '社区' };
const SPEC_BY_YIELD = { food: '粮仓', production: '工矿重镇', gold: '商贸重镇', science: '科教重镇', culture: '文化名城', faith: '信仰圣地' };

// 国家先进制造业集群名 → 可读的产业标签（去掉「广州市、佛山市、」或「乌昌石」之类的城市前缀）
const CLUSTER_INDUSTRY = ['超高清视频和智能家电', '智能网联新能源汽车', '船舶与海洋工程装备', '特高压输变电装备', '丘陵山区农机装备', '智能农机装备', '现代农机装备', '电子信息先进制造', '铜基新材料', '现代煤化工', '高端能源装备', '光电子信息', '工程机械', '磁性材料', '生物制造', '生物医药', '超硬材料', '工业母机', '有色金属', '航空航天', '光伏', '航空', '汽车', '电气'];
function clusterLabel(t) {
  const s = String(t || '').replace(/^国家先进制造业集群[：:]/, '').replace(/集群$/, '');
  const hit = CLUSTER_INDUSTRY.find((k) => s.endsWith(k));
  if (hit) return hit + '集群';
  return s.replace(/^(?:[^、]*?(?:市|地区|州)、)*[^、]*?(?:市|地区|州)/, '') + '集群';
}
// 文字修正：错字、生僻异体字、过长的推导标签
const TITLE_FIX = { '大疙疸': '大疙瘩', '𬶍城': '鮀城' };
const fixTitle = (t) => { let x = String(t); for (const [a, b] of Object.entries(TITLE_FIX)) x = x.split(a).join(b); return x.replace(/^研究和试验发展重镇$/, '科研重镇'); };
const cityList = Object.values(C.cities).sort((a, b) => a.adcode - b.adcode);
const cityPop25 = (key) => popC.pop2025?.values[key] ?? popC.pop2020.values[key];
const totalPopStats = cityList.reduce((s, c) => s + (NOSTATS.has(c.prov) ? 0 : (cityPop25(c.adcode) || 0)), 0);
const outCities = [];
for (const c of cityList) {
  const ad = c.adcode, key = String(ad), pt = cityPts.get(key), pp = pt?.props || {};
  const noStats = NOSTATS.has(c.prov);
  const notes = [];
  // 人口
  let pop = null;
  if (popC.pop2025?.values[key] != null) {
    const est = !!popC.pop2025Est?.values[key], sec = !!popC.pop2025.secondary?.[key];
    pop = { value: popC.pop2025.values[key], year: 2025, scope: popC.pop2025Scope?.values[key] || undefined, src: 'population.city.pop2025（2025 年末常住人口' + (est ? '，按全省余额估算' : sec ? '，转引自统计公报汇编' : '，统计公报') + '）', est: est || undefined, secondary: sec || undefined, confidence: est ? 'low' : undefined };
  }
  else if (popC.popLatest.values[key] != null) pop = { value: popC.popLatest.values[key], year: popC.popLatest.years?.[key] ?? null, src: 'population.city.popLatest（维基百科信息框，低置信度）', confidence: 'low' };
  else if (popC.pop2020.values[key] != null) pop = { value: popC.pop2020.values[key], year: 2020, src: 'population.city.pop2020（第七次全国人口普查）' };
  else if (popC.popHKMO2021?.values[key] != null) pop = { value: popC.popHKMO2021.values[key], year: 2021, src: 'population.city.popHKMO2021（港澳 2021 人口普查）' };
  const g25 = ecoC.gdp2025?.values[key], gY = g25 != null ? 2025 : 2024, gK = 'gdp' + gY;
  const gdpRaw = g25 ?? ecoC.gdp2024.values[key];
  const gMethod = (gY === 2025 ? ecoC.gdpMethod2025?.values[key] : ecoC.gdpMethod.values[key]) || null, gSrc = (gY === 2025 ? ecoC.gdpSource2025?.values[key] : ecoC.gdpSource?.values[key]) || '';
  if (gdpRaw === 0) notes.push(`economy.city.${gK} 为 0（方法 ${gMethod || '?'}），视为无公开 GDP，记 null；金币产出也记 null`);
  const gdp = gdpRaw != null && gdpRaw !== 0 ? { value: gdpRaw, year: gY, method: gMethod, src: 'economy.city.' + gK + (gSrc ? '（' + gSrc + '）' : '') } : null;
  if (gdp && gdp.method && !/^reported|official/.test(gdp.method)) notes.push(`${gdp.year} GDP 为推算值（${gdp.method}），见 sources/economy.md`);
  if (noStats) notes.push(c.prov === 710000 ? '台湾省：暂无可比统计数据，产出与统计值记为 null' : '港澳：暂无可比统计数据，产出记为 null（人口取 2021 港澳普查）');
  // 产出
  const a = aggCity[ad];
  const yields = {};
  for (const k of YK) yields[k] = noStats || !a || (k === 'gold' && a.noGdp) ? null : r(a[k]);
  const offGrid = !(pt && pt.hex >= 0);
  if (offGrid && !noStats) notes.push('城市中心不在主网格内（hex 为 null）；产出只来自落在网格上的县域部分');
  // 市民
  let citizens = [], citRes = null;
  if (!noStats) {
    if (cen.cit_scientist.values[key] != null) {
      citRes = '地级（七普长表 10% 抽样，本市数据）';
      citizens = CIT.map(([k, label]) => ({ key: k, label, share: cen['cit_' + k].values[key] }));
    } else {
      const acc = {}; let wsum = 0; const resW = { 3: 0, 2: 0, 1: 0 };
      for (const [i, f] of cityHexList[ad] || []) {
        const w = (hexPop[i] || 0) * f; if (!(w > 0) || census.hex.cit_scientist.values[i] == null) continue;
        wsum += w; resW[occRes[i]] = (resW[occRes[i]] || 0) + w;
        for (const [k] of CIT) acc[k] = (acc[k] || 0) + w * census.hex['cit_' + k].values[i];
      }
      if (wsum > 0) {
        citRes = resW[3] / wsum >= 0.5 ? '区县级（七普区县长表按人口汇总）' : resW[2] / wsum >= 0.5 ? '地级' : '省级（本市无公开分职业数据，用全省构成代替，不代表本市）';
        citizens = CIT.map(([k, label]) => ({ key: k, label, share: acc[k] / wsum }));
      }
    }
    citizens = citizens.filter((x) => x.share != null).map((x) => ({ ...x, desc: CIT_DESC[x.key], share: +x.share.toFixed(4), natShare: cenNat['cit_' + x.key], ratio: +(x.share / cenNat['cit_' + x.key]).toFixed(2) })).sort((p, q) => q.share - p.share);
  }
  // 城区
  const districts = (pp.districts || []).map((d) => {
    const type = DIST_TYPE[d.type] || d.type;
    return { type, label: DIST_LABEL[type] || d.name, level: d.score >= 2.5 ? 3 : d.score >= 1 ? 2 : 1, score: d.score, evidence: d.evidence, layer: 'cities（由 science/transport/economy/culture/religion/energy/mining/census 推导）' };
  });
  // 特色
  let specialty = null;
  const sig = pp.signature;
  if (sig && /别称|产业特色/.test(sig.from)) {
    specialty = { title: sig.text, evidence: sig.from, src: sig.src || pp.zhwiki || null, derived: false };
    // 名片取自下辖某县（如「永康市·五金之都」）时，标出范围，并列出其他县级/市级产业别称，避免把一县的名片当成全市
    const m = /^(.+?)·/.exec(sig.text);
    if (m) specialty.scope = 'county:' + m[1];
    const others = (pp.nicknames || []).filter((n) => n.cat && n.cat !== 'name' && !sig.text.endsWith(n.nick)).map((n) => ({ title: (n.county ? n.county + '·' : '') + n.nick, src: n.src }));
    if (others.length) specialty.alsoKnown = others;
  }
  else if (sig && /集群/.test(sig.from)) {
    const cl = cities.lists.clusters.find((x) => x.cities.includes(key) && (x.name.includes(sig.text) || sig.text.includes(x.field)));
    specialty = { title: clusterLabel(cl ? cl.name : sig.text), evidence: sig.from + (cl ? '：' + cl.name : ''), src: cl?.src || null, derived: false, cluster: true };
  } else if (sig) specialty = { title: sig.text, evidence: sig.from + '（cities 图层，按七普行业就业区位商推导）', src: null, derived: true };
  else if (!noStats && a && pop && YK.reduce((s, k) => s + (yields[k] || 0), 0) >= 30) {
    const popShare = (cityPop25(key) || pop.value) / totalPopStats;
    let best = null;
    for (const k of YK) { const lq = yields[k] / TOTAL / popShare; if (!best || lq > best.lq) best = { k, lq }; }
    if (best && best.lq >= 1.5) specialty = { title: SPEC_BY_YIELD[best.k], evidence: `${YLABEL[best.k]}产出占全国 ${(yields[best.k] / TOTAL * 100).toFixed(2)}%，是人口份额（${(popShare * 100).toFixed(2)}%）的 ${best.lq.toFixed(1)} 倍（本图层推导）`, src: null, derived: true };
    else specialty = { title: '综合型城市', evidence: '没有一种产出达到人口份额的 1.5 倍（本图层推导）', src: null, derived: true };
  }
  if (specialty) specialty.title = fixTitle(specialty.title);
  if (specialty?.alsoKnown) for (const o of specialty.alsoKnown) o.title = fixTitle(o.title);
  // 人均 GDP：优先官方 economy.gdpPerCapita（与 GDP ÷ 最新常住人口相差 ≤15% 时）；否则用同年口径相除并标「估」
  let gdpPerCap = null;
  if (gdp && pop?.value) {
    const calc = gdp.value * 1e8 / pop.value, off = ecoC.gdpPerCapita?.values[key];
    if (off > 0 && Math.abs(off / calc - 1) <= 0.15) gdpPerCap = { value: off, src: 'economy.city.gdpPerCapita（官方或维基实报）', est: false };
    else gdpPerCap = { value: Math.round(calc), src: `GDP(${gdp.year}) ÷ 常住人口(${pop.year ?? '?'})`, est: pop.year !== gdp.year || !!pop.est || !/^reported|official/.test(gdp.method || ''), offMismatch: off > 0 ? off : undefined };
  }
  if (pop && popC.pop2020.values[key] != null) pop.census2020 = popC.pop2020.values[key];
  if (pt && pt.hex >= 0 && cityHexOut[pt.hex] == null) cityHexOut[pt.hex] = ad;
  outCities.push({
    adcode: ad, name: c.name, prov: c.prov, provName: c.provName, lon: pt?.lon ?? null, lat: pt?.lat ?? null, hex: offGrid ? null : pt.hex,
    kind: c.kind, tier: pp.tier ?? null, tierName: pp.tierName ?? null, pop, gdp, gdpPerCap, yields, rank: {}, specialty, districts,
    citizens, citizenResolution: citRes, wonders: wonders.filter((w) => w.city === ad).map((w) => w.id), notes,
  });
}
// 排名
const rankBy = (getter, name) => {
  const arr = outCities.filter((c) => getter(c) != null).sort((p, q) => getter(q) - getter(p));
  arr.forEach((c, k) => { c.rank[name] = k + 1; });
};
rankBy((c) => c.gdp?.value, 'gdp');
// 人口按同一口径（2025 年末常住人口，population.city.pop2025，全部城市都有）排名
rankBy((c) => (NOSTATS.has(c.prov) ? null : cityPop25(String(c.adcode)) ?? null), 'pop');
rankBy((c) => c.gdpPerCap?.value, 'gdpPerCap');
// 产出排名只排网格上有产出、且有 GDP 的城市（三沙等离网单位不排）；任一产出为 null 时不排总分
const yRankable = (c) => c.hex != null && c.gdp != null;
for (const k of YK) rankBy((c) => (yRankable(c) ? c.yields[k] : null), k);
rankBy((c) => (yRankable(c) && YK.every((k) => c.yields[k] != null) ? YK.reduce((s, k) => s + c.yields[k], 0) : null), 'total');
const rankOf = {}; for (const c of outCities) for (const k of Object.keys(c.rank)) rankOf[k] = Math.max(rankOf[k] || 0, c.rank[k]);
for (const c of outCities) { c.rank.of = rankOf.total || 0; c.rank.ofBy = rankOf; c.rank.popBasis = '2025 年末常住人口'; }

// ---------------------------------------------------------------- 省 / 全国 ----
const provNames = {};
for (const u of Object.values(C.byAdcode)) provNames[u.prov] = u.provName;
const provPop = (p) => population.province.pop2025?.values[p] ?? population.province.popLatest?.values[p] ?? population.province.pop2024?.values[p] ?? population.province.pop2020.values[p] ?? null;
const provPopSrc = (p) => (population.province.pop2025?.values[p] != null ? 'population.province.pop2025（2025 年末）' : population.province.popLatest?.values[p] != null ? 'population.province.popLatest' : population.province.pop2024?.values[p] != null ? 'population.province.pop2024（2024 年末）' : 'population.province.pop2020（七普）');
const resByProv = {};
for (let i = 0; i < N; i++) if (resourceOut[i] && isLand(i)) { const o = (resByProv[H[i].prov] = resByProv[H[i].prov] || {}); o[resourceOut[i]] = (o[resourceOut[i]] || 0) + 1; }
const outProv = Object.keys(provNames).map(Number).sort((a, b) => a - b).map((p) => {
  const a = aggProv[p], no = NOSTATS.has(p);
  const yields = {}; for (const k of YK) yields[k] = no || !a ? null : r(a[k]);
  const pop = provPop(p), gdp25 = economy.province.gdp2025?.values[p], gdp = gdp25 ?? economy.province.gdp2024.values[p] ?? null, gdpY = gdp25 != null ? 2025 : 2024;
  const share = {}; if (!no) for (const k of YK) share[k] = +(yields[k] / TOTAL).toFixed(4);
  const popShare = pop && !no ? pop / Object.keys(provNames).filter((x) => !NOSTATS.has(+x)).reduce((s, x) => s + (provPop(x) || 0), 0) : null;
  const lq = {}; if (popShare) for (const k of YK) lq[k] = +(share[k] / popShare).toFixed(2);
  const strongest = popShare ? YK.slice().sort((x, y) => lq[y] - lq[x])[0] : null;
  const topCities = outCities.filter((c) => c.prov === p && c.yields.gold != null).sort((x, y) => y.yields.gold - x.yields.gold).slice(0, 3).map((c) => c.adcode);
  const res = Object.entries(resByProv[p] || {}).sort((x, y) => y[1] - x[1]).slice(0, 6).map(([k, n]) => ({ key: k, label: RES[k][0], hexes: n }));
  return {
    adcode: p, name: provNames[p], pop: pop != null ? { value: pop, src: provPopSrc(p) } : null,
    gdp: gdp != null ? { value: gdp, year: gdpY, src: 'economy.province.gdp' + gdpY } : null, yields, share, perCapitaVsNational: lq, strongest,
    summary: no ? '暂无可比统计数据' : `最突出：${YLABEL[strongest]}（人均约为全国的 ${+lq[strongest].toPrecision(2)} 倍）`,
    topCities, resources: res, wonders: wonders.filter((w) => w.hex >= 0 && H[w.hex].prov === p).map((w) => w.id),
  };
});
const nationPop = outProv.reduce((s, p) => s + (NOSTATS.has(p.adcode) ? 0 : p.pop?.value || 0), 0);
const nation = {
  scope: '中国大陆 31 省（不含港澳台）',
  yields: Object.fromEntries(YK.map((k) => [k, TOTAL])),
  pointMeaning: {
    gold: `1 金币 ≈ ${goldPerPoint.toFixed(2)} 亿元 GDP（2025；按格摊分的 GDP 合计 ${Math.round(sumOf(hx(economy, 'gdp')))} 亿元，与 31 省公布值合计 ${Math.round(Object.entries(economy.province.gdp2025.values).reduce((s, [p, v]) => s + (NOSTATS.has(+p) ? 0 : v || 0), 0))} 亿元的差异来自县级摊分取整）`,
    food: '50% 粮食产量（2025 校准）+ 50% 食物指数（种植业产值 + 牲畜）',
    production: '60% 第二产业增加值 + 21% 估算发电量 + 19% 采掘（煤 10%、石油存在 1%、气 3%、矿产 5%）',
    science: '50% R&D 经费（摊分）+ 35% 科研机构加权点 + 15% Nature Index 份额',
    culture: '70% 文化得分 + 30% 旅游得分',
    faith: '50% 宗教场所得分 + 50% 信众估计',
  },
  landHexes: landStatsCount, meanYieldPerHex: +meanPerHex.toFixed(3),
  pop: { value: nationPop, src: 'population.province（各省最新常住人口合计）' },
  gdp: { value: Math.round(Object.entries(economy.province.gdp2025.values).reduce((s, [p, v]) => s + (NOSTATS.has(+p) ? 0 : v || 0), 0)), year: 2025, unit: '亿元', src: 'economy.province.gdp2025 合计' },
  rdTotal: { value: Math.round(Object.values(science.province.rd2025.values).reduce((s, v) => s + (v || 0), 0)), unit: '亿元', src: 'science.province.rd2025 合计' },
  resources: Object.fromEntries(Object.keys(RES).map((k) => [k, resourceOut.filter((x) => x === k).length])),
  wonders: wonders.length, cities: outCities.length,
};
// 顶栏芯片的真实量（点数只用于排行；芯片显示真实统计量）。全国口径取国家统计局 2025 年统计公报（raw/economy/y2025/nbs_2025.html）
{
  const psum = (layer, field) => Object.entries(layer.province?.[field]?.values || {}).reduce((s, [p, v]) => s + (NOSTATS.has(+p) ? 0 : +v || 0), 0);
  const nbs = (economy.national2025 || economy.meta?.national2025 || {}).nbs || {};
  const culture = L('culture'), religion = L('religion');
  nation.real = {
    pop: { value: nationPop, unit: '人', scope: '31 省合计', nbs: 1404890000, nbsNote: '国家统计局 2025 年统计公报：年末全国人口 140,489 万人（含现役军人等不分省人口）', src: '各省 2025 年末常住人口（统计公报）' },
    gold: { value: nation.gdp.value, unit: '亿元', scope: '31 省合计', nbs: nbs.gdp ?? null, nbsNote: nbs.gdp ? `国家统计局 2025 年统计公报：全国 GDP ${nbs.gdp.toLocaleString('en-US')} 亿元（全国核算与分省核算不完全相等）` : '', src: '各省 2025 年地区生产总值' },
    food: { value: +psum(agriculture, 'grainOutput2025').toFixed(1), unit: '万吨', label: '2025 年粮食产量', src: '国家统计局 2025 年分省粮食产量（31 省合计）' },
    production: { value: nbs.secondary ?? Math.round(psum(economy, 'secondary2025')), unit: '亿元', label: '2025 年第二产业增加值', src: nbs.secondary ? '国家统计局 2025 年统计公报' : '各省 2025 年第二产业增加值合计' },
    science: { value: nation.rdTotal.value, unit: '亿元', label: '2025 年研究与试验发展（R&D）经费', src: '各省 R&D 经费（31 省合计）' },
    culture: culture ? { value: psum(culture, 'a5'), unit: '处', label: '国家 5A 级旅游景区', also: { value: psum(culture, 'museum1'), unit: '座', label: '国家一级博物馆' }, src: '文旅部 5A 级景区名录；国家文物局一级博物馆名录（经维基百科转录）' } : null,
    faith: religion ? { value: psum(religion, 'sites'), unit: '处', label: '宗教场所（开放地图点位）', src: 'OpenStreetMap / Wikidata 点位，非宗教部门登记数' } : null,
    unemployment: { value: 5.1, avg: 5.2, unit: '%', label: '城镇调查失业率（2025 年末）', src: '国家统计局 2025 年统计公报：年末全国城镇调查失业率 5.1%，全年平均 5.2%' },
  };
}

// ---------------------------------------------------------------- 输出 ----
const col = (label, unit, desc, values) => ({ label, unit, desc, values });
const tableCols = (agg, keys, filterNo) => {
  const cols = {};
  for (const k of YK) {
    const v = {}; for (const ad of keys) { const a = agg[ad]; if (a && !filterNo(ad)) v[ad] = k === 'gold' && a.noGdp ? null : r(a[k]); }
    const src = YIELD_DEF[k].map((p) => `${Math.round(p.w * 100)}% ${p.county ? p.countyFrom : p.field + '（格值按' + (p.split === 'area' ? '面积' : '面积×县人口密度') + '份额拆给县）'}`).join(' + ');
    cols[k] = col(YLABEL[k], '点', `县值汇总（市、省 = 所辖县之和）：${src}；全国合计 ${TOTAL}。公式见 civ.yieldFormulas`, v);
  }
  const t = {}; for (const ad of keys) { const a = agg[ad]; if (a && !filterNo(ad)) t[ad] = r(YK.reduce((s, k) => s + a[k], 0)); }
  cols.yieldTotal = col('六项产出合计', '点', '食物+生产力+金币+科技+文化+信仰', t);
  return cols;
};
const countyKeys = Object.keys(C.byAdcode);
const countyCols = tableCols(aggCounty, countyKeys, (ad) => NOSTATS.has(C.byAdcode[ad].prov));
const cityCols = tableCols(aggCity, outCities.map((c) => c.adcode), (ad) => NOSTATS.has(C.cities[ad]?.prov));
cityCols.specialty = col('城市特色', '', 'cities 别称/名片/集群，或本图层推导（derived）', Object.fromEntries(outCities.filter((c) => c.specialty).map((c) => [c.adcode, c.specialty.title])));
cityCols.districtCount = col('城区数', '个', 'cities 图层推导的城区', Object.fromEntries(outCities.map((c) => [c.adcode, c.districts.length])));
cityCols.wonderCount = col('奇观数', '座', '本图层奇观所在格归属本市', Object.fromEntries(outCities.map((c) => [c.adcode, c.wonders.length])));
cityCols.goldPerCapita = col('人均金币', '点/万人', '金币 ÷ 人口（万人）', Object.fromEntries(outCities.filter((c) => c.yields.gold != null && c.pop).map((c) => [c.adcode, +(c.yields.gold / (c.pop.value / 1e4)).toPrecision(3)])));
const provCols = tableCols(aggProv, outProv.map((p) => p.adcode), (ad) => NOSTATS.has(+ad));

const resourceCatalog = Object.fromEntries(Object.entries(RES).map(([k, [label, cls, rule]]) => [k, { label, class: cls, rule, hexes: resourceOut.filter((x) => x === k).length, candidates: resCount[k] || 0 }]));
const layer = {
  id: 'civ', title: '文明', year: '2020–2026（随各领域图层）',
  sources: [{ name: '本项目 14 个领域图层合成（data/layers/*.json）', publisher: '国家统计局等（本项目合成，详见百科）', url: 'sources/civ.md', license: '随各图层', retrieved: new Date().toISOString().slice(0, 10) }],
  hex: {
    food: col('食物', '点', '50% 粮食产量（agriculture.grain，SPAM2010 格局校准到统计局 2025 分省总产）+ 50% 食物指数（种植业产值 + 牲畜单位）', Y.food.map(r)),
    production: col('生产力', '点', '60% 第二产业增加值（economy）+ 21% 估算发电量 + 10% 原煤 + 1% 石油存在（0/1，不用 OSM 井数）+ 3% 天然气（energy；粤琼海上产量不摊到陆上）+ 5% 矿产得分（mining）', Y.production.map(r)),
    gold: col('金币', '点', `= GDP 份额 × 100000（economy.hex.gdp，县级 GDP 摊分）；1 点 ≈ ${goldPerPoint.toFixed(2)} 亿元`, Y.gold.map(r)),
    science: col('科技', '点', '50% R&D 经费摊分（rdModel）+ 35% 科研机构加权点 + 15% Nature Index 份额（science）', Y.science.map(r)),
    culture: col('文化', '点', '70% cultureScore + 30% tourismScore（culture）', Y.culture.map(r)),
    faith: col('信仰', '点', '50% 宗教场所得分 faithScore + 50% 信众估计 believersEst（religion；信众为省级调查比例 × 格人口）', Y.faith.map(r)),
    yieldScore: col('综合产出', '倍全国格均值', '六项产出各除以全国格均值后取平均（1 = 平均）', yieldScore.map((v) => (v == null ? null : +v.toPrecision(3)))),
    terrain: col('地形', '', 'terrain.base；网格外围为 ocean/foreign', terrainOut),
    relief: col('起伏', '', 'terrain.relief（mountain→mountains）', reliefOut),
    feature: col('地貌', '', 'terrain.feature', featureOut),
    resource: col('资源', '', '优先级：战略 > 奢侈 > 加成；同类内越稀有越优先；油气同格取石油', resourceOut),
    resourceClass: col('资源类别', '', 'strategic/luxury/bonus', resourceClassOut),
    cityHex: col('城市中心', 'adcode', 'cities 图层城市中心所在格', cityHexOut),
    owner: col('归属城市', 'adcode', 'grid.hexes[i].city（格内面积最大的县所属地级单位）', ownerOut),
    wonder: col('奇观', 'id', `见 wonders[]；同格多个奇观时只记第一个（${sharedHexWonders.length} 座与其他奇观同格，不出现在此列，完整列表见 wonders[].hex 或 wondersByHex）`, wonderOut),
  },
  county: countyCols, city: cityCols, province: provCols,
  cities: outCities, wonders, wondersByHex, nation, provinces: outProv, resources: resourceCatalog, resourceAlternatives: resourceAlt,
  civ: {
    yieldFormulas: Object.fromEntries(YK.map((k) => [k, { total: TOTAL, parts: YIELD_DEF[k].map((p) => ({ layer: p.layer, field: p.field, label: p.label, weight: p.w, nationalSum: +p.c.sum.toPrecision(6), countyFrom: p.county ? p.countyFrom : null, countySum: p.county ? +p.countySum.toPrecision(6) : null, countySplit: p.county ? null : p.split })), formula: `${YLABEL[k]}[格 i] = Σ 权重 × 100000 × 字段[i] / 全国大陆陆地格合计；${YLABEL[k]}[县] = Σ 权重 × 100000 × 县值 / 大陆县值合计（无县值的分量用格值拆分）` }])),
    yieldNotes: ['只有港澳台县域的格产出为 null（暂无可比统计数据）；与港澳交界的格保留大陆部分：统计摊分类分量（GDP、第二产业、R&D、粮食、信众）原样保留（港澳为 null），点要素类分量乘以格内大陆面积占比；大陆陆地格无数据记 0', '县产出直接用县自己的值：GDP、二产（GDP×二产占比）、粮食、R&D（县级重算）、信众（县人口×省比例）、文化/旅游得分、科研点、Nature Index、矿产得分；只有发电、原煤、天然气、石油存在、foodIndex、faithScore 这些格点模型分量没有县值，用格值按面积（或面积×县人口密度）份额拆给县', '市、省产出 = 所辖县之和；因此城市金币与经济图层的县级 GDP 合计一致（不一定等于 economy.city.gdp2025：城市值与县值合计本身可能有差）', 'GDP 为 0 的县（三沙）金币记 null', 'yieldScore = 六项产出各 ÷ 全国格均值 后取平均', '显示取整：≥10 保留 3 位有效数字，<10 保留 2 位小数，<0.005 记 0'],
    resourceRules: { priority: '候选来自 energy.res*（石油、天然气加证据过滤）、mining.civ.hexResource、agriculture.hex.resource、渔业规则；同格多个候选时：战略 > 奢侈 > 加成；同类内全国候选格数少者（更稀有）优先；石油与天然气同格取石油', oil: RES.oil[2], gas: RES.gas[2], nonStats: '台湾、香港、澳门的格没有产出（null），但矿产（mining，OSM/USGS 点）与农业（SPAM 作物格局）资源照常标出：资源是地理事实，不依赖大陆统计口径', precision: '农业资源来自 SPAM2010 格局（部分按省级总量校准），精度只到作物格局，例如重庆的茶叶格数（58）多于任何地级市，是 SPAM 茶园格局在重庆大面积铺开的结果，不代表重庆茶叶产量全国第一', fish: `临海格且所在区县七普「渔业生产人员」占比 ≥ 全国 ${(natFisher * 100).toFixed(3)}% 的 3 倍（仅有区县职业长表的省份）`, catalog: '见 resources', alternatives: 'resourceAlternatives[hex] 列出被压下的其他候选' },
    districtRules: { source: 'cities 图层 props.districts（规则见 cities.civ.districtRules）', level: 'score ≥ 2.5 → 3 级；1 ≤ score < 2.5 → 2 级；其余 1 级', rename: 'holy → holySite', notUsed: '军营（encampment）、航天港（spaceport）不收录（本项目不收录军事设施）；引水渠（aqueduct）无数据依据，未生成', rules: cities.civ.districtRules },
    citizenRules: { source: 'census 七普长表职业构成 cit_*', mapping: census.civ.citizens.desc, resolution: '有地级长表的 124 个城市用本市值；其余由格值（区县级或省级）按人口汇总，并在 citizenResolution 注明；省级代替值不代表本市', national: cenNat },
    specialtyRules: { order: '1) cities 别称/产业特色（维基百科，附 URL）；2) 国家先进制造业集群；3) cities 按七普就业区位商推导（derived）；4) 本图层：人口份额倍数最大的产出 ≥1.5 倍 → 粮仓/工矿重镇/商贸重镇/科教重镇/文化名城/信仰圣地（derived）' },
    wonderRules: ['世界文化/混合遗产：2025 维基浏览量前 20', '世界自然遗产：前 8', '5A/一级博物馆（非世界遗产）：前 8', 'Nature Index 2026 中国学术机构前 10', '国家重大科技基础设施：有 Wikidata 坐标者全收', '宗教建筑：Wikidata sitelinks 排名，去掉属于入选世界遗产者（≤2 km 或同名）后前 10；本次去掉：' + relSkipped.join('、'), `hex.wonder 每格一座：${sharedHexWonders.length} 座与其他奇观同格（${sharedHexWonders.join(', ')}），见 wondersByHex`, '工程：水电装机前 4、核电第 1、风电第 1', '交通：机场旅客、港口货物、港口集装箱各第 1'],
  },
};
const file = writeLayer('civ', layer);
const size = fs.statSync(file).size;
console.log('wrote', file, (size / 1e6).toFixed(2), 'MB;', outCities.length, 'cities;', wonders.length, 'wonders');
