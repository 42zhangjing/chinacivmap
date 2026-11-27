// livelihood 领域：收入、消费、工资、住房、医疗、预期寿命 → data/layers/livelihood.json
//   node pipeline/livelihood-fetch.mjs   # 下载（有缓存）
//   node pipeline/livelihood.mjs         # 由缓存重建图层
import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import * as cheerio from 'cheerio';
import { ROOT, loadGrid, loadCounties, hexOfLonLat, writeLayer, roundArr } from '../lib/grid.mjs';
import { buildBulletinTable, buildHhkTable } from './livelihood-bulletins.mjs';

const RAW = path.join(ROOT, 'raw/livelihood');
const RETRIEVED = '2026-11-26';
const G = loadGrid();
const C = loadCounties();
const N = G.hexes.length;

function readCsv(file) {
  const s = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).join('\n');
  return Papa.parse(s, { header: true, dynamicTyping: true, skipEmptyLines: true }).data;
}
const r1 = (v, d = 1) => (v == null || !isFinite(v) ? null : +v.toFixed(d));

// ---------------- 省级：统计年鉴2025 转录 ----------------
const prov = readCsv(path.join(RAW, 'transcribed/ndsj2025_province.csv'));
const NAT = prov.find((r) => r.adcode === 100000);
const P = Object.fromEntries(prov.filter((r) => r.adcode !== 100000).map((r) => [r.adcode, r]));
const housing = Object.fromEntries(readCsv(path.join(RAW, 'transcribed/census2020_housing.csv')).map((r) => [r.adcode, r]));

// 预期寿命：CCDC Weekly 2023;5(2) 表1（GBD 2019 估计，省级）——直接解析 Europe PMC 全文 XML
const PROV_EN = { Beijing: 110000, Tianjin: 120000, Hebei: 130000, Shanxi: 140000, 'Inner Mongolia': 150000, Liaoning: 210000, Jilin: 220000, Heilongjiang: 230000, Shanghai: 310000, Jiangsu: 320000, Zhejiang: 330000, Anhui: 340000, Fujian: 350000, Jiangxi: 360000, Shandong: 370000, Henan: 410000, Hubei: 420000, Hunan: 430000, Guangdong: 440000, Guangxi: 450000, Hainan: 460000, Chongqing: 500000, Sichuan: 510000, Guizhou: 520000, Yunnan: 530000, Tibet: 540000, Xizang: 540000, Shaanxi: 610000, Gansu: 620000, Qinghai: 630000, Ningxia: 640000, Xinjiang: 650000 };
const lifeExp = {};
{
  const s = fs.readFileSync(path.join(RAW, 'ccdc/PMC9902745.xml'), 'utf8');
  const t0 = s.indexOf('<table-wrap');
  const tb = s.slice(t0, s.indexOf('</table-wrap>', t0));
  for (const row of tb.split(/<tr[\s>]/).slice(1)) {
    const cells = row.replace(/^[^>]*>/, '').split(/<\/t[dh]>/).map((c) => c.replace(/<[^>]+>/g, '').trim()).filter(Boolean);
    const nums = cells.filter((x) => /^\d+(\.\d+)?$/.test(x)).map(Number);
    if (nums.length < 9) continue;
    const ad = PROV_EN[cells[0]] ?? (/mainland/i.test(cells[0]) ? 100000 : null);
    if (ad == null) { console.warn('LE row unmatched', cells[0]); continue; }
    lifeExp[ad] = { both: nums[3], men: nums[4], women: nums[5], both1990: nums[0] };
  }
}
// Global Data Lab 2022（经 en.wikipedia 列表转载）
const lifeExpGdl = {};
{
  const j = JSON.parse(fs.readFileSync(path.join(RAW, 'wiki/en-List_of_Chinese_provincial-level_divisions_by_life_expectancy.json'), 'utf8'));
  const $ = cheerio.load(j.parse.text);
  $('table.wikitable').eq(0).find('tr').each((i, tr) => {
    const c = $(tr).find('td,th').map((k, x) => $(x).text().trim()).get();
    const ad = PROV_EN[c[0]];
    if (ad && c.length >= 13) lifeExpGdl[ad] = +c[8];
  });
}

// ---------------- 省级 2025：各省 2025 年统计公报（红黑统计公报库全文转载）+ 全国公报 + 平均工资转录 ----------------
const HK = buildHhkTable();
fs.writeFileSync(path.join(RAW, 'hhk/parsed.json'), JSON.stringify(HK, null, 1));
// 全国 2025：国家统计局《中华人民共和国2025年国民经济和社会发展统计公报》
const NAT25 = (() => {
  const f = path.join(RAW, 'nbs/gb2025.htm');
  if (!fs.existsSync(f)) return null;
  const t = fs.readFileSync(f, 'utf8').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '')
    .replace(/[\s　]+/g, '').replace(/[\[［]\d+[\]］]/g, '');
  const g = (re) => { const m = t.match(re); return m ? +m[1] : null; };
  const o = {
    income: g(/全国居民人均可支配收入(\d+)元/), incomeUrban: g(/城镇居民人均可支配收入(\d+)元/), incomeRural: g(/农村居民人均可支配收入(\d+)元/),
    consumption: g(/全国居民人均消费支出(\d+)元/), consumptionUrban: g(/城镇居民人均消费支出(\d+)元/), consumptionRural: g(/农村居民人均消费支出(\d+)元/),
    incomeGrowth: g(/全国居民人均可支配收入\d+元，比上年增长(\d+(?:\.\d+)?)%/),
    pop: g(/年末全国人口(\d+)万人/), doctors: g(/执业医师和执业助理医师(\d+(?:\.\d+)?)万人/), beds: g(/医疗卫生机构床位(\d+(?:\.\d+)?)万张/),
  };
  o.doctorsPer1k = o.doctors && o.pop ? +(o.doctors / o.pop * 1000).toFixed(2) : null;
  o.bedsPer1k = o.beds && o.pop ? +(o.beds / o.pop * 1000).toFixed(2) : null;
  return o;
})();
const wage25 = Object.fromEntries(readCsv(path.join(RAW, 'transcribed/wage2025_province.csv')).map((r) => [r.adcode, r]));
// 公报解析值的合理性校验：与年鉴 2024 同口径比值（一年名义增速通常 3–9%），越界视为解析错误
const P25 = {}; const provRejected = [];
for (const [ad, p] of Object.entries(P)) {
  const b = HK.byProv[ad]?.[2025];
  if (!b) continue;
  const o = { url: b.url, source: b.source };
  const take = (k, v, ref, lo, hi) => {
    if (v == null) return;
    if (ref != null && (v / ref < lo || v / ref > hi)) { provRejected.push(`${p.name}.${k}=${v}(2024:${ref})`); return; }
    o[k] = v;
  };
  take('income', b.income, p.inc24, 1.0, 1.12); take('incomeUrban', b.incomeUrban, p.incU24, 1.0, 1.12); take('incomeRural', b.incomeRural, p.incR24, 1.0, 1.14);
  take('consumption', b.consumption, p.cons24, 0.95, 1.15); take('consumptionUrban', b.consumptionUrban, p.consU24, 0.95, 1.15); take('consumptionRural', b.consumptionRural, p.consR24, 0.95, 1.15);
  take('incomeGrowth', b.incomeGrowth, null); take('consumptionGrowth', b.consumptionGrowth, null);
  take('pop', b.pop, p.pop24 * 1e4, 0.97, 1.03);
  take('urbanRate', b.urbanRate, null);
  // 医疗：公报床位/医师 ÷ 公报年末常住人口；与 2024 年鉴每千人口值比值 ∉[0.85,1.2] 视为口径不符（如只计医院）
  if (o.pop) {
    if (b.beds != null) take('bedsPer1k', b.beds / o.pop * 1000, p.beds24 / p.pop24 * 1000, 0.85, 1.2);
    if (b.doctors != null) take('doctorsPer1k', b.doctors / o.pop * 1000, p.doc24, 0.9, 1.2);
    if (o.bedsPer1k != null) o.beds = b.beds; if (o.doctorsPer1k != null) o.doctors = b.doctors;
  }
  // 增速：公报未写明时不补算（年鉴 2024 为最终核实数，公报 2025 为初步数，相除会混口径）
  P25[ad] = o;
}
// 解析器核对：2024 年省级公报解析值 vs 年鉴2025 转录值（同一年、同一指标）
const parseCheck = { compared: 0, exact: 0, within1pct: 0, mismatches: [] };
for (const [ad, p] of Object.entries(P)) {
  const b = HK.byProv[ad]?.[2024]; if (!b) continue;
  for (const [k, ref] of [['income', p.inc24], ['incomeUrban', p.incU24], ['incomeRural', p.incR24], ['consumption', p.cons24], ['consumptionUrban', p.consU24], ['consumptionRural', p.consR24]]) {
    if (b[k] == null || ref == null) continue;
    parseCheck.compared++;
    if (b[k] === ref) parseCheck.exact++;
    if (Math.abs(b[k] / ref - 1) <= 0.01) parseCheck.within1pct++; else parseCheck.mismatches.push(`${p.name}.${k}: 公报${b[k]} vs 年鉴${ref}`);
  }
}

// ---------------- 地级：统计公报 ----------------
// 两个转载来源，逐年解析后按年份从新到旧选取：
//   2025、2024 年：红黑统计公报库（HK.byCity）；2023、2022 年：中国统计信息网 tjcn.org（BT.years）
const BT = buildBulletinTable();
fs.writeFileSync(path.join(RAW, 'tjcn/parsed.json'), JSON.stringify(BT, null, 1));
const cityB = {};
const rejected = [];
const popFile = path.join(ROOT, 'data/layers/population.json');
const popLayer = fs.existsSync(popFile) ? JSON.parse(fs.readFileSync(popFile, 'utf8')) : null;
const estErr = { income: [], consumption: [] };
// 各年份的省级参照值（合理性校验用）：2025=省公报（缺则年鉴2024），2024=年鉴2024，2023/2022=年鉴2023（城乡消费年鉴只有 2024）
const provRef = (pv, ad, y) => {
  const q = P25[ad] || {};
  if (y >= 2025) return { income: q.income ?? pv.inc24, incomeUrban: q.incomeUrban ?? pv.incU24, incomeRural: q.incomeRural ?? pv.incR24, consumption: q.consumption ?? pv.cons24, consumptionUrban: q.consumptionUrban ?? pv.consU24, consumptionRural: q.consumptionRural ?? pv.consR24 };
  if (y === 2024) return { income: pv.inc24, incomeUrban: pv.incU24, incomeRural: pv.incR24, consumption: pv.cons24, consumptionUrban: pv.consU24, consumptionRural: pv.consR24 };
  return { income: pv.inc23, incomeUrban: pv.incU23, incomeRural: pv.incR23, consumption: pv.cons23, consumptionUrban: pv.consU24, consumptionRural: pv.consR24 };
};
const FIELDS = ['income', 'incomeUrban', 'incomeRural', 'consumption', 'consumptionUrban', 'consumptionRural', 'pop', 'urbanRate', 'beds', 'doctors', 'incomeGrowth', 'consumptionGrowth'];
const allCities = new Set([...Object.keys(BT.years), ...Object.keys(HK.byCity)]);
for (const ad of allCities) {
  const pv = P[C.cities[ad].prov];
  if (!pv) continue;
  const name = C.cities[ad].name;
  // 逐年记录，先各自校验
  const recs = [...Object.values(HK.byCity[ad] || {}), ...(BT.years[ad] || [])].map((r) => {
    const o = { year: r.year, url: r.url }; for (const k of FIELDS) o[k] = r[k] ?? null;
    const ref = provRef(pv, C.cities[ad].prov, o.year);
    const tag = `${name}${o.year}`;
    const chk = (k, lo, hi) => { if (o[k] != null && ref[k] != null && (o[k] / ref[k] < lo || o[k] / ref[k] > hi)) { rejected.push(`${tag}.${k}=${o[k]}`); o[k] = null; } };
    chk('income', 0.45, 2.3); chk('incomeUrban', 0.5, 1.8); chk('incomeRural', 0.45, 2.2);
    chk('consumption', 0.4, 2.3); chk('consumptionUrban', 0.45, 2); chk('consumptionRural', 0.4, 2.2);
    if (o.income != null && o.incomeUrban != null && o.incomeUrban < o.income) { rejected.push(`${tag}.urban<total`); o.incomeUrban = null; }
    if (o.income != null && o.incomeRural != null && o.incomeRural > o.income) { rejected.push(`${tag}.rural>total`); o.incomeRural = null; }
    for (const [c, i] of [['consumption', 'income'], ['consumptionUrban', 'incomeUrban'], ['consumptionRural', 'incomeRural']]) {
      if (o[c] != null && o[i] != null && (o[c] / o[i] < 0.4 || o[c] / o[i] > 1.05)) { rejected.push(`${tag}.${c}/${i}=${(o[c] / o[i]).toFixed(2)}`); o[c] = null; }
    }
    if (o.pop != null && (o.pop < 3e4 || o.pop > 4e7)) { rejected.push(`${tag}.pop=${o.pop}`); o.pop = null; }
    if (o.urbanRate != null && (o.urbanRate < 10 || o.urbanRate > 100)) o.urbanRate = null;
    for (const g of ['incomeGrowth', 'consumptionGrowth']) if (o[g] != null && (o[g] < -10 || o[g] > 20)) o[g] = null;
    return o;
  }).sort((a, b) => b.year - a.year);
  const o = { name, src: {} };
  const set = (k, r) => { o[k] = r[k]; o.src[k] = { year: r.year, url: r.url }; };
  // 收入组、消费组：取“有全体值或同时有城镇+农村值”的最新一年，组内三项同一年（避免 2025 城乡配 2023 全体）
  for (const [tot, u, ru, gr] of [['income', 'incomeUrban', 'incomeRural', 'incomeGrowth'], ['consumption', 'consumptionUrban', 'consumptionRural', 'consumptionGrowth']]) {
    const r = recs.find((x) => x[tot] != null || (x[u] != null && x[ru] != null));
    if (r) { for (const k of [tot, u, ru, gr]) if (r[k] != null) set(k, r); }
    // 组内仍缺的城镇/农村单项：取最新有值的年份，但与组年份最多差 1 年（避免 2025 全体配 2022 城镇）
    for (const k of [u, ru]) if (o[k] == null) { const r2 = recs.find((x) => x[k] != null && (!r || Math.abs(x.year - r.year) <= 1)); if (r2) set(k, r2); }
  }
  // 城镇化率：优先与收入组同一年
  { const y = o.src.incomeUrban?.year; const r = recs.find((x) => x.urbanRate != null && x.year === y) || recs.find((x) => x.urbanRate != null); if (r) set('urbanRate', r); }
  { const r = recs.find((x) => x.pop != null); if (r) set('pop', r); }
  // 医疗：床位、医师各取最新一年，分母优先用同一年公报常住人口
  for (const [k, per] of [['beds', 'bedsPer1k'], ['doctors', 'doctorsPer1k']]) {
    const r = recs.find((x) => x[k] != null); if (!r) continue;
    let den = r.pop, denSrc = 'bulletin';
    if (den == null) { const r2 = recs.find((x) => x.pop != null && Math.abs(x.year - r.year) <= 1); if (r2) { den = r2.pop; denSrc = `bulletin${r2.year}`; } }
    if (den == null && popLayer) { den = popLayer.city.popLatest?.values?.[ad] ?? popLayer.city.pop2020?.values?.[ad] ?? null; denSrc = 'population-layer'; }
    if (!den) continue;
    const v = r[k] / den * 1000;
    const [lo, hi] = k === 'beds' ? [2, 16] : [1, 8];
    if (v < lo || v > hi) { rejected.push(`${name}${r.year}.${per}=${v.toFixed(2)}`); continue; }
    set(k, r); o[per] = v; o.src[per] = { year: r.year, url: r.url, den: denSrc };
  }
  o.popDenSrc = o.src.bedsPer1k?.den ?? o.src.doctorsPer1k?.den ?? null;
  // 曾尝试用“城镇×城镇化率+农村×(1−城镇化率)”估算缺失的全体值，与直报值对比系统性偏高（见 meta.estimateCheck），
  // 故先在同年三项俱全的城市上量偏差，下面再按中位偏差校正
  const sameYr = (...ks) => ks.every((k) => o[k] != null && o.src[k]?.year === o.src[ks[0]]?.year);
  for (const [tot, u, ru] of [['income', 'incomeUrban', 'incomeRural'], ['consumption', 'consumptionUrban', 'consumptionRural']]) {
    if (o[tot] != null && sameYr(tot, u, ru, 'urbanRate')) estErr[tot].push((o[u] * o.urbanRate / 100 + o[ru] * (1 - o.urbanRate / 100)) / o[tot] - 1);
  }
  cityB[ad] = o;
}
// 公报只给城镇/农村、不给全体值的城市：用同年城镇化率加权估算，再按直报城市的中位偏差校正。
// 估算误差（平均 ~2%）远小于退回省均值的误差（省会城市常低估 30–50%），故用于落格，
// 但单独存为 incomeEst / consumptionEst，并在 hex 用 incomeRes=1.5 标注。
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const estBias = Object.fromEntries(Object.entries(estErr).map(([k, a]) => [k, a.length >= 20 ? median(a) : 0]));
const estAfter = { income: [], consumption: [] }, est2020 = { income: [], consumption: [] };
const ur2020 = popLayer?.city?.urbanRate2020?.values || {};
for (const [ad, o] of Object.entries(cityB)) {
  const sameYr = (...ks) => ks.every((k) => o[k] != null && o.src[k]?.year === o.src[ks[0]]?.year);
  for (const [tot, u, ru] of [['income', 'incomeUrban', 'incomeRural'], ['consumption', 'consumptionUrban', 'consumptionRural']]) {
    if (!sameYr(u, ru)) continue;
    // 城镇化率：优先同年公报值；公报未给时退用七普 2020（population 图层），偏差另行核对（meta.estimateCheck.*.with2020Rate）
    const useB = sameYr(u, 'urbanRate'); const ur = useB ? o.urbanRate : ur2020[ad];
    if (ur == null) continue;
    const est = (o[u] * ur / 100 + o[ru] * (1 - ur / 100)) / (1 + estBias[tot]);
    if (o[tot] != null) {
      if (o.src[tot]?.year === o.src[u]?.year) {
        if (useB) estAfter[tot].push(est / o[tot] - 1);
        if (ur2020[ad] != null) est2020[tot].push((o[u] * ur2020[ad] / 100 + o[ru] * (1 - ur2020[ad] / 100)) / (1 + estBias[tot]) / o[tot] - 1);
      }
      continue;
    }
    o[tot + 'Est'] = Math.round(est); o.src[tot + 'Est'] = { year: o.src[u].year, method: `urbanRate(${useB ? 'bulletin' : 'census2020'})-weighted, bias-corrected` };
  }
}
const errStats = (a) => ({ n: a.length, meanAbsErrPct: a.length ? +(a.reduce((s, x) => s + Math.abs(x), 0) / a.length * 100).toFixed(2) : null, maxAbsErrPct: a.length ? +(Math.max(...a.map(Math.abs)) * 100).toFixed(2) : null, meanSignedPct: a.length ? +(a.reduce((s, x) => s + x, 0) / a.length * 100).toFixed(2) : null });
// 直辖市：城市层 = 省级值。收入/消费优先 2025 省公报，缺则年鉴 2024；医疗优先 2025 公报，缺则年鉴 2024
for (const ad of [110000, 120000, 310000, 500000]) {
  const p = P[ad], q = P25[ad] || {};
  const y = (k) => (q[k] != null ? { year: 2025, url: q.url } : { year: 2024, url: 'ndsj2025' });
  cityB[ad] = { name: C.cities[ad].name, municipality: true,
    income: q.income ?? p.inc24, incomeUrban: q.incomeUrban ?? p.incU24, incomeRural: q.incomeRural ?? p.incR24,
    consumption: q.consumption ?? p.cons24, consumptionUrban: q.consumptionUrban ?? p.consU24, consumptionRural: q.consumptionRural ?? p.consR24,
    incomeGrowth: q.incomeGrowth ?? null,
    bedsPer1k: q.bedsPer1k ?? (p.beds24 / p.pop24) * 1000, doctorsPer1k: q.doctorsPer1k ?? p.doc24,
    src: { income: y('income'), incomeUrban: y('incomeUrban'), incomeRural: y('incomeRural'), consumption: y('consumption'), consumptionUrban: y('consumptionUrban'), consumptionRural: y('consumptionRural'), bedsPer1k: y('bedsPer1k'), doctorsPer1k: y('doctorsPer1k'), ...(q.incomeGrowth != null ? { incomeGrowth: y('incomeGrowth') } : {}) } };
}

// 省会/计划单列市（年鉴表25-2，2024）
const t252 = Object.fromEntries(readCsv(path.join(RAW, 'transcribed/ndsj2025_t25-2_cities.csv')).map((r) => [r.adcode, r]));

// 省会/计划单列市公报缺医师数时，用年鉴表25-2（2024）医师数 ÷ population 图层人口
for (const [ad, r] of Object.entries(t252)) {
  const o = cityB[ad]; if (!o || o.municipality || o.doctorsPer1k != null || !popLayer) continue;
  const den = popLayer.city.popLatest?.values?.[ad] ?? popLayer.city.pop2020?.values?.[ad];
  if (den) { o.doctorsPer1k = r.doctors / den * 1000; o.src = { ...o.src, doctorsPer1k: { year: 2024, url: 'ndsj2025 表25-2' } }; }
}


// ---------------- 70 城房价指数 ----------------
const hp = Papa.parse(fs.readFileSync(path.join(RAW, 'gh/70cityprice.csv'), 'utf8').replace(/^﻿/, ''), { header: true, skipEmptyLines: true }).data;
const toCity = (ad) => { ad = +ad; if ([110100, 120100, 310100, 500100].includes(ad)) return ad - 100; return ad; };
const dates = [...new Set(hp.map((r) => r.DATE))].sort((a, b) => new Date(a) - new Date(b));
const LAST = dates[dates.length - 1];
const PEAK_FROM = '2021/8/1'; // 2021 年 8 月起逐月环比连乘（多数城市房价自 2021 年下半年开始下行）
const house = {};
for (const r of hp) {
  const ad = toCity(r.ADCODE);
  if (!C.cities[ad]) continue;
  const h = (house[ad] ??= { name: r.CITY, chainNew: 1, chainSec: 1, nNew: 0, nSec: 0 });
  if (r.DATE === LAST && r.FixedBase === '同比') { h.yoyNew = +r.CommodityHouseIDX - 100; h.yoySec = +r.SecondHandIDX - 100; }
  if (r.FixedBase === '环比' && new Date(r.DATE) >= new Date(PEAK_FROM)) {
    if (r.CommodityHouseIDX) { h.chainNew *= +r.CommodityHouseIDX / 100; h.nNew++; }
    if (r.SecondHandIDX) { h.chainSec *= +r.SecondHandIDX / 100; h.nSec++; }
  }
}
const nMonths = dates.filter((d) => new Date(d) >= new Date(PEAK_FROM)).length;

// ---------------- 三甲医院名单 ----------------
const MIL = /解放军|部队|军区|武警|空军|海军|陆军|二炮|火箭军|联勤|军医|军事医学|^\D*\d{3}医院|第[一二三四五六七八九〇O零0-9]{3}医院|四六四|二六二|三[0O零〇][一二三四五六七八九]/;
const rawH = Papa.parse(fs.readFileSync(path.join(RAW, 'gh/3AHospital_result.csv'), 'utf8').replace(/^﻿/, ''), { header: true, skipEmptyLines: true }).data;
const provNames = Object.values(C.cities).filter((c) => c.adcode % 10000 === 0 || c.kind === 'municipality').reduce((a, c) => (a[c.prov] = c.provName, a), {});
const points = []; const seen = new Set(); let dropMil = 0, dropDup = 0, dropGeo = 0;
for (const r of rawH) {
  const base = (r.name || '').split(/[（(]/)[0];
  // 军队/武警医院（含曾用名为军队医院者）一律不收录
  if (MIL.test(base) || /解放军|军医|武警|军区|八一|[一二三四五六七八九十]{2,3}医院）|\d{2,3}医院）/.test(r.name)) { dropMil++; continue; }
  const lon = +r.longitude_wgs84, lat = +r.latitude_wgs84;
  if (!lon || !lat) { dropGeo++; continue; }
  const key = lon.toFixed(3) + ',' + lat.toFixed(3);
  if (seen.has(key)) { dropDup++; continue; }
  const hex = hexOfLonLat(lon, lat);
  if (hex < 0 || !G.hexes[hex].prov) { dropGeo++; continue; }
  const hp_ = G.hexes[hex].prov;
  // 地址里写了省名而坐标落在别省 → 地理编码错误，丢弃
  const addrProv = Object.entries(provNames).find(([ad, nm]) => (r.address || '').startsWith(nm.slice(0, 2)));
  if (addrProv && +addrProv[0] !== hp_) { dropGeo++; continue; }
  seen.add(key);
  points.push({ kind: 'hospital_3a', name: r.name, lon: +lon.toFixed(5), lat: +lat.toFixed(5), hex, props: { address: r.address || null } });
}
const sanjiaProv = {}, sanjiaCity = {}; const sanjiaHex = new Float64Array(N);
for (const p of points) { const h = G.hexes[p.hex]; sanjiaProv[h.prov] = (sanjiaProv[h.prov] || 0) + 1; sanjiaCity[h.city] = (sanjiaCity[h.city] || 0) + 1; sanjiaHex[p.hex]++; }

// ---------------- 组装 ----------------
const provCols = {}; const addP = (k, label, unit, f, desc) => { const v = {}; for (const [ad, r] of Object.entries(P)) { const x = f(r, +ad); if (x != null && isFinite(x)) v[ad] = x; } provCols[k] = { label, unit, values: v, ...(desc ? { desc } : {}) }; };
addP('income2024', '居民人均可支配收入(2024)', '元', (r) => r.inc24, '统计年鉴2025 表6-18');
addP('income2023', '居民人均可支配收入(2023)', '元', (r) => r.inc23, '统计年鉴2025 表6-18');
addP('incomeUrban2024', '城镇居民人均可支配收入(2024)', '元', (r) => r.incU24, '表6-24');
addP('incomeRural2024', '农村居民人均可支配收入(2024)', '元', (r) => r.incR24, '表6-30');
addP('urbanRuralRatio2024', '城乡收入比(2024)', '倍', (r) => r1(r.incU24 / r.incR24, 2), '城镇/农村人均可支配收入');
addP('incomeGrowth2024', '人均可支配收入名义增速(2024)', '%', (r) => r1((r.inc24 / r.inc23 - 1) * 100, 1));
addP('consumption2024', '居民人均消费支出(2024)', '元', (r) => r.cons24, '表6-20');
addP('consumptionUrban2024', '城镇居民人均消费支出(2024)', '元', (r) => r.consU24, '表6-26');
addP('consumptionRural2024', '农村居民人均消费支出(2024)', '元', (r) => r.consR24, '表6-32');
addP('consumptionRate2024', '消费率(消费支出/可支配收入,2024)', '%', (r) => r1(r.cons24 / r.inc24 * 100, 1));
addP('avgWage2024', '城镇非私营单位平均工资(2024)', '元', (r) => r.wage24, '表4-9');
addP('doctorsPer1k2024', '每千人口执业(助理)医师(2024)', '人', (r) => r.doc24, '表22-3');
addP('nursesPer1k2024', '每千人口注册护士(2024)', '人', (r) => r.nurse24, '表22-3');
addP('healthTechPer1k2024', '每千人口卫生技术人员(2024)', '人', (r) => r.tech24, '表22-3');
addP('beds2024', '医疗卫生机构床位(2024)', '万张', (r) => r.beds24, '表22-6');
addP('bedsPer1k2024', '每千人口医疗卫生机构床位(2024)', '张', (r) => r1(r.beds24 / r.pop24 * 1000, 2), '表22-6 床位 ÷ 表2-5 年末常住人口');
addP('hospitals2024', '医院数(2024)', '个', (r) => r.hosp24, '表22-1');
addP('healthInstitutions2024', '医疗卫生机构数(2024)', '个', (r) => r.inst24, '表22-1（含村卫生室、门诊部）');
addP('bedOccupancy2024', '医院病床使用率(2024)', '%', (r) => r.occ24, '表22-8');
addP('avgStayDays2024', '出院者平均住院日(2024)', '日', (r) => r.alos24, '表22-8');
addP('housingAreaPerCap2020', '人均住房建筑面积(七普2020)', 'm²', (r, ad) => housing[ad]?.areaPerCap, '人口普查年鉴2020 表1-12，家庭户');
addP('roomsPerCap2020', '人均住房间数(七普2020)', '间', (r, ad) => housing[ad]?.roomsPerCap, '表1-12');
addP('lifeExp2019', '出生预期寿命(2019)', '岁', (r, ad) => lifeExp[ad]?.both, 'China CDC Weekly 2023 表1（GBD 2019）');
addP('lifeExpMen2019', '男性预期寿命(2019)', '岁', (r, ad) => lifeExp[ad]?.men);
addP('lifeExpWomen2019', '女性预期寿命(2019)', '岁', (r, ad) => lifeExp[ad]?.women);
addP('lifeExpGdl2022', '出生预期寿命(GDL 2022)', '岁', (r, ad) => lifeExpGdl[ad], 'Global Data Lab SHDI v8（经维基百科列表）');
addP('sanjiaHospitals', '三甲医院数(名单)', '家', (r, ad) => sanjiaProv[ad] || 0, 'a-hospital.com 名单 via GitHub 46319943/3AHospital（约2020，已剔除军队医院与重复）');

// 2025：各省 2025 年统计公报（初步数）；平均工资来自《中国统计年鉴2026》/各省统计局转录（缺 12 省）
const q25 = (k) => (r, ad) => P25[ad]?.[k] ?? null;
const D25 = '各省《2025年国民经济和社会发展统计公报》（初步数，经红黑统计公报库全文转载；每省原文 URL 见 meta.province2025Src）';
addP('income2025', '居民人均可支配收入(2025)', '元', q25('income'), D25);
addP('incomeUrban2025', '城镇居民人均可支配收入(2025)', '元', q25('incomeUrban'), D25);
addP('incomeRural2025', '农村居民人均可支配收入(2025)', '元', q25('incomeRural'), D25);
addP('urbanRuralRatio2025', '城乡收入比(2025)', '倍', (r, ad) => (P25[ad]?.incomeUrban && P25[ad]?.incomeRural ? r1(P25[ad].incomeUrban / P25[ad].incomeRural, 2) : null), '城镇/农村人均可支配收入（2025 公报）');
addP('incomeGrowth2025', '人均可支配收入名义增速(2025)', '%', q25('incomeGrowth'), '公报原文“比上年增长”（名义）；公报未写明的不补算');
addP('consumption2025', '居民人均消费支出(2025)', '元', q25('consumption'), D25);
addP('consumptionUrban2025', '城镇居民人均消费支出(2025)', '元', q25('consumptionUrban'), D25);
addP('consumptionRural2025', '农村居民人均消费支出(2025)', '元', q25('consumptionRural'), D25);
addP('consumptionGrowth2025', '人均消费支出名义增速(2025)', '%', q25('consumptionGrowth'), '公报原文“比上年增长”（名义）');
addP('consumptionRate2025', '消费率(消费支出/可支配收入,2025)', '%', (r, ad) => (P25[ad]?.consumption && P25[ad]?.income ? r1(P25[ad].consumption / P25[ad].income * 100, 1) : null));
addP('avgWage2025', '城镇非私营单位平均工资(2025)', '元', (r, ad) => wage25[ad]?.wage25 ?? null, '《中国统计年鉴2026》（经媒体正文转引）及山东/湖南/新疆统计局发布，转录见 raw/livelihood/transcribed/wage2025_province.csv；12 省未找到');
addP('doctorsPer1k2025', '每千人口执业(助理)医师(2025)', '人', (r, ad) => (P25[ad]?.doctorsPer1k != null ? r1(P25[ad].doctorsPer1k, 2) : null), '2025 公报执业(助理)医师 ÷ 公报年末常住人口；公报未列或未给人口的省份为空');
addP('bedsPer1k2025', '每千人口医疗卫生机构床位(2025)', '张', (r, ad) => (P25[ad]?.bedsPer1k != null ? r1(P25[ad].bedsPer1k, 2) : null), '2025 公报医疗卫生机构床位 ÷ 公报年末常住人口');
addP('pop2025', '年末常住人口(2025,公报)', '人', q25('pop'), D25);
addP('urbanRate2025', '常住人口城镇化率(2025,公报)', '%', q25('urbanRate'), D25);

const cityCols = {}; const addC = (k, label, unit, obj, desc) => { const v = {}; for (const [ad, x] of Object.entries(obj)) if (x != null && isFinite(x)) v[ad] = typeof x === 'number' ? +x.toPrecision(5) : x; cityCols[k] = { label, unit, values: v, ...(desc ? { desc } : {}) }; };
const fromB = (k, f = (x) => x) => Object.fromEntries(Object.entries(cityB).map(([ad, r]) => [ad, r[k] != null ? f(r[k]) : null]));
const yearOf = (k, alt) => Object.fromEntries(Object.entries(cityB).map(([ad, r]) => [ad, r.src?.[k]?.year ?? (alt ? r.src?.[alt]?.year : null) ?? null]));
const only = (k, y) => Object.fromEntries(Object.entries(cityB).map(([ad, r]) => [ad, r[k] != null && r.src?.[k]?.year === y ? r[k] : null]));
const DB = '各市统计公报：2025/2024 年经红黑统计公报库、2023/2022 年经 tjcn.org 转载，取最新年份';
addC('income', '居民人均可支配收入', '元', fromB('income'), DB + '（见 incomeYear）');
addC('incomeYear', '收入数据年份', '年', yearOf('income', 'incomeEst'), '直报值（income）或估算值（incomeEst）对应的公报年份；城镇/农村收入与之同年（缺项除外）');
addC('incomeEst', '居民人均可支配收入(估算)', '元', fromB('incomeEst'), '公报未给全体值时：城镇×城镇化率+农村×(1−城镇化率)，按直报城市中位偏差校正（见 meta.estimateCheck）');
addC('consumptionEst', '居民人均消费支出(估算)', '元', fromB('consumptionEst'), '同上，消费支出');
addC('urbanRate', '常住人口城镇化率(公报)', '%', fromB('urbanRate'), '各市统计公报');
addC('incomeUrban', '城镇居民人均可支配收入', '元', fromB('incomeUrban'), DB);
addC('incomeRural', '农村居民人均可支配收入', '元', fromB('incomeRural'), DB);
addC('consumption', '居民人均消费支出', '元', fromB('consumption'), DB + '（见 consumptionYear）');
addC('consumptionYear', '消费数据年份', '年', yearOf('consumption', 'consumptionEst'), '直报值或估算值对应的公报年份');
addC('consumptionUrban', '城镇居民人均消费支出', '元', fromB('consumptionUrban'), DB);
addC('consumptionRural', '农村居民人均消费支出', '元', fromB('consumptionRural'), DB);
addC('income2025', '居民人均可支配收入(2025,公报直报)', '元', only('income', 2025), '2025 年各市统计公报');
addC('incomeUrban2025', '城镇居民人均可支配收入(2025)', '元', only('incomeUrban', 2025), '2025 年各市统计公报');
addC('incomeRural2025', '农村居民人均可支配收入(2025)', '元', only('incomeRural', 2025), '2025 年各市统计公报');
addC('incomeGrowth2025', '人均可支配收入名义增速(2025)', '%', only('incomeGrowth', 2025), '2025 年公报原文');
addC('consumption2025', '居民人均消费支出(2025,公报直报)', '元', only('consumption', 2025), '2025 年各市统计公报');
addC('beds', '医疗卫生机构床位', '张', fromB('beds'), DB);
addC('doctors', '执业(助理)医师', '人', fromB('doctors'), DB);
addC('bedsPer1k', '每千人口床位', '张', fromB('bedsPer1k', (x) => +x.toFixed(2)), '公报床位 ÷ 同年公报年末常住人口（缺则相邻年份公报，再缺用 population 图层 popLatest/pop2020）');
addC('bedsYear', '床位数据年份', '年', yearOf('bedsPer1k'));
addC('doctorsPer1k', '每千人口执业(助理)医师', '人', fromB('doctorsPer1k', (x) => +x.toFixed(2)), '公报医师 ÷ 同年公报年末常住人口（同上）；公报缺医师数的省会/计划单列市用年鉴表25-2（2024）');
addC('doctorsYear', '医师数据年份', '年', yearOf('doctorsPer1k'));

addC('householdDeposits2024', '住户存款余额(2024,省会/计划单列市)', '亿元', Object.fromEntries(Object.entries(t252).map(([a, r]) => [a, r.deposits])), '统计年鉴2025 表25-2（含市辖县）');
addC('hospitals2024', '医院数(2024,省会/计划单列市)', '个', Object.fromEntries(Object.entries(t252).map(([a, r]) => [a, r.hospitals])), '表25-2');
addC('doctors2024', '执业(助理)医师(2024,省会/计划单列市)', '人', Object.fromEntries(Object.entries(t252).map(([a, r]) => [a, r.doctors])), '表25-2');
addC('houseNewYoY', `新建商品住宅价格同比(${LAST.slice(0, 7)})`, '%', Object.fromEntries(Object.entries(house).map(([a, h]) => [a, h.yoyNew != null ? r1(h.yoyNew) : null])), '国家统计局70城，经 GitHub hugohe3/70cityprice');
addC('houseSecYoY', `二手住宅价格同比(${LAST.slice(0, 7)})`, '%', Object.fromEntries(Object.entries(house).map(([a, h]) => [a, h.yoySec != null ? r1(h.yoySec) : null])));
addC('houseNewSince2021', `新建商品住宅累计涨跌(2021-08→${LAST.slice(0, 7)})`, '%', Object.fromEntries(Object.entries(house).map(([a, h]) => [a, h.nNew === nMonths ? r1((h.chainNew - 1) * 100) : null])), '逐月环比指数连乘');
addC('houseSecSince2021', `二手住宅累计涨跌(2021-08→${LAST.slice(0, 7)})`, '%', Object.fromEntries(Object.entries(house).map(([a, h]) => [a, h.nSec === nMonths ? r1((h.chainSec - 1) * 100) : null])), '逐月环比指数连乘');
addC('sanjiaHospitals', '三甲医院数(名单)', '家', sanjiaCity);

// ---------------- hex ----------------
const NO_STATS = new Set([710000, 810000, 820000]);
const hexArr = () => new Array(N).fill(null);
const H = { income: hexArr(), incomeYear: hexArr(), incomeRes: hexArr(), incomeUrban: hexArr(), incomeRural: hexArr(), consumption: hexArr(),
  avgWage: hexArr(), doctorsPer1k: hexArr(), bedsPer1k: hexArr(), healthRes: hexArr(), lifeExp: hexArr(), housingAreaPerCap: hexArr(),
  sanjia: Array.from(sanjiaHex), amenityIndex: hexArr() };
// 全国参照值（按年份），宜居指数里收入/医师密度都与同一年的全国值比较，避免跨年拼接带来的系统偏差
const NATY = { 2023: { inc: NAT.inc23 }, 2024: { inc: NAT.inc24, doc: NAT.doc24 }, 2025: { inc: NAT25?.income, doc: NAT25?.doctorsPer1k } };
const natInc = (y) => NATY[y]?.inc ?? NAT.inc23;   // 2022 年无全国转录值：按 2023 比较（仅少数城市，见 sources/livelihood.md）
const natDoc = (y) => NATY[y]?.doc ?? NAT.doc24;
for (let i = 0; i < N; i++) {
  const h = G.hexes[i];
  if (!h.land || !h.prov || NO_STATS.has(h.prov) || !P[h.prov]) { H.sanjia[i] = h.land && h.prov && !NO_STATS.has(h.prov) ? H.sanjia[i] : null; continue; }
  const p = P[h.prov], q = P25[h.prov] || {}; const c = cityB[h.city] || {};
  // 收入/消费取最新：地级公报（2025 优先，缺则 2024/2023/2022，年份见 incomeYear）→ 地级估算 → 省级 2025 公报 → 省级 2024 年鉴
  const pInc = q.income ?? p.inc24, pIncY = q.income != null ? 2025 : 2024;
  H.income[i] = c.income ?? c.incomeEst ?? pInc;
  H.incomeYear[i] = c.income != null ? c.src.income.year : c.incomeEst != null ? c.src.incomeEst.year : pIncY;
  H.incomeRes[i] = c.municipality ? 1 : c.income != null ? 2 : c.incomeEst != null ? 1.5 : 1;
  H.incomeUrban[i] = c.incomeUrban ?? q.incomeUrban ?? p.incU24;
  H.incomeRural[i] = c.incomeRural ?? q.incomeRural ?? p.incR24;
  H.consumption[i] = c.consumption ?? c.consumptionEst ?? q.consumption ?? p.cons24;
  H.avgWage[i] = wage25[h.prov]?.wage25 ?? p.wage24;
  const pDoc = q.doctorsPer1k ?? p.doc24, pDocY = q.doctorsPer1k != null ? 2025 : 2024;
  H.doctorsPer1k[i] = c.doctorsPer1k ?? pDoc;
  const docY = c.doctorsPer1k != null ? (c.src?.doctorsPer1k?.year ?? 2024) : pDocY;
  H.bedsPer1k[i] = c.bedsPer1k ?? q.bedsPer1k ?? (p.beds24 / p.pop24) * 1000;
  H.healthRes[i] = !c.municipality && c.doctorsPer1k != null ? 2 : 1;
  H.lifeExp[i] = lifeExp[h.prov]?.both ?? null;
  H.housingAreaPerCap[i] = housing[h.prov]?.areaPerCap ?? null;
  // 宜居指数（建议）：收入/同年全国 40%，每千人医师/同年全国 25%，预期寿命差 25%，人均住房/全国 10%，映射为 0–100
  const sInc = Math.log2(H.income[i] / natInc(H.incomeYear[i]));            // ±1 = 翻倍/减半
  const sDoc = Math.log2(H.doctorsPer1k[i] / natDoc(docY));
  const sLe = ((H.lifeExp[i] ?? lifeExp[100000].both) - lifeExp[100000].both) / 5;
  const sHou = Math.log2((H.housingAreaPerCap[i] ?? 41.76) / 41.76);
  const z = 0.4 * sInc + 0.25 * sDoc + 0.25 * sLe + 0.1 * sHou;
  H.amenityIndex[i] = Math.max(0, Math.min(100, 50 + 50 * z));
}

const INC_YEARS = (() => { const t = {}; for (const o of Object.values(cityB)) { if (o.municipality) continue; const y = o.src?.income?.year ?? o.src?.incomeEst?.year; if (y) t[y] = (t[y] || 0) + 1; } return Object.entries(t).sort().map(([y, n]) => `${y} 年 ${n} 市`).join('、'); })();
// 核对：省级 2025 人口加权均值 vs 全国公报
const CHECK25 = (() => {
  const o = {};
  for (const k of ['income', 'consumption', 'doctorsPer1k', 'bedsPer1k']) {
    let s = 0, w = 0, n = 0;
    for (const [ad, q] of Object.entries(P25)) { const pop = q.pop ?? P[ad].pop24 * 1e4; if (q[k] == null) continue; s += q[k] * pop; w += pop; n++; }
    o[k] = { provinces: n, popWeightedMean: w ? +(s / w).toFixed(2) : null, national: NAT25?.[k] ?? null, diffPct: w && NAT25?.[k] ? +((s / w / NAT25[k] - 1) * 100).toFixed(2) : null };
  }
  o.note = '人口权重：公报年末常住人口，缺则年鉴 2024；只含有该指标的省份，故覆盖不全时与全国值不完全可比';
  return o;
})();
const layer = {
  id: 'livelihood', title: '民生：收入、消费、住房、医疗', year: '2025（收入消费：29 省、约 240 个地级单位）/ 2024（辽宁省级收入消费、19 省以外的平均工资、部分省份医疗；地级缺 2025 公报者用 2024–2022）',
  sources: [
    { name: '中国统计年鉴2025（表2-5, 4-9, 6-18/20/24/26/30/32, 22-1/3/6/8, 25-2）', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/ndsj/2025/indexch.htm', license: '政府公开数据', retrieved: RETRIEVED, note: '表格为图片，人工逐格转录到 raw/livelihood/transcribed/，以全国合计/人口加权均值核对' },
    { name: '中国人口普查年鉴-2020 表1-12 各地区家庭户的住房间数和面积', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/pcsj/rkpc/7rp/zk/indexch.htm', license: '政府公开数据', retrieved: RETRIEVED },
    { name: '各地级市2022–2023年国民经济和社会发展统计公报（转载）', publisher: '各市统计局；中国统计信息网 tjcn.org 转载', url: 'http://www.tjcn.org/tjgb/', license: '政府公开数据（第三方转载）', retrieved: RETRIEVED },
    { name: '各省、各地级市2024–2025年国民经济和社会发展统计公报（全文转载，正文注明“来源：××统计局”）', publisher: '各省/市统计局；红黑统计公报库 tjgb.hongheiku.com 转载', url: 'https://tjgb.hongheiku.com/68085.html', license: '政府公开数据（第三方转载）', retrieved: RETRIEVED, note: '每篇公报 URL 见 raw/livelihood/hhk/index.json；省级见 meta.province2025Src' },
    { name: '中华人民共和国2025年国民经济和社会发展统计公报', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/zxfb/202602/t20260228_1962662.html', license: '政府公开数据', retrieved: RETRIEVED, note: '全国 2025 收入/消费/医疗，用于核对' },
    { name: '2025年城镇单位就业人员年平均工资情况', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/zxfb/202605/t20260515_1963707.html', license: '政府公开数据', retrieved: RETRIEVED },
    { name: '2025年分省城镇非私营单位平均工资（《中国统计年鉴2026》经新浪财经正文转引 17 省；山东、湖南、新疆统计局发布）', publisher: '国家统计局 / 新浪财经 / 山东省统计局 / 湖南日报 / 新疆统计局', url: 'https://finance.sina.com.cn/wm/2026-10-27/doc-iniwsmwu3800929.shtml', license: '政府公开数据（媒体转引）', retrieved: RETRIEVED, note: '其余 URL 见 raw/livelihood/transcribed/wage2025_province.csv；福建、内蒙古、辽宁、吉林、黑龙江、安徽、湖北、四川、贵州、云南、陕西、甘肃 12 省未找到' },
    { name: 'Yang J. et al. Healthy China: A Projection of Life Expectancy Based on GBD 2019 — China, 1990–2030, Table 1', publisher: 'China CDC Weekly 2023;5(2)', url: 'https://doi.org/10.46234/ccdcw2023.008', license: 'CC BY-NC (期刊开放获取)', retrieved: RETRIEVED },
    { name: 'Subnational HDI v8 — life expectancy 2022（经 en.wikipedia 列表转载）', publisher: 'Global Data Lab', url: 'https://globaldatalab.org/shdi/maps/lifexp/CHN/', license: '见 GDL 使用条款；维基百科 CC BY-SA 4.0', retrieved: RETRIEVED },
    { name: '70cityprice：国家统计局70个大中城市商品住宅销售价格指数（2006–至今）', publisher: 'GitHub hugohe3/70cityprice（数据源：国家统计局月度发布）', url: 'https://github.com/hugohe3/70cityprice', license: 'MIT', retrieved: RETRIEVED },
    { name: '全国三甲医院名称、地址、经纬度（源自 a-hospital.com 全国三甲医院名单）', publisher: 'GitHub 46319943/3AHospital (Luoyun)', url: 'https://github.com/46319943/3AHospital', license: 'Apache-2.0', retrieved: RETRIEVED },
  ],
  hex: {
    income: { label: '居民人均可支配收入', unit: '元', desc: `取最新年份（地级 ${INC_YEARS}；每格年份见 incomeYear）；地级公报直报值（incomeRes=2）优先，其次用同年公报城镇/农村收入按城镇化率加权并校正偏差的估算值（incomeRes=1.5），再缺失时用省级 2025 公报（incomeRes=1；直辖市即省级值）。同一地级市内各格相同。`, values: roundArr(H.income, 4) },
    incomeYear: { label: '收入数据年份', unit: '年', desc: '该格 income 对应的公报年份（地级或省级）', values: H.incomeYear },
    incomeRes: { label: '收入数据分辨率', unit: '', desc: '2=地级市直报, 1.5=地级市城乡加权估算, 1=省级（含直辖市）', values: H.incomeRes },
    incomeUrban: { label: '城镇居民人均可支配收入', unit: '元', desc: '地级优先（与 income 同年），否则省级 2025 公报', values: roundArr(H.incomeUrban, 4) },
    incomeRural: { label: '农村居民人均可支配收入', unit: '元', desc: '地级优先（与 income 同年），否则省级 2025 公报', values: roundArr(H.incomeRural, 4) },
    consumption: { label: '居民人均消费支出', unit: '元', desc: '地级直报优先（最新年份，见 city.consumptionYear），其次地级城乡加权估算（同收入方法），否则省级 2025 公报（缺则 2024 年鉴）', values: roundArr(H.consumption, 4) },
    avgWage: { label: '城镇非私营单位平均工资', unit: '元', desc: `省级。2025（${Object.keys(wage25).filter((a) => a !== '100000').length} 省，《中国统计年鉴2026》转引/省统计局）优先，其余省份为 2024（统计年鉴2025 表4-9）：${Object.keys(P).filter((a) => !wage25[a]).map((a) => P[a].name).join('、')}`, values: roundArr(H.avgWage, 4) },
    doctorsPer1k: { label: '每千人口执业(助理)医师', unit: '人', desc: '地级优先（healthRes=2）：最新公报医师数÷同年常住人口（年份见 city.doctorsYear，2025 为主）；公报缺失的省会/计划单列市用年鉴表25-2 的 2024 医师数÷population 图层最新常住人口。否则省级 2025 公报（缺则 2024 年鉴；healthRes=1，直辖市即省级值）', values: roundArr(H.doctorsPer1k, 3) },
    bedsPer1k: { label: '每千人口医疗卫生机构床位', unit: '张', desc: '地级优先（年份见 city.bedsYear），否则省级 2025 公报，缺则 2024 年鉴', values: roundArr(H.bedsPer1k, 3) },
    healthRes: { label: '医疗数据分辨率', unit: '', desc: '2=地级市（医师密度）, 1=省级（含直辖市）', values: H.healthRes },
    lifeExp: { label: '出生预期寿命(2019)', unit: '岁', desc: '省级，China CDC Weekly（GBD 2019）', values: roundArr(H.lifeExp, 3) },
    housingAreaPerCap: { label: '人均住房建筑面积(2020)', unit: 'm²', desc: '省级，七普家庭户', values: roundArr(H.housingAreaPerCap, 3) },
    sanjia: { label: '三甲医院数', unit: '家', desc: '名单点位落格计数（约2020名单，已剔除军队医院）', values: H.sanjia },
    amenityIndex: { label: '宜居指数(建议)', unit: '0–100', desc: '50 + 50×(0.4·log2(收入/全国) + 0.25·log2(医师密度/全国) + 0.25·(预期寿命−全国)/5 + 0.1·log2(人均住房/全国))，截断到 0–100', values: roundArr(H.amenityIndex, 3) },
  },
  city: cityCols,
  province: provCols,
  points,
  civ: {
    amenities: '宜居（Amenities）≈ amenityIndex：收入为主，医疗资源与预期寿命为辅；>70 的格子可视为“繁荣”，<30 为“不满”。',
    housing: '住房（Housing）≈ housingAreaPerCap / 10（全国 41.8 m² ≈ 4 住房）；大城市人均住房小（上海 32 m²）→ 住房上限紧张，符合现实。',
    gold: '人均可支配收入 × 人口 可作为“居民购买力”，补充 GDP 金币。',
    districts: '三甲医院 ≥10 的城市可给“医院/研究所”类附加建筑；hospital_3a 点位可直接放置。',
    wonders: '医疗奇观候选：三甲医院最多的城市（北京/上海/广州/成都等）。',
    unrest: '房价累计跌幅（houseSecSince2021）大的城市可设“不满”事件；城乡收入比高的省份适合“城乡差距”事件。',
  },
  meta: {
    national: { income2024: NAT.inc24, income2023: NAT.inc23, incomeUrban2024: NAT.incU24, incomeRural2024: NAT.incR24, consumption2024: NAT.cons24, avgWage2024: NAT.wage24, doctorsPer1k2024: NAT.doc24, bedsPer1k2024: r1(NAT.beds24 / NAT.pop24 * 1000, 2), lifeExp2019: lifeExp[100000]?.both, lifeExp2020census: 77.93,
      ...(NAT25 ? { income2025: NAT25.income, incomeUrban2025: NAT25.incomeUrban, incomeRural2025: NAT25.incomeRural, incomeGrowth2025: NAT25.incomeGrowth, consumption2025: NAT25.consumption, consumptionUrban2025: NAT25.consumptionUrban, consumptionRural2025: NAT25.consumptionRural, doctorsPer1k2025: NAT25.doctorsPer1k, bedsPer1k2025: NAT25.bedsPer1k, pop2025: NAT25.pop ? NAT25.pop * 1e4 : null } : {}), avgWage2025: wage25[100000]?.wage25 ?? null },
    check2025: CHECK25,
    province2025Src: Object.fromEntries(Object.entries(P25).map(([a, o]) => [a, { url: o.url, source: o.source }])),
    province2025Rejected: provRejected,
    provinceBulletinParseCheck2024: parseCheck,
    cityIncomeYears: INC_YEARS, hhkUnmatched: HK.unmatched,
    bulletinRejected: rejected,
    estimateCheck: Object.fromEntries(Object.keys(estErr).map((k) => [k, { raw: errStats(estErr[k]), biasCorrectionPct: +(estBias[k] * 100).toFixed(2), corrected: errStats(estAfter[k]), with2020Rate: errStats(est2020[k]), filledCities: Object.values(cityB).filter((o) => o[k + 'Est'] != null).length }])), bulletinUnmatched: BT.unmatched,
    hospitalList: { kept: points.length, droppedMilitary: dropMil, droppedDuplicate: dropDup, droppedGeocode: dropGeo },
    housePriceLastMonth: LAST,
  },
};
const f = writeLayer('livelihood', layer);
console.log('wrote', f, (fs.statSync(f).size / 1e6).toFixed(2), 'MB');
const cnt = (k) => Object.keys(cityCols[k].values).length;
console.log('city income', cnt('income'), 'urban', cnt('incomeUrban'), 'rural', cnt('incomeRural'), 'cons', cnt('consumption'), 'docs/1k', cnt('doctorsPer1k'), 'beds/1k', cnt('bedsPer1k'), 'house', cnt('houseNewYoY'));
console.log('hospitals', layer.meta.hospitalList, 'rejected', rejected.length);
console.log('province 2025:', Object.fromEntries(['income2025', 'incomeUrban2025', 'incomeRural2025', 'consumption2025', 'incomeGrowth2025', 'avgWage2025', 'doctorsPer1k2025', 'bedsPer1k2025'].map((k) => [k, Object.keys(provCols[k].values).length])));
console.log('city 2025:', Object.fromEntries(['income2025', 'incomeUrban2025', 'consumption2025'].map((k) => [k, cnt(k)])), 'incomeYear', INC_YEARS);
console.log('check2025', JSON.stringify(CHECK25));
console.log('parseCheck2024', parseCheck.compared, parseCheck.exact, parseCheck.within1pct, parseCheck.mismatches.join('; '));
console.log('provRejected', provRejected.join('; '));
